/**
 * 审核页「学到规则」的测试。
 *
 * 用户的要求只有一句：这次改过的东西，下次导入不要再问一遍。
 * 所以每一条断言都对着「下一批同商户的账会怎样」写，而不是对着内部字段写。
 */

import { describe, expect, it } from 'vitest'

import { learnFromEdit } from '../src/core/review/learn'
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

describe('learnFromEdit · 分类', () => {
  it('给一笔选了分类 → 记一条商户级 categorize 规则', () => {
    const learned = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_shopping' },
    })

    expect(learned.rules).toHaveLength(1)
    const rule = learned.rules[0]!
    expect(rule.action).toBe('categorize')
    expect(rule.scope).toEqual({ type: 'merchant', value: '拼多多平台商户' })
    expect(rule.categoryId).toBe('cat_shopping')
    expect(rule.origin).toBe('user')
    expect(rule.enabled).toBe(true)
  })

  it('选的是二级分类 → 一级和二级一起记下来', () => {
    const learned = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_medical', subCategoryId: 'cat_medical_clinic' },
    })

    expect(learned.rules[0]!.categoryId).toBe('cat_medical')
    expect(learned.rules[0]!.subCategoryId).toBe('cat_medical_clinic')
  })

  it('分类没变 → 不记规则（用户只是点开看了一眼）', () => {
    const learned = learnFromEdit({
      txn: txn({ categoryId: 'cat_shopping' }),
      before: decision(),
      after: { categoryId: 'cat_shopping' },
    })

    expect(learned.rules).toEqual([])
    expect(learned.skipped).toBe('no-change')
  })
})

describe('learnFromEdit · 删与留', () => {
  it('把一笔改成删除 → 记一条商户级 drop 规则，理由跟着走', () => {
    const learned = learnFromEdit({
      txn: txn({ flowType: 'transfer', tradeType: '转账' }),
      before: decision(),
      after: { action: 'drop' },
    })

    expect(learned.rules).toHaveLength(1)
    expect(learned.rules[0]!.action).toBe('drop')
    expect(learned.rules[0]!.dropReason).toBe('transfer')
  })

  it('把系统判删的一笔改回录入 → 记一条 keep 规则', () => {
    const learned = learnFromEdit({
      txn: txn({ flowType: 'transfer' }),
      before: decision({ action: 'drop', dropReason: 'transfer' }),
      after: { action: 'accept' },
    })

    expect(learned.rules).toHaveLength(1)
    expect(learned.rules[0]!.action).toBe('keep')
  })

  it('改成合并 / 待定 → 不记规则（这两种选择只对当前这一笔成立）', () => {
    for (const action of ['merge', 'unknown'] as const) {
      const learned = learnFromEdit({
        txn: txn(),
        before: decision(),
        after: { action },
      })
      expect(learned.rules).toEqual([])
    }
  })
})

describe('learnFromEdit · 商户名', () => {
  it('改了商户名 → 记一条改名规则，带上新名字', () => {
    const learned = learnFromEdit({
      txn: txn({ merchant: 'XP22251222161003467270280', merchantKey: 'xp22251222161003467270280' }),
      before: decision(),
      after: { merchant: '拼多多' },
    })

    expect(learned.rules).toHaveLength(1)
    const rule = learned.rules[0]!
    expect(rule.action).toBe('rename_merchant')
    expect(rule.renameTo).toBe('拼多多')
    expect(rule.scope).toEqual({ type: 'merchant', value: 'xp22251222161003467270280' })
  })

  it('改了分类又改了名 → 两条规则各管一件事', () => {
    const learned = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_shopping', merchant: '拼多多' },
    })

    expect(learned.rules.map((rule) => rule.action).sort()).toEqual(['categorize', 'rename_merchant'])
  })
})

describe('learnFromEdit · 规则 id', () => {
  it('同一个商户改两次 → 落到同一条规则上，不越攒越多', () => {
    const first = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_shopping' },
    })
    const second = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_food' },
    })

    expect(first.rules[0]!.id).toBe(second.rules[0]!.id)
    expect(second.rules[0]!.categoryId).toBe('cat_food')
  })

  it('不同动作的规则 id 不同（分类和删除要能同时存在）', () => {
    const categorize = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { categoryId: 'cat_shopping' },
    })
    const drop = learnFromEdit({
      txn: txn(),
      before: decision(),
      after: { action: 'drop' },
    })

    expect(categorize.rules[0]!.id).not.toBe(drop.rules[0]!.id)
  })

  it('不同商户 → 不同规则', () => {
    const a = learnFromEdit({
      txn: txn({ merchant: '天豪', merchantKey: '天豪' }),
      before: decision(),
      after: { categoryId: 'cat_food' },
    })
    const b = learnFromEdit({
      txn: txn({ merchant: '美宜佳', merchantKey: '美宜佳' }),
      before: decision(),
      after: { categoryId: 'cat_food' },
    })

    expect(a.rules[0]!.id).not.toBe(b.rules[0]!.id)
  })
})

describe('learnFromEdit · 没有商户名的时候', () => {
  it('商户名为空 → 退到订单号，只认这一笔', () => {
    const learned = learnFromEdit({
      txn: txn({ merchant: '', merchantKey: '', externalId: 'XP202512160001' }),
      before: decision(),
      after: { categoryId: 'cat_traffic' },
    })

    expect(learned.rules[0]!.scope).toEqual({ type: 'keyword', value: 'XP202512160001' })
  })

  it('既没商户名也没订单号 → 不记，并说明原因', () => {
    const learned = learnFromEdit({
      txn: txn({ merchant: '', merchantKey: '', externalId: null }),
      before: decision(),
      after: { categoryId: 'cat_traffic' },
    })

    expect(learned.rules).toEqual([])
    expect(learned.skipped).toBe('no-stable-scope')
  })
})
