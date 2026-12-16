/**
 * 「和账本对话」：确定性摘要 + 对话上下文 → 模型回答。
 *
 * 这里刻意不做 RAG、不做向量库：一年 995 笔的聚合摘要只有一两千 token，
 * 直接进 system prompt 就够。真正的风险不是上下文不够，而是模型**编数字**，
 * 所以 prompt 里反复强调「只能引用给定统计」。
 */

import { locale, t } from '../../i18n/strings'
import { currentCurrency } from '../ledger/currency'
import { centsToYuan } from '../normalize/money'
import { analyzeDeep, type DeepInsight } from './deep'
import { netExpenseOf } from './net-expense'
import { buildSpendPlan, type SpendPlan } from './plan'
import { detectSubscriptions, type SubscriptionItem } from './subscriptions'
import { summarizeEntries } from './summary'
import { localDateString } from '../util/local-date'
import { signedPercent } from '../util/percent'

import type { Entry } from '../model/types'
import type { ChatMessage, ChatPort } from '../ai/types'
import type { InsightOptions, InsightRange, InsightSummary } from './summary'

/** 摘要里追加的深度统计与复盘候选（都可缺省） */
export interface DigestExtras {
  deep?: DeepInsight
  subs?: SubscriptionItem[]
  /** 复盘模式：末尾附「可做的事」本地候选 */
  recap?: boolean
  /** 本地按规则算出的可优化空间方案；有它时优先于旧候选进摘要 */
  plan?: SpendPlan
}

export interface LedgerTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface AskLedgerDeps {
  port: ChatPort
  model: string
  now?: string
  range?: InsightRange
  categoryNames?: Record<string, string>
  /** 之前的对话，按时间顺序 */
  history?: LedgerTurn[]
  /** 最多带几轮历史，默认 6 条消息 */
  maxHistory?: number
  /** 流式增量回调；给了就走 `port.stream`，通道不支持时自动退回一次性全文 */
  onDelta?: (delta: string) => void
  /** 复盘模式：四段长答 + 最多 4 张图 + 附本地候选 */
  recap?: boolean
}

export interface AskLedgerResult {
  answer: string
  summary: InsightSummary
  /** 本地方案：复盘或问到「先动哪个/能省多少」时有值，对话里的 plan 卡用它填数 */
  plan?: SpendPlan
}

/** 摘要进 prompt 的字符上限：超了先砍明细，别让首字延迟爆掉 */
const MAX_DIGEST_CHARS = 3_000

/** 默认带 6 条历史（3 轮） */
const DEFAULT_MAX_HISTORY = 6

export interface RecapCandidate {
  kind: 'merchant' | 'subscription'
  name: string
  amountCents: number
  count?: number
}

