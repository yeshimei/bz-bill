/**
 * 审核页「一档拆成卡片」的测试。
 *
 * 最重要的一条在最后那个 describe：词典命中、置信度 0.82 的商户
 * 也必须聚成一张卡。真实账单里这种商户占黄档大多数，不聚合它们，
 * 用户就得为同一个拼多多滑 76 次——那正是他要摆脱的「翻很久」。
 */

import { describe, expect, it } from 'vitest'

import { fixedTierLookup, groupPane, pendingOf, totalOf } from '../src/core/review/pane-groups'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'b1',
    occurredAt: '2025-12-16T12:30:00+08:00',
    date: '2025-12-16',
    amountCents: 3999,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    categoryId: 'cat_shopping',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP1',
    fingerprint: 'fp1',
    dedupKey: 'dd1',
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'accept',
    confidence: 0.82,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

describe('groupPane · 黄档按商户聚合', () => {
  it('同一个商户的两笔 → 一张卡，两笔都在里面', () => {
    const txns = [txn({ id: 'a' }), txn({ id: 'b' })]
    const decisions = [decision({ txnId: 'a' }), decision({ txnId: 'b' })]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(2)
    expect(groups[0]!.txnIds).toEqual(['a', 'b'])
  })

  it('同一商户但一个是支出一个是退款 → 两张卡（钱的方向不同，不能一起删）', () => {
    const txns = [
      txn({ id: 'a', flowType: 'expense' }),
      txn({ id: 'b', flowType: 'refund', direction: 'in' }),
    ]
    const decisions = [decision({ txnId: 'a' }), decision({ txnId: 'b' })]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(2)
  })

  it('没有商户名的行不塞进卡片（会被误认为是同一家店）', () => {
    const txns = [txn({ id: 'a', merchant: '', merchantKey: '' })]
    const decisions = [decision({ txnId: 'a' })]

    expect(groupPane({ txns, decisions, pane: 'yellow' })).toEqual([])
  })

  it('支出和退款分开数：一张卡里两种都有时各算各的', () => {
    const txns = [
      txn({ id: 'a', flowType: 'expense', amountCents: 1000 }),
      txn({ id: 'b', flowType: 'expense', amountCents: 2000 }),
      txn({ id: 'c', flowType: 'refund', direction: 'in', amountCents: 500 }),
    ]
    const decisions = [
      decision({ txnId: 'a' }),
      decision({ txnId: 'b' }),
      decision({ txnId: 'c' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })
    const allSums = groups.flatMap((group) => group.sums)
    const out = allSums.find((sum) => sum.kind === 'out')
    const refund = allSums.find((sum) => sum.kind === 'refund')

    expect(out?.count).toBe(2)
    expect(out?.cents).toBe(3000)
    expect(refund?.count).toBe(1)
    expect(refund?.cents).toBe(500)
  })

  it('笔数多的卡排在前面', () => {
    const txns = [
      txn({ id: 'a1', merchant: '小店', merchantKey: '小店' }),
      txn({ id: 'b1', merchant: '大店', merchantKey: '大店' }),
      txn({ id: 'b2', merchant: '大店', merchantKey: '大店' }),
      txn({ id: 'b3', merchant: '大店', merchantKey: '大店' }),
    ]
    const decisions = ['a1', 'b1', 'b2', 'b3'].map((id) => decision({ txnId: id }))

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups.map((group) => group.name)).toEqual(['大店', '小店'])
  })

  it('词典命中（0.82、有分类、不是 merchant_unknown）的商户照样聚成一张卡', () => {
    const txns = [
      txn({ id: 'a' }),
      txn({ id: 'b' }),
      txn({ id: 'c' }),
    ]
    const decisions = [
      decision({ txnId: 'a', confidence: 0.82, issueGroup: undefined }),
      decision({ txnId: 'b', confidence: 0.82, issueGroup: undefined }),
      decision({ txnId: 'c', confidence: 0.82, issueGroup: undefined }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(3)
  })

  it('只收本档的行：橙档的账不会混进黄档卡片', () => {
    const txns = [txn({ id: 'a' }), txn({ id: 'b', flowType: 'transfer' })]
    const decisions = [
      decision({ txnId: 'a' }),
      decision({ txnId: 'b', action: 'drop', dropReason: 'transfer' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.txnIds).toEqual(['a'])
  })
})

describe('groupPane · 橙档按理由分组', () => {
  it('同一个删除理由的账聚成一张卡', () => {
    const txns = [
      txn({ id: 'a', flowType: 'transfer' }),
      txn({ id: 'b', flowType: 'transfer' }),
      txn({ id: 'c', flowType: 'refund' }),
    ]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'b', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'c', action: 'drop', dropReason: 'refunded' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups).toHaveLength(2)
    const transfer = groups.find((group) => group.dropReason === 'transfer')
    expect(transfer?.count).toBe(2)
  })

  it('部分退款那组标成 risky（整笔删掉会让净支出少算）', () => {
    const txns = [txn({ id: 'a', flowType: 'expense' })]
    const decisions = [decision({ txnId: 'a', action: 'drop', dropReason: 'refunded' })]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups[0]!.risky).toBe(true)
  })

  it('用户把某笔改成「留」→ 组里删/留各数各的，那一笔仍留在橙档', () => {
    const txns = [
      txn({ id: 'a', flowType: 'transfer' }),
      txn({ id: 'b', flowType: 'transfer' }),
    ]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'b', action: 'accept', dropReason: 'transfer' }),
    ]
    // 进档时两笔都在橙档；改成 accept 之后实时算会变成黄档，那样就当场跳走了
    const tiers = new Map([
      ['a', 'orange' as const],
      ['b', 'orange' as const],
    ])

    const groups = groupPane({
      txns,
      decisions,
      pane: 'orange',
      tierOfRow: fixedTierLookup(tiers),
    })

    expect(groups[0]!.dropCount).toBe(1)
    expect(groups[0]!.keepCount).toBe(1)
  })

  it('整组确认过 → confirmed 为真', () => {
    const txns = [txn({ id: 'a', flowType: 'transfer' })]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'transfer', state: 'confirmed' }),
    ]

    expect(groupPane({ txns, decisions, pane: 'orange' })[0]!.confirmed).toBe(true)
  })
})

describe('pendingOf / totalOf', () => {
  it('totalOf 数这一档一共几笔，pendingOf 只数没确认的', () => {
    const decisions = [
      decision({ txnId: 'a', confidence: 0.82, state: 'pending' }),
      decision({ txnId: 'b', confidence: 0.82, state: 'confirmed' }),
      decision({ txnId: 'c', action: 'drop', dropReason: 'transfer', state: 'pending' }),
    ]

    expect(totalOf(decisions, 'yellow')).toBe(2)
    expect(pendingOf(decisions, 'yellow')).toBe(1)
    expect(totalOf(decisions, 'orange')).toBe(1)
    expect(pendingOf(decisions, 'orange')).toBe(1)
  })
})
