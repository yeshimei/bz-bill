import { ItemView, Notice, type WorkspaceLeaf } from 'obsidian'

import { BUILTIN_CATEGORIES, getCategoryById } from '../core/classify/index'
import { toCsv, toJson, toMarkdown } from '../core/export/index'
import type { Entry, FlowType } from '../core/model/types'
import type BzBillPlugin from '../main'
import { formatCents, formatShortTime, formatSigned, sourceName } from './format'
import { button, chip, createPage, emptyState, icon, pageHead } from './kit'

export const BILLS_VIEW_TYPE = 'bz-bill-bills'

type FlowFilter = 'all' | 'expense' | 'income' | 'other'

const FILTERS: readonly { value: FlowFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'other', label: '不计收支' },
]

const FLOW_LABEL: Record<FlowType, string> = {
  expense: '支出',
  income: '收入',
  refund: '退款',
  transfer: '转账',
}

/** 结余可以为负：只导了支出没导收入的月份，硬显示 0.00 会骗人 */
function signedCents(cents: number): string {
  return cents < 0 ? `-${formatCents(cents)}` : formatCents(cents)
}

export class BillsView extends ItemView {
  private plugin: BzBillPlugin
  private keyword = ''
  private filter: FlowFilter = 'all'
  /** 渲染序号，挡住 refresh() 与 onOpen() 的并发重绘 */
  private renderToken = 0

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return BILLS_VIEW_TYPE
  }

  override getDisplayText(): string {
    return '账单'
  }

  override getIcon(): string {
    return 'wallet'
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  /** 提交入库或清空之后，已有的账单视图需要重新拉一遍数据 */
  async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    // 渲染令牌：refresh() 与 onOpen() 会并发进来，两边都先 empty 再 await 取数，
    // 后回来的会把先回来的那份重画一遍——页面上就出现两套账单。只让最后发起的那个落地。
    const token = ++this.renderToken

    const entries = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return

    this.contentEl.addClass('bz-bills')
    const page = createPage(this.contentEl, 'bz-bills-page')

    if (entries.length === 0) {
      this.renderHead(page, null)
      emptyState(page, {
        icon: 'wallet',
        title: '还没有账目',
        desc: '先在审核页导入账单并确认入库。导进来的每一笔都可以在这里按月翻。',
        actions: (host) => {
          button(host, {
            label: '去导入账单',
            variant: 'ink',
            onClick: () => void this.plugin.openReview(),
          })
        },
      })
      return
    }

    const sorted = [...entries].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    const latestMonth = sorted[0]!.date.slice(0, 7)
    const latest = entries.filter((entry) => entry.date.slice(0, 7) === latestMonth)

    this.renderHead(page, { month: latestMonth, entries: latest, total: entries.length })

    const toolbar = page.createDiv({ cls: 'bz-toolbar' })

    const search = toolbar.createEl('label', { cls: 'bz-search' })
    icon(search, 'search')
    const input = search.createEl('input', { type: 'text' })
    input.placeholder = '搜索商户、备注、金额'
    input.value = this.keyword
    input.addEventListener('input', () => {
      this.keyword = input.value
      void this.renderList(list, entries)
    })

    const seg = toolbar.createDiv({ cls: 'bz-seg' })
    for (const filter of FILTERS) {
      const tab = seg.createEl('button', {
        cls: filter.value === this.filter ? 'is-active' : '',
        text: filter.label,
      })
      tab.type = 'button'
      tab.addEventListener('click', () => {
        this.filter = filter.value
        void this.render()
      })
    }

    const list = page.createDiv({ cls: 'bz-bills-body' })
    await this.renderList(list, entries)
  }

  private renderHead(
    page: HTMLElement,
    month: { month: string; entries: Entry[]; total: number } | null,
  ): void {
    if (month === null) {
      pageHead(page, {
        eyebrow: '账单',
        title: '账本还是空的。',
        accent: '',
        lede: '导入一次账单之后，这里按月分组，收入、支出、退款各自归位。',
      })
      return
    }

    let expense = 0
    let income = 0
    const days = new Set<string>()
    for (const entry of month.entries) {
      if (entry.flowType === 'expense') {
        expense += entry.amountCents
        days.add(entry.date)
      } else if (entry.flowType === 'refund') {
        expense -= entry.amountCents
      } else if (entry.flowType === 'income') {
        income += entry.amountCents
      }
    }

    const [year, monthPart] = month.month.split('-')
    const activeDays = Math.max(1, days.size)
    const balance = income - expense

    pageHead(page, {
      eyebrow: `${year} 年 ${Number(monthPart)} 月 · ${days.size} 天有支出 · 共 ${month.total} 笔`,
      title: '这个月，花了 ',
      accent: `${formatCents(expense)}。`,
      lede: `日均 ${formatCents(Math.round(expense / activeDays))} 元，收入 ${formatCents(
        income,
      )} 元，结余 ${signedCents(balance)} 元。`,
      actions: (host) => {
        button(host, {
          label: '导出',
          icon: 'download',
          onClick: () => void this.exportAll(),
        })
        button(host, {
          label: '分析',
          icon: 'chart',
          variant: 'ink',
          onClick: () => void this.plugin.openInsight(),
        })
      },
    })
  }

  private matches(entry: Entry): boolean {
    const keyword = this.keyword.trim().toLowerCase()
    if (keyword !== '') {
      const haystack = `${entry.merchant} ${entry.note ?? ''} ${entry.categoryId ?? ''}`.toLowerCase()
      if (!haystack.includes(keyword)) return false
    }
    if (this.filter === 'all') return true
    if (this.filter === 'expense') return entry.flowType === 'expense'
    if (this.filter === 'income') return entry.flowType === 'income'
    return entry.flowType === 'refund' || entry.flowType === 'transfer'
  }

  private async renderList(container: HTMLElement, entries: Entry[]): Promise<void> {
    container.empty()

    const filtered = entries.filter((entry) => this.matches(entry))

    // 按月分组
    const months = new Map<string, Entry[]>()
    for (const entry of filtered) {
      const key = entry.date.slice(0, 7)
      const bucket = months.get(key)
      if (bucket) bucket.push(entry)
      else months.set(key, [entry])
    }

    const sortedMonths = [...months.keys()].sort((a, b) => b.localeCompare(a))
    if (sortedMonths.length === 0) {
      emptyState(container, {
        icon: 'search',
        title: '没有匹配的记录',
        desc: '换个关键词，或者把上面的筛选切回「全部」。',
      })
      return
    }

    for (const month of sortedMonths) {
      const items = months.get(month) ?? []
      this.renderMonth(container, month, items)
    }
  }

  private renderMonth(container: HTMLElement, month: string, entries: Entry[]): void {
    const section = container.createDiv({ cls: 'bz-month' })
    const header = section.createDiv({ cls: 'bz-month-head' })

    let expense = 0
    let income = 0
    for (const entry of entries) {
      if (entry.flowType === 'expense') expense += entry.amountCents
      else if (entry.flowType === 'refund') expense -= entry.amountCents
      else if (entry.flowType === 'income') income += entry.amountCents
    }

    header.createDiv({ cls: 'bz-month-name', text: month })
    const totals = header.createDiv({ cls: 'bz-month-totals' })
    const total = (label: string, value: number, incomeTone = false): void => {
      const span = totals.createSpan()
      span.appendText(`${label} `)
      const strong = span.createEl('b', { text: formatCents(value) })
      if (incomeTone) strong.addClass('is-in')
    }
    total('支出', expense)
    total('收入', income, true)
    const balance = income - expense
    const balanceSpan = totals.createSpan()
    balanceSpan.appendText('结余 ')
    balanceSpan.createEl('b', { text: signedCents(balance) })

    // 分类汇总：只取前三，剩下的交给「分析」页
    const byCategory = new Map<string, number>()
    for (const entry of entries) {
      if (entry.flowType !== 'expense' && entry.flowType !== 'refund') continue
      const key = entry.categoryId ?? 'cat_other'
      const delta = entry.flowType === 'refund' ? -entry.amountCents : entry.amountCents
      byCategory.set(key, (byCategory.get(key) ?? 0) + delta)
    }
    const ranked = [...byCategory.entries()].sort((a, b) => b[1] - a[1]).filter(([, v]) => v > 0)

    const strip = section.createDiv({ cls: 'bz-cat-strip' })
    for (const [categoryId, amount] of ranked.slice(0, 3)) {
      const name = getCategoryById(categoryId)?.name ?? '其他'
      chip(strip, { label: `${name} ${formatCents(amount)}`, dot: true })
    }
    if (income > 0) {
      chip(strip, { label: `收入 ${formatCents(income)}`, tone: 'info', dot: true })
    }

    const sorted = [...entries].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    for (const entry of sorted.slice(0, 200)) {
      this.renderBill(section, entry)
    }

    if (sorted.length > 200) {
      section.createDiv({
        cls: 'bz-muted',
        text: `仅显示最近 200 笔（共 ${sorted.length} 笔）`,
      })
    }
  }

  private renderBill(section: HTMLElement, entry: Entry): void {
    const row = section.createDiv({ cls: 'bz-bill' })

    const tone =
      entry.flowType === 'income'
        ? ' is-info'
        : entry.flowType === 'refund' || entry.flowType === 'transfer'
          ? ' is-warm'
          : ''
    row.createDiv({
      cls: `bz-avatar${tone}`,
      text: (entry.merchant.trim()[0] ?? '·').toUpperCase(),
    })

    const main = row.createDiv({ cls: 'bz-bill-main' })
    const name = main.createDiv({ cls: 'bz-bill-name' })
    name.createSpan({ text: entry.merchant || '（无对方）' })
    name.createSpan({ cls: 'bz-src', text: sourceName(entry.sourceRef.source) })

    const sub = main.createDiv({ cls: 'bz-bill-sub' })
    sub.createSpan({ text: formatShortTime(entry.occurredAt) })
    sub.createSpan({ cls: 'bz-sep' })
    const categoryId = entry.subCategoryId ?? entry.categoryId
    sub.createSpan({
      text: categoryId ? (getCategoryById(categoryId)?.name ?? '未分类') : '未分类',
    })

    const amount = row.createDiv({
      cls: `bz-bill-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
    })
    amount.appendText(formatSigned(entry.amountCents, entry.flowType))
    amount.createEl('small', { text: FLOW_LABEL[entry.flowType] })
  }

  private async exportAll(entries?: Entry[]): Promise<void> {
    const all = entries ?? (await this.plugin.repo.listEntries())
    if (all.length === 0) {
      new Notice('还没有可以导出的账目')
      return
    }
    try {
      const categoryNameMap: Record<string, string> = {}
      for (const category of BUILTIN_CATEGORIES) categoryNameMap[category.id] = category.name
      const accountNameMap: Record<string, string> = { external: '未识别' }

      const files = new Map<string, string>()
      if (this.plugin.settings.defaultExportFormat === 'markdown') {
        const markdown = toMarkdown(all, {
          monthFiles: true,
          includeSummary: true,
          categoryNameMap,
          accountNameMap,
        })
        for (const [path, content] of markdown) files.set(path, content)
      } else if (this.plugin.settings.defaultExportFormat === 'json') {
        files.set(
          '账单/export.json',
          toJson(all, {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            appVersion: this.plugin.manifest.version,
          }),
        )
      } else {
        files.set('账单/export.csv', toCsv(all, { categoryNameMap, accountNameMap }))
      }

      for (const [path, content] of files) {
        const full = path
        const folder = full.slice(0, full.lastIndexOf('/'))
        if (folder && !(await this.app.vault.adapter.exists(folder))) {
          await this.app.vault.adapter.mkdir(folder)
        }
        await this.app.vault.adapter.write(full, content)
      }

      new Notice(`已导出 ${files.size} 个文件到 账单/`)
    } catch (error) {
      new Notice(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
