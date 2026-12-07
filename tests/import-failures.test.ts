/**
 * 归一化失败的坏行要说明「哪一列读不出来」。
 *
 * P1-3：以前统一报「时间或金额解析失败」，用户不知道是日期写法不支持、
 * 金额不是数字，还是列根本没映射上。这里按三类原因分别断言。
 */

import { describe, expect, it } from 'vitest'

import { importRecords } from '../src/core/pipeline/import'
import { MemoryRepo } from '../src/core/store'

import type { RawRecord } from '../src/core/model/types'

function raw(rowNo: number, fields: Record<string, string>): RawRecord {
  return { batchId: '', rowNo, fields, rawText: '' }
}

describe('importRecords 坏行原因', () => {
  it('区分日期格式不支持 / 金额读不出 / 缺少列', async () => {
    const result = await importRecords(
      {
        source: 'generic',
        fileName: 'bad.csv',
        records: [
          raw(2, { 交易时间: 'not-a-date', '金额(元)': '12.34' }),
          raw(3, { 交易时间: '2026-03-02 10:00:00', '金额(元)': 'abc' }),
          raw(4, { '金额(元)': '12.34' }),
          raw(5, { 交易时间: '2026-03-02 10:00:00' }),
        ],
      },
      new MemoryRepo(),
      { parsers: [] },
    )

    expect(result.failedRows).toEqual([2, 3, 4, 5])
    const text = result.warnings.join('\n')
    expect(text).toContain('日期格式不支持')
    expect(text).toContain('金额读不出')
    expect(text).toContain('缺少日期或金额')
  })
})
