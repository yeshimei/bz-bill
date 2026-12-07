import { access, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import type { ChangeRecord, Entry, ImportBatch, RawRecord, Txn } from '../src/core/model/types'
import { JsonlRepo, MemoryRepo } from '../src/core/store'
import { clearLedger, type AuxiliaryCleaner, type AuxReport } from '../src/core/store/clear-ledger'
import { NodeFilePort } from './helpers/node-file-port'

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function makeBatch(id: string): ImportBatch {
  return {
    id,
    source: 'alipay',
    fileHash: `hash-${id}`,
    fileName: `${id}.csv`,
    parserVersion: '0.0.1',
    createdAt: '2026-03-15T02:00:00.000Z',
    stats: { total: 3, parsed: 3, failed: 0 },
  }
}

function makeEntry(id: string, batchId: string): Entry {
  return {
    id,
    batchId,
    occurredAt: '2026-03-15T10:00:00+08:00',
    date: '2026-03-15',
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    categoryId: 'cat_food',
    tags: [],
    fromAccountId: 'acc-alipay',
    accountOrigin: 'rule',
    sourceRef: { source: 'alipay', batchId, rowNo: 1 },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    createdAt: '2026-03-15T02:00:00.000Z',
    updatedAt: '2026-03-15T02:00:00.000Z',
  }
}

function makeRaw(batchId: string): RawRecord {
  return { batchId, rowNo: 1, fields: { 金额: '12.00' }, rawText: 'line' }
}

function makeTxn(batchId: string): Txn {
  return {
    id: `txn-${batchId}`,
    batchId,
    occurredAt: '2026-03-15T10:00:00+08:00',
    date: '2026-03-15',
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    categoryId: 'cat_food',
    tags: [],
    sourceRef: { source: 'alipay', batchId, rowNo: 1 },
    externalId: null,
    fingerprint: `fp-txn-${batchId}`,
    dedupKey: `alipay|txn-${batchId}`,
  }
}

function makeChange(id: string, batchId: string, entryId: string): ChangeRecord {
  return {
    id,
    entryId,
    batchId,
    kind: 'status_changed',
    before: { status: '交易成功' },
    after: { status: '已退款' },
    detectedAt: '2026-03-16T02:00:00.000Z',
    state: 'detected',
  }
}

describe('clearLedger', () => {
  it('清掉所有批次、账目、原始行、待审数据和变更记录', async () => {
    const repo = new MemoryRepo()
    await repo.putBatch(makeBatch('b1'))
    await repo.putBatch(makeBatch('b2'))
    await repo.appendEntries([
      makeEntry('e1', 'b1'),
      makeEntry('e2', 'b2'),
      // 手动录入 / 截图识别没有批次，也要清掉
      makeEntry('e3', ''),
    ])
    await repo.putRawRecords([makeRaw('b1'), makeRaw('b2')])
    await repo.putTxns([makeTxn('b1'), makeTxn('b2')])
    await repo.putChanges([makeChange('c1', 'b1', 'e1')])
    await repo.addFingerprints(['fp-e1', 'fp-e2', 'fp-e3'])

    const result = await clearLedger(repo)

    expect(result).toEqual({ entries: 3, batches: 2 })
    expect(await repo.listBatches()).toEqual([])
    expect(await repo.listEntries()).toEqual([])
    expect(await repo.getRawRecords('b1')).toEqual([])
    expect(await repo.getRawRecords('b2')).toEqual([])
    expect(await repo.listTxns('b1')).toEqual([])
    expect(await repo.listChanges()).toEqual([])
    expect(await repo.hasFingerprint('fp-e1')).toBe(false)
  })

  it('批次还在、账目为 0 时（解析失败或未提交审核）也要能清', async () => {
    const repo = new MemoryRepo()
    await repo.putBatch(makeBatch('b1'))
    await repo.putRawRecords([makeRaw('b1')])
    await repo.putTxns([makeTxn('b1')])

    const result = await clearLedger(repo)

    expect(result).toEqual({ entries: 0, batches: 1 })
    expect(await repo.listBatches()).toEqual([])
    expect(await repo.getRawRecords('b1')).toEqual([])
    expect(await repo.listTxns('b1')).toEqual([])
  })

  it('批次已不存在的孤儿变更记录清空后不再算「待处理」', async () => {
    const repo = new MemoryRepo()
    await repo.putChanges([makeChange('c-orphan', 'batch-gone', 'entry-gone')])

    await clearLedger(repo)

    const changes = await repo.listChanges()
    expect(changes.every((change) => change.state !== 'detected')).toBe(true)
  })

  function fakeCleaner(report: Partial<AuxReport> = {}): AuxiliaryCleaner & { calls: number } {
    const state = { calls: 0 }
    return {
      get calls() {
        return state.calls
      },
      async clearAuxiliary() {
        state.calls += 1
        return { aiCache: true, chat: true, attachments: true, ...report }
      },
    }
  }

  it('连带清附属数据：AI 缓存、对话记录、附件原图逐项上报，账本同时清空', async () => {
    const repo = new MemoryRepo()
    await repo.putBatch(makeBatch('b1'))
    await repo.appendEntries([makeEntry('e1', 'b1')])
    const aux = fakeCleaner()

    const result = await clearLedger(repo, aux)

    expect(aux.calls).toBe(1)
    expect(result.aux).toEqual({ aiCache: true, chat: true, attachments: true })
    expect(await repo.listEntries()).toEqual([])
    expect(await repo.listBatches()).toEqual([])
  })

  it('附属数据部分失败：失败项报 false，账本照常清空，不抛错', async () => {
    const repo = new MemoryRepo()
    await repo.putBatch(makeBatch('b1'))
    await repo.appendEntries([makeEntry('e1', 'b1')])
    const aux = fakeCleaner({ attachments: false })

    const result = await clearLedger(repo, aux)

    expect(result.aux).toEqual({ aiCache: true, chat: true, attachments: false })
    expect(await repo.listEntries()).toEqual([])
  })

  it('附属清理整体抛错时三项都报 false，账本照常清空', async () => {
    const repo = new MemoryRepo()
    await repo.appendEntries([makeEntry('e1', '')])
    const broken: AuxiliaryCleaner = {
      async clearAuxiliary() {
        throw new Error('目录被占用')
      },
    }

    const result = await clearLedger(repo, broken)

    expect(result.aux).toEqual({ aiCache: false, chat: false, attachments: false })
    expect(await repo.listEntries()).toEqual([])
  })
})

describe('clearLedger（磁盘）', () => {
  let base: string | null = null

  afterAll(async () => {
    if (base !== null) await rm(base, { recursive: true, force: true })
  })

  it('批次文件、原始行、待审文件与指纹一起从磁盘消失', async () => {
    if (base === null) base = await mkdtemp(join(tmpdir(), 'bz-bill-clear-'))
    const root = join(base, 'case-1')
    await mkdir(root, { recursive: true })
    const repo = new JsonlRepo(root, new NodeFilePort())

    await repo.putBatch(makeBatch('b1'))
    await repo.appendEntries([makeEntry('e1', 'b1')])
    await repo.putRawRecords([makeRaw('b1')])
    await repo.putTxns([makeTxn('b1')])
    await repo.putChanges([makeChange('c1', 'b1', 'e1')])
    await repo.addFingerprints(['fp-e1'])

    expect(await fileExists(join(root, 'raw', 'b1.jsonl'))).toBe(true)
    expect(await fileExists(join(root, 'pending', 'b1.jsonl'))).toBe(true)

    await clearLedger(repo)

    expect(await fileExists(join(root, 'raw', 'b1.jsonl'))).toBe(false)
    expect(await fileExists(join(root, 'pending', 'b1.jsonl'))).toBe(false)
    expect(await fileExists(join(root, 'batches.jsonl'))).toBe(false)

    // 新实例重新读盘，不能还捞回旧数据
    const reopened = new JsonlRepo(root, new NodeFilePort())
    expect(await reopened.listBatches()).toEqual([])
    expect(await reopened.listEntries()).toEqual([])
    expect(await reopened.hasFingerprint('fp-e1')).toBe(false)
  })
})