/** 复盘模式的本地候选（高频小额商户 + 未过期订阅）：只列事实，不算「能省多少」 */
export function buildRecapCandidates(
  summary: InsightSummary,
  subs: SubscriptionItem[],
): RecapCandidate[] {
  const candidates: RecapCandidate[] = []

  // 高频小额商户：至少 3 笔、单笔均价不超过 100 元，按净额从大到小取前 4 家。
  // 这是「优先看哪几项」的候选池，不是「可省多少」的算法。
  const merchants = summary.merchants
    .filter((item) => item.netCents > 0 && item.count >= 3 && item.netCents / item.count <= 10_000)
    .sort((a, b) => b.netCents - a.netCents)
    .slice(0, 4)
  for (const item of merchants) {
    candidates.push({
      kind: 'merchant',
      name: item.merchant.trim() === '' ? t('exp.report.noParty') : item.merchant,
      amountCents: item.netCents,
      count: item.count,
    })
  }

  const activeSubs = subs
    .filter((item) => !item.expired)
    .sort((a, b) => b.avgCents - a.avgCents)
    .slice(0, 4)
  for (const item of activeSubs) {
    candidates.push({ kind: 'subscription', name: item.merchant, amountCents: item.avgCents })
  }

  return candidates
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`
}

function label(categoryId: string, names: Record<string, string> | undefined): string {
  return names?.[categoryId] ?? categoryId
}

/** 带符号的元文本：-12.34 / 12.34 */
function signedYuan(cents: number): string {
  return cents < 0 ? `-${centsToYuan(-cents)}` : centsToYuan(cents)
}

const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const

/**
 * 深度统计 → 紧凑文本（只写事实，不写解释）。
 *
 * 这些行只在有 `DeepInsight` 时追加；每行一个维度，模型只引用、不计算。
 */
function deepDigestLines(
  deep: DeepInsight,
  categoryNames?: Record<string, string>,
): string[] {
  const lines: string[] = []
  const { structure, rhythm, concentration, forecast, aging, drift, heatmap, merchantDepth } = deep

  lines.push(
    `金额结构：${structure.count} 笔支出；单笔中位数 ${centsToYuan(structure.medianCents)} 元，` +
      `均值 ${centsToYuan(structure.meanCents)} 元；四档笔数 不到20元 ${structure.buckets[0]} 笔 / ` +
      `20-50元 ${structure.buckets[1]} 笔 / 50-100元 ${structure.buckets[2]} 笔 / 100元以上 ${structure.buckets[3]} 笔；` +
      `最大一笔占 ${percent(structure.largestShare)}`,
  )

  const weekdayText = rhythm.byWeekday
    .map((cents, index) => `${WEEKDAY_NAMES[index] ?? ''} ${centsToYuan(Math.max(0, cents))}`)
    .join('；')
  const peakText =
    rhythm.peakWeekday === null ? '' : `；峰值 ${WEEKDAY_NAMES[rhythm.peakWeekday] ?? ''}`
  lines.push(`周内节律（周一→周日，元）：${weekdayText}${peakText}`)

  if (rhythm.payday !== undefined && rhythm.before !== undefined && rhythm.after !== undefined) {
    const ratio = rhythm.before.perDayCents > 0 ? rhythm.after.perDayCents / rhythm.before.perDayCents : 0
    lines.push(
      `发薪日前后：${rhythm.payday} 号发薪；发薪前日均 ${centsToYuan(rhythm.before.perDayCents)} 元，` +
        `发薪后日均 ${centsToYuan(rhythm.after.perDayCents)} 元（${ratio.toFixed(1)} 倍）`,
    )
  } else {
    lines.push('发薪日前后：收入记录里看不出固定发薪日')
  }

  const depthItems = merchantDepth.slice(0, 5).map((item) => {
    const gap = item.medianGapDays !== null ? `约每 ${item.medianGapDays} 天一次` : '只来过一次'
    let trend = '持平'
    if (item.trend === 'new') trend = '新增'
    else if (item.trend === 'up') trend = `较上月多 ${item.count - item.previousCount} 笔`
    else if (item.trend === 'down') trend = `较上月少 ${item.previousCount - item.count} 笔`
    return (
      `${item.merchant} ${centsToYuan(item.totalCents)} 元（${item.count} 笔，均价 ` +
      `${centsToYuan(item.avgCents)} 元，${gap}，${trend}）`
    )
  })
  if (depthItems.length > 0) lines.push(`商户深度：${depthItems.join('；')}`)

  if (concentration.merchantCount > 0) {
    lines.push(
      `消费集中度：${concentration.merchantCount} 家商户；前 ${concentration.topCount} 家（约前 10%）` +
        `占 ${percent(concentration.topShare)}；最大一家占 ${percent(concentration.largestShare)}；` +
        `HHI ${concentration.hhi.toFixed(2)}`,
    )
  }

  if (forecast !== null) {
    const medianText =
      forecast.recentMedianCents === undefined
        ? ''
        : `，近三个完整月中位 ${centsToYuan(forecast.recentMedianCents)} 元`
    lines.push(
      `月底预测：截至 ${forecast.daysElapsed}/${forecast.daysInMonth} 天已花 ` +
        `${centsToYuan(forecast.spentCents)} 元，月底预计 ${centsToYuan(forecast.projectedCents)} 元${medianText}`,
    )
  } else {
    lines.push('月底预测：本月暂无数据')
  }

  if (aging.count > 0) {
    const bucket = (key: string): number => aging.buckets.find((b) => b.key === key)?.count ?? 0
    lines.push(
      `报销账龄：${aging.count} 笔共 ${centsToYuan(aging.totalCents)} 元，最长垫了 ${aging.oldestDays} 天；` +
        `7 天内 ${bucket('week')} 笔 / 8-30 天 ${bucket('month')} 笔 / 30 天以上 ${bucket('older')} 笔`,
    )
  } else {
    lines.push('报销账龄：没有待报销的账')
  }

  if (drift.length > 0) {
    const driftText = drift
      .slice(0, 4)
      .map((item) => {
        const delta = item.ratio === null ? '新增' : signedPercent(item.ratio)
        return `${label(item.categoryId, categoryNames)} ${delta}（今年 ${centsToYuan(item.nowCents)} / 去年 ${centsToYuan(item.beforeCents)}）`
      })
      .join('；')
    lines.push(`分类漂移（与去年同区间比）：${driftText}`)
  } else {
    lines.push('分类漂移（与去年同区间比）：去年同期没有可比数据')
  }

  const activeCells = heatmap.cells.filter((cell) => cell.cents > 0)
  if (activeCells.length > 0) {
    const peak = activeCells.reduce((best, cell) => (cell.cents > best.cents ? cell : best))
    lines.push(
      `一年花钱密度：${activeCells.length} 天有消费，最高单日 ${centsToYuan(peak.cents)} 元（${peak.date}）`,
    )
  }

  return lines
}

/** 方案里的项目 id 给模型当引用，数字只来自本地 */
function planDigestLines(plan: SpendPlan): string[] {
  const lines: string[] = []
  lines.push(
    `可优化空间方案（本地按规则估算，只能引用这里的数字与 id；近 30 天窗口净支出 ` +
      `${centsToYuan(plan.monthlySpendCents)} 元）：合计约可省 ${centsToYuan(plan.totalSavingCents)} 元/月`,
  )
  for (const item of plan.candidates) {
    if (item.kind === 'merchant') {
      lines.push(
        `- [id=${item.id}] ${item.name}：近 30 天约 ${centsToYuan(item.currentCents)} 元、${item.count ?? 0} 笔` +
          `（每周约 ${item.perWeek ?? 0} 次，单笔均价 ${centsToYuan(item.avgCents ?? 0)} 元）；` +
          `按规则压到每周 ${item.targetPerWeek ?? 3} 次，估算可省 ${centsToYuan(item.savingCents)} 元/月`,
      )
    } else {
      lines.push(
        `- [id=${item.id}] ${item.name}：自动续费约 ${centsToYuan(item.currentCents)} 元/月；` +
          `若停用，估算可省 ${centsToYuan(item.savingCents)} 元/月`,
      )
    }
  }
  return lines
}

/**
 * 摘要 → 紧凑文本。
 *
 * 只写「数字 + 结论」，不写解释：解释是模型的工作，
 * 把解释也写进 prompt 会让模型顺着抄，答不出新东西。
 */
export function buildLedgerDigest(
  summary: InsightSummary,
  categoryNames?: Record<string, string>,
  extras: DigestExtras = {},
): string {
  const lines: string[] = []

  lines.push(
    `区间 ${summary.range.from} ~ ${summary.range.to}，共 ${summary.entryCount} 笔，` +
      `有支出的 ${summary.activeDays} 天`,
  )
  // 净退款月如实写「净退款」：负净额不能取绝对值报成正数支出
  const net = netExpenseOf(summary.netExpenseCents)
  const netLabel = net.isRefundMonth ? '净退款' : '净支出'
  const avgText =
    summary.avgDailyCents < 0
      ? `-${centsToYuan(summary.avgDailyCents)}`
      : centsToYuan(summary.avgDailyCents)
  lines.push(
    `支出 ${centsToYuan(summary.expenseCents)} 元，退款 ${centsToYuan(
      summary.refundCents,
    )} 元，${netLabel} ${net.amount} 元，` +
      `收入 ${centsToYuan(summary.incomeCents)} 元，日均净支出 ${avgText} 元`,
  )

  if (summary.months.length > 0) {
    const recent = summary.months.slice(-12)
    lines.push(
      `按月（净支出）：${recent
        .map((month) => {
          const monthNet =
            month.netCents < 0 ? `-${centsToYuan(month.netCents)}` : centsToYuan(month.netCents)
          return `${month.month} ${monthNet}（${month.count} 笔）`
        })
        .join('；')}`,
    )
    if (recent.length >= 2) {
      const avgCents = Math.round(
        recent.reduce((sum, month) => sum + month.netCents, 0) / recent.length,
      )
      lines.push(`月均净支出：${signedYuan(avgCents)} 元（${recent.length} 个月平均）`)
    }
  }

  if (summary.currentMonth !== undefined) {
    const month = summary.currentMonth
    const monthNet = netExpenseOf(month.netCents)
    const parts = [
      `本月 ${month.month} ${monthNet.isRefundMonth ? '净退款' : '净支出'} ${monthNet.amount} 元`,
    ]
    if (summary.previousMonth !== undefined) {
      const prevNet = netExpenseOf(summary.previousMonth.netCents)
      parts.push(`上月${prevNet.isRefundMonth ? '净退款' : '净支出'} ${prevNet.amount} 元`)
    }
    if (summary.momRatio !== undefined) {
      parts.push(`环比 ${summary.momRatio >= 0 ? '+' : ''}${Math.round(summary.momRatio * 100)}%`)
    }
    lines.push(parts.join('，'))
  }

  const categories = summary.categories.filter((item) => item.amountCents > 0).slice(0, 8)
  if (categories.length > 0) {
    lines.push(
      `分类（净额/占比）：${categories
        .map(
          (item) =>
            `${label(item.categoryId, categoryNames)} ${centsToYuan(item.amountCents)}（${percent(
              item.share,
            )}，${item.count} 笔）`,
        )
        .join('；')}`,
    )
  }

  if (summary.merchants.length > 0) {
    lines.push(
      `商户 Top：${summary.merchants
        .slice(0, 6)
        .map(
          (item) => `${item.merchant || '无对方'} ${centsToYuan(item.netCents)}（${item.count} 笔）`,
        )
        .join('；')}`,
    )
  }

  if (summary.largest.length > 0) {
    lines.push(
      `最大单笔：${summary.largest
        .map(
          (item) =>
            `${item.date} ${item.merchant || '无对方'} ${centsToYuan(item.amountCents)}${
              item.categoryId === undefined ? '' : `（${label(item.categoryId, categoryNames)}）`
            }`,
        )
        .join('；')}`,
    )
  }

  if (extras.deep !== undefined) {
    lines.push(...deepDigestLines(extras.deep, categoryNames))
  }

  const allAnomalies = [
    ...summary.anomalies,
    ...(extras.deep?.extraAnomalies ?? []),
  ].slice(0, 10)
  if (allAnomalies.length > 0) {
    lines.push(`值得注意：${allAnomalies.map((item) => item.text).join('；')}`)
  }

  if (extras.plan !== undefined) {
    lines.push(...planDigestLines(extras.plan))
  } else if (extras.recap === true && extras.subs !== undefined) {
    const candidates = buildRecapCandidates(summary, extras.subs)
    if (candidates.length > 0) {
      lines.push('可做的事（本地候选，只能从下面选）：')
      for (const candidate of candidates) {
        if (candidate.kind === 'merchant') {
          lines.push(
            `- 高频小额商户：${candidate.name} ${centsToYuan(candidate.amountCents)} 元，${candidate.count ?? 0} 笔`,
          )
        } else {
          lines.push(`- 自动续费：${candidate.name} 每期约 ${centsToYuan(candidate.amountCents)} 元`)
        }
      }
    }
  }

  const text = lines.join('\n')
  return text.length <= MAX_DIGEST_CHARS ? text : `${text.slice(0, MAX_DIGEST_CHARS)}…`
}

/**
 * 系统提示词。
 *
 * 指令本身保持中文：账单是中文的，中文指令对中文商户名的识别最稳。
 * 只有「回答用哪种语言」「金额怎么写」跟着界面语言走——否则英文用户
 * 用英文问，模型还是回中文。
 */
function systemPrompt(recap = false, hasPlan = false): string {
  const zh = locale() === 'zh'
  const chartLimit = recap ? 4 : 2
  const lines = [
  '你是用户的私人记账助手，名字叫 bz。',
  '',
  '## 铁律',
  '- 只能引用下面给定的统计数字。不要编造交易、商户、金额。',
  '- 统计里没有的东西（某个具体商户的某一天、某笔订单的详情），直接说「这份统计里看不到」，并建议用户换个问法。',
  '- 不要给投资、贷款、信用卡套现类建议。',
  '',
  '## 图表',
  '需要摆数据时用下面的代码块要一张图，**不要在代码块里写任何数字**——',
  '图上的数字由本地账本填，你写了也会被丢弃。',
  '',
  '```chart',
  '{"kind":"categories","limit":6}',
  '```',
  '',
  '可用的 kind：',
  '- categories：支出分类占比（环形，带中心合计）。「钱花哪了」这类问题用它。',
  '- months：月度净支出走势（折线，带月均参考线）。「趋势」「和上个月比」这类问题用它。',
  '- merchants：商户 Top（横条）。「花给谁」这类问题用它。',
  '- flow：收支构成（横条）。「结余」「收支平衡」这类问题用它。',
  '',
  '规则：',
  `- 一次回答最多 ${chartLimit} 张图，且**紧跟在相关结论后面**，不要全堆在末尾。`,
  '- 一张图能说清就不要配三段文字；反过来，一句话能说清也不需要图。',
  '- 拿不准要不要图时，不要图。',
  ...(hasPlan
    ? [
        '',
        '## 方案卡片',
        '账本统计末尾有「可优化空间方案」时，可以要方案卡（同样不要在代码块里写数字、名称、金额）：',
        '',
        '```plan',
        '{"kind":"total"}',
        '```',
        '',
        '```plan',
        '{"kind":"priority","id":"merchant:甲"}',
        '```',
        '',
        '规则：',
        '- total：可优化空间总卡（分项 + 堆叠条）。复盘模式的「## 可做的事」段末尾放一张。',
        '- priority：单项优先级卡。用户问「只改一件」「先动哪个」「先做哪项」时放一张；id 必须取方案列表里的真实 id，一次只放一张。',
        '- 方案的金额是本地按规则估算的：可以说「估算可省」，但只能引用方案里的数字，不要自己换算、加总或编方案里没有的项目。',
      ]
    : []),
  '',
  '## 回答风格',
  zh ? '- 中文，先给结论，再给两三条依据。' : '- 用英文回答，先给结论，再给两三条依据。',
  zh
    ? '- 金额一律写成「12.34 元」，保留两位小数。'
    : `- Write amounts as "12.34" with the unit ${currentCurrency()}, two decimals.`,
  '- 不要复述整份统计，只挑和问题相关的部分。',
  ]
  if (recap) {
    lines.push(
      '',
      '## 复盘模式（本轮额外要求，优先级高于上面的常规篇幅）',
      '- 用二级标题把回答分成四部分，顺序固定：## 结构、## 趋势、## 商户、## 可做的事。',
      '- 每部分先给一句结论，再给 2–3 句依据；必须引用给定统计里的真实数字。',
      '- 图表放在对应部分里：结构可配 categories，趋势可配 months，商户可配 merchants，必要时补 flow。',
      '- 「## 可做的事」只能从统计末尾的「可优化空间方案」里挑 2–3 项（没有方案时才用旧的本地候选）：说明金额、笔数或固定扣款事实，以及为什么排在前面。',
      hasPlan
        ? '- 「## 可做的事」段末尾放一个 ```plan {"kind":"total"} 块，不在块里写任何数字。'
        : '- 「## 可做的事」只列事实，不估算能省多少钱。',
      '- 估算金额只能引用方案里的数字并说明是按规则估算；不要自创方案里没有的金额、比例或预算。',
      '- 可以参考深度统计（金额结构、周内节律、发薪日、商户深度、消费集中度、报销账龄、月底预测、分类漂移）。',
      '- 四部分合计控制在 800 字以内。',
    )
  } else {
    lines.push('- 全文控制在 400 字以内；需要列举时用短横线列表。')
  }
  return lines.join('\n')
}

