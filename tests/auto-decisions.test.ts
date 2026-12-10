/**
 * 自动判定层：把「口径写在平台字段里、没有二义」的往来直接定下来。
 *
 * 目标是减少用户审核数量，但**不能**把需要人判断的组也吞掉：
 * 双向净额、房东居住开销、押金本金、单边大额必须留给用户。
 */

import { describe, expect, it } from 'vitest'

import type { Decision, Txn } from '../src/core/model/types'
import { autoTransferOutcomes } from '../src/core/review/auto'

let seq = 0

function txn(overrides: Partial<Txn> = {}): Txn {
  seq += 1
  return {
    id: `t${seq}`,
    batchId: 'b1',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    occurredAt: '2026-11-10T12:00:00+08:00',
    date: '2026-11-10',
    amountCents: 16100,
    direction: 'out',
    flowType: 'transfer',
    merchant: '鸩',
    merchantKey: '鸩',
    externalId: null,
    fingerprint: '0000000000000000',
    dedupKey: '',
    tags: [],
    ...overrides,
  }
}

function dropDecision(txnId: string, reason = 'transfer'): Decision {
  return {
    txnId,
    action: 'drop',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    dropReason: reason as Decision['dropReason'],
  }
}

function run(txns: Txn[]): Map<string, { flow: string | null; action: string }> {
  return autoTransferOutcomes(
    txns,
    txns.map((item) => dropDecision(item.id)),
  )
}

describe('autoTransferOutcomes', () => {
  it('账户划转：提现 / 充值 → 自动不计收支', () => {
    const one = txn({
      merchant: '提现',
      merchantKey: '提现',
      tradeType: '提现',
      description: '提现到银行卡',
      amountCents: 10000,
    })
    const outcome = run([one]).get(one.id)
    expect(outcome).toEqual({ flow: null, action: 'drop' })
  })

  it('长尾散人（没有对方名）→ 自动不计收支', () => {
    const one = txn({ merchant: '', merchantKey: '', tradeType: '转账', amountCents: 500 })
    expect(run([one]).get(one.id)?.action).toBe('drop')
  })

  it('平台结算低于 20 元 → 当噪音自动不计收支', () => {
    const one = txn({
      merchant: '云账户',
      merchantKey: '云账户',
      tradeType: '其他',
      amountCents: 1800,
    })
    expect(run([one]).get(one.id)?.action).toBe('drop')
  })

  it('单边小额个人转账 → 按方向自动定成支出', () => {
    const one = txn({ amountCents: 16100, direction: 'out' })
    expect(run([one]).get(one.id)).toEqual({ flow: 'expense', action: 'accept' })
  })

  it('单边收入（≥ ¥100，能独立成组）→ 按方向自动定成收入', () => {
    const one = txn({ amountCents: 12000, direction: 'in' })
    expect(run([one]).get(one.id)).toEqual({ flow: 'income', action: 'accept' })
  })

  it('不足 ¥100 的单笔散人 → 归长尾，自动不计收支', () => {
    const one = txn({ amountCents: 6666, direction: 'in' })
    expect(run([one]).get(one.id)?.action).toBe('drop')
  })

  it('单边收入不足 ¥20 → 当零散往来不计收支', () => {
    const one = txn({ amountCents: 666, direction: 'in' })
    expect(run([one]).get(one.id)?.action).toBe('drop')
  })

  it('红包单边发出 → 自动按人情支出', () => {
    const one = txn({ tradeType: '微信红包', merchant: '', merchantKey: '', amountCents: 8800 })
    expect(run([one]).get(one.id)).toEqual({ flow: 'expense', action: 'accept' })
  })

  it('双向往来 → 留给用户决定（净额还是按方向）', () => {
    const out = txn({ amountCents: 30000 })
    const income = txn({ amountCents: 20000, direction: 'in' })
    const outcomes = run([out, income])
    expect(outcomes.size).toBe(0)
  })

  it('房东 / 居住开销 → 留给用户', () => {
    const one = txn({
      merchant: '房东王姐',
      merchantKey: '房东王姐',
      note: '11 月房租',
      amountCents: 250000,
    })
    expect(run([one]).size).toBe(0)
  })

  it('押金 / 借款这类本金 → 留给用户', () => {
    const one = txn({ note: '押金', amountCents: 50000 })
    expect(run([one]).size).toBe(0)
  })

  it('单边大额（≥ ¥1,000）→ 可能是借款或代付，留给用户', () => {
    const one = txn({ amountCents: 150000 })
    expect(run([one]).size).toBe(0)
  })

  it('用户已经确认过的行不再自动改判', () => {
    const one = txn({ amountCents: 16100 })
    const decisions: Decision[] = [{ ...dropDecision(one.id), state: 'confirmed' }]
    expect(autoTransferOutcomes([one], decisions).size).toBe(0)
  })

  it('非往来理由（退款 / 关闭）不归这一层管', () => {
    const one = txn({ amountCents: 16100 })
    const decisions: Decision[] = [dropDecision(one.id, 'refunded')]
    expect(autoTransferOutcomes([one], decisions).size).toBe(0)
  })
})
