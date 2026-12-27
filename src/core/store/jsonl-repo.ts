import type {
  Account,
  Budget,
  Category,
  ChangeRecord,
  DroppedRecord,
  Entry,
  EntryFilter,
  ImportBatch,
  RawRecord,
  Repo,
  Rule,
  Txn,
} from '../model/types'
import type { FilePort } from './file-port'
import { matchesEntryFilter, sortEntries } from './memory-repo'
import {
  STORE_MANIFEST_FILE,
  STORE_SCHEMA,
  formatManifest,
  isNewerSchema,
  parseManifest,
} from './schema'
import { t } from '../../i18n/strings'

/**
 * JSONL 分片存储（生产用）。
 *
 * 目录约定见 docs/design.md 第 4 节：
 *
 * ```
 * <root>/txns/YYYY-MM.jsonl      一行一个 Entry
 * <root>/batches.jsonl           一行一个 ImportBatch
 * <root>/raw/<batchId>.jsonl     该批次的 RawRecord
 * <root>/index/fingerprints.txt  一行一个指纹
 * <root>/pending/<batchId>.jsonl 该批次的待审核 Txn
 * <root>/rules.jsonl             规则（追加，读取时按 id 去重）
 * <root>/categories.jsonl        分类（追加，读取时按 id 去重）
 * ```
 *
 * 除 `removeEntries` / `updateEntry` 需要重写受影响的月份分片外，一律追加写。
 * 内存里的 id → 分片、dedupKey → id、指纹集合都是索引，启动时从 JSONL 重建，
 * 不构成唯一真相。
 */

const TXNS_DIR = 'txns'
const RAW_DIR = 'raw'
const PENDING_DIR = 'pending'
const DROPPED_DIR = 'dropped'
const INDEX_DIR = 'index'
const BATCHES_FILE = 'batches.jsonl'
const RULES_FILE = 'rules.jsonl'
const CATEGORIES_FILE = 'categories.jsonl'
const ACCOUNTS_FILE = 'accounts.jsonl'
const CHANGES_FILE = 'changes.jsonl'
const BUDGETS_FILE = 'budgets.jsonl'
const FINGERPRINTS_FILE = 'fingerprints.txt'

const SHARD_RE = /^\d{4}-\d{2}\.jsonl$/
const MONTH_RE = /^\d{4}-\d{2}$/

function normalizeRoot(rootPath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, '')
  if (trimmed === '') return rootPath
  // 盘符根 C:\ 不能退化成 C:（会变成盘符相对路径）
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed
}

/** 兼容 Windows 反斜杠与 POSIX 斜杠的路径拼接，core 不依赖 node:path */
function joinPath(base: string, ...parts: string[]): string {
  let out = base
  for (const part of parts) {
    // batchId 等参数可能来自被篡改的 last-import.json 或 UI。层级段必须剥掉，
    // 否则 `../outside` 会拼出数据容器外的路径，写/删都越界。
    const segment = part
      .replace(/^[\\/]+/, '')
      .split(/[\\/]/)
      .filter((piece) => piece !== '' && piece !== '.' && piece !== '..')
      .join('/')
    if (segment === '') continue
    out = out.endsWith('/') || out.endsWith('\\') ? out + segment : `${out}/${segment}`
  }
  return out
}

function parseLines(text: string | null): string[] {
  if (!text) return []
  const lines: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line !== '') lines.push(line)
  }
  return lines
}

/** 逐行解析，坏行跳过并计数（不整批抛错） */
function parseJsonLines<T>(text: string | null, onBadLine?: () => void): T[] {
  const out: T[] = []
  for (const line of parseLines(text)) {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      onBadLine?.()
      continue
    }
    if (value === null || typeof value !== 'object') {
      onBadLine?.()
      continue
    }
    out.push(value as T)
  }
  return out
}

function toJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}

function monthOfDate(date: string): string | null {
  const month = date.slice(0, 7)
  return MONTH_RE.test(month) ? month : null
}

/** 防御性取指纹：老数据可能缺失或不是字符串 */
function fingerprintOf(entry: Entry): string {
  return typeof entry.fingerprint === 'string' ? entry.fingerprint.trim() : ''
}

function assertMonth(date: string, id: string): string {
  const month = monthOfDate(date)
  if (!month) {
    throw new Error(t('err.store.badDate', { id, date: String(date) }))
  }
  return month
}

export class JsonlRepo implements Repo {
  private readonly root: string
  private readonly port: FilePort

  /** id → 月份分片文件名，懒加载自 JSONL */
  private readonly idToShard = new Map<string, string>()
  /** dedupKey → id，懒加载自 JSONL */
  private readonly dedupToId = new Map<string, string>()
  private indexPromise: Promise<void> | null = null
  /** 原子写残留恢复只跑一次；并发读共用同一个 Promise，不会重复扫目录 */
  private recoveryPromise: Promise<void> | null = null
  /** 被跳过的坏行数：JSON 解析失败的行，读一次清零，供启动时提示 */
  private badLines = 0
  /** 删不掉、还留在盘上的附属文件（raw / pending / dropped），take 后清零 */
  private removalFailures: string[] = []

