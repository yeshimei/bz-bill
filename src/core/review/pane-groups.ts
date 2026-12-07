/**
 * 审核页三档的「卡片」分组。纯函数，无 IO。
 *
 * 原型把一档拆成若干张卡：黄档按商户、橙档按删除理由、绿档按商户。
 * 一张卡就是「一次决定」的单位——用户点一次「确认本组」，整组就过了。
 *
 * 和 `merchant-groups.ts` 的区别：那个只收 `merchant_unknown`，
 * 是给旧版黄区逐行列表用的；这里收「这一档里所有还能改的行」，
 * 包括词典命中、置信度 0.82 的商户——真实账单里正是这些人占了大多数，
 * 不聚合他们，用户就得为同一个拼多多滑 76 次。
 */

import { tierOf } from './tier'

import type { Decision, DropReason, FlowType, ReviewAction, ReviewTier, Txn } from '../model/types'

/** 一档里的三档之一 */
export type PaneKey = 'yellow' | 'orange' | 'green'

/** 卡片里的一笔统计（支出 / 退款 / 收入） */
export interface PaneSum {
  kind: 'out' | 'refund' | 'in'
  flowType: FlowType
  count: number
  cents: number
}

export interface PaneGroup {
  /** 稳定 key，UI 用它记「展开到第几笔」 */
  key: string
  /** 卡片标题：商户名，或橙档的理由文案 key */
  name: string
  /** 橙档专用：这组为什么被判成「不进收支」 */
  dropReason?: DropReason
  txnIds: string[]
  count: number
  sums: PaneSum[]
  /** 橙档：组内当前有多少笔是「删」 */
  dropCount: number
  /** 橙档：组内当前有多少笔是「留」 */
  keepCount: number
  /** 组里所有行都确认过了 */
  confirmed: boolean
  /** 组里还留着没确认的行数 */
  pending: number
  /** 需要提醒的风险（部分退款组） */
  risky: boolean
  /** 组内出现过的分类（黄档下拉的默认值） */
  categoryId?: string
  subCategoryId?: string
}

/** 某一笔算哪一档。默认实时算；UI 传「进档时的档位」避免行当场跳档 */
export type TierLookup = (decision: Decision) => ReviewTier

export const defaultTierLookup: TierLookup = (decision) => tierOf(decision)

/**
 * 用「进档时的档位」查。
 *
 * 橙档点「留」会把 action 从 drop 改成 accept，实时算的话这一笔当场变成
 * 黄档或绿档，从橙档消失——用户刚点完就找不到它了。分组必须按进档时
 * 的档位来，改完留在原地显示「留」，提交时才真正换档。
 */
export function fixedTierLookup(
  map: ReadonlyMap<string, ReviewTier>,
): TierLookup {
  return (decision) => map.get(decision.txnId) ?? tierOf(decision)
}

function sumOf(flowType: FlowType): PaneSum['kind'] {
  if (flowType === 'refund') return 'refund'
  if (flowType === 'income') return 'in'
  return 'out'
}

/** 一张卡按「支出 / 退款 / 收入」分别数笔数与金额 */
function accumulateSums(txns: readonly Txn[]): PaneSum[] {
  const order: PaneSum['kind'][] = ['out', 'refund', 'in']
  const buckets = new Map<PaneSum['kind'], PaneSum>()
  for (const kind of order) {
    buckets.set(kind, { kind, flowType: kind === 'out' ? 'expense' : kind === 'refund' ? 'refund' : 'income', count: 0, cents: 0 })
  }

  for (const txn of txns) {
    const bucket = buckets.get(sumOf(txn.flowType))
    if (bucket === undefined) continue
    bucket.count += 1
    bucket.cents += txn.amountCents
  }

  return order.map((kind) => buckets.get(kind)!).filter((sum) => sum.count > 0)
}

/** 黄档/绿档：按「钱的方向 + 商户」聚合，跟旧 groupByMerchant 的 key 口径一致 */
function merchantKeyOf(txn: Txn): string {
  return `${txn.flowType}\u0000${txn.merchantKey}`
}

/**
 * 某一档里，这一笔归哪张卡。
 *
 * 返回 null 表示「不归任何卡」——没有商户名的行单独一行画，
 * 硬塞进一张叫「（空）」的卡里只会让人以为它们是同一家店。
 */
