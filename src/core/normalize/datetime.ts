/**
 * 时间归一化：账单里各种时间写法 → 本地时区 ISO 8601（带偏移，保留秒）。
 *
 * 支持两类日期：
 * - 数字：`2026-03-02`、`2026/3/2`、`2026.03.02`（年在前）
 *         `03/04/2026`、`3-4-26`、`11.07.2026`（年在外，顺序由 `dayOrder` 给）
 *         `20260302`（紧凑 8 位）
 * - 月名：`Mar 2, 2026`、`2 Mar 2026`、`02-Mar-2026`
 * - 中文：`2026年3月2日`
 *
 * 时间部分可选：`12:31`、`12:31:05`、`12:31:05.123`、`1:05 PM`，
 * 并可带 `Z` / `+08:00` / `+0800` 偏移。
 *
 * 年在外时**不逐行猜**月日顺序：`dayOrder` 为 `auto` 时只接受能唯一判定的
 * 写法（某一位 >12，或点号分隔按欧洲习惯读 dmy），其余返回 null，
 * 由调用方按「整列日期」判定一次再显式传入（见 `detectDayOrder`）。
 *
 * 输出形如 `2026-03-02T12:31:05+08:00`，偏移取运行环境本地时区。
 * 非法输入（含不存在的日期，如 2026-02-30）返回 `null`，绝不抛错。
 */

import { toHalfWidth } from './text'

/** 日期顺序。`auto` 只在能唯一判定时生效，否则返回 null。 */
export type DayOrder = 'auto' | 'mdy' | 'dmy' | 'ymd'

export interface DateTimeOptions {
  /** 年在外时的月日顺序；不传等价于 `auto` */
  dayOrder?: DayOrder
}

/** 尾部时间：可选 `AM/PM` 与时区偏移（分秒允许一位，手输 9:5 也要收） */
const TRAILING_TIME =
  /[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d{1,6}))?\s*([AaPp][Mm])?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/

/** 数字日期：三段、同一分隔符，最后一段是年份（4 位或 2 位）或首段是 4 位 */
const NUMERIC_DATE = /^(\d{1,4})([-/.])(\d{1,2})\2(\d{1,4})$/

/** 紧凑 8 位日期：`20260302`（部分银行 App 导出既无分隔符也无前导零） */
const COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})$/

/** 中文日期：`2026年3月2日` */
const CJK_DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/

/** 月名（完整名与三字母缩写） */
const MONTH_TOKEN =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'

const MONTH_FIRST = new RegExp(`^${MONTH_TOKEN}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})$`, 'i')
const DAY_FIRST = new RegExp(`^(\\d{1,2})\\s+${MONTH_TOKEN}\\.?,?\\s+(\\d{4})$`, 'i')
const DAY_DASH_MONTH = new RegExp(`^(\\d{1,2})-${MONTH_TOKEN}-(\\d{4})$`, 'i')

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

/**
 * 合理年份区间。
 *
 * 下限 1900 是硬要求：1900 年之前的时间不可能出现在真实账单里，
 * 1900 附近的本地时区偏移还带着 +08:05 这类 LMT 秒级偏移，
 * 放进来只会把 Excel 序列号误判（`8` → 1900-01-07）写成真交易。
 */
const MIN_YEAR = 1900
const MAX_YEAR = 9999

interface CalendarDate {
  year: number
  month: number
  day: number
}

interface Clock {
  hour: number
  minute: number
  second: number
  /** null 表示原文没写偏移，按本地时间理解 */
  offsetMinutes: number | null
}

/** `+08:00` / `+0800` / `Z` → 分钟数（东八区为 480） */
function parseOffsetMinutes(raw: string): number | null {
  if (raw === 'Z') return 0
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(raw)
  if (!match) return null
  const sign = match[1] === '-' ? -1 : 1
  const hours = Number(match[2] ?? '')
  const minutes = Number(match[3] ?? '')
  if (hours > 23 || minutes > 59) return null
  return sign * (hours * 60 + minutes)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * 以本地时间分量构造 Date，并回读校验，防止 2026-02-30 被 JS 滚到 3 月 2 日。
 */
function buildLocalDate(date: CalendarDate, clock: Clock): Date | null {
  const { year, month, day } = date
  if (year < MIN_YEAR || year > MAX_YEAR) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > 31) return null
  if (clock.hour > 23 || clock.minute > 59 || clock.second > 59) return null

  const dt = new Date(year, month - 1, day, clock.hour, clock.minute, clock.second)
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day ||
    dt.getHours() !== clock.hour ||
    dt.getMinutes() !== clock.minute ||
    dt.getSeconds() !== clock.second
  ) {
    return null
  }
  return dt
}

