import { describe, expect, it } from 'vitest'

import { applyRefundPairs, applyRefundPairsWithReport } from '../src/core/refund/apply'
import { MemoryRepo } from '../src/core/store/index'
import type { Entry } from '../src/core/model/types'
import type { RefundPair } from '../src/core/refund/pair'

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

function pair(refundId: string, expenseId: string, amountCents: number): RefundPair {
  return { refundId, expenseId, amountCents, score: 0.5, via: 'fuzzy' }
}

describe('applyRefundPairs 写库前额度复核', () => {
  // P1-7：pairRefunds 已经按额度配过，但写库仍要复核一次——
  // 调用方可能传入过期的 pair，或者账本在配对之后又变了。
  it('超额 pair 不写 refundOf，报告 quota-exceeded', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry('e1', { amountCents: 10000 }),
      refund('r1', { amountCents: 8000, refundOf: 'e1' }),
      refund('r2', { amountCents: 5000 }),
    ])

    const report = await applyRefundPairsWithReport(repo, [pair('r2', 'e1', 5000)])

    expect(report.applied).toBe(0)
    expect(report.rejected).toEqual([
      { refundId: 'r2', expenseId: 'e1', reason: 'quota-exceeded' },
    ])
    expect((await repo.getEntry('r2'))?.refundOf).toBeUndefined()
  })

  it('额度正好够时写入，applied 为 1、没有拒绝项', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry('e1', { amountCents: 10000 }),
      refund('r1', { amountCents: 8000, refundOf: 'e1' }),
      refund('r3', { amountCents: 2000 }),
    ])

    const report = await applyRefundPairsWithReport(repo, [pair('r3', 'e1', 2000)])

    expect(report.applied).toBe(1)
    expect(report.rejected).toEqual([])
    expect((await repo.getEntry('r3'))?.refundOf).toBe('e1')
  })

  it('applyRefundPairs 走同一条复核（main.ts 用的就是它）', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([
      entry('e1', { amountCents: 10000 }),
      refund('r1', { amountCents: 8000, refundOf: 'e1' }),
      refund('r2', { amountCents: 5000 }),
    ])

    expect(await applyRefundPairs(repo, [pair('r2', 'e1', 5000)])).toBe(0)
    expect((await repo.getEntry('r2'))?.refundOf).toBeUndefined()
  })
})
