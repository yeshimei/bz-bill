import { describe, expect, it } from 'vitest'

import { restoreDroppedRecords } from '../src/core/pipeline/restore'
import { MemoryRepo } from '../src/core/store/index'
import type { Decision, DroppedRecord, Txn } from '../src/core/model/types'

/* ============================================================
 * 已忽略恢复（tests/review-restore.test.ts）
 *
 * 恢复 = 查重 → 写库 → 从已忽略删。最容易出错的是「批量恢复里
 * 有两条同单号」：头一条进库后，第二条的查重会命中它，如果按
 * 「查得到就算恢复了」判断，第二条会被静默删掉——账就丢了。
 * ============================================================ */

function txn(id: string, overrides: Partial<Txn> = {}): Txn {
  return {
    id,
    batchId: 'batch_1',
    occurredAt: '2026-03-02T07:32:00+08:00',
    date: '2026-03-02',
    amountCents: 1500,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多',
    merchantKey: '拼多多',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: `fp_${id}`,
    dedupKey: `wechat|${id}`,
    ...overrides,
  }
}

function decision(txnId: string): Decision {
  return {
    txnId,
    action: 'drop',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    dropReason: 'transfer',
  }
}

function record(id: string, overrides: Partial<Txn> = {}): DroppedRecord {
  const base = txn(id, overrides)
  return {
    id: `d_${id}`,
    batchId: 'batch_1',
    txn: base,
    decision: decision(id),
    droppedAt: '2026-03-03T00:00:00.000Z',
  }
}

describe('restoreDroppedRecords', () => {
  it('恢复一条：写进账本并从已忽略里删掉', async () => {
    const repo = new MemoryRepo()
    await repo.putDropped([record('a')])

    const result = await restoreDroppedRecords([record('a')], repo)
    expect(result).toEqual({ added: 1, skipped: 0, skippedIds: [] })
    expect(await repo.listEntries()).toHaveLength(1)
    expect(await repo.listDropped()).toHaveLength(0)
  })

  it('库里已有同单号：不重复写，已忽略记录保留', async () => {
    const repo = new MemoryRepo()
    const item = record('a')
    // 先让它以正常账目入库一次
    await restoreDroppedRecords([item], repo)

    const again = await restoreDroppedRecords([item], repo)
    expect(again).toEqual({ added: 0, skipped: 1, skippedIds: ['d_a'] })
    expect(await repo.listEntries()).toHaveLength(1)
  })

  it('两条同单号一起恢复：只写一条，另一条留在已忽略，不静默丢账', async () => {
    const repo = new MemoryRepo()
    const first = record('a')
    // 第二条同 dedupKey（同一笔在账单里出现两次），txnId 不同
    const second = record('b', { dedupKey: first.txn.dedupKey })
    await repo.putDropped([first, second])

    const result = await restoreDroppedRecords([first, second], repo)
    expect(result.added).toBe(1)
    expect(result.skipped).toBe(1)
    expect(await repo.listEntries()).toHaveLength(1)
    // 第二条必须还在：它没入库，不能跟着第一批被删掉
    expect((await repo.listDropped()).map((item) => item.id)).toEqual(['d_b'])
  })

  it('空列表不写盘', async () => {
    const repo = new MemoryRepo()
    expect(await restoreDroppedRecords([], repo)).toEqual({ added: 0, skipped: 0, skippedIds: [] })
  })

  it('强制恢复：库里已有同单号也写进去，并把这条从已忽略删掉', async () => {
    const repo = new MemoryRepo()
    const first = record('a')
    await restoreDroppedRecords([first], repo)

    const second = record('b', { dedupKey: first.txn.dedupKey })
    await repo.putDropped([second])

    const forced = await restoreDroppedRecords([second], repo, { force: true })
    expect(forced.added).toBe(1)
    expect(await repo.listEntries()).toHaveLength(2)
    expect(await repo.listDropped()).toHaveLength(0)
  })
})
