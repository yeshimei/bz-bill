/**
 * 深度分析（纯核心，无 IO）。
 *
 * 这份结果两处用：
 * - 高级版的分析页：8 个维度直接渲染；
 * - AI 对话的 prompt：`chat.ts` 把它的关键数字压成紧凑摘要行（不是整份结构体），
 *   让 AI 能回答结构 / 节律 / 预测 / 账龄这类问题，同时不把 token 撑爆。
 * 仍不进 `InsightSummary`——那个结构是基础统计的唯一来源，塞大了会拖慢离线页面。
 *
 * 所有金额仍是整数分。所有「日均」都用自然日算，不用「有支出的日子」——
 * 后者会让月中某天没花钱反而把日巴拉高，外推时严重失真。
 *
 * 多币种：入口统一经 `baseCentsOf` 折成本位币分，未折算的外币整条剔除。
 * 八个维度必须和基础卡片同一口径，否则上方排除外币、下方按 1:1 加进来，
 * 两套数字对不上。
 */

import { t } from '../../i18n/strings'
import { baseCentsOf } from '../ledger/currency'
import { centsToYuan } from '../normalize/money'
import { localDateString } from '../util/local-date'

import type { Entry } from '../model/types'
import type { AnomalyItem } from './summary'

export interface DeepOptions {
  /** 参考「今天」，`YYYY-MM-DD`；默认取真实时间 */
  now?: string
  /** 发薪日（1-31）。不给就从收入记录里推；推不出就整块不显示 */
  payday?: number
  /** 统计区间（闭区间，记账日期）。不给就是全量 */
  from?: string
  to?: string
}

export interface Forecast {
  /** `YYYY-MM` */
  month: string
  daysInMonth: number
  /** 已过天数，含今天 */
  daysElapsed: number
  remainingDays: number
  /** 本月净支出（退款已冲减，不出现负数） */
  spentCents: number
  /** 按已过天数的日均外推到月底 */
  projectedCents: number
  /** 本月 1 号到今天的逐日累计净支出（分），长度 = daysElapsed；给预测折线当实线 */
  dailyCents: number[]
  /** 近三个完整月的净支出中位数；一个月记录都没有时不存在 */
  recentMedianCents?: number
}

export interface AmountStructure {
  /** 参与统计的支出笔数（退款不算） */
  count: number
  medianCents: number
  meanCents: number
  /** 四档笔数：<20 元、20-50、50-100、100+ */
  buckets: [number, number, number, number]
  /** 最大一笔占全部支出的比例 0..1 */
  largestShare: number
}

export interface PayWindow {
  days: number
  cents: number
  perDayCents: number
}

export interface Rhythm {
  /** 周一 → 周日，七格净支出（不足 0 记 0） */
  byWeekday: number[]
  /** 花得最多的那天，0 = 周一；一分钱没花时不存在 */
  peakWeekday: number | null
  /** 发薪日：用户设的，或从收入记录推出来的；推不出就整块留空 */
  payday?: number
  before?: PayWindow
  after?: PayWindow
}

export type MerchantTrend = 'up' | 'down' | 'flat' | 'new'

export interface MerchantDepthItem {
  merchantKey: string
  merchant: string
  /** 本期的笔数（只数支出，退款不算一笔） */
  count: number
  /** 本期净额（退款已冲减） */
  totalCents: number
  avgCents: number
  /** 复购间隔的中位数（天）；只有一笔时不存在 */
  medianGapDays: number | null
  previousCount: number
  trend: MerchantTrend
}

export interface Concentration {
  /** 有支出的商户数 */
  merchantCount: number
  /** 「前 10%」实际取了几家（至少 1 家） */
  topCount: number
  /** 这几家占总支出的比例 0..1 */
  topShare: number
  /** 最大一家占多少 0..1 */
  largestShare: number
  /** 赫芬达尔指数：越接近 1 越集中，0.1 左右算分散 */
  hhi: number
  /** 每家商户的净额占比，降序；点阵图用，未过滤零头 */
  shares: number[]
}

export type AgingBucketKey = 'week' | 'month' | 'older'

export interface AgingBucket {
  key: AgingBucketKey
  count: number
  cents: number
}

export interface ReimbursementAging {
  count: number
  totalCents: number
  /** 最长垫了几天 */
  oldestDays: number
  buckets: AgingBucket[]
}

