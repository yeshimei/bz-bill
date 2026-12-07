/**
 * 把一条已入库的退款挂到指定支出上。
 *
 * 手动录入和审核页都走这一条路径，保证两处的校验口径一致：
 * 目标必须是支出、退款必须存在、已退合计加这笔不能超过原额。
 */

import type { Entry, Repo } from '../model/types'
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

/** 审核页提交前用户指定的挂接：待入库的退款 txn → 已入库的支出 entry */
export interface RefundLinkRequest {
  txnId: string
  expenseEntryId: string
}

/** 挂接失败的原因，UI 映射成人话 */
export type RefundLinkFailureReason = 'not-written' | 'missing-parent' | 'over-limit'

export interface RefundLinkOutcome {
  linked: number
  failed: { txnId: string; reason: RefundLinkFailureReason }[]
}

export async function linkRefundsAfterCommit(
  repo: Repo,
  batchId: string,
  requests: readonly RefundLinkRequest[],
): Promise<RefundLinkOutcome> {
  if (requests.length === 0) return { linked: 0, failed: [] }

  // 提交之后才按 txnId 反查：退款条目这时才存在（id 是 e_<txnId>，
  // 但不能假设，必须按批次里的 txnId 找，跳过被跳过的重复）
  const entries = await repo.listEntries({ batchId })
  const byTxnId = new Map<string, Entry>()
  for (const entry of entries) {
    if (entry.txnId !== undefined) byTxnId.set(entry.txnId, entry)
  }

  const failed: RefundLinkOutcome['failed'] = []
  let linked = 0

  for (const request of requests) {
    const refund = byTxnId.get(request.txnId)
    if (refund === undefined || refund.flowType !== 'refund') {
      failed.push({ txnId: request.txnId, reason: 'not-written' })
      continue
    }

    const parent = await repo.getEntry(request.expenseEntryId)
    if (parent === null || parent.flowType !== 'expense') {
      failed.push({ txnId: request.txnId, reason: 'missing-parent' })
      continue
    }

    // 超额 / 父行已删都由 linkRefund 统一校验，这里只把原因拆开给 UI
    const ok = await linkRefund(repo, refund.id, parent.id)
    if (!ok) {
      failed.push({ txnId: request.txnId, reason: 'over-limit' })
      continue
    }
    linked += 1
  }

  return { linked, failed }
}
