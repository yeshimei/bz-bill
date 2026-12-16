/**
 * 图表渲染：Chartist 2.4 的薄封装。
 *
 * 为什么封装而不是各处直接调：
 * 1. 几种图（横条 / 竖柱 / 折线 / 环形）的轴距、截断、图例必须长得一样；
 * 2. Chartist 会挂 ResizeObserver，视图重绘时必须显式 `destroy()`，
 *    否则每刷新一次就多一个观察器；
 * 3. 配色走 CSS 变量，明暗主题自动跟随，JS 里不出现任何色值。
 *
 * 标注层（环形中心数、药丸、均值参考线、末点高亮、脚注）都是纯 DOM 叠在画布上，
 * 数字全部来自 `ChartPayload`（也就是账本摘要），不在这里算数。
 *
 * 这里只画。数据从 `core/chart` 来，模型碰不到。
 */

import { barChart, lineChart, pieChart } from 'chartist'

import { t } from '../i18n/strings'
import { percentShares } from '../core/chart/percent'
import type { ChartPayload } from '../core/chart'
import type { Forecast } from '../core/insight/deep'

/** 横轴标签最多占几个全角字：再多会把左侧轴挤没 */
const MAX_LABEL_CHARS = 5

/** 各形态的默认高度（px） */
const DEFAULT_HEIGHT: Record<string, number> = {
  'bar-horizontal': 168,
  'bar-vertical': 168,
  line: 176,
  // 和 CSS 里的 flex 宽度对齐，才是正圆
  donut: 168,
}

/** 折线的内边距：参考线 / 末点标注要用同一套数字算 y 坐标 */
const LINE_PADDING = { top: 18, right: 14, bottom: 4, left: 0 } as const

/** 只要 `destroy()`，不引 Chartist 的泛型 */
interface ChartInstance {
  destroy: () => void
}

/** 中文标签按「字」截断，不按 UTF-16 码元切（emoji 商户名会碎） */
function truncate(label: string, max = MAX_LABEL_CHARS): string {
  const chars = [...label]
  if (chars.length <= max) return label
  return `${chars.slice(0, max).join('')}…`
}

