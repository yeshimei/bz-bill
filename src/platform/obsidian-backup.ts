/**
 * 账本备份 / 恢复（IO 层）。
 *
 * 账本在库根 `bz-bill/storage` 里，跟着 vault 同步；这里把整个 storage
 * 打成一个 zip 放进 `bz-bill/backup`，用户能随手拷走，恢复时再解回原位置。
 * 恢复前先让用户确认，恢复后由调用方重置仓库索引。
 *
 * 附件（截图原图）不打包：它们本来就在 vault 的附件目录里，跟着库走。
 */

/* eslint-disable @typescript-eslint/no-unsafe-assignment -- fflate 第三方库类型未被 projectService 解析，tsc 已确认类型正确 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- fflate 返回值成员访问同上 */
/* eslint-disable @typescript-eslint/no-unsafe-argument -- fflate 入参同上 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { App, DataAdapter } from 'obsidian'
import { DONE_SUBDIR } from '../core/inbox'
import { t } from '../i18n/strings'

import { BACKUP_DIR, SUB_BACKUP, SUB_INBOX, backupDirOf } from './data-paths'
import { ObsidianFilePort } from './obsidian-file-port'

/**
 * 备份包身份文件。
 *
 * 不能叫 `manifest.json`：账本自己就在根目录放一份 `manifest.json` 记 schema
 * 版本，同名会让 create 用备份身份覆盖它、restore 把它当身份跳过再把根目录
 * 旧的删掉——恢复后账本 schema 标记消失，「盘上账本比我新」的降级提示也失效。
 */
const BACKUP_MANIFEST = 'bz-backup.json'
/** 旧版备份把身份写在 `manifest.json`；只用于读旧包，新包不再写 */
const LEGACY_BACKUP_MANIFEST = 'manifest.json'
/** 备份包身份：只有 app 与 schema 都对得上，才允许覆盖账本 */
const BACKUP_APP = 'bz-bill'
export const BACKUP_SCHEMA_VERSION = 1

/** 这些子目录属于本机运行状态，永远不进备份，也永远不被恢复覆盖 */
const EXCLUDED_DIRS = [SUB_BACKUP, `${SUB_INBOX}/${DONE_SUBDIR}`]

/** 备份目录里最多留这么多份，再多就按时间删旧 */
export const BACKUP_KEEP = 20

export interface BackupResult {
  path: string
  files: number
  bytes: number
}

export interface BackupInfo {
  app: string
  version: number
  createdAt: string | null
  /** 备份包里真正的账本文件数（不含备份身份文件、backup/、inbox/已导入/） */
  files: number
}

export interface RestoreResult {
  files: number
  /** 备份包里没有、被清掉的旧文件数 */
  removed: number
}

interface BackupManifest {
  app: string
  version: number
  createdAt: string | null
}

interface BackupIdentity {
  manifest: BackupManifest
  /** 旧包：身份在 manifest.json 里，这个文件不能当账本 manifest 落回去 */
  legacy: boolean
}

function parseManifest(bytes: Uint8Array | undefined): BackupManifest | null {
  if (bytes === undefined) return null
  try {
    const parsed = JSON.parse(strFromU8(bytes)) as Record<string, unknown>
    if (typeof parsed.app !== 'string' || typeof parsed.version !== 'number') return null
    return {
      app: parsed.app,
      version: parsed.version,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
    }
  } catch {
    return null
  }
}

/** 认包：新包看 bz-backup.json，旧包退回 manifest.json */
function readIdentity(unpacked: Record<string, Uint8Array>): BackupIdentity | null {
  const current = parseManifest(unpacked[BACKUP_MANIFEST])
  if (current !== null) return { manifest: current, legacy: false }
  const legacy = parseManifest(unpacked[LEGACY_BACKUP_MANIFEST])
  if (legacy !== null) return { manifest: legacy, legacy: true }
  return null
}

function relativeTo(path: string, root: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
}

function isExcludedRel(rel: string, excluded: readonly string[] = EXCLUDED_DIRS): boolean {
  return excluded.some((dir) => rel === dir || rel.startsWith(`${dir}/`))
}

