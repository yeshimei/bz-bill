/**
 * parseDateTime 的英文 / 欧陆写法。
 *
 * 与 normalize.test.ts 的分工：那边守「年在前」的既有行为（不许回归），
 * 这边只收新增写法。日期顺序必须由调用方按文件显式给出——
 * 逐行猜会把同一份账单里的 3 月 4 日和 4 月 3 日混着读。
 */

import { describe, expect, it } from 'vitest'

import { detectDayOrder, parseDateTime } from '../src/core/normalize/datetime'

function mustParse(input: string, options?: { dayOrder?: 'auto' | 'mdy' | 'dmy' | 'ymd' }): Date {
  const out = parseDateTime(input, options)
  expect(out, `应能解析 ${JSON.stringify(input)}`).not.toBeNull()
  return new Date(out as string)
}

function ymd(dt: Date): [number, number, number] {
  return [dt.getFullYear(), dt.getMonth() + 1, dt.getDate()]
}

function hms(dt: Date): [number, number, number] {
  return [dt.getHours(), dt.getMinutes(), dt.getSeconds()]
}

describe('parseDateTime · 年在外（美国 / 欧洲写法）', () => {
  it('03/04/2026 按 mdy → 3 月 4 日', () => {
    expect(ymd(mustParse('03/04/2026', { dayOrder: 'mdy' }))).toEqual([2026, 3, 4])
  })

  it('03/04/2026 按 dmy → 4 月 3 日', () => {
    expect(ymd(mustParse('03/04/2026', { dayOrder: 'dmy' }))).toEqual([2026, 4, 3])
  })

  it('03/04/2026 不给顺序 → null（歧义不猜）', () => {
    expect(parseDateTime('03/04/2026')).toBeNull()
  })

  it('13/04/2026 自动可判：日 > 12 → dmy', () => {
    expect(ymd(mustParse('13/04/2026'))).toEqual([2026, 4, 13])
  })

  it('04/13/2026 自动可判：月位 > 12 → mdy', () => {
    expect(ymd(mustParse('04/13/2026'))).toEqual([2026, 4, 13])
  })

  it('03-04-2026（连字符、年在外）同样按给定顺序', () => {
    expect(ymd(mustParse('03-04-2026', { dayOrder: 'mdy' }))).toEqual([2026, 3, 4])
  })

  it('11.07.2026（德式点号）自动可判 → 7 月 11 日', () => {
    expect(ymd(mustParse('11.07.2026'))).toEqual([2026, 7, 11])
  })

  it('2026.03.02（点号、年在前）', () => {
    expect(ymd(mustParse('2026.03.02'))).toEqual([2026, 3, 2])
  })

  it('两位年份 3/4/26 → 2026；31/12/99 → 1999', () => {
    expect(ymd(mustParse('3/4/26', { dayOrder: 'mdy' }))).toEqual([2026, 3, 4])
    expect(ymd(mustParse('31/12/99'))).toEqual([1999, 12, 31])
  })

  it('带时间与 AM/PM：03/04/2026 11:59 PM → 23:59', () => {
    expect(hms(mustParse('03/04/2026 11:59 PM', { dayOrder: 'mdy' }))).toEqual([23, 59, 0])
  })

  it('不带顺序又不给年在外时，年在前仍按 ISO 读', () => {
    expect(ymd(mustParse('2026/03/02'))).toEqual([2026, 3, 2])
  })

  it('月与日都 > 12 → null', () => {
    expect(parseDateTime('13/13/2026')).toBeNull()
    expect(parseDateTime('32/01/2026')).toBeNull()
  })

  it('2 月 30 日 → null', () => {
    expect(parseDateTime('02/30/2026', { dayOrder: 'mdy' })).toBeNull()
  })
})

