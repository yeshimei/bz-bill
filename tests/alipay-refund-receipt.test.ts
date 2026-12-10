/**
 * 支付宝 2026 版退款回执：`不计收支 + 退款成功`，且没有「成功退款（元）」列。
 *
 * 老版导出把退款写在「成功退款（元）」列，整笔冲销靠那一列；2026 版改成了
 * 独立的退款回执行。仍按 transfer 删掉的话，退款不会进账本：原支出还是
 * 「交易成功」时，净支出就虚高了（评审 P1-5）。
 */

import { describe, expect, it } from 'vitest'

import { AlipayParser } from '../src/core/ingest/alipay'
import { totalsOf } from '../src/core/ledger/stats'
import { importBytes } from '../src/core/pipeline/index'
import { commitDecisions } from '../src/core/pipeline/commit'
import { rawToTxn } from '../src/core/pipeline/to-txn'
import { entryFromTxn } from '../src/core/entry/from-txn'
import { pairRefunds } from '../src/core/refund/pair'
import { applyRefundPairs } from '../src/core/refund/apply'
import { MemoryRepo } from '../src/core/store'

const HEADER_2026 =
  '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,'

const SPEND =
  '2026-11-10 14:19:23,日用百货,某店,/,夹克,支出,122.57,花呗,交易成功,T1,,\t,,'
const REFUND =
  '2026-11-17 18:18:09,退款,某店,/,退款-夹克,不计收支,122.57,花呗,退款成功,T2,,\t,,'
