/**
 * 金额形态折叠：四种导出写法（单列 / 借贷两列 / 出-入两列 / 单列+标志）
 * × 两种符号约定（负数=支出 / 正数=支出）。
 *
 * 这是英文账单最容易整批反向的一层：Amex 与 Discover 的「购买为正」
 * 若按「负数=支出」读，会被下游当成转账整批剔除。
 */

import { describe, expect, it } from 'vitest'

import { foldAmount } from '../src/core/ingest/amount-shape'
import { normalizeFlowWord } from '../src/core/ingest/generic'

describe('foldAmount · 单列 + 符号约定', () => {
  it('负数=支出：-42.50 → 支出 4250', () => {
    expect(foldAmount({ shape: 'single', sign: 'negative-out', amount: '-42.50' })).toEqual({
      cents: 4250,
      flow: '支出',
    })
  })

  it('负数=支出：42.50 → 收入 4250', () => {
    expect(foldAmount({ shape: 'single', sign: 'negative-out', amount: '42.50' })).toEqual({
      cents: 4250,
      flow: '收入',
    })
  })

  it('正数=支出：42.50 → 支出 4250', () => {
    expect(foldAmount({ shape: 'single', sign: 'positive-out', amount: '42.50' })).toEqual({
      cents: 4250,
      flow: '支出',
    })
  })

  it('正数=支出：-42.50 → 收入 4250', () => {
    expect(foldAmount({ shape: 'single', sign: 'positive-out', amount: '-42.50' })).toEqual({
      cents: 4250,
      flow: '收入',
    })
  })

  it('0.00 不是一笔 → null', () => {
    expect(foldAmount({ shape: 'single', sign: 'negative-out', amount: '0.00' })).toEqual({
      cents: null,
      flow: '',
    })
  })

  it('空 → null', () => {
    expect(foldAmount({ shape: 'single', sign: 'negative-out', amount: '  ' })).toEqual({
      cents: null,
      flow: '',
    })
  })

  it('单列 + 借贷标志：正数按标志', () => {
    expect(
      foldAmount({ shape: 'single', sign: 'negative-out', amount: '100.00', flag: '贷' }),
    ).toEqual({ cents: 10000, flow: '收入' })
  })

  it('单列 + 借贷标志：负号优先于标志（冲销）', () => {
    expect(
      foldAmount({ shape: 'single', sign: 'negative-out', amount: '-100.00', flag: '贷' }),
    ).toEqual({ cents: 10000, flow: '支出' })
  })

  it('单列 + 英文标志 Debit → 支出', () => {
    expect(
      foldAmount({ shape: 'single', sign: 'negative-out', amount: '100.00', flag: 'Debit' }),
    ).toEqual({ cents: 10000, flow: '支出' })
  })
})

describe('foldAmount · 借贷两列', () => {
  it('Debit 有值 → 支出', () => {
    expect(foldAmount({ shape: 'debit-credit', sign: 'negative-out', debit: '42.50' })).toEqual({
      cents: 4250,
      flow: '支出',
    })
  })

  it('Credit 有值 → 收入', () => {
    expect(
      foldAmount({ shape: 'debit-credit', sign: 'negative-out', credit: '1,200.00' }),
    ).toEqual({ cents: 120000, flow: '收入' })
  })

  it('两列都是 0.00 → null', () => {
    expect(
      foldAmount({ shape: 'debit-credit', sign: 'negative-out', debit: '0.00', credit: '0.00' }),
    ).toEqual({ cents: null, flow: '' })
  })

  it('Debit 为负（冲销）→ 收入', () => {
    expect(foldAmount({ shape: 'debit-credit', sign: 'negative-out', debit: '-42.50' })).toEqual({
      cents: 4250,
      flow: '收入',
    })
  })

  it('Credit 为负（冲销）→ 支出', () => {
    expect(foldAmount({ shape: 'debit-credit', sign: 'negative-out', credit: '-42.50' })).toEqual({
      cents: 4250,
      flow: '支出',
    })
  })
})

describe('foldAmount · 出-入两列（YNAB 形态）', () => {
  it('Outflow 50.00 / Inflow 0.00 → 支出', () => {
    expect(
      foldAmount({ shape: 'outflow-inflow', sign: 'negative-out', outflow: '50.00', inflow: '0.00' }),
    ).toEqual({ cents: 5000, flow: '支出' })
  })

  it('Outflow 0.00 / Inflow 5,000.00 → 收入', () => {
    expect(
      foldAmount({
        shape: 'outflow-inflow',
        sign: 'negative-out',
        outflow: '0.00',
        inflow: '5,000.00',
      }),
    ).toEqual({ cents: 500000, flow: '收入' })
  })

  it('金额带货币符号也能读', () => {
    expect(
      foldAmount({
        shape: 'outflow-inflow',
        sign: 'negative-out',
        outflow: '$50.00',
        inflow: '$0.00',
      }),
    ).toEqual({ cents: 5000, flow: '支出' })
  })
})

describe('foldAmount · 小数分隔透传', () => {
  it('德式金额按 decimalComma 读', () => {
    expect(
      foldAmount({
        shape: 'single',
        sign: 'negative-out',
        amount: '-1.234,56',
        options: { decimalComma: true },
      }),
    ).toEqual({ cents: 123456, flow: '支出' })
  })
})

describe('normalizeFlowWord · 英文', () => {
  const cases: Array<[string, string]> = [
    ['Debit', '支出'],
    ['debit', '支出'],
    ['CREDIT', '收入'],
    ['Withdrawal', '支出'],
    ['Deposit', '收入'],
    ['Income', '收入'],
    ['DR', '支出'],
    ['CR', '收入'],
    ['out', '支出'],
    ['in', '收入'],
  ]

  it.each(cases)('%s → %s', (input, expected) => {
    expect(normalizeFlowWord(input)).toBe(expected)
  })

  it('POS PURCHASE → 支出', () => {
    expect(normalizeFlowWord('POS PURCHASE')).toBe('支出')
  })

  it('Direct Deposit → 收入', () => {
    expect(normalizeFlowWord('Direct Deposit')).toBe('收入')
  })

  it('Payment Received → 收入（received 优先于 payment）', () => {
    expect(normalizeFlowWord('Payment Received')).toBe('收入')
  })

  it('Credit Card Payment → 支出', () => {
    expect(normalizeFlowWord('Credit Card Payment')).toBe('支出')
  })

  it('商户名不应被误判：Dining / Printing / Winsome → 空串', () => {
    expect(normalizeFlowWord('Dining')).toBe('')
    expect(normalizeFlowWord('Printing')).toBe('')
    expect(normalizeFlowWord('Winsome')).toBe('')
  })
})
