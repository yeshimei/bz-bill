// @vitest-environment node
import { describe, expect, it } from 'vitest'

import announcementCases from './fixtures/announcement-cases.json'
import { parseAnnouncement, resolveAnnouncement, type AnnouncementTier } from '../src/data/changelog'

/* ============================================================
 * 六插件共用公告对照用例（spec 5 / 8）。
 * fixtures/announcement-cases.json 原样复制自 bz 主仓 docs，期望值不许手改。
 * 逐条驱动 parse + resolve，断言与用例 expect 完全一致。
 * ============================================================ */

interface CaseExpect {
  parsed: boolean
  show: boolean
  id?: string
  lang?: 'zh' | 'en'
  title?: string | null
  summary?: string | null
  blocks?: unknown[]
}

interface AnnouncementCase {
  name: string
  now: string
  plugin: string
  tier: AnnouncementTier
  locale: string
  announcement: unknown
  expect: CaseExpect
}

const cases = (announcementCases as { cases: AnnouncementCase[] }).cases

describe('共用公告对照用例（parse + resolve）', () => {
  it.each(cases)('$name', (c) => {
    const parsed = parseAnnouncement(c.announcement)
    if (!parsed) {
      expect(c.expect).toEqual({ parsed: false, show: false })
      return
    }

    const res = resolveAnnouncement(parsed, {
      now: new Date(c.now),
      plugin: c.plugin,
      tier: c.tier,
      locale: c.locale,
    })

    if (!res) {
      expect({ parsed: true, show: false }).toEqual(c.expect)
      return
    }

    expect({ parsed: true, show: true, ...res }).toEqual(c.expect)
  })
})
