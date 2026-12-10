/**
 * 备份 / 恢复。
 *
 * 恢复必须认包：只有带 `manifest.json` 且 `app: "bz-bill"` 的 zip 才算备份，
 * 否则选错一个 zip 就会把包里没有的旧账本删光。
 */

import { strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { App } from 'obsidian'

import { DATA_ROOT, STORE_DIR } from '../src/platform/data-paths'
import { BACKUP_KEEP, BackupStore } from '../src/platform/obsidian-backup'

import { asDataAdapter, FakeDataAdapter } from './helpers/fake-data-adapter'

function makeStore(): { adapter: FakeDataAdapter; store: BackupStore } {
  const adapter = new FakeDataAdapter()
  const app = { vault: { adapter: asDataAdapter(adapter) } } as unknown as App
  return { adapter, store: new BackupStore(app) }
}

/** 落一份文本文件，并把它的父目录链路补进内存盘 */
function put(adapter: FakeDataAdapter, path: string, content: string): void {
  const parts = path.split('/')
  let current = ''
  for (const part of parts.slice(0, -1)) {
    current = current === '' ? part : `${current}/${part}`
    adapter.dirs.add(current)
  }
  adapter.files.set(path, content)
}

/** 落一份二进制文件（备份 create 走 readBinary） */
function putBinary(adapter: FakeDataAdapter, path: string, content: string): void {
  const parts = path.split('/')
  let current = ''
  for (const part of parts.slice(0, -1)) {
    current = current === '' ? part : `${current}/${part}`
    adapter.dirs.add(current)
  }
  adapter.binaries.set(path, strToU8(content))
}

function backupZip(
  entries: Record<string, Uint8Array>,
  manifest?: Record<string, unknown>,
): Uint8Array {
  const files: Record<string, Uint8Array> = { ...entries }
  if (manifest !== undefined) files['manifest.json'] = strToU8(JSON.stringify(manifest))
  return zipSync(files)
}

function validManifest(createdAt = '2026-12-01T00:00:00.000Z'): Record<string, unknown> {
  return { app: 'bz-bill', version: 1, createdAt, files: 1 }
}

const LEDGER = '{"id":"old"}\n'

describe('BackupStore.restore', () => {
  it('库根目录还不存在时，恢复会逐层建目录', async () => {
    const { adapter, store } = makeStore()
    const zip = backupZip({ 'txns/2026-11.jsonl': strToU8('{"id":"e1"}\n') }, validManifest())

    const result = await store.restore(STORE_DIR, zip)

    expect(result.files).toBe(1)
    expect(adapter.mkdirCalls).toEqual([...new Set([DATA_ROOT, STORE_DIR]), `${STORE_DIR}/txns`])
    const bytes = adapter.binaries.get(`${STORE_DIR}/txns/2026-11.jsonl`)
    expect(bytes === undefined ? null : new TextDecoder().decode(bytes)).toBe('{"id":"e1"}\n')
  })

  it('没有 manifest.json 的 zip 不是备份：抛错且不碰旧账本', async () => {
    const { adapter, store } = makeStore()
    put(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const zip = zipSync({ 'txns/other.jsonl': strToU8('{"id":"new"}\n') })

    await expect(store.restore(STORE_DIR, zip)).rejects.toThrow()

    expect(adapter.files.get(`${STORE_DIR}/txns/2026-11.jsonl`)).toBe(LEDGER)
    expect(adapter.files.has(`${STORE_DIR}/txns/other.jsonl`)).toBe(false)
  })

  it('manifest.app 不是 bz-bill 的 zip 不是备份：抛错且不写不删', async () => {
    const { adapter, store } = makeStore()
    put(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const zip = backupZip(
      { 'txns/other.jsonl': strToU8('{"id":"new"}\n') },
      { app: 'other-plugin', version: 1, createdAt: '2026-12-01T00:00:00.000Z', files: 1 },
    )

    await expect(store.restore(STORE_DIR, zip)).rejects.toThrow()

    expect(adapter.files.get(`${STORE_DIR}/txns/2026-11.jsonl`)).toBe(LEDGER)
    expect(adapter.files.has(`${STORE_DIR}/txns/other.jsonl`)).toBe(false)
  })

  it('manifest.version 不支持的 zip 不是备份：抛错且不写不删', async () => {
    const { adapter, store } = makeStore()
    put(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const zip = backupZip(
      { 'txns/other.jsonl': strToU8('{"id":"new"}\n') },
      { app: 'bz-bill', version: 99, createdAt: '2026-12-01T00:00:00.000Z', files: 1 },
    )

    await expect(store.restore(STORE_DIR, zip)).rejects.toThrow()

    expect(adapter.files.get(`${STORE_DIR}/txns/2026-11.jsonl`)).toBe(LEDGER)
    expect(adapter.files.has(`${STORE_DIR}/txns/other.jsonl`)).toBe(false)
  })
})

describe('BackupStore.inspect', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('返回备份包身份摘要：app、版本、时间、文件数', async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T01:02:03.000Z'))
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    putBinary(adapter, `${STORE_DIR}/rules.jsonl`, '{"id":"r1"}\n')
    const created = await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)
    const bytes = adapter.binaries.get(created.path)
    expect(bytes).toBeDefined()

    const info = await store.inspect(bytes as Uint8Array)

    expect(info).toEqual({
      app: 'bz-bill',
      version: 1,
      createdAt: '2026-12-01T01:02:03.000Z',
      files: 2,
    })
  })

  it('没有 manifest 或 app 不符时返回 null', async () => {
    const { store } = makeStore()
    expect(await store.inspect(zipSync({ 'a.jsonl': strToU8('{}') }))).toBeNull()
    expect(
      await store.inspect(
        backupZip(
          { 'a.jsonl': strToU8('{}') },
          { app: 'other-plugin', version: 1, createdAt: '2026-12-01T00:00:00.000Z', files: 1 },
        ),
      ),
    ).toBeNull()
  })

  it('bz-bill 的包但版本更新时仍返回摘要，由界面拒绝', async () => {
    const { store } = makeStore()
    const info = await store.inspect(
      backupZip(
        { 'a.jsonl': strToU8('{}') },
        { app: 'bz-bill', version: 99, createdAt: '2026-12-01T00:00:00.000Z', files: 1 },
      ),
    )

    expect(info).toEqual({
      app: 'bz-bill',
      version: 99,
      createdAt: '2026-12-01T00:00:00.000Z',
      files: 1,
    })
  })
})

// ============================================================
// 备份身份与账本 manifest 分家（P1）
//
// 旧实现把备份身份写在 `manifest.json`：create 时覆盖掉账本自己的 manifest.json，
// restore 时又把它当身份跳过，并把根目录旧 manifest.json 删掉。结果是恢复后
// 账本 schema 标记消失、降级恢复不提示、reset() 的「盘上账本比我新」形同虚设。
// 身份改用独立文件名 `bz-backup.json`，账本 manifest.json 正常进出备份。
// ============================================================

describe('备份身份与账本 manifest 分家', () => {
  const LEDGER_MANIFEST = '{"app":"bz-bill","schema":7,"updatedAt":123}\n'

  function decode(bytes: Uint8Array | undefined): string {
    return bytes === undefined ? '' : new TextDecoder().decode(bytes)
  }

  it('create：账本 manifest.json 原样进备份，身份另存 bz-backup.json', async () => {
    const { adapter, store } = makeStore()
    putBinary(adapter, `${STORE_DIR}/manifest.json`, LEDGER_MANIFEST)
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)

    const created = await store.create(STORE_DIR, `${DATA_ROOT}/backup`)
    const entries = unzipSync(adapter.binaries.get(created.path) as Uint8Array)

    // 账本 manifest 不能被备份身份顶掉
    expect(decode(entries['manifest.json'] as Uint8Array | undefined)).toBe(LEDGER_MANIFEST)
    // 身份有自己的名字，app / version 仍要能认包
    const identity = JSON.parse(decode(entries['bz-backup.json'] as Uint8Array | undefined)) as {
      app?: unknown
      version?: unknown
    }
    expect(identity.app).toBe('bz-bill')
    expect(identity.version).toBe(1)
    // 账本文件数照旧不含身份文件
    expect(created.files).toBe(2)
  })

  it('restore：账本 manifest.json 还在，身份文件不会落进账本', async () => {
    const { adapter, store } = makeStore()
    putBinary(adapter, `${STORE_DIR}/manifest.json`, LEDGER_MANIFEST)
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const created = await store.create(STORE_DIR, `${DATA_ROOT}/backup`)
    const zip = adapter.binaries.get(created.path) as Uint8Array

    // 模拟换一台机器 / 另一个账本目录：盘上原来的文件都不在了
    adapter.binaries.clear()
    await store.restore(STORE_DIR, zip)

    expect(decode(adapter.binaries.get(`${STORE_DIR}/manifest.json`))).toBe(LEDGER_MANIFEST)
    expect(adapter.binaries.has(`${STORE_DIR}/bz-backup.json`)).toBe(false)
  })

  it('旧版备份包（身份仍在 manifest.json）照常能恢复，身份不被当成账本 manifest 写回', async () => {
    const { adapter, store } = makeStore()
    const zip = backupZip(
      { 'txns/2026-11.jsonl': strToU8('{"id":"legacy"}\n') },
      validManifest(),
    )

    const result = await store.restore(STORE_DIR, zip)

    expect(result.files).toBe(1)
    expect(decode(adapter.binaries.get(`${STORE_DIR}/txns/2026-11.jsonl`))).toBe(
      '{"id":"legacy"}\n',
    )
    expect(adapter.binaries.has(`${STORE_DIR}/manifest.json`)).toBe(false)
  })
})

