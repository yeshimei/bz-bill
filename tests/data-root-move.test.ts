/** 数据目录搬迁：先出纯清单，再按清单复制、校验、删旧。 */
import { describe, expect, it, vi } from 'vitest'
import {
  planRootMove,
  moveRoot,
  relocateRoot,
  classifyResidual,
  type VaultAdapterLike,
} from '../src/platform/data-root-move'

describe('数据目录搬迁清单', () => {
  it('把旧根下的文件一对一映射到新根', () => {
    const plan = planRootMove(
      ['bz-bill/storage/a.jsonl', 'bz-bill/inbox/x.csv', 'bz-bill/backup/b.zip'],
      'bz-bill',
      '账单',
    )
    expect(plan.ok).toBe(true)
    expect(plan.moves).toEqual([
      { from: 'bz-bill/storage/a.jsonl', to: '账单/storage/a.jsonl' },
      { from: 'bz-bill/inbox/x.csv', to: '账单/inbox/x.csv' },
      { from: 'bz-bill/backup/b.zip', to: '账单/backup/b.zip' },
    ])
  })

  it('库根、同目录、父子目录都不许迁', () => {
    for (const [from, to] of ([
      ['/', '账单'],
      ['bz-bill', 'bz-bill'],
      ['bz-bill', 'bz-bill/inbox'],
      ['bz-bill/storage', 'bz-bill'],
    ] as const)) {
      const plan = planRootMove(['bz-bill/storage/a.jsonl'], from, to)
      expect(plan.ok).toBe(false)
      expect(plan.moves).toEqual([])
    }
  })

  it('不属于旧根的文件不进清单', () => {
    const plan = planRootMove(['别的目录/a.jsonl'], 'bz-bill', '账单')
    expect(plan.ok).toBe(true)
    expect(plan.moves).toEqual([])
  })
})

describe('残留识别', () => {
  const targets = ['账单/storage/a.jsonl', '账单/inbox/x.csv']

  it('空目录算空', () => {
    expect(classifyResidual([], targets)).toBe('empty')
  })

  it('现有文件全是计划目标 → 上次中断的半份残留', () => {
    expect(classifyResidual(['账单/storage/a.jsonl'], targets)).toBe('residual')
  })

  it('有计划外文件 → 用户自己的数据，不能清', () => {
    expect(classifyResidual(['账单/notes.md'], targets)).toBe('foreign')
  })

  it('残留混进一个计划外文件仍判外来', () => {
    expect(classifyResidual(['账单/storage/a.jsonl', '账单/notes.md'], targets)).toBe('foreign')
  })
})

/** 内存版 adapter：只实现搬迁用到的那几个方法 */
function fakeAdapter(files: Record<string, string>): VaultAdapterLike & { files: Map<string, string> } {
  const map = new Map(Object.entries(files))
  return {
    files: map,
    async exists(path: string) {
      return map.has(path) || [...map.keys()].some((k) => k.startsWith(`${path}/`))
    },
    async list(path: string) {
      const prefix = `${path}/`
      const files: string[] = []
      const folders: string[] = []
      for (const key of map.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        if (rest.includes('/')) {
          const folder = `${path}/${rest.split('/')[0]}`
          if (!folders.includes(folder)) folders.push(folder)
        } else {
          files.push(key)
        }
      }
      return { files, folders }
    },
    async readBinary(path: string) {
      const text = map.get(path)
      if (text === undefined) throw new Error(`missing ${path}`)
      return new TextEncoder().encode(text).buffer
    },
    async writeBinary(path: string, data: ArrayBuffer) {
      map.set(path, new TextDecoder().decode(data))
    },
    async mkdir(path: string) {
      void path
    },
    async rmdir(path: string, recursive: boolean) {
      if (!recursive) throw new Error('need recursive')
      for (const key of [...map.keys()]) if (key === path || key.startsWith(`${path}/`)) map.delete(key)
    },
  }
}

describe('数据目录搬迁执行', () => {
  const seed = {
    'bz-bill/storage/a.jsonl': '{"amount":100}',
    'bz-bill/storage/raw/b.jsonl': '{"amount":200}',
    'bz-bill/inbox/x.csv': 'a,b\n1,2',
    'bz-bill/backup/z.txt': 'old backup',
    'notes.md': '别动我',
  }

  it('复制后逐字节校验，通过才删旧目录', async () => {
    const adapter = fakeAdapter(seed)
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(4)
    expect(adapter.files.get('账单/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/storage/raw/b.jsonl')).toBe('{"amount":200}')
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(false)
    expect(adapter.files.get('notes.md')).toBe('别动我')
  })

  it('目标目录有计划外文件时直接拒绝，旧数据与外来文件一个字节都不动', async () => {
    const adapter = fakeAdapter({ ...seed, '账单/notes.md': '用户自己的笔记' })
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(false)
    expect(adapter.files.get('bz-bill/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/notes.md')).toBe('用户自己的笔记')
  })

  it('上次中断留下的半份副本被识别为残留，清掉后可恢复迁移', async () => {
    const adapter = fakeAdapter({ ...seed, '账单/storage/a.jsonl': '半份旧副本' })
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(4)
    expect(adapter.files.get('账单/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/storage/raw/b.jsonl')).toBe('{"amount":200}')
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(false)
  })

  it('复制出错时清掉半份副本，并保留旧目录', async () => {
    const adapter = fakeAdapter(seed)
    const write = adapter.writeBinary.bind(adapter)
    let calls = 0
    adapter.writeBinary = async (path, data) => {
      if (++calls === 2) throw new Error('disk full')
      return write(path, data)
    }
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = await moveRoot(adapter, 'bz-bill', '账单', () => undefined)
    expect(result.ok).toBe(false)
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(true)
    expect([...adapter.files.keys()].some((k) => k.startsWith('账单/'))).toBe(false)
  })
})

