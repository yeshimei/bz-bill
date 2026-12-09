/**
 * 0 元占位行不入账。
 *
 * 真实支付宝 2026 账单里有 32 条 0 元支出：拼多多「先用后付」下单占位
 * （真实扣款在之后的正额行）、「医保支付(不含自费)」、0 元商品行。
 * 留着它们，账单页会出现 ¥0.00 行，支出笔数虚高，分类占比被摊薄。
 */

import { describe, expect, it } from 'vitest'

import { AlipayParser } from '../src/core/ingest/alipay'
import { importBytes } from '../src/core/pipeline/index'
import { groupDroppedByReason } from '../src/core/review/ignored'
import { MemoryRepo } from '../src/core/store'

import type { DroppedRecord, Txn } from '../src/core/model/types'

const HEADER =
  '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,'

const ZERO_SPEND =
  '2026-04-05 10:00:00,日用百货,拼多多平台商户,/,您于4月5日在拼多多使用“先用后付”下单本商品,支出,0.00,花呗,支付成功,Z1,,\t,,'
const PAID_SPEND =
  '2026-04-08 10:00:00,日用百货,拼多多平台商户,/,先用后付扣款,支出,10.30,花呗,交易成功,Z2,,\t,,'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('0 元占位行', () => {
  it('0 元支出不入账，正额扣款照常保留', async () => {
    const result = await importBytes(
      { fileName: '支付宝交易明细.csv', bytes: bytes([HEADER, ZERO_SPEND, PAID_SPEND].join('\n')) },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-12-09T00:00:00.000Z' },
    )

    expect(result.txns).toHaveLength(2)
    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[0]?.dropReason).toBe('invalid')
    expect(result.decisions[1]?.action).toBe('accept')
    expect(result.stats.accept).toBe(1)
    expect(result.stats.drop).toBe(1)
  })

  it('已忽略清单里按「0 元占位」单独成组，不混进支付失败', async () => {
    const txn: Txn = {
      id: 't1',
      batchId: 'b1',
      date: '2026-04-05',
      occurredAt: '2026-04-05T10:00:00+08:00',
      amountCents: 0,
      direction: 'out',
      flowType: 'expense',
      merchant: '拼多多平台商户',
      merchantKey: '拼多多平台商户',
      tags: [],
      sourceRef: { source: 'alipay', batchId: 'b1', rowNo: 1 },
      externalId: 'Z1',
      fingerprint: 'f1',
      dedupKey: '',
    }
    const record: DroppedRecord = {
      id: 'd_t1',
      batchId: 'b1',
      txn,
      decision: {
        txnId: 't1',
        state: 'pending',
        action: 'drop',
        locked: false,
        origin: 'rule',
        dropReason: 'invalid',
        confidence: 0.9,
      },
      droppedAt: '2026-12-09T00:00:00.000Z',
    }

    const groups = groupDroppedByReason([record])
    expect(groups.map((group) => group.kind)).toEqual(['zero'])
  })
})
