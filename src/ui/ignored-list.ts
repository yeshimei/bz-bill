import type { DroppedRecord } from '../core/model/types'
import type { DroppedGroup, DroppedReasonKind } from '../core/review/ignored'
import { formatCents, formatShortTime } from './format'
import { t, type MsgKey } from '../i18n/strings'
import { button } from './kit'
import { AutoList } from './autolist'
import { IGNORED_BATCH } from './list-window'

/**
 * 账单页「已忽略」列表。
 *
 * 两级批量恢复：原因组（如「转账 180 笔」）与商户（如「拼多多 12 笔」）。
 * 明细默认收起——682 笔全铺开还是会卡，用户点哪一张卡才画哪一组。
 */

const REASON_KEYS: Record<DroppedReasonKind, MsgKey> = {
  transfer: 'bills.ignored.reason.transfer',
  card_repay: 'bills.ignored.reason.card_repay',
  wealth: 'bills.ignored.reason.wealth',
  duplicate: 'bills.ignored.reason.duplicate',
  closed: 'bills.ignored.reason.closed',
  invalid: 'bills.ignored.reason.invalid',
  zero: 'bills.ignored.reason.zero',
  refunded: 'bills.ignored.reason.refunded',
  coupon: 'bills.ignored.reason.coupon',
  reversal: 'bills.ignored.reason.reversal',
  self_transfer: 'bills.ignored.reason.self_transfer',
  suspect: 'bills.ignored.reason.suspect',
  merge: 'bills.ignored.reason.merge',
  deleted: 'bills.ignored.reason.deleted',
  other: 'bills.ignored.reason.other',
}

export interface IgnoredListHandlers {
  restore(records: DroppedRecord[]): void
}

/** 登记自动加载实例，交给调用方在重绘时统一销毁 */
export type RegisterAuto = (dispose: () => void) => void

function totalCents(records: readonly DroppedRecord[]): number {
  let sum = 0
  for (const record of records) sum += record.txn.amountCents
  return sum
}

function byMerchant(records: readonly DroppedRecord[]): Map<string, DroppedRecord[]> {
  const groups = new Map<string, DroppedRecord[]>()
  for (const record of records) {
    const key = record.txn.merchantKey !== '' ? record.txn.merchantKey : record.txn.merchant
    const list = groups.get(key)
    if (list) list.push(record)
    else groups.set(key, [record])
  }
  return groups
}

function sortNewestFirst(records: DroppedRecord[]): DroppedRecord[] {
  return [...records].sort((a, b) => b.txn.occurredAt.localeCompare(a.txn.occurredAt))
}

export function renderIgnoredList(
  container: HTMLElement,
  groups: readonly DroppedGroup[],
  handlers: IgnoredListHandlers,
  register?: RegisterAuto,
): void {
  for (const group of groups) {
    const section = container.createDiv({ cls: 'bz-ignored-group' })

    const head = section.createDiv({ cls: 'bz-ignored-head' })
    head.createSpan({ cls: 'bz-ignored-reason', text: t(REASON_KEYS[group.kind]) })
    head.createSpan({ cls: 'bz-ignored-count', text: String(group.records.length) })
    head.createSpan({ cls: 'bz-ignored-total', text: formatCents(totalCents(group.records)) })
    button(head, {
      label: t('bills.ignored.restoreGroup'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => handlers.restore(group.records),
    })

    const merchants = [...byMerchant(group.records)]
    let sentinelEl: HTMLElement | null = null
    const paintMerchants = (batch: readonly [string, DroppedRecord[]][]): void => {
      for (const [merchant, records] of batch) {
        paintMerchant(section, merchant, records, handlers, register, sentinelEl)
      }
    }
    paintMerchants(merchants.slice(0, IGNORED_BATCH))
    if (merchants.length > IGNORED_BATCH) {
      const sentinel = section.createDiv({ cls: 'bz-auto-sentinel' })
      sentinelEl = sentinel
      const auto = new AutoList<[string, DroppedRecord[]]>({
        host: section,
        sentinel,
        items: merchants,
        start: IGNORED_BATCH,
        batch: IGNORED_BATCH,
        render: paintMerchants,
      })
      register?.(() => auto.destroy())
    }
  }
}

function paintMerchant(
  section: HTMLElement,
  merchant: string,
  records: DroppedRecord[],
  handlers: IgnoredListHandlers,
  register?: RegisterAuto,
  before: HTMLElement | null = null,
): void {
  const card = section.createDiv({ cls: 'bz-ignored-card' })
  if (before) section.insertBefore(card, before)
  const row = card.createDiv({ cls: 'bz-ignored-card-head' })

  const name = row.createDiv({ cls: 'bz-ignored-card-name' })
  name.createSpan({ text: merchant || t('detail.noMerchant') })
  name.createSpan({
    cls: 'bz-ignored-card-meta',
    text: t('bills.ignored.merchantMeta', {
      n: records.length,
      amount: formatCents(totalCents(records)),
    }),
  })

  const ops = row.createDiv({ cls: 'bz-ignored-card-ops' })
  if (records.length > 1) {
    button(ops, {
      label: t('bills.ignored.restoreMerchant', { n: records.length }),
      size: 'sm',
      variant: 'quiet',
      onClick: () => handlers.restore(records),
    })
  }

  const detail = card.createDiv({ cls: 'bz-ignored-detail bz-hidden' })
  let drawn = false
  const toggle = (): void => {
    if (!drawn) {
      const sorted = sortNewestFirst(records)
      let sentinelEl: HTMLElement | null = null
      const paint = (batch: readonly DroppedRecord[]): void => {
        for (const record of batch) renderRow(detail, record, handlers, sentinelEl)
      }
      paint(sorted.slice(0, IGNORED_BATCH))
      if (sorted.length > IGNORED_BATCH) {
        const sentinel = detail.createDiv({ cls: 'bz-auto-sentinel' })
        sentinelEl = sentinel
        const auto = new AutoList<DroppedRecord>({
          host: detail,
          sentinel,
          items: sorted,
          start: IGNORED_BATCH,
          batch: IGNORED_BATCH,
          render: paint,
        })
        register?.(() => auto.destroy())
      }
      drawn = true
    }
    detail.toggleClass('bz-hidden', !detail.hasClass('bz-hidden'))
  }
  if (records.length === 1) {
    // 单笔不用展开：点卡片直接恢复
    card.addEventListener('click', (event) => {
      if (event.target instanceof HTMLButtonElement) return
      handlers.restore(records)
    })
  } else {
    row.addEventListener('click', (event) => {
      if (event.target instanceof HTMLButtonElement) return
      toggle()
    })
  }
}

function renderRow(
  parent: HTMLElement,
  record: DroppedRecord,
  handlers: IgnoredListHandlers,
  before: HTMLElement | null = null,
): void {
  const row = parent.createDiv({ cls: 'bz-ignored-row' })
  if (before) parent.insertBefore(row, before)
  row.createSpan({ cls: 'bz-ignored-row-when', text: formatShortTime(record.txn.occurredAt) })
  row.createSpan({ cls: 'bz-ignored-row-merchant', text: record.txn.merchant })
  row.createSpan({ cls: 'bz-ignored-row-amount', text: formatCents(record.txn.amountCents) })
  button(row, {
    label: t('bills.ignored.restore'),
    size: 'sm',
    variant: 'quiet',
    onClick: () => handlers.restore([record]),
  })
}
