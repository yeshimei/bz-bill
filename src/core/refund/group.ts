/**
 * 账单列表的退款父子行聚合（纯函数）。
 *
 * 账本里退款是独立一条（`flowType='refund'`），`refundOf` 指向原支出。
 * 列表要把退款挂到支出下面，先按 `refundOf` 归组；旧数据或手动录的退款
 * 可能还没有 `refundOf`，再用 `pairRefunds` 现算补一次。
 *
 * 只做聚合，不改任何账目：配对结果仍然由 `refund/pair.ts` 的确定性规则决定，
 * 这里不引入新的匹配口径。
 *
 * `entries` 是当前要展示的一段（比如某个月），`allEntries` 是全账本：
 * 跨月退款在展示段里找不到父行，但要在 `allEntries` 里查出来，
 * 才能在退款行上写「冲销 11-28 的支出」。
 */

import type { Entry } from '../model/types'
import { pairRefunds, type RefundPair } from './pair'

export interface RefundGroup {
  expense: Entry
  /** 配到这笔支出的退款，按发生时间升序 */
  refunds: Entry[]
}

export interface RefundGrouping {
  /** expenseId → 组；没有退款的支出不出现在这里 */
  groups: Map<string, RefundGroup>
  /** 找不到父行的退款（含跨月：父行在 allEntries 里但不在展示段） */
  unpaired: Entry[]
  /** 未配对退款能查到的父行：refundId → expense（跨月时用来说明冲销对象） */
  externalParents: Map<string, Entry>
}

export function groupRefunds(
  entries: Entry[],
  allEntries: Entry[] = entries,
  pairs?: RefundPair[],
): RefundGrouping {
  const expenseById = new Map<string, Entry>()
  for (const entry of allEntries) {
    if (entry.flowType === 'expense') expenseById.set(entry.id, entry)
  }
  const inRange = new Set(entries.map((entry) => entry.id))

  const groups = new Map<string, RefundGroup>()
  const attach = (expenseId: string, refund: Entry): void => {
    const expense = expenseById.get(expenseId)
    if (expense === undefined) return
    const group = groups.get(expenseId) ?? { expense, refunds: [] }
    group.refunds.push(refund)
    groups.set(expenseId, group)
  }

  const pending: Entry[] = []
  const externalParents = new Map<string, Entry>()

  for (const entry of entries) {
    if (entry.flowType !== 'refund') continue
    if (entry.refundOf !== undefined && entry.refundOf !== '') {
      const parent = expenseById.get(entry.refundOf)
      // 指向的支出已删除：不硬挂，留给 unpaired
      if (parent === undefined) {
        pending.push(entry)
        continue
      }
      if (inRange.has(parent.id)) attach(parent.id, entry)
      else {
        pending.push(entry)
        externalParents.set(entry.id, parent)
      }
      continue
    }
    pending.push(entry)
  }

  // 旧数据 / 手录的退款可能还没有 refundOf：用同一套确定性规则现算补一次。
  // 配对要在全账本里算，否则跨月的父行找不到。调用方可以传入缓存好的配对
  // 结果（列表重绘时复用）；不传才当场对全表跑一遍。
  const pendingById = new Map(pending.map((entry) => [entry.id, entry]))
  const paired = new Set<string>()
  for (const pair of pairs ?? pairRefunds(allEntries)) {
    const refund = pendingById.get(pair.refundId)
    if (refund === undefined) continue
    const parent = expenseById.get(pair.expenseId)
    if (parent === undefined) continue
    if (inRange.has(parent.id)) {
      attach(parent.id, refund)
      paired.add(refund.id)
    } else {
      externalParents.set(refund.id, parent)
    }
  }

  for (const group of groups.values()) {
    group.refunds.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
  }

  return {
    groups,
    unpaired: pending.filter((entry) => !paired.has(entry.id)),
    externalParents,
  }
}
