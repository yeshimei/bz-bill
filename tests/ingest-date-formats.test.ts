/**
 * 通用解析器的日期预检：只挡「没有日期」的行，不靠分隔符白名单猜。
 *
 * 2026 年评审 P1-3：`2026.03.02`、`02.11.2026`、`Nov 2, 2026` 在
 * `dateTime.ts` 里都能解析，却因为预检只认 `/ - : 年月日` 被当成合计行整批丢掉；
 * `2026年3月2日`、`20260302` 则是预检放行、解析不出来。两种都会让用户看到
 * 「导入成功 0 笔」。期望值按各写法的字面语义手算。
 */

import { describe, expect, it } from 'vitest'

import { GenericParser } from '../src/core/ingest/generic'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

function csv(date: string): Uint8Array {
  // 月名写法自带逗号，真实 CSV 导出会加引号（否则会被切成两列）
  const cell = date.includes(',') ? `"${date}"` : date
  return bytes(['交易时间,交易对方,金额(元),收/支', `${cell},测试商户,12.34,支出`].join('\n'))
}

describe('GenericParser 接受不常见日期写法', () => {
  it.each([
    ['2026年3月2日', '2026-03-02 00:00:00'],
    ['20260302', '2026-03-02 00:00:00'],
    ['2026.03.02', '2026-03-02 00:00:00'],
    ['02.11.2026', '2026-11-02 00:00:00'],
    ['Nov 2, 2026', '2026-11-02 00:00:00'],
  ])('%s 不被当合计行丢掉', async (date, expected) => {
    const result = await new GenericParser().parse(
      { fileName: 'dates.csv', bytes: csv(date) },
      'b1',
    )

    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.fields['交易时间']).toBe(expected)
  })

  it('「合计」这类没有日期的行仍然判坏，不会被当成一笔交易', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'dates.csv', bytes: csv('合计') },
      'b1',
    )

    expect(result.failedRows).toEqual([2])
    // 坏行只进 failedRows，不占 records：records 只装可归一化的好行
    expect(result.records).toEqual([])
  })

  it('全部行都失败时给出「全部 N 行无法识别」提示，而不是静默 0 笔', async () => {
    const csv = [
      '交易时间,交易对方,金额(元),收/支',
      '合计,商户,12.34,支出',
      '小计,商户,5.00,支出',
    ].join('\n')
    const result = await new GenericParser().parse(
      { fileName: 'dates.csv', bytes: bytes(csv) },
      'b1',
    )

    expect(result.records).toEqual([])
    expect(result.failedRows).toEqual([2, 3])
    expect(result.warnings.join('\n')).toContain('都无法识别')
  })

  it('看不懂的日期写法给出可读 warning，而不是只报「统一失败」', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'dates.csv', bytes: csv('2026-02-30') },
      'b1',
    )
    expect(result.failedRows).toEqual([2])
    expect(result.warnings.join('\n')).toContain('无法解析')
  })
})
