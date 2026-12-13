/**
 * 审核自动化：平台分类与词典模糊命中交叉校验。
 *
 * 真实账单里大量本地商户是「词典包含命中 0.82」而不是精确命中；
 * 支付宝同时还有一列平台自己的交易分类。两者同属一个一级分类时，
 * 可以放心把置信度提到自动档；冲突时保留词典判断。明确业态词和
 * 完整平台标签仍可自行提升，不需要平台分类背书。
 */

import { describe, expect, it } from 'vitest'

import { classifyTransaction } from '../src/core/classify/classify'

import type { Txn } from '../src/core/model/types'

function makeTxn(overrides: Partial<Txn> & Pick<Txn, 'merchant'>): Txn {
  const merchant = overrides.merchant
  const base: Txn = {
    id: 'batch:1',
    batchId: 'batch',
    sourceRef: { source: 'alipay', batchId: 'batch', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: 'dk',
    occurredAt: '2026-11-26T12:00:00+08:00',
    date: '2026-11-26',
    amountCents: 1000,
    direction: 'out',
    flowType: 'expense',
    merchant,
    merchantKey: merchant.toLowerCase(),
    tags: [],
  }
  return { ...base, ...overrides, merchant, merchantKey: merchant.toLowerCase() }
}

function categoryOf(txn: Txn): { categoryId: string; subCategoryId?: string; confidence: number } {
  const result = classifyTransaction(txn, [])
  const out: { categoryId: string; subCategoryId?: string; confidence: number } = {
    categoryId: result.categoryId,
    confidence: result.confidence,
  }
  if (result.subCategoryId !== undefined) out.subCategoryId = result.subCategoryId
  return out
}

describe('平台分类与词典模糊命中交叉校验', () => {
  it('同属购物一级分类时提升到 0.9，保留词典的二级分类', () => {
    const result = categoryOf(makeTxn({ merchant: '玖宏百货超市', tradeType: '日用百货' }))

    expect(result).toEqual({
      categoryId: 'cat_shopping',
      subCategoryId: 'cat_shopping_department',
      confidence: 0.9,
    })
  })

  it('平台分类与词典冲突时保持 0.82，不跟着平台走', () => {
    const result = categoryOf(makeTxn({ merchant: '小米生态链', tradeType: '餐饮美食' }))

    expect(result).toEqual({
      categoryId: 'cat_shopping',
      subCategoryId: 'cat_shopping_digital',
      confidence: 0.82,
    })
  })

  it('「其他」下的税费、生活服务不因为同父类就互相提升', () => {
    const custom = [{ key: '测试其他', categoryId: 'cat_other', subCategoryId: 'cat_other_misc' }]
    const result = classifyTransaction(
      makeTxn({ merchant: '某某测试其他店', tradeType: '生活服务' }),
      [],
      custom,
    )

    expect(result.categoryId).toBe('cat_other')
    expect(result.subCategoryId).toBe('cat_other_misc')
    expect(result.confidence).toBe(0.82)
  })

  it('非支付宝来源没有平台分类，保持原 0.82', () => {
    const result = categoryOf(
      makeTxn({
        merchant: '小米生态链',
        tradeType: '日用百货',
        sourceRef: { source: 'wechat', batchId: 'batch', rowNo: 1 },
      }),
    )

    expect(result.confidence).toBe(0.82)
  })

  it('精确命中的 0.95 不受影响，平台分类不抢词典', () => {
    const result = categoryOf(makeTxn({ merchant: '蜜雪冰城', tradeType: '教育培训' }))

    expect(result).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_drink',
      confidence: 0.95,
    })
  })
})

describe('平台聚合标签与精确商户补全', () => {
  it('拼多多平台商户 → 购物，置信 0.9', () => {
    const result = categoryOf(makeTxn({ merchant: '拼多多平台商户' }))
    expect(result.categoryId).toBe('cat_shopping')
    expect(result.confidence).toBe(0.9)
    expect(result.subCategoryId).toBeUndefined()
  })

  it.each([
    ['美团平台商户', 'cat_food', 'cat_food_takeout'],
    ['国家税务总局禹州市税务局', 'cat_other', 'cat_other_tax'],
    ['Langbase， Inc.', 'cat_other', 'cat_other_software'],
    ['北京智谱华章科技股份有限公司', 'cat_other', 'cat_other_software'],
  ])('%s → %s / %s，置信 0.9', (merchant, categoryId, subCategoryId) => {
    expect(categoryOf(makeTxn({ merchant }))).toEqual({ categoryId, subCategoryId, confidence: 0.9 })
  })

  it('Anomaly Innovations Inc. 识别为软件服务，置信 0.9', () => {
    expect(categoryOf(makeTxn({ merchant: 'Anomaly Innovations Inc.' }))).toEqual({
      categoryId: 'cat_other',
      subCategoryId: 'cat_other_software',
      confidence: 0.9,
    })
  })
})

describe('业态后缀安全提升', () => {
  it.each([
    ['清岗涧卫生室', 'cat_medical', 'cat_medical_medicine', 0.9],
    ['苗家湾宏图超市', 'cat_shopping', 'cat_shopping_supermarket', 0.9],
    ['郏县隆泉汽配商行', 'cat_shopping', 'cat_shopping_auto', 0.9],
    ['油酥烧饼', 'cat_food', 'cat_food_dinein', 0.9],
    ['顺人情饸饹店', 'cat_food', 'cat_food_dinein', 0.9],
  ])('%s → %s / %s，置信 %s', (merchant, categoryId, subCategoryId, confidence) => {
    expect(categoryOf(makeTxn({ merchant }))).toEqual({ categoryId, subCategoryId, confidence })
  })

  it('明确业态词压过平台错标，但不会跟着平台改分类', () => {
    const result = categoryOf(makeTxn({ merchant: '油酥烧饼', tradeType: '教育培训' }))

    expect(result).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_dinein',
      confidence: 0.9,
    })
  })

  it.each([
    ['小米生态链', 'cat_shopping', 'cat_shopping_digital'],
    ['盒马鲜生(上海店)', 'cat_shopping', 'cat_shopping_supermarket'],
  ])('品牌词 %s 不进入安全名单，仍为 0.82', (merchant, categoryId, subCategoryId) => {
    expect(categoryOf(makeTxn({ merchant }))).toEqual({ categoryId, subCategoryId, confidence: 0.82 })
  })
})
