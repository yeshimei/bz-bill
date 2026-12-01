import { describe, expect, it } from 'vitest'

import { buildDroppedRecords } from '../src/core/review/dropped'
import type { Decision, Txn } from '../src/core/model/types'

/* ============================================================
 * 已忽略快照（tests/review-dropped.test.ts）
 *
 * 提交时把「没入库」的决策连同交易快照留下来，供账单页「已忽略」
 * 搜索与恢复。只关心一件事：哪些该留、留的字段对不对。
 * ============================================================ */

function txn(id: string): Txn {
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
  }
}

function decision(txnId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'confirmed',
    ...overrides,
  }
}

describe('buildDroppedRecords', () => {
  it('只收没入库的决策：drop / unknown / merge 留下，accept 不留', () => {
    const txns = [txn('a'), txn('b'), txn('c'), txn('d')]
    const decisions = [
      decision('a'),
      decision('b', { action: 'drop', dropReason: 'transfer', reasonText: '转账 · 不计收支' }),
      decision('c', { action: 'unknown', issueGroup: 'dup_suspect' }),
      decision('d', { action: 'merge' }),
    ]

    const dropped = buildDroppedRecords(txns, decisions, '2026-03-03T00:00:00.000Z')
    expect(dropped.map((item) => item.txn.id)).toEqual(['b', 'c', 'd'])
  })

  it('记录带批次、来源快照与判定原因，恢复时不用重算', () => {
    const txns = [txn('b')]
    const decisions = [
      decision('b', { action: 'drop', dropReason: 'duplicate', reasonText: '重复' }),
    ]

    const [item] = buildDroppedRecords(txns, decisions, '2026-03-03T00:00:00.000Z')
    expect(item!.id).toBe('d_b')
    expect(item!.batchId).toBe('batch_1')
    expect(item!.txn.merchantKey).toBe('拼多多')
    expect(item!.decision.dropReason).toBe('duplicate')
    expect(item!.droppedAt).toBe('2026-03-03T00:00:00.000Z')
  })

  it('快照是深拷贝：之后改决策不会改到已忽略记录', () => {
    const txns = [txn('b')]
    const decisions = [decision('b', { action: 'drop' })]

    const [item] = buildDroppedRecords(txns, decisions, '2026-03-03T00:00:00.000Z')
    decisions[0]!.action = 'accept'
    expect(item!.decision.action).toBe('drop')
  })

  it('决策对应的交易找不到时跳过，不产出半条记录', () => {
    const dropped = buildDroppedRecords([], [decision('ghost', { action: 'drop' })], '2026-03-03T00:00:00.000Z')
    expect(dropped).toEqual([])
  })
})
