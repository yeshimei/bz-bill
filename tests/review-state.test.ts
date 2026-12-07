/**
 * 审核页「什么时候必须按 result 重新同步」与「同步出来的是哪一份对象」。
 *
 * 背景（P0-2 / P1-9）：AI 认商户 / 复核不会新建 ImportResult，而是在同一个
 * result 上把 txns / decisions 整体换成新数组（applySuggestions 返回新对象）。
 * 页面只按 result 引用判断要不要重建，就会停在 AI 之前：用户随后改的分类写进
 * 旧对象，提交却拿 result.txns，改动被静默丢掉；复核标出的冲突行也还按旧档位
 * 留在绿区，被自动确认。
 *
 * 这里只测纯逻辑：比较规则、同步后的对象身份、重建时的档位。
 */

import { describe, expect, it } from 'vitest'

import { buildReviewSnapshot, needsRebuild } from '../src/core/review/state'
import type { Decision, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'b1',
    occurredAt: '2026-12-01T09:00:00+08:00',
    date: '2026-12-01',
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    categoryId: 'cat_shopping',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP1',
    fingerprint: 'fp1',
    dedupKey: 'wechat|XP1',
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

function resultOf(txns: Txn[], decisions: Decision[]) {
  return { batch: { id: 'b1' }, txns, decisions }
}

describe('needsRebuild', () => {
  it('同一批、同一两个数组 → 不用重建（用户改字段时页面不重排）', () => {
    const result = resultOf([txn()], [decision()])
    const rendered = { result, txns: result.txns, decisions: result.decisions }

    expect(needsRebuild(rendered, result)).toBe(false)
  })

  it('同一个 result 但 AI 换掉了 txns → 必须重建（否则用户改到旧对象上）', () => {
    const result = resultOf([txn()], [decision()])
    const rendered = { result, txns: result.txns, decisions: result.decisions }

    result.txns = [txn({ categoryId: 'cat_food' })]

    expect(needsRebuild(rendered, result)).toBe(true)
  })

  it('同一个 result 但 AI 换掉了 decisions → 必须重建（否则档位停在旧表）', () => {
    const result = resultOf([txn()], [decision()])
    const rendered = { result, txns: result.txns, decisions: result.decisions }

    result.decisions = [decision({ confidence: 0.5, issueGroup: 'category_conflict' })]

    expect(needsRebuild(rendered, result)).toBe(true)
  })

  it('切到另一批 → 必须重建', () => {
    const first = resultOf([txn()], [decision()])
    const second = resultOf([txn()], [decision()])
    const rendered = { result: first, txns: first.txns, decisions: first.decisions }

    expect(needsRebuild(rendered, second)).toBe(true)
  })

  it('从没画过 → 必须重建', () => {
    expect(needsRebuild(null, resultOf([txn()], [decision()]))).toBe(true)
  })
})

describe('buildReviewSnapshot', () => {
  it('txns / decisions 拿的是 result 里的同一批对象：改完能写回提交用的那份', () => {
    const onlyTxn = txn()
    const onlyDecision = decision()
    const result = resultOf([onlyTxn], [onlyDecision])

    const snapshot = buildReviewSnapshot(result)

    expect(snapshot.txns.get('txn_1')).toBe(onlyTxn)
    expect(snapshot.decisionByTxnId.get('txn_1')).toBe(onlyDecision)

    // 审核页改分类改的是 this.txns 里的对象，提交拿 result.txns——
    // 必须是同一个对象，改动才算数
    snapshot.txns.get('txn_1')!.categoryId = 'cat_food'
    expect(result.txns[0]?.categoryId).toBe('cat_food')
  })

  it('档位按重建时的 decision 算：AI 复核标成 category_conflict（0.5）的行落黄档，不是绿档', () => {
    const result = resultOf(
      [txn()],
      [decision({ confidence: 0.5, issueGroup: 'category_conflict' })],
    )

    expect(buildReviewSnapshot(result).tiers.get('txn_1')).toBe('yellow')
  })

  it('复核没意见的行仍按原档位算', () => {
    const result = resultOf([txn()], [decision({ confidence: 0.95 })])

    expect(buildReviewSnapshot(result).tiers.get('txn_1')).toBe('green')
  })
})
