import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import type {
  Category,
  Entry,
  ImportBatch,
  RawRecord,
  Repo,
  Rule,
  Txn,
} from '../src/core/model/types'
import { JsonlRepo, MemoryRepo } from '../src/core/store/index'
import { clearLedger } from '../src/core/store/clear-ledger'
import { NodeFilePort } from './helpers/node-file-port'

// ============================================================
// 临时目录（JsonlRepo 用例共用，afterAll 一次性清理）
// ============================================================

let tmpBase: string | null = null
let tmpCase = 0

async function getTmpBase(): Promise<string> {
  if (!tmpBase) tmpBase = await mkdtemp(join(tmpdir(), 'bz-bill-store-'))
  return tmpBase
}

async function makeJsonlRepoAt(): Promise<{ root: string; repo: JsonlRepo }> {
  const base = await getTmpBase()
  tmpCase += 1
  const root = join(base, `case-${tmpCase}`)
  await mkdir(root, { recursive: true })
  return { root, repo: new JsonlRepo(root, new NodeFilePort()) }
}

async function makeJsonlRepo(): Promise<JsonlRepo> {
  return (await makeJsonlRepoAt()).repo
}

afterAll(async () => {
  if (tmpBase) {
    await rm(tmpBase, { recursive: true, force: true })
    tmpBase = null
  }
})

// ============================================================
// 测试数据
// ============================================================

let seq = 0

function nextId(prefix: string): string {
  seq += 1
  return `${prefix}-${String(seq).padStart(4, '0')}`
}

function makeBatch(patch: Partial<ImportBatch> = {}): ImportBatch {
  const id = patch.id ?? nextId('batch')
  return {
    id,
    source: 'alipay',
    fileHash: `hash-${id}`,
    fileName: `alipay-${id}.csv`,
    parserVersion: '0.0.1',
    periodFrom: '2026-03-01',
    periodTo: '2026-03-31',
    createdAt: '2026-03-15T02:00:00.000Z',
    stats: { total: 10, parsed: 9, failed: 1 },
    ...patch,
  }
}

function makeRaw(batchId: string, rowNo: number, patch: Partial<RawRecord> = {}): RawRecord {
  return {
    batchId,
    rowNo,
    fields: { 交易号: `trade-${rowNo}`, '金额（元）': '12.00' },
    rawText: `raw line ${rowNo}`,
    ...patch,
  }
}

function makeEntry(patch: Partial<Entry> = {}): Entry {
  const id = patch.id ?? nextId('entry')
  const date = patch.date ?? '2026-03-15'
  return {
    id,
    batchId: 'batch-1',
    occurredAt: `${date}T10:00:00+08:00`,
    date,
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    categoryId: 'cat_food',
    tags: [],
    fromAccountId: 'acc-alipay',
    accountOrigin: 'rule',
    sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: seq },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    createdAt: '2026-03-15T02:00:00.000Z',
    updatedAt: '2026-03-15T02:00:00.000Z',
    ...patch,
  }
}

function makeTxn(patch: Partial<Txn> = {}): Txn {
  const id = patch.id ?? nextId('txn')
  const date = patch.date ?? '2026-03-15'
  return {
    id,
    batchId: 'batch-1',
    occurredAt: `${date}T10:00:00+08:00`,
    date,
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    categoryId: 'cat_food',
    tags: [],
    sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: seq },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    ...patch,
  }
}

function makeRule(patch: Partial<Rule> = {}): Rule {
  const id = patch.id ?? nextId('rule')
  return {
    id,
    scope: { type: 'merchant', value: '星巴克' },
    action: 'categorize',
    categoryId: 'cat_food',
    origin: 'user',
    hitCount: 0,
    priority: 10,
    enabled: true,
    ...patch,
  }
}

function makeCategory(patch: Partial<Category> = {}): Category {
  const id = patch.id ?? nextId('cat')
  return {
    id,
    name: `分类-${id}`,
    kind: 'expense',
    builtin: false,
    hidden: false,
    order: 0,
    ...patch,
  }
}

function ids(entries: Entry[]): string[] {
  return entries.map((entry) => entry.id)
}

// ============================================================
// 两种实现跑同一套用例
// ============================================================

interface RepoCase {
  name: string
  make: () => Promise<Repo>
}

const repoCases: RepoCase[] = [
  { name: 'MemoryRepo', make: async () => new MemoryRepo() },
  { name: 'JsonlRepo', make: makeJsonlRepo },
]

