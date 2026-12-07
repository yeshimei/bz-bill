/**
 * 日期顺序判定：显式指定 > 整列判定 > 表头语言兜底。
 *
 * P1-4：英文表头的「月在前」只是兜底默认，不能当成调用方显式指定——
 * 否则整列里出现 25/12/2026 也永远轮不到 detectDayOrder。
 */

import { describe, expect, it } from 'vitest'

import { resolveDayOrder } from '../src/core/ingest/dates'

describe('resolveDayOrder', () => {
  it('整列能判出 dmy → dmy', () => {
    expect(resolveDayOrder(['03/04/2026', '25/12/2026'])).toBe('dmy')
  })

  it('显式 dayOrder=mdy 优先于整列判定', () => {
    expect(resolveDayOrder(['03/04/2026', '25/12/2026'], 'mdy')).toBe('mdy')
  })

  it('显式 auto 仍按整列判定', () => {
    expect(resolveDayOrder(['03/04/2026', '25/12/2026'], 'auto')).toBe('dmy')
  })

  it('整列判不出时才落英文表头兜底 mdy', () => {
    expect(resolveDayOrder(['03/04/2026', '05/06/2026'], undefined, 'mdy')).toBe('mdy')
  })
})
