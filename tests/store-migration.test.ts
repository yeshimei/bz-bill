/**
 * 旧账本目录迁移。
 *
 * 旧版把账本写在插件目录（`.obsidian/...`），新版放库根 `bz-bill/storage`。
 * 这里用内存 DataAdapter 覆盖：整棵搬过去、旧目录清掉、失败可重试、
 * 完成标记防止被同步工具复活的旧目录再次覆盖新账本。
 */

import { describe, expect, it } from 'vitest'

import { migrateLegacyStore } from '../src/platform/store-migration'

import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

const OLD = '.obsidian/plugins/bz-bill/store'
const NEW = 'bz-bill'
const MARKER = 'bz-bill/.layout-v1'

function put(adapter: FakeDataAdapter, path: string, content: string): void {
  const segments = path.split('/').slice(0, -1)
  let current = ''
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment
    adapter.dirs.add(current)
  }
  adapter.files.set(path, content)
}

function makeAdapter(): FakeDataAdapter {
  return new FakeDataAdapter()
}

describe('migrateLegacyStore', () => {
  it('把旧账本整棵搬到库根，清掉旧目录并返回文件数', async () => {
    const adapter = makeAdapter()
    put(adapter, `${OLD}/txns/2026-11.jsonl`, '{"id":"e1"}\n')
    put(adapter, `${OLD}/raw/b1.jsonl`, '{"row":1}\n')
    put(adapter, `${OLD}/index/fingerprints.txt`, 'fp1\n')

    const moved = await migrateLegacyStore(asDataAdapter(adapter), '.obsidian')

    expect(moved).toBe(3)
    expect(adapter.files.get(`${NEW}/txns/2026-11.jsonl`)).toBe('{"id":"e1"}\n')
    expect(adapter.files.get(`${NEW}/raw/b1.jsonl`)).toBe('{"row":1}\n')
    expect(adapter.files.get(`${NEW}/index/fingerprints.txt`)).toBe('fp1\n')
    expect([...adapter.files.keys()].some((path) => path.startsWith(`${OLD}/`))).toBe(false)
    expect(adapter.dirs.has(OLD)).toBe(false)
    expect(adapter.files.has(MARKER)).toBe(true)
  })

  it('旧目录不存在时不动任何账本，仍落完成标记', async () => {
    const adapter = makeAdapter()

    const moved = await migrateLegacyStore(asDataAdapter(adapter), '.obsidian')

    expect(moved).toBe(0)
    expect([...adapter.files.keys()].filter((path) => path.startsWith(`${NEW}/`) && path !== MARKER)).toEqual([])
    expect(adapter.files.has(MARKER)).toBe(true)
  })

  it('已有完成标记时，被同步工具复活的旧目录不再覆盖新账本', async () => {
    const adapter = makeAdapter()
    put(adapter, MARKER, '1')
    put(adapter, `${NEW}/txns/2026-12.jsonl`, '{"id":"new"}\n')
    put(adapter, `${OLD}/txns/2026-11.jsonl`, '{"id":"old"}\n')

    const moved = await migrateLegacyStore(asDataAdapter(adapter), '.obsidian')

    expect(moved).toBe(0)
    expect(adapter.files.get(`${NEW}/txns/2026-12.jsonl`)).toBe('{"id":"new"}\n')
    expect(adapter.files.has(`${NEW}/txns/2026-11.jsonl`)).toBe(false)
    expect(adapter.files.has(`${OLD}/txns/2026-11.jsonl`)).toBe(true)
  })
})
