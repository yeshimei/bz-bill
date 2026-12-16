/**
 * 摘要 → 图表数据。
 *
 * 这里是「AI 只点图、不画图」的落点：模型给一个 kind，数字全部从
 * `InsightSummary` 里取。模型手里没有账本，也就没有机会把 1234.56 写成 1234.65。
 *
 * 纯函数，无 IO。金额仍以「分」进来，输出时才换算成「元」供绘图——
 * 换算只发生在展示边界，账本里自始至终是整数分。
 */

import { t, type MsgKey } from '../../i18n/strings'
import { currencyUnit } from '../ledger/currency'
import { signedPercent } from '../util/percent'
import type { InsightSummary } from '../insight'
import type {
  ChartClassLegendItem,
  ChartForm,
  ChartKind,
  ChartPayload,
  ChartSpec,
  MerchantClassKey,
} from './types'

export interface BuildChartOptions {
  /** 分类 id → 中文名。缺了就用 id，不吞数据 */
  categoryNames?: Record<string, string>
  /** 个别调用点（分析页）指定形状；不在该图种允许集合里就按默认形状走 */
  form?: ChartForm
}

/** 各图种的默认条数 */
const DEFAULT_LIMIT: Record<ChartKind, number> = {
  categories: 5,
  merchants: 5,
  months: 12,
  flow: 3,
}

/** 图种 → 默认形状。模型不能改这个映射，调用点只能从允许集合里挑 */
const FORM: Record<ChartKind, ChartForm> = {
  categories: 'donut',
  merchants: 'bar-horizontal',
  months: 'line',
  flow: 'bar-horizontal',
}

/** 每个图种允许被调用点指定的形状 */
const ALLOWED_FORMS: Record<ChartKind, ChartForm[]> = {
  categories: ['donut', 'bar-horizontal'],
  merchants: ['bar-horizontal'],
  months: ['line', 'bar-vertical'],
  flow: ['bar-horizontal', 'donut'],
}

const TITLE_KEYS: Record<ChartKind, MsgKey> = {
  categories: 'chart.title.categories',
  merchants: 'chart.title.merchants',
  months: 'chart.title.months',
  flow: 'chart.title.flow',
}

/** 图上的单位，跟随界面语言 */
function unitText(): string {
  return t('chart.unit', { cur: currencyUnit() })
}

/** 分 → 元。只用于绘图坐标，不参与任何计算 */
function toYuan(cents: number): number {
  return Math.round(cents) / 100
}

