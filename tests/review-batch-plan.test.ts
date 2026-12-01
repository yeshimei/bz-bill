import { describe, expect, it } from 'vitest'

import { planReviewBatches } from '../src/core/review/batch-plan'
import type { Decision, Txn } from '../src/core/model/types'

/* ============================================================
 * 审核页分批（tests/review-batch-plan.test.ts）
 *
 * 「一批一批审」只发生在展示层：同商户不拆开、按组大小装箱、
 * 单商户超大时连续拆块。导入/查重/提交仍是整批，所以这里只钉
 * 分组本身的性质，不碰 commit。
 * ============================================================ */

function txn(id: string, merchant: string, overrides: Partial<Txn> = {}): Txn {
  return {
    id,
    batchId: 'batch_1',
    occurredAt: '2026-03-02T07:32:00+08:00',
    date: '2026-03-02',
    amountCents: 1500,
    direction: 'out',
    flowType: 'expense',
    merchant,
    merchantKey: merchant,
    categoryId: 'cat_other',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: `fp_${id}`,
    dedupKey: `wechat|${id}`,
    ...overrides,
  }
}

function decision(txnId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

/** 造 n 笔同商户的交易，返回 txns / decisions / 索引 Map */
function make(merchants: { name: string; n: number; conflict?: boolean }[]): {
  txns: Txn[]
  decisions: Decision[]
  byId: Map<string, Txn>
} {
  const txns: Txn[] = []
  const decisions: Decision[] = []
  for (const group of merchants) {
    for (let index = 0; index < group.n; index += 1) {
      const id = `${group.name}_${index}`
      txns.push(txn(id, group.name))
      decisions.push(decision(id, group.conflict === true ? { conflict: true } : {}))
    }
  }
  return { txns, decisions, byId: new Map(txns.map((item) => [item.id, item])) }
}

describe('planReviewBatches', () => {
  it('没有决策时返回空批次', () => {
    expect(planReviewBatches([], new Map(), 100).batches).toEqual([])
  })

  it('同商户的所有笔永远落在同一批（单商户不超过上限时）', () => {
    const { decisions, byId } = make([
      { name: '拼多多', n: 60 },
      { name: '美团', n: 25 },
      { name: '滴滴', n: 15 },
    ])
    const plan = planReviewBatches(decisions, byId, 100)

    const merchantBatches = new Map<string, Set<number>>()
    plan.batches.forEach((batch, batchIndex) => {
      for (const index of batch) {
        const merchant = byId.get(decisions[index]!.txnId)!.merchantKey
        const seen = merchantBatches.get(merchant) ?? new Set<number>()
        seen.add(batchIndex)
        merchantBatches.set(merchant, seen)
      }
    })
    for (const batches of merchantBatches.values()) expect(batches.size).toBe(1)
  })

  it('每笔恰好出现一次，批次覆盖全部决策', () => {
    const { decisions, byId } = make([
      { name: 'A', n: 30 },
      { name: 'B', n: 20 },
      { name: 'C', n: 8 },
    ])
    const plan = planReviewBatches(decisions, byId, 50)
    const seen = plan.batches.flat().sort((a, b) => a - b)
    expect(seen).toEqual(decisions.map((_, index) => index))
  })

  it('按目标条数装箱：除最后一批，每批都达到目标', () => {
    const { decisions, byId } = make([
      { name: 'A', n: 10 },
      { name: 'B', n: 10 },
      { name: 'C', n: 10 },
      { name: 'D', n: 10 },
      { name: 'E', n: 10 },
      { name: 'F', n: 10 },
    ])
    const plan = planReviewBatches(decisions, byId, 50)
    expect(plan.batches).toHaveLength(2)
    expect(plan.batches[0]).toHaveLength(50)
    expect(plan.batches[1]).toHaveLength(10)
  })

  it('单商户超过上限时连续拆块，不与其他商户混在同一批', () => {
    const { decisions, byId } = make([
      { name: '拼多多', n: 250 },
      { name: '美团', n: 10 },
    ])
    const plan = planReviewBatches(decisions, byId, 100)
    // 拼多多 250 拆成 100 / 100 / 50，连续三批；美团另起一批
    const sizes = plan.batches.map((batch) => batch.length)
    expect(sizes.slice(0, 3)).toEqual([100, 100, 50])
    expect(sizes[3]).toBe(10)
    const firstTwo = plan.batches.slice(0, 3).flat()
    for (const index of firstTwo) {
      expect(byId.get(decisions[index]!.txnId)!.merchantKey).toBe('拼多多')
    }
  })

  it('红区（冲突）的商户组排在最前，先让用户处理', () => {
    const { decisions, byId } = make([
      { name: '大商户', n: 40 },
      { name: '冲突商户', n: 2, conflict: true },
      { name: '小商户', n: 8 },
    ])
    const plan = planReviewBatches(decisions, byId, 50)
    const firstBatch = plan.batches[0]!.map((index) => byId.get(decisions[index]!.txnId)!.merchantKey)
    expect(firstBatch).toContain('冲突商户')
  })

  it('每批不超过 200（单商户超限拆块后也不超）', () => {
    const { decisions, byId } = make([
      { name: 'A', n: 180 },
      { name: 'B', n: 180 },
      { name: 'C', n: 180 },
    ])
    const plan = planReviewBatches(decisions, byId, 200)
    for (const batch of plan.batches) expect(batch.length).toBeLessThanOrEqual(200)
  })

  it('同样输入两次得到同样分组（可复现）', () => {
    const { decisions, byId } = make([
      { name: 'B', n: 7 },
      { name: 'A', n: 7 },
      { name: 'C', n: 7 },
    ])
    expect(planReviewBatches(decisions, byId, 10).batches).toEqual(
      planReviewBatches(decisions, byId, 10).batches,
    )
  })
})