describe.each(repoCases)('$name', ({ make }) => {
  // -------- 批次 --------

  it('批次：空库、写入、文件哈希查询', async () => {
    const repo = await make()
    expect(await repo.listBatches()).toEqual([])
    expect(await repo.hasFileHash('hash-none')).toBe(false)

    const b1 = makeBatch()
    const b2 = makeBatch()
    await repo.putBatch(b1)
    await repo.putBatch(b2)

    expect(await repo.listBatches()).toEqual([b1, b2])
    expect(await repo.hasFileHash(b1.fileHash)).toBe(true)
    expect(await repo.hasFileHash(b2.fileHash)).toBe(true)
    expect(await repo.hasFileHash('hash-none')).toBe(false)
  })

  it('批次：同 id 重复写入以最后一次为准且不重复出现', async () => {
    const repo = await make()
    const batch = makeBatch()
    await repo.putBatch(batch)
    await repo.putBatch({
      ...batch,
      fileName: 'renamed.csv',
      stats: { total: 1, parsed: 1, failed: 0 },
    })

    const batches = await repo.listBatches()
    expect(batches).toHaveLength(1)
    expect(batches[0]?.fileName).toBe('renamed.csv')
    expect(batches[0]?.stats).toEqual({ total: 1, parsed: 1, failed: 0 })
  })

  it('批次撤销：refundOf 指向被删支出的冲销条目一并删除', async () => {
    const repo = await make()
    const expense1 = makeEntry({
      id: 'e1',
      batchId: 'batch-1',
      dedupKey: 'alipay|e1',
      fingerprint: 'fp-e1',
    })
    // 冲销条目的批次归属可能与原支出漂移（重新导入后原支出 batchId 变了），
    // 只按 batchId 删会留下一条孤儿冲销继续冲减净额（P2-29）。
    const orphanRefund = makeEntry({
      id: 'r1',
      batchId: 'batch-2',
      flowType: 'refund',
      direction: 'in',
      refundOf: 'e1',
      dedupKey: '',
      fingerprint: 'fp-r1',
    })
    const expense2 = makeEntry({
      id: 'e2',
      batchId: 'batch-2',
      dedupKey: 'alipay|e2',
      fingerprint: 'fp-e2',
    })
    const refund2 = makeEntry({
      id: 'r2',
      batchId: 'batch-2',
      flowType: 'refund',
      direction: 'in',
      refundOf: 'e2',
      dedupKey: '',
      fingerprint: 'fp-r2',
    })
    await repo.appendEntries([expense1, orphanRefund, expense2, refund2])

    await repo.removeBatch('batch-1')

    expect(ids(await repo.listEntries())).toEqual(['e2', 'r2'])
  })

  // -------- 原始记录 --------

  it('原始记录：按批次写入与读取', async () => {
    const repo = await make()
    expect(await repo.getRawRecords('batch-none')).toEqual([])

    const rows = [makeRaw('batch-a', 2), makeRaw('batch-a', 3)]
    await repo.putRawRecords(rows)

    expect(await repo.getRawRecords('batch-a')).toEqual(rows)
    expect(await repo.getRawRecords('batch-b')).toEqual([])
  })

  it('原始记录：同批次追加而不是覆盖', async () => {
    const repo = await make()
    await repo.putRawRecords([makeRaw('batch-c', 1)])
    await repo.putRawRecords([makeRaw('batch-c', 2), makeRaw('batch-c', 3)])

    expect(await repo.getRawRecords('batch-c')).toEqual([
      makeRaw('batch-c', 1),
      makeRaw('batch-c', 2),
      makeRaw('batch-c', 3),
    ])
  })

  // -------- 入库条目：读 --------

  it('入库条目：乱序追加后按日期排序，并按月份范围过滤', async () => {
    const repo = await make()
    const feb = makeEntry({ date: '2026-02-28' })
    const marEarly = makeEntry({ date: '2026-03-01' })
    const marLate = makeEntry({ date: '2026-03-31' })
    const apr = makeEntry({ date: '2026-04-01' })
    await repo.appendEntries([marLate, feb, apr, marEarly])

    expect(ids(await repo.listEntries())).toEqual([feb.id, marEarly.id, marLate.id, apr.id])

    expect(ids(await repo.listEntries({ from: '2026-03-01', to: '2026-03-31' }))).toEqual([
      marEarly.id,
      marLate.id,
    ])
    expect(ids(await repo.listEntries({ from: '2026-03-01' }))).toEqual([
      marEarly.id,
      marLate.id,
      apr.id,
    ])
    expect(ids(await repo.listEntries({ to: '2026-02-28' }))).toEqual([feb.id])
    expect(ids(await repo.listEntries({ from: '2026-02-15', to: '2026-03-10' }))).toEqual([
      feb.id,
      marEarly.id,
    ])
    expect(ids(await repo.listEntries({ from: '2025-01-01', to: '2025-12-31' }))).toEqual([])
  })

  it('入库条目：金额区间过滤（单位分）', async () => {
    const repo = await make()
    const cheap = makeEntry({ amountCents: 100 })
    const mid = makeEntry({ amountCents: 5000 })
    const pricey = makeEntry({ amountCents: 99999 })
    await repo.appendEntries([cheap, mid, pricey])

    expect(ids(await repo.listEntries({ minAmountCents: 5000 }))).toEqual([mid.id, pricey.id])
    expect(ids(await repo.listEntries({ maxAmountCents: 100 }))).toEqual([cheap.id])
    expect(
      ids(await repo.listEntries({ minAmountCents: 5000, maxAmountCents: 5000 })),
    ).toEqual([mid.id])
    expect(ids(await repo.listEntries({ minAmountCents: 100000 }))).toEqual([])
  })

  it('入库条目：分类、账户、来源、文本过滤', async () => {
    const repo = await make()
    const coffee = makeEntry({
      categoryId: 'cat_food',
      merchant: '星巴克',
      merchantKey: 'starbucks',
      note: '早餐咖啡',
      fromAccountId: 'acc-alipay',
    })
    const taxi = makeEntry({
      categoryId: 'cat_travel',
      merchant: '滴滴出行',
      merchantKey: 'didichuxing',
      description: '晚高峰打车',
      fromAccountId: 'acc-wechat',
      sourceRef: { source: 'wechat', batchId: 'batch-2', rowNo: 9 },
    })
    const wealth = makeEntry({
      categoryId: 'cat_transfer',
      flowType: 'transfer',
      merchant: '余额宝',
      merchantKey: 'yuebao',
      fromAccountId: 'acc-alipay',
      toAccountId: 'acc-invest',
    })
    await repo.appendEntries([coffee, taxi, wealth])

    expect(ids(await repo.listEntries({ categoryId: 'cat_travel' }))).toEqual([taxi.id])
    expect(ids(await repo.listEntries({ accountId: 'acc-alipay' }))).toEqual([
      coffee.id,
      wealth.id,
    ])
    expect(ids(await repo.listEntries({ accountId: 'acc-invest' }))).toEqual([wealth.id])
    expect(ids(await repo.listEntries({ source: 'wechat' }))).toEqual([taxi.id])
    expect(ids(await repo.listEntries({ text: '咖啡' }))).toEqual([coffee.id])
    expect(ids(await repo.listEntries({ text: 'STARBUCKS' }))).toEqual([coffee.id])
    expect(ids(await repo.listEntries({ text: '滴滴' }))).toEqual([taxi.id])
    expect(ids(await repo.listEntries({ text: '不存在' }))).toEqual([])
  })

  it('getEntry：命中返回条目，未知 id 返回 null', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])

    expect(await repo.getEntry(entry.id)).toEqual(entry)
    expect(await repo.getEntry('missing-id')).toBeNull()
  })

  // -------- 入库条目：改 --------

  it('updateEntry：合并补丁并保留未传字段', async () => {
    const repo = await make()
    const entry = makeEntry({ note: '原始备注' })
    await repo.appendEntries([entry])

    await repo.updateEntry(entry.id, {
      categoryId: 'cat_travel',
      note: '改过备注',
      updatedAt: '2026-06-01T00:00:00.000Z',
    })

    const got = await repo.getEntry(entry.id)
    expect(got?.categoryId).toBe('cat_travel')
    expect(got?.note).toBe('改过备注')
    expect(got?.updatedAt).toBe('2026-06-01T00:00:00.000Z')
    expect(got?.amountCents).toBe(entry.amountCents)
    expect(got?.merchant).toBe(entry.merchant)
    expect(got?.fingerprint).toBe(entry.fingerprint)
  })

  it('updateEntry：改 date 时条目迁到新月份分片', async () => {
    const repo = await make()
    const entry = makeEntry({ date: '2026-03-15' })
    await repo.appendEntries([entry])

    await repo.updateEntry(entry.id, { date: '2026-04-02' })

    expect((await repo.getEntry(entry.id))?.date).toBe('2026-04-02')
    expect(ids(await repo.listEntries({ from: '2026-04-01', to: '2026-04-30' }))).toEqual([
      entry.id,
    ])
    expect(ids(await repo.listEntries({ from: '2026-03-01', to: '2026-03-31' }))).toEqual([])
  })

  it('updateEntry：未知 id 不抛错', async () => {
    const repo = await make()
    await expect(repo.updateEntry('missing-id', { note: 'x' })).resolves.toBeUndefined()
  })

  // -------- 入库条目：删 --------

  it('removeEntries：跨月批量删除，其余条目不受影响', async () => {
    const repo = await make()
    const feb = makeEntry({ date: '2026-02-10' })
    const mar1 = makeEntry({ date: '2026-03-10' })
    const mar2 = makeEntry({ date: '2026-03-11' })
    await repo.appendEntries([feb, mar1, mar2])

    await repo.removeEntries([feb.id, mar2.id])

    expect(ids(await repo.listEntries())).toEqual([mar1.id])
    expect(await repo.getEntry(feb.id)).toBeNull()
    expect(await repo.getEntry(mar2.id)).toBeNull()
    expect(await repo.getEntry(mar1.id)).toEqual(mar1)

    await repo.removeEntries([])
    expect(await repo.getEntry(mar1.id)).toEqual(mar1)
  })

  it('removeEntries 之后可以重新追加同 id', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])
    await repo.removeEntries([entry.id])
    await repo.appendEntries([entry])

    expect(await repo.getEntry(entry.id)).toEqual(entry)
    expect(ids(await repo.listEntries())).toEqual([entry.id])
  })

  // -------- 去重索引 --------

  it('指纹索引：追加、查询、重复与空数组', async () => {
    const repo = await make()
    expect(await repo.hasFingerprint('fp-a')).toBe(false)

    await repo.addFingerprints(['fp-a', 'fp-b'])
    expect(await repo.hasFingerprint('fp-a')).toBe(true)
    expect(await repo.hasFingerprint('fp-b')).toBe(true)
    expect(await repo.hasFingerprint('fp-c')).toBe(false)

    await repo.addFingerprints(['fp-a'])
    expect(await repo.hasFingerprint('fp-a')).toBe(true)

    await repo.addFingerprints([])
    expect(await repo.hasFingerprint('fp-a')).toBe(true)
  })

  // 追加失败不能把未落盘的指纹记成「已持久化」，否则重试会被跳过。
  it('addFingerprints 追加失败后，下一次仍会补写索引', async () => {
    class FailOncePort extends NodeFilePort {
      failNext = true

      override async appendText(path: string, content: string): Promise<void> {
        if (this.failNext) {
          this.failNext = false
          throw new Error('disk full')
        }
        await super.appendText(path, content)
      }
    }

    const base = await getTmpBase()
    tmpCase += 1
    const root = join(base, `case-${tmpCase}`)
    await mkdir(root, { recursive: true })
    const repo = new JsonlRepo(root, new FailOncePort())

    await expect(repo.addFingerprints(['fp-retry'])).rejects.toThrow('disk full')
    await repo.addFingerprints(['fp-retry'])

    const lines = (await readFile(join(root, 'index', 'fingerprints.txt'), 'utf8'))
      .trim()
      .split('\n')
    expect(lines).toEqual(['fp-retry'])
  })

  // P0-4 回归：指纹索引的真相源是 entries，不是 index/fingerprints.txt。
  it('指纹索引从 entries 重建：只 appendEntries 也能查到指纹', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])

    expect(await repo.hasFingerprint(entry.fingerprint)).toBe(true)
  })

  // P1-5 回归：删掉的账目要能把指纹一起带走，否则重导会被判重复、再也补不回来。
  it('removeEntries 清指纹索引，重导可以写回', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])
    await repo.addFingerprints([entry.fingerprint])
    expect(await repo.hasFingerprint(entry.fingerprint)).toBe(true)

    await repo.removeEntries([entry.id])
    expect(await repo.hasFingerprint(entry.fingerprint)).toBe(false)

    await repo.appendEntries([entry])
    expect(await repo.hasFingerprint(entry.fingerprint)).toBe(true)
  })

  it('removeEntries 只清被删条目的指纹，别的条目不受影响', async () => {
    const repo = await make()
    const kept = makeEntry()
    const removed = makeEntry()
    await repo.appendEntries([kept, removed])

    await repo.removeEntries([removed.id])

    expect(await repo.hasFingerprint(removed.fingerprint)).toBe(false)
    expect(await repo.hasFingerprint(kept.fingerprint)).toBe(true)
  })

  it('findByDedupKey：命中返回条目，未知返回 null', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])

    expect(await repo.findByDedupKey(entry.dedupKey)).toEqual(entry)
    expect(await repo.findByDedupKey('alipay|unknown')).toBeNull()
  })

  it('findByDedupKey：条目被删除后返回 null', async () => {
    const repo = await make()
    const entry = makeEntry()
    await repo.appendEntries([entry])
    await repo.removeEntries([entry.id])

    expect(await repo.findByDedupKey(entry.dedupKey)).toBeNull()
  })

  // -------- 待审核交易 / 规则 / 分类 --------

  it('待审核交易：按批次写入与读取', async () => {
    const repo = await make()
    expect(await repo.listTxns('batch-none')).toEqual([])

    const t1 = makeTxn({ batchId: 'batch-t' })
    const t2 = makeTxn({ batchId: 'batch-t' })
    await repo.putTxns([t1, t2])

    expect(await repo.listTxns('batch-t')).toEqual([t1, t2])
    expect(await repo.listTxns('batch-other')).toEqual([])
  })

  it('规则与分类：写入后可读，同 id 以最后一次为准', async () => {
    const repo = await make()
    expect(await repo.listRules()).toEqual([])
    expect(await repo.listCategories()).toEqual([])

    const rule = makeRule({ id: 'rule-fixed' })
    await repo.putRule(rule)
    await repo.putRule({ ...rule, priority: 99 })

    const rules = await repo.listRules()
    expect(rules).toHaveLength(1)
    expect(rules[0]?.priority).toBe(99)

    const food = makeCategory({ id: 'cat-fixed', name: '餐饮', order: 1 })
    const travel = makeCategory({ id: 'cat-other', name: '交通', order: 2 })
    await repo.putCategories([food, travel])

    expect(await repo.listCategories()).toEqual([food, travel])
  })

  it('分类删除：按 id 删掉，不存在的 id 静默跳过', async () => {
    const repo = await make()
    const food = makeCategory({ id: 'cat-del-food', name: '餐饮', order: 1 })
    const travel = makeCategory({ id: 'cat-del-travel', name: '交通', order: 2 })
    await repo.putCategories([food, travel])

    await repo.deleteCategories(['cat-del-food', 'cat-not-there'])
    expect(await repo.listCategories()).toEqual([travel])
  })
})

