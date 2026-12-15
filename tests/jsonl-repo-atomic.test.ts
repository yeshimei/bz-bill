import { describe, expect, it } from 'vitest'

import type { Entry } from '../src/core/model/types'
import type { FilePort } from '../src/core/store/file-port'
import { JsonlRepo } from '../src/core/store/index'

/**
 * 内存假端口：rename 目标已存在时抛 EEXIST；remove 对锁定路径第一次抛错、
 * 第二次成功，用来复现「上一轮崩溃留下 .bak 残留」的落盘重试路径。
 */
class FakePort implements FilePort {
  readonly files = new Map<string, string>()
  readonly renameLog: { from: string; to: string }[] = []
  /** 每次 rename 调用都计数（含失败的第一次），用来断言重试发生过 */
  renameAttemptsToBak = 0
  private readonly removeLocked = new Set<string>()

  async readText(path: string): Promise<string | null> {
    return this.files.has(path) ? this.files.get(path) ?? null : null
  }

  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, content)
  }

  async writeBinary(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, Buffer.from(bytes).toString('base64'))
  }

  async readBinary(path: string): Promise<Uint8Array | null> {
    const value = this.files.get(path)
    return value === undefined ? null : new TextEncoder().encode(value)
  }

  async appendText(path: string, content: string): Promise<void> {
    this.files.set(path, (this.files.get(path) ?? '') + content)
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path)
  }

  async remove(path: string): Promise<void> {
    if (this.removeLocked.has(path)) {
      this.removeLocked.delete(path)
      throw new Error('locked')
    }
    this.files.delete(path)
  }

  async listDir(path: string): Promise<string[]> {
    const prefix = path.endsWith('/') ? path : `${path}/`
    const names = new Set<string>()
    for (const file of this.files.keys()) {
      if (file === path) continue
      if (!file.startsWith(prefix)) continue
      const seg = file.slice(prefix.length).split('/')[0]
      if (seg) names.add(seg)
    }
    return [...names]
  }

  async mkdirp(): Promise<void> {}

  async rename(from: string, to: string): Promise<void> {
    if (to.endsWith('.bak')) this.renameAttemptsToBak += 1
    if (this.files.has(to)) throw new Error('EEXIST')
    const content = this.files.get(from)
    if (content === undefined) throw new Error('ENOENT')
    this.files.set(to, content)
    this.files.delete(from)
    this.renameLog.push({ from, to })
  }

  lockOnce(path: string): void {
    this.removeLocked.add(path)
  }
}

function makeEntry(patch: Partial<Entry> = {}): Entry {
  const id = patch.id ?? 'entry-0001'
  return {
    id,
    batchId: 'batch-1',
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
    sourceRef: { source: 'alipay', batchId: 'batch-1', rowNo: 1 },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `alipay|${id}`,
    createdAt: '2026-03-15T02:00:00.000Z',
    updatedAt: '2026-03-15T02:00:00.000Z',
    ...patch,
  }
}

describe('JsonlRepo 原子落盘重试', () => {
  it('.bak 残留挡住第一次换名，清掉残留后重试成功，最终落新内容', async () => {
    const port = new FakePort()
    const repo = new JsonlRepo('root', port)
    const entry = makeEntry()
    await repo.appendEntries([entry])
    // 先跑一遍启动恢复，避免残留备份被恢复逻辑提前清掉
    await repo.listEntries()

    const shard = 'root/txns/2026-03.jsonl'
    const bak = `${shard}.bak`
    // 上一轮崩溃留下的旧备份：第一次删除被占用（抛错），第二次才删掉
    port.files.set(bak, 'stale backup')
    port.lockOnce(bak)

    await repo.updateEntry(entry.id, { categoryId: 'cat_drink' })

    // 第一次换名撞残留失败，清掉残留后第二次成功
    expect(port.renameAttemptsToBak).toBe(2)

    const final = await repo.getEntry(entry.id)
    expect(final?.categoryId).toBe('cat_drink')
    expect(port.files.get(shard) ?? '').toContain('cat_drink')

    // 不留半截临时文件，也不把旧备份留下来
    expect(port.files.has(`${shard}.tmp`)).toBe(false)
    expect(port.files.has(bak)).toBe(false)
  })
})
