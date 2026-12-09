import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { createDefaultParsers } from '../src/core/ingest/index'
import { tierOf } from '../src/core/review/index'
import { importBytes } from '../src/core/pipeline/index'
import { MemoryRepo } from '../src/core/store/index'
import { entryFromTxn } from '../src/core/entry/from-txn'
import { totalsOf } from '../src/core/ledger/stats'
import { pairRefunds } from '../src/core/refund/pair'

/**
 * 真实账单端到端回归。
 *
 * `samples/` 在 .gitignore 里，CI 上没有样本时会整组跳过——
 * 这仍然比"零断言的 dump"有价值：本地每次跑都能验证真实数据没被改坏。
 */
const SAMPLE = 'samples/wechat-2026-11.xlsx'
const HAS_SAMPLE = existsSync(SAMPLE)

const WECHAT_PARTIAL_SAMPLE = 'samples/wechat-2025-12.xlsx'
const HAS_WECHAT_PARTIAL_SAMPLE = existsSync(WECHAT_PARTIAL_SAMPLE)

describe.skipIf(!HAS_WECHAT_PARTIAL_SAMPLE)('真实微信部分退款账单 → 完整管线', () => {
  it('「已退款(¥X)」的支出保留，退款按状态金额挂回原单', async () => {
    const bytes = new Uint8Array(readFileSync(WECHAT_PARTIAL_SAMPLE))
    const result = await importBytes(
      { fileName: 'wechat-2025-12.xlsx', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )

    const decisionOf = (txnId: string) =>
      result.decisions.find((decision) => decision.txnId === txnId)

    // 微信把部分退款写在支出行的状态里：这笔只退了 ¥2.00 / ¥5.00 ……，
    // 整笔删掉会让这笔消费凭空消失
    const partial = result.txns.filter(
      (txn) => txn.flowType === 'expense' && /已退款\(¥/.test(txn.sourceStatus ?? ''),
    )
    expect(partial).toHaveLength(6)
    for (const txn of partial) {
      const decision = decisionOf(txn.id)
      expect(decision?.action).toBe('accept')
      expect(decision?.dropReason).toBeUndefined()
    }

    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2025-12-31T00:00:00.000Z'))

    // 三笔曾经按「金额最接近」挂错的部分退款：退款额 → 真正的原单金额
    const pairs = pairRefunds(entries)
    const parentAmountOf = (refundCents: number): number | undefined => {
      const pair = pairs.find((item) => item.amountCents === refundCents)
      return entries.find((entry) => entry.id === pair?.expenseId)?.amountCents
    }
    expect(parentAmountOf(200)).toBe(1897)
    expect(parentAmountOf(500)).toBe(888)
    expect(parentAmountOf(3752)).toBe(3848)
    // 12-06 那笔 16.63 的退款金额离 18.61 最近，但 18.61 的状态写着「已退款(¥3.00)」，
    // 它只留给 3.00 那条
    expect(parentAmountOf(300)).toBe(1861)
    // 这三笔都是状态匹配出来的，不是「同商户 + 金额最接近」
    for (const refundCents of [200, 500, 3752, 2602, 2488, 300]) {
      const pair = pairs.find((item) => item.amountCents === refundCents)
      expect(pair?.via).toBe('status')
    }
  })
})

const ALIPAY_SAMPLE = 'samples/支付宝交易明细(20260827-20261127).csv'
const HAS_ALIPAY_SAMPLE = existsSync(ALIPAY_SAMPLE)

describe.skipIf(!HAS_SAMPLE)('真实微信账单 → 完整管线', () => {
  it('62 笔全部解析，关键判定符合预期', async () => {
    const bytes = new Uint8Array(readFileSync(SAMPLE))
    const repo = new MemoryRepo()
    const result = await importBytes(
      { fileName: 'wechat-2026-11.xlsx', bytes },
      repo,
      { parsers: createDefaultParsers() },
    )

    expect(result.stats.total).toBe(62)
    expect(result.failedRows).toEqual([])

    const byMerchant = (name: string) =>
      result.txns.find((txn) => txn.merchant === name)

    // 个人微信转账必须被判 transfer，不能算成收入或消费
    const personal = byMerchant('出门记得带雨伞')
    expect(personal?.flowType).toBe('transfer')

    // 鸩 -161：交易类型是「转账」，理由不能被支付方式「零钱通」带偏成理财申赎
    const zhen = byMerchant('鸩')
    expect(zhen?.flowType).toBe('transfer')
    const zhenDecision = result.decisions.find((d) => d.txnId === zhen?.id)
    expect(zhenDecision?.dropReason).not.toBe('wealth')

    // 拼多多现金红包是收入，不能分到「购物」
    const redpacket = result.txns.find((txn) =>
      txn.merchant.includes('领更多现金红包'),
    )
    expect(redpacket?.flowType).toBe('income')
    expect(redpacket?.categoryId).toBe('cat_income_redpacket')

    // 删除和合并不允许进绿色区
    for (const decision of result.decisions) {
      if (decision.action === 'drop' || decision.action === 'merge') {
        expect(tierOf(decision)).not.toBe('green')
      }
    }

    // 本轮：商户单号进 extraFields，交易单号仍落 externalId
    const withMerchantOrder = result.txns.some(
      (txn) => (txn.extraFields?.['商户单号'] ?? '') !== '',
    )
    expect(withMerchantOrder).toBe(true)

    // P0-2 回归：成对退款的支出行与退款行都保留，净支出才是真实值。
    // 旧实现删掉 5 笔支出、留下 5 笔退款，净支出少算 181.77 元。
    const refundedExpenses = result.txns.filter(
      (txn) => txn.flowType === 'expense' && txn.sourceStatus === '已全额退款',
    )
    expect(refundedExpenses).toHaveLength(5)
    for (const txn of refundedExpenses) {
      const decision = result.decisions.find((item) => item.txnId === txn.id)
      expect(decision?.action).toBe('accept')
      expect(decision?.dropReason).toBeUndefined()
    }

    const accepted = new Set(
      result.decisions.filter((d) => d.action === 'accept').map((d) => d.txnId),
    )
    const spending = result.txns
      .filter((txn) => accepted.has(txn.id) && txn.flowType === 'expense')
      .reduce((sum, txn) => sum + txn.amountCents, 0)
    const refunded = result.txns
      .filter((txn) => accepted.has(txn.id) && txn.flowType === 'refund')
      .reduce((sum, txn) => sum + txn.amountCents, 0)
    expect(spending - refunded).toBe(90_549)
  })
})

describe.skipIf(!HAS_ALIPAY_SAMPLE)('真实支付宝 2026 账单 → 完整管线', () => {
  it('141 笔全部解析，交易关闭但有退款回执的原单救回，净额不变', async () => {
    const bytes = new Uint8Array(readFileSync(ALIPAY_SAMPLE))
    const result = await importBytes(
      { fileName: '支付宝交易明细(20260827-20261127).csv', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers(), now: () => '2026-11-28T00:00:00.000Z' },
    )

    // 样本开头自带「共141笔记录」，解析后一笔不少、一行不坏
    expect(result.stats.total).toBe(141)
    expect(result.failedRows).toEqual([])
    expect(result.txns).toHaveLength(141)

    const decisionOf = (txnId: string) =>
      result.decisions.find((decision) => decision.txnId === txnId)

    // 2026 版没有「成功退款（元）」列：9 笔退款回执按 refund 入账
    const refunds = result.txns.filter((txn) => txn.flowType === 'refund')
    expect(refunds).toHaveLength(9)

    // 金额 > 0 的 6 条回执：原单是「交易关闭」，父行救回、回执保留，界面上
    // 才会出现「父行 + 退款子行 + 净 0.00」；净额与旧口径一致
    const positive = refunds.filter((refund) => refund.amountCents > 0)
    expect(positive).toHaveLength(6)
    for (const refund of positive) {
      expect(decisionOf(refund.id)?.action).toBe('accept')
    }

    // 0 元回执（先用后付）不动钱，不入账
    const zero = refunds.filter((refund) => refund.amountCents === 0)
    expect(zero).toHaveLength(3)
    for (const refund of zero) {
      expect(decisionOf(refund.id)?.action).toBe('drop')
      expect(decisionOf(refund.id)?.dropReason).toBe('refunded')
    }

    // 6 笔「交易关闭」的原单全部救回
    const closed = result.txns.filter(
      (txn) => txn.flowType === 'expense' && txn.sourceStatus === '交易关闭',
    )
    expect(closed).toHaveLength(6)
    for (const txn of closed) {
      expect(decisionOf(txn.id)?.action).toBe('accept')
    }

    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2026-11-28T00:00:00.000Z'))

    const totals = totalsOf(entries)
    expect(totals.expenseCents).toBe(410486)
    expect(totals.refundCents).toBe(214161)
    expect(totals.netExpenseCents).toBe(196325)

    // 6 条回执全部按订单号（原单号 + _ 后缀）挂回原单
    const pairs = pairRefunds(entries)
    expect(pairs).toHaveLength(6)
    expect(pairs.every((pair) => pair.via === 'order')).toBe(true)

    // 本轮：商家订单号等未映射列进 extraFields，不被归一化丢掉
    const withMerchantOrder = result.txns.some(
      (txn) => (txn.extraFields?.['商家订单号'] ?? '') !== '',
    )
    expect(withMerchantOrder).toBe(true)
  })
})