// ============================================================
// JsonlRepo 专属：文件布局与持久化
// ============================================================

describe('JsonlRepo 文件布局与持久化', () => {
  async function fileText(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  }

  async function fileExists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  it('按 design.md 的目录约定落盘', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-03-05' })
    const batch = makeBatch({ id: 'batch-layout' })
    const raw = makeRaw('batch-layout', 7)
    const txn = makeTxn({ batchId: 'batch-layout' })

    await repo.appendEntries([entry])
    await repo.putBatch(batch)
    await repo.putRawRecords([raw])
    await repo.putTxns([txn])
    await repo.addFingerprints([entry.fingerprint])

    const shardFile = join(root, 'txns', '2026-03.jsonl')
    expect(await fileExists(shardFile)).toBe(true)

    const shardLines = (await fileText(shardFile))?.trim().split('\n') ?? []
    expect(shardLines).toHaveLength(1)
    expect(JSON.parse(shardLines[0] ?? '{}')).toMatchObject({
      id: entry.id,
      date: '2026-03-05',
      amountCents: entry.amountCents,
    })

    expect(await fileExists(join(root, 'batches.jsonl'))).toBe(true)
    expect(await fileExists(join(root, 'raw', 'batch-layout.jsonl'))).toBe(true)
    expect(await fileExists(join(root, 'index', 'fingerprints.txt'))).toBe(true)

    const fpLines =
      (await fileText(join(root, 'index', 'fingerprints.txt')))?.trim().split('\n') ?? []
    expect(fpLines).toEqual([entry.fingerprint])
  })

  it('新实例从磁盘懒加载指纹索引与条目索引', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-04-09' })
    await repo.appendEntries([entry])

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(await reopened.hasFingerprint(entry.fingerprint)).toBe(true)
    expect(await reopened.getEntry(entry.id)).toEqual(entry)
    expect(await reopened.findByDedupKey(entry.dedupKey)).toEqual(entry)
    expect(ids(await reopened.listEntries())).toEqual([entry.id])
  })

  it('指纹文件里的孤儿指纹在重建时被清掉（否则删掉的账重导永远判重复）', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-04-09' })
    await repo.appendEntries([entry])
    await repo.addFingerprints(['fp-orphan'])

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(await reopened.hasFingerprint('fp-orphan')).toBe(false)
    expect(await reopened.hasFingerprint(entry.fingerprint)).toBe(true)
  })

  // P0-4 回归：index/fingerprints.txt 丢了 / 没写成功时，指纹必须还能从 entries 重建，
  // 否则去重完全失效，同一份账单会被重复记两遍。
  it('index/fingerprints.txt 丢失后，新实例仍能从 entries 重建指纹索引', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-05-06' })
    await repo.appendEntries([entry])
    await repo.addFingerprints([entry.fingerprint])

    const fpFile = join(root, 'index', 'fingerprints.txt')
    expect(await fileExists(fpFile)).toBe(true)
    await rm(fpFile, { force: true })
    expect(await fileExists(fpFile)).toBe(false)

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(await reopened.hasFingerprint(entry.fingerprint)).toBe(true)
    expect(await reopened.findByDedupKey(entry.dedupKey)).toEqual(entry)
  })

  // P1-5 回归：删除条目时把对应指纹从文件和内存里一起移除。
  it('removeEntries 会重写 fingerprints.txt，删掉的指纹不再命中', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const kept = makeEntry({ date: '2026-06-01' })
    const removed = makeEntry({ date: '2026-06-02' })
    await repo.appendEntries([kept, removed])
    await repo.addFingerprints([kept.fingerprint, removed.fingerprint])

    await repo.removeEntries([removed.id])

    const fpText = (await fileText(join(root, 'index', 'fingerprints.txt'))) ?? ''
    expect(fpText).not.toContain(removed.fingerprint)
    expect(fpText).toContain(kept.fingerprint)

    const reopened = new JsonlRepo(root, new NodeFilePort())
    expect(await reopened.hasFingerprint(removed.fingerprint)).toBe(false)
    expect(await reopened.hasFingerprint(kept.fingerprint)).toBe(true)
  })

  it('updateEntry 只重写受影响月份分片，空分片会被删除', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const feb = makeEntry({ date: '2026-02-10' })
    const mar = makeEntry({ date: '2026-03-10' })
    await repo.appendEntries([feb, mar])

    const febFile = join(root, 'txns', '2026-02.jsonl')
    const marFile = join(root, 'txns', '2026-03.jsonl')
    const marBefore = await fileText(marFile)

    await repo.updateEntry(feb.id, { note: '只改二月' })
    expect((await repo.getEntry(feb.id))?.note).toBe('只改二月')
    expect(await fileText(marFile)).toBe(marBefore)

    await repo.removeEntries([mar.id])
    expect(await fileExists(marFile)).toBe(false)
    expect(await repo.getEntry(mar.id)).toBeNull()
    expect(await fileExists(febFile)).toBe(true)
  })

  // P2-9：首页 / 账单页 / 分析页每次切页都 listEntries；旧实现每次把全表浅拷贝一遍，
  // 条目一多就是整库 O(n) 复制。快照本身已在内存，返回只读引用即可。
  it('listEntries 重复调用返回同一份只读快照，不每次浅拷贝全表', async () => {
    const { repo } = await makeJsonlRepoAt()
    await repo.appendEntries([makeEntry({ date: '2026-03-05' }), makeEntry({ date: '2026-03-06' })])

    const first = await repo.listEntries()
    const second = await repo.listEntries()

    expect(second).toHaveLength(first.length)
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
  })

  it('root 及子目录不存在时会自动创建', async () => {
    const base = await getTmpBase()
    tmpCase += 1
    const root = join(base, `nested-${tmpCase}`, 'deep', 'root')
    const repo = new JsonlRepo(root, new NodeFilePort())

    const entry = makeEntry()
    await repo.appendEntries([entry])
    await repo.addFingerprints(['fp-auto'])
    await repo.putBatch(makeBatch({ id: 'batch-auto' }))

    expect(await repo.getEntry(entry.id)).toEqual(entry)
    expect(await repo.hasFingerprint('fp-auto')).toBe(true)
    expect(await repo.listBatches()).toHaveLength(1)
  })
})