  /**
   * 指纹集合。真相源是 entries（txns 分片），`index/fingerprints.txt` 只是缓存：
   * 启动时扫描分片重建，再与文件取并集。文件丢了也不会导致去重失效。
   */
  private readonly fingerprints = new Set<string>()
  /** 已经写进 `index/fingerprints.txt` 的指纹，避免 addFingerprints 重复追加 */
  private readonly persistedFingerprints = new Set<string>()
  /** fingerprint → 仍在使用它的 entry id 集合，删除条目时精确清理 */
  private readonly fingerprintEntries = new Map<string, Set<string>>()
  /**
   * 全量账目缓存。
   *
   * 首页、账单页、分析页、对话摘要每次都 `listEntries()`；不缓存的话，
   * 每切一次页就把所有月份分片重读一遍。写操作后置空，下次读时重建。
   */
  private allEntriesCache: Entry[] | null = null

  /**
   * 分片条目缓存。
   *
   * 整批提交时逐笔查库（findByDedupKey / findByFingerprint → getEntry），
   * 旧实现每笔都重读整月分片；同一批命中同一月份时，分片解析结果留内存。
   * 写操作后置空对应分片，下次读时重建。
   */
  private shardEntryCache = new Map<string, Entry[]>()

  constructor(rootPath: string, port: FilePort) {
    this.root = normalizeRoot(rootPath)
    this.port = port
  }

  // -------- 路径 --------

  private txnsDir(): string {
    return joinPath(this.root, TXNS_DIR)
  }

  private shardPath(shard: string): string {
    return joinPath(this.txnsDir(), shard)
  }

  private batchesPath(): string {
    return joinPath(this.root, BATCHES_FILE)
  }

  private rawPath(batchId: string): string {
    return joinPath(this.root, RAW_DIR, `${batchId}.jsonl`)
  }

  private pendingPath(batchId: string): string {
    return joinPath(this.root, PENDING_DIR, `${batchId}.jsonl`)
  }

  private droppedDir(): string {
    return joinPath(this.root, DROPPED_DIR)
  }

  private droppedPath(batchId: string): string {
    return joinPath(this.droppedDir(), `${batchId}.jsonl`)
  }

  private rulesPath(): string {
    return joinPath(this.root, RULES_FILE)
  }

  private categoriesPath(): string {
    return joinPath(this.root, CATEGORIES_FILE)
  }

  private accountsPath(): string {
    return joinPath(this.root, ACCOUNTS_FILE)
  }

  private changesPath(): string {
    return joinPath(this.root, CHANGES_FILE)
  }

  private budgetsPath(): string {
    return joinPath(this.root, BUDGETS_FILE)
  }

  private fingerprintsPath(): string {
    return joinPath(this.root, INDEX_DIR, FINGERPRINTS_FILE)
  }

  /** 恢复备份后调用：丢掉全部内存索引，下次读盘重建 */
  reset(): void {
    this.idToShard.clear()
    this.dedupToId.clear()
    this.fingerprints.clear()
    this.persistedFingerprints.clear()
    this.fingerprintEntries.clear()
    this.indexPromise = null
    this.allEntriesCache = null
    this.shardEntryCache.clear()
    // 恢复出来的账本目录是新的，可能带着备份里的 .bak/.tmp；下次碰盘重新扫一遍
    this.recoveryPromise = null
    // manifest 结论也一起清：恢复后的账本可能是旧版本，不能把恢复前的
    // 「这份账本比我新」标记带过去，否则界面会一直弹升级提示。
    this.newerStore = false
    this.manifestPromise = null
    this.removalFailures = []
  }

  // -------- 原子写残留恢复 --------

  /**
   * 第一次读 / 写前跑一次「原子写残留恢复」。
   *
   * writeAtomicText 的换名序列是：写 `.tmp` → 旧片改名 `.bak` → `.tmp` 改名正片
   * → 删 `.bak`。两步 rename 之间进程被杀（Obsidian 被强关、手机内存回收），
   * 盘上就只剩 `xxx.jsonl.bak` 而主文件不存在——旧实现只在同一次调用里回退，
   * 重启后这个月份分片就像凭空消失：整月账目读不出来，下一次写入还会另建
   * 新片把旧账盖掉。
   *
   * 规则（宁缺毋滥，绝不因为 `.bak` 存在就覆盖盘上有内容的主文件）：
   * - 主文件不存在 && 有 `.bak` → 换回主文件，旧内容回来；
   * - 主文件存在 && 有 `.bak` → 新内容已落盘，删 `.bak`；
   * - `.tmp` 一律删：写了一半或已完成但没换名，重写都比拿去用稳。
   *
   * 幂等且每个实例只跑一次（Promise 缓存）；单个文件恢复失败只在内部吞掉，
   * 读路径宁可这次读不到，也不能让整个账本打不开。
   */
  private ensureRecovery(): Promise<void> {
    if (this.recoveryPromise === null) this.recoveryPromise = this.recoverAtomicResidue()
    return this.recoveryPromise
  }

  private async recoverAtomicResidue(): Promise<void> {
    const dirs = [
      this.root,
      this.txnsDir(),
      joinPath(this.root, RAW_DIR),
      joinPath(this.root, PENDING_DIR),
      this.droppedDir(),
      joinPath(this.root, INDEX_DIR),
    ]
    // 六个目录彼此独立：列举一起发出（一趟磁盘往返），别在启动关键路径上串行等六趟。
    // 单个目录列举失败按空处理（同旧 continue 口径），不影响其它目录的残留清理。
    const listings = await Promise.all(
      dirs.map(async (dir): Promise<{ dir: string; names: string[] }> => {
        try {
          return { dir, names: await this.port.listDir(dir) }
        } catch {
          return { dir, names: [] }
        }
      }),
    )
    for (const { dir, names } of listings) {
      for (const name of names) {
        const path = joinPath(dir, name)
        if (name.endsWith('.bak')) await this.restoreBackup(path)
        else if (name.endsWith('.tmp')) await this.dropTemp(path)
      }
    }
  }

