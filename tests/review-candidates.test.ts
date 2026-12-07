/**
 * 审核页「疑似重复」候选：把 Decision.candidates 里的 entryId 变成能看的卡片数据，
 * 以及两个动作（不是同一笔 / 删除这条）。
 *
 * 背景（P1-8）：Decision.candidates 早就有值，但审核页全文没有候选渲染，
 * 黄色区只剩一句「疑似重复」——用户不知道跟哪条重，点「录入」可能重复入账，
 * 点「删除」可能丢掉真实消费。
 *
 * types.ts 里 candidates 只存 entryId（不存相似分），所以这里只把能拿到的
 * 字段摊平；相似分用 decision.confidence 显示，不编造每条候选的分数。
 */

import { describe, expect, it } from 'vitest'

import {
  applyCandidateChoice,
  candidateViewsOf,
} from '../src/core/review/candidates'
import { canSubmit } from '../src/core/review'
import type { Decision, Entry } from '../src/core/model/types'

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
  return {
    id,
    batchId: 'b_old',
    date: '2026-11-20',
    occurredAt: '2026-11-20T12:00:00+08:00',
    amountCents: 2599,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    tags: [],
    fromAccountId: 'acct_wechat_wallet',
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'b_old', rowNo: 3 },
    externalId: 'XP9',
    fingerprint: 'fp9',
    dedupKey: 'wechat|XP9',
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'unknown',
    confidence: 0.86,
    origin: 'rule',
    locked: false,
    state: 'pending',
    issueGroup: 'dup_suspect',
    candidates: ['e_a', 'e_b'],
    ...overrides,
  }
}

describe('candidateViewsOf', () => {
  it('按 candidates 顺序摊平商户/日期/金额/方向/来源，读不到的条目跳过', () => {
    const views = candidateViewsOf(
      decision(),
      new Map([
        ['e_a', entry('e_a')],
        ['e_b', entry('e_b', { merchant: '天豪便利店', amountCents: 1200 })],
      ]),
    )

    expect(views).toEqual([
      {
        entryId: 'e_a',
        date: '2026-11-20',
        merchant: '拼多多平台商户',
        amountCents: 2599,
        direction: 'out',
        flowType: 'expense',
        source: 'wechat',
      },
      {
        entryId: 'e_b',
        date: '2026-11-20',
        merchant: '天豪便利店',
        amountCents: 1200,
        direction: 'out',
        flowType: 'expense',
        source: 'wechat',
      },
    ])
  })

  it('没有候选 → 空数组', () => {
    expect(candidateViewsOf(decision({ candidates: undefined }), new Map())).toEqual([])
  })
})

describe('applyCandidateChoice', () => {
  it('「不是同一笔」→ 改回录入并确认，清掉候选与疑似重复分组', () => {
    const item = decision()

    applyCandidateChoice(item, 'different')

    expect(item.action).toBe('accept')
    expect(item.state).toBe('confirmed')
    expect(item.candidates).toBeUndefined()
    expect(item.issueGroup).toBeUndefined()
    expect(canSubmit([{ tier: 'yellow', state: item.state }])).toBe(true)
  })

  it('「删除这条」→ 按重复删除并确认，候选留着给「已忽略」记录作证据', () => {
    const item = decision()

    applyCandidateChoice(item, 'duplicate')

    expect(item.action).toBe('drop')
    expect(item.dropReason).toBe('duplicate')
    expect(item.state).toBe('confirmed')
    expect(item.candidates).toEqual(['e_a', 'e_b'])
    expect(canSubmit([{ tier: 'yellow', state: item.state }])).toBe(true)
  })
})
