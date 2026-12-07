/**
 * 用户规则在导入时怎么落到一笔判定上。
 *
 * 这一层是「下次别再问我」的兑现处：规则写下来只是记性，
 * 能不能在下一批账单里真的生效，全看这里。
 */

import { describe, expect, it } from 'vitest'

import { applyUserRules } from '../src/core/review/apply-rules'
import type { Decision, Rule, Txn } from '../src/core/model/types'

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
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP22251222161003467270280',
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

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'rule_learn_categorize_abc',
    scope: { type: 'merchant', value: '拼多多平台商户' },
    action: 'categorize',
    categoryId: 'cat_shopping',
    origin: 'user',
    hitCount: 0,
    priority: 100,
    enabled: true,
    ...overrides,
  }
}

describe('applyUserRules · 没有规则', () => {
  it('一条规则都没有 → 判定一个字都不改', () => {
    const before = decision()
    const applied = applyUserRules(txn(), before, [])

    expect(applied.decision).toEqual(before)
    expect(applied.matched).toEqual([])
  })

  it('规则管的是别的商户 → 不命中', () => {
    const applied = applyUserRules(
      txn(),
      decision(),
      [rule({ scope: { type: 'merchant', value: '美宜佳' } })],
    )

    expect(applied.decision.action).toBe('accept')
    expect(applied.matched).toEqual([])
  })

  it('停用的规则不生效', () => {
    const applied = applyUserRules(
      txn(),
      decision(),
      [rule({ enabled: false, action: 'drop', dropReason: 'transfer' })],
    )

    expect(applied.decision.action).toBe('accept')
  })
})

describe('applyUserRules · 删与留', () => {
  it('用户的 keep 规则 → 系统想删的这一笔改成录入，且不用再确认', () => {
    const applied = applyUserRules(
      txn({ flowType: 'transfer' }),
      decision({ action: 'drop', dropReason: 'transfer', confidence: 0.95 }),
      [rule({ action: 'keep', categoryId: undefined })],
    )

    expect(applied.decision.action).toBe('accept')
    expect(applied.decision.state).toBe('confirmed')
    expect(applied.decision.origin).toBe('user')
    expect(applied.decision.confidence).toBe(1)
  })

  it('用户的 keep 规则 → 疑似重复（unknown）也改成录入', () => {
    const applied = applyUserRules(
      txn(),
      decision({ action: 'unknown', issueGroup: 'dup_suspect', confidence: 0.7 }),
      [rule({ action: 'keep', categoryId: undefined })],
    )

    expect(applied.decision.action).toBe('accept')
    expect(applied.decision.state).toBe('confirmed')
  })

  it('用户的 drop 规则 → 这一笔直接删，理由跟着规则走', () => {
    const applied = applyUserRules(txn(), decision(), [
      rule({ action: 'drop', categoryId: undefined, dropReason: 'invalid' }),
    ])

    expect(applied.decision.action).toBe('drop')
    expect(applied.decision.dropReason).toBe('invalid')
    expect(applied.decision.state).toBe('confirmed')
  })

  it('同一个商户既有 drop 又有 keep → 留赢（后改的意图是「别删」）', () => {
    const applied = applyUserRules(txn(), decision(), [
      rule({ id: 'rule_drop', action: 'drop', categoryId: undefined, dropReason: 'invalid' }),
      rule({ id: 'rule_keep', action: 'keep', categoryId: undefined }),
    ])

    expect(applied.decision.action).toBe('accept')
  })

  it('命中规则后记下规则 id，UI 才能显示「按你的规则」', () => {
    const applied = applyUserRules(txn(), decision(), [
      rule({ id: 'rule_learn_drop_x', action: 'drop', categoryId: undefined }),
    ])

    expect(applied.matched).toEqual(['rule_learn_drop_x'])
  })
})

describe('applyUserRules · 改名', () => {
  it('用户的改名规则 → 商户名换成新名', () => {
    const applied = applyUserRules(
      txn({ merchant: 'XP22251222161003467270280', merchantKey: 'xp22251222161003467270280' }),
      decision(),
      [
        rule({
          action: 'rename_merchant',
          categoryId: undefined,
          renameTo: '拼多多',
          scope: { type: 'merchant', value: 'xp22251222161003467270280' },
        }),
      ],
    )

    expect(applied.txn.merchant).toBe('拼多多')
  })
})