const CLOSED_SPEND =
  '2026-11-10 14:19:23,日用百货,某店,/,夹克,支出,122.57,花呗,交易关闭,T1,,\t,,'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('支付宝 2026 退款回执', () => {
  it('归一化：退款行是 refund、方向为入账，不是被删的 transfer', async () => {
    const parsed = await new AlipayParser().parse(
      { fileName: '支付宝交易明细.csv', bytes: bytes([HEADER_2026, SPEND, REFUND].join('\n')) },
      'b1',
    )
    expect(parsed.failedRows).toEqual([])
    expect(parsed.records).toHaveLength(2)

    const spend = rawToTxn(parsed.records[0]!, 'alipay', { batchId: 'b1' })
    const refund = rawToTxn(parsed.records[1]!, 'alipay', { batchId: 'b1' })

    expect(spend?.flowType).toBe('expense')
    expect(spend?.sourceStatus).toBe('交易成功')
    expect(refund?.flowType).toBe('refund')
    expect(refund?.direction).toBe('in')
    expect(refund?.amountCents).toBe(12257)
  })

  it('原支出交易成功 + 退款回执：退款行保留，净支出为 0 而不是虚高', async () => {
    const result = await importBytes(
      {
        fileName: '支付宝交易明细.csv',
        bytes: bytes([HEADER_2026, SPEND, REFUND].join('\n')),
      },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.txns).toHaveLength(2)
    expect(result.decisions.map((decision) => decision.action)).toEqual(['accept', 'accept'])

    const entries = result.txns.map((txn) =>
      entryFromTxn(txn, '2026-11-28T00:00:00.000Z'),
    )
    expect(totalsOf(entries).expenseCents).toBe(12257)
    expect(totalsOf(entries).refundCents).toBe(12257)
    expect(totalsOf(entries).netExpenseCents).toBe(0)
  })

  it('原支出交易关闭 + 金额 > 0 的退款回执：两行都不入账，原支出不虚增', async () => {
    const result = await importBytes(
      {
        fileName: '支付宝交易明细.csv',
        bytes: bytes([HEADER_2026, CLOSED_SPEND, REFUND].join('\n')),
      },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.decisions).toHaveLength(2)
    // 交易关闭 = 没花出去：父行按 closed 删，回执同生共死，
    // 账本里不该出现互相抵消的一对，否则「原支出」虚增。
    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[0]?.dropReason).toBe('closed')
    expect(result.decisions[1]?.action).toBe('drop')
    expect(result.decisions[1]?.dropReason).toBe('refunded')
    expect(result.stats.drop).toBe(2)

    const accepted = new Set(
      result.decisions
        .filter((decision) => decision.action === 'accept')
        .map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2026-11-28T00:00:00.000Z'))
    const totals = totalsOf(entries)
    expect(totals.expenseCents).toBe(0)
    expect(totals.refundCents).toBe(0)
    expect(totals.netExpenseCents).toBe(0)
  })

  it('原单与回执的商户写法不同：按单号认单，仍然两行都不入账', async () => {
    const closedTaobao =
      '2026-11-10 14:19:23,日用百货,淘宝,/,夹克,支出,122.57,花呗,交易关闭,T1,,\t,,'
    const refundTmall =
      '2026-11-17 18:18:09,退款,天猫,/,退款-夹克,不计收支,122.57,花呗,退款成功,T1_9_9,,\t,,'

    const result = await importBytes(
      {
        fileName: '支付宝交易明细.csv',
        bytes: bytes([HEADER_2026, closedTaobao, refundTmall].join('\n')),
      },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[1]?.action).toBe('drop')
    expect(result.stats.drop).toBe(2)
  })

  it('交易关闭但没有退款回执：仍然按 closed 删除', async () => {
    const result = await importBytes(
      {
        fileName: '支付宝交易明细.csv',
        bytes: bytes([HEADER_2026, CLOSED_SPEND].join('\n')),
      },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[0]?.dropReason).toBe('closed')
  })

  it('0 元退款回执（先用后付）不入账，原样进已忽略', async () => {
    const zeroRefund =
      '2026-11-10 14:19:23,退款,某店,/,退款-夹克,不计收支,0.00,花呗,退款成功,T3,,\t,,'
    const result = await importBytes(
      { fileName: '支付宝交易明细.csv', bytes: bytes([HEADER_2026, zeroRefund].join('\n')) },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[0]?.dropReason).toBe('refunded')
  })

  it('本批没有对应原支出时保留退款回执，交给 refund/pair 挂接', async () => {
    const result = await importBytes(
      {
        fileName: '支付宝交易明细.csv',
        bytes: bytes([HEADER_2026, REFUND].join('\n')),
      },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.txns[0]?.flowType).toBe('refund')
    expect(result.decisions[0]?.action).toBe('accept')
    expect(result.decisions[0]?.dropReason).toBeUndefined()
  })

  it('老版「成功退款（元）」列保持老口径：整笔按 refunded 删除', async () => {
    const legacyHeader =
      '交易号,商家订单号,交易创建时间,付款时间,最近修改时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,服务费（元）,成功退款（元）,备注,资金状态'
    const legacyRow =
      'T9,M9,2026-11-26 17:54:25,2026-11-26 17:54:25,2026-11-26 17:54:25,其他,即时到账交易,某店,夹克,122.57,支出,交易成功,0.00,122.57,,已支出'

    const result = await importBytes(
      { fileName: 'alipay_record.csv', bytes: bytes([legacyHeader, legacyRow].join('\n')) },
      new MemoryRepo(),
      { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' },
    )

    expect(result.decisions).toHaveLength(1)
    expect(result.decisions[0]?.action).toBe('drop')
    expect(result.decisions[0]?.dropReason).toBe('refunded')
  })

  it('增量重导：父行已入库判 duplicate，新出现的退款回执照常入账并在写库后挂回原支出', async () => {
    const repo = new MemoryRepo()
    const opts = { parsers: [new AlipayParser()], now: () => '2026-11-28T00:00:00.000Z' }

    // 第一次导入：只有消费行，确认入库
    const first = await importBytes(
      { fileName: '支付宝交易明细.csv', bytes: bytes([HEADER_2026, SPEND].join('\n')) },
      repo,
      opts,
    )
    await commitDecisions(
      first.txns,
      first.decisions.map((decision) => ({ ...decision, state: 'confirmed' as const })),
      repo,
    )
    const parent = (await repo.listEntries())[0]!
    expect(parent.flowType).toBe('expense')

    // 平台后来补了一笔退款回执（沿用原单号加后缀）：整份账单重导，
    // 父行这一轮必然判 duplicate，回执不能跟着被 drop，否则永久丢失。
    const refundWithOrder = REFUND.replace(',T2,', ',T1_9_9,')
    const second = await importBytes(
      {
        fileName: '支付宝交易明细-重导.csv',
        bytes: bytes([HEADER_2026, SPEND, refundWithOrder].join('\n')),
      },
      repo,
      opts,
    )
    expect(second.decisions[0]?.dropReason).toBe('duplicate')
    expect(second.decisions[1]?.action).toBe('accept')

    // 审核页提交后跑一次自动配对（main.pairRefundsNow 同一条路径）
    await commitDecisions(
      second.txns,
      second.decisions.map((decision) => ({ ...decision, state: 'confirmed' as const })),
      repo,
    )
    await applyRefundPairs(repo, pairRefunds(await repo.listEntries()))

    const entries = await repo.listEntries()
    const receipt = entries.find((item) => item.flowType === 'refund')!
    expect(receipt.refundOf).toBe(parent.id)
    expect(totalsOf(entries).netExpenseCents).toBe(0)
  })
})