  /** 把孤儿 `.bak` 换回主文件；主文件还在就只删 `.bak`，不拿旧备份盖新内容 */
  private async restoreBackup(bakPath: string): Promise<void> {
    const target = bakPath.slice(0, -'.bak'.length)
    try {
      if (await this.port.exists(target)) {
        await this.port.remove(bakPath)
        return
      }
      if (this.port.rename !== undefined) {
        await this.port.rename(bakPath, target)
        return
      }
      // 适配器没有 rename 时退化成「读出来整份写回」，同样是原子写失败后的兜底
      const content = await this.port.readText(bakPath)
      if (content === null) return
      await this.port.writeText(target, content)
      await this.port.remove(bakPath)
    } catch {
      /* 恢复不了就留着，下次启动再试；当前读路径不能因此崩掉 */
    }
  }

  private async dropTemp(path: string): Promise<void> {
    try {
      await this.port.remove(path)
    } catch {
      /* 残留清理失败不影响读写 */
    }
  }

  // -------- 分片读取 --------

  private async listShardNames(): Promise<string[]> {
    await this.ensureRecovery()
    const names = await this.port.listDir(this.txnsDir())
    return names.filter((name) => SHARD_RE.test(name)).sort()
  }

  private async readShard(shard: string): Promise<Entry[]> {
    const cached = this.shardEntryCache.get(shard)
    if (cached !== undefined) return cached
    const entries = parseJsonLines<Entry>(await this.port.readText(this.shardPath(shard)), () => {
      this.badLines += 1
    })
    this.shardEntryCache.set(shard, entries)
    return entries
  }

  /**
   * 取一次坏行计数并清零。
   *
   * 坏行不会让整库打不开（这是刻意的：一行坏掉不该让用户看不到账本），但也
   * 不能静默——以前跳过就跳过，用户只会觉得「怎么少了几笔」。
   */
  takeBadLines(): number {
    const count = this.badLines
    this.badLines = 0
    return count
  }

  /**
   * 取走并清零「没删掉、还留在盘上」的附属文件清单（raw / pending / dropped）。
   *
   * 这些文件是账单原文与待审数据，删不掉必须让调用方知道。适配器可能把
   * 「文件被占用 / 权限不足」吞成成功，所以只能删完用 exists 复核，不能信
   * remove 有没有抛错。`clearLedger` 把这里的清单汇总进返回值，界面据此
   * 提示「没清干净」，而不是照旧报「已清空」。
   */
  takeRemovalFailures(): string[] {
    const failures = this.removalFailures
    this.removalFailures = []
    return failures
  }

  /**
   * 覆盖写一个分片。
   *
   * 先写 `.tmp` 再换名：直接 writeText 覆盖时如果中途崩溃 / 被杀进程，
   * 整月分片会变成半截文件，那个月的账目全部读不出来。换名是原子操作，
   * 要么是旧内容、要么是新内容。适配器没实现 rename 时退化成直接写。
   *
   * 有旧片时先挪到 `.bak` 再换入新片；换新失败从 `.bak` 整体退回旧内容，
   * 绝不先删正片再重试——重试再失败就只剩半截临时文件。rename 失败清理
   * 临时文件后把错误抛出去，绝不静默降级——那会截断文件。
   */
  private async writeAtomicText(path: string, content: string): Promise<void> {
    if (this.port.rename === undefined) {
      await this.port.writeText(path, content)
      return
    }
    const tmp = `${path}.tmp`
    const bak = `${path}.bak`
    await this.port.writeText(tmp, content)

    // 没有旧片：直接把新片换上去，失败清掉 .tmp。
    if (!(await this.port.exists(path))) {
      try {
        await this.port.rename(tmp, path)
        return
      } catch (error) {
        await this.port.remove(tmp).catch(() => undefined)
        throw error
      }
    }

    // 上一轮崩溃 / 被杀可能留下没清掉的 .bak：先清一次，rename 仍撞同名
    // 就再清一次重试，不能把整批提交顶成 EEXIST。
    await this.port.remove(bak).catch(() => undefined)
    try {
      await this.port.rename(path, bak)
    } catch {
      // 残留 .bak 没删掉：再清一次重试；仍失败就抛，绝不先删正片再重试
      await this.port.remove(bak).catch(() => undefined)
      try {
        await this.port.rename(path, bak)
      } catch (retryError) {
        await this.port.remove(tmp).catch(() => undefined)
        throw retryError
      }
    }
    try {
      await this.port.rename(tmp, path)
    } catch (error) {
      await this.port.rename(bak, path).catch(() => undefined)
      await this.port.remove(tmp).catch(() => undefined)
      throw error
    }
    await this.port.remove(bak).catch(() => undefined)
  }

  private async writeShard(shard: string, entries: Entry[]): Promise<void> {
    const path = this.shardPath(shard)
    this.shardEntryCache.delete(shard)
    if (entries.length === 0) {
      await this.port.remove(path)
      return
    }
    await this.port.mkdirp(this.txnsDir())
    const content = entries.map((entry) => toJsonLine(entry)).join('')
    await this.writeAtomicText(path, content)
  }

