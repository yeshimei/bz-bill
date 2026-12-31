import { beforeEach, describe, expect, it } from 'vitest'

import {
  CHANGELOG_CACHE_KEY,
  _resetChangelogForTests,
  _setChangelogHttpForTests,
  _setChangelogStorageForTests,
  announcementExpired,
  changelogStatus,
  currentAnnouncement,
  currentChangelog,
  currentQqGroupNumber,
  parseAnnouncement,
  parseBillChangelog,
  parseRemoteExtras,
  pickReleaseFor,
  refreshChangelog,
  releaseEntryCount,
} from '../src/data/changelog'
import { _resetRemoteSourceForTests } from '../src/license/remote-source'

/* ============================================================
 * 在线更新日志（tests/changelog.test.ts）
 *
 * 日志和 bz / bz Reader 共用 bz 主仓的 docs/bzr-data.json，本插件只读自己的
 * `billChangelog` 那一段。这一份钉住三件事：
 *   1. 远端内容不可信——坏条目丢掉，但不许把整份判成「空日志」；
 *   2. 主仓还没有这个字段时**不缓存**，下次启动接着试；
 *   3. 只有拿到合法内容才写 24 小时时间戳。
 * ============================================================ */

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v))
  }
}

const ENTRY = {
  domain: { zh: '记账', en: 'Bookkeeping' },
  text: { zh: '记一笔时可以只填金额。', en: 'You can enter just the amount.' },
}

const DOC = {
  version: 1,
  updatedAt: '2026-11-29',
  changelog: [{ version: '1.7.3', added: [ENTRY] }],
  billChangelog: [
    { version: '0.0.2', date: '2026-11-29', added: [ENTRY], fixed: [ENTRY] },
    { version: '0.0.1', date: '2026-11-20', added: [ENTRY] },
  ],
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  _resetChangelogForTests()
  _setChangelogStorageForTests(storage)
  _resetRemoteSourceForTests()
})

describe('解析远端内容', () => {
  it('只读 billChangelog，不碰别人的日志', () => {
    const list = parseBillChangelog(JSON.stringify(DOC))
    expect(list?.map((r) => r.version)).toEqual(['0.0.2', '0.0.1'])
    const first = list?.[0]
    expect(first === undefined ? -1 : releaseEntryCount(first)).toBe(2)
  })

  it('没有 billChangelog 字段 → 不可用（不是空日志）', () => {
    const doc = { version: 1, changelog: [{ version: '1.7.3', added: [ENTRY] }] }
    expect(parseBillChangelog(JSON.stringify(doc))).toBeNull()
  })

  it('显式空数组合法：真的还没有内容', () => {
    expect(parseBillChangelog(JSON.stringify({ billChangelog: [] }))).toEqual([])
  })

  it('单条坏只丢那一条，整份仍然可用', () => {
    const doc = {
      billChangelog: [
        { version: '0.0.3', added: [ENTRY] },
        { version: 42, added: [ENTRY] },
        { version: '0.0.2', added: [{ domain: { zh: '缺英文' }, text: ENTRY.text }] },
        { version: '0.0.1', added: [] },
      ],
    }
    expect(parseBillChangelog(JSON.stringify(doc))?.map((r) => r.version)).toEqual(['0.0.3'])
  })

  it('有条目却全坏 → 不可用，别把名单清空', () => {
    expect(parseBillChangelog(JSON.stringify({ billChangelog: [{ version: '' }] }))).toBeNull()
  })

  it('坏 JSON / 非对象 → 不可用', () => {
    expect(parseBillChangelog('{oops')).toBeNull()
    expect(parseBillChangelog('[]')).toBeNull()
  })

  it('QQ 频道链接过白名单，乱填的域名不落地', () => {
    const doc = {
      billChangelog: [
        {
          version: '0.0.2',
          added: [
            { ...ENTRY, qq: 'https://evil.example.com/x' },
            { ...ENTRY, qq: 'https://pd.qq.com/s/abc' },
          ],
        },
      ],
    }
    const list = parseBillChangelog(JSON.stringify(doc))
    expect(list?.[0]?.added?.[0]?.qq).toBeUndefined()
    expect(list?.[0]?.added?.[1]?.qq).toBe('https://pd.qq.com/s/abc')
  })
})

describe('取某一版', () => {
  it('版本号忽略大小写与 v 前缀', () => {
    const list = parseBillChangelog(JSON.stringify(DOC)) ?? []
    expect(pickReleaseFor(list, 'v0.0.1')?.version).toBe('0.0.1')
    expect(pickReleaseFor(list, '0.9.9')).toBeNull()
  })
})

