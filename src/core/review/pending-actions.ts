/**
 * 单笔处理待审核流水（工作台卡片内联确认 / 忽略）。
 *
 * 与审核页批量提交共用 commitDecisions 和 buildDroppedRecords，
 * 处理完把这一笔从待审批次里摘掉；批次空了就返回 null 交给调用方移除。
 */
import type { Decision, Repo, Txn } from '../model/types'
import type { ImportResult } from '../pipeline/import'
import { commitDecisions } from '../pipeline/commit'
import { buildDroppedRecords } from './dropped'

export type PendingAction = 'confirm' | 'ignore'

export interface PendingResolution {
  ok: boolean
  /** 处理后的剩余批次；null = 该批已经全部处理完，应从队列移除 */
  batch: ImportResult | null
  added: number
  dropped: number
}

export async function resolvePendingTxn(
  batch: ImportResult,
  txnId: string,
  action: PendingAction,
  repo: Repo,
  now: () => string = () => new Date().toISOString(),
): Promise<PendingResolution> {
  const id = String(txnId ?? '').trim()
  const txn = batch.txns.find((item) => item.id === id)
  const current = batch.decisions.find((item) => item.txnId === id)
  if (!txn || !current) {
    return { ok: false, batch, added: 0, dropped: 0 }
  }

  const decision: Decision = action === 'confirm'
    ? { ...current, action: 'accept', state: 'confirmed' }
    : { ...current, action: 'drop', state: 'confirmed' }

  let added = 0
  let dropped = 0
  if (action === 'confirm') {
    const result = await commitDecisions([txn], [decision], repo, now)
    added = result.added
  } else {
    const records = buildDroppedRecords([txn], [decision], now())
    if (records.length > 0) await repo.putDropped(records)
    dropped = records.length
  }

  const txns = batch.txns.filter((item) => item.id !== id)
  const decisions = batch.decisions.filter((item) => item.txnId !== id)
  const next = txns.length === 0 || decisions.length === 0
    ? null
    : { ...batch, txns, decisions }

  return { ok: true, batch: next, added, dropped }
}
