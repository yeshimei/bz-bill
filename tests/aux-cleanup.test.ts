/**
 * 附属数据清理：AI 缓存 / 对话记录 / 附件原图的删除接缝。
 *
 * 删不掉不抛错，由返回值报上来；目标本来就不存在算已清掉。
 */

import { describe, expect, it } from 'vitest'

import type { DataAdapter } from 'obsidian'

import { removeAuxDir, removeAuxFile } from '../src/platform/aux-cleanup'

import { FakeDataAdapter, asDataAdapter } from './helpers/fake-data-adapter'

function adapterWith(files: Record<string, string>): FakeDataAdapter {
  const adapter = new FakeDataAdapter()
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split('/')
    for (let end = 1; end < parts.length; end += 1) {
      adapter.dirs.add(parts.slice(0, end).join('/'))
    }
    adapter.files.set(path, content)
  }
  return adapter
}

describe('removeAuxFile', () => {
  it('存在的缓存文件被删掉，返回 true', async () => {
    const adapter = adapterWith({ 'bz-bill/ai-cache.jsonl': '{"v":3}' })

    const ok = await removeAuxFile(asDataAdapter(adapter), 'bz-bill/ai-cache.jsonl')

    expect(ok).toBe(true)
    expect(adapter.files.has('bz-bill/ai-cache.jsonl')).toBe(false)
  })

  it('文件本来就不存在，也算清掉', async () => {
    const adapter = new FakeDataAdapter()
    expect(await removeAuxFile(asDataAdapter(adapter), 'bz-bill/ai-cache.jsonl')).toBe(true)
  })

  it('删除失败返回 false，不抛错', async () => {
    const adapter = adapterWith({ 'bz-bill/ai-cache.jsonl': '{"v":3}' })
    adapter.remove = async () => {
      throw new Error('文件被占用')
    }

    const ok = await removeAuxFile(asDataAdapter(adapter), 'bz-bill/ai-cache.jsonl')

    expect(ok).toBe(false)
    expect(adapter.files.has('bz-bill/ai-cache.jsonl')).toBe(true)
  })
})

describe('removeAuxDir', () => {
  it('递归删掉附件目录及其原图', async () => {
    const adapter = adapterWith({
      'bz-bill/attachments/2026-03/abc.png': 'bin',
      'bz-bill/attachments/2026-04/def.jpg': 'bin',
    })

    const ok = await removeAuxDir(asDataAdapter(adapter), 'bz-bill/attachments')

    expect(ok).toBe(true)
    expect([...adapter.files.keys()].some((key) => key.startsWith('bz-bill/attachments/'))).toBe(false)
  })

  it('目录本来就不存在，也算清掉', async () => {
    const adapter = new FakeDataAdapter()
    expect(await removeAuxDir(asDataAdapter(adapter), 'bz-bill/attachments')).toBe(true)
  })

  it('递归删除失败返回 false，不抛错', async () => {
    const adapter = adapterWith({ 'bz-bill/attachments/2026-03/abc.png': 'bin' })
    adapter.rmdir = async () => {
      throw new Error('目录被占用')
    }

    const ok = await removeAuxDir(asDataAdapter(adapter), 'bz-bill/attachments')

    expect(ok).toBe(false)
    expect(adapter.files.has('bz-bill/attachments/2026-03/abc.png')).toBe(true)
  })
})
