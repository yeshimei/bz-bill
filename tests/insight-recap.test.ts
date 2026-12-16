import { describe, expect, it } from 'vitest'

import {
  askLedger,
  buildAskMessages,
  buildLedgerDigest,
  buildRecapCandidates,
  summarizeEntries,
} from '../src/core/insight'
import { analyzeDeep } from '../src/core/insight/deep'
import { buildSpendPlan } from '../src/core/insight/plan'

import type { Entry, FlowType } from '../src/core/model/types'
import type { InsightSummary } from '../src/core/insight'
import type { SubscriptionItem } from '../src/core/insight/subscriptions'
import type { ChatPort } from '../src/core/ai/types'

const NOW = '2026-03-10'

const CATEGORY_NAMES: Record<string, string> = {
  cat_food: '餐饮',
  cat_transport: '交通',
  cat_income_salary: '工资',
}

let seq = 0
function entry(
  date: string,
  amountCents: number,
  flowType: FlowType,
  merchant: string,
  categoryId: string,
): Entry {
  seq += 1
  return {
    id: `e_${seq}`,
    batchId: 'b1',
    date,
    occurredAt: `${date}T12:00:00+08:00`,
    amountCents,
    direction: flowType === 'income' || flowType === 'refund' ? 'in' : 'out',
    flowType,
    merchant,
    merchantKey: merchant,
    categoryId,
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    externalId: null,
    fingerprint: `fp_${seq}`,
    dedupKey: '',
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function sample(): Entry[] {
  return [
    entry('2026-02-03', 10_000, 'expense', '老乡鸡', 'cat_food'),
    entry('2026-02-04', 5_000, 'expense', '地铁', 'cat_transport'),
    entry('2026-03-02', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-03', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-04', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-05', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-06', 30_000, 'expense', '星巴克', 'cat_food'),
    entry('2026-03-07', 6_000, 'expense', '地铁', 'cat_transport'),
    entry('2026-03-08', 5_000, 'refund', '星巴克', 'cat_food'),
    entry('2026-03-01', 800_000, 'income', '公司', 'cat_income_salary'),
  ]
}

/** 20 笔高频小额（窗口内 Feb 10–Mar 1）：让方案引擎稳定产出一项（美团外卖） */
function planSample(): Entry[] {
  const list = sample()
  for (let index = 0; index < 20; index += 1) {
    const date = new Date(Date.UTC(2026, 1, 10 + index)).toISOString().slice(0, 10)
    list.push(entry(date, 3_000, 'expense', '美团外卖', 'cat_food_takeout'))
  }
  return list
}

function baseSummary(over: Partial<InsightSummary> = {}): InsightSummary {
  return {
    range: { from: '2026-03-01', to: '2026-03-31' },
    entryCount: 30,
    activeDays: 10,
    expenseCents: 200_000,
    refundCents: 0,
    incomeCents: 0,
    netExpenseCents: 200_000,
    avgDailyCents: 20_000,
    months: [],
    categories: [],
    merchants: [],
    largest: [],
    anomalies: [],
    ...over,
  }
}

const SUBS: SubscriptionItem[] = [
  {
    merchantKey: '视频会员',
    merchant: '视频会员',
    count: 4,
    avgCents: 2_500,
    monthlyCents: 2_500,
    cadence: 'monthly',
    cadenceDays: 30,
    lastDate: '2026-03-01',
    nextDate: '2026-04-01',
    expired: false,
  },
  {
    merchantKey: '旧会员',
    merchant: '旧会员',
    count: 4,
    avgCents: 1_500,
    monthlyCents: 1_500,
    cadence: 'monthly',
    cadenceDays: 30,
    lastDate: '2026-01-01',
    nextDate: '2026-02-01',
    expired: true,
  },
]

describe('摘要进 AI：月均 + 深度统计', () => {
  it('普通摘要本身就带月均净支出', () => {
    const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })
    const digest = buildLedgerDigest(summary, CATEGORY_NAMES)
    expect(digest).toContain('月均净支出')
  })

  it('带深度统计时追加金额结构 / 商户深度 / 集中度 / 预测 / 账龄 / 漂移等事实', () => {
    const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })
    const deep = analyzeDeep(sample(), { now: NOW })
    const digest = buildLedgerDigest(summary, CATEGORY_NAMES, { deep })

    expect(digest).toContain('单笔中位数 300.00')
    expect(digest).toContain('商户深度')
    expect(digest).toContain('消费集中度')
    expect(digest).toContain('月底预测')
    expect(digest).toContain('4681.00')
    expect(digest).toContain('金额结构')
    expect(digest).toContain('周内')
    expect(digest).toContain('报销账龄')
    expect(digest).toContain('分类漂移')
    expect(digest.length).toBeLessThan(3000)
  })
})

