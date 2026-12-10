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
import { totalsOf, type Totals } from '../core/ledger/stats'
import { t } from '../i18n/strings'
import { currencyUnit } from '../core/ledger/currency'
import type BzBillPlugin from '../main'
import { BillDetailModal } from './bill-detail-modal'
import { formatCents, formatNetExpense, formatSigned } from './format'
import {
  HOME_ACTION_MODULE_IDS,
  type HomeModuleId,
  isHomeModuleHidden,
} from './home-modules'
import { button, createPage, emptyState, icon, obsidianIcon, pageHead } from './kit'
import { Pane, type ShellHost } from './pane'

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
}

interface ActionSpec {
  id: HomeModuleId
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
    let month = monthKey(now)
    let monthly = entries.filter((entry) => entry.date.startsWith(month))
    // 当月一笔都没有、账本里却有数据：回退到最近有记账的那个月。
    // 12 月刚导入 8–11 月的账单时，首页不能显示「这个月花了 0.00」，
    // 而账单页明明有 158 笔、11 月净支出 1,115.67。
    if (monthly.length === 0 && entries.length > 0) {
      let latest = entries[0]!.date
      for (const entry of entries) {
        if (entry.date > latest) latest = entry.date
      }
      month = latest.slice(0, 7)
      monthly = entries.filter((entry) => entry.date.startsWith(month))
    }
    const current = month === monthKey(now)
    const period = current
      ? t('home.period.current')
      : t('home.period.month', { month: Number(month.slice(5, 7)) })
    // 和账单页用同一个 totalsOf：原来首页自己数「有记录的天数」，
    // 只收红包的那天也被算进日均支出，导致首页 46.60、账单页 58.25。
    const totals = totalsOf(monthly)
    const hidden = this.plugin.settings.homeHidden

    this.renderHead(page, totals, entries.length, period, current)

    if (entries.length === 0) {
      this.renderActions(page, hidden)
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

    this.renderActions(page, hidden)
    this.renderKpis(page, totals, hidden, period)
    this.renderRecent(page, entries)
  }

  private renderHead(
    page: HTMLElement,
    totals: Totals,
    total: number,
    period: string,
    current: boolean,
  ): void {
    // 净退款月标题强调「退回来」，与分析页 / 月报 / AI 摘要同一口径
    const net = formatNetExpense(totals.netExpenseCents)
    pageHead(page, {
      eyebrow: t('home.eyebrow', { n: total }),
      title: current
        ? `${t('home.title')} `
        : `${t('home.titleMonth', { period })} `,
      accent: `${net.text}${t('common.period')}`,
      lede: t(current ? 'home.lede' : 'home.ledeMonth', {
        income: formatCents(totals.incomeCents),
        count: totals.count,
        cur: currencyUnit(),
        period,
      }),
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

  /** 四个入口：两条录入路径 + 两个查看路径（可在设置里单独关掉） */
  private renderActions(page: HTMLElement, hidden: readonly HomeModuleId[]): void {
    const specs: Record<(typeof HOME_ACTION_MODULE_IDS)[number], ActionSpec> = {
      import: {
        id: 'import',
        icon: 'file-down',
        title: t('home.action.import'),
        desc: t('home.action.importDesc'),
        onClick: () => this.plugin.pickFile(),
      },
      screenshot: {
        id: 'screenshot',
        icon: 'scan-line',
        title: t('home.action.screenshot'),
        desc: t('home.action.screenshotDesc'),
        onClick: () => this.plugin.openEntryModal('screenshot'),
      },
      manual: {
        id: 'manual',
        icon: 'pencil-line',
        title: t('home.action.manual'),
        desc: t('home.action.manualDesc'),
        onClick: () => this.plugin.openEntryModal('manual'),
      },
      ask: {
        id: 'ask',
        icon: 'message-square',
        title: t('home.action.ask'),
        desc: t('home.action.askDesc'),
        onClick: () => void this.host.go('chat'),
      },
    }

    const actions = HOME_ACTION_MODULE_IDS.map((id) => specs[id]).filter(
      (action) => !isHomeModuleHidden(hidden, action.id),
    )
    // 全关掉时不建空网格：上边距会留出一块没有内容的空白
    if (actions.length === 0) return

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
    totals: Totals,
    hidden: readonly HomeModuleId[],
    period: string,
  ): void {
    // 只收钱的日子不该摊进「日均支出」：否则同一个月里，
    // 首页和账单页会给出两个日均（46.60 vs 58.25），谁都不信自己算的。
    const days = totals.activeDays

    /* 「本月支出」是主卡，永远显示；其余三张可按设置关掉。
       列宽按可见张数切换（data-visible），免得固定四列留出空洞。 */
    const net = formatNetExpense(totals.netExpenseCents)
    const avgCents = days > 0 ? Math.round(totals.netExpenseCents / days) : 0
    const avg = formatNetExpense(avgCents)
    const cards: {
      module?: HomeModuleId
      label: string
      value: string
      hint: string
      hero?: boolean
    }[] = [
      {
        module: undefined,
        label: t('home.kpi.expense', { period }),
        value: net.text,
        hint: t('home.kpi.expenseHint', { count: totals.count, days }),
        hero: true,
      },
      {
        module: 'income',
        label: t('home.kpi.income', { period }),
        value: formatCents(totals.incomeCents),
        hint: t('home.kpi.incomeHint'),
      },
      {
        module: 'balance',
        label: t('home.kpi.balance', { period }),
        value:
          totals.balanceCents < 0
            ? `-${formatCents(totals.balanceCents)}`
            : formatCents(totals.balanceCents),
        hint: t('home.kpi.balanceHint'),
      },
      {
        module: 'avg',
        label: t('home.kpi.avg', { period }),
        value: avg.text,
        hint: t('home.kpi.avgHint'),
      },
    ]

    const visible = cards.filter(
      (card) => card.module === undefined || !isHomeModuleHidden(hidden, card.module),
    )

    const grid = page.createDiv({ cls: 'bz-kpis' })
    grid.setAttr('data-visible', String(visible.length))

    for (const card of visible) {
      const el = grid.createDiv({ cls: `bz-kpi${card.hero ? ' is-hero' : ''}` })
      el.createDiv({ cls: 'bz-kpi-label', text: card.label })
      const number = el.createDiv({ cls: 'bz-kpi-value' })
      number.appendText(card.value)
      number.createEl('small', { text: t('home.kpi.unit', { cur: currencyUnit() }) })
      el.createDiv({ cls: 'bz-kpi-hint', text: card.hint })
    }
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