// ============================================================
// 原子写 .bak 兜底（P2-41）
// ============================================================

describe('JsonlRepo 原子写 .bak 兜底', () => {
  class RenameProbePort extends NodeFilePort {
    readonly renameCalls: Array<{ from: string; to: string }> = []
    failOn: (call: number) => boolean = () => false

    override async rename(from: string, to: string): Promise<void> {
      this.renameCalls.push({ from, to })
      if (this.failOn(this.renameCalls.length)) throw new Error('rename 失败')
      await super.rename(from, to)
    }
  }

  async function setup(): Promise<{ root: string; repo: JsonlRepo; port: RenameProbePort }> {
    const base = await getTmpBase()
    tmpCase += 1
    const root = join(base, `atomic-${tmpCase}`)
    await mkdir(root, { recursive: true })
    const port = new RenameProbePort()
    return { root, repo: new JsonlRepo(root, port), port }
  }

  async function exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  it('换新片那一步失败后从 .bak 退回：旧账目原样可读，不留 .tmp/.bak', async () => {
    const { root, repo, port } = await setup()
    const entry = makeEntry({ note: '旧备注' })
    await repo.appendEntries([entry])

    // 第 1 次：旧片 → .bak；第 2 次：.tmp → 正片（失败）；第 3 次：.bak → 正片（退回）。
    port.failOn = (call) => call === 2

    await expect(repo.updateEntry(entry.id, { note: '新备注' })).rejects.toThrow('rename 失败')

    const shardFile = join(root, 'txns', '2026-03.jsonl')
    const shard = (await readFile(shardFile, 'utf8').catch(() => '')) ?? ''
    expect(shard).toContain('旧备注')
    expect(shard).not.toContain('新备注')
    expect(await exists(join(root, 'txns', '2026-03.jsonl.tmp'))).toBe(false)
    expect(await exists(join(root, 'txns', '2026-03.jsonl.bak'))).toBe(false)
    // 退回动作确实发生过：.bak 被换回正片。
    expect(
      port.renameCalls.some((c) => c.from.endsWith('.bak') && c.to.endsWith('2026-03.jsonl')),
    ).toBe(true)
  })

  it('旧片挪 .bak 这一步就失败：正片没被动过，临时文件清掉', async () => {
    const { root, repo, port } = await setup()
    const entry = makeEntry({ note: '旧备注' })
    await repo.appendEntries([entry])
    port.failOn = () => true

    await expect(repo.updateEntry(entry.id, { note: '新备注' })).rejects.toThrow('rename 失败')

    const shardFile = join(root, 'txns', '2026-03.jsonl')
    const shard = (await readFile(shardFile, 'utf8').catch(() => '')) ?? ''
    expect(shard).toContain('旧备注')
    expect(await exists(join(root, 'txns', '2026-03.jsonl.tmp'))).toBe(false)
    expect(await exists(join(root, 'txns', '2026-03.jsonl.bak'))).toBe(false)
  })
})

