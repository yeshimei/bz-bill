import { describe, expect, it } from 'vitest'

import { pairRefunds } from '../src/core/refund/pair'
import type { Entry } from '../src/core/model/types'

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    batchId: 'b',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: id,
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('pairRefunds', () => {
  it('同商户、金额相等、退款在消费之后 → 配对', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])
    expect(pairs).toEqual([{ refundId: 'r1', expenseId: 'e1', amountCents: 10000, score: 1, via: 'fuzzy' }])
  })

  it('部分退款也能配，优先金额最接近的那笔', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 5000 }),
      entry('e2', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 9000,
        date: '2026-11-06',
        occurredAt: '2026-11-06T12:00:00+08:00',
      }),
    ])
    expect(pairs[0]?.expenseId).toBe('e2')
  })

  it('退款早于消费、超过时间窗、不同商户都不配', () => {
    expect(
      pairRefunds([
        entry('e1'),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-10-01',
          occurredAt: '2026-10-01T12:00:00+08:00',
        }),
      ]),
    ).toEqual([])

    expect(
      pairRefunds([
        entry('e1', { date: '2026-01-01', occurredAt: '2026-01-01T12:00:00+08:00' }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-03-01',
          occurredAt: '2026-03-01T12:00:00+08:00',
        }),
      ]),
    ).toEqual([])

    expect(
      pairRefunds([
        entry('e1', { merchant: '京东', merchantKey: '京东' }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          merchant: '淘宝',
          merchantKey: '淘宝',
        }),
      ]),
    ).toEqual([])
  })

  it('已配过的不再重复配', () => {
    const pairs = pairRefunds([
      entry('e1'),
      entry('r1', { flowType: 'refund', direction: 'in', refundOf: 'e1' }),
    ])
    expect(pairs).toEqual([])
  })

  it('refundOf 指向的支出已删除 → 报 orphan 记录，且不按金额猜配到别的支出', () => {
    const pairs = pairRefunds([
      // 另一笔同额同商户的支出：没有 orphan 标记时会被「金额最接近」猜配
      entry('e9', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        refundOf: 'ghost',
      }),
    ])

    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'ghost', amountCents: 10000, score: 0, via: 'orphan', orphan: true },
    ])
  })

  it('skipLinked:false 时，已挂上且规则仍配到同一笔的退款保留在结果里（供自动 / 手动反推）', () => {
    const pairs = pairRefunds(
      [entry('e1'), entry('r1', { flowType: 'refund', direction: 'in', refundOf: 'e1' })],
      { skipLinked: false },
    )
    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'e1', amountCents: 10000, score: 1, via: 'fuzzy' },
    ])
  })

  it('一笔支出可以被多次部分退款各配一次', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', { flowType: 'refund', direction: 'in', amountCents: 3000, date: '2026-11-03' }),
      entry('r2', { flowType: 'refund', direction: 'in', amountCents: 7000, date: '2026-11-04' }),
    ])
    expect(pairs.map((pair) => pair.refundId).sort()).toEqual(['r1', 'r2'])
    expect(new Set(pairs.map((pair) => pair.expenseId))).toEqual(new Set(['e1']))
  })

  it('商户名互相包含也算同商户：拼多多平台商户 ↔ 拼多多', () => {
    // 真实微信账单：支出行交易对方是「拼多多」，退款行是「拼多多平台商户」
    const pairs = pairRefunds([
      entry('e1', {
        merchant: '拼多多',
        merchantKey: '拼多多',
        amountCents: 1275,
        date: '2026-10-25',
        occurredAt: '2026-10-25T12:00:00+08:00',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        amountCents: 1275,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])

    expect(pairs).toHaveLength(1)
    expect(pairs[0]?.expenseId).toBe('e1')
  })

  // P1-7：账本里已挂 refundOf 的退款必须占额度，否则每次全表重跑都会
  // 把新退款挂到已经退满的支出上，父行净额变负。
  it('账本里已挂的退款占用额度：已退 8000 后，5000 的退款不再配到同一笔支出', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 8000,
        date: '2026-11-03',
        refundOf: 'e1',
      }),
      entry('r2', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 5000,
        date: '2026-11-04',
      }),
    ])

    expect(pairs).toEqual([])
  })

  it('已挂 8000 的支出只能再配 2000：正好用满，超 1 分的不配', () => {
    const pairs = pairRefunds([
      entry('e1', { amountCents: 10000 }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 8000,
        date: '2026-11-03',
        refundOf: 'e1',
      }),
      entry('r3', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 2000,
        date: '2026-11-04',
      }),
      entry('r4', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 1,
        date: '2026-11-05',
      }),
    ])

    expect(pairs).toEqual([{ refundId: 'r3', expenseId: 'e1', amountCents: 2000, score: 0.2, via: 'fuzzy' }])
  })

  it('状态点名了别的退款额：这笔支出留给它，不被金额相近的退款抢走', () => {
    const parent = entry('e1', {
      amountCents: 1861,
      date: '2026-12-06',
      occurredAt: '2026-12-06T09:00:00+08:00',
      sourceStatus: '已退款(¥3.00)',
      merchant: '拼多多平台商户',
      merchantKey: '拼多多平台商户',
    })
    const pairs = pairRefunds([
      parent,
      // 12-06 的 16.63 退款：金额离 18.61 最近，旧口径会把父行抢走
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 1663,
        date: '2026-12-06',
        occurredAt: '2026-12-06T20:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
      entry('r2', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 300,
        date: '2026-12-09',
        occurredAt: '2026-12-09T20:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
    ])

    const byRefund = new Map(pairs.map((pair) => [pair.refundId, pair]))
    expect(byRefund.get('r2')).toMatchObject({ expenseId: 'e1', via: 'status' })
    expect(byRefund.get('r1')?.expenseId).not.toBe('e1')
  })

  it('订单号一致：即使商户名不同也配上，渠道记 order', () => {
    const pairs = pairRefunds([
      entry('e1', { merchant: '小店', merchantKey: '小店', externalId: 'ODN-1001' }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
        merchant: '退款客服',
        merchantKey: '退款客服',
        externalId: 'ODN-1001',
      }),
    ])
    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'e1', amountCents: 10000, score: 1, via: 'order' },
    ])
  })

  it('支付宝订单号不同：商户金额都相同也不配', () => {
    expect(
      pairRefunds([
        entry('e1', {
          externalId: 'A',
          sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
        }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-11-05',
          occurredAt: '2026-11-05T12:00:00+08:00',
          externalId: 'B',
          sourceRef: { source: 'alipay', batchId: 'b', rowNo: 2 },
        }),
      ]),
    ).toEqual([])
  })

  it('订单号一致但超过 30 天窗口：单号优先，仍配上', () => {
    const pairs = pairRefunds([
      entry('e1', {
        date: '2026-08-01',
        occurredAt: '2026-08-01T12:00:00+08:00',
        externalId: 'X9',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
        externalId: 'X9',
      }),
    ])
    expect(pairs[0]?.expenseId).toBe('e1')
    expect(pairs[0]?.via).toBe('order')
  })

  it('手工录入的退款不参与自动配对，仍走手动挂接', () => {
    expect(
      pairRefunds([
        entry('e1', { merchant: '甲', merchantKey: '甲' }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          amountCents: 10000,
          date: '2026-11-05',
          sourceRef: { source: 'manual', batchId: 'b', rowNo: 2 },
        }),
      ]),
    ).toEqual([])
  })

  it('没有订单号：走商户 + 金额 + 时间弱配，渠道记 fuzzy', () => {
    const pairs = pairRefunds([
      entry('e1', { merchant: '京东', merchantKey: '京东' }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 10000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])
    expect(pairs[0]?.via).toBe('fuzzy')
  })

  it('同名桶里只有超期支出时，仍能配到包含名的近期支出', () => {
    // 真实账本：拼多多平台商户还有 9 月的旧支出，退款 11-05 只能配 10-25 的「拼多多」
    const pairs = pairRefunds([
      entry('old', {
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        amountCents: 1000,
        date: '2026-09-01',
        occurredAt: '2026-09-01T12:00:00+08:00',
      }),
      entry('e1', {
        merchant: '拼多多',
        merchantKey: '拼多多',
        amountCents: 1275,
        date: '2026-10-25',
        occurredAt: '2026-10-25T12:00:00+08:00',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        amountCents: 1275,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])

    expect(pairs).toHaveLength(1)
    expect(pairs[0]?.expenseId).toBe('e1')
  })

  // 真实支付宝 2026 账单：退款回执的交易订单号是「原单号_两段后缀」，
  // 逐字比较永远配不上，只能认前缀。
  it('支付宝退款回执订单号带 _ 后缀：仍按订单号配回原单，不受 30 天窗口限制', () => {
    const pairs = pairRefunds([
      entry('e1', {
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
        externalId: '2026111023001188641427315628',
        amountCents: 12257,
        date: '2026-06-01',
        occurredAt: '2026-06-01T12:00:00+08:00',
        merchant: '某店',
        merchantKey: '某店',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 2 },
        externalId: '2026111023001188641427315628_3316567227015028293_294526346948537286',
        amountCents: 12257,
        date: '2026-11-17',
        occurredAt: '2026-11-17T12:00:00+08:00',
        merchant: '某店',
        merchantKey: '某店',
      }),
    ])

    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'e1', amountCents: 12257, score: 1, via: 'order' },
    ])
  })

  // 真实微信账单：部分退款在原单状态里就写着金额「已退款(¥2.00)」，
  // 靠这个金额能精确认父行；按「金额最接近」会错挂到 2.36 那笔。
  it('微信「已退款(¥2.00)」按状态金额配回真正那笔，而不是金额最接近的', () => {
    const pairs = pairRefunds([
      entry('e_small', {
        amountCents: 236,
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        date: '2026-12-05',
        occurredAt: '2026-12-05T12:00:00+08:00',
        sourceStatus: '支付成功',
      }),
      entry('e_real', {
        amountCents: 1897,
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        date: '2026-12-08',
        occurredAt: '2026-12-08T12:00:00+08:00',
        sourceStatus: '已退款(¥2.00)',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 200,
        date: '2026-12-10',
        occurredAt: '2026-12-10T12:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        // 微信退款行有自己的交易单号，与支出行天然不同
        externalId: '50300005442026121012187084684',
      }),
    ])

    expect(pairs).toHaveLength(1)
    expect(pairs[0]?.expenseId).toBe('e_real')
    expect(pairs[0]?.via).toBe('status')
  })

  it('状态金额对不上时：不硬配，也不让弱配抢走这笔，改配别的同商户支出', () => {
    const pairs = pairRefunds([
      entry('e_real', {
        amountCents: 1897,
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        date: '2026-12-08',
        occurredAt: '2026-12-08T12:00:00+08:00',
        sourceStatus: '已退款(¥2.00)',
      }),
      // 另一笔同商户支出，状态里没写退款额，可以接这笔 5.00 的退款
      entry('e_free', {
        amountCents: 767,
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        date: '2026-12-09',
        occurredAt: '2026-12-09T12:00:00+08:00',
        sourceStatus: '支付成功',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 500,
        date: '2026-12-10',
        occurredAt: '2026-12-10T12:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
    ])

    expect(pairs[0]?.via).toBe('fuzzy')
    expect(pairs[0]?.expenseId).toBe('e_free')
  })

  // 真实微信账单：支出行交易对方是「高德打车」，商品写「高德顺风车订单」；
  // 退款行交易对方是「高德顺风车」。名字不构成包含关系，只有商品里能对上。
  it('退款行商户写在支出商品里也算同一家：高德打车 ↔ 高德顺风车', () => {
    const pairs = pairRefunds([
      entry('e1', {
        amountCents: 1949,
        date: '2025-06-13',
        occurredAt: '2025-06-13T09:00:00+08:00',
        merchant: '高德打车',
        merchantKey: '高德打车',
        description: '高德顺风车订单',
        sourceStatus: '已全额退款',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 1949,
        date: '2025-06-13',
        occurredAt: '2025-06-13T20:00:00+08:00',
        merchant: '高德顺风车',
        merchantKey: '高德顺风车',
      }),
    ])

    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'e1', amountCents: 1949, score: 1, via: 'fuzzy' },
    ])
  })

  // 真实微信账单 2025-12-05：21.65 的退款行排在前面，先按「金额最接近」
  // 占了 22.70 父单的额度，整额的 22.70 / 26.66 退款只能往下挤到别的单上，
  // 三笔支出的「已退」徽章全错位。整额相等的必须优先。
  it('整额退款优先：金额更小、排得更前的退款不抢走整额父单', () => {
    const pairs = pairRefunds([
      entry('e3300', {
        amountCents: 3300,
        date: '2025-12-04',
        occurredAt: '2025-12-04T22:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        sourceStatus: '支付成功',
      }),
      entry('e2666', {
        amountCents: 2666,
        date: '2025-12-05',
        occurredAt: '2025-12-05T09:10:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        sourceStatus: '已全额退款',
      }),
      entry('e2270', {
        amountCents: 2270,
        date: '2025-12-05',
        occurredAt: '2025-12-05T11:10:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        sourceStatus: '已全额退款',
      }),
      entry('r2165', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 2165,
        date: '2025-12-06',
        occurredAt: '2025-12-06T20:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
      entry('r2270', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 2270,
        date: '2025-12-05',
        occurredAt: '2025-12-05T20:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
      entry('r2666', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 2666,
        date: '2025-12-05',
        occurredAt: '2025-12-05T21:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
    ])

    const byRefund = new Map(pairs.map((pair) => [pair.refundId, pair]))
    expect(byRefund.get('r2270')?.expenseId).toBe('e2270')
    expect(byRefund.get('r2666')?.expenseId).toBe('e2666')
    expect(byRefund.get('r2165')?.expenseId).not.toBe('e2270')
  })

  it('同商户只有一笔状态点名的支出：金额对不上就不配，不硬挂', () => {
    const pairs = pairRefunds([
      entry('e_real', {
        amountCents: 1897,
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
        date: '2026-12-08',
        occurredAt: '2026-12-08T12:00:00+08:00',
        sourceStatus: '已退款(¥2.00)',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        amountCents: 500,
        date: '2026-12-10',
        occurredAt: '2026-12-10T12:00:00+08:00',
        merchant: '拼多多平台商户',
        merchantKey: '拼多多平台商户',
      }),
    ])

    expect(pairs).toEqual([])
  })

  it('支付宝交易订单号不同、商家订单号相同：仍按 order 强配（支持部分退款）', () => {
    const secondary = 'T200P3316567227015028293'
    const pairs = pairRefunds([
      entry('e1', {
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
        externalId: '2026111022001400000000000001',
        extraFields: { 商家订单号: secondary },
        amountCents: 10000,
        merchant: '便利店',
        merchantKey: '便利店',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 2 },
        externalId: '2026111022001400000000009999_3316567227015028293_294526346948537286',
        extraFields: { 商家订单号: secondary },
        amountCents: 3000,
        date: '2026-11-17',
        occurredAt: '2026-11-17T12:00:00+08:00',
        merchant: '退款受理',
        merchantKey: '退款受理',
      }),
    ])

    expect(pairs).toEqual([
      { refundId: 'r1', expenseId: 'e1', amountCents: 3000, score: 0.3, via: 'order' },
    ])
  })

  it('微信商户单号是短垃圾值（如「28」）：不当强键，仍按商户金额弱配', () => {
    const pairs = pairRefunds([
      entry('e1', {
        sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
        externalId: '4200000000000000000000000001',
        extraFields: { 商户单号: '28' },
        merchant: '美团',
        merchantKey: '美团',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'wechat', batchId: 'b', rowNo: 2 },
        externalId: '5030000000000000000000000002',
        extraFields: { 商户单号: '28' },
        merchant: '美团',
        merchantKey: '美团',
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
      }),
    ])

    expect(pairs).toHaveLength(1)
    expect(pairs[0]?.via).toBe('fuzzy')
  })

  it('次单号命中但原单额度不够：不回落到同商户弱配去猜别的支出', () => {
    const secondary = 'XP1326259356'
    const pairs = pairRefunds([
      entry('e1', {
        sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
        externalId: '4200000000000000000000000001',
        extraFields: { 商户单号: secondary },
        amountCents: 5000,
        merchant: '京东',
        merchantKey: '京东',
      }),
      entry('e2', {
        sourceRef: { source: 'wechat', batchId: 'b', rowNo: 2 },
        externalId: '4200000000000000000000000002',
        amountCents: 6000,
        merchant: '京东',
        merchantKey: '京东',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'wechat', batchId: 'b', rowNo: 3 },
        externalId: '5030000000000000000000000003',
        extraFields: { 商户单号: secondary },
        amountCents: 6000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
        merchant: '京东',
        merchantKey: '京东',
      }),
    ])

    expect(pairs).toEqual([])
  })

  it('同一商家订单号的多笔部分退款累计挂原支出：带空白仍匹配，超出额度不再配', () => {
    const secondary = 'T200P3316568847018164686'
    const pairs = pairRefunds([
      entry('e1', {
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
        externalId: '2026110122001400000000000001',
        extraFields: { 商家订单号: secondary },
        amountCents: 10000,
        merchant: '旗舰店',
        merchantKey: '旗舰店',
      }),
      entry('r1', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 2 },
        externalId: '2026110122001400000000000001_1',
        extraFields: { 商家订单号: secondary },
        amountCents: 3000,
        date: '2026-11-05',
        occurredAt: '2026-11-05T12:00:00+08:00',
        merchant: '退款客服',
        merchantKey: '退款客服',
      }),
      entry('r2', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 3 },
        externalId: '2026110122001400000000009999_2',
        extraFields: { 商家订单号: `${secondary}\t` },
        amountCents: 7000,
        date: '2026-11-06',
        occurredAt: '2026-11-06T12:00:00+08:00',
        merchant: '退款客服',
        merchantKey: '退款客服',
      }),
      entry('r3', {
        flowType: 'refund',
        direction: 'in',
        sourceRef: { source: 'alipay', batchId: 'b', rowNo: 4 },
        externalId: '2026110122001400000000008888_3',
        extraFields: { 商家订单号: secondary },
        amountCents: 1000,
        date: '2026-11-07',
        occurredAt: '2026-11-07T12:00:00+08:00',
        merchant: '退款客服',
        merchantKey: '退款客服',
      }),
    ])

    expect(pairs).toHaveLength(2)
    expect(pairs.every((pair) => pair.expenseId === 'e1' && pair.via === 'order')).toBe(true)
  })

  it('跨来源的同号次单号不互配', () => {
    const secondary = 'XP1326259356'
    expect(
      pairRefunds([
        entry('e1', {
          sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
          extraFields: { 商家订单号: secondary },
          amountCents: 10000,
          merchant: '甲商家',
          merchantKey: '甲商家',
        }),
        entry('r1', {
          flowType: 'refund',
          direction: 'in',
          sourceRef: { source: 'wechat', batchId: 'b', rowNo: 2 },
          extraFields: { 商户单号: secondary },
          amountCents: 10000,
          date: '2026-11-05',
          occurredAt: '2026-11-05T12:00:00+08:00',
          merchant: '乙商家',
          merchantKey: '乙商家',
        }),
      ]),
    ).toEqual([])
  })
})
