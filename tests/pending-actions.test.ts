import { describe, expect, it } from 'vitest'

import { resolvePendingTxn } from '../src/core/review/pending-actions'
import { MemoryRepo } from '../src/core/store/memory-repo'
import type { Decision, ImportBatch, Txn } from '../src/core/model/types'
import type { ImportResult } from '../src/core/pipeline/import'

const NOW = '2026-12-30T10:00:00.000Z'
const BATCH = 'batch_pending_1'

function txn(id: string): Txn {
  return {
    id,
    batchId: BATCH,
    occurredAt: '2026-12-30T09:00:00+08:00',
    date: '2026-12-30',
    amountCents: 2500,
    direction: 'out',
    flowType: 'expense',
    merchant: '早餐店',
    merchantKey: '早餐店',
    tags: [],
    sourceRef: { source: 'wechat', batchId: BATCH, rowNo: 1 },
    externalId: id,
    fingerprint: `fp_${id}`,
    dedupKey: `wechat|${id}`,
  }
}

function decision(txnId: string): Decision {
  return {
    txnId,
    action: 'unknown',
    confidence: 0.2,
    origin: 'rule',
    locked: false,
    state: 'pending',
  }
}

function result(ids: string[]): ImportResult {
  const batch: ImportBatch = {
    id: BATCH,
    source: 'wechat',
    fileHash: 'hash',
    fileName: '账单.csv',
    parserVersion: 'm0',
    createdAt: NOW,
    stats: {
      total: ids.length,
      parsed: ids.length,
      failed: 0,
    },
  }
  return {
    batch,
    txns: ids.map(txn),
    decisions: ids.map(decision),
    warnings: [],
    failedRows: [],
    stats: {
      total: ids.length,
      parsed: ids.length,
      failed: 0,
      accept: 0,
      merge: 0,
      drop: 0,
      unknown: ids.length,
      tier: { green: 0, orange: 0, yellow: 0, red: ids.length },
    },
  }
}

describe('resolvePendingTxn', () => {
  it('确认单笔：写入账目并从待审批次摘掉这一笔', async () => {
    const repo = new MemoryRepo()
    const res = await resolvePendingTxn(result(['t1', 't2']), 't1', 'confirm', repo, () => NOW)

    expect(res.ok).toBe(true)
    expect(res.added).toBe(1)
    expect(res.batch?.txns.map((t) => t.id)).toEqual(['t2'])
    expect(res.batch?.decisions.map((d) => d.txnId)).toEqual(['t2'])
    const entries = await repo.listEntries({ batchId: BATCH })
    expect(entries.map((e) => e.txnId)).toEqual(['t1'])
  })

  it('确认最后一笔：批次处理完返回 null', async () => {
    const repo = new MemoryRepo()
    const res = await resolvePendingTxn(result(['t1']), 't1', 'confirm', repo, () => NOW)
    expect(res.ok).toBe(true)
    expect(res.batch).toBeNull()
  })

  it('忽略单笔：不写账目，写入已忽略记录，并从批次摘掉', async () => {
    const repo = new MemoryRepo()
    const res = await resolvePendingTxn(result(['t1', 't2']), 't1', 'ignore', repo, () => NOW)

    expect(res.ok).toBe(true)
    expect(res.added).toBe(0)
    expect(res.dropped).toBe(1)
    expect(res.batch?.txns.map((t) => t.id)).toEqual(['t2'])
    expect(await repo.listEntries({ batchId: BATCH })).toEqual([])
    const dropped = await repo.listDropped()
    expect(dropped).toHaveLength(1)
    expect(dropped[0]?.txn.id).toBe('t1')
    expect(dropped[0]?.decision.action).toBe('drop')
  })

  it('找不到流水时返回失败且不改批次', async () => {
    const repo = new MemoryRepo()
    const original = result(['t1'])
    const res = await resolvePendingTxn(original, 'ghost', 'confirm', repo, () => NOW)
    expect(res.ok).toBe(false)
    expect(res.batch).toBe(original)
    expect(await repo.listEntries({ batchId: BATCH })).toEqual([])
  })
})
