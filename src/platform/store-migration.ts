/**
 * 旧版账本目录的一次性迁移。
 *
 * 0.0.1 之前账本写在 `.obsidian/plugins/bz-bill/store`，同步工具经常跳过
 * 配置目录，手机上也看不见。现在统一放库根 `bz-bill/`，旧数据搬一次，
 * 搬完在容器里留一个完成标记，避免旧目录被同步工具复活后再覆盖新账本。
 *
 * 搬运用「复制 + 标记 + 删旧」而不是直接 rename：复制中途失败时标记不会
 * 落下，下次启动会重来一遍；已经写过去的文件按同名覆盖，不会留下半套账本。
 */

import type { DataAdapter } from 'obsidian'

import { flattenStorePath, legacyStoreDirOf, normalizeDataRoot, storeDirOf } from './data-paths'
import { ObsidianFilePort } from './obsidian-file-port'
import { moveRoot } from './data-root-move'

async function listFiles(adapter: DataAdapter, dir: string): Promise<string[]> {
  const listing = await adapter.list(dir)
  const files = [...listing.files]
  for (const folder of listing.folders) files.push(...(await listFiles(adapter, folder)))
  return files
}

/**
 * 把旧账本搬到库根的实体动作（完成标记的探测由调用方做，这里不再探）。
 *
 * @param hasLegacy 调用方已探明旧目录在
 * @returns 搬过去的文件数
 */
async function copyLegacyStore(
  adapter: DataAdapter,
  legacyDir: string,
  dataRoot: string,
  hasLegacy: boolean,
): Promise<number> {
  const port = new ObsidianFilePort(adapter)
  let copied = 0

  if (hasLegacy) {
    const files = await listFiles(adapter, legacyDir)
    for (const file of files) {
      const relative = file.slice(legacyDir.length).replace(/^\/+/, '')
      // 旧目录是插件自己写的，正常不会有越界路径；防一手，别把库外文件拖进来
      if (relative === '' || relative.split('/').includes('..')) continue
      await port.writeText(`${storeDirOf(dataRoot)}/${relative}`, await adapter.read(file))
      copied++
    }
    try {
      await adapter.rmdir(legacyDir, true)
    } catch {
      /* 旧目录清不掉不影响新账本；完成标记会挡住下一次重复搬运 */
    }
  }

  await port.writeText(`${normalizeDataRoot(dataRoot)}/.layout-v1`, String(Date.now()))
  return copied
}

/**
 * 把旧账本搬到库根。
 *
 * @returns 搬过去的文件数；0 表示没有旧账本，或之前已经搬过。
 */
export async function migrateLegacyStore(
  adapter: DataAdapter,
  configDir: string,
  dataRoot: string = 'bz-bill',
): Promise<number> {
  const marker = `${normalizeDataRoot(dataRoot)}/.layout-v1`
  if (await adapter.exists(marker)) return 0
  const legacyDir = legacyStoreDirOf(configDir)
  const hasLegacy = await adapter.exists(legacyDir)
  return copyLegacyStore(adapter, legacyDir, dataRoot, hasLegacy)
}

/**
 * 旧版账本写在容器下的 storage/ 子目录；现在直接写容器根。
 * 逐份上提：目标已有同名文件就保留两者（不覆盖较新的那份），只有复制成功的
 * 旧文件才删。调用方已确认旧目录在。
 */
async function flattenStoreContents(adapter: DataAdapter, dataRoot: string): Promise<number> {
  const oldDir = `${storeDirOf(dataRoot)}/storage`
  let files: string[]
  try {
    files = await listFiles(adapter, oldDir)
  } catch {
    return 0
  }
  const port = new ObsidianFilePort(adapter)
  let moved = 0
  for (const file of files) {
    const target = flattenStorePath(dataRoot, file)
    if (target === '') continue
    try {
      if (await adapter.exists(target)) {
        // 目标已有同名文件：保留两者，不覆盖较新的那份，也不能删旧文件
        // 还计入 moved——那会让旧副本在用户不知情的情况下消失。
        continue
      }
      await port.mkdirp(target.slice(0, target.lastIndexOf('/')))
      await adapter.writeBinary(target, await adapter.readBinary(file))
      await adapter.remove(file)
      moved++
    } catch {
      /* 单份失败不影响其余文件，也不删这份原件 */
    }
  }
  // 只在旧目录已经空了才删。递归删会把「目标已存在而保留下来」的旧副本
  // 一起抹掉，用户以为两边都在，实际旧的那份没了。
  await adapter.rmdir(oldDir, false).catch(() => undefined)
  return moved
}