// ============================================================
// 跨进程原子写残留恢复（P0）
//
// `.bak` 只在 writeAtomicText 这次调用里有用：两个 rename 之间进程被杀
// （Obsidian 被强关、手机被系统回收），主分片就只剩一份 `.bak`。旧实现
// 重启后不会去读它——整月账目读不出来，下次写入还会另建新片把旧账盖掉。
// 这里断言的是「重启后」（新 JsonlRepo 实例）的行为，不是调用内回退。
// ============================================================

describe('JsonlRepo 重启后恢复原子写残留', () => {
  async function exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  it('两个 rename 之间被杀：主分片只剩 .bak，重启后账目读得回来并继续可写', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-03-15', note: '被杀前那一笔' })
    await repo.appendEntries([entry])

    const shard = join(root, 'txns', '2026-03.jsonl')
    // 模拟：正片已挪成 .bak，.tmp 还没来得及换名
    await rename(shard, `${shard}.bak`)
    expect(await exists(shard)).toBe(false)

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(ids(await reopened.listEntries())).toEqual([entry.id])
    expect(await exists(`${shard}.bak`)).toBe(false)

    // 恢复后继续写：新账追加在恢复出来的分片上，不能另建新片挤掉旧账
    const next = makeEntry({ date: '2026-03-16' })
    await reopened.appendEntries([next])
    expect(ids(await reopened.listEntries())).toEqual([entry.id, next.id])
  })

  it('主分片还在：孤儿 .bak 与 .tmp 重启后清掉，不能拿旧备份盖掉新内容', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-03-15' })
    await repo.appendEntries([entry])

    const shard = join(root, 'txns', '2026-03.jsonl')
    await writeFile(`${shard}.bak`, '旧备份不该赢\n', 'utf8')
    await writeFile(`${shard}.tmp`, '半截新片\n', 'utf8')

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(ids(await reopened.listEntries())).toEqual([entry.id])
    expect(await exists(`${shard}.bak`)).toBe(false)
    expect(await exists(`${shard}.tmp`)).toBe(false)
    const text = await readFile(shard, 'utf8')
    expect(text).toContain(entry.id)
    expect(text).not.toContain('旧备份不该赢')
  })

  it('批次文件的 .bak 同样换回主文件（不只 txns 分片）', async () => {
    const { root, repo } = await makeJsonlRepoAt()
    const batch = makeBatch({ id: 'batch-crash' })
    await repo.putBatch(batch)

    const path = join(root, 'batches.jsonl')
    await rename(path, `${path}.bak`)

    const reopened = new JsonlRepo(root, new NodeFilePort())

    expect(await reopened.listBatches()).toEqual([batch])
    expect(await exists(`${path}.bak`)).toBe(false)
  })

  it('恢复动作自己失败时读路径不崩：返回能读到的部分，.bak 留着下次再试', async () => {
    class FailingRenamePort extends NodeFilePort {
      override async rename(): Promise<void> {
        throw new Error('rename 失败')
      }
    }

    const { root, repo } = await makeJsonlRepoAt()
    const entry = makeEntry({ date: '2026-03-15' })
    await repo.appendEntries([entry])
    const shard = join(root, 'txns', '2026-03.jsonl')
    await rename(shard, `${shard}.bak`)

    const reopened = new JsonlRepo(root, new FailingRenamePort())

    await expect(reopened.listEntries()).resolves.toEqual([])
    expect(await exists(`${shard}.bak`)).toBe(true)
  })
})

