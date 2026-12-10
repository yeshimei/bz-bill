import { describe, expect, it } from 'vitest'

import { toMonthlyReport } from '../src/core/export/report'
import type { Entry } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b',
    date: '2026-11-03',
    occurredAt: '2026-11-03T12:00:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸',
    merchantKey: '瑞幸',
    categoryId: 'cat_food',
    subCategoryId: 'cat_food_coffee',
    tags: [],
    fromAccountId: 'acct_wechat_wallet',
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    createdAt: '2026-11-03T00:00:00.000Z',
    updatedAt: '2026-11-03T00:00:00.000Z',
    ...overrides,
  }
}

describe('toMonthlyReport', () => {
  it('生成带 frontmatter、KPI、分类与明细的月报', () => {
    const md = toMonthlyReport([entry()], '2026-11', {
      categoryNameMap: { cat_food: '餐饮', cat_food_coffee: '咖啡' },
    })
    expect(md.startsWith('---')).toBe(true)
    expect(md).toContain('type: bz-bill-monthly')
    expect(md).toContain('# 2026-11 账单报告')
    expect(md).toContain('餐饮')
    expect(md).toContain('瑞幸')
    expect(md).toContain('18.00')
  })

  it('只统计目标月份', () => {
    const md = toMonthlyReport(
      [entry(), entry({ id: 'e2', date: '2026-10-03', occurredAt: '2026-10-03T12:00:00+08:00', merchant: '十月商户' })],
      '2026-11',
    )
    expect(md).toContain('瑞幸')
    expect(md).not.toContain('十月商户')
  })

  it('空月份也能生成，不抛错', () => {
    const md = toMonthlyReport([], '2026-11')
    expect(md).toContain('# 2026-11 账单报告')
    expect(md).toContain('没有支出')
  })

  it('明细可以限制条数', () => {
    const many = Array.from({ length: 5 }, (_, index) =>
      entry({ id: `e${index}`, merchant: `商户${index}` }),
    )
    const md = toMonthlyReport(many, '2026-11', { detailLimit: 2 })
    expect(md).toContain('商户0')
    expect(md).toContain('共 5 笔')
  })

  it('转义表格里的竖线', () => {
    const md = toMonthlyReport([entry({ merchant: 'A|B' })], '2026-11')
    expect(md).toContain('A\\|B')
  })

  it('退款大于支出的净退款月，净额行如实写「退回来」，不取绝对值冒充支出', () => {
    const md = toMonthlyReport(
      [
        entry({ id: 'e1', amountCents: 2_000, merchant: '早餐' }),
        entry({
          id: 'r1',
          amountCents: 5_000,
          direction: 'in',
          flowType: 'refund',
          merchant: '早餐',
          date: '2026-11-05',
          occurredAt: '2026-11-05T12:00:00+08:00',
        }),
      ],
      '2026-11',
    )

    expect(md).toContain('退回来 30.00')
    expect(md).not.toContain('| 净支出 | 30.00')
  })

  it('外币明细按原币 + 币种代码写，未折算的标出来且不进合计', () => {
    const md = toMonthlyReport(
      [
        entry({ id: 'e1' }),
        entry({
          id: 'u1',
          amountCents: 5_000,
          currency: 'USD',
          originalAmountCents: 5_000,
          merchant: 'Blue Bottle',
        }),
      ],
      '2026-11',
    )

    // 本位币明细仍是「元」
    expect(md).toContain('-18.00 元')
    // 外币没有汇率：原币 + 代码，并注明未折算
    expect(md).toContain('-50.00 USD（未折算）')
    expect(md).toContain('外币未折算')
    // 合计只算本位币
    expect(md).toContain('18.00 元')
  })

  it('有汇率的外币明细按原币写，合计按折算后的本位币', () => {
    const md = toMonthlyReport(
      [
        entry({ id: 'e1' }),
        entry({
          id: 'u1',
          amountCents: 5_000,
          currency: 'USD',
          originalAmountCents: 5_000,
          fxRate: 7.2,
          merchant: 'Blue Bottle',
        }),
      ],
      '2026-11',
    )

    expect(md).toContain('-50.00 USD')
    expect(md).not.toContain('-50.00 USD（未折算）')
    // 18 + 50 × 7.2 = 378
    expect(md).toContain('378.00 元')
  })
})