  /** 按 filter.from / filter.to 的月份裁剪要读的分片，不做全库扫描 */
  private async shardsForFilter(filter?: EntryFilter): Promise<string[]> {
    const all = await this.listShardNames()
    const fromMonth = filter?.from ? monthOfDate(filter.from) : null
    const toMonth = filter?.to ? monthOfDate(filter.to) : null
    return all.filter((shard) => {
      const month = shard.slice(0, 7)
      if (fromMonth && month < fromMonth) return false
      if (toMonth && month > toMonth) return false
      return true
    })
  }

  // -------- 内存索引（懒加载，可重建） --------

  /* ── 账本格式版本 ──────────────────────────────────────────
   * 盘上有一份 manifest，记着「这份账本是第几版写的」。只做记录 + 提示：
   * 旧版插件读到更高版本时把 `storeIsNewer()` 报上去，由界面提示用户升级；
   * 不阻断写入——阻断做错会把用户卡在只读，代价比提示一句大得多。
   */
  private newerStore = false
  private manifestPromise: Promise<void> | null = null

  /**
   * 只跑一次：读 manifest，没有就补一份当前的；盘上更新就记下来。
   *
   * 缓存 Promise 而不是布尔：并发写（一次导入会连着写 batch / raw / txns）
   * 若只看布尔，第二个调用会在第一次还没写完时就返回，manifest 可能要等
   * 下一次启动才落盘。
   */
  private ensureManifest(): Promise<void> {
    if (this.manifestPromise === null) this.manifestPromise = this.readManifest()
    return this.manifestPromise
  }

  private async readManifest(): Promise<void> {
    await this.ensureRecovery()
    const path = joinPath(this.root, STORE_MANIFEST_FILE)
    let existing = null
    try {
      existing = parseManifest(await this.port.readText(path))
    } catch {
      existing = null
    }
    if (existing !== null) {
      this.newerStore = isNewerSchema(existing)
      return
    }
    this.newerStore = false
    try {
      await this.port.writeText(
        path,
        formatManifest({ app: 'bz-bill', schema: STORE_SCHEMA, updatedAt: Date.now() }),
      )
    } catch {
      /* 写不了 manifest 不该挡住记账 */
    }
  }

  /** 盘上的账本比本插件新（用户降级回了旧版）；界面据此提示升级 */
  storeIsNewer(): boolean {
    return this.newerStore
  }

  private ensureIndex(): Promise<void> {
    if (!this.indexPromise) this.indexPromise = this.buildIndex()
    return this.indexPromise
  }

  /**
   * 从磁盘重建全部索引。
   *
   * 指纹的真相源是 entries：先把 `index/fingerprints.txt` 读进集合（它可能含有
   * entries 之外的历史指纹），再扫所有 txns 分片把 entries 的 fingerprint /
   * dedupKey 灌进去。文件丢失或写失败都不影响去重。
   */
  private async buildIndex(): Promise<void> {
    await this.ensureManifest()
    for (const line of parseLines(await this.port.readText(this.fingerprintsPath()))) {
      if (line === '') continue
      this.fingerprints.add(line)
      this.persistedFingerprints.add(line)
    }
    for (const shard of await this.listShardNames()) {
      for (const entry of await this.readShard(shard)) {
        this.rememberEntry(entry, shard)
      }
    }

    // 文件里可能有 entries 已经不存在的历史指纹（删账中断、旧版本残留）。
    // 以 entries 为准：没人引用的指纹一律清掉，否则删掉的账目重导时永远被判重复。
    const orphans: string[] = []
    for (const fingerprint of this.fingerprints) {
      if (!this.fingerprintEntries.has(fingerprint)) orphans.push(fingerprint)
    }
    if (orphans.length > 0) {
      for (const fingerprint of orphans) {
        this.fingerprints.delete(fingerprint)
        this.persistedFingerprints.delete(fingerprint)
      }
      await this.writeFingerprintFile()
    }
  }

  /** 把一条 entry 登记进内存索引（不写盘） */
  private rememberEntry(entry: Entry, shard: string): void {
    this.idToShard.set(entry.id, shard)
    if (typeof entry.dedupKey === 'string' && entry.dedupKey !== '') {
      this.dedupToId.set(entry.dedupKey, entry.id)
    }
    this.linkFingerprint(entry.id, fingerprintOf(entry))
  }

  /** 从内存索引里注销一条 entry（不写盘） */
  private forgetEntry(entry: Entry, shard: string): void {
    if (this.idToShard.get(entry.id) === shard) this.idToShard.delete(entry.id)
    if (this.dedupToId.get(entry.dedupKey) === entry.id) {
      this.dedupToId.delete(entry.dedupKey)
    }
    this.unlinkFingerprint(entry.id, fingerprintOf(entry))
  }

  private linkFingerprint(entryId: string, fingerprint: string): void {
    if (fingerprint === '') return
    this.fingerprints.add(fingerprint)
    const owners = this.fingerprintEntries.get(fingerprint)
    if (owners) owners.add(entryId)
    else this.fingerprintEntries.set(fingerprint, new Set([entryId]))
  }

  private unlinkFingerprint(entryId: string, fingerprint: string): void {
    if (fingerprint === '') return
    const owners = this.fingerprintEntries.get(fingerprint)
    if (owners !== undefined) {
      owners.delete(entryId)
      if (owners.size > 0) return
      this.fingerprintEntries.delete(fingerprint)
    }
    // 没有 owner 的指纹（历史脏数据）也一并清掉：留在集合里只会让
    // 已经删掉的账目重导时被判重复，而且永远补不回来。
    this.fingerprints.delete(fingerprint)
  }

