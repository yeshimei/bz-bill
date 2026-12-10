/**
 * 退款挂载状态判定（纯函数，无 IO）。
 *
 * - `pending`：没挂原账单，规则也还没配上；
 * - `auto`：已挂，且确定性规则重算仍会配到同一笔——即本次自动挂上的；
 * - `manual`：已挂，但规则配不到——是用户（或手工录入表单）指定的。
 *
 * 不另落库「自动 / 手动」标记：用全表确定性配对结果反推，规则没变结论就不变。
 */
import type { Entry } from '../model/types'
import type { RefundPair } from './pair'

export type RefundLinkStatus = 'pending' | 'auto' | 'manual'

export function refundLinkStatus(refund: Entry, pairs: RefundPair[]): RefundLinkStatus {
  const target = refund.refundOf ?? ''
  if (target === '') return 'pending'
  // 指向的支出已被删除：按待挂载处理，否则会被当成「手动挂接」，
  // 既不显示挂接入口，也没有可显示的原账可选。
  if (pairs.some((pair) => pair.refundId === refund.id && pair.orphan === true)) return 'pending'
  const matched = pairs.some((pair) => pair.refundId === refund.id && pair.expenseId === target)
  return matched ? 'auto' : 'manual'
}

/**
 * 待挂载退款：没挂原账单、且规则本次也配不出来的那些。
 *
 * `refundOf` 指向的支出已被删除的孤儿退款也算待挂载——它挂着一条失效的
 * `refundOf`，账单页既不放进日常列表（找不到父行），也不进待挂载区（原判定
 * 只看空 `refundOf`），最后只剩「计入净支出却看不见」这一种状态。
 */
export function pendingRefunds(refunds: Entry[], pairs: RefundPair[]): Entry[] {
  const pairedIds = new Set(pairs.filter((pair) => pair.orphan !== true).map((pair) => pair.refundId))
  const orphanIds = new Set(pairs.filter((pair) => pair.orphan === true).map((pair) => pair.refundId))
  return refunds.filter(
    (item) =>
      orphanIds.has(item.id) || ((item.refundOf ?? '') === '' && !pairedIds.has(item.id)),
  )
}
