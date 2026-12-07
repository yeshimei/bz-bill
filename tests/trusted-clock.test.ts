/**
 * 可信时间：高水位只增不减。
 *
 * 重点防线：没有服务器时间佐证时，自愈逻辑不许把领先的 seenAt 拉回当前时间——
 * 否则「时钟调快 → 重启 → 调回」两轮就能洗掉高水位，过期码复活。
 */

import { afterEach, describe, expect, it } from 'vitest'

import {
  clockSeenAt,
  CLOCK_STORAGE_KEY,
  noteSeen,
  setClockStorage,
  trustedNow,
  type ClockStorage,
} from '../src/license/trusted-clock'

const DAY_MS = 24 * 60 * 60 * 1000

function memoryStorage(): ClockStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

afterEach(() => {
  setClockStorage(null)
})

describe('高水位自愈', () => {
  it('无服务器佐证的脏高水位不被拉低：调快再调回洗不掉记录', () => {
    const storage = memoryStorage()
    const now = Date.now()
    const ahead = now + 100 * DAY_MS
    storage.setItem(
      CLOCK_STORAGE_KEY,
      JSON.stringify({ seenAt: ahead, serverAt: 0, serverLocalAt: 0, suspectAt: 0 }),
    )
    setClockStorage(storage)

    // 时钟已经调回真实当前时间，重新加载
    trustedNow(now)

    expect(clockSeenAt()).toBe(ahead)
  })

  it('有服务器时间作证的领先锚点保留，不误伤正常漂移', () => {
    const storage = memoryStorage()
    const now = Date.now()
    const server = now + 10 * DAY_MS
    storage.setItem(
      CLOCK_STORAGE_KEY,
      JSON.stringify({ seenAt: server, serverAt: server, serverLocalAt: now, suspectAt: 0 }),
    )
    setClockStorage(storage)

    trustedNow(now)

    expect(clockSeenAt()).toBe(server)
  })

  it('高水位只增不减：本地时间回拨不会把已见过的时刻拉低', () => {
    const storage = memoryStorage()
    setClockStorage(storage)
    const t1 = Date.now()

    noteSeen(t1)
    trustedNow(t1 - 60 * 1000)

    expect(clockSeenAt()).toBe(t1)
  })
})
