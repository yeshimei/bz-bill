/**
 * ObsidianFilePort：移动端唯一能跑的文件实现。
 *
 * 用内存里的假 DataAdapter 驱动，不碰真实文件系统。
 * 重点覆盖那些「出错时不能让插件崩」的边界：文件不存在、目录不存在、
 * adapter 抛错、父目录缺失。
 */

import { describe, expect, it } from 'vitest'

import { ObsidianFilePort } from '../src/platform/obsidian-file-port'

import type { DataAdapter } from 'obsidian'

/**
 * 最小 DataAdapter。
 *
 * 只实现 ObsidianFilePort 会用到的方法，文件与目录都放在内存里。
 * - write 要求父目录已存在（证明 port 真的建了父目录）
 * - append 要求文件已存在（证明「不存在 → write」不是靠 append 硬来）
 * - remove 遇到不存在的路径会抛错（证明 port 先 exists 再删）
 */
class FakeDataAdapter {
  readonly files = new Map<string, string>()
  readonly dirs = new Set<string>()
  readonly mkdirCalls: string[] = []

  failRead: Error | undefined
  failExists: Error | undefined
  failList: Error | undefined

  async exists(path: string): Promise<boolean> {
    if (this.failExists) throw this.failExists
    return this.files.has(path) || this.dirs.has(path)
  }

  async read(path: string): Promise<string> {
    if (this.failRead) throw this.failRead
    const content = this.files.get(path)
    if (content === undefined) throw new Error(`文件不存在：${path}`)
    return content
  }

  async write(path: string, content: string): Promise<void> {
    this.requireParent(path)
    this.files.set(path, content)
  }

  async append(path: string, content: string): Promise<void> {
    const previous = this.files.get(path)
    if (previous === undefined) throw new Error(`不能 append 到不存在的文件：${path}`)
    this.files.set(path, previous + content)
  }

  async remove(path: string): Promise<void> {
    if (!this.files.delete(path) && !this.dirs.delete(path)) {
      throw new Error(`不能删除不存在的路径：${path}`)
    }
  }

  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    if (this.failList) throw this.failList
    if (!this.dirs.has(path)) throw new Error(`目录不存在：${path}`)

    const prefix = `${path}/`
    const directChildren = (paths: Iterable<string>): string[] =>
      [...paths].filter((candidate) => {
        if (!candidate.startsWith(prefix)) return false
        return !candidate.slice(prefix.length).includes('/')
      })

    return {
      files: directChildren(this.files.keys()),
      folders: directChildren(this.dirs),
    }
  }

  async mkdir(path: string): Promise<void> {
    this.mkdirCalls.push(path)
    this.dirs.add(path)
  }

  async stat(
    path: string,
  ): Promise<{ type: 'file' | 'folder'; ctime: number; mtime: number; size: number } | null> {
    const content = this.files.get(path)
    if (content !== undefined) {
      return { type: 'file', ctime: 0, mtime: 0, size: content.length }
    }
    if (this.dirs.has(path)) return { type: 'folder', ctime: 0, mtime: 0, size: 0 }
    return null
  }

  private requireParent(path: string): void {
    const index = path.lastIndexOf('/')
    if (index <= 0) return
    const parent = path.slice(0, index)
    if (!this.dirs.has(parent)) throw new Error(`父目录不存在：${parent}`)
  }
}

function makePort(): { adapter: FakeDataAdapter; port: ObsidianFilePort } {
  const adapter = new FakeDataAdapter()
  return { adapter, port: new ObsidianFilePort(adapter as unknown as DataAdapter) }
}

// ============================================================
// appendText
// ============================================================

describe('appendText', () => {
  it('文件不存在时走 write，创建文件并写入内容', async () => {
    const { adapter, port } = makePort()

    await port.appendText('store/log.jsonl', '第一行\n')

    expect(adapter.files.get('store/log.jsonl')).toBe('第一行\n')
    expect(adapter.dirs.has('store')).toBe(true)
  })

  it('文件已存在时走 append，保留旧内容并追加新内容', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.files.set('store/log.jsonl', '第一行\n')

    await port.appendText('store/log.jsonl', '第二行\n')

    expect(adapter.files.get('store/log.jsonl')).toBe('第一行\n第二行\n')
  })
})

