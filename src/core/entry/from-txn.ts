import type { Entry, Txn } from '../model/types'

/**
 * 交易 → 入库条目。
 *
 * 正常提交与「强制恢复已忽略」共用这一份：字段映射散在两处时，
 * 恢复写出来的账会缺 accountOrigin、refundOf 之类，跟正常账对不上。
 */
export function entryFromTxn(txn: Txn, timestamp: string): Entry {
  // to-txn 永远会给 accountId 赋值，没识别出来时是 'acct_external'
  // （resolve.ts 的兜底 id），不是 'external'。按 undefined/'external' 判断
  // 会让未识别账户全被标成 rule，账户来源不可信。
  const accountFallback =
    txn.accountId === undefined || txn.accountId === '' || txn.accountId === 'acct_external'
  const entry: Entry = {
    id: `e_${txn.id}`,
    txnId: txn.id,
    batchId: txn.batchId,
    date: txn.date,
    occurredAt: txn.occurredAt,
    amountCents: txn.amountCents,
    direction: txn.direction,
    flowType: txn.flowType,
    merchant: txn.merchant,
    merchantKey: txn.merchantKey,
    tags: txn.tags ?? [],
    fromAccountId: txn.accountId ?? 'external',
    accountOrigin: accountFallback ? 'fallback' : 'rule',
    sourceRef: txn.sourceRef,
    externalId: txn.externalId,
    fingerprint: txn.fingerprint,
    dedupKey: txn.dedupKey,
    createdAt: timestamp,
    updatedAt: timestamp,
  }

  if (txn.categoryId) entry.categoryId = txn.categoryId
  if (txn.subCategoryId) entry.subCategoryId = txn.subCategoryId
  if (txn.description) entry.description = txn.description
  if (txn.payMethod) entry.payMethod = txn.payMethod
  if (txn.note) entry.note = txn.note
  if (txn.attachments !== undefined && txn.attachments.length > 0) {
    entry.attachments = [...txn.attachments]
  }
  if (txn.sourceStatus) entry.sourceStatus = txn.sourceStatus
  if (txn.tradeType) entry.tradeType = txn.tradeType
  if (txn.currency) entry.currency = txn.currency
  if (txn.originalAmountCents !== undefined) entry.originalAmountCents = txn.originalAmountCents
  if (txn.fxRate !== undefined) entry.fxRate = txn.fxRate
  if (txn.extraFields !== undefined && Object.keys(txn.extraFields).length > 0) {
    entry.extraFields = { ...txn.extraFields }
  }

  return entry
}
