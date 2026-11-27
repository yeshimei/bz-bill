import type { DataAdapter } from 'obsidian'

import type { FilePort } from '../core/store/file-port'

/**
 * 基于 Obsidian `DataAdapter` 的文件读写实现。
 *
 * 为什么不用 `NodeFilePort`：移动端（Capacitor）没有 `node:fs`，
 * 插件一旦在顶层 import `node:fs/promises` 就会打包进去并在手机上崩。
 *
 * 路径是相对 vault 根的路径，例如
 * `.obsidian/plugins/bz-bill/store/txns/2026-03.jsonl`。
 *
 * 错误口径：「不存在」返回 null / []；**其它 IO 错误一律往上抛**。
 * 旧实现把所有异常吞成空，权限问题或磁盘满会让索引以空库启动——
 * 去重全失效，用户看到的是一批「突然都变成新账」的重复数据。
 */
export class ObsidianFilePort implements FilePort {
  constructor(private readonly adapter: DataAdapter) {}

  async readText(path: string): Promise<string | null> {
    if (!(await this.exists(path))) return null
    return await this.adapter.read(path)
  }

  async writeText(path: string, content: string): Promise<void> {
    await this.mkdirp(parentOf(path))
    await this.adapter.write(path, content)
  }

  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    await this.mkdirp(parentOf(path))
    // Uint8Array 可能是 Buffer 的切片，必须按 offset/length 取，不能直接传整个 buffer
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer
    await this.adapter.writeBinary(path, buffer)
  }

  async readBinary(path: string): Promise<Uint8Array | null> {
    if (!(await this.exists(path))) return null
    return new Uint8Array(await this.adapter.readBinary(path))
  }

  /**
   * 追加写。
   *
   * 不再先 exists 再决定 append / write：两个并发首次写会双双看到「不存在」，
   * 后一个 write 把前一个的内容整份覆盖。直接 append——Obsidian 的 append
   * 在文件不存在时会创建；万一某个适配器不创建，才退化成 write。
   */
  async appendText(path: string, content: string): Promise<void> {
    await this.mkdirp(parentOf(path))
    try {
      await this.adapter.append(path, content)
    } catch (error) {
      if (await this.exists(path)) throw error
      await this.adapter.write(path, content)
    }
  }

  async exists(path: string): Promise<boolean> {
    try {
      return await this.adapter.exists(path)
    } catch {
      return false
    }
  }

  async remove(path: string): Promise<void> {
    try {
      if (await this.adapter.exists(path)) await this.adapter.remove(path)
    } catch {
      /* 不存在视为成功 */
    }
  }

  async listDir(path: string): Promise<string[]> {
    if (!(await this.exists(path))) return []
    const listing = await this.adapter.list(path)
    const prefix = path.endsWith('/') ? path : `${path}/`
    return [...listing.files, ...listing.folders].map((full) =>
      full.startsWith(prefix) ? full.slice(prefix.length) : full,
    )
  }

  async mkdirp(path: string): Promise<void> {
    if (!path || path === '.') return
    const segments = path.split('/').filter(Boolean)
    let current = ''
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment
      try {
        if (!(await this.adapter.exists(current))) await this.adapter.mkdir(current)
      } catch {
        /* 并发创建时可能已存在，忽略 */
      }
    }
  }

  /**
   * 改名 / 覆盖。
   *
   * Obsidian 的 rename 在目标已存在时行为不一致（桌面端覆盖、部分移动端报错），
   * 所以先删目标再换名。调用方（JsonlRepo）已经把内容完整写进 .tmp 才走到这里，
   * 目标文件缺失的窗口只在这一两步之间。
   */
  async rename(from: string, to: string): Promise<void> {
    if (await this.exists(to)) await this.adapter.remove(to)
    await this.adapter.rename(from, to)
  }
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '' : path.slice(0, index)
}
