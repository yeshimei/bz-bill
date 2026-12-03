import { describe, expect, it } from 'vitest'

import { groupRefunds } from '../src/core/refund/group'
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
  return entry(id, {
    flowType: 'refund',
    direction: 'in',
    ...overrides,
  })
}

describe('groupRefunds', () => {
  it('refundOf 指向支出时，退款挂到该支出下面', () => {
    const expense = entry('e1')
    const r1 = refund('r1', { refundOf: 'e1', date: '2026-11-03' })
    const grouped = groupRefunds([expense, r1])

    expect(grouped.groups.get('e1')?.expense.id).toBe('e1')
    expect(grouped.groups.get('e1')?.refunds.map((item) => item.id)).toEqual(['r1'])
    expect(grouped.unpaired).toEqual([])
  })

  it('多笔退款按发生时间升序', () => {
    const grouped = groupRefunds([
      entry('e1'),
      refund('r2', { refundOf: 'e1', date: '2026-11-08', occurredAt: '2026-11-08T12:00:00+08:00' }),
      refund('r1', { refundOf: 'e1', date: '2026-11-03', occurredAt: '2026-11-03T12:00:00+08:00' }),
    ])

    expect(grouped.groups.get('e1')?.refunds.map((item) => item.id)).toEqual(['r1', 'r2'])
  })

  it('没有退款的支出不进 groups', () => {
    const grouped = groupRefunds([entry('e1'), entry('e2')])
    expect(grouped.groups.size).toBe(0)
  })

  it('退款没有 refundOf 时，按同商户、30 天内、金额不超的规则现算', () => {
    const grouped = groupRefunds([
      entry('e1', { amountCents: 10000 }),
      refund('r1', { amountCents: 4000, date: '2026-11-05', occurredAt: '2026-11-05T12:00:00+08:00' }),
    ])

    expect(grouped.groups.get('e1')?.refunds.map((item) => item.id)).toEqual(['r1'])
    expect(grouped.unpaired).toEqual([])
  })

  it('配不上的退款进 unpaired', () => {
    const grouped = groupRefunds([
      entry('e1', { amountCents: 10000 }),
      refund('r1', {
        amountCents: 4000,
        date: '2026-09-01',
        occurredAt: '2026-09-01T12:00:00+08:00',
      }),
    ])

    expect(grouped.groups.size).toBe(0)
    expect(grouped.unpaired.map((item) => item.id)).toEqual(['r1'])
  })

  it('refundOf 指向不存在的条目时当未配对，不参与现算', () => {
    const grouped = groupRefunds([
      entry('e1'),
      refund('r1', { refundOf: 'ghost' }),
    ])

    expect(grouped.groups.size).toBe(0)
    expect(grouped.unpaired.map((item) => item.id)).toEqual(['r1'])
  })

  it('同一笔支出的多笔部分退款各挂一次', () => {
    const grouped = groupRefunds([
      entry('e1', { amountCents: 10000 }),
      refund('r1', { refundOf: 'e1', amountCents: 3000, date: '2026-11-03' }),
      refund('r2', { refundOf: 'e1', amountCents: 7000, date: '2026-11-04' }),
    ])

    expect(grouped.groups.get('e1')?.refunds.map((item) => item.id)).toEqual(['r1', 'r2'])
  })

  it('退款指向的支出在别的月份时，仍能带出父行信息', () => {
    const expense = entry('e1', { date: '2026-11-28', occurredAt: '2026-11-28T12:00:00+08:00' })
    const r1 = refund('r1', {
      refundOf: 'e1',
      date: '2026-12-03',
      occurredAt: '2026-12-03T12:00:00+08:00',
    })

    // 本月只传退款，父行在另一段：不挂组，但要能查到冲的是哪笔
    const grouped = groupRefunds([r1], [expense, r1])
    expect(grouped.groups.size).toBe(0)
    expect(grouped.unpaired.map((item) => item.id)).toEqual(['r1'])
    expect(grouped.externalParents.get('r1')?.id).toBe('e1')
  })
})
