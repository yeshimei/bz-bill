import { describe, expect, it } from 'vitest'

import { applySuggestions } from '../src/core/ai/apply'
import type { AiSuggestion } from '../src/core/ai/types'
import { BUILTIN_CATEGORIES } from '../src/core/classify'
import type { Category } from '../src/core/model/types'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 't1',
    batchId: 'b1',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    occurredAt: '2026-11-01T12:00:00+08:00',
    date: '2026-11-01',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸',
    merchantKey: '瑞幸',
    tags: [],
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 't1',
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

function suggestion(overrides: Partial<AiSuggestion> = {}): AiSuggestion {
  return {
    flowType: 'expense',
    merchantKey: '瑞幸',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_coffee',
    confidence: 0.8,
    model: 'test',
    createdAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  }
}

describe('applySuggestions review 模式', () => {
  it('已有分类时不覆盖，只标冲突', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_shopping' })],
      [decision()],
      [suggestion()],
      { mode: 'review' },
    )
    expect(result.txns[0]?.categoryId).toBe('cat_shopping')
    expect(result.decisions[0]?.issueGroup).toBe('category_conflict')
    expect(result.decisions[0]?.reasonText).toContain('AI 建议改为')
  })

  it('AI 与现有分类一致时只更新理由', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' })],
      [decision()],
      [suggestion()],
      { mode: 'review' },
    )
    expect(result.txns[0]?.categoryId).toBe('cat_food')
    expect(result.decisions[0]?.issueGroup).toBeUndefined()
    expect(result.decisions[0]?.reasonText).toContain('AI 也认为是')
  })

  it('未分类的行仍然直接采纳', () => {
    const result = applySuggestions([txn({ categoryId: 'cat_other' })], [decision()], [suggestion()], {
      mode: 'review',
    })
    expect(result.txns[0]?.categoryId).toBe('cat_food')
    expect(result.txns[0]?.subCategoryId).toBe('cat_food_coffee')
  })

  it('unknown 模式不碰已有分类的行', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_shopping' })],
      [decision()],
      [suggestion()],
    )
    expect(result.txns[0]?.categoryId).toBe('cat_shopping')
    expect(result.decisions[0]?.issueGroup).toBeUndefined()
  })
})

describe('applySuggestions 自定义分类', () => {
  // 用户自建分类的 id 形如 cat_user_xxxxxxxx，与内置分类的命名空间不同
  const petTop: Category = {
    id: 'cat_user_pet01',
    name: '宠物托管',
    kind: 'expense',
    builtin: false,
    hidden: false,
    order: 100,
  }
  const petChild: Category = {
    id: 'cat_user_pet02',
    name: '寄养',
    parentId: 'cat_user_pet01',
    kind: 'expense',
    builtin: false,
    hidden: false,
    order: 100,
  }
  const CATEGORIES = [...BUILTIN_CATEGORIES, petTop, petChild]

  it('自定义一级分类的建议能落地，不当作模型编造', () => {
    const result = applySuggestions(
      [txn()],
      [decision({ issueGroup: 'merchant_unknown' })],
      [suggestion({ categoryId: 'cat_user_pet01', subCategoryId: undefined })],
      { categories: CATEGORIES },
    )

    expect(result.txns[0]?.categoryId).toBe('cat_user_pet01')
    expect(result.decisions[0]?.origin).toBe('ai')
    expect(result.decisions[0]?.reasonText).toContain('宠物托管')
  })

  it('自定义二级分类的建议带父级路径落地', () => {
    const result = applySuggestions(
      [txn()],
      [decision({ issueGroup: 'merchant_unknown' })],
      [suggestion({ categoryId: 'cat_user_pet01', subCategoryId: 'cat_user_pet02' })],
      { categories: CATEGORIES },
    )

    expect(result.txns[0]?.categoryId).toBe('cat_user_pet01')
    expect(result.txns[0]?.subCategoryId).toBe('cat_user_pet02')
    expect(result.decisions[0]?.reasonText).toContain('宠物托管>寄养')
  })

  it('分类树里确实不存在的 ID 仍然弃权（防模型编造）', () => {
    const result = applySuggestions(
      [txn({ categoryId: 'cat_other' })],
      [decision({ issueGroup: 'merchant_unknown' })],
      [suggestion({ categoryId: 'cat_made_up', subCategoryId: undefined })],
      { categories: CATEGORIES },
    )

    expect(result.txns[0]?.categoryId).toBe('cat_other')
    expect(result.decisions[0]?.origin).toBe('rule')
    expect(result.decisions[0]?.reasonText).toContain('认不出')
  })
})