describe('数据目录迁移：先落盘指针，再删旧目录', () => {
  const seed = {
    'bz-bill/storage/a.jsonl': '{"amount":100}',
    'bz-bill/inbox/x.csv': 'a,b\n1,2',
    'notes.md': '别动我',
  }

  it('saveSettings 抛错时回滚指针，旧目录与旧数据原样保留', async () => {
    const adapter = fakeAdapter(seed)
    let pointer = 'bz-bill'
    let repoDir = 'bz-bill'
    const events: string[] = []

    const result = await relocateRoot(
      adapter,
      'bz-bill',
      '账单',
      {
        backup: async () => {
          events.push('backup')
        },
        persist: async () => {
          events.push('persist')
          pointer = '账单'
          throw new Error('data.json 被占用')
        },
        rollback: () => {
          events.push('rollback')
          pointer = 'bz-bill'
        },
        afterPersist: () => {
          events.push('afterPersist')
          repoDir = '账单'
        },
      },
      () => undefined,
    )

    expect(result.ok).toBe(false)
    expect(pointer).toBe('bz-bill')
    /* repo 没被指到空目录：指针落盘失败时不重建 repo，旧目录也还在 */
    expect(repoDir).toBe('bz-bill')
    expect(adapter.files.get('bz-bill/storage/a.jsonl')).toBe('{"amount":100}')
    expect(events).toEqual(['backup', 'persist', 'rollback'])
    expect(result.message).toContain('data.json 被占用')
  })

  it('成功路径按「备份 → 复制 → 落盘 → 重建 → 删旧」执行', async () => {
    const adapter = fakeAdapter(seed)
    const events: string[] = []
    let oldExistsWhenPersisted = false
    let copiedWhenPersisted = false
    let repoDir = 'bz-bill'

    const result = await relocateRoot(
      adapter,
      'bz-bill',
      '账单',
      {
        backup: async () => {
          events.push('backup')
        },
        persist: async () => {
          events.push('persist')
          /* 指针落盘这一刻，副本已经写完、旧目录必须还没删 */
          oldExistsWhenPersisted = adapter.files.has('bz-bill/storage/a.jsonl')
          copiedWhenPersisted = adapter.files.has('账单/storage/a.jsonl')
        },
        afterPersist: () => {
          events.push('afterPersist')
          repoDir = '账单'
        },
      },
      () => undefined,
    )

    expect(result.ok).toBe(true)
    expect(result.moved).toBe(2)
    expect(events).toEqual(['backup', 'persist', 'afterPersist'])
    expect(oldExistsWhenPersisted).toBe(true)
    expect(copiedWhenPersisted).toBe(true)
    expect(repoDir).toBe('账单')
    expect(adapter.files.get('账单/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.has('bz-bill/storage/a.jsonl')).toBe(false)
    expect(adapter.files.get('notes.md')).toBe('别动我')
  })

  it('迁移前备份失败就中止，旧目录与新目录都不动', async () => {
    const adapter = fakeAdapter(seed)
    const result = await relocateRoot(
      adapter,
      'bz-bill',
      '账单',
      {
        backup: async () => {
          throw new Error('disk full')
        },
        persist: async () => {
          throw new Error('不该走到落盘')
        },
      },
      () => undefined,
    )

    expect(result.ok).toBe(false)
    expect(result.message).toContain('disk full')
    expect(adapter.files.get('bz-bill/storage/a.jsonl')).toBe('{"amount":100}')
    expect([...adapter.files.keys()].some((key) => key.startsWith('账单/'))).toBe(false)
  })

  it('目标目录有计划外文件时在备份前就拒绝', async () => {
    const adapter = fakeAdapter({ ...seed, '账单/notes.md': '用户自己的笔记' })
    let backedUp = false
    const result = await relocateRoot(
      adapter,
      'bz-bill',
      '账单',
      {
        backup: async () => {
          backedUp = true
        },
        persist: async () => undefined,
      },
      () => undefined,
    )

    expect(result.ok).toBe(false)
    expect(backedUp).toBe(false)
    expect(adapter.files.get('bz-bill/storage/a.jsonl')).toBe('{"amount":100}')
    expect(adapter.files.get('账单/notes.md')).toBe('用户自己的笔记')
  })
})
