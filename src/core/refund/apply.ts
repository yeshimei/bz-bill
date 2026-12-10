import type { RefundPair } from './pair'
import type { Repo } from '../model/types'
import { fitsRefundQuota } from './attach'

/** 写库时被拒绝的原因。 */
export type RefundPairRejectReason =
  | 'missing-refund'
  | 'not-refund'
  | 'missing-expense'
  | 'not-expense'
  | 'quota-exceeded'

export interface RefundPairRejection {
  refundId: string
  expenseId: string
  reason: RefundPairRejectReason
}

export interface RefundApplyReport {
  /** 真正写进库的条数 */
  applied: number
  /** 没写的配对及原因，供调用方提示 */
  rejected: RefundPairRejection[]
}

/**
 * 把配对结果写回条目。
 *
 * 只写 `refundOf`，不动金额：统计口径仍然是「退款冲减总支出」，
 * 配对只是补归属，方便详情页和异常检测引用原消费。
 *
 * 返回写库报告；`applyRefundPairs` 是只要条数的便捷入口。
 */
export async function applyRefundPairsWithReport(
  repo: Repo,
  pairs: RefundPair[],
): Promise<RefundApplyReport> {
  let applied = 0
  const rejected: RefundPairRejection[] = []
  if (pairs.length === 0) return { applied, rejected }

  // 账本里已经挂出去的额度。写库前必须按库里的现状复核一次：
  // pairRefunds 只看到调用方传进来的快照，写入前账本可能已经变了。
  const entries = await repo.listEntries()
  const usedByExpense = new Map<string, number>()
  for (const entry of entries) {
    if (entry.flowType !== 'refund') continue
    const target = entry.refundOf ?? ''
    if (target === '') continue
    usedByExpense.set(target, (usedByExpense.get(target) ?? 0) + entry.amountCents)
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]))

  for (const pair of pairs) {
    // orphan 不是可写库的配对：只用于账单页的待挂载判定
    if (pair.orphan === true) continue
    const current = await repo.getEntry(pair.refundId)
    if (current === null) {
      rejected.push({
        refundId: pair.refundId,
        expenseId: pair.expenseId,
        reason: 'missing-refund',
      })
      continue
    }
    if (current.flowType !== 'refund') {
      rejected.push({
        refundId: pair.refundId,
        expenseId: pair.expenseId,
        reason: 'not-refund',
      })
      continue
    }
    if (current.refundOf === pair.expenseId) continue
    const target = byId.get(pair.expenseId) ?? null
    if (target === null) {
      rejected.push({
        refundId: pair.refundId,
        expenseId: pair.expenseId,
        reason: 'missing-expense',
      })
      continue
    }
    if (target.flowType !== 'expense') {
      rejected.push({
        refundId: pair.refundId,
        expenseId: pair.expenseId,
        reason: 'not-expense',
      })
      continue
    }

    const used = usedByExpense.get(target.id) ?? 0
    if (!fitsRefundQuota(target, used, current.amountCents)) {
      rejected.push({
        refundId: pair.refundId,
        expenseId: pair.expenseId,
        reason: 'quota-exceeded',
      })
      continue
    }

    // 改挂时先把旧支出上的额度退回去，再记到新支出上
    const previous = current.refundOf ?? ''
    if (previous !== '') {
      const previousUsed = usedByExpense.get(previous) ?? 0
      usedByExpense.set(previous, Math.max(0, previousUsed - current.amountCents))
    }
    await repo.updateEntry(pair.refundId, { refundOf: pair.expenseId })
    usedByExpense.set(target.id, used + current.amountCents)
    applied += 1
  }
  return { applied, rejected }
}

export async function applyRefundPairs(repo: Repo, pairs: RefundPair[]): Promise<number> {
  return (await applyRefundPairsWithReport(repo, pairs)).applied
}
