/**
 * 可优化空间方案（纯核心，无 IO）。
 *
 * 规则全部固化、可解释，数字只从账本算，模型碰不到：
 * - 高频小额商户：30 天窗口内每周至少 4 次、单笔均价 ≤100 元、非刚性分类，
 *   把频次压到每周 3 次，差额就是估算可省金额；
 * - 未过期且非刚性的自动续费：按月化金额计入，建议评估停用；
 * - 过期订阅不再扣款、居住/医疗/教育/通讯等刚性分类不碰。
 *
 * 「可省多少」是估算，卡片上会写明是按规则算的，不是承诺。
 */

import { baseCentsOf } from '../ledger/currency'
import { localDateString } from '../util/local-date'
import { detectSubscriptions } from './subscriptions'

import type { Entry } from '../model/types'
import type { SubscriptionCadence, SubscriptionItem } from './subscriptions'

export type PlanCandidateKind = 'merchant' | 'subscription'

export type PlanReason = 'big' | 'frequent' | 'replaceable' | 'subscription'

export interface PlanCandidate {
  id: string
  kind: PlanCandidateKind
  name: string
  /** 当前每月（30 天窗口）估算支出（分） */
  currentCents: number
  /** 按规则估算可减少的月金额（分） */
  savingCents: number
  reasons: PlanReason[]
  count?: number
  perWeek?: number
  targetPerWeek?: number
  avgCents?: number
  categoryId?: string
  cadence?: SubscriptionCadence
}

export interface SpendPlan {
  windowFrom: string
  windowTo: string
  candidates: PlanCandidate[]
  totalSavingCents: number
  monthlySpendCents: number
  priority: PlanCandidate | null
}

export interface SpendPlanOptions {
  now?: string
  subs?: SubscriptionItem[]
}

/** 模型能点的方案块：只认 kind 与本地 id，不带任何数字 */
export type PlanBlock = { kind: 'total' } | { kind: 'priority'; id?: string }

