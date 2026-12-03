import { describe, expect, it } from 'vitest'

import { canAttachRefund } from '../src/core/refund/attach'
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

describe('canAttachRefund', () => {
  it('已退合计加新退款不超过原额时允许挂接', () => {
    expect(canAttachRefund(entry('e1'), [refund('r1', { refundOf: 'e1', amountCents: 8000 })], 2000)).toBe(
      true,
    )
  })

  it('超过原额时拒绝，避免挂出负净额', () => {
    expect(canAttachRefund(entry('e1'), [refund('r1', { refundOf: 'e1', amountCents: 8000 })], 3000)).toBe(
      false,
    )
  })

  it('父行不是支出、金额非正、自己就是退款时都拒绝', () => {
    expect(canAttachRefund(entry('i1', { flowType: 'income' }), [], 100)).toBe(false)
    expect(canAttachRefund(entry('e1'), [], 0)).toBe(false)
    expect(canAttachRefund(entry('r1', { flowType: 'refund' }), [], 100)).toBe(false)
  })

  it('只统计挂到这笔支出上的退款，别的支出不算', () => {
    const others = [refund('r1', { refundOf: 'e2', amountCents: 9000 })]
    expect(canAttachRefund(entry('e1'), others, 10000)).toBe(true)
  })
})
