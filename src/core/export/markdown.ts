/**
 * Markdown 导出。
 *
 * 纯函数，无 IO：只返回「相对路径 → 文件内容」的 Map，由宿主决定写到哪里。
 * 输出是标准 Markdown 表格（固定表头），可被 Dataview 直接查询。
 */

import type { Entry } from '../model/types'
import {
  accountLabel,
  categoryLabel,
  entryAmount,
  entryDate,
  entryMonth,
  escapeMarkdownCell,
  formatCents,
  formatNetCents,
  sourceLabel,
  totalsOf,
} from './format'

export interface MarkdownExportOptions {
  /** true 按月分文件（账单/YYYY-MM.md），false 单文件（账单.md） */
  monthFiles?: boolean
  /** 是否额外生成 账单/总览.md */
  includeSummary?: boolean
  /** categoryId → 显示名 */
  categoryNameMap?: Record<string, string>
  /** accountId → 显示名 */
  accountNameMap?: Record<string, string>
}

const TABLE_HEADER = ['日期', '金额', '分类', '商户', '账户', '来源', '备注']
const SUMMARY_HEADER = ['月份', '笔数', '支出合计', '收入合计', '退款合计', '净支出']
const SUMMARY_PATH = '账单/总览.md'
const UNKNOWN_MONTH = '未知'

/** 单文件模式下的路径 */
const SINGLE_PATH = '账单.md'

export function toMarkdown(entries: Entry[], opts: MarkdownExportOptions): Map<string, string> {
  const {
    monthFiles = true,
    includeSummary = false,
    categoryNameMap,
    accountNameMap,
  } = opts

  const files = new Map<string, string>()
  const sorted = sortEntries(entries)

  if (monthFiles) {
    for (const [month, group] of groupedByMonth(sorted)) {
      const heading = month === UNKNOWN_MONTH ? '# 账单（日期未知）' : `# ${month} 账单`
      files.set(
        `账单/${month}.md`,
        renderFile(heading, group, categoryNameMap, accountNameMap),
      )
    }
  } else {
    files.set(SINGLE_PATH, renderFile('# 账单', sorted, categoryNameMap, accountNameMap))
  }

  if (includeSummary) {
    files.set(SUMMARY_PATH, renderSummary(sorted))
  }

  return files
}

// ============================================================
// 渲染
// ============================================================

function renderFile(
  heading: string,
  entries: Entry[],
  categoryNameMap: Record<string, string> | undefined,
  accountNameMap: Record<string, string> | undefined,
): string {
  const lines: string[] = [heading, '']
  lines.push(formatRow(TABLE_HEADER))
  lines.push(formatRow(TABLE_HEADER.map(() => '---')))

  for (const entry of entries) {
    const category = categoryLabel(entry.categoryId, categoryNameMap)
    const source = sourceLabel(entry.sourceRef.source)

    lines.push(
      formatRow([
        entryDate(entry),
        entryAmount(entry),
        entry.flowType === 'refund' ? `${category}（退款）` : category,
        entry.merchant,
        accountLabel(entry.fromAccountId, accountNameMap),
        entry.flowType === 'transfer' ? `${source}（转账）` : source,
        entry.note ?? '',
      ]),
    )
  }

  const totals = totalsOf(entries)
  lines.push('', '## 小计', '')
  lines.push(`- 支出合计：${formatCents(totals.expense)}`)
  lines.push(`- 收入合计：${formatCents(totals.income)}`)
  lines.push(`- 退款合计：${formatCents(totals.refund)}`)
  lines.push(`- 净支出：${formatNetCents(totals.net)}`)
  lines.push('')

  return lines.join('\n')
}

function renderSummary(entries: Entry[]): string {
  const lines: string[] = ['# 账单总览', '']
  lines.push(formatRow(SUMMARY_HEADER))
  lines.push(formatRow(SUMMARY_HEADER.map(() => '---')))

  let totalCount = 0
  let totalExpense = 0
  let totalIncome = 0
  let totalRefund = 0
  let totalNet = 0

  for (const [month, group] of groupedByMonth(entries)) {
    const totals = totalsOf(group)
    totalCount += totals.count
    totalExpense += totals.expense
    totalIncome += totals.income
    totalRefund += totals.refund
    totalNet += totals.net

    lines.push(
      formatRow([
        month,
        String(totals.count),
        formatCents(totals.expense),
        formatCents(totals.income),
        formatCents(totals.refund),
        formatNetCents(totals.net),
      ]),
    )
  }

  lines.push(
    formatRow([
      '合计',
      String(totalCount),
      formatCents(totalExpense),
      formatCents(totalIncome),
      formatCents(totalRefund),
      formatNetCents(totalNet),
    ]),
  )
  lines.push('')

  return lines.join('\n')
}

// ============================================================
// 内部工具
// ============================================================

function formatRow(cells: string[]): string {
  return `| ${cells.map(escapeMarkdownCell).join(' | ')} |`
}

function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const byDate = compareText(entryDate(a), entryDate(b))
    if (byDate !== 0) return byDate
    const byTime = compareText(a.occurredAt, b.occurredAt)
    if (byTime !== 0) return byTime
    return compareText(a.id, b.id)
  })
}

function groupedByMonth(entries: Entry[]): Array<[string, Entry[]]> {
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const month = entryMonth(entry)
    const bucket = groups.get(month)
    if (bucket === undefined) {
      groups.set(month, [entry])
    } else {
      bucket.push(entry)
    }
  }
  return [...groups.entries()].sort((a, b) => compareText(a[0], b[0]))
}

function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}
