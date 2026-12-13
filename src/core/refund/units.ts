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
import type { RefundPair } from './pair'

export type BillUnit =
  | { kind: 'expense'; expense: Entry; refunds: Entry[] }
  | { kind: 'refund'; refund: Entry; expense: Entry | null }
  | { kind: 'income'; income: Entry }
  | { kind: 'transfer'; transfer: Entry }

/** 列表方向筛选；`ignored` 走「已忽略」那条独立路径，不在这里 */
export type BillUnitFilter = 'all' | 'expense' | 'income' | 'refund' | 'other' | 'reimburse'

/** 单元里包含的全部账目：支出单元带它的退款子行 */
export function unitEntries(unit: BillUnit): Entry[] {
  if (unit.kind === 'expense') return [unit.expense, ...unit.refunds]
  if (unit.kind === 'refund') return [unit.refund]
  if (unit.kind === 'income') return [unit.income]
  return [unit.transfer]
}

/** 单元落在哪一天：支出跟着父行走，未匹配退款用自己的日期 */
export function unitDate(unit: BillUnit): string {
  if (unit.kind === 'expense') return unit.expense.date
  if (unit.kind === 'refund') return unit.refund.date
  if (unit.kind === 'income') return unit.income.date
  return unit.transfer.date
}

function matchesFilter(unit: BillUnit, filter: BillUnitFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'expense':
      return unit.kind === 'expense'
    case 'income':
      return unit.kind === 'income'
    case 'refund':
      return unit.kind === 'refund' || (unit.kind === 'expense' && unit.refunds.length > 0)
    case 'other':
      return unit.kind === 'transfer' || unit.kind === 'refund'
    case 'reimburse':
      return unit.kind === 'expense' && unit.expense.reimbursement === 'pending'
  }
}

/**
 * 方向筛选。
 *
 * 「退款」栏把已挂在支出下的退款拆出来单独看，父行不重复出现；
 * 其余栏保持单元原样，支出单元里的退款子行跟着父行。
 */
export function selectBillUnits(units: BillUnit[], filter: BillUnitFilter): BillUnit[] {
  const kept = units.filter((unit) => matchesFilter(unit, filter))
  if (filter !== 'refund') return kept

  const out: BillUnit[] = []
  for (const unit of kept) {
    if (unit.kind === 'expense') {
      for (const refund of unit.refunds) out.push({ kind: 'refund', refund, expense: unit.expense })
    } else if (unit.kind === 'refund') {
      out.push(unit)
    }
  }
  return out.sort((a, b) => primaryAt(b).localeCompare(primaryAt(a)))
}

function primaryAt(unit: BillUnit): string {
  if (unit.kind === 'expense') return unit.expense.occurredAt
  if (unit.kind === 'refund') return unit.refund.occurredAt
  if (unit.kind === 'income') return unit.income.occurredAt
  return unit.transfer.occurredAt
}

export function buildBillUnits(
  entries: Entry[],
  allEntries: Entry[] = entries,
  pairs?: RefundPair[],
): BillUnit[] {
  const grouped = groupRefunds(entries, allEntries, pairs)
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

  // 已配对的退款挂在支出下面，只有配不上的才单独成行；
  // 跨月的退款虽然父行不在本段，也把父行带上，用来写「冲销哪笔」
  for (const refund of grouped.unpaired) {
    units.push({
      kind: 'refund',
      refund,
      expense: grouped.externalParents.get(refund.id) ?? null,
    })
  }

  return units.sort((a, b) => primaryAt(b).localeCompare(primaryAt(a)))
}

/**
 * 年视图月份块里的展示单元：先按月筛条目，再按同一套父子规则聚合。
 *
 * `month` 是 `YYYY-MM`；年视图以前把账目拍平成普通行，退款看起来和原支出
 * 一人一行，这里复用 `buildBillUnits`，让月份块里也能把退款挂回支出。
 */
export function buildMonthUnits(
  entries: Entry[],
  month: string,
  allEntries: Entry[],
  pairs?: RefundPair[],
): BillUnit[] {
  const monthEntries = entries.filter((entry) => entry.date.slice(0, 7) === month)
  return buildBillUnits(monthEntries, allEntries, pairs)
}
