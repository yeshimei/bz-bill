/**
 * 平台分类兜底。
 *
 * 支付宝 2026 版导出多了一列「交易分类」，是平台自己的一级归类。
 * 2026-12 接入 2865 条商户词典后，连锁品牌基本都能命中；但「绿尚鲜」
 * 这种本地小店、打码商户名（`柯喜**n`）仍然认不出。平台自己标的一级分类
 * 能覆盖它们：词典完全没命中时做**最后兜底**；词典只是包含命中时，
 * 两者同属一个一级分类才互相校验，冲突仍以词典为准。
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

describe('支付宝交易分类兜底', () => {
  it('餐饮美食 → 餐饮', () => {
    expect(categoryOf(makeTxn({ merchant: '绿尚鲜', tradeType: '餐饮美食' })).categoryId).toBe(
      'cat_food',
    )
  })

  it('日用百货 → 购物/日用', () => {
    const result = categoryOf(makeTxn({ merchant: '绿尚鲜', tradeType: '日用百货' }))
    expect(result.categoryId).toBe('cat_shopping')
    expect(result.subCategoryId).toBe('cat_shopping_daily')
  })

  it('服饰装扮 → 购物/服饰', () => {
    const result = categoryOf(makeTxn({ merchant: '柯喜**n', tradeType: '服饰装扮' }))
    expect(result.categoryId).toBe('cat_shopping')
    expect(result.subCategoryId).toBe('cat_shopping_clothing')
  })

  it('宠物 → 宠物', () => {
    expect(categoryOf(makeTxn({ merchant: '柒哦**店', tradeType: '宠物' })).categoryId).toBe(
      'cat_pet',
    )
  })

  it('文化休闲 → 娱乐', () => {
    expect(
      categoryOf(
        makeTxn({ merchant: 'Sapphire Entertainment (HK) Co.， Limited', tradeType: '文化休闲' }),
      ).categoryId,
    ).toBe('cat_entertainment')
  })

  it('教育培训 → 教育', () => {
    expect(categoryOf(makeTxn({ merchant: '某培训', tradeType: '教育培训' })).categoryId).toBe(
      'cat_education',
    )
  })

  it('置信度低于词典，界面上能看出这是兜底不是定论', () => {
    const byPlatform = categoryOf(makeTxn({ merchant: '绿尚鲜', tradeType: '餐饮美食' }))
    const byDict = categoryOf(makeTxn({ merchant: '蜜雪冰城' }))
    expect(byPlatform.confidence).toBeLessThan(byDict.confidence)
    expect(byPlatform.confidence).toBeGreaterThan(0.3)
  })
})

describe('平台分类只做兜底', () => {
  it('词典认得商户时用词典，平台分类不抢', () => {
    const result = categoryOf(makeTxn({ merchant: '蜜雪冰城', tradeType: '餐饮美食' }))
    expect(result.categoryId).toBe('cat_food')
    expect(result.subCategoryId).toBe('cat_food_drink')
  })

  it('用户规则优先于平台分类', () => {
    const txn = makeTxn({ merchant: '绿尚鲜', tradeType: '餐饮美食' })
    const rule = {
      id: 'r1',
      scope: { type: 'merchant' as const, value: '绿尚鲜' },
      action: 'categorize' as const,
      categoryId: 'cat_other',
      origin: 'user' as const,
      hitCount: 0,
      priority: 0,
      enabled: true,
    }
    expect(classifyTransaction(txn, [rule]).categoryId).toBe('cat_other')
  })

  it('用户已手工指定分类时，平台分类不动它', () => {
    const txn = makeTxn({ merchant: '绿尚鲜', tradeType: '餐饮美食', categoryId: 'cat_travel' })
    expect(classifyTransaction(txn, []).categoryId).toBe('cat_travel')
  })
})

describe('支付宝记账本一级分类兜底', () => {
  it.each([
    ['餐饮', 'cat_food', undefined],
    ['购物', 'cat_shopping', undefined],
    ['生活日用', 'cat_shopping', 'cat_shopping_daily'],
    ['穿搭美容', 'cat_shopping', 'cat_shopping_clothing'],
    ['休闲玩乐', 'cat_entertainment', undefined],
    ['学习', 'cat_education', undefined],
    ['交通', 'cat_transport', undefined],
    ['交通出行', 'cat_transport', undefined],
    ['住房物业', 'cat_housing', undefined],
    ['医疗保健', 'cat_medical', undefined],
    ['医疗健康', 'cat_medical', undefined],
    ['酒店旅游', 'cat_travel', undefined],
    ['美容美发', 'cat_shopping', 'cat_shopping_beauty'],
    ['数码电器', 'cat_shopping', 'cat_shopping_digital'],
    ['运动户外', 'cat_shopping', 'cat_shopping_sports'],
    ['运动', 'cat_entertainment', 'cat_entertainment_sport'],
    ['金融保险', 'cat_other', 'cat_other_finance'],
    ['生活服务', 'cat_other', 'cat_other_service'],
  ])('「%s」→ %s', (platformCategory, categoryId, subCategoryId) => {
    const result = categoryOf(makeTxn({ merchant: '某某', tradeType: platformCategory }))
    expect(result.categoryId).toBe(categoryId)
    expect(result.subCategoryId).toBe(subCategoryId)
  })
})

describe('不映射的分类保持原样', () => {
  it.each([
    '充值缴费',
    '商业服务',
    '其他',
    '转账红包',
    '投资理财',
    '信用借还',
    '家居家装',
    '爱车养车',
    '亲子',
  ])('「%s」不猜，落回 cat_other', (platformCategory) => {
    expect(
      categoryOf(makeTxn({ merchant: '某某', tradeType: platformCategory })).categoryId,
    ).toBe('cat_other')
  })
})

describe('不影响其他来源', () => {
  it('微信的「转账」交易类型不会被当成支付宝分类', () => {
    const txn = makeTxn({
      merchant: '张三',
      tradeType: '转账',
      sourceRef: { source: 'wechat', batchId: 'batch', rowNo: 1 },
    })
    expect(categoryOf(txn).categoryId).toBe('cat_other')
  })

  it('通用来源即使交易类型叫「餐饮美食」也不吃这个兜底', () => {
    const txn = makeTxn({
      merchant: '某某店',
      tradeType: '餐饮美食',
      sourceRef: { source: 'generic', batchId: 'batch', rowNo: 1 },
    })
    expect(categoryOf(txn).categoryId).toBe('cat_other')
  })
})
