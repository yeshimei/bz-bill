import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import type { Decision, DroppedRecord, Txn } from '../src/core/model/types'
import { JsonlRepo, MemoryRepo } from '../src/core/store/index'
import { NodeFilePort } from './helpers/node-file-port'

/* ============================================================
 * 已忽略记录（tests/dropped-store.test.ts）
 *
 * 被洗掉的账不写 entries，但必须能查、能恢复。这里钉住存储契约：
 * 按批次写、读回、删单条、撤销整批一起清。
 * ============================================================ */

let tmpBase: string | null = null
let caseNo = 0

async function makeJsonlRepo(): Promise<JsonlRepo> {
  if (tmpBase === null) tmpBase = await mkdtemp(join(tmpdir(), 'bz-bill-dropped-'))
  caseNo += 1
  const root = join(tmpBase, `case-${caseNo}`)
  await mkdir(root, { recursive: true })
  return new JsonlRepo(root, new NodeFilePort())
}

afterAll(async () => {
  if (tmpBase !== null) {
    await rm(tmpBase, { recursive: true, force: true })
    tmpBase = null
  }
})

function makeTxn(id: string, batchId: string): Txn {
  return {
    id,
    batchId,
    occurredAt: '2026-03-02T07:32:00+08:00',
    date: '2026-03-02',
    amountCents: 1500,
    direction: 'out',
    flowType: 'transfer',
    merchant: '微信零钱提现',
    merchantKey: '微信零钱提现',
    tags: [],
    sourceRef: { source: 'wechat', batchId, rowNo: 2 },
    externalId: null,
    fingerprint: `fp_${id}`,
    dedupKey: `wechat|${id}`,
  }
}

function makeDropped(id: string, batchId: string): DroppedRecord {
  const decision: Decision = {
    txnId: id,
    action: 'drop',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    dropReason: 'transfer',
    reasonText: '转账 · 不计收支',
  }
  return {
    id: `d_${id}`,
    batchId,
    txn: makeTxn(id, batchId),
    decision,
    droppedAt: '2026-03-03T00:00:00.000Z',
  }
}

describe.each([
  ['MemoryRepo', async (): Promise<MemoryRepo> => new MemoryRepo()],
  ['JsonlRepo', async (): Promise<JsonlRepo> => makeJsonlRepo()],
])('已忽略存储 · %s', (_name, makeRepo) => {
  it('写入后能按批次读回，快照字段不变', async () => {
    const repo = await makeRepo()
    await repo.putDropped([makeDropped('txn_a', 'batch_1'), makeDropped('txn_b', 'batch_1')])

    const all = await repo.listDropped()
    expect(all).toHaveLength(2)
    expect(all[0]!.txn.merchant).toBe('微信零钱提现')
    expect(all[0]!.decision.dropReason).toBe('transfer')
    expect(all[0]!.droppedAt).toBe('2026-03-03T00:00:00.000Z')

    expect(await repo.listDropped('batch_1')).toHaveLength(2)
    expect(await repo.listDropped('batch_2')).toHaveLength(0)
  })

  it('按 id 删单条，其余不受影响', async () => {
    const repo = await makeRepo()
    await repo.putDropped([makeDropped('txn_a', 'batch_1'), makeDropped('txn_b', 'batch_1')])
    await repo.removeDropped(['d_txn_a'])

    const left = await repo.listDropped()
    expect(left.map((item) => item.id)).toEqual(['d_txn_b'])
  })

  it('撤销整批时已忽略记录一起消失', async () => {
    const repo = await makeRepo()
    await repo.putDropped([makeDropped('txn_a', 'batch_1'), makeDropped('txn_b', 'batch_2')])
    await repo.removeBatch('batch_1')

    expect((await repo.listDropped()).map((item) => item.id)).toEqual(['d_txn_b'])
  })

  it('同一条重复写入不会变成两条', async () => {
    const repo = await makeRepo()
    const item = makeDropped('txn_a', 'batch_1')
    await repo.putDropped([item])
    await repo.putDropped([{ ...item, droppedAt: '2026-03-04T00:00:00.000Z' }])

    const all = await repo.listDropped()
    expect(all).toHaveLength(1)
    expect(all[0]!.droppedAt).toBe('2026-03-04T00:00:00.000Z')
  })
})
