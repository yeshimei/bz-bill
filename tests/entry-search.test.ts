import { describe, expect, it } from 'vitest'

import { entryMatchesKeyword } from '../src/core/ledger/search'
import type { Entry } from '../src/core/model/types'

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b1',
    occurredAt: '2026-12-15T12:31:00+08:00',
    date: '2026-12-15',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    categoryId: 'cat_food',
    fromAccountId: 'acct_cash',
    accountOrigin: 'rule',
    sourceRef: { source: 'manual', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    tags: [],
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    ...over,
  }
}

describe('entryMatchesKeyword', () => {
  it('空关键词全部命中', () => {
    expect(entryMatchesKeyword(entry(), '   ')).toBe(true)
  })

  it('付款方式参与搜索：搜「现金」只命中用现金记的账', () => {
    const cash = entry({ payMethod: '现金' })
    const wechat = entry({ payMethod: '微信' })
    expect(entryMatchesKeyword(cash, '现金')).toBe(true)
    expect(entryMatchesKeyword(wechat, '现金')).toBe(false)
  })

  it('原有字段（商户 / 备注 / 金额 / 日期）照常命中', () => {
    const e = entry({ note: '和同事', amountCents: 12800 })
    expect(entryMatchesKeyword(e, '瑞幸')).toBe(true)
    expect(entryMatchesKeyword(e, '同事')).toBe(true)
    expect(entryMatchesKeyword(e, '128')).toBe(true)
    expect(entryMatchesKeyword(e, '2026-12-15')).toBe(true)
  })
})