export interface HeatCell {
  date: string
  cents: number
}

export interface Heatmap {
  from: string
  to: string
  cells: HeatCell[]
}

export interface CategoryDrift {
  categoryId: string
  nowCents: number
  beforeCents: number
  /** 变化比例；去年同期为 0 时是 null（那是「新增」，不是「涨了无穷倍」） */
  ratio: number | null
  /** 逐月净支出（分），与 `DeepInsight.driftMonths` 一一对齐，给多线折线用 */
  nowSeries: number[]
  /** 去年同月逐月净支出（分），同上 */
  beforeSeries: number[]
}

export interface DeepInsight {
  forecast: Forecast | null
  structure: AmountStructure
  rhythm: Rhythm
  merchantDepth: MerchantDepthItem[]
  concentration: Concentration
  aging: ReimbursementAging
  heatmap: Heatmap
  drift: CategoryDrift[]
  /** `drift` 逐月序列对应的月份（`YYYY-MM` 升序）；没有同比数据时为空 */
  driftMonths: string[]
  /** 基础版四类之外再加的六类；调用方把它们拼到「值得注意」里 */
  extraAnomalies: AnomalyItem[]
}

function todayIso(): string {
  return localDateString()
}

/** 每条账的金额统一成本位币分；外币没有可用汇率的整条丢掉，不参与任何维度 */
function toBaseEntries(entries: Entry[]): Entry[] {
  const result: Entry[] = []
  for (const entry of entries) {
    const cents = baseCentsOf(entry)
    if (cents === null) continue
    result.push(
      cents === entry.amountCents
        ? entry
        : {
            ...entry,
            amountCents: cents,
            currency: undefined,
            originalAmountCents: undefined,
            fxRate: undefined,
          },
    )
  }
  return result
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
}

/** `YYYY-MM` 往前挪 n 个月 */
function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4))
  const index = Number(month.slice(5, 7)) - 1 + delta
  const nextYear = year + Math.floor(index / 12)
  const nextMonth = ((index % 12) + 12) % 12
  return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2)
}

/** 一个月的净支出（支出 - 退款），以及有没有任何消费记录 */
function monthNet(entries: Entry[], month: string): { netCents: number; touched: boolean } {
  let netCents = 0
  let touched = false
  for (const entry of entries) {
    if (entry.date.slice(0, 7) !== month) continue
    if (entry.flowType === 'expense') {
      netCents += entry.amountCents
      touched = true
    } else if (entry.flowType === 'refund') {
      netCents -= entry.amountCents
      touched = true
    }
  }
  return { netCents, touched }
}

function buildForecast(entries: Entry[], now: string): Forecast {
  const month = now.slice(0, 7)
  const year = Number(month.slice(0, 4))
  const monthIndex = Number(month.slice(5, 7)) - 1
  const total = daysInMonth(year, monthIndex)
  const day = Number(now.slice(8, 10))
  const daysElapsed = Math.min(Math.max(1, day), total)

  // 净支出为负（本月退的是上个月的钱）时按 0 外推：负数的「预测」没有意义
  const spent = Math.max(0, monthNet(entries, month).netCents)

  // 逐日累计（到已过天数为止）：预测卡的实线用，口径与「已花」一致
  const dailyNet = new Map<number, number>()
  for (const entry of entries) {
    if (entry.date.slice(0, 7) !== month) continue
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const dayIndex = Number(entry.date.slice(8, 10))
    if (!Number.isFinite(dayIndex) || dayIndex < 1 || dayIndex > daysElapsed) continue
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    dailyNet.set(dayIndex, (dailyNet.get(dayIndex) ?? 0) + delta)
  }
  const dailyCents: number[] = []
  let running = 0
  for (let dayIndex = 1; dayIndex <= daysElapsed; dayIndex += 1) {
    running += dailyNet.get(dayIndex) ?? 0
    dailyCents.push(Math.max(0, running))
  }

  const forecast: Forecast = {
    month,
    daysInMonth: total,
    daysElapsed,
    remainingDays: total - daysElapsed,
    spentCents: spent,
    projectedCents: Math.round((spent / daysElapsed) * total),
    dailyCents,
  }

  // 近三个完整月：只取有记录的月，空月不参与——把「没记账」当成「没花钱」
  // 会让中位数被拉低，用户看到的是假数字
  const months: number[] = []
  for (let back = 1; back <= 3; back += 1) {
    const stat = monthNet(entries, shiftMonth(month, -back))
    if (stat.touched) months.push(stat.netCents)
  }
  if (months.length > 0) forecast.recentMedianCents = median(months)

  return forecast
}

