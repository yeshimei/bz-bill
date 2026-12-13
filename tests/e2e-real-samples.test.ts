import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { createDefaultParsers } from '../src/core/ingest/index'
import { tierOf } from '../src/core/review/index'
import { groupPane } from '../src/core/review/pane-groups'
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

    // 个人微信转账：原始判定仍是 transfer（来源行没被支付方式带偏）。
    // 自动判定层会把「单边、小额、无本金」的组直接按方向定下来，
    // 这时 txn.flowType 会被改写成收入 / 支出，但绝不会是 wealth。
    const personal = byMerchant('出门记得带雨伞')
    expect(['transfer', 'income', 'expense']).toContain(personal?.flowType)

    // 鸩 -161：交易类型是「转账」，不能被支付方式「零钱通」带偏成理财申赎
    const zhen = byMerchant('鸩')
    const zhenDecision = result.decisions.find((d) => d.txnId === zhen?.id)
    expect(zhenDecision?.dropReason).not.toBe('wealth')
    expect(['transfer', 'expense']).toContain(zhen?.flowType)

    // 拼多多现金红包是收入，不能分到「购物」
    const redpacket = result.txns.find((txn) =>
      txn.merchant.includes('领更多现金红包'),
    )
    expect(redpacket?.flowType).toBe('income')
    expect(redpacket?.categoryId).toBe('cat_income_redpacket')

    // 删除和合并不允许进绿色区；唯一例外是 auto（系统已按高可信规则定死）
    for (const decision of result.decisions) {
      if (decision.action === 'drop' || decision.action === 'merge') {
        if (decision.auto === true) continue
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
    // 90_549 是「只算商户消费」时的净支出；自动判定层把鸩的两笔单边转账
    // （161 + 58）按支出定下来后，净支出多 219 元，即 112_449 分。
    expect(spending - refunded).toBe(112_449)

    // 审核自动化：明确业态词/平台标签不再逐张问；只剩 4 个真正未知的商户。
    const yellowCards = groupPane({ txns: result.txns, decisions: result.decisions, pane: 'yellow' })
    expect(yellowCards.map((card) => card.name).sort()).toEqual(
      ['候妮·', '宁夏18637469965', '王紫烟', '链动小铺'].sort(),
    )
    const orangeCards = groupPane({ txns: result.txns, decisions: result.decisions, pane: 'orange' })
    expect(orangeCards).toHaveLength(1)
  })
})

describe.skipIf(!HAS_ALIPAY_SAMPLE)('真实支付宝 2026 账单 → 完整管线', () => {
  it('141 笔全部解析，交易关闭与退款回执同生共死，净额不变', async () => {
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

    // 2026 版没有「成功退款（元）」列：9 笔退款回执按 refund 归一化
    const refunds = result.txns.filter((txn) => txn.flowType === 'refund')
    expect(refunds).toHaveLength(9)

    // 金额 > 0 的 6 条回执：原单是「交易关闭」，两行都不入账——
    // 否则账本里会出现「支出 + 退款」互相抵消的一对，原支出虚增。
    const positive = refunds.filter((refund) => refund.amountCents > 0)
    expect(positive).toHaveLength(6)
    for (const refund of positive) {
      expect(decisionOf(refund.id)?.action).toBe('drop')
    }

    // 0 元回执（先用后付）不动钱，不入账
    const zero = refunds.filter((refund) => refund.amountCents === 0)
    expect(zero).toHaveLength(3)
    for (const refund of zero) {
      expect(decisionOf(refund.id)?.action).toBe('drop')
      expect(decisionOf(refund.id)?.dropReason).toBe('refunded')
    }

    // 6 笔「交易关闭」的原单全部删除，不再救回
    const closed = result.txns.filter(
      (txn) => txn.flowType === 'expense' && txn.sourceStatus === '交易关闭',
    )
    expect(closed).toHaveLength(6)
    for (const txn of closed) {
      expect(decisionOf(txn.id)?.action).toBe('drop')
      expect(decisionOf(txn.id)?.dropReason).toBe('closed')
    }

    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2026-11-28T00:00:00.000Z'))

    const totals = totalsOf(entries)
    // 6 笔「交易关闭」原单及其回执都不入账：支出与退款各少 214,161，净额不变
    expect(totals.expenseCents).toBe(196325)
    expect(totals.refundCents).toBe(0)
    expect(totals.netExpenseCents).toBe(196325)

    // 没有原单可挂的退款回执一条都不留下
    const pairs = pairRefunds(entries)
    expect(pairs).toHaveLength(0)

    // 本轮：商家订单号等未映射列进 extraFields，不被归一化丢掉
    const withMerchantOrder = result.txns.some(
      (txn) => (txn.extraFields?.['商家订单号'] ?? '') !== '',
    )
    expect(withMerchantOrder).toBe(true)

    // 审核自动化：词典模糊命中 + 平台同父类、业态词、软件服务词条全部自动，
    // 141 笔里不再有黄档/橙档需要用户逐张确认。
    expect(result.decisions.filter((decision) => tierOf(decision) === 'yellow')).toHaveLength(0)
    expect(result.decisions.filter((decision) => tierOf(decision) === 'orange')).toHaveLength(0)
  })
})