// ============================================================
// readText
// ============================================================

describe('readText', () => {
  it('文件存在时返回原文', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/batch.jsonl', '{"id":"b1"}\n')

    await expect(port.readText('store/batch.jsonl')).resolves.toBe('{"id":"b1"}\n')
  })

  it('文件不存在时返回 null', async () => {
    const { port } = makePort()

    await expect(port.readText('store/missing.jsonl')).resolves.toBeNull()
  })

  it('adapter.read 抛错时向上抛，不吞成空库', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/broken.jsonl', '内容')
    adapter.failRead = new Error('读取失败')

    // 吞掉 IO 错误会让索引以空库启动，去重全失效——必须让上层看到
    await expect(port.readText('store/broken.jsonl')).rejects.toThrow('读取失败')
  })

  it('adapter.exists 抛错时也按读不到处理', async () => {
    const { adapter, port } = makePort()
    adapter.failExists = new Error('exists 失败')

    await expect(port.readText('store/anything.jsonl')).resolves.toBeNull()
  })
})

// ============================================================
// listDir
// ============================================================

describe('listDir', () => {
  it('目录不存在时返回空数组', async () => {
    const { port } = makePort()

    await expect(port.listDir('store/txns')).resolves.toEqual([])
  })

  it('只返回条目名：剥掉目录前缀，且不混入更深层级', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.dirs.add('store/txns')
    adapter.dirs.add('other')
    adapter.files.set('store/2026-03.jsonl', '')
    adapter.files.set('store/txns/2026-04.jsonl', '')
    adapter.files.set('other/ignore.txt', '')

    const names = await port.listDir('store')

    expect(names.sort()).toEqual(['2026-03.jsonl', 'txns'])
  })

  it('adapter.list 抛错时向上抛，不吞成空目录', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.failList = new Error('列目录失败')

    await expect(port.listDir('store')).rejects.toThrow('列目录失败')
  })
})

// ============================================================
// mkdirp
// ============================================================

describe('mkdirp', () => {
  it('逐层创建多级目录', async () => {
    const { adapter, port } = makePort()

    await port.mkdirp('a/b/c')

    expect(adapter.mkdirCalls).toEqual(['a', 'a/b', 'a/b/c'])
    expect([...adapter.dirs].sort()).toEqual(['a', 'a/b', 'a/b/c'])
  })

  it('目录已存在时不重复创建', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('a')
    adapter.dirs.add('a/b')

    await port.mkdirp('a/b')

    expect(adapter.mkdirCalls).toEqual([])
  })

  it('空路径与 "." 直接返回，不创建任何目录', async () => {
    const { adapter, port } = makePort()

    await port.mkdirp('')
    await port.mkdirp('.')

    expect(adapter.mkdirCalls).toEqual([])
  })
})

// ============================================================
// remove
// ============================================================

describe('remove', () => {
  it('删除已存在的文件', async () => {
    const { adapter, port } = makePort()
    adapter.files.set('store/old.jsonl', '旧内容')

    await port.remove('store/old.jsonl')

    expect(adapter.files.has('store/old.jsonl')).toBe(false)
  })

  it('文件不存在时不抛错', async () => {
    const { port } = makePort()

    await expect(port.remove('store/never-existed.jsonl')).resolves.toBeUndefined()
  })
})

// ============================================================
// writeText
// ============================================================

describe('writeText', () => {
  it('写文件时自动创建缺失的父目录', async () => {
    const { adapter, port } = makePort()

    await port.writeText('store/txns/2026-03.jsonl', '{"id":"e1"}\n')

    expect(adapter.files.get('store/txns/2026-03.jsonl')).toBe('{"id":"e1"}\n')
    expect(adapter.dirs.has('store')).toBe(true)
    expect(adapter.dirs.has('store/txns')).toBe(true)
  })

  it('覆盖已有文件而不是追加', async () => {
    const { adapter, port } = makePort()
    adapter.dirs.add('store')
    adapter.files.set('store/config.json', '旧内容')

    await port.writeText('store/config.json', '新内容')

    expect(adapter.files.get('store/config.json')).toBe('新内容')
  })
})