/**
 * 金额结构。
 *
 * 四档的边界写死在这里（20 / 50 / 100 元）：档位是给「一眼看出是小额高频
 * 还是大额低频」用的，不是给精算用的。想改档位就改这张表，UI 按顺序取标签。
 */
const BUCKET_EDGES: readonly number[] = [2_000, 5_000, 10_000]

function buildStructure(entries: Entry[]): AmountStructure {
  const amounts: number[] = []
  for (const entry of entries) {
    if (entry.flowType === 'expense') amounts.push(entry.amountCents)
  }
  amounts.sort((a, b) => a - b)

  const buckets: [number, number, number, number] = [0, 0, 0, 0]
  let sum = 0
  for (const amount of amounts) {
    sum += amount
    if (amount < (BUCKET_EDGES[0] ?? 0)) buckets[0] += 1
    else if (amount < (BUCKET_EDGES[1] ?? 0)) buckets[1] += 1
    else if (amount < (BUCKET_EDGES[2] ?? 0)) buckets[2] += 1
    else buckets[3] += 1
  }

  const count = amounts.length
  return {
    count,
    medianCents: median(amounts),
    meanCents: count > 0 ? Math.round(sum / count) : 0,
    buckets,
    largestShare: sum > 0 ? (amounts[count - 1] ?? 0) / sum : 0,
  }
}

/** `2026-03-02` → 0（周一）… 6（周日）；解析不了给 -1 */
function weekdayIndex(date: string): number {
  const time = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(time)) return -1
  return (new Date(time).getUTCDay() + 6) % 7
}

/**
 * 从收入记录里猜发薪日。
 *
 * 判据：同一个日号在**三个月以上**都出现过收入。只出现一两次的多半是报销、
 * 退款或兼职，拿它当发薪日会让前后两段的日均完全失真。
 */
function guessPayday(entries: Entry[], currentMonth: string): number | undefined {
  const monthsByDay = new Map<number, Set<string>>()
  for (const entry of entries) {
    if (entry.flowType !== 'income') continue
    const month = entry.date.slice(0, 7)
    if (month > currentMonth) continue
    const day = Number(entry.date.slice(8, 10))
    if (!Number.isFinite(day)) continue
    const months = monthsByDay.get(day) ?? new Set<string>()
    months.add(month)
    monthsByDay.set(day, months)
  }

  let best: number | undefined
  let bestCount = 0
  for (const [day, months] of monthsByDay) {
    if (months.size > bestCount || (months.size === bestCount && best !== undefined && day < best)) {
      best = day
      bestCount = months.size
    }
  }
  return bestCount >= 3 ? best : undefined
}

function buildRhythm(entries: Entry[], scoped: Entry[], now: string, paydayOpt?: number): Rhythm {
  const byWeekday = [0, 0, 0, 0, 0, 0, 0]
  for (const entry of scoped) {
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const index = weekdayIndex(entry.date)
    if (index < 0) continue
    byWeekday[index] =
      (byWeekday[index] ?? 0) + (entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents)
  }
  // 某天退款比支出多时按 0 记：负数会让「哪天花得最多」和柱状图都变形
  for (let index = 0; index < 7; index += 1) {
    if ((byWeekday[index] ?? 0) < 0) byWeekday[index] = 0
  }

  let peak: number | null = null
  let max = 0
  for (let index = 0; index < 7; index += 1) {
    const value = byWeekday[index] ?? 0
    if (value > max) {
      max = value
      peak = index
    }
  }

  const rhythm: Rhythm = { byWeekday, peakWeekday: peak }

  const month = now.slice(0, 7)
  const payday = paydayOpt ?? guessPayday(entries, month)
  if (payday === undefined) return rhythm

  const year = Number(month.slice(0, 4))
  const monthIndex = Number(month.slice(5, 7)) - 1
  const total = daysInMonth(year, monthIndex)
  // 只算到今天：发薪后还剩十几天没发生，不该拿来平分日均
  const today = Math.min(Number(now.slice(8, 10)), total)
  const beforeDays = Math.max(0, Math.min(today, payday - 1))
  const afterDays = Math.max(0, today - payday + 1)

  let beforeCents = 0
  let afterCents = 0
  for (const entry of entries) {
    if (entry.date.slice(0, 7) !== month) continue
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const day = Number(entry.date.slice(8, 10))
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    if (day < payday) beforeCents += delta
    else afterCents += delta
  }

  rhythm.payday = payday
  rhythm.before = {
    days: beforeDays,
    cents: Math.max(0, beforeCents),
    perDayCents: beforeDays > 0 ? Math.round(Math.max(0, beforeCents) / beforeDays) : 0,
  }
  rhythm.after = {
    days: afterDays,
    cents: Math.max(0, afterCents),
    perDayCents: afterDays > 0 ? Math.round(Math.max(0, afterCents) / afterDays) : 0,
  }
  return rhythm
}

