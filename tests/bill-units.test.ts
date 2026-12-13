import { describe, expect, it } from 'vitest'

import { buildBillUnits, buildMonthUnits, selectBillUnits, unitDate, unitEntries } from '../src/core/refund/units'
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

describe('buildMonthUnits', () => {
  it('同月的一出一退合在一个支出单元里，父行拿得到退款', () => {
    const expense = entry('e1')
    const refundRow = refund('r1', { refundOf: 'e1' })

    const units = buildMonthUnits([expense, refundRow], '2026-11', [expense, refundRow])

    expect(units).toHaveLength(1)
    expect(units[0]?.kind).toBe('expense')
    if (units[0]?.kind === 'expense') {
      expect(units[0].expense.id).toBe('e1')
      expect(units[0].refunds.map((item) => item.id)).toEqual(['r1'])
    }
  })

  it('跨月退款留在自己的月份，并带上原支出', () => {
    const expense = entry('e1', {
      date: '2026-11-01',
      occurredAt: '2026-11-01T12:00:00+08:00',
    })
    const refundRow = refund('r1', {
      refundOf: 'e1',
      date: '2026-12-02',
      occurredAt: '2026-12-02T12:00:00+08:00',
    })

    const units = buildMonthUnits([refundRow], '2026-12', [expense, refundRow])

    expect(units).toHaveLength(1)
    expect(units[0]?.kind).toBe('refund')
    if (units[0]?.kind === 'refund') {
      expect(units[0].refund.id).toBe('r1')
      expect(units[0].expense?.id).toBe('e1')
    }
  })

  it('只取本月的账，别的月份不混进来', () => {
    const november = entry('e1')
    const december = entry('e2', { date: '2026-12-01', occurredAt: '2026-12-01T09:00:00+08:00' })

    const units = buildMonthUnits([november, december], '2026-11', [november, december])

    expect(units.map((unit) => (unit.kind === 'expense' ? unit.expense.id : ''))).toEqual(['e1'])
  })

  it('空月份返回空列表', () => {
    expect(buildMonthUnits([], '2026-11', [])).toEqual([])
  })
})

describe('unitEntries / unitDate', () => {
  it('支出单元展开为父行加退款，日期跟着父行走', () => {
    const units = buildBillUnits([
      entry('e1', { date: '2026-11-06', occurredAt: '2026-11-06T12:00:00+08:00' }),
      refund('r1', {
        refundOf: 'e1',
        date: '2026-11-10',
        occurredAt: '2026-11-10T12:00:00+08:00',
      }),
    ])

    const unit = units[0]
    expect(unit).toBeDefined()
    if (unit === undefined) return
    expect(unitEntries(unit).map((item) => item.id)).toEqual(['e1', 'r1'])
    expect(unitDate(unit)).toBe('2026-11-06')
  })

  it('未匹配退款用自己的日期', () => {
    const units = buildBillUnits([refund('r1', { date: '2026-11-04' })])
    const unit = units[0]
    expect(unit).toBeDefined()
    if (unit === undefined) return
    expect(unitDate(unit)).toBe('2026-11-04')
  })
})

describe('selectBillUnits', () => {
  const units = buildBillUnits([
    entry('e1', { date: '2026-11-06' }),
    refund('r1', { refundOf: 'e1', date: '2026-11-10' }),
    entry('i1', { flowType: 'income', direction: 'in', date: '2026-11-05' }),
    entry('t1', { flowType: 'transfer', date: '2026-11-03' }),
    refund('r2', { merchant: '拼多多', merchantKey: '拼多多', date: '2026-11-04' }),
    entry('e2', { reimbursement: 'pending', date: '2026-11-02' }),
  ])

  it('全部：所有单元都留着', () => {
    expect(selectBillUnits(units, 'all')).toHaveLength(5)
  })

  it('支出：只留支出单元，退款子行仍挂在里面', () => {
    const picked = selectBillUnits(units, 'expense')
    expect(picked.map((unit) => unit.kind)).toEqual(['expense', 'expense'])
    expect(picked.some((unit) => unit.kind === 'expense' && unit.refunds.length > 0)).toBe(true)
  })

  it('退款：把挂在支出下的退款拆出来，父行不重复出现', () => {
    const picked = selectBillUnits(units, 'refund')
    expect(picked).toHaveLength(2)
    expect(picked.every((unit) => unit.kind === 'refund')).toBe(true)
    const linked = picked.find((unit) => unit.kind === 'refund' && unit.refund.id === 'r1')
    expect(linked?.kind === 'refund' ? linked.expense?.id : undefined).toBe('e1')
  })

  it('不计收支：留转账和未匹配退款，已挂到支出的退款不重复列', () => {
    const picked = selectBillUnits(units, 'other')
    expect(picked.map((unit) => unit.kind).sort()).toEqual(['refund', 'transfer'])
    expect(picked.some((unit) => unit.kind === 'refund' && unit.refund.id === 'r2')).toBe(true)
  })

  it('待报销：只留待报销的支出', () => {
    const picked = selectBillUnits(units, 'reimburse')
    expect(picked).toHaveLength(1)
    expect(picked[0]?.kind === 'expense' ? picked[0].expense.id : '').toBe('e2')
  })
})