/** 把 Date 渲染成本地时区 ISO（带 ±HH:mm 偏移，秒精度） */
function toLocalIsoString(dt: Date): string {
  const offsetMinutes = -dt.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const offsetHours = Math.floor(Math.abs(offsetMinutes) / 60)
  const offsetMins = Math.abs(offsetMinutes) % 60

  return (
    `${String(dt.getFullYear()).padStart(4, '0')}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}` +
    `T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}` +
    `${sign}${pad2(offsetHours)}:${pad2(offsetMins)}`
  )
}

/** 两位年份：00–49 → 2000s，50–99 → 1900s（与 QIF 惯例一致） */
function expandTwoDigitYear(text: string): number {
  const value = Number(text)
  return value <= 49 ? 2000 + value : 1900 + value
}

/** 时间文本 → 时钟；不合法返回 null */
function parseClock(match: RegExpExecArray): Clock | null {
  const hourRaw = Number(match[1] ?? '')
  const minute = Number(match[2] ?? '')
  const second = match[3] === undefined ? 0 : Number(match[3])
  const ampm = (match[5] ?? '').toLowerCase()
  const offsetText = match[6]

  if (!Number.isInteger(hourRaw) || !Number.isInteger(minute) || !Number.isInteger(second)) {
    return null
  }
  if (minute > 59 || second > 59) return null

  let hour = hourRaw
  if (ampm !== '') {
    if (hour < 1 || hour > 12) return null
    hour %= 12
    if (ampm === 'pm') hour += 12
  } else if (hour > 23) {
    return null
  }

  let offsetMinutes: number | null = null
  if (offsetText !== undefined) {
    offsetMinutes = parseOffsetMinutes(offsetText)
    if (offsetMinutes === null) return null
  }

  return { hour, minute, second, offsetMinutes }
}

/** 数字日期 → 年月日；顺序判不出返回 null */
function parseNumericDate(text: string, dayOrder: DayOrder): CalendarDate | null {
  const match = NUMERIC_DATE.exec(text)
  if (match === null) return null

  const first = match[1] ?? ''
  const separator = match[2] ?? ''
  const second = match[3] ?? ''
  const third = match[4] ?? ''

  // 年在前：不受顺序选项影响
  if (first.length === 4) {
    return { year: Number(first), month: Number(second), day: Number(third) }
  }

  // 年在外：最后一段必须是 4 位或 2 位年份
  if (third.length !== 4 && third.length !== 2) return null
  const year = third.length === 2 ? expandTwoDigitYear(third) : Number(third)
  const a = Number(first)
  const b = Number(second)

  let order: DayOrder = dayOrder
  if (order === 'auto') {
    // 点号分隔是欧洲写法：两位都 ≤12 时按 dmy 读
    if (separator === '.') {
      order = 'dmy'
    } else if (a > 12 && b <= 12) {
      order = 'dmy'
    } else if (b > 12 && a <= 12) {
      order = 'mdy'
    } else {
      return null
    }
  }

  if (order === 'ymd') return null
  return order === 'dmy' ? { year, month: b, day: a } : { year, month: a, day: b }
}

/** 月名日期 → 年月日 */
function parseMonthNameDate(text: string): CalendarDate | null {
  const first = MONTH_FIRST.exec(text)
  if (first !== null) {
    const month = MONTHS[(first[1] ?? '').toLowerCase()]
    if (month === undefined) return null
    return { year: Number(first[3] ?? ''), month, day: Number(first[2] ?? '') }
  }

  const dayFirst = DAY_FIRST.exec(text)
  if (dayFirst !== null) {
    const month = MONTHS[(dayFirst[2] ?? '').toLowerCase()]
    if (month === undefined) return null
    return { year: Number(dayFirst[3] ?? ''), month, day: Number(dayFirst[1] ?? '') }
  }

  const dashed = DAY_DASH_MONTH.exec(text)
  if (dashed !== null) {
    const month = MONTHS[(dashed[2] ?? '').toLowerCase()]
    if (month === undefined) return null
    return { year: Number(dashed[3] ?? ''), month, day: Number(dashed[1] ?? '') }
  }

  return null
}