/** 同一商户相邻两笔之间的天数中位数；不足两笔给 null */
function medianGap(dates: string[]): number | null {
  if (dates.length < 2) return null
  const sorted = [...dates].sort()
  const gaps: number[] = []
  for (let index = 1; index < sorted.length; index += 1) {
    const before = Date.parse(`${sorted[index - 1] ?? ''}T00:00:00Z`)
    const after = Date.parse(`${sorted[index] ?? ''}T00:00:00Z`)
    if (Number.isNaN(before) || Number.isNaN(after)) continue
    gaps.push(Math.round((after - before) / 86_400_000))
  }
  return gaps.length > 0 ? Math.round(median(gaps)) : null
}

/** 商户深度最多给这么多家：再往后界面也不显示，白白占内存 */
const MERCHANT_DEPTH_LIMIT = 20

/**
 * 商户深度：本期笔数、均价、复购间隔，并与上一个自然月比笔数。
 *
 * 「本期」取区间末尾所在月，但不越过今天——切到「今年」时不能拿 12 月的
 * 空区间去和 11 月比。
 */
function buildMerchantDepth(entries: Entry[], anchor: string): MerchantDepthItem[] {
  const period = anchor.slice(0, 7)
  const previous = shiftMonth(period, -1)

  const map = new Map<
    string,
    { merchant: string; count: number; total: number; dates: string[]; previousCount: number }
  >()

  for (const entry of entries) {
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const month = entry.date.slice(0, 7)
    if (month !== period && month !== previous) continue

    const key = entry.merchantKey
    const item = map.get(key) ?? {
      merchant: entry.merchant,
      count: 0,
      total: 0,
      dates: [],
      previousCount: 0,
    }

    if (month === previous && entry.flowType === 'expense') item.previousCount += 1
    if (month === period) {
      if (entry.flowType === 'expense') {
        item.count += 1
        item.dates.push(entry.date)
      }
      item.total += entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    }
    map.set(key, item)
  }

  const items: MerchantDepthItem[] = []
  for (const [merchantKey, value] of map) {
    // 本期满额为止：净额为负的商户（退的比花的多）不进榜，它在「退款配对」里另有说法
    if (value.count === 0 || value.total <= 0) continue
    const trend: MerchantTrend =
      value.previousCount === 0
        ? 'new'
        : value.count > value.previousCount
          ? 'up'
          : value.count < value.previousCount
            ? 'down'
            : 'flat'
    items.push({
      merchantKey,
      merchant: value.merchant,
      count: value.count,
      totalCents: value.total,
      avgCents: Math.round(value.total / value.count),
      medianGapDays: medianGap(value.dates),
      previousCount: value.previousCount,
      trend,
    })
  }

  return items.sort((a, b) => b.totalCents - a.totalCents).slice(0, MERCHANT_DEPTH_LIMIT)
}

/** `2026-03-02` 前后挪 n 天；解析不了原样返回 */
function shiftDays(iso: string, delta: number): string {
  const time = Date.parse(`${iso}T00:00:00Z`)
  if (Number.isNaN(time)) return iso
  return new Date(time + delta * 86_400_000).toISOString().slice(0, 10)
}

