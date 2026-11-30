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

async function listFiles(adapter: DataAdapter, dir: string): Promise<string[]> {
  const listing = await adapter.list(dir)
  const files = [...listing.files]
  for (const folder of listing.folders) files.push(...(await listFiles(adapter, folder)))
  return files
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
  const legacyDir = legacyStoreDirOf(configDir)
  if (await adapter.exists(marker)) return 0

  const port = new ObsidianFilePort(adapter)
  let copied = 0

  if (await adapter.exists(legacyDir)) {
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

  await port.writeText(marker, String(Date.now()))
  return copied
}

/**
 * 旧版账本写在容器下的 storage/ 子目录；现在直接写容器根。
 * 逐份上提：目标已有同名文件就保留两者（不覆盖较新的那份），只有复制成功的
 * 旧文件才删。返回搬上去的文件数。
 */
export async function flattenStoreDir(adapter: DataAdapter, dataRoot: string): Promise<number> {
  const oldDir = `${storeDirOf(dataRoot)}/storage`
  if (!(await adapter.exists(oldDir).catch(() => false))) return 0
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