// ============================================================
// 逐笔查库不重读整月分片（P2-30）
// ============================================================

describe('JsonlRepo 分片条目缓存', () => {
  class CountingPort extends NodeFilePort {
    readonly reads = new Map<string, number>()

    override async readText(path: string): Promise<string | null> {
      this.reads.set(path, (this.reads.get(path) ?? 0) + 1)
      return super.readText(path)
    }
  }

  it('同一批逐笔命中同一月份分片，分片只从盘上读一次', async () => {
    const base = await getTmpBase()
    tmpCase += 1
    const root = join(base, `shard-cache-${tmpCase}`)
    await mkdir(root, { recursive: true })
    const port = new CountingPort()
    const repo = new JsonlRepo(root, port)

    const existing = makeEntry({ dedupKey: 'dup-key-1', fingerprint: 'fp-dup-1' })
    await repo.appendEntries([existing])

    port.reads.clear()

    for (let i = 0; i < 5; i += 1) {
      const hit = await repo.findByDedupKey('dup-key-1')
      expect(hit?.id).toBe(existing.id)
    }
    for (let i = 0; i < 5; i += 1) {
      const hit = await repo.findByFingerprint('fp-dup-1')
      expect(hit?.id).toBe(existing.id)
    }

    const shardReads = [...port.reads.entries()]
      .filter(([p]) => p.endsWith('2026-03.jsonl'))
      .reduce((sum, [, n]) => sum + n, 0)
    expect(shardReads).toBe(1)
  })
})