describe('BackupStore.restore 自动留底', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('覆盖前先把当前账本打包到 backup/，恢复后还能找回旧账', async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T00:00:00.000Z'))
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const zip = backupZip(
      { 'txns/2026-12.jsonl': strToU8('{"id":"new"}\n') },
      validManifest('2026-12-01T00:00:00.000Z'),
    )

    await store.restore(STORE_DIR, zip)

    const backups = [...adapter.binaries.keys()].filter((path) =>
      path.startsWith(`${STORE_DIR}/backup/`),
    )
    expect(backups).toHaveLength(1)
    const entries = unzipSync(adapter.binaries.get(backups[0] as string) as Uint8Array)
    expect(Object.keys(entries)).toContain('txns/2026-11.jsonl')
    expect(new TextDecoder().decode(entries['txns/2026-11.jsonl'] as Uint8Array)).toBe(LEDGER)
  })

  it('当前账本为空时恢复不生成空备份', async () => {
    const { adapter, store } = makeStore()
    const zip = backupZip(
      { 'txns/2026-12.jsonl': strToU8('{"id":"new"}\n') },
      validManifest(),
    )

    await store.restore(STORE_DIR, zip)

    expect([...adapter.binaries.keys()].some((path) => path.startsWith(`${STORE_DIR}/backup/`))).toBe(
      false,
    )
  })
})

