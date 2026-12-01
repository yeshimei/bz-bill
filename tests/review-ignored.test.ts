import { describe, expect, it } from 'vitest'

import { filterDropped, groupDroppedByReason } from '../src/core/review/ignored'
import type { Decision, DroppedRecord, Txn } from '../src/core/model/types'

/* ============================================================
 * 已忽略清单的筛选与分组（tests/review-ignored.test.ts）
 *
 * 账单页「已忽略」一栏要能按时间、按关键词搜，并按「为什么被洗掉」
 * 分组。这里只钉纯函数，不碰 DOM 与存储。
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

function decision(txnId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'drop',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

function record(
  id: string,
  overrides: { txn?: Partial<Txn>; decision?: Partial<Decision> } = {},
): DroppedRecord {
  const baseTxn = txn(id, overrides.txn)
  return {
    id: `d_${id}`,
    batchId: 'batch_1',
    txn: baseTxn,
    decision: decision(id, overrides.decision),
    droppedAt: '2026-03-03T00:00:00.000Z',
  }
}

describe('filterDropped', () => {
  const records = [
    record('a', { txn: { date: '2026-01-05', merchant: '拼多多' } }),
    record('b', { txn: { date: '2026-03-15', merchant: '美团' } }),
    record('c', { txn: { date: '2026-06-01', merchant: '拼多多', amountCents: 12800 } }),
  ]

  it('按日期闭区间过滤', () => {
    const kept = filterDropped(records, { from: '2026-03-01', to: '2026-04-01' })
    expect(kept.map((item) => item.txn.id)).toEqual(['b'])
  })

  it('关键词搜商户、备注、金额和日期', () => {
    expect(filterDropped(records, { keyword: '美团' }).map((item) => item.txn.id)).toEqual(['b'])
    expect(filterDropped(records, { keyword: '128' }).map((item) => item.txn.id)).toEqual(['c'])
    expect(filterDropped(records, { keyword: '2026-01' }).map((item) => item.txn.id)).toEqual(['a'])
  })

  it('空条件返回全部，顺序不变', () => {
    expect(filterDropped(records, {})).toHaveLength(3)
  })
})

describe('groupDroppedByReason', () => {
  it('按 dropReason / 动作归类，笔数多的组在前', () => {
    const records = [
      record('a', { decision: { dropReason: 'transfer' } }),
      record('b', { decision: { dropReason: 'duplicate' } }),
      record('c', { decision: { dropReason: 'transfer' } }),
      record('d', { decision: { action: 'unknown', dropReason: undefined } }),
      record('e', { decision: { dropReason: 'closed' } }),
    ]

    const groups = groupDroppedByReason(records)
    expect(groups[0]!.kind).toBe('transfer')
    expect(groups[0]!.records).toHaveLength(2)
    expect(groups.map((group) => group.kind).sort()).toEqual(
      ['closed', 'duplicate', 'suspect', 'transfer'],
    )
  })

  it('用户把录入改成删除的，归到「手动删除」', () => {
    const groups = groupDroppedByReason([
      record('a', { decision: { action: 'drop', origin: 'user', dropReason: undefined } }),
    ])
    expect(groups[0]!.kind).toBe('deleted')
  })

  it('合并单独成组', () => {
    const groups = groupDroppedByReason([record('a', { decision: { action: 'merge' } })])
    expect(groups[0]!.kind).toBe('merge')
  })

  it('空输入返回空组', () => {
    expect(groupDroppedByReason([])).toEqual([])
  })
})
