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
import { buildTransferCards } from './counterparty'

import type { ConflictPair } from './conflict'
import type { TransferCard } from './counterparty'
import type { Decision, DropReason, FlowType, ReviewAction, ReviewTier, Txn } from '../model/types'

/** 审核页的四档之一 */
export type PaneKey = 'red' | 'yellow' | 'orange' | 'green'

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
  /** 红档专用：每一笔冲突的「库里那条 / 这次这条」 */
  conflicts?: ConflictPair[]
  /**
   * 橙档转账卡：同一个人（或同一类账户搬运）一张卡。
   *
   * 有这张卡时卡头名字、汇总、按钮都不走「理由卡」那一套，
   * 由 `counterparty.ts` 给出的口径建议与影响预览接管。
   */
  transfer?: TransferCard
}

/** 某一笔算哪一档。默认实时算；UI 传「进档时的档位」避免行当场跳档 */
export type TierLookup = (decision: Decision) => ReviewTier

export const defaultTierLookup: TierLookup = (decision) => tierOf(decision)

/**
 * 没有商户名的行归到同一张「未识别」卡。
 *
 * 以前这种行直接 return null 被丢掉：卡片里看不见，但档位计数照算，
 * 用户看到「还剩 N 笔」却找不到人，点「全部确认」时它又被静默入库（P1-11）。
 * `\u0000` 前缀避开真实商户名，按钱的方向再分一次（支出和退款不能一起处理）。
 */
const UNNAMED_CARD_KEY = '\u0000unrecognized'

/**
 * 红档只聚一张卡：每一笔都是「同一个单号对不上」，没有按商户再分的意义，
 * 用户要逐笔决定以哪边为准。
 */
const CONFLICT_CARD_KEY = '\u0000conflict'

/**
 * 归到「转账卡」的删除理由。
 *
 * 这四种都是「钱还在自己名下来回」或「人对人」，按理由整组删是一刀切：
 * 亲戚给的钱、收的房租、卖二手收的款会被一起抹掉。它们改成按对方拆卡，
 * 一组回答一个问题。`refunded` / `closed` 这类不属于此列。
 */
const TRANSFER_REASONS: readonly DropReason[] = [
  'transfer',
  'wealth',
  'card_repay',
  'self_transfer',
]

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

/** 某一档里，这一笔归哪张卡 */
function cardKeyOf(txn: Txn, pane: PaneKey, decision: Decision): string {
  if (pane === 'red') return CONFLICT_CARD_KEY
  if (pane === 'orange') {
    return `reason\u0000${decision.dropReason ?? 'other'}`
  }
  if (txn.merchantKey.trim() === '') return `${txn.flowType}\u0000${UNNAMED_CARD_KEY}`
  return merchantKeyOf(txn)
}

export interface GroupPaneInput {
  txns: readonly Txn[]
  decisions: readonly Decision[]
  pane: PaneKey
  /** 归属判定；不传就按当前 action/置信度实时算 */
  tierOfRow?: TierLookup
  /** 红档专用：txnId → 两边快照 */
  conflicts?: ReadonlyMap<string, ConflictPair>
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
  /** 橙档里按对方重新拆卡的决策（transfer / wealth / card_repay / self_transfer） */
  const transferDecisions: Decision[] = []