/**
 * 整年账单（2026-12-09 体检用）：
 * - 微信 2025 全年 1177 行：商户写法不同的 5 对退款（高德顺风车 3、京东 2）
 *   必须挂得上，否则父行被删、退款成孤儿；
 * - 支付宝 2026 全年 502 行：32 条 0 元占位行一条都不许进账本。
 */
const WECHAT_YEAR_SAMPLE = 'samples/wechat-2025-year.xlsx'
const HAS_WECHAT_YEAR_SAMPLE = existsSync(WECHAT_YEAR_SAMPLE)

describe.skipIf(!HAS_WECHAT_YEAR_SAMPLE)('真实微信整年账单 → 完整管线', () => {
  it('55 笔退款全部挂上父行，高德顺风车与京东的商户写法差异不再漏配', async () => {
    const bytes = new Uint8Array(readFileSync(WECHAT_YEAR_SAMPLE))
    const result = await importBytes(
      { fileName: 'wechat-2025-year.xlsx', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )

    expect(result.failedRows).toEqual([])
    expect(result.stats.total).toBe(1177)

    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2025-12-31T00:00:00.000Z'))

    const refunds = entries.filter((entry) => entry.flowType === 'refund')
    expect(refunds).toHaveLength(55)
    const pairs = pairRefunds(entries)
    expect(pairs).toHaveLength(55)

    // 高德打车（商品写「高德顺风车订单」）↔ 高德顺风车：3 对必须成立
    const gaode = pairs.filter((pair) => pair.amountCents === 1949 || pair.amountCents === 2353 || pair.amountCents === 3149)
    expect(gaode).toHaveLength(3)
    for (const pair of gaode) {
      expect(entries.find((entry) => entry.id === pair.expenseId)?.merchantKey).toBe('高德打车')
    }

    // 京东 100 元：两笔整额退款各配一笔整额父单，部分退款那笔不再抢伙伴
    const jdPairs = pairs.filter((pair) => pair.amountCents === 10000)
    expect(jdPairs).toHaveLength(2)
    for (const pair of jdPairs) {
      const parent = entries.find((entry) => entry.id === pair.expenseId)
      expect(parent?.sourceStatus).toBe('已全额退款')
    }

    // 12-05 那一簇：整额退款必须回到自己的父单，不再顺次错位
    const parentAmountOf = (refundCents: number, date: string): number | undefined => {
      const pair = pairs.find(
        (item) => item.amountCents === refundCents && entries.find((entry) => entry.id === item.refundId)?.date === date,
      )
      return entries.find((entry) => entry.id === pair?.expenseId)?.amountCents
    }
    expect(parentAmountOf(2270, '2025-12-05')).toBe(2270)
    expect(parentAmountOf(2666, '2025-12-05')).toBe(2666)
  })
})

/**
 * 公开历史样本：
 * - 2019 CSV / 旧版 xlsx 来自 double-entry-generator 的 example/wechat；
 * - FAQ 演示 xlsx 来自 run-liyi/wechatpay 的 sample/demo-bill.xlsx。
 * 用来防新编码 / 多 sheet 修复把老格式读坏；样本同样只在本地 samples/。
 */
const WECHAT_2019_CSV = 'samples/wechat-2019.csv'
const HAS_WECHAT_2019_CSV = existsSync(WECHAT_2019_CSV)
const WECHAT_OLD_XLSX = 'samples/wechat-old.xlsx'
const HAS_WECHAT_OLD_XLSX = existsSync(WECHAT_OLD_XLSX)
const WECHAT_DEMO_XLSX = 'samples/wechat-demo-runliyi.xlsx'
const HAS_WECHAT_DEMO_XLSX = existsSync(WECHAT_DEMO_XLSX)

describe.skipIf(!HAS_WECHAT_2019_CSV)('公开 2019 微信 CSV → 完整管线', () => {
  it('旧版说明行 + CSV 表头能整份解析', async () => {
    const bytes = new Uint8Array(readFileSync(WECHAT_2019_CSV))
    const result = await importBytes(
      { fileName: 'wechat-2019.csv', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )

    expect(result.failedRows).toEqual([])
    expect(result.stats.total).toBe(27)
    expect(result.txns).toHaveLength(27)
  })
})

describe.skipIf(!HAS_WECHAT_OLD_XLSX)('公开旧版微信 xlsx → 完整管线', () => {
  it('单 sheet 旧格式能整份解析', async () => {
    const bytes = new Uint8Array(readFileSync(WECHAT_OLD_XLSX))
    const result = await importBytes(
      { fileName: 'wechat-old.xlsx', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )

    expect(result.failedRows).toEqual([])
    expect(result.stats.total).toBe(27)
  })
})

describe.skipIf(!HAS_WECHAT_DEMO_XLSX)('公开演示版微信 xlsx → 完整管线', () => {
  it('2026 演示账单能整份解析', async () => {
    const bytes = new Uint8Array(readFileSync(WECHAT_DEMO_XLSX))
    const result = await importBytes(
      { fileName: 'wechat-demo-runliyi.xlsx', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )

    expect(result.failedRows).toEqual([])
    expect(result.stats.total).toBe(20)
  })
})

const ALIPAY_YEAR_SAMPLE = 'samples/alipay-2026-year.csv'
const HAS_ALIPAY_YEAR_SAMPLE = existsSync(ALIPAY_YEAR_SAMPLE)

describe.skipIf(!HAS_ALIPAY_YEAR_SAMPLE)('真实支付宝整年账单 → 完整管线', () => {
  it('32 条 0 元占位行全部不入账，38 笔退款仍按订单号挂清', async () => {
    const bytes = new Uint8Array(readFileSync(ALIPAY_YEAR_SAMPLE))
    const result = await importBytes(
      { fileName: '支付宝交易明细(20260101-20261209).csv', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers(), now: () => '2026-12-09T00:00:00.000Z' },
    )

    expect(result.failedRows).toEqual([])
    expect(result.stats.total).toBe(502)

    // 0 元支出（先用后付下单、医保不含自费、0 元商品）一条都不进账本
    const zeroSpends = result.txns.filter(
      (txn) => txn.amountCents === 0 && txn.flowType === 'expense',
    )
    expect(zeroSpends).toHaveLength(32)
    for (const txn of zeroSpends) {
      const decision = result.decisions.find((item) => item.txnId === txn.id)
      expect(decision?.action).toBe('drop')
      expect(decision?.dropReason).toBe('invalid')
    }

    const accepted = new Set(
      result.decisions.filter((decision) => decision.action === 'accept').map((decision) => decision.txnId),
    )
    const entries = result.txns
      .filter((txn) => accepted.has(txn.id))
      .map((txn) => entryFromTxn(txn, '2026-12-09T00:00:00.000Z'))
    expect(entries.filter((entry) => entry.amountCents === 0)).toEqual([])

    const pairs = pairRefunds(entries)
    expect(pairs).toHaveLength(20)
    expect(pairs.every((pair) => pair.via === 'order')).toBe(true)

    // 「交易关闭」父单不再救回：一条都不进账本，退款回执也一并忽略
    const closed = entries.filter(
      (entry) => entry.flowType === 'expense' && entry.sourceStatus === '交易关闭',
    )
    expect(closed).toHaveLength(0)
  })
})
