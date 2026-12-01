import type { Decision, DroppedRecord, Txn } from '../model/types'

/**
 * 把「没入库」的决策连同交易快照收成已忽略记录（纯函数，无 IO）。
 *
 * 提交时调用。txn / decision 都深拷贝：它们是审核页里被用户改来改去的
 * 同一批对象，直接存引用的话，下一次改分类会把历史快照一起改掉。
 */
function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function buildDroppedRecords(
  txns: readonly Txn[],
  decisions: readonly Decision[],
  droppedAt: string,
): DroppedRecord[] {
  const byId = new Map(txns.map((txn) => [txn.id, txn]))
  const out: DroppedRecord[] = []

  for (const decision of decisions) {
    if (decision.action === 'accept') continue
    const txn = byId.get(decision.txnId)
    if (txn === undefined) continue
    out.push({
      id: `d_${txn.id}`,
      batchId: txn.batchId,
      txn: copy(txn),
      decision: copy(decision),
      droppedAt,
    })
  }

  return out
}
