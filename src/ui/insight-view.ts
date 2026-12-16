/**
 * 账单分析视图：确定性统计 + AI 对话。
 *
 * 排版顺序即思考顺序：先看「这个月花了多少」，再看「花在哪」，
 * 最后才是「为什么」——「为什么」交给 AI，前两步不花一分钱。
 *
 * 统计永远可用：没配 API Key、断网、模型挂了，上面的卡片和条形图照常显示。
 * 这是刻意的：AI 是增强，不是前置条件。
 */

import { buildChartPayload } from '../core/chart'
import { summarizeEntries } from '../core/insight'
import { analyzeDeep, type DeepInsight, type MerchantDepthItem } from '../core/insight/deep'
import { detectSubscriptions } from '../core/insight/subscriptions'
import type { InsightRange, InsightSummary } from '../core/insight'
import { localDateString } from '../core/util/local-date'
import type { Entry } from '../core/model/types'
import { t, type MsgKey } from '../i18n/strings'
import { currencyUnit } from '../core/ledger/currency'
import { can } from '../license/entitlement'
import type BzBillPlugin from '../main'
import { renderChart, renderDriftChart, renderForecastChart } from './chart'
import { formatCents, formatNetExpense } from './format'
import { button, createPage, emptyState, pageHead, section } from './kit'
import { Pane, type ShellHost } from './pane'
import { openUnlock } from './unlock-modal'

type RangePreset = 'thisMonth' | 'lastMonth' | 'last30' | 'thisYear' | 'all' | 'custom'

