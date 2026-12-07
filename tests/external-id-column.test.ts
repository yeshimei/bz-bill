/**
 * P2-23：单号列识别不能把卡号 / 账户号这类整列常量当成交易号。
 *
 * 别名表过宽（裸 No. / Id / ID）会把属性列认成单号；整份账单共用一个
 * 值时，同 dedupKey 会让除第一条外的行被 L1 判「重复导入」丢掉。
 */

import { describe, expect, it } from 'vitest'

import { GenericParser } from '../src/core/ingest/generic'
import { rawToTxn } from '../src/core/pipeline/to-txn'

import type { RawRecord } from '../src/core/model/types'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

async function parseRows(csv: string) {
  const result = await new GenericParser().parse(
    { fileName: 'card.csv', bytes: bytes(csv) },
    'b1',
  )
  return result
}

function txnOf(record: RawRecord) {
  return rawToTxn(record, 'generic', { batchId: 'b1' })
}

describe('常量卡号 / 账户号列不当作 externalId', () => {
  it('裸 ID 表头不再被认成交易号', async () => {
    const csv = [
      'Date,Description,Amount,ID',
      '03/04/2026,BLUE BOTTLE,6.50,6222021234567890123',
      '03/05/2026,STARBUCKS,5.00,6222021234567890123',
    ].join('\n')
    const result = await parseRows(csv)
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易号']).toBeUndefined()

    const txn = txnOf(result.records[0]!)
    expect(txn?.externalId).toBeNull()
    expect(txn?.dedupKey).toBe('')
  })

  it('强别名列整列同值（账户号）时整批撤掉单号', async () => {
    const csv = [
      'Date,Description,Amount,Reference',
      '03/04/2026,BLUE BOTTLE,6.50,ACCT-8899',
      '03/05/2026,STARBUCKS,5.00,ACCT-8899',
    ].join('\n')
    const result = await parseRows(csv)
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易号']).toBeUndefined()

    const txn = txnOf(result.records[0]!)
    expect(txn?.externalId).toBeNull()
    expect(txn?.dedupKey).toBe('')
  })
})

describe('正常单号列仍然生效', () => {
  it('每行不同的 Transaction ID 落成 externalId 与 dedupKey', async () => {
    const csv = [
      'Date,Description,Amount,Transaction ID',
      '03/04/2026,BLUE BOTTLE,6.50,202603040001',
      '03/05/2026,STARBUCKS,5.00,202603050002',
    ].join('\n')
    const result = await parseRows(csv)
    expect(result.records).toHaveLength(2)

    const first = txnOf(result.records[0]!)
    expect(first?.externalId).toBe('202603040001')
    expect(first?.dedupKey).toBe('generic|202603040001')

    const second = txnOf(result.records[1]!)
    expect(second?.externalId).toBe('202603050002')
    expect(second?.dedupKey).toBe('generic|202603050002')
  })
})
