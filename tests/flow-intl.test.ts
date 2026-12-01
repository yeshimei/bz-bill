/**
 * 英文对账单的状态词：Refunded / Void / Declined 必须和中文关键词同样生效。
 * 方向词已在 ingest 层收敛成 `收入`/`支出`，这里只测状态判定。
 */

import { describe, expect, it } from 'vitest'

import { isRefundedStatus, resolveFlowType } from '../src/core/normalize/flow'

describe('resolveFlowType · 英文状态', () => {
  it('支出 + Refunded → expense + refunded（整笔该删）', () => {
    expect(resolveFlowType('支出', 'Refunded')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
  })

  it('收入 + Refunded → refund（钱退回来了，保留冲销）', () => {
    expect(resolveFlowType('收入', 'Refunded')).toEqual({ flowType: 'refund' })
  })

  it('支出 + Declined → invalid', () => {
    expect(resolveFlowType('支出', 'Declined')).toEqual({
      flowType: 'expense',
      dropReason: 'invalid',
    })
  })

  it('支出 + Failed → invalid', () => {
    expect(resolveFlowType('支出', 'Failed')).toEqual({
      flowType: 'expense',
      dropReason: 'invalid',
    })
  })

  it('支出 + Void → closed', () => {
    expect(resolveFlowType('支出', 'Void')).toEqual({ flowType: 'expense', dropReason: 'closed' })
  })

  it('支出 + Cancelled → closed', () => {
    expect(resolveFlowType('支出', 'Cancelled')).toEqual({
      flowType: 'expense',
      dropReason: 'closed',
    })
  })

  it('Pending 不判死，保持原方向', () => {
    expect(resolveFlowType('支出', 'Pending')).toEqual({ flowType: 'expense' })
  })

  it('Returned 视为退款', () => {
    expect(resolveFlowType('支出', 'Returned')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
  })

  it('中文既有行为不变', () => {
    expect(resolveFlowType('支出', '已全额退款')).toEqual({
      flowType: 'expense',
      dropReason: 'refunded',
    })
    expect(resolveFlowType('收入', '退款成功')).toEqual({ flowType: 'refund' })
    expect(resolveFlowType('支出', '交易关闭')).toEqual({
      flowType: 'expense',
      dropReason: 'closed',
    })
  })
})

describe('isRefundedStatus', () => {
  it('英文退款状态', () => {
    expect(isRefundedStatus('Refunded')).toBe(true)
    expect(isRefundedStatus('Reversed')).toBe(true)
    expect(isRefundedStatus('Posted')).toBe(false)
  })
})