describe('BackupStore.create 不备份自己', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('连续备份两次，第二份不会把 backup/ 里的旧包打进去', async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'))
    const first = await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)
    vi.setSystemTime(new Date('2026-12-01T00:00:05.000Z'))
    const second = await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)

    const entries = Object.keys(
      unzipSync(adapter.binaries.get(second.path) as Uint8Array),
    )
    expect(entries.some((entry) => entry.startsWith('backup/'))).toBe(false)
    expect(entries).toContain('txns/2026-11.jsonl')
    expect(first.path).not.toBe(second.path)
  })

  it('inbox/已导入 不进备份，待导入的文件照常进', async () => {
    const { adapter, store } = makeStore()
    putBinary(adapter, `${STORE_DIR}/inbox/已导入/old.csv`, 'a,b')
    putBinary(adapter, `${STORE_DIR}/inbox/new.csv`, 'c,d')
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)

    const created = await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)

    const entries = Object.keys(unzipSync(adapter.binaries.get(created.path) as Uint8Array))
    expect(entries).not.toContain('inbox/已导入/old.csv')
    expect(entries).toContain('inbox/new.csv')
  })

  it('备份文件名精确到秒', async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T01:02:03.000Z'))
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)

    const created = await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)

    expect(created.path).toBe(`${DATA_ROOT}/backup/bz-bill-20261201010203.zip`)
  })

  it(`只保留最近 ${BACKUP_KEEP} 份备份，删旧不删新`, async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const start = Date.parse('2026-12-01T00:00:00.000Z')
    const paths: string[] = []
    for (let i = 0; i < BACKUP_KEEP + 3; i += 1) {
      vi.setSystemTime(new Date(start + i * 1000))
      paths.push((await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)).path)
    }

    const remaining = [...adapter.binaries.keys()].filter((path) =>
      path.startsWith(`${DATA_ROOT}/backup/`),
    )
    expect(remaining).toHaveLength(BACKUP_KEEP)
    expect(remaining).not.toContain(paths[0])
    expect(remaining).not.toContain(paths[2])
    expect(remaining).toContain(paths[BACKUP_KEEP + 2])
  })

  it('旧版 12 位时间戳的备份也参与保留策略', async () => {
    const { adapter, store } = makeStore()
    vi.useFakeTimers()
    putBinary(adapter, `${STORE_DIR}/txns/2026-11.jsonl`, LEDGER)
    const legacy = `${DATA_ROOT}/backup/bz-bill-202611300000.zip`
    putBinary(adapter, legacy, 'old backup')
    const start = Date.parse('2026-12-01T00:00:00.000Z')
    for (let i = 0; i < BACKUP_KEEP; i += 1) {
      vi.setSystemTime(new Date(start + i * 1000))
      await store.create(DATA_ROOT, `${DATA_ROOT}/backup`)
    }

    expect(adapter.binaries.has(legacy)).toBe(false)
    const remaining = [...adapter.binaries.keys()].filter((path) =>
      path.startsWith(`${DATA_ROOT}/backup/`),
    )
    expect(remaining).toHaveLength(BACKUP_KEEP)
  })
})
