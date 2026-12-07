/**
 * 整组选分类：改数据 + 学规则。
 *
 * 用户原话是「改一次别再问」。这张卡是黄档最高频的入口，
 * 但旧实现先把 txn.categoryId 改成新值、再把改后的 txn 交给 learnFromEdit，
 * 比较 `after.categoryId !== txn.categoryId` 永远相等 → 一条规则都不记（P1-10）。
 *
 * 断言对着「下一批同商户会怎样」写：必须产出一条 categorize 规则。
 */

import { describe, expect, it } from 'vitest'

import { applyGroupCategory, type GroupCategoryRow } from '../src/core/review/group-category'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'b1',
    occurredAt: '2026-12-01T09:00:00+08:00',
    date: '2026-12-01',
    amountCents: 2599,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    categoryId: 'cat_other',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP1',
    fingerprint: 'fp1',
    dedupKey: 'wechat|XP1',
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'accept',
    confidence: 0.6,
    origin: 'rule',
    locked: false,
    state: 'pending',
    issueGroup: 'merchant_unknown',
    ...overrides,
  }
}

function row(id: string, categoryId = 'cat_other'): GroupCategoryRow {
  return {
    txn: txn({ id, categoryId }),
    decision: decision({ txnId: id }),
  }
}

describe('applyGroupCategory', () => {
  it('整组两笔改成同一个分类 → 两笔都改，并只记一条商户级 categorize 规则', () => {
    const rows = [row('a'), row('b')]

    const rules = applyGroupCategory(rows, 'cat_food')

    expect(rows.map((item) => item.txn.categoryId)).toEqual(['cat_food', 'cat_food'])
    expect(rules).toHaveLength(1)
    expect(rules[0]!.action).toBe('categorize')
    expect(rules[0]!.scope).toEqual({ type: 'merchant', value: '拼多多平台商户' })
    expect(rules[0]!.categoryId).toBe('cat_food')
  })

  it('改完的分类停在黄区：置信度 0.85，且清掉 issueGroup', () => {
    const rows = [row('a')]

    applyGroupCategory(rows, 'cat_food')

    expect(rows[0]!.decision.confidence).toBe(0.85)
    expect(rows[0]!.decision.issueGroup).toBeUndefined()
  })

  it('已经就是这个分类的行不重复改、也不重复记规则', () => {
    const rows = [row('a', 'cat_food')]

    expect(applyGroupCategory(rows, 'cat_food')).toEqual([])
    expect(rows[0]!.decision.confidence).toBe(0.6)
  })

  it('选二级分类 → 写入 subCategoryId；换成一级分类 → 清掉二级', () => {
    const rows = [row('a')]

    applyGroupCategory(rows, 'cat_food', 'cat_food_delivery')
    expect(rows[0]!.txn.subCategoryId).toBe('cat_food_delivery')

    applyGroupCategory(rows, 'cat_shopping')
    expect(rows[0]!.txn.categoryId).toBe('cat_shopping')
    expect(rows[0]!.txn.subCategoryId).toBeUndefined()
  })
})