  for (const decision of decisions) {
    if (tierOfRow(decision) !== (pane as ReviewTier)) continue

    const txn = txnById.get(decision.txnId)
    if (txn === undefined) continue

    if (
      pane === 'orange' &&
      decision.dropReason !== undefined &&
      TRANSFER_REASONS.includes(decision.dropReason)
    ) {
      transferDecisions.push(decision)
      continue
    }

    const key = cardKeyOf(txn, pane, decision)

    let acc = buckets.get(key)
    if (acc === undefined) {
      acc = {
        key,
        name: pane === 'orange' || pane === 'red' ? '' : txn.merchant,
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

    if (pane === 'red') {
      const pairs: ConflictPair[] = []
      for (const txn of acc.txns) {
        const pair = input.conflicts?.get(txn.id)
        if (pair !== undefined) pairs.push(pair)
      }
      if (pairs.length > 0) group.conflicts = pairs
    }

    groups.push(group)
  }

  // 橙档的个人往来：按对方拆卡，一张卡只回答「这组算支出还是收入」
  if (transferDecisions.length > 0) {
    const cardTxns: Txn[] = []
    const decisionOf = new Map<string, Decision>()
    for (const decision of transferDecisions) {
      const txn = txnById.get(decision.txnId)
      if (txn === undefined) continue
      cardTxns.push(txn)
      decisionOf.set(decision.txnId, decision)
    }

    for (const card of buildTransferCards(cardTxns)) {
      const rows = card.rows
      const cardDecisions = rows
        .map((row) => decisionOf.get(row.txnId))
        .filter((item): item is Decision => item !== undefined)
      if (cardDecisions.length === 0) continue

      const dropCount = cardDecisions.filter((decision) => decision.action === 'drop').length
      const pending = cardDecisions.filter((decision) => decision.state !== 'confirmed').length
      const group: PaneGroup = {
        key: `\u0000cp\u0000${card.key}`,
        name: card.name,
        txnIds: rows.map((row) => row.txnId),
        count: rows.length,
        // 转账卡的摘要在渲染时按「转出 / 转入 / 本金」重算：写成「支出」会误导
        sums: [],
        dropCount,
        keepCount: cardDecisions.length - dropCount,
        confirmed: pending === 0,
        pending,
        risky: false,
        transfer: card,
      }
      // 组里选过分类就带出来：确认支出 / 收入时分类 pill 要显示已选的那一个
      for (const row of rows) {
        const txn = txnById.get(row.txnId)
        if (txn?.categoryId === undefined || txn.categoryId === '') continue
        group.categoryId = txn.categoryId
        if (txn.subCategoryId !== undefined && txn.subCategoryId !== '') {
          group.subCategoryId = txn.subCategoryId
        }
        break
      }
      groups.push(group)
    }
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

// ── 待办分组流转 ──

/** 还有待办的分组，保持展示顺序 */
export function pendingGroups(groups: readonly PaneGroup[]): PaneGroup[] {
  return groups.filter((group) => group.pending > 0)
}

/**
 * 确认当前组之后，下一个有待办的分组 key。
 *
 * `currentKey` 为 null 或不在列表里 → 第一个有待办的组；当前组已是最后一个
 * 有待办的 → null（留在本档空态，不硬跳）。
 */
export function nextPendingGroupKey(
  groups: readonly PaneGroup[],
  currentKey: string | null,
): string | null {
  const pending = pendingGroups(groups)
  if (pending.length === 0) return null
  if (currentKey === null) return pending[0]!.key

  const index = pending.findIndex((group) => group.key === currentKey)
  if (index === -1) return pending[0]!.key
  return pending[index + 1]?.key ?? null
}

/** 档间流转的固定顺序：先判断、再留意、再冲突，绿档不用处理 */
const PANE_ORDER: readonly PaneKey[] = ['yellow', 'orange', 'red', 'green']

/**
 * 处理完当前档后，下一个有待办的档。
 *
 * 先从当前档往后找；后面都空了再绕回开头（比如红档清完、黄档还挂着）。
 * 没有任何有待办的档 → null。
 */
export function nextPendingPane(
  panes: ReadonlyArray<{ key: PaneKey; pending: number }>,
  current: PaneKey,
): PaneKey | null {
  const pendingByKey = new Map(panes.map((pane) => [pane.key, pane.pending]))
  const start = PANE_ORDER.indexOf(current)
  const rotated = [...PANE_ORDER.slice(start + 1), ...PANE_ORDER.slice(0, start + 1)]
  for (const key of rotated) {
    if (key === current) continue
    if ((pendingByKey.get(key) ?? 0) > 0) return key
  }
  return null
}