  /** 把内存里的指纹集合整体写回 `index/fingerprints.txt`（覆盖写） */
  private async writeFingerprintFile(): Promise<void> {
    const path = this.fingerprintsPath()
    if (this.fingerprints.size === 0) {
      await this.port.remove(path)
      this.persistedFingerprints.clear()
      return
    }
    const lines = [...this.fingerprints].sort()
    await this.port.mkdirp(joinPath(this.root, INDEX_DIR))
    // 先落盘再更新「已持久化」集合：写失败时下一次 addFingerprints 还会重试。
    await this.writeAtomicText(path, `${lines.join('\n')}\n`)
    this.persistedFingerprints.clear()
    for (const line of lines) this.persistedFingerprints.add(line)
  }

  // -------- 批次 --------

  async putBatch(batch: ImportBatch): Promise<void> {
    await this.ensureManifest()
    await this.port.mkdirp(this.root)
    await this.port.appendText(this.batchesPath(), toJsonLine(batch))
  }

  async listBatches(): Promise<ImportBatch[]> {
    await this.ensureRecovery()
    const byId = new Map<string, ImportBatch>()
    for (const batch of parseJsonLines<ImportBatch>(
      await this.port.readText(this.batchesPath()),
    )) {
      byId.set(batch.id, batch)
    }
    return [...byId.values()]
  }

  async hasFileHash(hash: string): Promise<boolean> {
    return (await this.listBatches()).some((batch) => batch.fileHash === hash)
  }

  /**
   * 撤销一批：entries、原始行、待审 txn、批次记录、变更记录全部清掉。
   *
   * 只删 entries 的老实现会把整份账单原文留在 `raw/` 里（隐私），`pending/`
   * 也会留一份没人认领的待审数据，审核页下次打开就能看到。
   */
  async removeBatch(batchId: string): Promise<void> {
    await this.ensureRecovery()
    const all = await this.listEntries()
    const removedIds = new Set(all.filter((entry) => entry.batchId === batchId).map((entry) => entry.id))
    // 级联：冲销条目随原支出一起删。冲销的批次归属可能漂移（重新导入后原支出
    // batchId 变了），只按 batchId 删会留下孤儿冲销继续冲减净额（P2-29）。
    const cascadeIds = all
      .filter((entry) => entry.refundOf !== undefined && removedIds.has(entry.refundOf))
      .map((entry) => entry.id)
    const ids = [...removedIds, ...cascadeIds]
    if (ids.length > 0) await this.removeEntries(ids)

    await this.removeAncillary(this.rawPath(batchId))
    await this.removeAncillary(this.pendingPath(batchId))
    await this.removeAncillary(this.droppedPath(batchId))

    await this.rewriteJsonLines(
      this.batchesPath(),
      (await this.listBatches()).filter((batch) => batch.id !== batchId),
    )
    await this.rewriteJsonLines(
      this.changesPath(),
      (await this.listChanges()).filter((change) => change.batchId !== batchId),
    )
  }

  /** 整份重写一个 JSONL 文件；空集合时直接删文件 */
  private async rewriteJsonLines<T>(path: string, items: T[]): Promise<void> {
    if (items.length === 0) {
      await this.port.remove(path)
      return
    }
    await this.writeAtomicText(path, items.map((item) => toJsonLine(item)).join(''))
  }

  /**
   * 删一个附属文件，删完用 exists 复核。
   *
   * 不信 remove 的「没抛错」：Obsidian 适配器会把删除失败吞掉，只删 entries
   * 不删 raw 等于把整份账单原文（金额、商户、单号）留在盘上跟随云同步。
   * 失败只记清单、不抛错——批次记录与账目的撤销要照常完成，遗漏由上层
   * 汇总提示，不能因为一个附属文件让整批撤销失败。
   */
  private async removeAncillary(path: string): Promise<void> {
    try {
      await this.port.remove(path)
    } catch {
      /* 统一用下面的 exists 复核判断到底删没删掉 */
    }
    let stillThere = true
    try {
      stillThere = await this.port.exists(path)
    } catch {
      stillThere = true
    }
    if (stillThere) this.removalFailures.push(path)
  }

  // -------- 原始记录 --------

  async putRawRecords(records: RawRecord[]): Promise<void> {
    await this.ensureManifest()
    if (records.length === 0) return
    const byBatch = new Map<string, RawRecord[]>()
    for (const record of records) {
      const list = byBatch.get(record.batchId)
      if (list) list.push(record)
      else byBatch.set(record.batchId, [record])
    }
    await this.port.mkdirp(joinPath(this.root, RAW_DIR))
    for (const [batchId, list] of byBatch) {
      await this.port.appendText(
        this.rawPath(batchId),
        list.map((record) => toJsonLine(record)).join(''),
      )
    }
  }

  async getRawRecords(batchId: string): Promise<RawRecord[]> {
    await this.ensureRecovery()
    return parseJsonLines<RawRecord>(await this.port.readText(this.rawPath(batchId)))
  }

  // -------- 已忽略 --------