function cardKeyOf(txn: Txn, pane: PaneKey, decision: Decision): string | null {
  if (pane === 'orange') {
    return `reason\u0000${decision.dropReason ?? 'other'}`
  }
  if (txn.merchantKey.trim() === '') return null
  return merchantKeyOf(txn)
}

export interface GroupPaneInput {
  txns: readonly Txn[]
  decisions: readonly Decision[]
  pane: PaneKey
  /** 归属判定；不传就按当前 action/置信度实时算 */
  tierOfRow?: TierLookup
}

/**
 * 把一档分成卡片，按笔数降序。
 *
 * 排序跟旧版一致（笔数多的在前），用户扫一眼就知道先处理哪个大头。
 */
export function groupPane(input: GroupPaneInput): PaneGroup[] {
  const { txns, decisions, pane } = input
  const tierOfRow = input.tierOfRow ?? defaultTierLookup

  const txnById = new Map<string, Txn>()
  for (const txn of txns) txnById.set(txn.id, txn)

  interface Acc {
    key: string
    name: string
    dropReason?: DropReason
    txns: Txn[]
    decisions: Decision[]
    categoryId?: string
    subCategoryId?: string
  }

  const buckets = new Map<string, Acc>()

  for (const decision of decisions) {
    if (tierOfRow(decision) !== (pane as ReviewTier)) continue

    const txn = txnById.get(decision.txnId)
    if (txn === undefined) continue

    const key = cardKeyOf(txn, pane, decision)
    if (key === null) continue

    let acc = buckets.get(key)
    if (acc === undefined) {
      acc = {
        key,
        name: pane === 'orange' ? '' : txn.merchant,
        ...(pane === 'orange' ? { dropReason: decision.dropReason } : {}),
        txns: [],
        decisions: [],
      }
      buckets.set(key, acc)
    }

    acc.txns.push(txn)
    acc.decisions.push(decision)

    if (acc.categoryId === undefined && txn.categoryId !== undefined && txn.categoryId !== '') {
      acc.categoryId = txn.categoryId
      if (txn.subCategoryId !== undefined && txn.subCategoryId !== '') {
        acc.subCategoryId = txn.subCategoryId
      }
    }
  }

  const groups: PaneGroup[] = []
  for (const acc of buckets.values()) {
    const dropCount = acc.decisions.filter((decision) => decision.action === 'drop').length
    const keepCount = acc.decisions.length - dropCount
    const pending = acc.decisions.filter((decision) => decision.state !== 'confirmed').length

    const group: PaneGroup = {
      key: acc.key,
      name: acc.name,
      txnIds: acc.txns.map((txn) => txn.id),
      count: acc.txns.length,
      sums: accumulateSums(acc.txns),
      dropCount,
      keepCount,
      confirmed: pending === 0,
      pending,
      // 部分退款组：整笔删掉会让净支出少算，必须提醒
      risky: pane === 'orange' && acc.dropReason === 'refunded',
    }
    if (acc.dropReason !== undefined) group.dropReason = acc.dropReason
    if (acc.categoryId !== undefined) group.categoryId = acc.categoryId
    if (acc.subCategoryId !== undefined) group.subCategoryId = acc.subCategoryId
    groups.push(group)
  }

  groups.sort(
    (a, b) =>
      b.count - a.count ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  )

  return groups
}

/** 这一档当前还有多少笔没定（橙档按「没确认」算，黄档同） */
export function pendingOf(
  decisions: readonly Decision[],
  pane: PaneKey,
  tierOfRow: TierLookup = defaultTierLookup,
): number {
  let count = 0
  for (const decision of decisions) {
    if (tierOfRow(decision) !== (pane as ReviewTier)) continue
    if (decision.state !== 'confirmed') count += 1
  }
  return count
}

/** 这一档一共多少笔（不管确认没确认） */
export function totalOf(
  decisions: readonly Decision[],
  pane: PaneKey,
  tierOfRow: TierLookup = defaultTierLookup,
): number {
  let count = 0
  for (const decision of decisions) {
    if (tierOfRow(decision) === (pane as ReviewTier)) count += 1
  }
  return count
}

/** 组内动作分布，UI 用来显示「现在：删 N · 留 M」 */
export function actionTally(decisions: readonly Decision[]): Partial<Record<ReviewAction, number>> {
  const tally: Partial<Record<ReviewAction, number>> = {}
  for (const decision of decisions) {
    tally[decision.action] = (tally[decision.action] ?? 0) + 1
  }
  return tally
}