describe('可做的事（本地候选）', () => {
  it('只挑高频小额商户与未过期订阅，按金额排；刚性大额与过期订阅不进', () => {
    const summary = baseSummary({
      merchants: [
        { merchant: '美团外卖', merchantKey: '美团外卖', netCents: 48_600, count: 23 },
        { merchant: '房东', merchantKey: '房东', netCents: 120_000, count: 5 },
        { merchant: '便利店', merchantKey: '便利店', netCents: 3_000, count: 2 },
      ],
    })
    const list = buildRecapCandidates(summary, SUBS)
    expect(list.map((item) => item.name)).toEqual(['美团外卖', '视频会员'])
    expect(list[0]).toMatchObject({ kind: 'merchant', amountCents: 48_600, count: 23 })
    expect(list[1]).toMatchObject({ kind: 'subscription', amountCents: 2_500 })
  })

  it('候选只进复盘模式的摘要，普通问答不带', () => {
    const summary = baseSummary({
      merchants: [{ merchant: '美团外卖', merchantKey: '美团外卖', netCents: 48_600, count: 23 }],
    })
    const recapDigest = buildLedgerDigest(summary, undefined, { recap: true, subs: SUBS })
    expect(recapDigest).toContain('可做的事')
    expect(recapDigest).toContain('美团外卖')
    expect(recapDigest).not.toContain('旧会员')

    const plainDigest = buildLedgerDigest(summary, undefined, { subs: SUBS })
    expect(plainDigest).not.toContain('可做的事')
  })
})

describe('复盘模式 prompt', () => {
  const summary = summarizeEntries(sample(), { now: NOW, categoryNames: CATEGORY_NAMES })
  const deep = analyzeDeep(sample(), { now: NOW })

  it('复盘要求四段结构、最多 4 张图；有方案时给出 total/priority 卡片块规矩', () => {
    const plan = buildSpendPlan(planSample(), { now: NOW })
    const messages = buildAskMessages('帮我复盘这个月', summary, {
      categoryNames: CATEGORY_NAMES,
      deep,
      subs: [],
      recap: true,
      plan,
    })
    const system = String(messages[0]?.content)
    for (const word of ['结构', '趋势', '商户', '可做的事']) expect(system).toContain(word)
    expect(system).toContain('最多 4 张图')
    expect(system).toContain('```plan')
    expect(system).toContain('"kind":"total"')
    expect(system).toContain('priority')
    expect(system).toContain('估算')
    expect(system).toContain('账本统计')
    expect(system).toContain('月底预测')
  })

  it('没有方案时 prompt 不教模型吐 plan 块', () => {
    const messages = buildAskMessages('钱花哪了？', summary, { categoryNames: CATEGORY_NAMES })
    expect(String(messages[0]?.content)).not.toContain('```plan')
  })

  it('普通问答维持原来的短答限制（最多 2 张图）', () => {
    const messages = buildAskMessages('钱花哪了？', summary, { categoryNames: CATEGORY_NAMES })
    const system = String(messages[0]?.content)
    expect(system).toContain('最多 2 张图')
    expect(system).not.toContain('最多 4 张图')
  })
})

describe('askLedger：复盘模式', () => {
  it('请求里带深度摘要与候选，maxTokens 放宽；普通问答维持 900', async () => {
    const requests: Array<{ messages: Array<{ role: string; content: string }>; maxTokens?: number }> = []
    const port: ChatPort = {
      async chat(request) {
        requests.push(request as never)
        return { content: '复盘回答' }
      },
    }

    await askLedger('帮我复盘这个月', sample(), {
      port,
      model: 'deepseek-flash',
      now: NOW,
      categoryNames: CATEGORY_NAMES,
      recap: true,
    })
    const recapReq = requests[0]
    expect(recapReq?.maxTokens).toBeGreaterThan(900)
    expect(String(recapReq?.messages[0]?.content)).toContain('月底预测')
    expect(String(recapReq?.messages[0]?.content)).toContain('可做的事')

    await askLedger('钱花哪了？', sample(), {
      port,
      model: 'deepseek-flash',
      now: NOW,
      categoryNames: CATEGORY_NAMES,
    })
    const plainReq = requests[1]
    expect(plainReq?.maxTokens).toBe(900)
    // 普通问答不计算、也不带深度统计（design §25.3）
    expect(String(plainReq?.messages[0]?.content)).not.toContain('月底预测')
    expect(String(plainReq?.messages[0]?.content)).not.toContain('可做的事')
  })

  it('复盘把本地可优化空间方案塞进 digest 并随结果返回', async () => {
    const port: ChatPort = {
      async chat() {
        return { content: '复盘回答' }
      },
    }
    const result = await askLedger('帮我复盘这个月', planSample(), {
      port,
      model: 'deepseek-flash',
      now: NOW,
      categoryNames: CATEGORY_NAMES,
      recap: true,
    })
    expect(result.plan?.candidates.length).toBeGreaterThan(0)
    expect(result.plan?.candidates[0]?.name).toBe('美团外卖')
  })

  it('普通问句里问「只改一件先动哪个」也带方案，但不开深度统计', async () => {
    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = []
    const port: ChatPort = {
      async chat(request) {
        requests.push(request as never)
        return { content: '先动高频的那项' }
      },
    }
    const result = await askLedger('只改一件，先动哪个？', planSample(), {
      port,
      model: 'deepseek-flash',
      now: NOW,
      categoryNames: CATEGORY_NAMES,
    })
    const system = String(requests[0]?.messages[0]?.content)
    expect(system).toContain('可优化空间方案')
    expect(system).not.toContain('月底预测')
    expect(result.plan?.priority?.name).toBe('美团外卖')
  })
})