/** 摘要 + 历史 + 问题 → 一次请求的消息数组 */
export function buildAskMessages(
  question: string,
  summary: InsightSummary,
  options: {
    categoryNames?: Record<string, string>
    history?: LedgerTurn[]
    maxHistory?: number
    deep?: DeepInsight
    subs?: SubscriptionItem[]
    recap?: boolean
    plan?: SpendPlan
  } = {},
): ChatMessage[] {
  const usablePlan =
    options.plan !== undefined && options.plan.candidates.length > 0 ? options.plan : undefined
  const digest = buildLedgerDigest(summary, options.categoryNames, {
    ...(options.deep === undefined ? {} : { deep: options.deep }),
    ...(options.subs === undefined ? {} : { subs: options.subs }),
    ...(options.recap === true ? { recap: true } : {}),
    ...(usablePlan === undefined ? {} : { plan: usablePlan }),
  })
  const limit = Math.max(0, options.maxHistory ?? DEFAULT_MAX_HISTORY)
  const history = (options.history ?? []).slice(-limit)

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: `${systemPrompt(options.recap === true, usablePlan !== undefined)}\n\n# 账本统计\n${digest}`,
    },
  ]

  for (const turn of history) {
    if (turn.content.trim() === '') continue
    messages.push({ role: turn.role, content: turn.content })
  }

  messages.push({ role: 'user', content: question.trim() })
  return messages
}

