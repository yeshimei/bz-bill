/**
 * parseAmountToCents 的英文 / 欧陆写法。
 *
 * 分工同 datetime-intl：normalize.test.ts 守既有写法，这里只收新增写法。
 * 小数分隔必须由调用方按文件给（`decimalComma`）——`1.234` 在两种习惯里
 * 差 1000 倍，不能靠猜。
 */

import { describe, expect, it } from 'vitest'

import { parseAmountToCents } from '../src/core/normalize/money'

describe('parseAmountToCents · 德式（逗号小数）', () => {
  it('1.234,56 → 123456', () => {
    expect(parseAmountToCents('1.234,56', { decimalComma: true })).toBe(123456)
  })

  it('1 234,56（空格千分位）→ 123456', () => {
    expect(parseAmountToCents('1 234,56', { decimalComma: true })).toBe(123456)
  })

  it('1.234.567,89 → 123456789', () => {
    expect(parseAmountToCents('1.234.567,89', { decimalComma: true })).toBe(123456789)
  })

  it('0,99 → 99', () => {
    expect(parseAmountToCents('0,99', { decimalComma: true })).toBe(99)
  })

  it('12,50 € → 1250', () => {
    expect(parseAmountToCents('12,50 €', { decimalComma: true })).toBe(1250)
  })

  it('1234,56（无千分位）→ 123456', () => {
    expect(parseAmountToCents('1234,56', { decimalComma: true })).toBe(123456)
  })

  it('1.005,00 半进位 → 100500', () => {
    expect(parseAmountToCents('1.005,00', { decimalComma: true })).toBe(100500)
  })

  it('0,005 → 进位 1 分', () => {
    expect(parseAmountToCents('0,005', { decimalComma: true })).toBe(1)
  })

  it('没给 decimalComma 时德式写法 → null（不猜）', () => {
    expect(parseAmountToCents('1.234,56')).toBeNull()
    expect(parseAmountToCents('1234,56')).toBeNull()
  })
})

describe('parseAmountToCents · 千分位与符号', () => {
  it("瑞士 1'234.56 → 123456", () => {
    expect(parseAmountToCents("1'234.56")).toBe(123456)
  })

  it('空格千分位 1 234.56 → 123456', () => {
    expect(parseAmountToCents('1 234.56')).toBe(123456)
  })

  it('尾部负号 42.50- → -4250', () => {
    expect(parseAmountToCents('42.50-')).toBe(-4250)
  })

  it('Unicode 减号 −42.50 → -4250', () => {
    expect(parseAmountToCents('−42.50')).toBe(-4250)
  })

  it('符号与数字之间有空格 - 1,234.56 → -123456', () => {
    expect(parseAmountToCents('- 1,234.56')).toBe(-123456)
  })

  it('正号 +42.50 → 4250', () => {
    expect(parseAmountToCents('+42.50')).toBe(4250)
  })
})

describe('parseAmountToCents · CR / DR 与货币码', () => {
  it('1,234.56 CR（贷方）→ 123456', () => {
    expect(parseAmountToCents('1,234.56 CR')).toBe(123456)
  })

  it('42.50 DR（借方）→ -4250', () => {
    expect(parseAmountToCents('42.50 DR')).toBe(-4250)
  })

  it('小写 dr 同样识别', () => {
    expect(parseAmountToCents('42.50 dr')).toBe(-4250)
  })

  it('USD 1,234.56 → 123456', () => {
    expect(parseAmountToCents('USD 1,234.56')).toBe(123456)
  })

  it('1,234.56 USD → 123456', () => {
    expect(parseAmountToCents('1,234.56 USD')).toBe(123456)
  })

  it('EUR 12,50 + decimalComma → 1250', () => {
    expect(parseAmountToCents('EUR 12,50', { decimalComma: true })).toBe(1250)
  })

  it('₹1,299.00 → 129900', () => {
    expect(parseAmountToCents('₹1,299.00')).toBe(129900)
  })

  it('₩12,000 → 1200000', () => {
    expect(parseAmountToCents('₩12,000')).toBe(1200000)
  })

  it('括号 + 德式 (1.234,56) → -123456', () => {
    expect(parseAmountToCents('(1.234,56)', { decimalComma: true })).toBe(-123456)
  })
})

describe('parseAmountToCents · 错误写法仍然拒绝', () => {
  const invalid: Array<[string, string]> = [
    ['1,2,3', '千分位组不是三位'],
    ['1,2800', '千分位组不是三位'],
    ['12.3.4', '多个小数点'],
    ['--128', '重复负号'],
  ]

  it.each(invalid)('%s（%s）→ null', (input) => {
    expect(parseAmountToCents(input)).toBeNull()
  })

  it('德式写法缺 decimalComma → null', () => {
    expect(parseAmountToCents('1.234,56')).toBeNull()
  })

  it('给了 decimalComma 却用美国写法 → null', () => {
    expect(parseAmountToCents('1,234.56', { decimalComma: true })).toBeNull()
  })
})
