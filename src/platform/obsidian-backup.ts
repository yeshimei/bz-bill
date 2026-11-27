/**
 * 账本备份 / 恢复（IO 层）。
 *
 * 数据在 `.obsidian/plugins/bz-bill/store` 里，手机端看不见、也不好拷。
 * 这里把整个 store 打成一个 zip 放进 vault，用户能随库同步、能自己留着；
 * 恢复时解到原位置，先让用户确认，恢复后由调用方重置仓库索引。
 *
 * 附件（截图原图）不打包：它们本来就在 vault 的附件目录里，跟着库走。
 */

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { App, DataAdapter } from 'obsidian'
import { t } from '../i18n/strings'

const MANIFEST = 'manifest.json'
const BACKUP_DIR = 'bz-bill-backup'

export interface BackupResult {
  path: string
  files: number
  bytes: number
}

export interface RestoreResult {
  files: number
  /** 备份包里没有、被清掉的旧文件数 */
  removed: number
}

async function walk(adapter: DataAdapter, dir: string): Promise<string[]> {
  let listing
  try {
    listing = await adapter.list(dir)
  } catch {
    return []
  }
  const out: string[] = [...listing.files]
  for (const folder of listing.folders) out.push(...(await walk(adapter, folder)))
  return out
}

function isSafeRelative(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\')) return false
  return !path.split('/').some((part) => part === '..' || part === '')
}

export class BackupStore {
  constructor(private readonly app: App) {}

  /** 把 store 目录打成 zip，写到 `bz-bill-backup/bz-bill-<时间戳>.zip` */
  async create(root: string): Promise<BackupResult> {
    const adapter = this.app.vault.adapter
    const files = await walk(adapter, root)
    if (files.length === 0) throw new Error(t('err.io.emptyStore'))

    const entries: Record<string, Uint8Array> = {}
    for (const file of files) {
      const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
      if (!isSafeRelative(rel)) continue
      const data = await adapter.readBinary(file)
      if (data !== null) entries[rel] = new Uint8Array(data)
    }

    const createdAt = new Date().toISOString()
    entries[MANIFEST] = strToU8(
      JSON.stringify({ app: 'bz-bill', version: 1, createdAt, files: Object.keys(entries).length }, null, 2),
    )

    const zipped = zipSync(entries, { level: 6 })
    const stamp = createdAt.replace(/[-:T]/g, '').slice(0, 12)
    const path = `${BACKUP_DIR}/bz-bill-${stamp}.zip`

    if (!(await adapter.exists(BACKUP_DIR))) await adapter.mkdir(BACKUP_DIR)
    await adapter.writeBinary(path, zipped.buffer.slice(
      zipped.byteOffset,
      zipped.byteOffset + zipped.byteLength,
    ) as ArrayBuffer)

    return { path, files: Object.keys(entries).length - 1, bytes: zipped.byteLength }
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
    const adapter = this.app.vault.adapter

    const incoming = new Map<string, Uint8Array>()
    for (const [rel, bytes] of Object.entries(unpacked)) {
      if (rel === MANIFEST) continue
      if (!isSafeRelative(rel)) continue
      if (rel.endsWith('/')) continue
      incoming.set(rel, bytes)
    }
    if (incoming.size === 0) throw new Error(t('err.io.emptyBackup'))

    let files = 0
    for (const [rel, bytes] of incoming) {
      const target = `${root}/${rel}`
      const folder = target.slice(0, target.lastIndexOf('/'))
      if (folder !== '' && !(await adapter.exists(folder))) await adapter.mkdir(folder)
      await adapter.writeBinary(target, bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer)
      files += 1
    }

    let removed = 0
    for (const file of await walk(adapter, root)) {
      const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
      if (!isSafeRelative(rel) || incoming.has(rel)) continue
      await adapter.remove(file)
      removed += 1
    }

    return { files, removed }
  }

  /** 备份包里的 manifest，用来在恢复前告诉用户「这是什么时候的备份」 */
  async inspect(zipBytes: Uint8Array): Promise<string | null> {
    try {
      const unpacked = unzipSync(zipBytes)
      const manifest = unpacked[MANIFEST]
      if (manifest === undefined) return null
      const parsed = JSON.parse(strFromU8(manifest)) as { createdAt?: unknown }
      return typeof parsed.createdAt === 'string' ? parsed.createdAt : null
    } catch {
      return null
    }
  }
}