/** 紧凑 8 位与中文年月日；都按年在前的无歧义写法解析 */
function parseFixedOrderDate(text: string): CalendarDate | null {
  const compact = COMPACT_DATE.exec(text)
  if (compact !== null) {
    return {
      year: Number(compact[1] ?? ''),
      month: Number(compact[2] ?? ''),
      day: Number(compact[3] ?? ''),
    }
  }

  const cjk = CJK_DATE.exec(text)
  if (cjk !== null) {
    return {
      year: Number(cjk[1] ?? ''),
      month: Number(cjk[2] ?? ''),
      day: Number(cjk[3] ?? ''),
    }
  }

  return null
}

/**
 * 从一列日期文本里判定「月在前还是日在前」。
 *
 * 只看年在外的数字日期：出现 >12 的日位 → dmy，出现 >12 的月位 → mdy。
 * 全部 ≤12、两种线索冲突、或只有年在前/月名写法 → null（交给界面默认）。
 */
export function detectDayOrder(values: readonly string[]): 'mdy' | 'dmy' | null {
  let sawDmy = false
  let sawMdy = false

  for (const value of values) {
    const text = toHalfWidth(typeof value === 'string' ? value : '').trim()
    if (text === '') continue

    const timeMatch = TRAILING_TIME.exec(text)
    const datePart = timeMatch === null ? text : text.slice(0, timeMatch.index).trim()
    const match = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})$/.exec(datePart)
    if (match === null) continue

    const a = Number(match[1] ?? '')
    const b = Number(match[3] ?? '')
    if (a > 12 && b <= 12) sawDmy = true
    else if (b > 12 && a <= 12) sawMdy = true
  }

  if (sawDmy && sawMdy) return null
  if (sawDmy) return 'dmy'
  if (sawMdy) return 'mdy'
  return null
}

/**
 * 解析账单时间字符串，返回本地时区 ISO 8601（带偏移）。
 * 解析不出返回 `null`。
 */
export function parseDateTime(s: string, options: DateTimeOptions = {}): string | null {
  if (typeof s !== 'string') return null

  const text = toHalfWidth(s).trim()
  if (text === '') return null

  const timeMatch = TRAILING_TIME.exec(text)
  const datePart = timeMatch === null ? text : text.slice(0, timeMatch.index).trim()
  if (datePart === '') return null

  let clock: Clock = { hour: 0, minute: 0, second: 0, offsetMinutes: null }
  if (timeMatch !== null) {
    const parsed = parseClock(timeMatch)
    if (parsed === null) return null
    clock = parsed
  }

  const date =
    parseFixedOrderDate(datePart) ??
    parseMonthNameDate(datePart) ??
    parseNumericDate(datePart, options.dayOrder ?? 'auto')
  if (date === null) return null
  if (date.year < MIN_YEAR || date.year > MAX_YEAR) return null

  if (clock.offsetMinutes === null) {
    const local = buildLocalDate(date, clock)
    return local === null ? null : toLocalIsoString(local)
  }

  // 写了偏移 → 先换算成绝对时间点，再按本地时区渲染
  const utcCheck = new Date(
    Date.UTC(date.year, date.month - 1, date.day, clock.hour, clock.minute, clock.second),
  )
  if (
    utcCheck.getUTCFullYear() !== date.year ||
    utcCheck.getUTCMonth() !== date.month - 1 ||
    utcCheck.getUTCDate() !== date.day ||
    utcCheck.getUTCHours() !== clock.hour ||
    utcCheck.getUTCMinutes() !== clock.minute ||
    utcCheck.getUTCSeconds() !== clock.second
  ) {
    return null
  }

  const instant =
    Date.UTC(date.year, date.month - 1, date.day, clock.hour, clock.minute, clock.second) -
    clock.offsetMinutes * 60_000
  const dt = new Date(instant)
  if (Number.isNaN(dt.getTime())) return null
  return toLocalIsoString(dt)
}