/**
 * 问一句账本。
 *
 * 每次请求都重算摘要（幂等纯函数，995 笔约 1ms），而不是缓存：
 * 用户提交新账目后立刻提问，缓存反而会让答案用过期的数字。
 */
export async function askLedger(
  question: string,
  entries: Entry[],
  deps: AskLedgerDeps,
): Promise<AskLedgerResult> {
  const summaryOptions: InsightOptions = {}
  if (deps.now !== undefined) summaryOptions.now = deps.now
  if (deps.range?.from !== undefined) summaryOptions.from = deps.range.from
  if (deps.range?.to !== undefined) summaryOptions.to = deps.range.to
  if (deps.categoryNames !== undefined) summaryOptions.categoryNames = deps.categoryNames

  const summary = summarizeEntries(entries, summaryOptions)
  // 深度统计只在复盘模式才算：普通问答不烧这份 CPU，也不把高级维度
  // 塞进每次请求的 prompt（design §25.3「只在需要时才算」/ §25.5）
  const recap = deps.recap === true
  const nowForAnalysis = deps.now ?? localDateString()
  const deep = recap
    ? analyzeDeep(entries, {
        now: nowForAnalysis,
        ...(deps.range?.from === undefined ? {} : { from: deps.range.from }),
        ...(deps.range?.to === undefined ? {} : { to: deps.range.to }),
      })
    : undefined
  // 方案只在复盘或问题明显在问「省/砍/先动哪个」时才算；普通问答照旧轻量。
  // 方案与订阅都不涉及 deep 的付费维度，但它仍带明细，不往每句话里塞。
  const planAsked = recap || wantsPlan(question)
  const subs = planAsked
    ? detectSubscriptions(entries, { now: nowForAnalysis.slice(0, 10) })
    : undefined
  const plan =
    subs === undefined
      ? undefined
      : buildSpendPlan(entries, { now: nowForAnalysis.slice(0, 10), subs })
  const messages = buildAskMessages(question, summary, {
    ...(deps.categoryNames === undefined ? {} : { categoryNames: deps.categoryNames }),
    ...(deps.history === undefined ? {} : { history: deps.history }),
    ...(deps.maxHistory === undefined ? {} : { maxHistory: deps.maxHistory }),
    ...(deep === undefined ? {} : { deep }),
    ...(subs === undefined ? {} : { subs }),
    ...(recap ? { recap: true } : {}),
    ...(plan === undefined ? {} : { plan }),
  })

  const request = {
    model: deps.model,
    messages,
    temperature: 0.3,
    maxTokens: recap ? 1800 : 900,
  }

  // 有流式回调就优先流式：模型第一个字通常 1 秒内就到，
  // 非流式要等十几秒才能看到任何东西，观感差一个量级。
  // eslint-disable-next-line @typescript-eslint/unbound-method -- 下面显式 .call 绑定，this 不会丢
  const stream = deps.port.stream
  if (deps.onDelta !== undefined && stream !== undefined) {
    const response = await stream.call(deps.port, request, deps.onDelta)
    return {
      answer: response.content.trim(),
      summary,
      ...(plan === undefined ? {} : { plan }),
    }
  }

  const response = await deps.port.chat(request)

  return { answer: response.content.trim(), summary, ...(plan === undefined ? {} : { plan }) }
}

/** 问题是否在要方案（复盘之外，追问「只改一件 / 哪个先动 / 怎么省」也带方案） */
function wantsPlan(question: string): boolean {
  return /省|砍|降|减|优化|方案|计划|建议|复盘|先动|只改|优先级|预算|少花|攒|trim|cut|save|plan|budget|priority|reduce|optimi[sz]e/i.test(
    question,
  )
}

/**
 * 首页快捷问题。
 *
 * 有异常时把「看看异常」放第一个：用户不知道可以问什么，
 * 但一定想知道「这个月怎么花了这么多」。
 */
export function suggestQuestions(summary: InsightSummary): string[] {
  const questions: string[] = []
  if (summary.anomalies.length > 0) questions.push(t('insight.ask.anomaly'))
  questions.push(t('chat.suggest.spend'))
  if (summary.momRatio !== undefined) {
    questions.push(t('chat.suggest.compare'))
  }
  questions.push(t('chat.suggest.subs'))
  return questions.slice(0, 4)
}
