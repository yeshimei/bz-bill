/**
 * 月度报告（纯函数）。
 *
 * 导出 CSV/JSON 是给机器看的；用户在 Obsidian 里真正会翻的是这篇笔记：
 * 这个月花了多少、花在哪、哪几笔值得注意。
 *
 * 所有数字来自 `summarizeEntries`——和「分析」页同一套确定性统计，
 * 不重新发明一遍加总逻辑。
 */

import { summarizeEntries } from '../insight'
import { centsToYuan } from '../normalize/money'

import { escapeMarkdownCell } from './format'
import type { Entry } from '../model/types'

export interface MonthlyReportOptions {
  categoryNameMap?: Record<string, string>
  /** 明细最多列多少行，默认 100；0 表示不列明细 */
  detailLimit?: number
  /** 生成时间，测试可注入 */
  generatedAt?: string
}

function endOfMonth(month: string): string {
  const [yearText, monthText] = month.split('-')
  const year = Number(yearText)
  const monthNumber = Number(monthText)
  if (!Number.isFinite(year) || !Number.isFinite(monthNumber)) return `${month}-31`
  const day = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return `${month}-${String(day).padStart(2, '0')}`
}

function amountText(cents: number): string {
  return `${centsToYuan(cents)} 元`
}

export function toMonthlyReport(
  entries: Entry[],
  month: string,
  opts: MonthlyReportOptions = {},
): string {
  const from = `${month}-01`
  const to = endOfMonth(month)
  const categoryNames = opts.categoryNameMap
  const summary = summarizeEntries(entries, {
    from,
    to,
    categoryNames,
    ...(opts.generatedAt === undefined ? {} : { now: opts.generatedAt }),
  })

  const lines: string[] = []
  lines.push('---')
  lines.push('type: bz-bill-monthly')
  lines.push(`month: ${month}`)
  lines.push('---', '')
  lines.push(`# ${month} 账单报告`, '')
  lines.push(
    `> 由 bz bill 生成：${summary.entryCount} 笔，${summary.activeDays} 天有支出。数字来自账本，可在「分析」页复核。`,
    '',
  )

  lines.push('## 收支', '')
  lines.push('| 项目 | 金额 |')
  lines.push('| --- | --- |')
  lines.push(`| 支出 | ${amountText(summary.expenseCents)} |`)
  lines.push(`| 退款冲减 | ${amountText(summary.refundCents)} |`)
  lines.push(`| 净支出 | ${amountText(summary.netExpenseCents)} |`)
  lines.push(`| 收入 | ${amountText(summary.incomeCents)} |`)
  lines.push(`| 日均净支出 | ${amountText(summary.avgDailyCents)} |`)
  lines.push('')

  lines.push('## 花在哪', '')
  const categories = summary.categories.filter((item) => item.amountCents > 0).slice(0, 10)
  if (categories.length === 0) {
    lines.push('这个月没有支出。', '')
  } else {
    lines.push('| 分类 | 金额 | 占比 |')
    lines.push('| --- | --- | --- |')
    for (const item of categories) {
      const name = categoryNames?.[item.categoryId] ?? item.categoryId
      lines.push(
        `| ${escapeMarkdownCell(name)} | ${amountText(item.amountCents)} | ${Math.round(
          item.share * 100,
        )}% |`,
      )
    }
    lines.push('')
  }

  lines.push('## 花给谁', '')
  const merchants = summary.merchants.filter((item) => item.netCents > 0).slice(0, 10)
  if (merchants.length === 0) {
    lines.push('没有商户数据。', '')
  } else {
    lines.push('| 商户 | 笔数 | 净额 |')
    lines.push('| --- | --- | --- |')
    for (const item of merchants) {
      lines.push(
        `| ${escapeMarkdownCell(item.merchant || '（无对方）')} | ${item.count} | ${amountText(
          item.netCents,
        )} |`,
      )
    }
    lines.push('')
  }

  lines.push('## 值得注意', '')
  if (summary.anomalies.length === 0) {
    lines.push('这个月没有发现异常。', '')
  } else {
    for (const anomaly of summary.anomalies) lines.push(`- ${anomaly.text}`)
    lines.push('')
  }

  const detailLimit = opts.detailLimit ?? 100
  if (detailLimit > 0) {
    const inMonth = entries
      .filter((entry) => entry.date >= from && entry.date <= to)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    lines.push('## 明细', '')
    lines.push(`| 日期 | 商户 | 分类 | 金额 |`)
    lines.push('| --- | --- | --- | --- |')
    for (const entry of inMonth.slice(0, detailLimit)) {
      const categoryId = entry.subCategoryId ?? entry.categoryId
      const name = categoryId === undefined ? '未分类' : categoryNames?.[categoryId] ?? categoryId
      const sign = entry.flowType === 'income' || entry.flowType === 'refund' ? '+' : '-'
      lines.push(
        `| ${entry.date} | ${escapeMarkdownCell(entry.merchant || '（无对方）')} | ${escapeMarkdownCell(
          name,
        )} | ${sign}${amountText(entry.amountCents)} |`,
      )
    }
    if (inMonth.length > detailLimit) {
      lines.push('', `> 只列了最近 ${detailLimit} 笔，共 ${inMonth.length} 笔。`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