/** 解析 ```plan 代码块；脏 JSON 一律返回 null，不抛错 */
export function parsePlanSpec(raw: string): PlanBlock | null {
  if (typeof raw !== 'string') return null
  const text = raw
    .trim()
    .replace(/^```(?:json|plan)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  if (text === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (record.kind === 'total') return { kind: 'total' }
  if (record.kind === 'priority') {
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    return id === '' ? { kind: 'priority' } : { kind: 'priority', id }
  }
  return null
}

/** 方案窗口：截止今天的最近 30 天 */
const PLAN_WINDOW_DAYS = 30
/** 高频小额商户：每周最多压到 3 次 */
const TARGET_PER_WEEK = 3
/** 单笔均价超过 100 元的商户不按「高频小额」处理 */
const SMALL_TICKET_CENTS = 10_000
/** 估算能省不足 50 元/月的不进方案 */
const MIN_SAVING_CENTS = 5_000
/** 理由「替换成本低」的单笔门槛：≤50 元 */
const REPLACEABLE_TICKET_CENTS = 5_000
/** 理由「金额大」的月省门槛：≥100 元 */
const BIG_SAVING_CENTS = 10_000
/** 方案最多列几项 */
const MAX_CANDIDATES = 4

const RIGID_ROOTS: readonly string[] = ['cat_housing', 'cat_medical', 'cat_education', 'cat_telecom']

function isRigid(categoryId: string | undefined): boolean {
  if (categoryId === undefined || categoryId === '') return false
  return RIGID_ROOTS.some((root) => categoryId === root || categoryId.startsWith(`${root}_`))
}

/** `YYYY-MM-DD` 前后挪 n 天 */
function shiftDays(iso: string, delta: number): string {
  const time = Date.parse(`${iso}T00:00:00Z`)
  if (Number.isNaN(time)) return iso
  return new Date(time + delta * 86_400_000).toISOString().slice(0, 10)
}

/** 外币未折算的账不进方案：和统计口径保持一致 */
function baseEntries(entries: Entry[]): Entry[] {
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

interface MerchantAcc {
  merchant: string
  count: number
  expenseTotal: number
  refundTotal: number
  categories: Map<string, number>
}

export function buildSpendPlan(entries: Entry[], opts: SpendPlanOptions = {}): SpendPlan {
  const now = (opts.now ?? localDateString()).slice(0, 10)
  const windowTo = now
  const windowFrom = shiftDays(windowTo, -(PLAN_WINDOW_DAYS - 1))
  const base = baseEntries(entries)
  const scoped = base.filter((entry) => entry.date >= windowFrom && entry.date <= windowTo)
  const subs = opts.subs ?? detectSubscriptions(base, { now })

  let monthlySpend = 0
  const byMerchant = new Map<string, MerchantAcc>()
  for (const entry of scoped) {
    if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
    const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
    monthlySpend += delta
    if (entry.flowType !== 'expense') continue
    const key = entry.merchantKey
    const acc = byMerchant.get(key) ?? {
      merchant: entry.merchant.trim() === '' ? entry.merchantKey : entry.merchant,
      count: 0,
      expenseTotal: 0,
      refundTotal: 0,
      categories: new Map<string, number>(),
    }
    acc.count += 1
    acc.expenseTotal += entry.amountCents
    const categoryId = entry.categoryId ?? ''
    if (categoryId !== '') acc.categories.set(categoryId, (acc.categories.get(categoryId) ?? 0) + 1)
    byMerchant.set(key, acc)
  }
  // 退款从对应商户的净额里扣（按商户名匹配，与账本口径一致）
  for (const entry of scoped) {
    if (entry.flowType !== 'refund') continue
    const acc = byMerchant.get(entry.merchantKey)
    if (acc !== undefined) acc.refundTotal += entry.amountCents
  }
  monthlySpend = Math.max(0, monthlySpend)

  const candidates: PlanCandidate[] = []
  const subKeys = new Set<string>()
  for (const item of subs) {
    if (!item.expired && item.monthlyCents > 0) subKeys.add(item.merchantKey)
  }

  for (const [key, acc] of byMerchant) {
    if (subKeys.has(key)) continue
    if (acc.count === 0) continue
    const avgCents = Math.round(acc.expenseTotal / acc.count)
    if (avgCents > SMALL_TICKET_CENTS) continue
    const weekly = Math.round((acc.count * 7) / PLAN_WINDOW_DAYS)
    if (weekly < TARGET_PER_WEEK + 1) continue

    let dominant = ''
    let dominantCount = 0
    for (const [categoryId, count] of acc.categories) {
      if (count > dominantCount) {
        dominant = categoryId
        dominantCount = count
      }
    }
    if (isRigid(dominant)) continue

    const net = Math.max(0, acc.expenseTotal - acc.refundTotal)
    const targetCount = Math.round((TARGET_PER_WEEK * PLAN_WINDOW_DAYS) / 7)
    const saving = net - avgCents * targetCount
    if (saving < MIN_SAVING_CENTS) continue

    const reasons: PlanReason[] = ['frequent']
    if (saving >= BIG_SAVING_CENTS) reasons.push('big')
    if (avgCents <= REPLACEABLE_TICKET_CENTS) reasons.push('replaceable')

    candidates.push({
      id: `merchant:${key}`,
      kind: 'merchant',
      name: acc.merchant,
      currentCents: net,
      savingCents: saving,
      reasons,
      count: acc.count,
      perWeek: weekly,
      targetPerWeek: TARGET_PER_WEEK,
      avgCents,
      ...(dominant === '' ? {} : { categoryId: dominant }),
    })
  }

  for (const item of subs) {
    if (item.expired || item.monthlyCents <= 0) continue
    if (isRigid(item.categoryId)) continue
    const reasons: PlanReason[] = ['subscription']
    if (item.monthlyCents >= BIG_SAVING_CENTS) reasons.push('big')
    candidates.push({
      id: `sub:${item.merchantKey}`,
      kind: 'subscription',
      name: item.merchant,
      currentCents: item.monthlyCents,
      savingCents: item.monthlyCents,
      reasons,
      cadence: item.cadence,
      count: item.count,
      ...(item.categoryId === undefined ? {} : { categoryId: item.categoryId }),
    })
  }

  candidates.sort((a, b) => b.savingCents - a.savingCents || a.id.localeCompare(b.id))
  const listed = candidates.slice(0, MAX_CANDIDATES)
  const totalSaving = listed.reduce((sum, item) => sum + item.savingCents, 0)

  return {
    windowFrom,
    windowTo,
    candidates: listed,
    totalSavingCents: totalSaving,
    monthlySpendCents: monthlySpend,
    priority: listed[0] ?? null,
  }
}
