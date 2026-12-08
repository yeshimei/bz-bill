import { describe, expect, it } from 'vitest'

import { RefundPairCache } from '../src/core/refund/cache'
import type { RefundPair } from '../src/core/refund/pair'
import type { Entry } from '../src/core/model/types'

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    batchId: 'b',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: id,
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

const pair: RefundPair = { refundId: 'r1', expenseId: 'e1', amountCents: 4000, score: 0.4, via: 'fuzzy' }

describe('RefundPairCache · 退款配对结果缓存', () => {
  it('账本条目没变时连续两次取配对，只重算一次，且沿用同一份结果', () => {
    const entries = [entry('e1'), entry('r1', { flowType: 'refund', direction: 'in' })]
    let compute = 0
    const cache = new RefundPairCache()

    const first = cache.pairsFor(entries, () => {
      compute += 1
      return [pair]
    })
    const second = cache.pairsFor(entries, () => {
      compute += 1
      return [pair]
    })

    expect(compute).toBe(1)
    expect(second).toBe(first)
  })

  it('账本条目变化（金额/日期/商户/退款归属）后重算一次', () => {
    const first = [entry('e1', { amountCents: 10000 })]
    const second = [entry('e1', { amountCents: 12000 })]
    let compute = 0
    const cache = new RefundPairCache()

    cache.pairsFor(first, () => {
      compute += 1
      return [pair]
    })
    cache.pairsFor(second, () => {
      compute += 1
      return [pair]
    })

    expect(compute).toBe(2)
  })

  it('invalidate 之后再取要重算', () => {
    const entries = [entry('e1')]
    let compute = 0
    const cache = new RefundPairCache()

    cache.pairsFor(entries, () => {
      compute += 1
      return [pair]
    })
    cache.invalidate()
    cache.pairsFor(entries, () => {
      compute += 1
      return [pair]
    })

    expect(compute).toBe(2)
  })
})
