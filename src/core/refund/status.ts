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
  const matched = pairs.some((pair) => pair.refundId === refund.id && pair.expenseId === target)
  return matched ? 'auto' : 'manual'
}

/** 待挂载退款：没挂原账单，且规则本次也配不出来的那些 */
export function pendingRefunds(refunds: Entry[], pairs: RefundPair[]): Entry[] {
  const pairedIds = new Set(pairs.map((pair) => pair.refundId))
  return refunds.filter((item) => (item.refundOf ?? '') === '' && !pairedIds.has(item.id))
}