function buildConcentration(scoped: Entry[]): Concentration {
  const byMerchant = new Map<string, number>()
  let total = 0
  for (const entry of scoped) {
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    byMerchant.set(entry.merchantKey, (byMerchant.get(entry.merchantKey) ?? 0) + delta)
    total += delta
  }

  // 净额为负的商户不参与：它在这个区间里是「赚了钱」的一方
  const values = [...byMerchant.values()].filter((value) => value > 0).sort((a, b) => b - a)
  if (values.length === 0 || total <= 0) {
    return { merchantCount: 0, topCount: 0, topShare: 0, largestShare: 0, hhi: 0, shares: [] }
  }

  // 「前 10%」至少算一家：46 家商户时是 5 家，5 家时就是 1 家
  const topCount = Math.max(1, Math.round(values.length * 0.1))
  const topSum = values.slice(0, topCount).reduce((sum, value) => sum + value, 0)
  let hhi = 0
  for (const value of values) hhi += (value / total) ** 2

  return {
    merchantCount: values.length,
    topCount,
    topShare: topSum / total,
    largestShare: (values[0] ?? 0) / total,
    hhi,
    shares: values.map((value) => value / total),
  }
}

function buildAging(entries: Entry[], now: string): ReimbursementAging {
  const buckets: AgingBucket[] = [
    { key: 'week', count: 0, cents: 0 },
    { key: 'month', count: 0, cents: 0 },
    { key: 'older', count: 0, cents: 0 },
  ]
  const today = Date.parse(`${now}T00:00:00Z`)
  let count = 0
  let total = 0
  let oldest = 0

  for (const entry of entries) {
    // 只数「垫出去还没回来」的：已报销的不占资金，收入更不是垫付
    if (entry.reimbursement !== 'pending' || entry.flowType !== 'expense') continue
    const time = Date.parse(`${entry.date}T00:00:00Z`)
    const days =
      Number.isNaN(time) || Number.isNaN(today)
        ? 0
        : Math.max(0, Math.round((today - time) / 86_400_000))

    count += 1
    total += entry.amountCents
    oldest = Math.max(oldest, days)

    const bucket = days <= 7 ? buckets[0] : days <= 30 ? buckets[1] : buckets[2]
    if (bucket !== undefined) {
      bucket.count += 1
      bucket.cents += entry.amountCents
    }
  }

  return { count, totalCents: total, oldestDays: oldest, buckets }
}

/** 热力图固定看最近一年（53 周 × 7 天） */
const HEATMAP_DAYS = 371

function buildHeatmap(entries: Entry[], anchor: string): Heatmap {
  const net = new Map<string, number>()
  for (const entry of entries) {
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    net.set(entry.date, (net.get(entry.date) ?? 0) + delta)
  }

  const to = anchor
  const from = shiftDays(to, -(HEATMAP_DAYS - 1))
  const cells: HeatCell[] = []
  for (let index = 0; index < HEATMAP_DAYS; index += 1) {
    const date = shiftDays(from, index)
    // 退款比支出多的一天按 0 记：负色块没有对应的含义
    cells.push({ date, cents: Math.max(0, net.get(date) ?? 0) })
  }

  return { from, to, cells }
}

/** 年份挪 n 年，其余原样：`2026-03-10` → `2025-03-10` */
function shiftYear(iso: string, delta: number): string {
  const year = Number(iso.slice(0, 4))
  if (!Number.isFinite(year)) return iso
  return `${year + delta}${iso.slice(4)}`
}

/** 一个月的最后一天：`2026-03` → `2026-03-31` */
function monthLastDay(month: string): string {
  const year = Number(month.slice(0, 4))
  const index = Number(month.slice(5, 7)) - 1
  return `${month}-${String(daysInMonth(year, index)).padStart(2, '0')}`
}

/** 闭区间月份列表；跨年也对 */
function monthRange(fromMonth: string, toMonth: string): string[] {
  const list: string[] = []
  if (fromMonth > toMonth) return list
  let month = fromMonth
  for (let guard = 0; guard < 240; guard += 1) {
    list.push(month)
    if (month >= toMonth) break
    month = shiftMonth(month, 1)
  }
  return list
}

/** 漂移折线最多画 12 个点：再密就看不清了 */
const DRIFT_MAX_MONTHS = 12

interface DriftWindow {
  months: string[]
  from: string
  to: string
}

/**
 * 漂移的时间窗。
 *
 * - 给了区间：取区间覆盖的月份，超过 12 个月只留最后 12 个；
 * - 「全部」（没给区间）：取截止到现在的最近 12 个月，让默认视图也有同比可看。
 */