  /**
   * 写入已忽略记录。
   *
   * 按批次分文件，同 id 覆盖而不是追加：用户改完决策再提交、同一批重写时，
   * 文件里不该堆出两条一模一样的已忽略账。
   */
  async putDropped(records: DroppedRecord[]): Promise<void> {
    if (records.length === 0) return
    await this.ensureManifest()

    const byBatch = new Map<string, DroppedRecord[]>()
    for (const record of records) {
      const list = byBatch.get(record.batchId)
      if (list) list.push(record)
      else byBatch.set(record.batchId, [record])
    }

    await this.port.mkdirp(this.droppedDir())
    for (const [batchId, list] of byBatch) {
      const path = this.droppedPath(batchId)
      const byId = new Map<string, DroppedRecord>()
      for (const old of parseJsonLines<DroppedRecord>(await this.port.readText(path))) {
        byId.set(old.id, old)
      }
      for (const record of list) byId.set(record.id, record)
      await this.writeAtomicText(
        path,
        [...byId.values()].map((record) => toJsonLine(record)).join(''),
      )
    }
  }

  async listDropped(batchId?: string): Promise<DroppedRecord[]> {
    await this.ensureRecovery()
    if (batchId !== undefined) {
      return parseJsonLines<DroppedRecord>(await this.port.readText(this.droppedPath(batchId)))
    }

    const byId = new Map<string, DroppedRecord>()
    for (const name of await this.port.listDir(this.droppedDir())) {
      if (!name.endsWith('.jsonl')) continue
      const path = joinPath(this.droppedDir(), name)
      for (const record of parseJsonLines<DroppedRecord>(await this.port.readText(path))) {
        byId.set(record.id, record)
      }
    }
    return [...byId.values()]
  }

  async removeDropped(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await this.ensureRecovery()
    const drop = new Set(ids)
    for (const name of await this.port.listDir(this.droppedDir())) {
      if (!name.endsWith('.jsonl')) continue
      const path = joinPath(this.droppedDir(), name)
      const items = parseJsonLines<DroppedRecord>(await this.port.readText(path))
      const left = items.filter((record) => !drop.has(record.id))
      // 一条都没命中就不用重写这个文件
      if (left.length === items.length) continue
      await this.rewriteJsonLines(path, left)
    }
  }

  // -------- 待审核交易 --------

  async putTxns(txns: Txn[]): Promise<void> {
    await this.ensureManifest()
    if (txns.length === 0) return
    const byBatch = new Map<string, Txn[]>()
    for (const txn of txns) {
      const list = byBatch.get(txn.batchId)
      if (list) list.push(txn)
      else byBatch.set(txn.batchId, [txn])
    }
    await this.port.mkdirp(joinPath(this.root, PENDING_DIR))
    for (const [batchId, list] of byBatch) {
      await this.port.appendText(
        this.pendingPath(batchId),
        list.map((txn) => toJsonLine(txn)).join(''),
      )
    }
  }

  async listTxns(batchId: string): Promise<Txn[]> {
    await this.ensureRecovery()
    return parseJsonLines<Txn>(await this.port.readText(this.pendingPath(batchId)))
  }

  // -------- 入库条目 --------

  async appendEntries(entries: Entry[]): Promise<void> {
    await this.ensureManifest()
    if (entries.length === 0) return

    const byShard = new Map<string, Entry[]>()
    for (const entry of entries) {
      const shard = `${assertMonth(entry.date, entry.id)}.jsonl`
      const list = byShard.get(shard)
      if (list) list.push(entry)
      else byShard.set(shard, [entry])
    }

    await this.port.mkdirp(this.txnsDir())
    for (const [shard, list] of byShard) {
      this.shardEntryCache.delete(shard)
      await this.port.appendText(
        this.shardPath(shard),
        list.map((entry) => toJsonLine(entry)).join(''),
      )
      for (const entry of list) {
        this.rememberEntry(entry, shard)
      }
    }
    this.allEntriesCache = null
  }

  async listEntries(filter?: EntryFilter): Promise<Entry[]> {
    // 无过滤：走全量缓存。带过滤仍按分片裁月份，避免为一个小筛选扫全库。
    if (filter === undefined || Object.keys(filter).length === 0) {
      if (this.allEntriesCache === null) {
        const byId = new Map<string, Entry>()
        for (const shard of await this.listShardNames()) {
          for (const entry of await this.readShard(shard)) byId.set(entry.id, entry)
        }
        this.allEntriesCache = sortEntries([...byId.values()])
      }
      // 快照已在内存，返回只读引用，不再每次浅拷贝全表。调用方不得改返回条目：
      // 要改走 updateEntry，补丁打到缓存上会污染下一次列表；排序/筛选先展开副本。
      return this.allEntriesCache
    }

    const byId = new Map<string, Entry>()
    for (const shard of await this.shardsForFilter(filter)) {
      for (const entry of await this.readShard(shard)) {
        byId.set(entry.id, entry)
      }
    }

    const matched: Entry[] = []
    for (const entry of byId.values()) {
      if (matchesEntryFilter(entry, filter)) matched.push(entry)
    }
    return sortEntries(matched)
  }