const PRESET_OPTIONS: readonly { value: RangePreset; labelKey: MsgKey }[] = [
  { value: 'thisMonth', labelKey: 'insight.preset.thisMonth' },
  { value: 'lastMonth', labelKey: 'insight.preset.lastMonth' },
  { value: 'last30', labelKey: 'insight.preset.last30' },
  { value: 'thisYear', labelKey: 'insight.preset.thisYear' },
  { value: 'all', labelKey: 'insight.preset.all' },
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

export class InsightPane extends Pane {
  private preset: RangePreset = 'all'
  /** 自定义区间的起止；只有 preset==='custom' 时才生效 */
  private customFrom = ''
  private customTo = ''
  private renderToken = 0
  /** 上一轮画过的图表清理函数：重绘前必须跑完，否则 Chartist 的尺寸监听会漏 */
  private disposeCharts: (() => void)[] = []

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  override async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken

    const range =
      this.preset === 'custom'
        ? {
            ...(this.customFrom === '' ? {} : { from: this.customFrom }),
            ...(this.customTo === '' ? {} : { to: this.customTo }),
          }
        : presetRange(this.preset)
    const all = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return

    this.contentEl.addClass('bz-insight')
    for (const dispose of this.disposeCharts) dispose()
    this.disposeCharts = []
    const page = createPage(this.contentEl, 'bz-insight-page')

    const categoryNames: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) categoryNames[category.id] = category.name

    const summary = summarizeEntries(all, {
      ...range,
      now: localDateString(),
      categoryNames,
    })

    this.renderHead(page, summary)

    if (all.length === 0) {
      emptyState(page, {
        icon: 'chart',
        title: t('insight.empty.title'),
        desc: t('insight.empty.desc'),
        actions: (host) => {
          button(host, {
            label: t('bills.empty.action'),
            variant: 'ink',
            onClick: () => void this.host.go('review'),
          })
        },
      })
      return
    }

    this.renderKpis(page, summary)
    this.renderTrend(page, summary)
    this.renderCategories(page, summary)
    this.renderMerchants(page, summary)
    this.renderSubscriptions(page, all)
    this.renderFlow(page, summary)

    // 高级版的八个维度：没激活就完全不算，省 CPU 也省内存
    const payday = this.plugin.settings.payday
    const deep = can('analysisDeep')
      ? analyzeDeep(all, {
          ...range,
          now: localDateString(),
          // 用户填了就照用，留空交给 core 从收入记录里猜
          ...(payday > 0 ? { payday } : {}),
        })
      : null

    // 「值得注意」：基础版 4 类，高级版多 6 类，同一个区块里连着读
    this.renderAnomalies(page, summary, deep)

    if (deep !== null) {
      this.renderForecast(page, deep)
      this.renderProPair(page, deep)
      this.renderHeatmap(page, deep)
    } else {
      this.renderProUpsell(page)
    }

    this.renderChatCta(page)
  }

  private renderHead(page: HTMLElement, summary: InsightSummary): void {
    const from = summary.range.from ?? t('insight.head.from')
    const to = summary.range.to ?? t('insight.head.to')

    pageHead(page, {
      eyebrow: t('insight.head.eyebrow', { from, to, n: summary.entryCount }),
      title: t('insight.head.title'),
      accent: t('insight.head.accent'),
      actions: (host) => {
        const seg = host.createDiv({ cls: 'bz-seg' })
        for (const preset of PRESET_OPTIONS) {
          const tab = seg.createEl('button', {
            cls: preset.value === this.preset ? 'is-active' : '',
            text: t(preset.labelKey),
          })
          tab.type = 'button'
          tab.addEventListener('click', () => {
            this.preset = preset.value
            void this.render()
          })
        }

        // 自定义区间：预设之外的任意起止，看「去年双十一」这种跨月区间
        const custom = host.createDiv({ cls: 'bz-range-custom' })
        const from = custom.createEl('input', { cls: 'bz-input', type: 'date' })
        custom.createSpan({ cls: 'bz-range-between', text: t('insight.head.between') })
        const to = custom.createEl('input', { cls: 'bz-input', type: 'date' })
        from.value = this.customFrom
        to.value = this.customTo
        const useCustom = (): void => {
          if (from.value !== '' && to.value !== '' && from.value > to.value) return
          this.customFrom = from.value
          this.customTo = to.value
          this.preset = 'custom'
          void this.render()
        }
        from.addEventListener('change', useCustom)
        to.addEventListener('change', useCustom)

        button(host, {
          label: t('insight.btn.refresh'),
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
    number.createEl('small', { text: t('insight.kpi.unit', { cur: currencyUnit() }) })
    cardEl.createDiv({ cls: 'bz-kpi-hint', text: hint })
  }

  private renderKpis(page: HTMLElement, summary: InsightSummary): void {
    const grid = page.createDiv({ cls: 'bz-kpis' })

    const rangeText =
      summary.range.from !== undefined && summary.range.to !== undefined
        ? `${summary.range.from} — ${summary.range.to}`
        : t('insight.kpi.allRange')

    // 净退款月写成「退回来」，不取绝对值冒充支出；与月报 / AI 摘要 / 首页同一口径
    const net = formatNetExpense(summary.netExpenseCents)
    this.kpi(
      grid,
      t('insight.kpi.net'),
      net.text,
      t('insight.kpi.netHint', { range: rangeText, n: summary.entryCount }),
      true,
    )
    this.kpi(
      grid,
      t('insight.kpi.expense'),
      formatCents(summary.expenseCents),
      t('insight.kpi.refundHint', { amount: formatCents(summary.refundCents) }),
    )
    this.kpi(
      grid,
      t('insight.kpi.income'),
      formatCents(summary.incomeCents),
      t('insight.kpi.activeDays', { n: summary.activeDays }),
    )
    this.kpi(
      grid,
      t('insight.kpi.avg'),
      formatCents(summary.avgDailyCents),
      t('insight.kpi.avgHint'),
    )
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
    // 分析页的走势是竖柱（本月那根高亮 + 图下脚注）；AI 回答里的月度图仍是带均线的折线
    const payload = buildChartPayload({ kind: 'months', limit: 12 }, summary, {
      form: 'bar-vertical',
    })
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
    const categoryNames: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) categoryNames[category.id] = category.name
    const payload = buildChartPayload({ kind: 'categories', limit: 8 }, summary, { categoryNames })
    if (payload === null) {
      const block = section(page, { title: t('insight.cat.title'), hint: t('insight.cat.hint') })
      block.createDiv({ cls: 'bz-muted', text: t('insight.cat.empty') })
      return
    }
    this.disposeCharts.push(renderChart(page, payload))
  }

  private renderMerchants(page: HTMLElement, summary: InsightSummary): void {
    const items = summary.merchants.filter((item) => item.netCents > 0).slice(0, 6)
    const block = section(page, {
      title: t('insight.merchant.title'),
      hint: t('insight.merchant.hint', { n: items.length }),
    })

    if (items.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: t('insight.merchant.empty') })
      return
    }

    const max = items[0]?.netCents ?? 1
    items.forEach((item, index) => {
      const row = block.createDiv({ cls: 'bz-merchant' })
      row.createDiv({ cls: 'bz-merchant-rank', text: String(index + 1).padStart(2, '0') })
      row.createDiv({ cls: 'bz-merchant-name', text: item.merchant || t('home.noMerchant') })
      row.createDiv({
        cls: 'bz-merchant-count',
        text: t('insight.merchant.count', { n: item.count }),
      })
      row.createDiv({ cls: 'bz-merchant-amount', text: formatCents(item.netCents) })
      const bar = row.createDiv({ cls: 'bz-merchant-bar' })
      const track = bar.createDiv({ cls: 'bz-bar-track' })
      const fill = track.createDiv({ cls: 'bz-bar-fill' })
      fill.style.width = `${Math.max(2, Math.round((item.netCents / max) * 100))}%`
    })
  }

  private renderSubscriptions(page: HTMLElement, entries: Entry[]): void {
    // 基础版只列最近扣过的三条；高级版给完整清单（含下次扣款日）
    const limit = can('analysisDeep') ? 8 : 3
    const all = detectSubscriptions(entries, { now: localDateString() })
    // 过期订阅不进月化合计：只作为虚线泡标最后扣款日
    const activeAll = all.filter((item) => !item.expired)
    const active = activeAll.slice(0, limit)
    const expiredAll = all.filter((item) => item.expired)
    const expired = can('analysisDeep')
      ? expiredAll
      : expiredAll.slice(0, Math.max(0, limit - active.length))
    const block = section(page, {
      title: t('insight.sub.title'),
      hint: t('insight.sub.hint'),
    })

    if (all.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: t('insight.sub.empty') })
      return
    }

    // 月化合计按全部未过期订阅算，不被气泡条数上限截断
    const totalMonthly = activeAll.reduce((sum, item) => sum + item.monthlyCents, 0)
    block.createDiv({
      cls: 'bz-sub-total',
      text: t('insight.sub.total', {
        amount: formatCents(totalMonthly),
        cur: currencyUnit(),
        n: activeAll.length,
      }),
    })

    const orbs = block.createDiv({ cls: 'bz-sub-orbs' })
    const maxMonthly = Math.max(...active.map((item) => item.monthlyCents), 1)
    for (const item of active) {
      const orb = orbs.createDiv({ cls: 'bz-sub-orb' })
      const size = 74 + Math.round(46 * Math.sqrt(item.monthlyCents / maxMonthly))
      orb.setCssProps({ width: `${size}px`, height: `${size}px` })
      orb.createEl('b', { text: formatCents(item.monthlyCents) })
      orb.createSpan({ cls: 'bz-sub-orb-name', text: item.merchant })
      orb.createEl('small', { text: t('insight.sub.orbNext', { date: item.nextDate.slice(5) }) })
    }
    for (const item of expired) {
      const orb = orbs.createDiv({ cls: 'bz-sub-orb is-expired' })
      orb.setCssProps({ width: '72px', height: '72px' })
      orb.createEl('b', { text: formatCents(item.avgCents) })
      orb.createSpan({ cls: 'bz-sub-orb-name', text: item.merchant })
      orb.createEl('small', {
        text: t('insight.sub.expiredOrb', { date: item.lastDate.slice(5) }),
      })
    }
  }

  private renderAnomalies(
    page: HTMLElement,
    summary: InsightSummary,
    deep: DeepInsight | null,
  ): void {
    // 基础版四类 + 高级版六类，同一张清单读下来；不拆成两个区块，
    // 用户不需要知道哪条是买的、哪条是送的
    const items = [...summary.anomalies, ...(deep?.extraAnomalies ?? [])]
    const block = section(page, {
      title: t('insight.anomaly.title'),
      hint: t('insight.anomaly.hint', { n: items.length }),
    })

    if (items.length === 0) {
      block.createDiv({ cls: 'bz-muted', text: t('insight.anomaly.empty') })
      return
    }

    // 刻度条：每条对应一条异常，按涉及金额定高；重点取金额最大的三个不同类
    const ranked = items
      .map((item, index) => ({ item, index, amount: item.amountCents ?? 0 }))
      .sort((a, b) => b.amount - a.amount)
    const hot: typeof ranked = []
    const seenKinds = new Set<string>()
    for (const entry of ranked) {
      if (entry.amount <= 0 || seenKinds.has(entry.item.kind)) continue
      seenKinds.add(entry.item.kind)
      hot.push(entry)
      if (hot.length >= 3) break
    }
    const hotIndices = new Set(hot.map((entry) => entry.index))
    const maxAmount = Math.max(...items.map((item) => item.amountCents ?? 0), 1)
    const ticks = block.createDiv({ cls: 'bz-anomaly-ticks' })
    items.forEach((item, index) => {
      const tick = ticks.createDiv({ cls: `bz-anomaly-tick${hotIndices.has(index) ? ' is-hot' : ''}` })
      const height = item.amountCents !== undefined
        ? Math.max(18, Math.round((item.amountCents / maxAmount) * 100))
        : 30
      tick.setCssProps({ height: `${height}%` })
    })

    if (hot.length > 0) {
      const keys = block.createDiv({ cls: 'bz-anomaly-keys' })
      for (const entry of hot) {
        const key = keys.createDiv({ cls: 'bz-anomaly-key' })
        key.createSpan({
          cls: 'bz-anomaly-key-label',
          text: t(`anomaly.kind.${entry.item.kind}` as MsgKey),
        })
        key.createEl('b', { text: formatCents(entry.amount) })
      }
    }
    block.createDiv({
      cls: 'bz-anomaly-summary',
      text: t('insight.anomaly.summary', {
        n: new Set(items.map((item) => item.kind)).size,
        m: hot.length,
      }),
    })

    for (const anomaly of items) {
      const row = block.createDiv({ cls: 'bz-anomaly' })
      row.createDiv({ cls: 'bz-anomaly-icon', text: '!' })
      const body = row.createDiv({ cls: 'bz-anomaly-body' })
      body.createDiv({ cls: 'bz-anomaly-text', text: anomaly.text })
      if (anomaly.amountCents !== undefined || anomaly.date !== undefined) {
        const tags = body.createDiv({ cls: 'bz-anomaly-tags' })
        if (anomaly.amountCents !== undefined) {
          tags.createSpan({ cls: 'bz-anomaly-tag is-amount', text: formatCents(anomaly.amountCents) })
        }
        if (anomaly.date !== undefined) {
          tags.createSpan({ cls: 'bz-anomaly-tag is-date', text: anomaly.date })
        }
      }
    }
  }

  // ============================================================
  // 高级版：八个维度
  // ============================================================

  /** 卡的骨架：标题 + 右侧一句说明，正文交给调用方 */
  private proCard(parent: HTMLElement, title: string, hint: string): HTMLElement {
    const card = parent.createDiv({ cls: 'bz-pro-card' })
    const head = card.createDiv({ cls: 'bz-pro-head' })
    head.createDiv({ cls: 'bz-pro-title', text: title })
    head.createDiv({ cls: 'bz-pro-hint', text: hint })
    return card.createDiv({ cls: 'bz-pro-body' })
  }

  /** 没激活时的那一条：说清「还有八块」，不装作页面已经到底 */
  private renderProUpsell(page: HTMLElement): void {
    const box = page.createDiv({ cls: 'bz-pro-upsell' })
    const text = box.createDiv({ cls: 'bz-pro-upsell-text' })
    text.createDiv({ cls: 'bz-pro-upsell-title', text: t('insight.pro.title') })
    text.createDiv({ cls: 'bz-pro-upsell-desc', text: t('insight.pro.desc') })
    button(box, {
      label: t('insight.pro.cta'),
      onClick: () => openUnlock(this.plugin.app, 'forecast'),
    })
  }

  private renderForecast(page: HTMLElement, deep: DeepInsight): void {
    const forecast = deep.forecast
    if (forecast === null) return

    const wrap = page.createDiv({ cls: 'bz-pro-forecast' })
    const main = wrap.createDiv({ cls: 'bz-pro-forecast-main' })
    main.createDiv({
      cls: 'bz-pro-kicker',
      text: t('insight.forecast.hint', {
        elapsed: forecast.daysElapsed,
        total: forecast.daysInMonth,
      }),
    })

    const big = main.createDiv({ cls: 'bz-pro-big' })
    big.appendText(formatCents(forecast.projectedCents))
    big.createEl('small', { text: t('insight.forecast.estimated') })

    main.createDiv({
      cls: 'bz-pro-desc',
      text: t('insight.forecast.desc', {
        elapsed: forecast.daysElapsed,
        total: forecast.daysInMonth,
        spent: formatCents(forecast.spentCents),
      }),
    })

    const track = main.createDiv({ cls: 'bz-pro-track' })
    const fill = track.createDiv({ cls: 'bz-pro-track-fill' })
    fill.style.width = `${Math.min(100, Math.round((forecast.daysElapsed / forecast.daysInMonth) * 100))}%`
    main.createDiv({
      cls: 'bz-pro-scale',
      text: t('insight.forecast.elapsed', { elapsed: forecast.daysElapsed }),
    })
    renderForecastChart(main, forecast)

    if (forecast.recentMedianCents !== undefined) {
      const side = wrap.createDiv({ cls: 'bz-pro-forecast-side' })
      side.createDiv({ cls: 'bz-pro-kicker', text: t('insight.forecast.median') })
      side.createDiv({ cls: 'bz-pro-side-num', text: formatCents(forecast.recentMedianCents) })
    }
  }

  /** 两列网格：前两行成对，商户深度通栏，最后一行再成对 */
  private renderProPair(page: HTMLElement, deep: DeepInsight): void {
    const grid = page.createDiv({ cls: 'bz-pro-grid' })
    this.renderStructure(grid, deep)
    this.renderConcentration(grid, deep)

    const grid2 = page.createDiv({ cls: 'bz-pro-grid' })
    this.renderRhythm(grid2, deep)
    this.renderPayWindow(grid2, deep)

    this.renderMerchantDepth(page, deep)

    const grid3 = page.createDiv({ cls: 'bz-pro-grid' })
    this.renderDrift(grid3, deep)
    this.renderAging(grid3, deep)
  }

  private renderStructure(grid: HTMLElement, deep: DeepInsight): void {
    const structure = deep.structure
    const body = this.proCard(
      grid,
      t('insight.structure.title'),
      t('insight.structure.hint', { n: structure.count }),
    )

    const chart = body.createDiv({ cls: 'bz-pro-hist' })
    const max = Math.max(...structure.buckets, 1)
    structure.buckets.forEach((count) => {
      const col = chart.createDiv({ cls: 'bz-pro-hist-col' })
      col.createDiv({ cls: 'bz-pro-hist-num', text: String(count) })
      const bar = col.createDiv({ cls: 'bz-pro-hist-bar' })
      bar.style.height = `${Math.max(3, Math.round((count / max) * 100))}%`
    })
    body.createDiv({ cls: 'bz-pro-axis', text: t('insight.structure.axis') })

    const metrics = body.createDiv({ cls: 'bz-pro-metrics' })
    const add = (label: string, value: string): void => {
      const cell = metrics.createDiv({ cls: 'bz-pro-metric' })
      cell.createDiv({ cls: 'bz-pro-metric-label', text: label })
      cell.createDiv({ cls: 'bz-pro-metric-value', text: value })
    }
    add(t('insight.structure.median'), formatCents(structure.medianCents))
    add(t('insight.structure.mean'), formatCents(structure.meanCents))
    add(t('insight.structure.largest'), `${Math.round(structure.largestShare * 100)}%`)
  }

  private renderConcentration(grid: HTMLElement, deep: DeepInsight): void {
    const conc = deep.concentration
    const body = this.proCard(
      grid,
      t('insight.conc.title'),
      t('insight.conc.hint', { n: conc.merchantCount }),
    )

    if (conc.merchantCount === 0) {
      body.createDiv({ cls: 'bz-muted', text: t('insight.mdeep.empty') })
      return
    }

    const pct = Math.round(conc.topShare * 100)
    const hero = body.createDiv({ cls: 'bz-conc-hero' })
    hero.createDiv({ cls: 'bz-conc-pct', text: `${pct}%` })
    hero.createDiv({
      cls: 'bz-conc-sub',
      text: t('insight.conc.sub', { n: conc.merchantCount, pct }),
    })

    // 一个点 = 一家商户：前 10% 染绿，净额最大那家加光晕
    const dots = body.createDiv({ cls: 'bz-conc-dots' })
    conc.shares.forEach((_share, index) => {
      const cls = ['bz-conc-dot']
      if (index < conc.topCount) cls.push('is-top')
      if (index === 0) cls.push('is-big')
      dots.createDiv({ cls: cls.join(' ') })
    })

    const legend = body.createDiv({ cls: 'bz-pro-legend' })
    legend.createSpan({ text: t('insight.conc.top', { n: conc.topCount }) })
    legend.createSpan({ text: t('insight.conc.rest', { n: conc.merchantCount - conc.topCount }) })

    const metrics = body.createDiv({ cls: 'bz-pro-metrics' })
    const add = (label: string, value: string): void => {
      const cell = metrics.createDiv({ cls: 'bz-pro-metric' })
      cell.createDiv({ cls: 'bz-pro-metric-label', text: label })
      cell.createDiv({ cls: 'bz-pro-metric-value', text: value })
    }
    add(t('insight.conc.largest'), `${Math.round(conc.largestShare * 100)}%`)
    add(t('insight.conc.hhi'), conc.hhi.toFixed(2))
  }

  private weekdayLabel(index: number): string {
    const keys: MsgKey[] = [
      'insight.weekday.mon',
      'insight.weekday.tue',
      'insight.weekday.wed',
      'insight.weekday.thu',
      'insight.weekday.fri',
      'insight.weekday.sat',
      'insight.weekday.sun',
    ]
    const key = keys[index] ?? 'insight.weekday.mon'
    return t(key)
  }

  private renderRhythm(grid: HTMLElement, deep: DeepInsight): void {
    const rhythm = deep.rhythm
    const body = this.proCard(
      grid,
      t('insight.rhythm.title'),
      t('insight.rhythm.hint'),
    )

    const max = Math.max(...rhythm.byWeekday, 1)
    const chart = body.createDiv({ cls: 'bz-pro-dow' })
    rhythm.byWeekday.forEach((cents, index) => {
      const col = chart.createDiv({
        cls: `bz-pro-dow-col${rhythm.peakWeekday === index ? ' is-peak' : ''}`,
      })
      const bar = col.createDiv({ cls: 'bz-pro-dow-bar' })
      bar.style.height = `${Math.max(3, Math.round((cents / max) * 100))}%`
      col.createDiv({ cls: 'bz-pro-dow-label', text: this.weekdayLabel(index) })
    })

    if (rhythm.peakWeekday !== null) {
      body.createDiv({
        cls: 'bz-pro-note',
        text: t('insight.rhythm.peak', { day: this.weekdayLabel(rhythm.peakWeekday) }),
      })
    }
  }

  private renderPayWindow(grid: HTMLElement, deep: DeepInsight): void {
    const rhythm = deep.rhythm
    const body = this.proCard(
      grid,
      t('insight.pay.title'),
      rhythm.payday !== undefined ? t('insight.pay.hint', { day: rhythm.payday }) : '',
    )

    const before = rhythm.before
    const after = rhythm.after
    if (before === undefined || after === undefined) {
      body.createDiv({ cls: 'bz-muted', text: t('insight.pay.none') })
      return
    }

    const rows: { label: string; window: typeof before }[] = [
      { label: t('insight.pay.before'), window: before },
      { label: t('insight.pay.after'), window: after },
    ]
    const max = Math.max(before.perDayCents, after.perDayCents, 1)

    for (const row of rows) {
      const line = body.createDiv({ cls: 'bz-pro-pay-row' })
      line.createDiv({ cls: 'bz-pro-pay-label', text: row.label })
      const track = line.createDiv({ cls: 'bz-pro-pay-track' })
      const bar = track.createDiv({ cls: 'bz-pro-pay-bar' })
      bar.style.width = `${Math.max(2, Math.round((row.window.perDayCents / max) * 100))}%`
      line.createDiv({
        cls: 'bz-pro-pay-value',
        text: t('insight.pay.perDay', { amount: formatCents(row.window.perDayCents) }),
      })
    }

    if (before.perDayCents > 0 && after.perDayCents > 0) {
      body.createDiv({
        cls: 'bz-pro-note',
        text: t('insight.pay.ratio', { ratio: (after.perDayCents / before.perDayCents).toFixed(1) }),
      })
    }
  }

  private trendText(item: MerchantDepthItem): { text: string; cls: string } {
    if (item.trend === 'new') return { text: t('insight.mdeep.new'), cls: 'is-new' }
    if (item.trend === 'up') {
      return { text: t('insight.mdeep.up', { n: item.count - item.previousCount }), cls: 'is-up' }
    }
    if (item.trend === 'down') {
      return { text: t('insight.mdeep.down', { n: item.previousCount - item.count }), cls: 'is-down' }
    }
    return { text: t('insight.mdeep.flat'), cls: 'is-flat' }
  }

  private renderMerchantDepth(page: HTMLElement, deep: DeepInsight): void {
    const items = deep.merchantDepth.slice(0, 6)
    const body = this.proCard(page, t('insight.mdeep.title'), t('insight.mdeep.pickHint'))
    // 通栏卡：标题栏在 proCard 里，这里把卡片撑满一行
    body.parentElement?.addClass('is-wide')

    if (items.length === 0) {
      body.createDiv({ cls: 'bz-muted', text: t('insight.mdeep.empty') })
      return
    }

    const focus = body.createDiv({ cls: 'bz-mdeep-focus' })
    const renderFocus = (item: MerchantDepthItem): void => {
      focus.empty()
      focus.createDiv({
        cls: 'bz-mdeep-focus-title',
        text: t('insight.mdeep.focusTitle', { name: item.merchant }),
      })
      const head = focus.createDiv({ cls: 'bz-mdeep-focus-head' })
      const hero = head.createDiv({ cls: 'bz-mdeep-focus-hero' })
      hero.createEl('b', { text: String(item.count) })
      hero.createSpan({ text: t('insight.mdeep.unitCount') })
      head.createDiv({
        cls: 'bz-mdeep-focus-sub',
        text: t('insight.mdeep.focusSub', {
          count: item.count,
          amount: `${formatCents(item.totalCents)} ${currencyUnit()}`,
        }),
      })

      const stats = focus.createDiv({ cls: 'bz-mdeep-focus-stats' })
      const stat = (label: string, value: string, unit: string): void => {
        const cell = stats.createDiv({ cls: 'bz-mdeep-stat' })
        cell.createSpan({ cls: 'bz-mdeep-stat-label', text: label })
        const line = cell.createDiv({ cls: 'bz-mdeep-stat-value' })
        line.createEl('b', { text: value })
        if (unit !== '') line.createSpan({ text: unit })
      }
      stat(t('insight.mdeep.statCount'), String(item.count), t('insight.mdeep.unitCount'))
      stat(t('insight.mdeep.statAvg'), formatCents(item.avgCents), currencyUnit())
      stat(
        t('insight.mdeep.statGap'),
        item.medianGapDays === null ? '—' : String(item.medianGapDays),
        item.medianGapDays === null ? '' : t('insight.mdeep.unitGap'),
      )
    }

    const table = body.createDiv({ cls: 'bz-pro-mtable' })
    const head = table.createDiv({ cls: 'bz-pro-mrow is-head' })
    head.createDiv({ text: t('insight.mdeep.merchant') })
    head.createDiv({ text: t('insight.mdeep.amount') })
    head.createDiv({ text: t('insight.structure.mean') })
    head.createDiv({ text: t('insight.mdeep.trend') })

    const rowEls: HTMLButtonElement[] = []
    for (const item of items) {
      const row = table.createEl('button', { cls: 'bz-pro-mrow is-pick' })
      row.type = 'button'
      const name = row.createSpan({ cls: 'bz-pro-mname' })
      name.createSpan({ text: item.merchant })
      const meta: string[] = [t('insight.mdeep.count', { n: item.count })]
      if (item.medianGapDays !== null) {
        meta.push(t('insight.mdeep.gap', { days: item.medianGapDays }))
      } else {
        meta.push(t('insight.mdeep.once'))
      }
      name.createSpan({ cls: 'bz-pro-msub', text: meta.join(' · ') })
      row.createSpan({ cls: 'bz-pro-mnum', text: formatCents(item.totalCents) })
      row.createSpan({ cls: 'bz-pro-mnum', text: formatCents(item.avgCents) })
      const trend = this.trendText(item)
      row.createSpan({ cls: `bz-pro-mtrend ${trend.cls}`, text: trend.text })
      row.addEventListener('click', () => {
        renderFocus(item)
        for (const other of rowEls) other.removeClass('is-active')
        row.addClass('is-active')
      })
      rowEls.push(row)
    }
    rowEls[0]?.addClass('is-active')
    renderFocus(items[0] as MerchantDepthItem)
  }

  private renderDrift(grid: HTMLElement, deep: DeepInsight): void {
    const body = this.proCard(grid, t('insight.drift.title'), t('insight.drift.hint'))
    const items = deep.drift.slice(0, 3)

    if (items.length === 0) {
      body.createDiv({ cls: 'bz-muted', text: t('insight.drift.empty') })
      return
    }

    renderDriftChart(
      body,
      deep.driftMonths,
      items.map((item) => ({ values: item.nowSeries, isNew: item.beforeCents === 0 })),
    )

    const legend = body.createDiv({ cls: 'bz-pro-drift-legend' })
    items.forEach((item, index) => {
      const row = legend.createDiv({ cls: `bz-pro-drift-item is-s${index}` })
      row.createSpan({ cls: 'bz-drift-dot' })
      row.createSpan({
        cls: 'bz-pro-drift-name',
        text: this.plugin.categoryById(item.categoryId)?.name ?? item.categoryId,
      })
      const delta = row.createSpan({ cls: 'bz-pro-drift-delta' })
      if (item.beforeCents === 0) {
        delta.setText(t('insight.drift.new'))
        delta.addClass('is-new')
      } else if (item.ratio === null) {
        delta.setText('—')
        delta.addClass('is-flat')
      } else {
        const percent = Math.round(item.ratio * 100)
        delta.setText(`${percent > 0 ? '+' : ''}${percent}%`)
        delta.addClass(percent > 0 ? 'is-up' : percent < 0 ? 'is-down' : 'is-flat')
      }
    })
  }

  private renderAging(grid: HTMLElement, deep: DeepInsight): void {
    const aging = deep.aging
    const body = this.proCard(
      grid,
      t('insight.aging.title'),
      aging.count > 0
        ? t('insight.aging.hint', { n: aging.count, amount: formatCents(aging.totalCents) })
        : '',
    )

    if (aging.count === 0) {
      body.createDiv({ cls: 'bz-muted', text: t('insight.aging.empty') })
      return
    }

    const labels: Record<string, string> = {
      week: t('insight.aging.week'),
      month: t('insight.aging.month'),
      older: t('insight.aging.older'),
    }
    const max = Math.max(...aging.buckets.map((bucket) => bucket.cents), 1)

    for (const bucket of aging.buckets) {
      const row = body.createDiv({ cls: 'bz-pro-aging' })
      row.createDiv({ cls: 'bz-pro-aging-label', text: labels[bucket.key] ?? bucket.key })
      const track = row.createDiv({ cls: 'bz-pro-aging-track' })
      const bar = track.createDiv({ cls: `bz-pro-aging-bar is-${bucket.key}` })
      bar.style.width = `${Math.max(0, Math.round((bucket.cents / max) * 100))}%`
      row.createDiv({
        cls: 'bz-pro-aging-val',
        text: t('insight.aging.bucketValue', { n: bucket.count, amount: formatCents(bucket.cents) }),
      })
    }

    body.createDiv({
      cls: 'bz-pro-note',
      text: t('insight.aging.oldest', { days: aging.oldestDays }),
    })
  }

  private renderHeatmap(page: HTMLElement, deep: DeepInsight): void {
    const heat = deep.heatmap
    const body = this.proCard(
      page,
      t('insight.heat.title'),
      t('insight.heat.hint', { from: heat.from, to: heat.to }),
    )
    body.parentElement?.addClass('is-wide')

    const max = Math.max(...heat.cells.map((cell) => cell.cents), 1)
    const wrap = body.createDiv({ cls: 'bz-pro-heat' })
    for (const cell of heat.cells) {
      const level =
        cell.cents === 0
          ? 0
          : cell.cents < max * 0.25
            ? 1
            : cell.cents < max * 0.5
              ? 2
              : cell.cents < max * 0.8
                ? 3
                : 4
      const box = wrap.createDiv({ cls: `bz-pro-heat-cell is-l${level}` })
      box.setAttribute('title', `${cell.date} · ${formatCents(cell.cents)}`)
    }

    const legend = body.createDiv({ cls: 'bz-pro-heat-legend' })
    legend.createSpan({ text: t('insight.heat.less') })
    for (let level = 0; level <= 4; level += 1) {
      legend.createDiv({ cls: `bz-pro-heat-cell is-l${level}` })
    }
    legend.createSpan({ text: t('insight.heat.more') })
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
    left.createDiv({ cls: 'bz-sec-title', text: t('insight.chat.title') })
    left.createDiv({
      cls: 'bz-chat-cta-desc',
      text:
        !this.plugin.aiConfigured()
          ? t('insight.chat.noKey')
          : t('insight.chat.desc'),
    })

    button(wrap, {
      label: t('insight.chat.btn'),
      icon: 'message',
      variant: 'ink',
      onClick: () => void this.host.go('chat'),
    })
  }
}
