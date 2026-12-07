import { describe, expect, it } from 'vitest'

import { detectChanges } from '../src/core/change/detect'
import { applyChanges } from '../src/core/change/apply'
import { MemoryRepo } from '../src/core/store/memory-repo'
import type { ChangeRecord, Entry, Txn } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b1',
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
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: 'wx1',
    fingerprint: 'fp-old',
    dedupKey: 'wechat|wx1',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'b2:1',
    batchId: 'b2',
    sourceRef: { source: 'wechat', batchId: 'b2', rowNo: 1 },
    externalId: 'wx1',
    fingerprint: 'fp-new',
    dedupKey: 'wechat|wx1',
    occurredAt: '2026-11-01T12:00:00+08:00',
    date: '2026-11-01',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    ...overrides,
  }
}

describe('detectChanges', () => {
  it('金额变了 → amount_changed', () => {
    const changes = detectChanges([txn({ amountCents: 9000 })], new Map([['b2:1', entry()]]), 'b2')
    expect(changes).toHaveLength(1)
    expect(changes[0]?.kind).toBe('amount_changed')
    expect(changes[0]?.before.amountCents).toBe(10000)
    expect(changes[0]?.after.amountCents).toBe(9000)
  })

  it('状态从成功变退款 → status_changed', () => {
    const changes = detectChanges(
      [txn({ flowType: 'refund', sourceStatus: '已全额退款' })],
      new Map([['b2:1', entry({ sourceStatus: '支付成功' })]]),
      'b2',
    )
    expect(changes[0]?.kind).toBe('status_changed')
    expect(changes[0]?.after.flowType).toBe('refund')
  })

  it('方向变了 → direction_changed', () => {
    const changes = detectChanges(
      [txn({ direction: 'in' })],
      new Map([['b2:1', entry({ direction: 'out' })]]),
      'b2',
    )
    expect(changes[0]?.kind).toBe('direction_changed')
  })

  it('完全一致不产变更', () => {
    expect(detectChanges([txn()], new Map([['b2:1', entry()]]), 'b2')).toEqual([])
  })

  it('同一笔只产一条，状态变退款优先于金额（否则退款永远不冲销）', () => {
    const changes = detectChanges(
      [txn({ amountCents: 9000, flowType: 'refund', sourceStatus: '已全额退款' })],
      new Map([['b2:1', entry({ sourceStatus: '支付成功' })]]),
      'b2',
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]?.kind).toBe('status_changed')
  })

  it('金额变了但状态没变 → amount_changed', () => {
    const changes = detectChanges(
      [txn({ amountCents: 9000 })],
      new Map([['b2:1', entry({ amountCents: 8000 })]]),
      'b2',
    )
    expect(changes[0]?.kind).toBe('amount_changed')
  })
})

describe('applyChanges', () => {
  async function seed(): Promise<{ repo: MemoryRepo; change: ChangeRecord }> {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry()])
    const [change] = detectChanges(
      [txn({ flowType: 'refund', sourceStatus: '已全额退款' })],
      new Map([['b2:1', entry({ sourceStatus: '支付成功' })]]),
      'b2',
    )
    await repo.putChanges([change!])
    return { repo, change: change! }
  }

  it('状态变退款 → 新增冲销条目，原条目不删不改', async () => {
    const { repo, change } = await seed()
    const result = await applyChanges(repo, [change])
    expect(result.applied).toBe(1)

    const entries = await repo.listEntries()
    expect(entries).toHaveLength(2)
    const original = entries.find((item) => item.id === 'e1')!
    const refund = entries.find((item) => item.id !== 'e1')!
    expect(original.flowType).toBe('expense')
    expect(refund.flowType).toBe('refund')
    expect(refund.refundOf).toBe('e1')
    expect(refund.amountCents).toBe(10000)
  })

  it('金额变 → 更新原条目并重算指纹', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry()])
    const [change] = detectChanges(
      [txn({ amountCents: 9000 })],
      new Map([['b2:1', entry()]]),
      'b2',
    )
    const result = await applyChanges(repo, [change!])
    expect(result.applied).toBe(1)
    const updated = await repo.getEntry('e1')
    expect(updated?.amountCents).toBe(9000)
  })

  it('已忽略的变更不执行', async () => {
    const { repo, change } = await seed()
    await repo.updateChange(change.id, { state: 'ignored' })
    const stored = (await repo.listChanges()).find((item) => item.id === change.id)!
    expect((await applyChanges(repo, [stored])).applied).toBe(0)
  })

  function refundChange(id: string, amountCents: number): ChangeRecord {
    return {
      id,
      entryId: 'e1',
      batchId: 'b2',
      kind: 'status_changed',
      before: { amountCents: 10000, sourceStatus: '支付成功' },
      after: {
        amountCents,
        flowType: 'refund',
        sourceStatus: '退款成功',
        date: '2026-11-01',
        occurredAt: '2026-11-01T12:00:00+08:00',
      },
      detectedAt: '2026-11-01T00:00:00.000Z',
      state: 'detected',
    }
  }

  async function refundsOf(repo: MemoryRepo): Promise<Entry[]> {
    return (await repo.listEntries()).filter((item) => item.flowType === 'refund')
  }

  it('部分退款后改为全额退款 → 按累计口径补一条差额冲销', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry()])

    await applyChanges(repo, [refundChange('chg_partial', 3000)])
    const partial = await refundsOf(repo)
    expect(partial).toHaveLength(1)
    expect(partial[0]?.amountCents).toBe(3000)

    // 平台后来把这笔标成全额退款：已冲销 3000，还应补 7000，不能整条跳过
    await applyChanges(repo, [refundChange('chg_full', 10000)])
    const refunds = await refundsOf(repo)
    expect(refunds).toHaveLength(2)
    const toppedUp = refunds.find((item) => item.amountCents === 7000)
    expect(toppedUp?.refundOf).toBe('e1')
    expect(refunds.reduce((sum, item) => sum + item.amountCents, 0)).toBe(10000)
  })

  it('退款金额更新（3000 → 5000）→ 只补 2000 差额', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry()])

    await applyChanges(repo, [refundChange('chg_first', 3000)])
    await applyChanges(repo, [refundChange('chg_updated', 5000)])

    const refunds = await refundsOf(repo)
    expect(refunds).toHaveLength(2)
    expect(refunds.map((item) => item.amountCents).sort((a, b) => a - b)).toEqual([2000, 3000])
    expect(refunds.reduce((sum, item) => sum + item.amountCents, 0)).toBe(5000)
  })

  it('已冲销金额达到本次退款额 → 不再新增（幂等）', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([entry()])

    await applyChanges(repo, [refundChange('chg_first', 3000)])
    await applyChanges(repo, [refundChange('chg_again', 3000)])

    const refunds = await refundsOf(repo)
    expect(refunds).toHaveLength(1)
    expect(refunds[0]?.amountCents).toBe(3000)
  })
})