// ============================================================
// 删除失败不能报成成功（P1）
//
// 「清空全部账单」「撤销本批」都要删 raw / pending / dropped 里的账单原文与
// 待审数据。适配器删除失败（文件被占用、权限不足）时旧实现吞成成功，界面报
// 「已撤销 / 已清空」，含金额、商户、单号的原文却还留在盘上。现在删除后用
// exists 复核，失败带进 clearLedger 的返回值，由上层如实提示。
// ============================================================

describe('撤销 / 清空时删除失败不谎报成功', () => {
  class SilentSkipPort extends NodeFilePort {
    readonly stuck = new Set<string>()

    /** 模拟适配器把删除失败吞掉：不删、也不抛错 */
    override async remove(path: string): Promise<void> {
      if ([...this.stuck].some((suffix) => path.endsWith(suffix))) return
      await super.remove(path)
    }
  }

  async function setupBatch(): Promise<{
    root: string
    repo: JsonlRepo
    port: SilentSkipPort
  }> {
    const base = await getTmpBase()
    tmpCase += 1
    const root = join(base, `removal-${tmpCase}`)
    await mkdir(root, { recursive: true })
    const port = new SilentSkipPort()
    const repo = new JsonlRepo(root, port)
    await repo.putBatch(makeBatch({ id: 'batch-stuck' }))
    await repo.putRawRecords([makeRaw('batch-stuck', 1)])
    await repo.putTxns([makeTxn({ batchId: 'batch-stuck' })])
    return { root, repo, port }
  }

  it('raw 文件删不掉时记入失败清单，文件确实还在，批次本身照常撤销', async () => {
    const { root, repo, port } = await setupBatch()
    port.stuck.add('raw/batch-stuck.jsonl')

    await repo.removeBatch('batch-stuck')

    expect(await repo.getRawRecords('batch-stuck')).toHaveLength(1)
    await expect(access(join(root, 'raw', 'batch-stuck.jsonl'))).resolves.toBeUndefined()
    const failures = repo.takeRemovalFailures()
    expect(failures.some((path) => path.endsWith('raw/batch-stuck.jsonl'))).toBe(true)
    // take 之后清零，不会把上一次的失败重复报给下一次操作
    expect(repo.takeRemovalFailures()).toEqual([])
    // 账目与批次记录照常删干净，撤销不能因为附属文件删不掉就整批回滚
    expect(await repo.listEntries()).toEqual([])
    expect(await repo.listBatches()).toEqual([])
  })

  it('clearLedger：真清干净时结果里没有 failedFiles 字段', async () => {
    const { repo } = await setupBatch()
    const result = await clearLedger(repo)
    expect(result.failedFiles).toBeUndefined()
    expect(result.entries).toBe(0)
    expect(result.batches).toBe(1)
  })

  it('clearLedger：附属文件删不掉时把失败路径汇总进结果，不谎报已清空', async () => {
    const { repo, port } = await setupBatch()
    port.stuck.add('raw/batch-stuck.jsonl')
    port.stuck.add('pending/batch-stuck.jsonl')

    const result = await clearLedger(repo)

    expect(result.failedFiles).toBeDefined()
    const failed = result.failedFiles ?? []
    expect(failed.some((path) => path.endsWith('raw/batch-stuck.jsonl'))).toBe(true)
    expect(failed.some((path) => path.endsWith('pending/batch-stuck.jsonl'))).toBe(true)
  })
})
