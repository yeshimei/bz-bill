/**
 * 插件主入口。
 *
 * 之前插件只有三个并列的视图（审核 / 账单 / 分析）挂在侧边栏图标上，
 * 用户装完之后不知道「第一下该点哪」。这一页回答的就是这个问题：
 *
 *   这个月花了多少 → 现在该做什么 → 最近记了什么
 *
 * 所有入口都从这里出发，其余视图只负责各自的细节。
 */

import { ItemView, type WorkspaceLeaf } from 'obsidian'

import { getCategoryById } from '../core/classify/index'
import type { Entry } from '../core/model/types'
import type BzBillPlugin from '../main'
import { formatCents, formatSigned } from './format'
import { button, createPage, emptyState, icon, obsidianIcon, pageHead } from './kit'

export const HOME_VIEW_TYPE = 'bz-bill-home'

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
}

/** 本月支出/收入/结余。退款按冲减支出算，和账单页口径一致 */
function totalsOf(entries: Entry[]): { expense: number; income: number; count: number } {
  let expense = 0
  let income = 0
  for (const entry of entries) {
    if (entry.flowType === 'expense') expense += entry.amountCents
    else if (entry.flowType === 'refund') expense -= entry.amountCents
    else if (entry.flowType === 'income') income += entry.amountCents
  }
  return { expense, income, count: entries.length }
}

interface ActionSpec {
  icon: string
  title: string
  desc: string
  onClick: () => void
}

export class HomeView extends ItemView {
  private readonly plugin: BzBillPlugin
  private renderToken = 0

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return HOME_VIEW_TYPE
  }

  override getDisplayText(): string {
    return 'bz bill'
  }

  override getIcon(): string {
    return 'layout-dashboard'
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass('bz-home')
    await this.render()
  }

  async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken
    const entries = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return

    const page = createPage(this.contentEl, 'bz-home-page')

    const now = new Date()
    const month = monthKey(now)
    const monthly = entries.filter((entry) => entry.date.startsWith(month))
    const totals = totalsOf(monthly)

    this.renderHead(page, totals, entries.length)

    if (entries.length === 0) {
      this.renderActions(page)
      emptyState(page, {
        icon: 'wallet',
        title: '账本还是空的',
        desc: '导入一份支付宝 / 微信导出的账单，或者直接截一张付款图。导入后这里会显示本月概览。',
        actions: (host) => {
          button(host, {
            label: '导入账单',
            variant: 'ink',
            onClick: () => this.plugin.pickFile(),
          })
        },
      })
      return
    }

    this.renderActions(page)
    this.renderKpis(page, totals, monthly)
    this.renderRecent(page, entries)
  }

  private renderHead(
    page: HTMLElement,
    totals: { expense: number; income: number; count: number },
    total: number,
  ): void {
    pageHead(page, {
      eyebrow: `bz bill · 账本共 ${total} 笔`,
      title: '这个月花了 ',
      accent: `${formatCents(totals.expense)}。`,
      lede: `收入 ${formatCents(totals.income)} 元，本月 ${totals.count} 笔。所有统计都在本地算，不联网。`,
      actions: (host) => {
        button(host, {
          label: '账单',
          icon: 'wallet',
          onClick: () => void this.plugin.openBills(),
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

  /** 四个入口：两条录入路径 + 两个查看路径 */
  private renderActions(page: HTMLElement): void {
    const actions: ActionSpec[] = [
      {
        icon: 'file-down',
        title: '导入账单',
        desc: '支付宝 / 微信 / 银行 的 csv、zip',
        onClick: () => this.plugin.pickFile(),
      },
      {
        icon: 'scan-line',
        title: '截图记一笔',
        desc: '付款截图直接识别，粘贴即可',
        onClick: () => this.plugin.openEntryModal('screenshot'),
      },
      {
        icon: 'pencil-line',
        title: '手动记一笔',
        desc: '商户可从账本里搜，不用从头打',
        onClick: () => this.plugin.openEntryModal('manual'),
      },
      {
        icon: 'message-square',
        title: '问 AI',
        desc: '基于本月统计回答问题',
        onClick: () => void this.plugin.openChat(),
      },
    ]

    const grid = page.createDiv({ cls: 'bz-home-actions' })
    for (const action of actions) {
      const card = grid.createEl('button', { cls: 'bz-home-act' })
      card.type = 'button'

      const badge = card.createDiv({ cls: 'bz-home-act-icon' })
      obsidianIcon(badge, action.icon)

      const text = card.createDiv({ cls: 'bz-home-act-text' })
      text.createDiv({ cls: 'bz-home-act-title', text: action.title })
      text.createDiv({ cls: 'bz-home-act-desc', text: action.desc })

      const arrow = card.createDiv({ cls: 'bz-home-act-arrow' })
      icon(arrow, 'arrow-right')

      card.addEventListener('click', action.onClick)
    }
  }

  private renderKpis(
    page: HTMLElement,
    totals: { expense: number; income: number; count: number },
    monthly: Entry[],
  ): void {
    const grid = page.createDiv({ cls: 'bz-kpis' })
    const days = new Set(monthly.map((entry) => entry.date)).size

    const kpi = (label: string, value: string, hint: string, hero = false): void => {
      const card = grid.createDiv({ cls: `bz-kpi${hero ? ' is-hero' : ''}` })
      card.createDiv({ cls: 'bz-kpi-label', text: label })
      const number = card.createDiv({ cls: 'bz-kpi-value' })
      number.appendText(value)
      number.createEl('small', { text: '元' })
      card.createDiv({ cls: 'bz-kpi-hint', text: hint })
    }

    kpi('本月支出', formatCents(totals.expense), `${monthly.length} 笔 · ${days} 天有支出`, true)
    kpi('本月收入', formatCents(totals.income), '含退款与转入')
    kpi(
      '本月结余',
      totals.income - totals.expense < 0
        ? `-${formatCents(totals.income - totals.expense)}`
        : formatCents(totals.income - totals.expense),
      '收入 − 支出',
    )
    kpi('日均支出', formatCents(Math.round(totals.expense / Math.max(1, days))), '按有支出的日子算')
  }

  private renderRecent(page: HTMLElement, entries: Entry[]): void {
    const section = page.createDiv({ cls: 'bz-sec' })
    const head = section.createDiv({ cls: 'bz-sec-head' })
    head.createDiv({ cls: 'bz-sec-title', text: '最近记的' })
    head.createDiv({ cls: 'bz-sec-hint', text: '点一行去账单页' })

    const sorted = [...entries]
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 6)

    for (const entry of sorted) {
      const row = section.createEl('button', { cls: 'bz-home-line' })
      row.type = 'button'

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

      const main = row.createDiv({ cls: 'bz-home-line-main' })
      main.createDiv({ cls: 'bz-home-line-name', text: entry.merchant || '（无对方）' })
      const categoryId = entry.subCategoryId ?? entry.categoryId
      main.createDiv({
        cls: 'bz-home-line-sub',
        text: `${entry.date.slice(5)} · ${categoryId ? (getCategoryById(categoryId)?.name ?? '未分类') : '未分类'}`,
      })

      row.createDiv({
        cls: `bz-home-line-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
        text: formatSigned(entry.amountCents, entry.flowType),
      })

      row.addEventListener('click', () => void this.plugin.openBills())
    }

    const more = section.createEl('button', { cls: 'bz-home-more', text: '查看全部账单 →' })
    more.type = 'button'
    more.addEventListener('click', () => void this.plugin.openBills())
  }
}
