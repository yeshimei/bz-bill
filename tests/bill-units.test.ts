import { describe, expect, it } from 'vitest'

import { buildBillUnits } from '../src/core/refund/units'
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

describe('buildBillUnits', () => {
  it('支出和它的退款合成一个单元，退款按时间升序', () => {
    const units = buildBillUnits([
      entry('e1'),
      refund('r2', { refundOf: 'e1', date: '2026-11-08', occurredAt: '2026-11-08T12:00:00+08:00' }),
      refund('r1', { refundOf: 'e1', date: '2026-11-03', occurredAt: '2026-11-03T12:00:00+08:00' }),
    ])

    expect(units).toHaveLength(1)
    expect(units[0]?.kind).toBe('expense')
    if (units[0]?.kind === 'expense') {
      expect(units[0].expense.id).toBe('e1')
      expect(units[0].refunds.map((item) => item.id)).toEqual(['r1', 'r2'])
    }
  })

  it('没配上的退款单独成单元', () => {
    const units = buildBillUnits([refund('r1', { merchant: '拼多多', merchantKey: '拼多多' })])
    expect(units).toHaveLength(1)
    expect(units[0]?.kind).toBe('refund')
    if (units[0]?.kind === 'refund') {
      expect(units[0].refund.id).toBe('r1')
      expect(units[0].expense).toBeNull()
    }
  })

  it('收入和转账各成一个单元', () => {
    const units = buildBillUnits([
      entry('i1', { flowType: 'income', direction: 'in' }),
      entry('t1', { flowType: 'transfer', direction: 'out' }),
    ])

    expect(units.map((unit) => unit.kind).sort()).toEqual(['income', 'transfer'])
  })

  it('单元按主条目的发生时间倒序', () => {
    const units = buildBillUnits([
      entry('e1', { occurredAt: '2026-11-01T12:00:00+08:00' }),
      entry('e2', {
        occurredAt: '2026-11-05T12:00:00+08:00',
        date: '2026-11-05',
      }),
    ])

    expect(units.map((unit) => (unit.kind === 'expense' ? unit.expense.id : ''))).toEqual([
      'e2',
      'e1',
    ])
  })

  it('没有退款的支出也保留为一个单元', () => {
    const units = buildBillUnits([entry('e1')])
    expect(units).toHaveLength(1)
    expect(units[0]?.kind).toBe('expense')
    if (units[0]?.kind === 'expense') expect(units[0].refunds).toEqual([])
  })
})
