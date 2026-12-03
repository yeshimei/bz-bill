/**
 * 退款挂接的额度校验（纯函数）。
 *
 * 手动录入和审核挂接都允许用户指定「这笔退款冲的是哪笔支出」。
 * 指定是手动的，但额度不能破：同一笔支出的退款合计不能超过原额，
 * 否则父行会算出负的净支出，统计口径就乱了。
 */

import type { Entry } from '../model/types'

/**
 * 这笔退款能不能挂到 `expense` 上。
 *
 * @param expense 目标支出
 * @param existing 账本里已经挂到这笔支出上的退款
 * @param amountCents 新退款的金额（分）
 */
export function canAttachRefund(
  expense: Entry,
  existing: readonly Entry[],
  amountCents: number,
): boolean {
  if (expense.flowType !== 'expense') return false
  if (!Number.isInteger(amountCents) || amountCents <= 0) return false

  let used = 0
  for (const refund of existing) {
    if (refund.flowType !== 'refund') continue
    if (refund.refundOf !== expense.id) continue
    used += refund.amountCents
  }
  return used + amountCents <= expense.amountCents
}
