import { Notice } from 'obsidian'

import { toCsv, toJson, toMarkdown } from '../core/export/index'
import { toMonthlyReport } from '../core/export/report'
import type { Entry, FlowType } from '../core/model/types'
import type BzBillPlugin from '../main'
import { BillDetailModal, fillCategoryOptions } from './bill-detail-modal'
import { formatCents, formatShortTime, formatSigned, sourceName } from './format'
import { button, chip, createPage, emptyState, icon, pageHead } from './kit'
import { Pane, type ShellHost } from './pane'

type FlowFilter = 'all' | 'expense' | 'income' | 'other' | 'reimburse'

const FILTERS: readonly { value: FlowFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'other', label: '不计收支' },
  { value: 'reimburse', label: '待报销' },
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

export class BillsPane extends Pane {
  private keyword = ''
  private filter: FlowFilter = 'all'
  /** 批量改分类：先勾几笔，再一次性挪过去 */
  private selectMode = false
  private selected = new Set<string>()
  /** 渲染序号，挡住 refresh() 与 onOpen() 的并发重绘 */
  private renderToken = 0

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  /** 提交入库或清空之后，已有的账单视图需要重新拉一遍数据 */
  override async refresh(): Promise<void> {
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
            onClick: () => void this.host.go('review'),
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

    button(toolbar, {
      label: this.selectMode ? '退出批量' : '批量改分类',
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        this.selectMode = !this.selectMode
        this.selected.clear()
        void this.render()
      },
    })

