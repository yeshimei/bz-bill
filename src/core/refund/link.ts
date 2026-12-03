/**
 * 把一条已入库的退款挂到指定支出上。
 *
 * 手动录入和审核页都走这一条路径，保证两处的校验口径一致：
 * 目标必须是支出、退款必须存在、已退合计加这笔不能超过原额。
 */

import type { Repo } from '../model/types'
import { canAttachRefund } from './attach'

export async function linkRefund(
  repo: Repo,
  refundEntryId: string,
  expenseId: string,
): Promise<boolean> {
  const target = await repo.getEntry(expenseId)
  if (target === null || target.flowType !== 'expense') return false

  const refund = await repo.getEntry(refundEntryId)
  if (refund === null || refund.flowType !== 'refund') return false

  const all = await repo.listEntries()
  const existing = all.filter(
    (entry) =>
      entry.flowType === 'refund' &&
      entry.refundOf === expenseId &&
      entry.id !== refundEntryId,
  )
  if (!canAttachRefund(target, existing, refund.amountCents)) return false

  await repo.updateEntry(refundEntryId, { refundOf: expenseId })
  return true
}
