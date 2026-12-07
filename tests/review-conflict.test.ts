/**
 * 红档（冲突）的确认与提交路径。
 *
 * 背景（P0-1）：导入时「同单号但金额/方向变了」的 txn 被标 conflict 进红档，
 * 但审核页没有红档卡片、没有确认入口，`canSubmit` 又要求 red 行 confirmed——
 * 含冲突的批次永远提交不了。这里测三件事：
 * 1. 两个选择都能把红行变成「可提交」；
 * 2. 「以库里为准」→ 新 txn 不写入，旧条目原样；
 * 3. 「以这次为准」→ 新值写进库里那一条（commit 按 dedupKey 会跳过重复，
 *    不会再写第二条），不是只解锁按钮、数据照旧。
 */

import { describe, expect, it } from 'vitest'

import { applyChanges } from '../src/core/change/apply'
import { commitDecisions } from '../src/core/pipeline/commit'
import {
  applyConflictChoice,
  conflictChangesToApply,
  conflictPairsOf,
} from '../src/core/review/conflict'
import { buildDroppedRecords } from '../src/core/review/dropped'
import { canSubmit } from '../src/core/review'
import { MemoryRepo } from '../src/core/store/memory-repo'
import type { ChangeRecord, Decision, Entry, Txn } from '../src/core/model/types'

const NOW = '2026-12-08T00:00:00+08:00'

function txn(id: string, overrides: Partial<Txn> = {}): Txn {
  return {
    id,
    batchId: 'b1',
    occurredAt: '2026-12-01T09:00:00+08:00',
    date: '2026-12-01',
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: 'XP1',
    fingerprint: `fp_${id}`,
    dedupKey: 'wechat|XP1',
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

function conflictDecision(txnId: string): Decision {
  return {
    txnId,
    action: 'drop',
    dropReason: 'duplicate',
    confidence: 0.99,
    origin: 'rule',
    locked: false,
    state: 'pending',
    conflict: true,
  }
}

function changeFor(entryId: string, overrides: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    id: 'chg_1',
    entryId,
    batchId: 'b1',
    kind: 'amount_changed',
    before: {
      amountCents: 1200,
      direction: 'out',
      flowType: 'expense',
      sourceStatus: '',
      merchant: '京东',
    },
    after: {
      amountCents: 1500,
      direction: 'out',
      flowType: 'expense',
      sourceStatus: '',
      merchant: '京东',
      txnId: 'txn-new',
      fingerprint: 'fp_txn-new',
      date: '2026-12-01',
      occurredAt: '2026-12-01T09:00:00+08:00',
    },
    detectedAt: NOW,
    state: 'detected',
    ...overrides,
  }
}

async function seedLibrary(repo: MemoryRepo): Promise<Entry> {
  const old = txn('txn-old')
  await commitDecisions([old], [confirmed(old.id)], repo, () => NOW)
  const entries = await repo.listEntries()
  return entries[0]!
}

describe('applyConflictChoice', () => {
  it('以库里为准 → 这笔按「删除」处理（同一条 dropped 路径），红行变成可提交', () => {
    const decision = conflictDecision('txn-new')

    applyConflictChoice(decision, 'library')

    expect(decision.action).toBe('drop')
    expect(decision.dropReason).toBe('duplicate')
    expect(decision.state).toBe('confirmed')
    expect(canSubmit([{ tier: 'red', state: decision.state }])).toBe(true)
  })

  it('以这次为准 → 这笔正常入库，红行变成可提交', () => {
    const decision = conflictDecision('txn-new')

    applyConflictChoice(decision, 'incoming')

    expect(decision.action).toBe('accept')
    expect(decision.dropReason).toBeUndefined()
    expect(decision.state).toBe('confirmed')
    expect(canSubmit([{ tier: 'red', state: decision.state }])).toBe(true)
  })
})

describe('conflictPairsOf', () => {
  it('并排给出「库里那条」与「这次这条」的单号/日期/金额/方向/商户', () => {
    const entry = {
      id: 'e_txn-old',
      externalId: 'XP1',
      date: '2026-11-20',
      amountCents: 1200,
      direction: 'out',
      flowType: 'expense',
      merchant: '京东',
    } as Entry
    const pairs = conflictPairsOf({
      changes: [changeFor('e_txn-old')],
      txns: [txn('txn-new', { amountCents: 1500 })],
      entries: new Map([['e_txn-old', entry]]),
    })

    const pair = pairs.get('txn-new')
    expect(pair?.library).toMatchObject({
      externalId: 'XP1',
      date: '2026-11-20',
      amountCents: 1200,
      direction: 'out',
      merchant: '京东',
    })
    expect(pair?.incoming).toMatchObject({
      externalId: 'XP1',
      date: '2026-12-01',
      amountCents: 1500,
      direction: 'out',
      merchant: '京东',
    })
  })

  it('只认金额/方向变更；状态变更、库里条目读不到、txn 不在本批的都不硬编', () => {
    const entries = new Map<string, Entry>()
    const pairs = conflictPairsOf({
      changes: [
        changeFor('e_missing'),
        changeFor('e_status', { id: 'chg_2', kind: 'status_changed' }),
      ],
      txns: [txn('txn-new')],
      entries,
    })

    expect(pairs.size).toBe(0)
  })
})

describe('conflictChangesToApply', () => {
  it('只挑「以这次为准」的钱款变更；库里为准 / 非冲突行都不动变更记录', () => {
    const accepted = conflictDecision('txn-new')
    applyConflictChoice(accepted, 'incoming')
    const kept = conflictDecision('txn-kept')
    applyConflictChoice(kept, 'library')
    const ordinary = confirmed('txn-ordinary')

    const changes = [changeFor('e_old')]

    expect(conflictChangesToApply(changes, [accepted, kept, ordinary])).toEqual([changes[0]])
  })
})

describe('红档提交：两种选择产生不同结果', () => {
  it('以库里为准 → 新 txn 不写入，库里那条金额不动，新 txn 进已忽略', async () => {
    const repo = new MemoryRepo()
    const library = await seedLibrary(repo)
    const change = changeFor(library.id)
    const incoming = txn('txn-new', { amountCents: 1500 })
    const decision = conflictDecision(incoming.id)
    applyConflictChoice(decision, 'library')
    await repo.putChanges([change])

    // 提交路径：应用变更 → 写库 → 记录没入库的账
    await applyChanges(repo, conflictChangesToApply([change], [decision]))
    const committed = await commitDecisions([incoming], [decision], repo, () => NOW)
    const dropped = buildDroppedRecords([incoming], [decision], NOW)
    await repo.putDropped(dropped)

    const entries = await repo.listEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.amountCents).toBe(1200)
    expect(committed.added).toBe(0)
    expect((await repo.listDropped()).map((record) => record.txn.id)).toEqual(['txn-new'])
  })

  it('以这次为准 → 新值写进库里那条，不新增重复条目，也不进已忽略', async () => {
    const repo = new MemoryRepo()
    const library = await seedLibrary(repo)
    const change = changeFor(library.id)
    const incoming = txn('txn-new', { amountCents: 1500 })
    const decision = conflictDecision(incoming.id)
    applyConflictChoice(decision, 'incoming')
    await repo.putChanges([change])

    await applyChanges(repo, conflictChangesToApply([change], [decision]))
    await commitDecisions([incoming], [decision], repo, () => NOW)
    await repo.putDropped(buildDroppedRecords([incoming], [decision], NOW))

    const entries = await repo.listEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.amountCents).toBe(1500)
    expect((await repo.listDropped())).toHaveLength(0)
    expect((await repo.listChanges())[0]?.state).toBe('applied')
  })
})