function resolveDriftWindow(now: string, from?: string, to?: string): DriftWindow | null {
  const nowMonth = now.slice(0, 7)
  if (from !== undefined && to !== undefined) {
    if (from > to) return null
    let months = monthRange(from.slice(0, 7), to.slice(0, 7))
    if (months.length === 0) return null
    if (months.length > DRIFT_MAX_MONTHS) months = months.slice(-DRIFT_MAX_MONTHS)
    const first = months[0] ?? from.slice(0, 7)
    const last = months[months.length - 1] ?? to.slice(0, 7)
    const start = from > `${first}-01` ? from : `${first}-01`
    const end = to < monthLastDay(last) ? to : monthLastDay(last)
    return { months, from: start, to: end }
  }
  if (from === undefined && to === undefined) {
    const months = monthRange(shiftMonth(nowMonth, -(DRIFT_MAX_MONTHS - 1)), nowMonth)
    const first = months[0] ?? nowMonth
    return { months, from: `${first}-01`, to: now }
  }
  if (from !== undefined) {
    if (from > now) return null
    let months = monthRange(from.slice(0, 7), nowMonth)
    if (months.length === 0) return null
    if (months.length > DRIFT_MAX_MONTHS) months = months.slice(-DRIFT_MAX_MONTHS)
    const first = months[0] ?? from.slice(0, 7)
    const start = from > `${first}-01` ? from : `${first}-01`
    return { months, from: start, to: now }
  }
  const endMonth = (to ?? now.slice(0, 10)).slice(0, 7)
  const months = monthRange(shiftMonth(endMonth, -(DRIFT_MAX_MONTHS - 1)), endMonth)
  const first = months[0] ?? endMonth
  return { months, from: `${first}-01`, to: to ?? now }
}

function netByCategoryMonth(
  entries: Entry[],
  from: string,
  to: string,
): Map<string, Map<string, number>> {
  const byMonth = new Map<string, Map<string, number>>()
  for (const entry of entries) {
    if (entry.date < from || entry.date > to) continue
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const month = entry.date.slice(0, 7)
    const id = entry.categoryId ?? 'cat_other'
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    let bucket = byMonth.get(month)
    if (bucket === undefined) {
      bucket = new Map<string, number>()
      byMonth.set(month, bucket)
    }
    bucket.set(id, (bucket.get(id) ?? 0) + delta)
  }
  return byMonth
}

interface DriftResult {
  months: string[]
  items: CategoryDrift[]
}

/**
 * 分类漂移：同一段月份与去年同月比，带逐月序列供折线图用。
 *
 * 去年同期一条记录都没有时整块留空：拿零点去算百分比，会得出
 * 「涨了 ∞%」这种吓人又没用的结论。
 */
function buildDrift(entries: Entry[], now: string, from?: string, to?: string): DriftResult {
  const window = resolveDriftWindow(now, from, to)
  if (window === null) return { months: [], items: [] }

  const nowByMonth = netByCategoryMonth(entries, window.from, window.to)
  const beforeRaw = netByCategoryMonth(
    entries,
    shiftYear(window.from, -1),
    shiftYear(window.to, -1),
  )
  // 去年同月的桶挪回今年，按同一组月份对齐
  const beforeByMonth = new Map<string, Map<string, number>>()
  for (const [month, bucket] of beforeRaw) {
    beforeByMonth.set(shiftMonth(month, 12), bucket)
  }

  let beforeTotal = 0
  for (const bucket of beforeByMonth.values()) {
    for (const value of bucket.values()) beforeTotal += value
  }
  if (beforeTotal <= 0) return { months: [], items: [] }

  const ids = new Set<string>()
  for (const bucket of nowByMonth.values()) for (const id of bucket.keys()) ids.add(id)
  for (const bucket of beforeByMonth.values()) for (const id of bucket.keys()) ids.add(id)

  const items: CategoryDrift[] = []
  for (const categoryId of ids) {
    const nowSeries = window.months.map((month) => nowByMonth.get(month)?.get(categoryId) ?? 0)
    const beforeSeries = window.months.map(
      (month) => beforeByMonth.get(month)?.get(categoryId) ?? 0,
    )
    const nowCents = nowSeries.reduce((sum, value) => sum + value, 0)
    const beforeCents = beforeSeries.reduce((sum, value) => sum + value, 0)
    if (nowCents === 0 && beforeCents === 0) continue
    items.push({
      categoryId,
      nowCents,
      beforeCents,
      ratio: beforeCents > 0 ? (nowCents - beforeCents) / beforeCents : null,
      nowSeries,
      beforeSeries,
    })
  }

  return {
    months: window.months,
    items: items.sort(
      (a, b) => Math.abs(b.nowCents - b.beforeCents) - Math.abs(a.nowCents - a.beforeCents),
    ),
  }
}

