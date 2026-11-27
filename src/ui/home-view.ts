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

import type { Entry } from '../core/model/types'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { BillDetailModal } from './bill-detail-modal'
import { formatCents, formatSigned } from './format'
import { button, createPage, emptyState, icon, obsidianIcon, pageHead } from './kit'
import { Pane, type ShellHost } from './pane'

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

export class HomePane extends Pane {
  private renderToken = 0

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass('bz-home')
    await this.render()
  }

  override async refresh(): Promise<void> {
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
        title: t('home.empty.title'),
        desc: t('home.empty.desc'),
        actions: (host) => {
          button(host, {
            label: t('home.action.import'),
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
      eyebrow: t('home.eyebrow', { n: total }),
      title: `${t('home.title')} `,
      accent: `${formatCents(totals.expense)}。`,
      lede: t('home.lede', { income: formatCents(totals.income), count: totals.count }),
      actions: (host) => {
        button(host, {
          label: t('home.btn.bills'),
          icon: 'wallet',
          onClick: () => void this.host.go('bills'),
        })
        button(host, {
          label: t('home.btn.insight'),
          icon: 'chart',
          variant: 'ink',
          onClick: () => void this.host.go('insight'),
        })
      },
    })
  }

  /** 四个入口：两条录入路径 + 两个查看路径 */
  private renderActions(page: HTMLElement): void {
    const actions: ActionSpec[] = [
      {
        icon: 'file-down',
        title: t('home.action.import'),
        desc: t('home.action.importDesc'),
        onClick: () => this.plugin.pickFile(),
      },
      {
        icon: 'scan-line',
        title: t('home.action.screenshot'),
        desc: t('home.action.screenshotDesc'),
        onClick: () => this.plugin.openEntryModal('screenshot'),
      },
      {
        icon: 'pencil-line',
        title: t('home.action.manual'),
        desc: t('home.action.manualDesc'),
        onClick: () => this.plugin.openEntryModal('manual'),
      },
      {
        icon: 'message-square',
        title: t('home.action.ask'),
        desc: t('home.action.askDesc'),
        onClick: () => void this.host.go('chat'),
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
      number.createEl('small', { text: t('home.kpi.unit') })
      card.createDiv({ cls: 'bz-kpi-hint', text: hint })
    }

    kpi(
      t('home.kpi.expense'),
      formatCents(totals.expense),
      t('home.kpi.expenseHint', { count: monthly.length, days }),
      true,
    )
    kpi(t('home.kpi.income'), formatCents(totals.income), t('home.kpi.incomeHint'))
    kpi(
      t('home.kpi.balance'),
      totals.income - totals.expense < 0
        ? `-${formatCents(totals.income - totals.expense)}`
        : formatCents(totals.income - totals.expense),
      t('home.kpi.balanceHint'),
    )
    kpi(
      t('home.kpi.avg'),
      formatCents(Math.round(totals.expense / Math.max(1, days))),
      t('home.kpi.avgHint'),
    )
  }

  private renderRecent(page: HTMLElement, entries: Entry[]): void {
    const section = page.createDiv({ cls: 'bz-sec' })
    const head = section.createDiv({ cls: 'bz-sec-head' })
    head.createDiv({ cls: 'bz-sec-title', text: t('home.recent.title') })
    head.createDiv({ cls: 'bz-sec-hint', text: t('home.recent.hint') })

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
      main.createDiv({ cls: 'bz-home-line-name', text: entry.merchant || t('home.noMerchant') })
      const categoryId = entry.subCategoryId ?? entry.categoryId
      main.createDiv({
        cls: 'bz-home-line-sub',
        text: `${entry.date.slice(5)} · ${categoryId ? (this.plugin.categoryById(categoryId)?.name ?? t('home.uncategorized')) : t('home.uncategorized')}`,
      })

      row.createDiv({
        cls: `bz-home-line-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
        text: formatSigned(entry.amountCents, entry.flowType),
      })

      row.addEventListener('click', () => {
        new BillDetailModal(this.app, this.plugin, entry, () => void this.render()).open()
      })
    }

    const more = section.createEl('button', { cls: 'bz-home-more', text: t('home.recent.more') })
    more.type = 'button'
    more.addEventListener('click', () => void this.host.go('bills'))
  }
}
