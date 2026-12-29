/**
 * bz-bill 启动期磁盘往返并批回归锁。
 *
 * onload 结束前要串行等十来趟磁盘往返（迁移探测 ×4、残留恢复 listDir ×6、待审文件 ×1）。
 * 慢盘上每一趟都是几十上百毫秒，串行叠加就是用户感知的「加载慢」。这里锁两件事：
 *  1. 彼此独立的探测 / 列举必须同时在途（不是等上一趟回来才发下一趟）；
 *  2. 并发之后的最终结果与旧串行实现一致（tmp 清掉、孤儿 bak 换回主文件、迁移仍落完成标记）。
 */
import { describe, expect, it } from 'vitest'

import type { FilePort } from '../src/core/store/file-port'
import { JsonlRepo } from '../src/core/store/index'
import { runStartupMigrations } from '../src/platform/store-migration'

import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

/** 可闸住的假端口：listDir 先排队等放行，用来观察「放行前已经发出几趟」 */
class GatedPort implements FilePort {
  readonly files = new Map<string, string>()
  readonly listCalls: string[] = []
  gate: Promise<void> | null = null

  async readText(path: string): Promise<string | null> {
    return this.files.get(path) ?? null
  }
  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, content)
  }
  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, Buffer.from(bytes).toString('base64'))
  }
  async readBinary(path: string): Promise<Uint8Array | null> {
    const v = this.files.get(path)
    return v === undefined ? null : new TextEncoder().encode(v)
  }
  async appendText(path: string, content: string): Promise<void> {
    this.files.set(path, (this.files.get(path) ?? '') + content)
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path)
  }
  async remove(path: string): Promise<void> {
    this.files.delete(path)
  }
  async listDir(path: string): Promise<string[]> {
    this.listCalls.push(path)
    if (this.gate) await this.gate
    const prefix = path.endsWith('/') ? path : `${path}/`
    const names = new Set<string>()
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue
      const seg = file.slice(prefix.length).split('/')[0]
      if (seg) names.add(seg)
    }
    return [...names]
  }
  async mkdirp(): Promise<void> {}
  async rename(from: string, to: string): Promise<void> {
    const v = this.files.get(from)
    if (v === undefined) throw new Error('ENOENT')
    this.files.set(to, v)
    this.files.delete(from)
  }
}

/** 可闸住的假 DataAdapter：exists 先排队等放行 */
class GatedAdapter extends FakeDataAdapter {
  readonly existsCalls: string[] = []
  existsGate: Promise<void> | null = null
  override async exists(path: string): Promise<boolean> {
    this.existsCalls.push(path)
    if (this.existsGate) await this.existsGate
    return super.exists(path)
  }
}

const SCATTERED: Array<[string, string]> = [
  ['bz-bill-inbox', 'bz-bill/inbox'],
  ['bz-bill-attachments', 'bz-bill/attachments'],
]

describe('bz-bill 启动期磁盘往返并批', () => {
  it('启动恢复：六个目录的 listDir 一起发出；放行后 tmp 清掉、孤儿 bak 换回主文件', async () => {
    const port = new GatedPort()
    port.files.set('root/txns/2026-03.jsonl.tmp', 'half-written')
    port.files.set('root/txns/2026-02.jsonl.bak', '{"id":"e1"}\n')

    let release!: () => void
    port.gate = new Promise<void>((r) => {
      release = r
    })

    const repo = new JsonlRepo('root', port)
    const task = repo.listCategories()
    await flush()
    // 串行实现这里只会发出 1 趟：root
    expect(port.listCalls.length).toBe(6)

    port.gate = null
    release()
    await task

    expect(port.files.has('root/txns/2026-03.jsonl.tmp')).toBe(false)
    expect(port.files.get('root/txns/2026-02.jsonl')).toBe('{"id":"e1"}\n')
    expect(port.files.has('root/txns/2026-02.jsonl.bak')).toBe(false)
  })

  it('runStartupMigrations 稳态空库：五处目录探测一起发出，结果全 0 且落完成标记', async () => {
    const adapter = new GatedAdapter()
    let release!: () => void
    adapter.existsGate = new Promise<void>((r) => {
      release = r
    })

    const task = runStartupMigrations(asDataAdapter(adapter), '.obsidian', 'bz-bill', SCATTERED)
    await flush()
    // 完成标记 / 旧账本目录 / storage 子目录 / 旧收件箱 / 旧附件（串行实现这里是 1）
    expect(adapter.existsCalls.length).toBe(5)
    expect(adapter.existsCalls).toContain('bz-bill/.layout-v1')

    adapter.existsGate = null
    release()
    const res = await task

    expect(res).toEqual({ legacyMoved: 0, scattered: [], flattened: 0 })
    expect(adapter.files.has('bz-bill/.layout-v1')).toBe(true)
  })

  it('旧目录真的在才搬：散落目录与旧 storage 子目录照常归位，并回文件数', async () => {
    const adapter = new FakeDataAdapter()
    adapter.dirs.add('bz-bill-inbox')
    adapter.binaries.set('bz-bill-inbox/a.md', new TextEncoder().encode('x'))
    adapter.dirs.add('bz-bill/storage')
    adapter.dirs.add('bz-bill/storage/txns')
    adapter.binaries.set('bz-bill/storage/txns/2026-11.jsonl', new TextEncoder().encode('{"id":"e1"}\n'))

    const res = await runStartupMigrations(asDataAdapter(adapter), '.obsidian', 'bz-bill', SCATTERED)

    expect(res.legacyMoved).toBe(0)
    expect(res.flattened).toBe(1)
    expect(res.scattered).toEqual([{ from: 'bz-bill-inbox', to: 'bz-bill/inbox', moved: 1 }])
    expect(new TextDecoder().decode(adapter.binaries.get('bz-bill/inbox/a.md'))).toBe('x')
    expect(adapter.binaries.has('bz-bill/txns/2026-11.jsonl')).toBe(true)
    expect(adapter.files.has('bz-bill/.layout-v1')).toBe(true)
  })
})
