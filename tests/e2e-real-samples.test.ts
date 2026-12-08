import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { createDefaultParsers } from '../src/core/ingest/index'
import { tierOf } from '../src/core/review/index'
import { importBytes } from '../src/core/pipeline/index'
import { MemoryRepo } from '../src/core/store/index'
import { entryFromTxn } from '../src/core/entry/from-txn'
import { totalsOf } from '../src/core/ledger/stats'

/**
 * 真实账单端到端回归。
 *
 * `samples/` 在 .gitignore 里，CI 上没有样本时会整组跳过——
 * 这仍然比"零断言的 dump"有价值：本地每次跑都能验证真实数据没被改坏。
 */
const SAMPLE = 'samples/wechat-2026-11.xlsx'
const HAS_SAMPLE = existsSync(SAMPLE)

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
  it('141 笔全部解析，退款回执和原支出同生共死', async () => {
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

    // 2026 版没有「成功退款（元）」列：9 笔退款回执按 refund 入账，
    // 不能再按 transfer + refunded 整笔删掉（P1-5）
    const refunds = result.txns.filter((txn) => txn.flowType === 'refund')
    expect(refunds).toHaveLength(9)

    // 金额 > 0 的退款回执，原支出都是「交易关闭」并被删 → 回执一并删除；
    // 3 笔 0 元回执的原支出是「支付成功」（0 元先用后付/0 元订单），按
    // 「原支出 accept 则保留」的规则留下，不影响净额。
    for (const refund of refunds) {
      const decision = result.decisions.find((item) => item.txnId === refund.id)
      if (refund.amountCents > 0) {
        expect(decision?.action).toBe('drop')
        expect(decision?.dropReason).toBe('refunded')
      } else {
        expect(decision?.action).toBe('accept')
      }
    }

    // 净支出回到 1963.25 元：9 笔退款回执不再凭空冲减
    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2026-11-28T00:00:00.000Z'))
    const totals = totalsOf(entries)
    expect(totals.expenseCents).toBe(196325)
    expect(totals.refundCents).toBe(0)
    expect(totals.netExpenseCents).toBe(196325)

    // 本轮：商家订单号等未映射列进 extraFields，不被归一化丢掉
    const withMerchantOrder = result.txns.some(
      (txn) => (txn.extraFields?.['商家订单号'] ?? '') !== '',
    )
    expect(withMerchantOrder).toBe(true)
  })
})