/** 数据容器内的备份目录由调用方传入；不在容器里就无需排除 */
function excludedDirsOf(root: string, backupDir: string): string[] {
  const dirs = [`${SUB_INBOX}/${DONE_SUBDIR}`]
  if (backupDir.startsWith(`${root}/`)) dirs.push(backupDir.slice(root.length + 1))
  return dirs
}

/** zip 里可以落回账本的条目：安全相对路径、非目录、非本机运行状态目录 */
function incomingEntries(
  unpacked: Record<string, Uint8Array>,
  legacyIdentity = false,
): Map<string, Uint8Array> {
  const incoming = new Map<string, Uint8Array>()
  for (const [rel, bytes] of Object.entries(unpacked)) {
    if (rel === BACKUP_MANIFEST) continue
    // 旧包的身份在 manifest.json：那是包身份，不是账本自己的 manifest，不能落回去
    if (legacyIdentity && rel === LEGACY_BACKUP_MANIFEST) continue
    if (!isSafeRelative(rel)) continue
    if (rel.endsWith('/')) continue
    if (isExcludedRel(rel)) continue
    incoming.set(rel, bytes)
  }
  return incoming
}

async function walk(
  adapter: DataAdapter,
  root: string,
  excluded: readonly string[] = EXCLUDED_DIRS,
): Promise<string[]> {
  const out: string[] = []
  const visit = async (dir: string): Promise<void> => {
    let listing
    try {
      listing = await adapter.list(dir)
    } catch {
      return
    }
    for (const file of listing.files) {
      if (!isExcludedRel(relativeTo(file, root), excluded)) out.push(file)
    }
    for (const folder of listing.folders) {
      if (isExcludedRel(relativeTo(folder, root), excluded)) continue
      await visit(folder)
    }
  }
  await visit(root)
  return out
}

function isSafeRelative(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return false
  return !path.split('/').some((part) => part === '..' || part === '')
}

interface BackupOrder {
  stamp: string
  seq: number
}

function backupOrderOf(path: string): BackupOrder | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  /* 12 位是旧版（精确到分）留下的名字，也要纳入保留策略，否则升级后永远删不掉 */
  const match = /^bz-bill-(\d{12,14})(?:-(\d+))?\.zip$/.exec(name)
  if (match === null) return null
  return { stamp: match[1] as string, seq: match[2] === undefined ? 0 : Number(match[2]) }
}

export class BackupStore {
  constructor(private readonly app: App) {}

  /**
   * 把账本目录打成 zip。备份目录由调用方按当前数据容器算出来——
   * 用户换了数据目录，备份必须跟着走，不能还写回默认的 bz-bill/backup。
   */
  async create(root: string, backupDir: string = BACKUP_DIR): Promise<BackupResult> {
    const adapter = this.app.vault.adapter
    const files = await walk(adapter, root, excludedDirsOf(root, backupDir))
    if (files.length === 0) throw new Error(t('err.io.emptyStore'))

    const entries: Record<string, Uint8Array> = {}
    for (const file of files) {
      const rel = relativeTo(file, root)
      if (!isSafeRelative(rel)) continue
      const data = await adapter.readBinary(file)
      if (data !== null) entries[rel] = new Uint8Array(data)
    }

    const createdAt = new Date().toISOString()
    entries[BACKUP_MANIFEST] = strToU8(
      JSON.stringify(
        { app: BACKUP_APP, version: BACKUP_SCHEMA_VERSION, createdAt, files: Object.keys(entries).length },
        null,
        2,
      ),
    )

    const zipped = zipSync(entries, { level: 6 })
    const stamp = createdAt.replace(/[-:T]/g, '').slice(0, 14)

    if (!(await adapter.exists(backupDir))) {
      await new ObsidianFilePort(adapter).mkdirp(backupDir)
    }
    const path = await this.nextBackupPath(backupDir, stamp)
    await adapter.writeBinary(path, new Uint8Array(zipped).buffer)
    await this.pruneBackups(backupDir)

    return { path, files: Object.keys(entries).length - 1, bytes: zipped.byteLength }
  }

  /** 同一秒内再备份一次不覆盖上一份，序号按文件名可排序 */
  private async nextBackupPath(backupDir: string, stamp: string): Promise<string> {
    const adapter = this.app.vault.adapter
    let path = `${backupDir}/bz-bill-${stamp}.zip`
    for (let seq = 2; await adapter.exists(path); seq += 1) {
      path = `${backupDir}/bz-bill-${stamp}-${seq}.zip`
    }
    return path
  }

