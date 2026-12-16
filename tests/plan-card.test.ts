// @vitest-environment jsdom
import './helpers/dom-setup'

import { describe, expect, it } from 'vitest'

import { buildSpendPlan, type SpendPlan } from '../src/core/insight/plan'
import { renderPlanBlock } from '../src/ui/plan-card'

import type { SubscriptionItem } from '../src/core/insight/subscriptions'

const SUBS: SubscriptionItem[] = [
  {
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
  },
]

function plan(): SpendPlan {
  // 20 笔美团外卖 + 订阅：构造与 plan 单测一致的本地方案
  const entries = Array.from({ length: 20 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 2, 2 + index)).toISOString().slice(0, 10)
    return {
      id: `e${index}`,
      batchId: 'b1',
      date,
      occurredAt: `${date}T12:00:00+08:00`,
      amountCents: 3000,
      direction: 'out' as const,
      flowType: 'expense' as const,
      merchant: '美团外卖',
      merchantKey: '美团外卖',
      categoryId: 'cat_food_takeout',
      tags: [],
      fromAccountId: 'external',
      accountOrigin: 'fallback' as const,
      sourceRef: { source: 'wechat' as const, batchId: 'b1', rowNo: index + 1 },
      externalId: null,
      fingerprint: `fp${index}`,
      dedupKey: '',
      createdAt: '2026-03-31T00:00:00Z',
      updatedAt: '2026-03-31T00:00:00Z',
    }
  })
  return buildSpendPlan(entries, { now: '2026-03-31', subs: SUBS })
}

describe('plan 卡片渲染（数字全部来自本地）', () => {
  it('total 卡：逐项清单 + 堆叠条 + 合计', () => {
    const host = document.createElement('div')
    renderPlanBlock(host, { kind: 'total' }, plan())

    const card = host.querySelector('.bz-plan-card.is-total')
    expect(card).toBeTruthy()
    expect(card?.querySelectorAll('.bz-plan-rec').length).toBe(2)
    expect(card?.querySelectorAll('.bz-plan-bar i').length).toBe(2)
    expect(card?.textContent).toContain('美团外卖')
    expect(card?.textContent).toContain('视频会员')
    expect(card?.textContent).toContain('可优化空间')
  })

  it('priority 卡：按 id 取候选，含理由 chips、执行计划与 4 周后复盘', () => {
    const host = document.createElement('div')
    renderPlanBlock(host, { kind: 'priority', id: 'merchant:美团外卖' }, plan())

    const card = host.querySelector('.bz-plan-card.is-priority')
    expect(card).toBeTruthy()
    expect(card?.textContent).toContain('优先级 01')
    expect(card?.textContent).toContain('美团外卖')
    expect(card?.textContent).toContain('金额大')
    expect(card?.textContent).toContain('频次高')
    expect(card?.textContent).toContain('替换成本低')
    expect(card?.textContent).toContain('预算')
    expect(card?.textContent).toContain('4 周后复盘')
  })

  it('未知 id 不画错卡片；空方案不渲染卡片', () => {
    const host = document.createElement('div')
    renderPlanBlock(host, { kind: 'priority', id: '不存在' }, plan())
    expect(host.querySelector('.bz-plan-card')).toBeNull()

    const noId = document.createElement('div')
    renderPlanBlock(noId, { kind: 'priority' }, plan())
    expect(noId.querySelector('.bz-plan-card')?.textContent).toContain('美团外卖')

    const emptyHost = document.createElement('div')
    renderPlanBlock(emptyHost, { kind: 'total' }, null)
    expect(emptyHost.querySelector('.bz-plan-card')).toBeNull()
  })
})