/**
 * 旧版账本写在容器下的 storage/ 子目录；现在直接写容器根。
 * 逐份上提：目标已有同名文件就保留两者（不覆盖较新的那份），只有复制成功的
 * 旧文件才删。返回搬上去的文件数。
 */
export async function flattenStoreDir(adapter: DataAdapter, dataRoot: string): Promise<number> {
  const oldDir = `${storeDirOf(dataRoot)}/storage`
  if (!(await adapter.exists(oldDir).catch(() => false))) return 0
  return flattenStoreContents(adapter, dataRoot)
}

/** 散落旧目录（旧收件箱 / 旧附件）搬进数据容器的结果 */
export interface StartupScatteredMove {
  from: string
  to: string
  moved: number
}

/** 启动期三道目录迁移的合并结果 */
export interface StartupMigrationResult {
  /** 旧插件目录账本搬过来的文件数（0 = 没搬，或之前已经搬过） */
  legacyMoved: number
  /** 真探测到旧目录的散落目录搬运结果（没探测到的不在列表里） */
  scattered: StartupScatteredMove[]
  /** 旧版 storage/ 子目录上提的文件数 */
  flattened: number
}

/**
 * 启动期一趟做完三道目录迁移（旧账本 → 散落收件箱/附件 → storage/ 上提）。
 *
 * 逐道调用时每次启动都要串行等 5 趟 `exists`（完成标记 / 旧账本目录 / storage 子目录 /
 * 旧收件箱 / 旧附件）；慢盘（同步盘占位、杀毒实时扫描）上每趟几十上百毫秒，串起来就是
 * 用户看到的「插件加载慢」。这里先把所有探测并发发出，只有真探测到旧目录才搬；
 * 搬运次序仍保持「旧账本先搬完（它可能自带 storage/）→ 再上提 storage/」。
 */
export async function runStartupMigrations(
  adapter: DataAdapter,
  configDir: string,
  dataRoot: string,
  scattered: Array<[string, string]>,
): Promise<StartupMigrationResult> {
  const marker = `${normalizeDataRoot(dataRoot)}/.layout-v1`
  const legacyDir = legacyStoreDirOf(configDir)
  const oldStorageDir = `${storeDirOf(dataRoot)}/storage`
  const probes = await Promise.all([
    adapter.exists(marker).catch(() => false),
    adapter.exists(legacyDir).catch(() => false),
    adapter.exists(oldStorageDir).catch(() => false),
    ...scattered.map(([oldDir, to]) =>
      to === oldDir ? Promise.resolve(false) : adapter.exists(oldDir).catch(() => false),
    ),
  ])
  const hasMarker = probes[0] === true
  const hasLegacy = probes[1] === true
  let needFlatten = probes[2] === true
  const scatteredHits = probes.slice(3).map((hit) => hit === true)

  let legacyMoved = 0
  if (!hasMarker) legacyMoved = await copyLegacyStore(adapter, legacyDir, dataRoot, hasLegacy)
  // 旧账本可能自带 storage/ 子目录：首次搬运搬出东西时补探一次，别漏了上提
  if (!hasMarker && legacyMoved > 0 && !needFlatten) {
    needFlatten = await adapter.exists(oldStorageDir).catch(() => false)
  }

  // 散落目录搬家与 storage/ 上提互不依赖：同一批发出（旧账本已搬完，顺序不乱）
  const [scatteredResult, flattened] = await Promise.all([
    Promise.all(
      scattered
        .map(([from, to], i) => ({ from, to, hit: scatteredHits[i] === true }))
        .filter((item) => item.hit)
        .map(async (item): Promise<StartupScatteredMove> => {
          const result = await moveRoot(adapter, item.from, item.to, () => undefined)
          return { from: item.from, to: item.to, moved: result.ok ? result.moved : 0 }
        }),
    ),
    needFlatten ? flattenStoreContents(adapter, dataRoot) : Promise.resolve(0),
  ])
  return { legacyMoved, scattered: scatteredResult, flattened }
}
