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
 */
export class ObsidianFilePort implements FilePort {
  constructor(private readonly adapter: DataAdapter) {}

  async readText(path: string): Promise<string | null> {
    try {
      if (!(await this.adapter.exists(path))) return null
      return await this.adapter.read(path)
    } catch {
      return null
    }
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
    try {
      if (!(await this.adapter.exists(path))) return null
      return new Uint8Array(await this.adapter.readBinary(path))
    } catch {
      return null
    }
  }

  async appendText(path: string, content: string): Promise<void> {
    await this.mkdirp(parentOf(path))
    if (await this.adapter.exists(path)) {
      await this.adapter.append(path, content)
    } else {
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
    try {
      if (!(await this.adapter.exists(path))) return []
      const listing = await this.adapter.list(path)
      const prefix = path.endsWith('/') ? path : `${path}/`
      return [...listing.files, ...listing.folders].map((full) =>
        full.startsWith(prefix) ? full.slice(prefix.length) : full,
      )
    } catch {
      return []
    }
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
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '' : path.slice(0, index)
}