  /** 只删本插件自己的旧包；用户放进备份目录的其它文件一律不动 */
  private async pruneBackups(backupDir: string): Promise<void> {
    const adapter = this.app.vault.adapter
    let listing
    try {
      listing = await adapter.list(backupDir)
    } catch {
      return
    }
    const backups = listing.files
      .map((path) => ({ path, order: backupOrderOf(path) }))
      .filter((item): item is { path: string; order: BackupOrder } => item.order !== null)
      .sort((a, b) => {
        if (a.order.stamp !== b.order.stamp) return a.order.stamp < b.order.stamp ? 1 : -1
        return b.order.seq - a.order.seq
      })
    for (const item of backups.slice(BACKUP_KEEP)) {
      try {
        await adapter.remove(item.path)
      } catch {
        /* 删旧失败只影响备份目录体积，不影响刚写完的这份 */
      }
    }
  }

  /**
   * 从 zip 恢复。
   *
   * 只接受备份包里相对路径的文件，拒绝 `..` 和绝对路径——恢复包可能来自
   * 别处，不能让它写到库外。
   *
   * 恢复是**替换**不是合并：先把包里的文件写进去，再删掉包里没有的旧文件。
   * 只写不删的话，恢复旧备份会变成「旧备份 + 新数据」混在一起，而且再恢复
   * 一次也删不掉；先写后删则中途失败最多是新旧混合，不会把账本清空。
   */
  async restore(root: string, zipBytes: Uint8Array): Promise<RestoreResult> {
    const unpacked = unzipSync(zipBytes)
    const identity = readIdentity(unpacked)
    if (identity === null || identity.manifest.app !== BACKUP_APP) {
      throw new Error(t('err.io.notBackup'))
    }
    if (identity.manifest.version !== BACKUP_SCHEMA_VERSION) {
      throw new Error(
        t('err.io.backupVersion', {
          version: identity.manifest.version,
          current: BACKUP_SCHEMA_VERSION,
        }),
      )
    }
    const adapter = this.app.vault.adapter

    const incoming = incomingEntries(unpacked, identity.legacy)
    if (incoming.size === 0) throw new Error(t('err.io.emptyBackup'))

    /* 覆盖前先留底：先写后删的中途失败还能从这份 zip 找回原账本。
       空账本没有可备份的内容，跳过即可。 */
    if (await this.hasLedger(root)) await this.create(root, backupDirOf(root))

    let files = 0
    const port = new ObsidianFilePort(adapter)
    for (const [rel, bytes] of incoming) {
      const target = `${root}/${rel}`
      const folder = target.slice(0, target.lastIndexOf('/'))
      if (folder !== '') await port.mkdirp(folder)
      await adapter.writeBinary(target, new Uint8Array(bytes).buffer)
      files += 1
    }

    let removed = 0
    for (const file of await walk(adapter, root, EXCLUDED_DIRS)) {
      const rel = relativeTo(file, root)
      if (!isSafeRelative(rel) || isExcludedRel(rel) || incoming.has(rel)) continue
      await adapter.remove(file)
      removed += 1
    }

    return { files, removed }
  }

  /** 数据容器里有没有账本文件（backup/ 与 inbox/已导入 不算） */
  async hasLedger(root: string): Promise<boolean> {
    const files = await walk(this.app.vault.adapter, root, EXCLUDED_DIRS)
    return files.some((file) => {
      const rel = relativeTo(file, root)
      return isSafeRelative(rel) && !isExcludedRel(rel)
    })
  }

  /**
   * 备份包身份摘要，用来在恢复前告诉用户「这是谁的、什么时候的、有多少文件」。
   * 缺 manifest 或 app 不符返回 null；版本是否支持由调用方判断，好给出准确提示。
   */
  async inspect(zipBytes: Uint8Array): Promise<BackupInfo | null> {
    try {
      const unpacked = unzipSync(zipBytes)
      const identity = readIdentity(unpacked)
      if (identity === null || identity.manifest.app !== BACKUP_APP) return null
      return { ...identity.manifest, files: incomingEntries(unpacked, identity.legacy).size }
    } catch {
      return null
    }
  }
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- 文件末尾恢复，fflate 边界仅在本文件豁免 */
