/**
 * 账单分析视图：确定性统计 + AI 对话。
 *
 * 排版顺序即思考顺序：先看「这个月花了多少」，再看「花在哪」，
 * 最后才是「为什么」——「为什么」交给 AI，前两步不花一分钱。
 *
 * 统计永远可用：没配 API Key、断网、模型挂了，上面的卡片和条形图照常显示。
 * 这是刻意的：AI 是增强，不是前置条件。
 */

import { ItemView, type WorkspaceLeaf } from 'obsidian'

import { buildChartPayload } from '../core/chart'
import { BUILTIN_CATEGORIES } from '../core/classify/index'
import { summarizeEntries } from '../core/insight'
import type { InsightRange, InsightSummary } from '../core/insight'
import type BzBillPlugin from '../main'
import { renderChart } from './chart'
import { formatCents } from './format'
import { button, createPage, emptyState, pageHead, section } from './kit'

export const INSIGHT_VIEW_TYPE = 'bz-bill-insight'

type RangePreset = 'thisMonth' | 'lastMonth' | 'last30' | 'thisYear' | 'all'

const PRESET_OPTIONS: readonly { value: RangePreset; label: string }[] = [
  { value: 'thisMonth', label: '本月' },
  { value: 'lastMonth', label: '上月' },
  { value: 'last30', label: '近 30 天' },
  { value: 'thisYear', label: '今年' },
  { value: 'all', label: '全部' },
]

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function dateText(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 预设 → 闭区间日期。`all` 不传上下限，由数据自己决定 */
export function presetRange(preset: RangePreset, now = new Date()): InsightRange {
  const year = now.getFullYear()
  const month = now.getMonth()

  if (preset === 'thisMonth') {
    return {
      from: `${year}-${pad2(month + 1)}-01`,
      to: dateText(new Date(year, month + 1, 0)),
    }
  }
  if (preset === 'lastMonth') {
    const first = new Date(year, month - 1, 1)
    const last = new Date(year, month, 0)
    return { from: dateText(first), to: dateText(last) }
  }
  if (preset === 'last30') {
    return { from: dateText(new Date(year, month, now.getDate() - 29)), to: dateText(now) }
  }
  if (preset === 'thisYear') {
    return { from: `${year}-01-01`, to: `${year}-12-31` }
  }
  return {}
}

function categoryNameOf(categoryId: string): string {
  return BUILTIN_CATEGORIES.find((category) => category.id === categoryId)?.name ?? '其他'
}

function shareText(share: number): string {
  return `${Math.round(share * 100)}%`
}

export class InsightView extends ItemView {
  private readonly plugin: BzBillPlugin
  private preset: RangePreset = 'thisMonth'
  private renderToken = 0
  /** 上一轮画过的图表清理函数：重绘前必须跑完，否则 Chartist 的尺寸监听会漏 */
  private disposeCharts: (() => void)[] = []

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return INSIGHT_VIEW_TYPE
  }

  override getDisplayText(): string {
    return '账单分析'
  }

  override getIcon(): string {
    return 'bar-chart-2'
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken

    const range = presetRange(this.preset)
    const all = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return

    this.contentEl.addClass('bz-insight')
    for (const dispose of this.disposeCharts) dispose()
    this.disposeCharts = []
    const page = createPage(this.contentEl, 'bz-insight-page')

    const categoryNames: Record<string, string> = {}
    for (const category of BUILTIN_CATEGORIES) categoryNames[category.id] = category.name

    const summary = summarizeEntries(all, {
      ...range,
      now: new Date().toISOString(),
      categoryNames,
    })

    this.renderHead(page, summary)

    if (all.length === 0) {
      emptyState(page, {
        icon: 'chart',
        title: '还没有可以分析的账目',
        desc: '先把账单导入并确认入库，这里会自动汇总。分类、商户、异常全部在本地算，不联网。',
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

    this.renderKpis(page, summary)
    this.renderTrend(page, summary)
    this.renderCategories(page, summary)
    this.renderMerchants(page, summary)
    this.renderFlow(page, summary)
    this.renderAnomalies(page, summary)
    this.renderChatCta(page)
  }

  private renderHead(page: HTMLElement, summary: InsightSummary): void {
    const from = summary.range.from ?? '更早'
    const to = summary.range.to ?? '今天'

    pageHead(page, {
      eyebrow: `${from} — ${to} · ${summary.entryCount} 笔已入库`,
      title: '钱去哪了，',
      accent: '一眼看得见。',
      lede: '数字先由确定性代码算好，AI 只负责解释和比较。没有配置 Key 也能看完整页。',
      actions: (host) => {
        const seg = host.createDiv({ cls: 'bz-seg' })
        for (const preset of PRESET_OPTIONS) {
          const tab = seg.createEl('button', {
            cls: preset.value === this.preset ? 'is-active' : '',
            text: preset.label,
          })
          tab.type = 'button'
          tab.addEventListener('click', () => {
            this.preset = preset.value
            void this.render()
          })
        }

        button(host, {
          label: '刷新',
          icon: 'refresh',
          onClick: () => void this.render(),
        })
      },
    })
  }

  private kpi(
    page: HTMLElement,
    label: string,
    value: string,
    hint: string,
    hero = false,
  ): void {
    const cardEl = page.createDiv({ cls: `bz-kpi${hero ? ' is-hero' : ''}` })
    cardEl.createDiv({ cls: 'bz-kpi-label', text: label })
    const number = cardEl.createDiv({ cls: 'bz-kpi-value' })
    number.appendText(value)
    number.createEl('small', { text: '元' })
    cardEl.createDiv({ cls: 'bz-kpi-hint', text: hint })
  }

  private renderKpis(page: HTMLElement, summary: InsightSummary): void {
    const grid = page.createDiv({ cls: 'bz-kpis' })

    const rangeText =
      summary.range.from !== undefined && summary.range.to !== undefined
        ? `${summary.range.from} — ${summary.range.to}`
        : '全部账目'

    this.kpi(
      grid,
      '净支出',
      formatCents(summary.netExpenseCents),
      `${rangeText} · ${summary.entryCount} 笔`,
      true,
    )
    this.kpi(
      grid,
      '支出',
      formatCents(summary.expenseCents),
      `退款冲减 ${formatCents(summary.refundCents)}`,
    )
    this.kpi(grid, '收入', formatCents(summary.incomeCents), `${summary.activeDays} 天有支出`)
    this.kpi(grid, '日均净支出', formatCents(summary.avgDailyCents), '按有支出的日子算')
  }

  // ============================================================
  // 图表（Chartist）
  // ============================================================

  /**
   * 按月走势。
   *
   * 区间里只有一个月时不出图：单点折线比没有图更误导，
   * 用户会以为「这个月就这么多」而看不出它其实没有走势可言。
   */
  private renderTrend(page: HTMLElement, summary: InsightSummary): void {
    if (summary.months.length < 2) return
    const payload = buildChartPayload({ kind: 'months', limit: 12 }, summary)
    if (payload === null) return
    this.disposeCharts.push(renderChart(page, payload))
  }

  /** 收支构成：支出、收入、退款三条腿，环形比三个孤零零的数字更能说明结构 */
  private renderFlow(page: HTMLElement, summary: InsightSummary): void {
    const payload = buildChartPayload({ kind: 'flow' }, summary)
    if (payload === null) return
    this.disposeCharts.push(renderChart(page, payload))
  }

  private renderCategories(page: HTMLElement, summary: InsightSummary): void {
    const items = summary.categories.filter((item) => item.amountCents > 0).slice(0, 8)
    const block = section(page, { title: '花在哪', hint: '按净额，已冲减退款' })

    if (items.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: '这段时间没有支出' })
      return
    }

    const max = items[0]?.amountCents ?? 1
    for (const item of items) {
      const row = block.createDiv({ cls: 'bz-bar-row' })
      const head = row.createDiv({ cls: 'bz-bar-top' })
      head.createDiv({ cls: 'bz-bar-name', text: categoryNameOf(item.categoryId) })
      head.createDiv({
        cls: 'bz-bar-val',
        text: `${formatCents(item.amountCents)} · ${shareText(item.share)}`,
      })
      const track = row.createDiv({ cls: 'bz-bar-track' })
      const fill = track.createDiv({ cls: 'bz-bar-fill' })
      fill.style.width = `${Math.max(2, Math.round((item.amountCents / max) * 100))}%`
    }
  }

  private renderMerchants(page: HTMLElement, summary: InsightSummary): void {
    const items = summary.merchants.filter((item) => item.netCents > 0).slice(0, 6)
    const block = section(page, { title: '花给谁', hint: `净额 Top ${items.length}` })

    if (items.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: '没有商户数据' })
      return
    }

    items.forEach((item, index) => {
      const row = block.createDiv({ cls: 'bz-merchant' })
      row.createDiv({ cls: 'bz-merchant-rank', text: String(index + 1).padStart(2, '0') })
      row.createDiv({ cls: 'bz-merchant-name', text: item.merchant || '（无对方）' })
      row.createDiv({ cls: 'bz-merchant-count', text: `${item.count} 笔` })
      row.createDiv({ cls: 'bz-merchant-amount', text: formatCents(item.netCents) })
    })
  }

  private renderAnomalies(page: HTMLElement, summary: InsightSummary): void {
    const block = section(page, {
      title: '值得注意',
      hint: `${summary.anomalies.length} 条 · 按影响排序`,
    })

    if (summary.anomalies.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: '这段时间没有发现异常' })
      return
    }

    for (const anomaly of summary.anomalies) {
      const row = block.createDiv({ cls: 'bz-anomaly' })
      row.createDiv({ cls: 'bz-anomaly-icon', text: '!' })
      row.createDiv({ cls: 'bz-anomaly-text', text: anomaly.text })
    }
  }

  // ============================================================
  // 对话入口
  // ============================================================

  /**
   * 对话搬到独立视图了。
   *
   * 统计页底部塞一个输入框，既挤不下 Markdown 会话记录，也没法做流式滚动；
   * 这里只留一句引导，真正的对话框在 `ChatView`。
   */
  private renderChatCta(page: HTMLElement): void {
    const wrap = page.createDiv({ cls: 'bz-chat-cta' })
    const left = wrap.createDiv({ cls: 'bz-chat-cta-text' })
    left.createDiv({ cls: 'bz-sec-title', text: '想再往下问一层？' })
    left.createDiv({
      cls: 'bz-chat-cta-desc',
      text: this.plugin.settings.aiApiKey.trim() === ''
        ? 'AI 对话可以解释这些数字，但要先在设置里填 API Key。'
        : 'AI 只解释上面这些算好的数字，不会改动任何一笔账。支持流式回答与会话保存。',
    })

    button(wrap, {
      label: '打开 AI 对话',
      icon: 'message',
      variant: 'ink',
      onClick: () => void this.plugin.openChat(),
    })
  }
}
