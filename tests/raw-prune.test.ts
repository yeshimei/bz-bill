/**
 * 原始行清理截止时刻（P2-43）。
 *
 * keepRawDays = 0 语义是永久保留：启动清理时 raw / dropped 都不删。
 */

import { describe, expect, it } from 'vitest'

import { rawPruneCutoff } from '../src/core/store/raw-prune'

const DAY_MS = 24 * 60 * 60 * 1000

describe('rawPruneCutoff', () => {
  it('0 / 负数 / 非有限数 = 永久保留，返回 null（不删 raw / dropped）', () => {
    expect(rawPruneCutoff(0, 1_000_000)).toBeNull()
    expect(rawPruneCutoff(-5, 1_000_000)).toBeNull()
    expect(rawPruneCutoff(Number.NaN, 1_000_000)).toBeNull()
  })

  it('正数返回 now 往前推 days 天的时刻', () => {
    const now = 1_000_000
    expect(rawPruneCutoff(90, now)).toBe(now - 90 * DAY_MS)
  })
})
