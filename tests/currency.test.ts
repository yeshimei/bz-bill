/**
 * 账本本位币：符号与单位文案。
 *
 * 金额仍是整数「分」，所以只收两位小数货币；这里只测显示口径与设置校验，
 * 不测换算（多币种在 Entry 上，见后续切片）。
 */

import { afterEach, describe, expect, it } from 'vitest'

import {
  CURRENCIES,
  currencyInfo,
  currencySymbol,
  currencyUnit,
  currentCurrency,
  isCurrencyCode,
  setCurrency,
} from '../src/core/ledger/currency'
import { setLocale } from '../src/i18n/strings'
import { normalizeSettings } from '../src/ui/settings-schema'

afterEach(() => {
  setCurrency('CNY')
  setLocale('zh')
})

describe('currency', () => {
  it('默认本位币是人民币', () => {
    expect(currentCurrency()).toBe('CNY')
    expect(currencySymbol()).toBe('¥')
    expect(currencyUnit()).toBe('元')
  })

  it('切到美元后符号与单位都跟着变', () => {
    setCurrency('USD')
    expect(currentCurrency()).toBe('USD')
    expect(currencySymbol()).toBe('$')
    expect(currencyUnit()).toBe('USD')
  })

  it('人民币在英文界面写 CNY，不写「元」', () => {
    setLocale('en')
    expect(currencyUnit()).toBe('CNY')
  })

  it('未知币种不崩，回人民币', () => {
    expect(currencyInfo('JPY').code).toBe('CNY')
    expect(isCurrencyCode('JPY')).toBe(false)
    expect(isCurrencyCode('EUR')).toBe(true)
  })

  it('列表里都是两位小数货币（不含 JPY / KRW）', () => {
    const codes = CURRENCIES.map((item) => item.code)
    expect(codes).not.toContain('JPY')
    expect(codes).not.toContain('KRW')
  })
})

describe('normalizeSettings · currency', () => {
  it('缺省回 CNY', () => {
    expect(normalizeSettings({}).currency).toBe('CNY')
  })

  it('认识的币种保留', () => {
    expect(normalizeSettings({ currency: 'USD' }).currency).toBe('USD')
  })

  it('不认识的币种回默认，不让账本卡在空单位', () => {
    expect(normalizeSettings({ currency: 'JPY' }).currency).toBe('CNY')
    expect(normalizeSettings({ currency: 42 }).currency).toBe('CNY')
  })
})