describe('parseDateTime · 月名写法', () => {
  it('Mar 2, 2026', () => {
    expect(ymd(mustParse('Mar 2, 2026'))).toEqual([2026, 3, 2])
  })

  it('March 2, 2026', () => {
    expect(ymd(mustParse('March 2, 2026'))).toEqual([2026, 3, 2])
  })

  it('2 Mar 2026', () => {
    expect(ymd(mustParse('2 Mar 2026'))).toEqual([2026, 3, 2])
  })

  it('02-Mar-2026', () => {
    expect(ymd(mustParse('02-Mar-2026'))).toEqual([2026, 3, 2])
  })

  it('Sep 30, 2026 12:31 PM', () => {
    const dt = mustParse('Sep 30, 2026 12:31 PM')
    expect(ymd(dt)).toEqual([2026, 9, 30])
    expect(hms(dt)).toEqual([12, 31, 0])
  })

  it('Feb 30, 2026 → null', () => {
    expect(parseDateTime('Feb 30, 2026')).toBeNull()
  })
})

describe('parseDateTime · AM/PM 与毫秒', () => {
  it('12:31 AM → 00:31', () => {
    expect(hms(mustParse('2026-03-02 12:31 AM'))).toEqual([0, 31, 0])
  })

  it('12:31:05 PM → 12:31:05', () => {
    expect(hms(mustParse('2026-03-02 12:31:05 PM'))).toEqual([12, 31, 5])
  })

  it('1:05 pm → 13:05', () => {
    expect(hms(mustParse('2026-03-02 1:05 pm'))).toEqual([13, 5, 0])
  })

  it('带毫秒的 UTC 串 → 同一瞬间（输出按秒截断）', () => {
    const out = parseDateTime('2026-03-02T12:31:05.123Z')
    expect(out).not.toBeNull()
    expect(new Date(out as string).getTime()).toBe(Date.parse('2026-03-02T12:31:05Z'))
  })

  it('带毫秒与偏移 → 同一瞬间', () => {
    const out = parseDateTime('2026-03-02T12:31:05.123+08:00')
    expect(new Date(out as string).getTime()).toBe(Date.parse('2026-03-02T12:31:05+08:00'))
  })

  it('13:00 PM 不合法 → null', () => {
    expect(parseDateTime('2026-03-02 13:00 PM')).toBeNull()
  })
})

describe('parseDateTime · 中文年月日与紧凑 8 位', () => {
  it('2026年3月2日', () => {
    expect(ymd(mustParse('2026年3月2日'))).toEqual([2026, 3, 2])
  })

  it('2026年3月2日 12:31:05 保留时间', () => {
    const dt = mustParse('2026年3月2日 12:31:05')
    expect(ymd(dt)).toEqual([2026, 3, 2])
    expect(hms(dt)).toEqual([12, 31, 5])
  })

  it('20260302（紧凑 8 位）', () => {
    expect(ymd(mustParse('20260302'))).toEqual([2026, 3, 2])
  })

  it('紧凑 8 位也做真实日期校验：20260230 → null', () => {
    expect(parseDateTime('20260230')).toBeNull()
  })
})

describe('detectDayOrder', () => {
  it('出现日 > 12 → dmy', () => {
    expect(detectDayOrder(['03/04/2026', '13/04/2026'])).toBe('dmy')
  })

  it('出现月位 > 12 → mdy', () => {
    expect(detectDayOrder(['03/04/2026', '04/13/2026'])).toBe('mdy')
  })

  it('全部 ≤ 12 → null（交给界面默认）', () => {
    expect(detectDayOrder(['03/04/2026', '05/06/2026'])).toBeNull()
  })

  it('两种线索冲突 → null', () => {
    expect(detectDayOrder(['13/04/2026', '04/13/2026'])).toBeNull()
  })

  it('年在前 / 月名不参与判定', () => {
    expect(detectDayOrder(['2026-03-02', 'Mar 4, 2026'])).toBeNull()
  })

  it('点号分隔同样可判', () => {
    expect(detectDayOrder(['11.07.2026', '31.12.2026'])).toBe('dmy')
  })
})
