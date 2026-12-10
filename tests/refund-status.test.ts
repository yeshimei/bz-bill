import { describe, expect, it } from 'vitest'

import { pendingRefunds, refundLinkStatus } from '../src/core/refund/status'
import { pairRefunds, type RefundPair } from '../src/core/refund/pair'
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

function refund(id: string, overrides: Partial<Entry> = {}): Entry {
  return entry(id, { flowType: 'refund', direction: 'in', ...overrides })
}

const pairs: RefundPair[] = [
  { refundId: 'r-auto', expenseId: 'e1', amountCents: 10000, score: 1, via: 'fuzzy' },
]

describe('refundLinkStatus', () => {
  it('规则能再配到同一笔 → 自动挂', () => {
    expect(refundLinkStatus(refund('r-auto', { refundOf: 'e1' }), pairs)).toBe('auto')
  })

  it('挂了但规则配不到 → 手动挂', () => {
    expect(refundLinkStatus(refund('r-manual', { refundOf: 'e1' }), pairs)).toBe('manual')
  })

  it('没挂 → 待挂载', () => {
    expect(refundLinkStatus(refund('r-pending'), pairs)).toBe('pending')
  })
})

describe('pendingRefunds', () => {
  it('留下没挂、规则也配不出来的退款', () => {
    const list = pendingRefunds(
      [
        refund('r-pending', { merchant: '甲', merchantKey: '甲' }),
        refund('r-auto', { refundOf: 'e1' }),
        refund('r-fuzzy', { merchant: '乙', merchantKey: '乙' }),
      ],
      [...pairs, { refundId: 'r-fuzzy', expenseId: 'e2', amountCents: 5000, score: 0.5, via: 'order' }],
    )
    expect(list.map((item) => item.id)).toEqual(['r-pending'])
  })

  it('refundOf 指向已删支出的孤儿退款并入待挂载，不再「不可见但仍计净支出」', () => {
    const orphan = refund('r-orphan', { refundOf: 'ghost' })
    const pairs = pairRefunds([orphan])
    expect(pendingRefunds([orphan], pairs).map((item) => item.id)).toEqual(['r-orphan'])
    // 挂接状态判成待挂载（不是「手动挂接」），账单页才会给挂接按钮
    expect(refundLinkStatus(orphan, pairs)).toBe('pending')
  })
})
