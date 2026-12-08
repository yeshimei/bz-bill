import { describe, expect, it } from 'vitest'

import { categoryDeviated } from '../src/core/classify/deviation'
import type { Entry, Rule } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '某小店',
    merchantKey: '某小店',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'alipay', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: 'e1',
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

const emptyRules: Rule[] = []

describe('categoryDeviated', () => {
  it('当前分类等于规则重算的默认分类 → 不偏离', () => {
    expect(categoryDeviated(entry({ categoryId: 'cat_other' }), emptyRules)).toBe(false)
  })

  it('当前分类被手改成别的 → 偏离', () => {
    expect(categoryDeviated(entry({ categoryId: 'cat_food' }), emptyRules)).toBe(true)
  })

  it('当前未分类 → 不算偏离', () => {
    expect(categoryDeviated(entry({ categoryId: '' }), emptyRules)).toBe(false)
  })

  it('命中用户规则：规则给的分类与当前一致 → 不偏离；改走别的 → 偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '某小店' },
        action: 'categorize',
        categoryId: 'cat_food',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    expect(categoryDeviated(entry({ categoryId: 'cat_food' }), rules)).toBe(false)
    expect(categoryDeviated(entry({ categoryId: 'cat_shopping' }), rules)).toBe(true)
  })

  it('规则只记到父类：条目挂着父类下的二级子分类 → 不算偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '某小店' },
        action: 'categorize',
        categoryId: 'cat_food',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    expect(
      categoryDeviated(
        entry({ categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' }),
        rules,
      ),
    ).toBe(false)
  })

  it('规则只记到父类：条目父类被改成别的 → 偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '某小店' },
        action: 'categorize',
        categoryId: 'cat_food',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    expect(
      categoryDeviated(
        entry({ categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_clothing' }),
        rules,
      ),
    ).toBe(true)
  })

  it('规则记到二级：条目同一父类 + 同一二级 → 不算偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '某小店' },
        action: 'categorize',
        categoryId: 'cat_shopping',
        subCategoryId: 'cat_shopping_clothing',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    expect(
      categoryDeviated(
        entry({ categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_clothing' }),
        rules,
      ),
    ).toBe(false)
  })
})
