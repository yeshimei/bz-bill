/**
 * 退款挂接的额度校验（纯函数）。
 *
 * 手动录入、审核挂接和自动配对都允许把退款挂到某笔支出上，
 * 但额度不能破：同一笔支出的退款合计不能超过原额，
 * 否则父行会算出负的净支出，统计口径就乱了。
 */

import type { Entry } from '../model/types'

/**
 * 已经挂到这笔支出上的退款合计（分）。
 *
 * @param expenseId 目标支出 id
 * @param existing 账本里的退款（可含挂到别的支出上的）
 */
function usedRefundCents(expenseId: string, existing: readonly Entry[]): number {
  let used = 0
  for (const refund of existing) {
    if (refund.flowType !== 'refund') continue
    if (refund.refundOf !== expenseId) continue
    used += refund.amountCents
  }
  return used
}

/**
 * 额度是否够：目标必须是支出、金额必须是正整数分，已用 + 新增不超过原额。
 *
 * 手动挂接、自动配对、写库前复核共用这一套口径，避免三处各写一套后漂移。
 *
 * @param expense 目标支出
 * @param usedCents 已经占用的额度（分），见 `usedRefundCents`
 * @param amountCents 新退款的金额（分）
 */
export function fitsRefundQuota(
  expense: Entry,
  usedCents: number,
  amountCents: number,
): boolean {
  if (expense.flowType !== 'expense') return false
  if (!Number.isInteger(amountCents) || amountCents <= 0) return false
  return usedCents + amountCents <= expense.amountCents
}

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
  return fitsRefundQuota(expense, usedRefundCents(expense.id, existing), amountCents)
}