    const list = page.createDiv({ cls: 'bz-bills-body' })
    await this.renderList(list, entries)
    this.renderBatchOps(page, entries)
  }

  /** 批量操作条：勾了几笔、挪到哪个分类 */
  private renderBatchOps(page: HTMLElement, entries: Entry[]): void {
    if (!this.selectMode) return

    const bar = page.createDiv({ cls: 'bz-batch-ops' })
    const count = bar.createSpan({ cls: 'bz-batch-count', text: `已选 ${this.selected.size} 笔` })

    const select = bar.createEl('select', { cls: 'bz-input bz-batch-cat' })
    fillCategoryOptions(select, this.plugin.allCategories())

    button(bar, {
      label: '全选当前列表',
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        for (const entry of entries) this.selected.add(entry.id)
        count.setText(`已选 ${this.selected.size} 笔`)
        void this.render()
      },
    })

    button(bar, {
      label: '应用到选中',
      size: 'sm',
      variant: 'ink',
      disabled: this.selected.size === 0,
      onClick: () => {
        const picked = this.plugin.categoryById(select.value)
        if (picked === undefined) {
          new Notice('先选一个分类')
          return
        }
        const patch = picked.parentId
          ? { categoryId: picked.parentId, subCategoryId: picked.id }
          : { categoryId: picked.id, subCategoryId: undefined }

        void (async () => {
          // 批量改分类：按分片合并写，逐条 updateEntry 会把同一个月重写 N 次
          await this.plugin.repo.updateEntries(
            [...this.selected].map((id) => ({ id, patch })),
          )
          new Notice(`已把 ${this.selected.size} 笔改为「${picked.name}」`)
          this.selected.clear()
          this.selectMode = false
          await this.render()
          void this.plugin.refreshViews()
        })()
      },
    })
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
      eyebrow: `全部账本 ${month.total} 笔 · 最近一个月 ${month.month}`,
      title: '账本里，',
      accent: `最近这个月花了 ${formatCents(expense)}。`,
      lede: `按有支出的日子算日均 ${formatCents(
        Math.round(expense / activeDays),
      )} 元；收入 ${formatCents(income)} 元，结余 ${signedCents(balance)} 元。下面按月分组，可搜索、可点开改。`,
      actions: (host) => {
        button(host, {
          label: '导出',
          icon: 'download',
          onClick: () => void this.exportAll(),
        })
        button(host, {
          label: '月报',
          icon: 'receipt',
          onClick: () => void this.exportReport(),
        })
        button(host, {
          label: '分析',
          icon: 'chart',
          variant: 'ink',
          onClick: () => void this.host.go('insight'),
        })
      },
    })
  }

  private matches(entry: Entry): boolean {
    const keyword = this.keyword.trim().toLowerCase()
    if (keyword !== '') {
      // 搜索框承诺「商户、备注、金额」，就真的把金额和日期也算进去：
      // 用户搜「128」多半是想找那笔 128 元的账，不是找名字里带 128 的商户
      const haystack =
        `${entry.merchant} ${entry.note ?? ''} ${entry.categoryId ?? ''} ` +
        `${entry.date} ${formatCents(entry.amountCents)} ${entry.amountCents / 100}`
      if (!haystack.toLowerCase().includes(keyword)) return false
    }
    if (this.filter === 'all') return true
    if (this.filter === 'expense') return entry.flowType === 'expense'
    if (this.filter === 'income') return entry.flowType === 'income'
    if (this.filter === 'reimburse') return entry.reimbursement === 'pending'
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
      const name = this.plugin.categoryById(categoryId)?.name ?? '其他'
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

    if (this.selectMode) {
      row.addClass('is-select')
      const checkbox = row.createEl('input', { type: 'checkbox', cls: 'bz-batch-check' })
      checkbox.checked = this.selected.has(entry.id)
      checkbox.addEventListener('click', (event) => event.stopPropagation())
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.selected.add(entry.id)
        else this.selected.delete(entry.id)
      })
    }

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
      text: categoryId ? (this.plugin.categoryById(categoryId)?.name ?? '未分类') : '未分类',
    })

    // 标签与报销：出差垫付这类账不改变收支，但需要一眼看出「还没报」
    for (const tag of (entry.tags ?? []).slice(0, 3)) {
      sub.createSpan({ cls: 'bz-bill-tag', text: `#${tag}` })
    }
    if (entry.reimbursement === 'pending') {
      sub.createSpan({ cls: 'bz-bill-tag is-warn', text: '待报销' })
    } else if (entry.reimbursement === 'done') {
      sub.createSpan({ cls: 'bz-bill-tag is-done', text: '已报销' })
    }

    const amount = row.createDiv({
      cls: `bz-bill-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
    })
    amount.appendText(formatSigned(entry.amountCents, entry.flowType))
    amount.createEl('small', { text: FLOW_LABEL[entry.flowType] })

    // 整行可点：改金额/日期/商户、删除、看截图都在详情页
    row.addClass('is-clickable')
    row.addEventListener('click', () => {
      new BillDetailModal(this.app, this.plugin, entry, () => void this.render()).open()
    })
  }

  /**
   * 月报：把最近一个月写成一篇可读的 Markdown 笔记。
   *
   * 和「导出」不同：导出是给机器/备份的固定格式，月报是给人翻的——
   * 收支、分类、商户、异常，一屏能看完。
   */
  private async exportReport(): Promise<void> {
    const all = await this.plugin.repo.listEntries()
    if (all.length === 0) {
      new Notice('还没有可以写报告的数据')
      return
    }

    const month = [...all].sort((a, b) => b.date.localeCompare(a.date))[0]?.date.slice(0, 7)
    if (month === undefined) return

    const categoryNameMap: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) {
      categoryNameMap[category.id] = category.name
    }

    try {
      const markdown = toMonthlyReport(all, month, { categoryNameMap, detailLimit: 200 })
      const folder = '账单/报告'
      if (!(await this.app.vault.adapter.exists('账单'))) {
        await this.app.vault.adapter.mkdir('账单')
      }
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder)
      }
      const path = `${folder}/${month}.md`
      await this.app.vault.adapter.write(path, markdown)
      new Notice(`月报已写入 ${path}`)
    } catch (error) {
      new Notice(`月报生成失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async exportAll(entries?: Entry[]): Promise<void> {
    const all = entries ?? (await this.plugin.repo.listEntries())

    // 「导出」导的是当前看到的东西：搜索/筛选生效时只导筛出来的部分。
    // 想导全库就先把筛选切回「全部」并清空搜索。
    const scoped =
      entries === undefined && (this.keyword.trim() !== '' || this.filter !== 'all')
        ? all.filter((entry) => this.matches(entry))
        : all

    if (scoped.length === 0) {
      new Notice('当前筛选没有可导出的账目')
      return
    }
    try {
      const categoryNameMap: Record<string, string> = {}
      for (const category of this.plugin.allCategories()) categoryNameMap[category.id] = category.name
      // 账户名要从库里读：只映射 external 会让导出文件里出现 acct_wechat_wallet
      // 这类内部 ID，用户拿到 md / csv 根本看不懂
      const accountNameMap: Record<string, string> = { external: '未识别' }
      for (const account of await this.plugin.repo.listAccounts()) {
        accountNameMap[account.id] = account.name
      }

      const files = new Map<string, string>()
      if (this.plugin.settings.defaultExportFormat === 'markdown') {
        const markdown = toMarkdown(scoped, {
          monthFiles: true,
          includeSummary: true,
          categoryNameMap,
          accountNameMap,
        })
        for (const [path, content] of markdown) files.set(path, content)
      } else if (this.plugin.settings.defaultExportFormat === 'json') {
        files.set(
          '账单/export.json',
          toJson(scoped, {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            appVersion: this.plugin.manifest.version,
          }),
        )
      } else {
        files.set('账单/export.csv', toCsv(scoped, { categoryNameMap, accountNameMap }))
      }

      for (const [path, content] of files) {
        const full = path
        const folder = full.slice(0, full.lastIndexOf('/'))
        if (folder && !(await this.app.vault.adapter.exists(folder))) {
          await this.app.vault.adapter.mkdir(folder)
        }
        await this.app.vault.adapter.write(full, content)
      }

      new Notice(`已导出 ${scoped.length} 笔、${files.size} 个文件到 账单/`)
    } catch (error) {
      new Notice(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
