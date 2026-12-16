/**
 * 订阅 / 固定支出识别（纯函数）。
 *
 * 用户真正想砍掉的不是「这个月花了多少」，而是「哪些钱每月都在自动走」。
 * 判据刻意保守：同商户、至少 3 次、金额波动 ≤10%、间隔落在周/月/年附近。
 * 宁可不报，也不要把「每周都去同一家便利店」说成订阅。
 */

import type { Entry } from '../model/types'

export type SubscriptionCadence = 'weekly' | 'monthly' | 'yearly'

export interface SubscriptionItem {
  merchantKey: string
  merchant: string
  count: number
  /** 中位金额（分） */
  avgCents: number
  /** 折成每月的金额（分）：周订阅 ×52/12、年订阅 ÷12 */
  monthlyCents: number
  cadence: SubscriptionCadence
  /** 间隔天数，展示用 */
  cadenceDays: number
  lastDate: string
  nextDate: string
  /** 下次扣款已早于参考「今天」：已停扣 / 过期，界面不再显示「下次扣款」 */
  expired: boolean
  /** 这组扣款里出现最多的分类；方案引擎靠它把居住类固定扣款排除掉 */
  categoryId?: string
}

export interface SubscriptionOptions {
  minCount?: number
  /** 金额允许的波动比例，默认 0.1 */
  tolerance?: number
  /** 参考「今天」：只返回下次扣款还没过期的；不传则不过滤 */
  now?: string
}

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_MIN_COUNT = 3
const DEFAULT_TOLERANCE = 0.1

/** 按周期折成每月的金额（分）：周订阅按 52/12 折算 */
export function monthlyCentsOf(avgCents: number, cadence: SubscriptionCadence): number {
  if (cadence === 'weekly') return Math.round((avgCents * 52) / 12)
  if (cadence === 'yearly') return Math.round(avgCents / 12)
  return avgCents
}

/** 一组扣款里出现最多的分类；并列时取金额更大的那个 */
function dominantCategory(group: Entry[]): string | undefined {
  const stat = new Map<string, { count: number; total: number }>()
  for (const entry of group) {
    const id = entry.categoryId
    if (id === undefined || id === '') continue
    const item = stat.get(id) ?? { count: 0, total: 0 }
    item.count += 1
    item.total += entry.amountCents
    stat.set(id, item)
  }
  let best: string | undefined
  let bestCount = 0
  let bestTotal = 0
  for (const [id, item] of stat) {
    if (item.count > bestCount || (item.count === bestCount && item.total > bestTotal)) {
      best = id
      bestCount = item.count
      bestTotal = item.total
    }
  }
  return best
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function addDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(ms)) return date
  const next = new Date(ms + days * DAY_MS)
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2)
}

function cadenceOf(days: number): { cadence: SubscriptionCadence; days: number } | null {
  if (days >= 6 && days <= 8) return { cadence: 'weekly', days: 7 }
  if (days >= 27 && days <= 33) return { cadence: 'monthly', days: 30 }
  if (days >= 360 && days <= 370) return { cadence: 'yearly', days: 365 }
  return null
}

export function detectSubscriptions(
  entries: Entry[],
  opts: SubscriptionOptions = {},
): SubscriptionItem[] {
  const minCount = opts.minCount ?? DEFAULT_MIN_COUNT
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE

  const byMerchant = new Map<string, Entry[]>()
  for (const entry of entries) {
    if (entry.flowType !== 'expense') continue
    const key = entry.merchantKey
    if (key === '') continue
    const list = byMerchant.get(key)
    if (list) list.push(entry)
    else byMerchant.set(key, [entry])
  }

  const items: SubscriptionItem[] = []
  for (const [merchantKey, group] of byMerchant) {
    if (group.length < minCount) continue

    const sorted = [...group].sort((a, b) => a.date.localeCompare(b.date))
    const gaps: number[] = []
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = Date.parse(`${sorted[i - 1]!.date}T00:00:00Z`)
      const next = Date.parse(`${sorted[i]!.date}T00:00:00Z`)
      if (Number.isNaN(prev) || Number.isNaN(next)) continue
      gaps.push(Math.round((next - prev) / DAY_MS))
    }
    if (gaps.length < minCount - 1) continue

    const medianGap = median(gaps)
    const cadence = cadenceOf(medianGap)
    if (cadence === null) continue

    // 间隔的离散度也要小：忽长忽短说明不是固定周期
    const spread = gaps.some((gap) => Math.abs(gap - medianGap) > 5)
    if (spread) continue

    const amounts = sorted.map((entry) => entry.amountCents)
    const avg = median(amounts)
    if (avg <= 0) continue
    const min = Math.min(...amounts)
    const max = Math.max(...amounts)
    if ((max - min) / avg > tolerance) continue

    const last = sorted[sorted.length - 1]!
    const nextDate = addDays(last.date, cadence.days)
    // 过期订阅不丢弃：收进「已过期」一组，标最后扣款日，而不是继续报一个过去的「下次扣款」
    const expired = opts.now !== undefined && nextDate < opts.now
    const categoryId = dominantCategory(sorted)
    items.push({
      merchantKey,
      merchant: last.merchant || merchantKey,
      count: sorted.length,
      avgCents: avg,
      monthlyCents: monthlyCentsOf(avg, cadence.cadence),
      cadence: cadence.cadence,
      cadenceDays: cadence.days,
      lastDate: last.date,
      nextDate,
      expired,
      ...(categoryId === undefined ? {} : { categoryId }),
    })
  }

  // 未过期的排前面、按下次扣款日升序；过期的沉到后面
  return items.sort((a, b) => {
    if (a.expired !== b.expired) return a.expired ? 1 : -1
    return a.nextDate.localeCompare(b.nextDate)
  })
}