  async getEntry(id: string): Promise<Entry | null> {
    await this.ensureIndex()
    const shard = this.idToShard.get(id)
    if (shard === undefined) return null

    const entries = await this.readShard(shard)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]
      if (entry && entry.id === id) return entry
    }
    return null
  }

  async updateEntry(id: string, patch: Partial<Entry>): Promise<void> {
    await this.ensureIndex()
    const shard = this.idToShard.get(id)
    if (shard === undefined) return

    const entries = await this.readShard(shard)
    // 取同 id 最后一条，与 getEntry 的倒序查找保持一致
    let index = -1
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i]?.id === id) {
        index = i
        break
      }
    }
    if (index < 0) return
    const current = entries[index]
    if (!current) return

    const next: Entry = {
      ...current,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    }

    const nextShard = `${assertMonth(next.date, id)}.jsonl`
    if (nextShard === shard) {
      entries[index] = next
      await this.writeShard(shard, entries)
    } else {
      // 改了 date 就迁到新月份分片，否则按月份读取会漏掉。
      // 先写新分片、再删旧分片：反过来的话中途崩溃会让这笔账直接消失；
      // 顺序反过来最多是短期重复，比丢账好。
      await this.port.mkdirp(this.txnsDir())
      this.shardEntryCache.delete(nextShard)
      await this.port.appendText(this.shardPath(nextShard), toJsonLine(next))
      entries.splice(index, 1)
      await this.writeShard(shard, entries)
      this.idToShard.set(id, nextShard)
    }

    if (current.dedupKey !== next.dedupKey) {
      if (this.dedupToId.get(current.dedupKey) === id) {
        this.dedupToId.delete(current.dedupKey)
      }
      if (typeof next.dedupKey === 'string' && next.dedupKey !== '') {
        this.dedupToId.set(next.dedupKey, id)
      }
    }

    // 指纹也参与去重，改了就要同步索引，否则重导会漏判 / 误判
    const beforeFingerprint = fingerprintOf(current)
    const afterFingerprint = fingerprintOf(next)
    if (beforeFingerprint !== afterFingerprint) {
      this.unlinkFingerprint(id, beforeFingerprint)
      this.linkFingerprint(id, afterFingerprint)
      await this.writeFingerprintFile()
    }
    this.allEntriesCache = null
  }

  /**
   * 批量改分类这类「不动指纹」的字段：按分片合并成一次读改写。
   *
   * 逐条 updateEntry 会为每一条重写整个月份分片——账单页一次改 500 笔时
   * 等于把同一个文件读写了 500 次。改了 date 的条目仍然退回单条逻辑，
   * 因为它要迁移分片。
   */
  async updateEntries(patches: { id: string; patch: Partial<Entry> }[]): Promise<void> {
    if (patches.length === 0) return
    await this.ensureIndex()

    // 批量路径只更新分片文本和 allEntriesCache，不同步 dedupToId/fingerprints。
    // 契约本就禁止批量改这些字段，但磁盘文件/调用方可能违规；遇到就退回
    // 逐条 updateEntry（它会完整维护索引），避免内存索引到重启前一直是错的。
    if (patches.some((item) => 'dedupKey' in item.patch || 'fingerprint' in item.patch)) {
      for (const item of patches) await this.updateEntry(item.id, item.patch)
      return
    }

    const byShard = new Map<string, Map<string, Partial<Entry>>>()
    const moves: { id: string; patch: Partial<Entry> }[] = []
    for (const item of patches) {
      const shard = this.idToShard.get(item.id)
      if (shard === undefined) continue
      const target =
        typeof item.patch.date === 'string'
          ? `${assertMonth(item.patch.date, item.id)}.jsonl`
          : shard
      if (target !== shard) {
        moves.push(item)
        continue
      }
      const group = byShard.get(shard)
      if (group === undefined) byShard.set(shard, new Map([[item.id, item.patch]]))
      else group.set(item.id, item.patch)
    }

    for (const [shard, group] of byShard) {
      const entries = await this.readShard(shard)
      let changed = false
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]
        if (entry === undefined) continue
        const patch = group.get(entry.id)
        if (patch === undefined) continue
        entries[index] = {
          ...entry,
          ...patch,
          updatedAt: patch.updatedAt ?? new Date().toISOString(),
        }
        changed = true
      }
      if (changed) await this.writeShard(shard, entries)
    }

    this.allEntriesCache = null
    for (const item of moves) await this.updateEntry(item.id, item.patch)
  }

  async removeEntries(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await this.ensureIndex()

    const targets = new Set(ids)
    const affected = new Set<string>()
    for (const id of ids) {
      const shard = this.idToShard.get(id)
      if (shard !== undefined) affected.add(shard)
    }

    let removedAny = false
    for (const shard of affected) {
      const entries = await this.readShard(shard)
      const kept: Entry[] = []
      const removed: Entry[] = []
      for (const entry of entries) {
        if (targets.has(entry.id)) removed.push(entry)
        else kept.push(entry)
      }
      if (removed.length === 0) continue

      await this.writeShard(shard, kept)
      for (const entry of removed) {
        this.forgetEntry(entry, shard)
        removedAny = true
      }
    }

    // 指纹索引必须跟着删：否则删掉的账目重导时仍判重复，永远补不回来。
    if (removedAny) await this.writeFingerprintFile()
    this.allEntriesCache = null
  }

  // -------- 去重索引 --------

  async hasFingerprint(fp: string): Promise<boolean> {
    // 指纹索引懒加载时从 entries 重建，不依赖 index/fingerprints.txt 是否完好
    await this.ensureIndex()
    const key = typeof fp === 'string' ? fp.trim() : ''
    return key !== '' && this.fingerprints.has(key)
  }

  async addFingerprints(fps: string[]): Promise<void> {
    if (fps.length === 0) return

    await this.ensureIndex()
    const fresh: string[] = []
    for (const fp of fps) {
      const value = typeof fp === 'string' ? fp.trim() : ''
      // 只按「是否已落盘」去重：entries 里已有的指纹也要补写进文件，
      // 否则索引文件可能一直是空的。
      if (value === '' || this.persistedFingerprints.has(value)) continue
      this.fingerprints.add(value)
      fresh.push(value)
    }
    if (fresh.length === 0) return

    await this.port.mkdirp(joinPath(this.root, INDEX_DIR))
    await this.port.appendText(this.fingerprintsPath(), `${fresh.join('\n')}\n`)
    // 追加成功后才记「已落盘」：append 失败时不能把内存状态当成磁盘状态，
    // 否则下一次 addFingerprints 会跳过，索引文件永远缺这几条。
    for (const value of fresh) this.persistedFingerprints.add(value)
  }

  async findByDedupKey(key: string): Promise<Entry | null> {
    await this.ensureIndex()
    const id = this.dedupToId.get(key)
    if (id === undefined) return null
    return this.getEntry(id)
  }

  async findByFingerprint(fp: string): Promise<Entry | null> {
    await this.ensureIndex()
    const key = typeof fp === 'string' ? fp.trim() : ''
    if (key === '') return null
    const owners = this.fingerprintEntries.get(key)
    if (owners === undefined) return null
    for (const id of owners) {
      const entry = await this.getEntry(id)
      if (entry !== null) return entry
    }
    return null
  }

  // -------- 账户 --------

  async listAccounts(): Promise<Account[]> {
    await this.ensureRecovery()
    const byId = new Map<string, Account>()
    for (const account of parseJsonLines<Account>(await this.port.readText(this.accountsPath()))) {
      byId.set(account.id, account)
    }
    return [...byId.values()]
  }

  async putAccount(account: Account): Promise<void> {
    await this.ensureManifest()
    // 与内存实现同规则：保留用户填过的期初余额，导入不能把它覆盖掉
    const existing = (await this.listAccounts()).find((item) => item.id === account.id)
    const merged = existing === undefined ? account : { ...existing, ...account }
    await this.port.mkdirp(this.root)
    await this.port.appendText(this.accountsPath(), toJsonLine(merged))
  }

  // -------- 变更记录 --------

  async putChanges(records: ChangeRecord[]): Promise<void> {
    await this.ensureManifest()
    if (records.length === 0) return
    await this.port.mkdirp(this.root)
    await this.port.appendText(
      this.changesPath(),
      records.map((record) => toJsonLine(record)).join(''),
    )
  }

  async listChanges(): Promise<ChangeRecord[]> {
    await this.ensureRecovery()
    const byId = new Map<string, ChangeRecord>()
    for (const record of parseJsonLines<ChangeRecord>(
      await this.port.readText(this.changesPath()),
    )) {
      byId.set(record.id, record)
    }
    return [...byId.values()]
  }

  async updateChange(id: string, patch: Partial<ChangeRecord>): Promise<void> {
    await this.ensureRecovery()
    const all = await this.listChanges()
    let found = false
    const next = all.map((record) => {
      if (record.id !== id) return record
      found = true
      return { ...record, ...patch }
    })
    if (!found) return
    // 变更记录量小（一次导入几条），整文件重写比追加更简单，也不会留下互相打架的历史
    await this.port.mkdirp(this.root)
    await this.writeAtomicText(this.changesPath(), next.map((record) => toJsonLine(record)).join(''))
  }

  // -------- 预算 --------

  async listBudgets(): Promise<Budget[]> {
    await this.ensureRecovery()
    const byId = new Map<string, Budget>()
    for (const budget of parseJsonLines<Budget>(await this.port.readText(this.budgetsPath()))) {
      byId.set(budget.id, budget)
    }
    return [...byId.values()]
  }

  async putBudget(budget: Budget): Promise<void> {
    await this.ensureManifest()
    await this.port.mkdirp(this.root)
    await this.port.appendText(this.budgetsPath(), toJsonLine(budget))
  }

  // -------- 配置 --------

  async listRules(): Promise<Rule[]> {
    await this.ensureRecovery()
    const byId = new Map<string, Rule>()
    for (const rule of parseJsonLines<Rule>(await this.port.readText(this.rulesPath()))) {
      byId.set(rule.id, rule)
    }
    return [...byId.values()]
  }

  async putRule(rule: Rule): Promise<void> {
    await this.ensureManifest()
    await this.port.mkdirp(this.root)
    await this.port.appendText(this.rulesPath(), toJsonLine(rule))
  }

  async deleteRule(id: string): Promise<void> {
    await this.ensureRecovery()
    const remaining = (await this.listRules()).filter((rule) => rule.id !== id)
    await this.port.mkdirp(this.root)
    await this.writeAtomicText(this.rulesPath(), remaining.map((rule) => toJsonLine(rule)).join(''))
  }

  async listCategories(): Promise<Category[]> {
    await this.ensureRecovery()
    const byId = new Map<string, Category>()
    for (const category of parseJsonLines<Category>(
      await this.port.readText(this.categoriesPath()),
    )) {
      byId.set(category.id, category)
    }
    return [...byId.values()]
  }

  async putCategories(cats: Category[]): Promise<void> {
    await this.ensureManifest()
    if (cats.length === 0) return
    await this.port.mkdirp(this.root)
    await this.port.appendText(
      this.categoriesPath(),
      cats.map((category) => toJsonLine(category)).join(''),
    )
  }

  async deleteCategories(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await this.ensureRecovery()
    const drop = new Set(ids)
    // 分类文件是追加式的（同 id 后写覆盖先写），真要删除只能整份重写
    const remaining = (await this.listCategories()).filter((category) => !drop.has(category.id))
    await this.port.mkdirp(this.root)
    await this.writeAtomicText(
      this.categoriesPath(),
      remaining.map((category) => toJsonLine(category)).join(''),
    )
  }
}
