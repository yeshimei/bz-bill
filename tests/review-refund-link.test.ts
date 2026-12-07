/**
 * 审核页手动指定退款挂接：提交之后才挂。
 *
 * 旧实现把参数写反了：`linkRefund(repo, entryId, txn.id)`，签名是
 * `(repo, refundEntryId, expenseId)`。entryId 是支出、txn.id 是还没入库的退款，
 * 函数先 `getEntry(txn.id)` 必为 null → 永远失败，调用点还不看返回值（P1-12）。
 *
 * 正确顺序：先提交把退款条目写出来，再按 txnId 找到它挂到用户选的支出上。
 * 这里断言账本里的最终状态（谁指向谁），不数内部调了谁。
 */

import { describe, expect, it } from 'vitest'

import { commitDecisions } from '../src/core/pipeline/commit'
import { linkRefundsAfterCommit } from '../src/core/refund/link'
import { MemoryRepo } from '../src/core/store/memory-repo'
import type { Decision, Txn } from '../src/core/model/types'

const BATCH = 'batch-refund-link'

function txn(id: string, overrides: Partial<Txn> = {}): Txn {
  return {
    id,
    batchId: BATCH,
    occurredAt: '2026-12-01T09:00:00+08:00',
    date: '2026-12-01',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    sourceRef: { source: 'wechat', batchId: BATCH, rowNo: 1 },
    externalId: id,
    fingerprint: `fp_${id}`,
    dedupKey: `wechat|${id}`,
    ...overrides,
  }
}

function confirmed(txnId: string): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'confirmed',
  }
}

async function write(repo: MemoryRepo, items: Txn[]): Promise<void> {
  await commitDecisions(items, items.map((item) => confirmed(item.id)), repo)
}

async function refundEntryOf(repo: MemoryRepo, txnId: string) {
  const entries = await repo.listEntries({ batchId: BATCH })
  return entries.find((entry) => entry.txnId === txnId)
}

describe('linkRefundsAfterCommit', () => {
  it('提交后按 txnId 找到新退款条目，refundOf 指向用户选的支出', async () => {
    const repo = new MemoryRepo()
    await write(repo, [txn('expense-1')])
    const expense = await refundEntryOf(repo, 'expense-1')
    expect(expense).toBeDefined()

    await write(repo, [
      txn('refund-1', {
        amountCents: 3000,
        direction: 'in',
        flowType: 'refund',
        occurredAt: '2026-12-02T09:00:00+08:00',
        date: '2026-12-02',
      }),
    ])

    const outcome = await linkRefundsAfterCommit(repo, BATCH, [
      { txnId: 'refund-1', expenseEntryId: expense!.id },
    ])

    expect(outcome).toEqual({ linked: 1, failed: [] })
    expect((await refundEntryOf(repo, 'refund-1'))?.refundOf).toBe(expense!.id)
  })

  it('父行已删 → 不挂，并报 missing-parent（调用方据此提示用户）', async () => {
    const repo = new MemoryRepo()
    await write(repo, [
      txn('refund-1', { amountCents: 3000, direction: 'in', flowType: 'refund' }),
    ])

    const outcome = await linkRefundsAfterCommit(repo, BATCH, [
      { txnId: 'refund-1', expenseEntryId: 'e_deleted' },
    ])

    expect(outcome.linked).toBe(0)
    expect(outcome.failed).toEqual([{ txnId: 'refund-1', reason: 'missing-parent' }])
    expect((await refundEntryOf(repo, 'refund-1'))?.refundOf).toBeUndefined()
  })

  it('退款超过原额 → 不挂，并报 over-limit', async () => {
    const repo = new MemoryRepo()
    await write(repo, [txn('expense-1', { amountCents: 10000 })])
    const expense = await refundEntryOf(repo, 'expense-1')
    await write(repo, [
      txn('refund-1', { amountCents: 12000, direction: 'in', flowType: 'refund' }),
    ])

    const outcome = await linkRefundsAfterCommit(repo, BATCH, [
      { txnId: 'refund-1', expenseEntryId: expense!.id },
    ])

    expect(outcome.linked).toBe(0)
    expect(outcome.failed).toEqual([{ txnId: 'refund-1', reason: 'over-limit' }])
    expect((await refundEntryOf(repo, 'refund-1'))?.refundOf).toBeUndefined()
  })

  it('退款根本没入库（比如被删了）→ 报 not-written，不误挂', async () => {
    const repo = new MemoryRepo()
    await write(repo, [txn('expense-1')])
    const expense = await refundEntryOf(repo, 'expense-1')

    const outcome = await linkRefundsAfterCommit(repo, BATCH, [
      { txnId: 'refund-never-written', expenseEntryId: expense!.id },
    ])

    expect(outcome).toEqual({
      linked: 0,
      failed: [{ txnId: 'refund-never-written', reason: 'not-written' }],
    })
  })
})
