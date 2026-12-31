// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { FakeDataAdapter, asDataAdapter } from './helpers/fake-data-adapter'
import {
  ANNOUNCEMENT_SEEN_FILE,
  ANNOUNCEMENT_SEEN_LIMIT,
  announcementSeenPath,
  hasAnnouncementBeenSeen,
  loadAnnouncementSeenIds,
  markAnnouncementSeen,
} from '../src/data/announcement-seen'

/* ============================================================
 * 六插件共用已读记录（spec 8.3）：内存假 adapter 驱动纯逻辑。
 * 文件不存在 / 读失败 / 坏 JSON / ids 不是数组 → 当空；写失败不拦。
 * ============================================================ */

const CONFIG_DIR = '.obsidian'

function makeAdapter(): FakeDataAdapter {
  const adapter = new FakeDataAdapter()
  // FakeDataAdapter.write 要求父目录已存在
  void adapter.mkdir(CONFIG_DIR)
  return adapter
}

describe('共用公告已读记录', () => {
  it('文件不存在时当空数组', async () => {
    const adapter = makeAdapter()
    await expect(loadAnnouncementSeenIds(asDataAdapter(adapter), CONFIG_DIR)).resolves.toEqual([])
  })

  it('坏 JSON / ids 不是数组 / 读失败都当空数组', async () => {
    const badJson = makeAdapter()
    await badJson.write(announcementSeenPath(CONFIG_DIR), '{oops')
    await expect(loadAnnouncementSeenIds(asDataAdapter(badJson), CONFIG_DIR)).resolves.toEqual([])

    const notArray = makeAdapter()
    await notArray.write(announcementSeenPath(CONFIG_DIR), JSON.stringify({ ids: 'nope' }))
    await expect(loadAnnouncementSeenIds(asDataAdapter(notArray), CONFIG_DIR)).resolves.toEqual([])

    const failing = new FakeDataAdapter()
    failing.failRead = new Error('disk gone')
    await expect(loadAnnouncementSeenIds(asDataAdapter(failing), CONFIG_DIR)).resolves.toEqual([])
  })

  it('加载时去重、去掉空串', async () => {
    const adapter = makeAdapter()
    await adapter.write(
      announcementSeenPath(CONFIG_DIR),
      JSON.stringify({ ids: ['a', 'a', 'b', '  ', 'c'] }),
    )
    await expect(loadAnnouncementSeenIds(asDataAdapter(adapter), CONFIG_DIR)).resolves.toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('判已读：共享列表命中或本插件兜底 id 命中都算已读', async () => {
    const adapter = makeAdapter()
    await adapter.write(announcementSeenPath(CONFIG_DIR), JSON.stringify({ ids: ['seen-1'] }))
    // 共享列表命中
    await expect(
      hasAnnouncementBeenSeen(asDataAdapter(adapter), CONFIG_DIR, 'seen-1', ''),
    ).resolves.toBe(true)
    // 兜底 announcementSeenId 等于当前公告 id 也算已读
    await expect(
      hasAnnouncementBeenSeen(asDataAdapter(adapter), CONFIG_DIR, 'seen-1', 'seen-1'),
    ).resolves.toBe(true)
    // 兜底是别的 id、共享也没命中 → 未读
    await expect(
      hasAnnouncementBeenSeen(asDataAdapter(adapter), CONFIG_DIR, 'other', 'seen-1'),
    ).resolves.toBe(false)
    await expect(
      hasAnnouncementBeenSeen(asDataAdapter(adapter), CONFIG_DIR, 'other', ''),
    ).resolves.toBe(false)
  })

  it('记已读：去重追加，超出 50 条先进先出裁剪', async () => {
    const adapter = makeAdapter()
    await markAnnouncementSeen(asDataAdapter(adapter), CONFIG_DIR, 'first')
    await markAnnouncementSeen(asDataAdapter(adapter), CONFIG_DIR, 'second')
    await markAnnouncementSeen(asDataAdapter(adapter), CONFIG_DIR, 'first')

    const after = await loadAnnouncementSeenIds(asDataAdapter(adapter), CONFIG_DIR)
    expect(after).toEqual(['second', 'first'])

    for (let i = 0; i < ANNOUNCEMENT_SEEN_LIMIT; i++) {
      await markAnnouncementSeen(asDataAdapter(adapter), CONFIG_DIR, `id-${i}`)
    }
    const trimmed = await loadAnnouncementSeenIds(asDataAdapter(adapter), CONFIG_DIR)
    expect(trimmed).toHaveLength(ANNOUNCEMENT_SEEN_LIMIT)
    // 最早的 first / second 已被裁掉
    expect(trimmed).not.toContain('first')
    expect(trimmed).not.toContain('second')
    expect(trimmed[trimmed.length - 1]).toBe(`id-${ANNOUNCEMENT_SEEN_LIMIT - 1}`)
  })

  it('共享文件写失败不抛错，也不影响兜底判断', async () => {
    const broken = {
      exists: async () => false,
      read: async () => '',
      write: async () => {
        throw new Error('readonly')
      },
    }
    await expect(markAnnouncementSeen(broken, CONFIG_DIR, 'x')).resolves.toBeUndefined()
    await expect(hasAnnouncementBeenSeen(broken, CONFIG_DIR, 'x', '')).resolves.toBe(false)
  })

  it('路径拼在 configDir 下，文件名固定', () => {
    expect(announcementSeenPath('.obsidian')).toBe(`.obsidian/${ANNOUNCEMENT_SEEN_FILE}`)
    expect(announcementSeenPath('')).toBe(ANNOUNCEMENT_SEEN_FILE)
  })
})
