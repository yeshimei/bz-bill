import { describe, expect, it } from 'vitest'

import { localDateString } from '../src/core/util/local-date'

describe('localDateString', () => {
  it('按本地日历取日期，而不是 UTC', () => {
    const local = new Date(2026, 2, 2, 0, 30, 0)
    expect(localDateString(local)).toBe('2026-03-02')
  })

  it('月、日补零', () => {
    expect(localDateString(new Date(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05')
  })
})