/** 千分位整数：3,000 */
function intText(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

function limitOf(spec: ChartSpec): number {
  return spec.limit ?? DEFAULT_LIMIT[spec.kind]
}

function formOf(kind: ChartKind, override: ChartForm | undefined): ChartForm {
  if (override !== undefined && ALLOWED_FORMS[kind].includes(override)) return override
  return FORM[kind]
}

function buildCategories(
  spec: ChartSpec,
  summary: InsightSummary,
  names: Record<string, string> | undefined,
  form: ChartForm,
): ChartPayload | null {
  const items = summary.categories
    .filter((item) => item.amountCents > 0)
    .sort((a, b) => b.amountCents - a.amountCents)
    .slice(0, limitOf(spec))

  if (items.length === 0) return null

  // 中心合计与笔数只算「画出来的那几块」，不拿全账本总数冒充
  const plottedCents = items.reduce((sum, item) => sum + item.amountCents, 0)
  const plottedCount = items.reduce((sum, item) => sum + item.count, 0)
  const unit = unitText()

  return {
    kind: 'categories',
    form,
    title: spec.title ?? t(TITLE_KEYS.categories),
    labels: items.map((item) => names?.[item.categoryId] ?? item.categoryId),
    series: [items.map((item) => toYuan(item.amountCents))],
    unit,
    pill: t('chart.pill.entries', { n: plottedCount }),
    center: { value: toYuan(plottedCents), label: t('chart.center.net'), unit },
  }
}

/**
 * 月份标签。
 *
 * 同一年里只写「3月」——横轴上「2026-03」太长了，五个点就挤爆。
 * 跨年才补上年份，否则两个「3月」并排，用户根本分不清哪年是哪年。
 */
function monthLabels(months: { month: string }[]): string[] {
  const years = new Set(months.map((item) => item.month.slice(0, 4)))
  const crossYear = years.size > 1

  return months.map((item) => {
    const monthPart = item.month.slice(5, 7)
    return crossYear
      ? t('chart.crossMonth', { year: item.month.slice(2, 4), month: monthPart })
      : t('chart.month', { n: Number(monthPart) })
  })
}

function buildMonths(
  spec: ChartSpec,
  summary: InsightSummary,
  form: ChartForm,
): ChartPayload | null {
  const items = summary.months.slice(-limitOf(spec))
  // design §22：少于 2 个月不出图——单点折线比没有图更误导，看不出走势
  if (items.length < 2) return null

  const avgCents = Math.round(items.reduce((sum, item) => sum + item.netCents, 0) / items.length)

  const footnoteParts: string[] = []
  if (summary.momRatio !== undefined) {
    footnoteParts.push(t('chart.footnote.mom', { pct: signedPercent(summary.momRatio) }))
  }
  if (summary.currentMonth !== undefined && avgCents > 0) {
    const ratio = (summary.currentMonth.netCents - avgCents) / avgCents
    footnoteParts.push(t('chart.footnote.avg', { pct: signedPercent(ratio) }))
  }

  const payload: ChartPayload = {
    kind: 'months',
    form,
    title: spec.title ?? t(TITLE_KEYS.months),
    labels: monthLabels(items),
    series: [items.map((item) => toYuan(item.netCents))],
    unit: unitText(),
    reference: {
      value: toYuan(avgCents),
      label: t('chart.reference.avg', { amount: intText(toYuan(avgCents)) }),
    },
    highlightLast: true,
  }
  if (footnoteParts.length > 0) payload.footnote = footnoteParts.join(' · ')
  return payload
}

/** 商户分色规则：按主导分类归类，缺分类按弹性处理 */
const RIGID_CATEGORY_ROOTS: readonly string[] = ['cat_housing', 'cat_medical', 'cat_education', 'cat_telecom']
const DAILY_CATEGORY_ROOTS: readonly string[] = [
  'cat_food_grocery',
  'cat_shopping_daily',
  'cat_shopping_convenience',
  'cat_shopping_supermarket',
  'cat_transport_public',
]

function matchesRoot(categoryId: string, roots: readonly string[]): boolean {
  return roots.some((root) => categoryId === root || categoryId.startsWith(`${root}_`))
}

export function merchantClassOf(categoryId: string | undefined): MerchantClassKey {
  if (categoryId === undefined || categoryId === '') return 'elastic'
  if (matchesRoot(categoryId, RIGID_CATEGORY_ROOTS)) return 'rigid'
  if (matchesRoot(categoryId, DAILY_CATEGORY_ROOTS)) return 'daily'
  return 'elastic'
}

const MERCHANT_CLASS_ORDER: readonly MerchantClassKey[] = ['rigid', 'elastic', 'daily']

function buildMerchants(
  spec: ChartSpec,
  summary: InsightSummary,
  form: ChartForm,
): ChartPayload | null {
  const items = summary.merchants
    .filter((item) => item.netCents > 0)
    .sort((a, b) => b.netCents - a.netCents)
    .slice(0, limitOf(spec))

  if (items.length === 0) return null

  const payload: ChartPayload = {
    kind: 'merchants',
    form,
    title: spec.title ?? t(TITLE_KEYS.merchants),
    labels: items.map((item) => (item.merchant.trim() === '' ? t('exp.report.noParty') : item.merchant)),
    series: [items.map((item) => toYuan(item.netCents))],
    unit: unitText(),
  }

  // 前 N 家占净支出多少：和摘要同一口径，没有净支出就不写
  if (summary.netExpenseCents > 0) {
    const topCents = items.reduce((sum, item) => sum + item.netCents, 0)
    const pct = (Math.round((topCents / summary.netExpenseCents) * 1000) / 10).toFixed(1)
    payload.pill = t('chart.pill.merchants', { n: items.length, pct })
  }

  // 三色分类：柱子上色 + 图例合计，分类由本地按主导分类判，模型碰不到
  const classes = items.map((item) => merchantClassOf(item.categoryId))
  const totals: Record<MerchantClassKey, number> = { rigid: 0, elastic: 0, daily: 0 }
  items.forEach((item, index) => {
    const key = classes[index] ?? 'elastic'
    totals[key] += item.netCents
  })
  const legend: ChartClassLegendItem[] = []
  for (const key of MERCHANT_CLASS_ORDER) {
    if (totals[key] > 0) {
      legend.push({
        key,
        label: t(`chart.class.${key}` as MsgKey),
        value: toYuan(totals[key]),
      })
    }
  }
  payload.barClasses = classes
  if (legend.length > 0) payload.classLegend = legend
  return payload
}

function buildFlow(
  spec: ChartSpec,
  summary: InsightSummary,
  form: ChartForm,
): ChartPayload | null {
  const parts = [
    { label: t('flow.expense'), cents: summary.expenseCents },
    { label: t('flow.income'), cents: summary.incomeCents },
    { label: t('flow.refund'), cents: summary.refundCents },
  ].filter((part) => part.cents > 0)

  if (parts.length === 0) return null

  return {
    kind: 'flow',
    form,
    title: spec.title ?? t(TITLE_KEYS.flow),
    labels: parts.map((part) => part.label),
    series: [parts.map((part) => toYuan(part.cents))],
    unit: unitText(),
  }
}

/**
 * spec + 摘要 → 可渲染的数据。
 *
 * 返回 null 表示「这张图画不出来」（没有数据）。上层不要把 null 当错误：
 * 用户问「这个月花哪了」而本月确实没花钱，正确答案就是不出图。
 */
export function buildChartPayload(
  spec: ChartSpec,
  summary: InsightSummary,
  options: BuildChartOptions = {},
): ChartPayload | null {
  const form = formOf(spec.kind, options.form)
  switch (spec.kind) {
    case 'categories':
      return buildCategories(spec, summary, options.categoryNames, form)
    case 'months':
      return buildMonths(spec, summary, form)
    case 'merchants':
      return buildMerchants(spec, summary, form)
    case 'flow':
      return buildFlow(spec, summary, form)
    default:
      return null
  }
}