/** 1,234.56 —— 图表里的金额，不带「元」，单位在标题旁 */
function money(yuan: number): string {
  return yuan.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/** 把最大值抬到一个好读的上限（1 / 2 / 5 × 10ⁿ），给折线留出顶部余量 */
function niceHigh(value: number): number {
  if (!(value > 0)) return 1
  const padded = value * 1.05
  const pow = 10 ** Math.floor(Math.log10(padded))
  const normalized = padded / pow
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return step * pow
}

function lineHigh(payload: ChartPayload): number {
  const values = payload.series.flat()
  const max = Math.max(...values, payload.reference?.value ?? 0, 0)
  return niceHigh(max)
}

/** 值 → 画布内 y 百分比（0 = 顶，100 = 底）：只用于折线标注层定位 */
function yPercent(value: number, high: number, height: number): number {
  const plotHeight = height - LINE_PADDING.top - LINE_PADDING.bottom
  const y = LINE_PADDING.top + (1 - value / high) * plotHeight
  return (y / height) * 100
}

function draw(payload: ChartPayload, plot: HTMLElement, height: number): ChartInstance {
  if (payload.form === 'line') {
    return lineChart(
      plot,
      { labels: payload.labels, series: payload.series },
      {
        showPoint: true,
        showArea: true,
        low: 0,
        high: lineHigh(payload),
        chartPadding: { ...LINE_PADDING },
        axisY: { offset: 40 },
      },
    )
  }

  if (payload.form === 'donut') {
    return pieChart(
      plot,
      { labels: payload.labels, series: payload.series[0] ?? [] },
      {
        donut: true,
        donutWidth: 26,
        // 环上不出字：1% 的退款扇区放不下标签，挤在一起谁也读不了。
        // 数字和图例由下面自己画。
        showLabel: false,
      },
    )
  }

  if (payload.form === 'bar-vertical') {
    return barChart(
      plot,
      { labels: payload.labels, series: payload.series },
      {
        horizontalBars: false,
        seriesBarDistance: 10,
        chartPadding: { top: 14, right: 8, bottom: 0, left: 0 },
        axisY: { offset: 40 },
      },
    )
  }

  // 刻度密度按实际宽度定：手机 320px 的绘图区只放得下 2-3 个刻度，
  // 固定 110px 会挤成只剩一个「0」
  const plotWidth = plot.clientWidth || 600
  const tickGap = plotWidth < 420 ? 64 : 110

  return barChart(
    plot,
    { labels: payload.labels.map((label) => truncate(label)), series: payload.series },
    {
      horizontalBars: true,
      // 大值在上：默认是反的，读起来像从下往上长
      reverseData: true,
      chartPadding: { top: 4, right: 40, bottom: 4, left: 0 },
      axisY: { offset: 84 },
      axisX: { scaleMinSpace: tickGap },
    },
  )
}

/** 图上的标注：环形中心、均值参考线、末点高亮 */
function adorn(plot: HTMLElement, payload: ChartPayload, height: number): void {
  if (payload.center !== undefined) {
    const center = plot.createDiv({ cls: 'bz-chart-center' })
    center.createEl('b', { text: money(payload.center.value) })
    const sub = [payload.center.label, payload.center.unit].filter(
      (part): part is string => part !== undefined && part !== '',
    )
    if (sub.length > 0) center.createSpan({ text: sub.join(' · ') })
  }

  if (payload.form === 'line') {
    const high = lineHigh(payload)

    if (payload.reference !== undefined) {
      const ref = plot.createDiv({ cls: 'bz-chart-ref' })
      ref.style.top = `${yPercent(payload.reference.value, high, height)}%`
    }

    if (payload.highlightLast === true) {
      const points = plot.findAll('.ct-point')
      const lastPoint = points[points.length - 1]
      if (lastPoint !== undefined) lastPoint.classList.add('is-current')

      const values = payload.series[0] ?? []
      const last = values[values.length - 1]
      if (last !== undefined) {
        const tag = plot.createDiv({ cls: 'bz-chart-last' })
        tag.style.top = `${yPercent(last, high, height)}%`
        tag.setText(money(last))
      }
    }
  }

  if (payload.form === 'bar-vertical' && payload.highlightLast === true) {
    const bars = plot.findAll('.ct-bar')
    const lastBar = bars[bars.length - 1]
    if (lastBar !== undefined) lastBar.classList.add('is-current')
  }
}

/** 图例百分比：最大余数法凑成整 100（实现在 core，测试直接打它） */
function renderLegend(wrap: HTMLElement, payload: ChartPayload): void {
  if (payload.form === 'line' || payload.form === 'bar-vertical') return

  const values = payload.series[0] ?? []
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
  const shares = percentShares(values)

  const legend = wrap.createDiv({ cls: 'bz-chart-legend' })
  payload.labels.forEach((label, index) => {
    const value = values[index] ?? 0
    const row = legend.createDiv({ cls: 'bz-chart-legend-row' })
    row.dataset.series = String(index)

    row.createSpan({ cls: 'bz-chart-dot' })
    row.createSpan({ cls: 'bz-chart-legend-label', text: label })
    row.createSpan({ cls: 'bz-chart-legend-value', text: money(value) })

    if (total > 0) {
      row.createSpan({
        cls: 'bz-chart-legend-share',
        text: `${shares[index] ?? 0}%`,
      })
    }
  })
}

/**
 * 往宿主里画一张图，返回清理函数。
 *
 * 调用方（视图）在 `render()` 开头必须把上一轮返回的函数都跑一遍，
 * 否则 Chartist 的尺寸监听会一直挂在已经拆掉的 DOM 上。
 */
export function renderChart(
  host: HTMLElement,
  payload: ChartPayload,
  options: { height?: number } = {},
): () => void {
  const wrap = host.createDiv({ cls: 'bz-chart' })
  wrap.dataset.form = payload.form
  if (payload.highlightLast === true) wrap.dataset.highlight = 'last'

  const head = wrap.createDiv({ cls: 'bz-chart-head' })
  head.createSpan({ cls: 'bz-chart-title', text: payload.title })
  head.createSpan({ cls: 'bz-chart-unit', text: payload.unit })
  if (payload.reference !== undefined) {
    // 参考线的名字放标题栏当图例，不压在线上（线上的字会和曲线 / 末点标签打架）
    head.createSpan({ cls: 'bz-chart-ref-label', text: payload.reference.label })
  }
  if (payload.pill !== undefined && payload.pill !== '') {
    head.createSpan({ cls: 'bz-chart-pill', text: payload.pill })
  }

  if (payload.classLegend !== undefined && payload.classLegend.length > 0) {
    const key = wrap.createDiv({ cls: 'bz-chart-key' })
    for (const item of payload.classLegend) {
      const span = key.createSpan()
      span.createEl('i', { cls: `is-${item.key}` })
      span.createSpan({ text: `${item.label} ${money(item.value)}` })
    }
  }

  // 画布和图例包一层：环形图要左右并排（一个 188px 高的圆 + 三行图例
  // 上下摆起来能吃掉半屏），横条则保持上下
  const body = wrap.createDiv({ cls: 'bz-chart-body' })

  const plot = body.createDiv({ cls: 'bz-chart-plot' })
  const height = options.height ?? DEFAULT_HEIGHT[payload.form] ?? 168
  plot.style.height = `${height}px`

  let instance: ChartInstance | null = null
  try {
    instance = draw(payload, plot, height)
  } catch {
    // 画不出来就留一块说明，别让整条消息跟着炸
    plot.addClass('is-error')
    plot.setText(t('chart.fail'))
    return () => undefined
  }

  adorn(plot, payload, height)
  if (payload.form === 'bar-horizontal' && payload.barClasses !== undefined) {
    // 横条开了 reverseData：DOM 里第一根画在最下面，颜色要按标签顺序反过来对
    const bars = plot.findAll('.ct-bar').slice().reverse()
    bars.forEach((bar, index) => {
      const key = payload.barClasses?.[index]
      if (key !== undefined) bar.classList.add(`is-${key}`)
    })
  }
  renderLegend(body, payload)
  if (payload.footnote !== undefined && payload.footnote !== '') {
    wrap.createDiv({ cls: 'bz-chart-footnote', text: payload.footnote })
  }

  return () => {
    try {
      instance?.destroy()
    } catch {
      // 容器已经先被移除时 destroy 会抛，忽略即可
    }
  }
}

/** 分类漂移折线的一条序列（今年逐月；新增类画虚线） */
export interface DriftChartSeries {
  values: number[]
  isNew: boolean
}

/**
 * 分类漂移多线折线：每条线一个分类的逐月净支出，最近 3 个变化最大的分类。
 *
 * 和预测折线一样不走 Chartist：三条线共用一条基线，颜色靠 CSS class，
 * 数字全部来自 `CategoryDrift.nowSeries`（纯核心算好）。
 */
export function renderDriftChart(
  host: HTMLElement,
  months: string[],
  series: DriftChartSeries[],
): void {
  const box = host.createDiv({ cls: 'bz-pro-drift-chart' })
  const NS = 'http://www.w3.org/2000/svg'
  const W = 320
  const H = 132
  const pad = { top: 10, right: 8, bottom: 24, left: 8 }
  const count = months.length
  const high = niceHigh(Math.max(...series.flatMap((line) => line.values), 1))
  const xOf = (index: number): number =>
    count <= 1
      ? W / 2
      : pad.left + (index / (count - 1)) * (W - pad.left - pad.right)
  const yOf = (value: number): number =>
    pad.top + (1 - value / high) * (H - pad.top - pad.bottom)

  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.setAttribute('class', 'bz-drift-svg')
  svg.setAttribute('aria-hidden', 'true')

  const base = document.createElementNS(NS, 'line')
  base.setAttribute('x1', String(pad.left))
  base.setAttribute('x2', String(W - pad.right))
  base.setAttribute('y1', String(H - pad.bottom))
  base.setAttribute('y2', String(H - pad.bottom))
  base.setAttribute('class', 'is-base')
  svg.appendChild(base)

  series.forEach((line, index) => {
    const cls = `bz-drift-series is-s${index}${line.isNew ? ' is-new' : ''}`
    if (line.values.length === 1) {
      const dot = document.createElementNS(NS, 'circle')
      dot.setAttribute('cx', xOf(0).toFixed(1))
      dot.setAttribute('cy', yOf(line.values[0] ?? 0).toFixed(1))
      dot.setAttribute('r', '3')
      dot.setAttribute('class', cls)
      svg.appendChild(dot)
      return
    }
    const lineEl = document.createElementNS(NS, 'polyline')
    lineEl.setAttribute(
      'points',
      line.values.map((value, i) => `${xOf(i).toFixed(1)},${yOf(value).toFixed(1)}`).join(' '),
    )
    lineEl.setAttribute('class', cls)
    svg.appendChild(lineEl)
  })

  // 横轴只标首 / 中 / 尾三个月：12 个点全标会挤成一团
  const crossYear = new Set(months.map((month) => month.slice(0, 4))).size > 1
  const ticks = [...new Set(count <= 1 ? [0] : [0, Math.floor((count - 1) / 2), count - 1])]
  for (const index of ticks) {
    const month = months[index]
    if (month === undefined) continue
    const label = document.createElementNS(NS, 'text')
    label.setAttribute('x', xOf(index).toFixed(1))
    label.setAttribute('y', String(H - 6))
    label.setAttribute(
      'text-anchor',
      index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle',
    )
    label.setAttribute('class', 'bz-drift-axis')
    label.textContent = crossYear
      ? t('chart.crossMonth', { year: month.slice(2, 4), month: month.slice(5, 7) })
      : t('chart.month', { n: Number(month.slice(5, 7)) })
    svg.appendChild(label)
  }

  box.appendChild(svg)
}

/**
 * 月底预测折线：已过日子的逐日累计实线 + 到月底的外推虚线。
 *
 * 不走 Chartist：它是「已发生 + 外推」两段线 + 一条基线，数据来自
 * `Forecast.dailyCents`（纯核心算好），这里只画坐标。配色走 CSS 变量。
 */
export function renderForecastChart(host: HTMLElement, forecast: Forecast): void {
  const box = host.createDiv({ cls: 'bz-pro-forecast-chart' })
  const NS = 'http://www.w3.org/2000/svg'
  const W = 320
  const H = 108
  const pad = { top: 10, right: 10, bottom: 10, left: 10 }
  const totalDays = Math.max(1, forecast.daysInMonth)
  const elapsed = Math.max(1, forecast.daysElapsed)
  const maxCents = Math.max(...forecast.dailyCents, forecast.projectedCents, 1)
  const xOf = (day: number): number =>
    totalDays <= 1
      ? W / 2
      : pad.left + ((day - 1) / (totalDays - 1)) * (W - pad.left - pad.right)
  const yOf = (cents: number): number =>
    pad.top + (1 - cents / maxCents) * (H - pad.top - pad.bottom)

  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  // 折线是装饰性的：预测数字 / 已过天数都在卡片正文里，读屏不重复念一遍
  svg.setAttribute('aria-hidden', 'true')

  const base = document.createElementNS(NS, 'line')
  base.setAttribute('x1', String(pad.left))
  base.setAttribute('x2', String(W - pad.right))
  base.setAttribute('y1', String(H - pad.bottom))
  base.setAttribute('y2', String(H - pad.bottom))
  base.setAttribute('class', 'is-base')
  svg.appendChild(base)

  const actualPoints = forecast.dailyCents
    .map((cents, index) => `${xOf(index + 1).toFixed(1)},${yOf(cents).toFixed(1)}`)
    .join(' ')
  const actual = document.createElementNS(NS, 'polyline')
  actual.setAttribute('points', actualPoints)
  actual.setAttribute('class', 'is-actual')
  svg.appendChild(actual)

  const lastCents = forecast.dailyCents[forecast.dailyCents.length - 1] ?? forecast.spentCents
  const projected = document.createElementNS(NS, 'line')
  projected.setAttribute('x1', xOf(Math.min(elapsed, totalDays)).toFixed(1))
  projected.setAttribute('y1', yOf(lastCents).toFixed(1))
  projected.setAttribute('x2', xOf(totalDays).toFixed(1))
  projected.setAttribute('y2', yOf(forecast.projectedCents).toFixed(1))
  projected.setAttribute('class', 'is-projected')
  svg.appendChild(projected)

  const endDot = document.createElementNS(NS, 'circle')
  endDot.setAttribute('cx', xOf(totalDays).toFixed(1))
  endDot.setAttribute('cy', yOf(forecast.projectedCents).toFixed(1))
  endDot.setAttribute('r', '3')
  endDot.setAttribute('class', 'is-projected-dot')
  svg.appendChild(endDot)

  box.appendChild(svg)
}
