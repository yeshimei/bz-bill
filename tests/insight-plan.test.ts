import { describe, expect, it } from 'vitest'

import { buildSpendPlan, parsePlanSpec } from '../src/core/insight/plan'
import type { Entry, FlowType } from '../src/core/model/types'
import type { SubscriptionItem } from '../src/core/insight/subscriptions'

const NOW = '2026-03-31'

let seq = 0
function entry(
  date: string,
  amountCents: number,
  merchant: string,
  categoryId: string,
  flowType: FlowType = 'expense',
): Entry {
  seq += 1
  return {
    id: `p_${seq}`,
    batchId: 'b1',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: flowType === 'income' || flowType === 'refund' ? 'in' : 'out',
    flowType,
    merchant,
    merchantKey: merchant,
    categoryId,
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    externalId: null,
    fingerprint: `fp_${seq}`,
    dedupKey: '',
    createdAt: NOW,
    updatedAt: NOW,
  }
}

/** 30 天窗口内每天一笔，共 n 笔 */
function daily(n: number, amountCents: number, merchant: string, categoryId: string): Entry[] {
  return Array.from({ length: n }, (_, index) =>
    entry(`2026-03-${String(index + 2).padStart(2, '0')}`, amountCents, merchant, categoryId),
  )
}

function sub(over: Partial<SubscriptionItem> = {}): SubscriptionItem {
  return {
    merchantKey: '视频会员',
    merchant: '视频会员',
    count: 4,
    avgCents: 2500,
    monthlyCents: 2500,
    cadence: 'monthly',
    cadenceDays: 30,
    lastDate: '2026-03-01',
    nextDate: '2026-04-01',
    expired: false,
    categoryId: 'cat_entertainment_video',
    ...over,
  }
}

describe('可优化空间方案（本地确定性规则）', () => {
  it('每周超过 3 次的高频小额商户：压到每周 3 次，按月估算可省', () => {
    // 20 笔 × 30 元 = 600 元 / 30 天；每周约 5 次 → 压到 3 次（30 天约 13 次）
    const plan = buildSpendPlan(daily(20, 3000, '美团外卖', 'cat_food_takeout'), { now: NOW })
    expect(plan.candidates).toHaveLength(1)
    const c = plan.candidates[0]
    expect(c).toMatchObject({
      id: 'merchant:美团外卖',
      kind: 'merchant',
      name: '美团外卖',
      currentCents: 60_000,
      savingCents: 21_000,
      count: 20,
      perWeek: 5,
      targetPerWeek: 3,
      avgCents: 3000,
    })
    expect(c?.reasons).toContain('frequent')
    expect(c?.reasons).toContain('replaceable')
    expect(plan.totalSavingCents).toBe(21_000)
    expect(plan.priority?.id).toBe('merchant:美团外卖')
    expect(plan.monthlySpendCents).toBe(60_000)
  })

  it('居住、医疗等刚性分类里的高频不算可优化', () => {
    const entries = daily(20, 3000, '物业', 'cat_housing_property')
    const plan = buildSpendPlan(entries, { now: NOW })
    expect(plan.candidates).toEqual([])
    expect(plan.priority).toBeNull()
    expect(plan.totalSavingCents).toBe(0)
  })

  it('低频商户不进方案；30 天窗口之外的账不算', () => {
    const lowFreq = daily(10, 3000, '便利店', 'cat_shopping_convenience')
    const old = daily(20, 3000, '美团外卖', 'cat_food_takeout').map((item) => ({
      ...item,
      date: item.date.replace('2026-03', '2026-01'),
    }))
    const plan = buildSpendPlan([...lowFreq, ...old], { now: NOW })
    expect(plan.candidates).toEqual([])
  })

  it('未过期且非刚性的订阅按月化金额计入；过期与居住类不计', () => {
    const entries = daily(3, 3000, '便利店', 'cat_shopping_convenience')
    const plan = buildSpendPlan(entries, {
      now: NOW,
      subs: [
        sub(),
        sub({
          merchantKey: '旧会员',
          merchant: '旧会员',
          expired: true,
          lastDate: '2026-01-01',
          nextDate: '2026-02-01',
        }),
        sub({
          merchantKey: '房东',
          merchant: '房东',
          monthlyCents: 250_000,
          avgCents: 250_000,
          categoryId: 'cat_housing_rent',
        }),
      ],
    })
    expect(plan.candidates).toHaveLength(1)
    expect(plan.candidates[0]).toMatchObject({
      id: 'sub:视频会员',
      kind: 'subscription',
      currentCents: 2500,
      savingCents: 2500,
    })
    expect(plan.candidates[0]?.reasons).not.toContain('frequent')
  })

  it('按可省金额降序，合计与优先级取第一项', () => {
    const entries = [
      ...daily(20, 3000, '美团外卖', 'cat_food_takeout'),
      ...daily(20, 2000, '滴滴出行', 'cat_transport_taxi'),
    ]
    const plan = buildSpendPlan(entries, {
      now: NOW,
      subs: [sub({ monthlyCents: 5000, avgCents: 5000 })],
    })
    expect(plan.candidates.map((c) => c.name)).toEqual(['美团外卖', '滴滴出行', '视频会员'])
    expect(plan.candidates[0]?.savingCents).toBeGreaterThan(plan.candidates[1]?.savingCents ?? 0)
    expect(plan.totalSavingCents).toBe(
      plan.candidates.reduce((sum, c) => sum + c.savingCents, 0),
    )
    expect(plan.priority?.id).toBe(plan.candidates[0]?.id)
  })

  it('没有支出时方案为空，不除零', () => {
    const plan = buildSpendPlan([], { now: NOW })
    expect(plan.candidates).toEqual([])
    expect(plan.totalSavingCents).toBe(0)
    expect(plan.monthlySpendCents).toBe(0)
    expect(plan.windowFrom).toBe('2026-03-02')
    expect(plan.windowTo).toBe('2026-03-31')
  })
})

describe('parsePlanSpec', () => {
  it('只认 total 与 priority 两种块', () => {
    expect(parsePlanSpec('{"kind":"total"}')).toEqual({ kind: 'total' })
    expect(parsePlanSpec('{"kind":"priority","id":"merchant:美团外卖"}')).toEqual({
      kind: 'priority',
      id: 'merchant:美团外卖',
    })
    expect(parsePlanSpec('{"kind":"priority"}')).toEqual({ kind: 'priority' })
  })

  it('脏 JSON / 未知 kind / 非对象一律返回 null，不抛错', () => {
    expect(parsePlanSpec('不是 json')).toBeNull()
    expect(parsePlanSpec('{"kind":"plan"}')).toBeNull()
    expect(parsePlanSpec('[]')).toBeNull()
    expect(parsePlanSpec('')).toBeNull()
  })
})
