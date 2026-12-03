/**
 * 账单列表的展示单元（纯函数）。
 *
 * 一个支出和挂在它下面的退款算一个单元，列表里父行在前、退款紧随；
 * 没配上的退款单独成单元；收入和转账各成一个单元。
 *
 * 排序口径：按主条目的 `occurredAt` 倒序。退款单元用退款自己的时间，
 * 所以「挂支出日」时子行跟着父行走，不按退款日期重排。
 */

import type { Entry } from '../model/types'
import { groupRefunds } from './group'

export type BillUnit =
  | { kind: 'expense'; expense: Entry; refunds: Entry[] }
  | { kind: 'refund'; refund: Entry; expense: Entry | null }
  | { kind: 'income'; income: Entry }
  | { kind: 'transfer'; transfer: Entry }

function primaryAt(unit: BillUnit): string {
  if (unit.kind === 'expense') return unit.expense.occurredAt
  if (unit.kind === 'refund') return unit.refund.occurredAt
  if (unit.kind === 'income') return unit.income.occurredAt
  return unit.transfer.occurredAt
}

export function buildBillUnits(entries: Entry[]): BillUnit[] {
  const grouped = groupRefunds(entries)
  const units: BillUnit[] = []

  for (const entry of entries) {
    if (entry.flowType === 'expense') {
      units.push({
        kind: 'expense',
        expense: entry,
        refunds: grouped.groups.get(entry.id)?.refunds ?? [],
      })
    } else if (entry.flowType === 'income') {
      units.push({ kind: 'income', income: entry })
    } else if (entry.flowType === 'transfer') {
      units.push({ kind: 'transfer', transfer: entry })
    }
  }

  // 已配对的退款挂在支出下面，只有配不上的才单独成行
  for (const refund of grouped.unpaired) {
    units.push({ kind: 'refund', refund, expense: null })
  }

  return units.sort((a, b) => primaryAt(b).localeCompare(primaryAt(a)))
}