/** 单日支出超过这个笔数就算「一天买了很多次」 */
const BURST_DAY_COUNT = 8
/** 小额的分界线（20 元）：对齐金额结构的第一档 */
const SMALL_CENTS = 2_000
/** 小额高频要成立，零碎总共得花够这个数（300 元） */
const SMALL_TOTAL_CENTS = 30_000
/** 周末要占到这么多才算「周末重」 */
const WEEKEND_SHARE = 0.65
/** 周末总额的下限：几百块的分布不值得提醒 */
const WEEKEND_MIN_CENTS = 30_000
/** 单个商户的均价涨幅门槛与金额下限 */
const SPIKE_RATIO = 1.5
const SPIKE_MIN_CENTS = 20_000
/** 报销垫了这么多天就该催了 */
const OVERDUE_DAYS = 30
/** 发薪日当天的支出是当月日均的几倍 */
const PAYDAY_MULTIPLE = 3

/**
 * 高级版的六类额外异常。
 *
 * 判据全部是「用户自己很难发现、但一看就懂」的那一类；不做评分、不做排名。
 * 每类都带金额下限——几分钱的波动拿来提醒，等于没有提醒。
 */
function buildExtraAnomalies(
  entries: Entry[],
  scoped: Entry[],
  now: string,
  payday: number | undefined,
  aging: ReimbursementAging,
): AnomalyItem[] {
  const items: AnomalyItem[] = []
  const month = now.slice(0, 7)

  // 1. 某商户的均价较上月大涨
  const priceStat = (
    target: string,
  ): Map<string, { merchant: string; count: number; total: number }> => {
    const map = new Map<string, { merchant: string; count: number; total: number }>()
    for (const entry of entries) {
      if (entry.date.slice(0, 7) !== target) continue
      if (entry.flowType !== 'expense') continue
      const item = map.get(entry.merchantKey) ?? {
        merchant: entry.merchant,
        count: 0,
        total: 0,
      }
      item.count += 1
      item.total += entry.amountCents
      map.set(entry.merchantKey, item)
    }
    return map
  }

  const thisMonth = priceStat(month)
  const lastMonth = priceStat(shiftMonth(month, -1))
  for (const [key, current] of thisMonth) {
    const before = lastMonth.get(key)
    if (before === undefined) continue
    if (before.count < 2 || current.count < 2) continue
    if (current.total < SPIKE_MIN_CENTS) continue
    const beforeAvg = before.total / before.count
    const nowAvg = current.total / current.count
    if (beforeAvg > 0 && nowAvg >= beforeAvg * SPIKE_RATIO) {
      items.push({
        kind: 'merchant_spike',
        amountCents: current.total,
        text: t('anomaly.merchantUp', {
          merchant: current.merchant,
          before: centsToYuan(Math.round(beforeAvg)),
          now: centsToYuan(Math.round(nowAvg)),
          total: centsToYuan(current.total),
        }),
      })
      break
    }
  }

  // 2. 周末吃掉大半支出
  let weekend = 0
  let total = 0
  for (const entry of scoped) {
    if (entry.flowType !== 'expense') continue
    total += entry.amountCents
    const index = weekdayIndex(entry.date)
    if (index === 5 || index === 6) weekend += entry.amountCents
  }
  if (total > 0 && weekend >= WEEKEND_MIN_CENTS && weekend / total >= WEEKEND_SHARE) {
    items.push({
      kind: 'weekend_heavy',
      amountCents: weekend,
      text: t('anomaly.weekend', {
        amount: centsToYuan(weekend),
        percent: Math.round((weekend / total) * 100),
      }),
    })
  }

  // 3. 报销垫太久
  if (aging.count > 0 && aging.oldestDays > OVERDUE_DAYS) {
    items.push({
      kind: 'reimbursement_overdue',
      amountCents: aging.totalCents,
      text: t('anomaly.reimburse', {
        amount: centsToYuan(aging.totalCents),
        days: aging.oldestDays,
      }),
    })
  }

  // 4. 同一天买太多次
  const perDay = new Map<string, { count: number; total: number }>()
  for (const entry of scoped) {
    if (entry.flowType !== 'expense') continue
    const stat = perDay.get(entry.date) ?? { count: 0, total: 0 }
    stat.count += 1
    stat.total += entry.amountCents
    perDay.set(entry.date, stat)
  }
  for (const [date, stat] of perDay) {
    if (stat.count < BURST_DAY_COUNT) continue
    items.push({
      kind: 'same_day_burst',
      date,
      amountCents: stat.total,
      text: t('anomaly.burst', { date, n: stat.count }),
    })
    break
  }

  // 5. 小额高频：笔数占多数、总额也不小
  let smallCount = 0
  let smallTotal = 0
  let expenseCount = 0
  for (const entry of scoped) {
    if (entry.flowType !== 'expense') continue
    expenseCount += 1
    if (entry.amountCents < SMALL_CENTS) {
      smallCount += 1
      smallTotal += entry.amountCents
    }
  }
  if (
    expenseCount > 0 &&
    smallCount / expenseCount >= 0.6 &&
    smallTotal >= SMALL_TOTAL_CENTS
  ) {
    items.push({
      kind: 'small_frequent',
      amountCents: smallTotal,
      text: t('anomaly.small', {
        n: smallCount,
        amount: centsToYuan(smallTotal),
        percent: Math.round((smallCount / expenseCount) * 100),
      }),
    })
  }

  // 6. 发薪日当天大额：和当月日均比，不和其他日子比
  if (payday !== undefined) {
    const year = Number(month.slice(0, 4))
    const monthIndex = Number(month.slice(5, 7)) - 1
    const daysElapsed = Math.max(1, Math.min(Number(now.slice(8, 10)), daysInMonth(year, monthIndex)))
    let monthTotal = 0
    let paydayTotal = 0
    for (const entry of entries) {
      if (entry.date.slice(0, 7) !== month) continue
      if (entry.flowType === 'refund') {
        monthTotal -= entry.amountCents
        continue
      }
      if (entry.flowType !== 'expense') continue
      monthTotal += entry.amountCents
      if (Number(entry.date.slice(8, 10)) === payday) paydayTotal += entry.amountCents
    }
    const daily = monthTotal / daysElapsed
    if (paydayTotal >= SPIKE_MIN_CENTS && daily > 0 && paydayTotal >= daily * PAYDAY_MULTIPLE) {
      items.push({
        kind: 'payday_splurge',
        amountCents: paydayTotal,
        text: t('anomaly.payday', {
          amount: centsToYuan(paydayTotal),
          ratio: (paydayTotal / daily).toFixed(1),
        }),
      })
    }
  }

  return items
}

export function analyzeDeep(entries: Entry[], opts: DeepOptions = {}): DeepInsight {
  const now = (opts.now ?? todayIso()).slice(0, 10)
  const base = toBaseEntries(entries)
  // 区间只影响「分布类」的块；预测与发薪日窗口永远看 now 所在月
  const scoped = base.filter(
    (entry) =>
      (opts.from === undefined || entry.date >= opts.from) &&
      (opts.to === undefined || entry.date <= opts.to),
  )
  // 商户深度的「本期」不越过今天：切到「今年」时不能拿 12 月去比 11 月
  const anchor = opts.to !== undefined && opts.to < now ? opts.to : now
  const aging = buildAging(scoped, now)
  const rhythm = buildRhythm(base, scoped, now, opts.payday)
  const drift = buildDrift(base, now, opts.from, opts.to)

  return {
    forecast: buildForecast(base, now),
    structure: buildStructure(scoped),
    rhythm,
    merchantDepth: buildMerchantDepth(base, anchor),
    concentration: buildConcentration(scoped),
    aging,
    heatmap: buildHeatmap(base, now),
    drift: drift.items,
    driftMonths: drift.months,
    extraAnomalies: buildExtraAnomalies(base, scoped, now, rhythm.payday, aging),
  }
}
