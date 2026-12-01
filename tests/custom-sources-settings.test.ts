/**
 * 自建来源在设置里的落盘与读回：data.json 会被手改，也会被同步工具揉进半份旧值。
 * 一条脏档案只能坏它自己，不能让整页设置白屏，也不能让两套规则抢同一批账。
 */

import { describe, expect, it } from 'vitest'

import { normalizeSettings } from '../src/ui/settings-schema'

function profile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'custom:amex0001',
    name: 'Amex 白金卡',
    enabled: true,
    keywords: ['amex', 'american express'],
    headers: ['Date', 'Description', 'Amount'],
    amountShape: 'single',
    amountSign: 'positive-out',
    dayOrder: 'mdy',
    decimalComma: false,
    delimiter: ',',
    currency: 'USD',
    columns: { occurredAt: 'Date', merchant: 'Description', amount: 'Amount' },
    ...overrides,
  }
}

describe('normalizeSettings · customSources', () => {
  it('缺省是空数组', () => {
    expect(normalizeSettings({}).customSources).toEqual([])
  })

  it('合法档案原样保留', () => {
    const list = normalizeSettings({ customSources: [profile()] }).customSources
    expect(list).toHaveLength(1)
    expect(list[0]?.id).toBe('custom:amex0001')
    expect(list[0]?.amountSign).toBe('positive-out')
    expect(list[0]?.delimiter).toBe(',')
    expect(list[0]?.columns.occurredAt).toBe('Date')
  })

  it('id 不是 custom: 开头 → 丢掉', () => {
    expect(normalizeSettings({ customSources: [profile({ id: 'amex' })] }).customSources).toEqual([])
  })

  it('重复 id 只留第一条（否则 dedupKey 会被两套规则抢）', () => {
    const list = normalizeSettings({
      customSources: [profile({ name: '第一份' }), profile({ name: '第二份' })],
    }).customSources
    expect(list).toHaveLength(1)
    expect(list[0]?.name).toBe('第一份')
  })

  it('枚举坏值回默认，不整条丢掉', () => {
    const list = normalizeSettings({
      customSources: [profile({ amountShape: 'nope', amountSign: 42, dayOrder: 'xx', delimiter: '|' })],
    }).customSources
    expect(list[0]?.amountShape).toBe('single')
    expect(list[0]?.amountSign).toBe('negative-out')
    expect(list[0]?.dayOrder).toBe('auto')
    expect(list[0]?.delimiter).toBe('auto')
  })

  it('列映射只留白名单字段', () => {
    const list = normalizeSettings({
      customSources: [profile({ columns: { occurredAt: 'Date', bogus: 'X', amount: '  ' } })],
    }).customSources
    expect(list[0]?.columns).toEqual({ occurredAt: 'Date' })
  })

  it('认不出的币种置空（跟账本），不是整条丢', () => {
    const list = normalizeSettings({ customSources: [profile({ currency: 'JPY' })] }).customSources
    expect(list[0]?.currency).toBeNull()
  })
})