describe('缓存口径', () => {
  it('拿到合法内容才写缓存：24 小时内不再发请求', async () => {
    let calls = 0
    _setChangelogHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })

    expect(await refreshChangelog()).toBe(true)
    expect(calls).toBe(1)
    expect(changelogStatus()).toBe('ready')
    expect(storage.getItem(CHANGELOG_CACHE_KEY)).toBeTruthy()

    /* 换一次会话（只清内存，存储留着）：应直接吃缓存，一个请求都不发 */
    _resetChangelogForTests()
    _setChangelogStorageForTests(storage)
    _resetRemoteSourceForTests()
    _setChangelogHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })
    expect(await refreshChangelog()).toBe(false)
    expect(calls).toBe(1)
    expect(currentChangelog()).toHaveLength(2)
  })

  it('没拉到就不写时间戳：下次启动还会再试', async () => {
    _setChangelogHttpForTests(async () => null)
    expect(await refreshChangelog()).toBe(false)
    expect(changelogStatus()).toBe('failed')
    expect(storage.getItem(CHANGELOG_CACHE_KEY)).toBeNull()

    _resetChangelogForTests()
    _setChangelogStorageForTests(storage)
    _resetRemoteSourceForTests()
    let calls = 0
    _setChangelogHttpForTests(async () => {
      calls += 1
      return JSON.stringify(DOC)
    })
    expect(await refreshChangelog()).toBe(true)
    expect(calls).toBe(1)
  })

  it('主仓还没有 billChangelog：一次都不缓存，回退「没拉到」', async () => {
    _setChangelogHttpForTests(async () => JSON.stringify({ version: 1, updatedAt: '2026-11-29' }))
    expect(await refreshChangelog()).toBe(false)
    expect(storage.getItem(CHANGELOG_CACHE_KEY)).toBeNull()
  })

  it('远端坏数据不覆盖已有好缓存', async () => {
    _setChangelogHttpForTests(async () => JSON.stringify(DOC))
    expect(await refreshChangelog()).toBe(true)

    _setChangelogHttpForTests(async () => '{oops')
    _resetRemoteSourceForTests()
    expect(await refreshChangelog({ force: true })).toBe(false)
    expect(currentChangelog()).toHaveLength(2)
  })
})

describe('群号与公告', () => {
  it('群号只认 5–12 位数字，别的一律留空', () => {
    expect(parseRemoteExtras({ links: { qqGroup: '123456' } }).qqGroup).toBe('123456')
    expect(parseRemoteExtras({ links: { qqGroup: '1130883117' } }).qqGroup).toBe('1130883117')
    expect(parseRemoteExtras({ links: { qqGroup: 'abc' } }).qqGroup).toBe('')
    expect(parseRemoteExtras({ links: { qqGroup: '1234' } }).qqGroup).toBe('')
    expect(parseRemoteExtras({ links: { qqGroup: 123456 } }).qqGroup).toBe('')
  })

  it('公告标题和摘要可选；缺的一侧归一为空串，老公告不受影响', () => {
    const a = parseAnnouncement({
      id: 'x',
      title: { zh: '标题', en: 'Title' },
      summary: { zh: '只有中文' },
      blocks: [{ type: 'text', text: { zh: '你好', en: 'Hi' } }],
    })
    expect(a?.title).toEqual({ zh: '标题', en: 'Title' })
    expect(a?.summary).toEqual({ zh: '只有中文', en: '' })

    const old = parseAnnouncement({
      id: 'old',
      blocks: [{ type: 'text', text: { zh: '老公告', en: 'Old' } }],
    })
    expect(old?.title).toBeUndefined()
    expect(old?.summary).toBeUndefined()
    expect(old?.blocks).toHaveLength(1)
  })

  it('公告坏块丢掉、好块保留；非 https 的媒体与跳转不收', () => {
    const a = parseAnnouncement({
      id: 'x',
      until: '2026-12-31',
      blocks: [
        { type: 'text', text: { zh: '你好', en: 'Hi' } },
        { type: 'image', src: 'http://insecure.example/x.png' },
        { type: 'link', text: { zh: '看', en: 'See' }, href: 'https://example.com/a' },
        { type: 'video', href: 'https://example.com/v' },
        { type: 'video', href: 'javascript:alert(1)' },
      ],
    })
    expect(a?.blocks.map((b) => b.type)).toEqual(['text', 'link', 'video'])
  })

  it('截止日当天仍显示，次日过期', () => {
    const a = parseAnnouncement({
      id: 'x',
      until: '2026-12-31',
      blocks: [{ type: 'text', text: { zh: 'a', en: 'b' } }],
    })
    if (!a) throw new Error('公告应可用')
    expect(announcementExpired(a, new Date(2026, 11, 31, 23, 59))).toBe(false)
    expect(announcementExpired(a, new Date(2027, 0, 1, 0, 0))).toBe(true)
  })

  it('线上群号优先；没拉到用内置号', async () => {
    expect(currentQqGroupNumber()).toBe('1130883117')
    _setChangelogHttpForTests(async () =>
      JSON.stringify({ ...DOC, links: { qqGroup: '99887766' } }),
    )
    expect(await refreshChangelog()).toBe(true)
    expect(currentQqGroupNumber()).toBe('99887766')
  })

  it('公告随数据进缓存，重载后还能读到；过期的不返回', async () => {
    _setChangelogHttpForTests(async () =>
      JSON.stringify({
        ...DOC,
        announcement: {
          id: 'a1',
          until: '2099-12-31',
          blocks: [{ type: 'text', text: { zh: '公告', en: 'Notice' } }],
        },
      }),
    )
    expect(await refreshChangelog()).toBe(true)
    expect(currentAnnouncement()?.id).toBe('a1')
    expect(currentAnnouncement(new Date(2100, 0, 1))).toBeNull()

    _resetChangelogForTests()
    _resetRemoteSourceForTests()
    expect(currentAnnouncement()?.id).toBe('a1')
  })

  it('公告级别与可关闭标记按白名单透传；视频块只收 https', () => {
    const a = parseAnnouncement({
      id: 'x',
      severity: 'error',
      dismissible: false,
      blocks: [
        { type: 'video', href: 'https://example.com/v.mp4' },
        { type: 'video', href: 'qq-group:123456' },
        { type: 'video', href: 'weixin://open' },
      ],
    })
    expect(a?.severity).toBe('error')
    expect(a?.dismissible).toBe(false)
    expect(a?.blocks).toEqual([{ type: 'video', href: 'https://example.com/v.mp4' }])

    // 合法块一条都没有 → 整条作废；非法 severity / dismissible 不透传
    const b = parseAnnouncement({ id: 'y', severity: 'fatal', dismissible: 'no', blocks: [] })
    expect(b).toBeNull()
  })
})
