import { describe, expect, it } from 'vitest'

import { importManualEntry } from '../src/core/manual/commit'
import { MemoryRepo } from '../src/core/store/memory-repo'
import type { Entry } from '../src/core/model/types'

function expenseInput(overrides: Record<string, unknown> = {}) {
  return {
    date: '2026-11-01',
    merchant: '京东',
    amount: '100',
    flow: 'expense' as const,
    ...overrides,
  }
}

function refundInput(overrides: Record<string, unknown> = {}) {
  return {
    date: '2026-11-05',
    merchant: '京东',
    amount: '100',
    flow: 'refund' as const,
    ...overrides,
  }
}

async function entriesOf(repo: MemoryRepo): Promise<Entry[]> {
  return repo.listEntries()
}

describe('手动录入退款挂接', () => {
  it('指定 refundOf 时，新入库的退款指向那笔支出', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(expenseInput(), repo)
    const expense = (await entriesOf(repo))[0]
    expect(expense).toBeDefined()

    await importManualEntry(refundInput({ refundOf: expense?.id }), repo)

    const refund = (await entriesOf(repo)).find((entry) => entry.flowType === 'refund')
    expect(refund?.refundOf).toBe(expense?.id)
  })

  it('不指定 refundOf 时不写关联，留给自动配对', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(expenseInput(), repo)
    await importManualEntry(refundInput(), repo)

    const refund = (await entriesOf(repo)).find((entry) => entry.flowType === 'refund')
    expect(refund?.refundOf).toBeUndefined()
  })

  it('refundOf 指向的不是支出时不写关联', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(expenseInput(), repo)
    await importManualEntry(
      expenseInput({ date: '2026-11-02', merchant: '淘宝', amount: '30' }),
      repo,
    )
    const other = (await entriesOf(repo))[1]
    expect(other).toBeDefined()

    // 指向另一笔支出之外的条目：先造一笔收入
    await importManualEntry(
      expenseInput({ date: '2026-11-03', merchant: '工资', amount: '5000', flow: 'income' }),
      repo,
    )
    const income = (await entriesOf(repo)).find((entry) => entry.flowType === 'income')
    expect(income).toBeDefined()

    await importManualEntry(refundInput({ refundOf: income?.id }), repo)

    const refund = (await entriesOf(repo)).find((entry) => entry.flowType === 'refund')
    expect(refund?.refundOf).toBeUndefined()
  })

  it('退款合计超过原额时不写关联，避免父行算出负净额', async () => {
    const repo = new MemoryRepo()
    await importManualEntry(expenseInput({ amount: '100' }), repo)
    const expense = (await entriesOf(repo))[0]
    expect(expense).toBeDefined()

    await importManualEntry(
      refundInput({ amount: '80', refundOf: expense?.id }),
      repo,
    )
    await importManualEntry(
      refundInput({ date: '2026-11-06', amount: '30', refundOf: expense?.id }),
      repo,
    )

    const refunds = (await entriesOf(repo)).filter((entry) => entry.flowType === 'refund')
    const second = refunds.find((entry) => entry.amountCents === 3000)
    expect(second?.refundOf).toBeUndefined()
  })
})
