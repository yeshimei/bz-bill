/**
 * 净支出口径（tests/net-expense.test.ts）。
 *
 * 退款大于支出的月份净额是负的：必须如实说成「退回来」，不能取绝对值
 * 写成「花了」。分析页 / 月报 / AI 摘要 / 首页共用同一个判定与措辞。
 */

import { describe, expect, it } from 'vitest'

import { netExpenseOf } from '../src/core/insight/net-expense'

describe('netExpenseOf', () => {
  it('正净额说成「花了」，金额不带负号', () => {
    const net = netExpenseOf(166_000)

    expect(net.isRefundMonth).toBe(false)
    expect(net.netCents).toBe(166_000)
    expect(net.amount).toBe('1660.00')
    expect(net.text).toBe('花了 1660.00')
  })

  it('负净额是净退款：说成「退回来」，金额取绝对值但不冒充支出', () => {
    const net = netExpenseOf(-3_000)

    expect(net.isRefundMonth).toBe(true)
    expect(net.netCents).toBe(-3_000)
    expect(net.amount).toBe('30.00')
    expect(net.text).toBe('退回来 30.00')
    expect(net.text).not.toContain('-')
  })

  it('0 按支出口径显示 0.00，不标成退款月', () => {
    const net = netExpenseOf(0)

    expect(net.isRefundMonth).toBe(false)
    expect(net.amount).toBe('0.00')
    expect(net.text).toBe('花了 0.00')
  })

  it('可注入金额格式化：UI 用千分位，核心导出用纯两位小数', () => {
    const net = netExpenseOf(-123_456, (abs) =>
      (abs / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 }),
    )

    expect(net.isRefundMonth).toBe(true)
    expect(net.text).toBe('退回来 1,234.56')
  })
})
