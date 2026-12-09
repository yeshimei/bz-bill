import type { DroppedRecord } from '../model/types'

/**
 * 已忽略清单的筛选与分组（纯函数，无 IO）。
 *
 * 账单页「已忽略」一栏：时间区间 + 关键词搜索，再按「为什么被洗掉」分组。
 * 原因文案在 UI 层映射，core 只给稳定的 kind。
 */

export type DroppedReasonKind =
  | 'transfer'
  | 'card_repay'
  | 'wealth'
  | 'duplicate'
  | 'closed'
  | 'invalid'
  | 'zero'
  | 'refunded'
  | 'coupon'
  | 'reversal'
  | 'self_transfer'
  | 'suspect'
  | 'merge'
  | 'deleted'
  | 'other'

export interface DroppedFilter {
  /** 记账日期闭区间，YYYY-MM-DD */
  from?: string
  to?: string
  /** 商户、备注、金额、日期 */
  keyword?: string
}

export interface DroppedGroup {
  kind: DroppedReasonKind
  records: DroppedRecord[]
}

/** 决策 → 稳定原因。顺序即优先级：动作比 dropReason 更能说明「怎么处理的」。 */
function kindOf(record: DroppedRecord): DroppedReasonKind {
  const decision = record.decision
  if (decision.action === 'merge') return 'merge'
  if (decision.action === 'unknown') return 'suspect'
  if (decision.origin === 'user' && decision.dropReason === undefined) return 'deleted'
  const reason = decision.dropReason
  if (reason === undefined) return 'other'
  // 0 元占位行借的是 invalid（类型表里没有专用值），分组时单列一条，
  // 否则会和真·支付失败混在一起，用户看不出为什么这笔被洗掉
  if (reason === 'invalid' && record.txn.amountCents === 0) return 'zero'
  return reason
}

function amountText(cents: number): string {
  return (cents / 100).toFixed(2)
}

export function filterDropped(
  records: readonly DroppedRecord[],
  filter: DroppedFilter,
): DroppedRecord[] {
  const keyword = filter.keyword?.trim().toLowerCase() ?? ''

  return records.filter((record) => {
    const txn = record.txn
    if (filter.from !== undefined && txn.date < filter.from) return false
    if (filter.to !== undefined && txn.date > filter.to) return false
    if (keyword === '') return true

    const haystack =
      `${txn.merchant} ${txn.note ?? ''} ${txn.date} ` +
      `${amountText(txn.amountCents)} ${txn.amountCents}`
    return haystack.toLowerCase().includes(keyword)
  })
}

export function groupDroppedByReason(records: readonly DroppedRecord[]): DroppedGroup[] {
  const buckets = new Map<DroppedReasonKind, DroppedRecord[]>()
  for (const record of records) {
    const kind = kindOf(record)
    const list = buckets.get(kind)
    if (list) list.push(record)
    else buckets.set(kind, [record])
  }

  return [...buckets.entries()]
    .map(([kind, items]) => ({ kind, records: items }))
    .sort((a, b) => {
      if (a.records.length !== b.records.length) return b.records.length - a.records.length
      return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0
    })
}
