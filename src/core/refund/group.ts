/**
 * 账单列表的退款父子行聚合（纯函数）。
 *
 * 账本里退款是独立一条（`flowType='refund'`），`refundOf` 指向原支出。
 * 列表要把退款挂到支出下面，先按 `refundOf` 归组；旧数据或手动录的退款
 * 可能还没有 `refundOf`，再用 `pairRefunds` 现算补一次。
 *
 * 只做聚合，不改任何账目：配对结果仍然由 `refund/pair.ts` 的确定性规则决定，
 * 这里不引入新的匹配口径。
 */

import type { Entry } from '../model/types'
import { pairRefunds } from './pair'

export interface RefundGroup {
  expense: Entry
  /** 配到这笔支出的退款，按发生时间升序 */
  refunds: Entry[]
}

export interface RefundGrouping {
  /** expenseId → 组；没有退款的支出不出现在这里 */
  groups: Map<string, RefundGroup>
  /** 找不到父行的退款 */
  unpaired: Entry[]
}

export function groupRefunds(entries: Entry[]): RefundGrouping {
  const expenseById = new Map<string, Entry>()
  for (const entry of entries) {
    if (entry.flowType === 'expense') expenseById.set(entry.id, entry)
  }

  const groups = new Map<string, RefundGroup>()
  const attach = (expenseId: string, refund: Entry): void => {
    const expense = expenseById.get(expenseId)
    if (expense === undefined) return
    const group = groups.get(expenseId) ?? { expense, refunds: [] }
    group.refunds.push(refund)
    groups.set(expenseId, group)
  }

  const pending: Entry[] = []
  for (const entry of entries) {
    if (entry.flowType !== 'refund') continue
    if (entry.refundOf !== undefined && entry.refundOf !== '') {
      // 指向的支出不在本次范围（跨月 / 已删）：不硬挂，留给 unpaired
      if (expenseById.has(entry.refundOf)) attach(entry.refundOf, entry)
      else pending.push(entry)
      continue
    }
    pending.push(entry)
  }

  // 旧数据 / 手录的退款可能还没有 refundOf：用同一套确定性规则现算补一次
  const paired = new Set<string>()
  for (const pair of pairRefunds(entries)) {
    const refund = pending.find((entry) => entry.id === pair.refundId)
    if (refund === undefined) continue
    attach(pair.expenseId, refund)
    paired.add(refund.id)
  }

  for (const group of groups.values()) {
    group.refunds.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
  }

  return {
    groups,
    unpaired: pending.filter((entry) => !paired.has(entry.id)),
  }
}
