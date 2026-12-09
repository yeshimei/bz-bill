/**
 * 微信成对退款（P0-2）。
 *
 * 真实账单里一笔全额退款会导出两行：支出行（`当前状态 = 已全额退款`）
 * 和退款行（`收/支 = 收入`）。旧逻辑删支出、留退款，净支出被扣两次——
 * 真实样本 62 笔里差了 181.77 元。
 */

import { describe, expect, it } from 'vitest'

import { importRecords } from '../src/core/pipeline'
import { MemoryRepo } from '../src/core/store/memory-repo'

import type { RawRecord } from '../src/core/model/types'

function raw(rowNo: number, fields: Record<string, string>): RawRecord {
  return { batchId: 'batch', rowNo, fields, rawText: '' }
}

function wechatRow(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    交易时间: '2026-11-10 12:00:00',
    交易类型: '商户消费',
    交易对方: '拼多多',
    商品: '纸巾',
    '收/支': '支出',
    '金额(元)': '50.00',
    支付方式: '零钱',
    当前状态: '已全额退款',
    交易单号: '1001',
    商户单号: '',
    备注: '',
    ...overrides,
  }
}

async function run(records: RawRecord[]) {
  const repo = new MemoryRepo()
  return importRecords(
    { source: 'wechat', fileName: '微信支付账单.csv', records },
    repo,
    { parsers: [] },
  )
}

describe('成对退款', () => {
  it('支出行与退款行同时存在时，支出行不删', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易类型: '拼多多平台商户-退款',
          '收/支': '收入',
          交易单号: '1002',
        }),
      ),
    ])

    expect(result.txns.map((txn) => txn.flowType).sort()).toEqual(['expense', 'refund'])

    const expense = result.txns.find((txn) => txn.flowType === 'expense')
    const refund = result.txns.find((txn) => txn.flowType === 'refund')
    expect(refund).toBeDefined()

    const expenseDecision = result.decisions.find((decision) => decision.txnId === expense?.id)
    const refundDecision = result.decisions.find((decision) => decision.txnId === refund?.id)

    expect(expenseDecision?.action).toBe('accept')
    expect(expenseDecision?.dropReason).toBeUndefined()
    expect(refundDecision?.action).toBe('accept')

    // 两行都进账，净额为 0
    const net =
      result.txns.reduce(
        (sum, txn) => sum + (txn.flowType === 'expense' ? txn.amountCents : 0),
        0,
      ) -
      result.txns.reduce(
        (sum, txn) => sum + (txn.flowType === 'refund' ? txn.amountCents : 0),
        0,
      )
    expect(net).toBe(0)
  })

  it('一笔退款只能救一笔同额支出，不能把两笔都留下', async () => {
    const result = await run([
      raw(1, wechatRow({ 交易时间: '2026-11-10 12:00:00', 交易单号: '2001' })),
      raw(2, wechatRow({ 交易时间: '2026-11-10 12:05:00', 交易单号: '2002' })),
      raw(
        3,
        wechatRow({
          交易时间: '2026-11-10 13:00:00',
          交易类型: '拼多多平台商户-退款',
          '收/支': '收入',
          交易单号: '2003',
        }),
      ),
    ])

    const expenseIds = new Set(
      result.txns.filter((txn) => txn.flowType === 'expense').map((txn) => txn.id),
    )
    const refundIds = new Set(
      result.txns.filter((txn) => txn.flowType === 'refund').map((txn) => txn.id),
    )
    const acceptedExpenses = result.decisions.filter(
      (decision) => expenseIds.has(decision.txnId) && decision.action === 'accept',
    )
    const droppedExpenses = result.decisions.filter(
      (decision) => expenseIds.has(decision.txnId) && decision.action === 'drop',
    )
    const acceptedRefunds = result.decisions.filter(
      (decision) => refundIds.has(decision.txnId) && decision.action === 'accept',
    )

    expect(acceptedExpenses).toHaveLength(1)
    expect(droppedExpenses).toHaveLength(1)
    expect(droppedExpenses[0]?.dropReason).toBe('refunded')
    expect(acceptedRefunds).toHaveLength(1)

    // 一笔支出 + 一笔退款，净额为 0；两笔支出都留下会变成 -50。
    const acceptedIds = new Set(
      result.decisions
        .filter((decision) => decision.action === 'accept')
        .map((decision) => decision.txnId),
    )
    const acceptedTxns = result.txns.filter((txn) => acceptedIds.has(txn.id))
    const net =
      acceptedTxns.reduce(
        (sum, txn) => sum + (txn.flowType === 'expense' ? txn.amountCents : 0),
        0,
      ) -
      acceptedTxns.reduce(
        (sum, txn) => sum + (txn.flowType === 'refund' ? txn.amountCents : 0),
        0,
      )
    expect(net).toBe(0)
  })

  it('只有支出行、没有退款行时仍然删掉（单边数据不变）', async () => {
    const result = await run([raw(1, wechatRow())])
    const expense = result.txns[0]
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('drop')
    expect(decision?.dropReason).toBe('refunded')
  })

  it('退款行的商户名写在支出商品里：高德顺风车也救得回父行', async () => {
    const result = await run([
      raw(
        1,
        wechatRow({
          交易时间: '2025-06-13 09:20:00',
          交易对方: '高德打车',
          商品: '高德顺风车订单',
          '金额(元)': '19.49',
          当前状态: '已全额退款',
          交易单号: '4101',
        }),
      ),
      raw(
        2,
        wechatRow({
          交易时间: '2025-06-13 21:30:00',
          交易类型: '高德顺风车-退款',
          交易对方: '高德顺风车',
          商品: '高德顺风车',
          '收/支': '收入',
          '金额(元)': '19.49',
          当前状态: '已全额退款',
          交易单号: '4102',
        }),
      ),
    ])

    const expense = result.txns.find((txn) => txn.flowType === 'expense')
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('accept')
    expect(decision?.dropReason).toBeUndefined()
  })

  // 真实微信账单 2025-05：100 元的支出有三笔（两笔已全额退款、一笔部分退款），
  // 整额退款也只有两笔。部分退款那笔只能接自己 14.62 的退款，不能先占掉整额伙伴。
  it('状态写明部分退款的支出不吃整额退款：三笔 100 元各自对号', async () => {
    const result = await run([
      raw(
        1,
        wechatRow({
          交易时间: '2025-05-13 10:00:00',
          交易对方: '京东',
          商品: '京东-订单编号315227340743',
          '金额(元)': '100.00',
          当前状态: '已全额退款',
          交易单号: '5101',
        }),
      ),
      raw(
        2,
        wechatRow({
          交易时间: '2025-05-15 10:00:00',
          交易类型: '京东商城平台商户-退款',
          交易对方: '京东商城平台商户',
          商品: '京东商城平台商户',
          '收/支': '收入',
          '金额(元)': '100.00',
          当前状态: '已全额退款',
          交易单号: '5102',
        }),
      ),
      raw(
        3,
        wechatRow({
          交易时间: '2025-05-16 10:00:00',
          交易对方: '京东',
          商品: '京东-饭卡316007858917',
          '金额(元)': '100.00',
          当前状态: '已退款(¥14.62)',
          交易单号: '5103',
        }),
      ),
      raw(
        4,
        wechatRow({
          交易时间: '2025-05-17 10:00:00',
          交易类型: '京东商城平台商户-退款',
          交易对方: '京东商城平台商户',
          商品: '京东商城平台商户',
          '收/支': '收入',
          '金额(元)': '14.62',
          当前状态: '已全额退款',
          交易单号: '5104',
        }),
      ),
      raw(
        5,
        wechatRow({
          交易时间: '2025-05-18 10:00:00',
          交易对方: '京东',
          商品: '京东-饭卡316244864899',
          '金额(元)': '100.00',
          当前状态: '已全额退款',
          交易单号: '5105',
        }),
      ),
      raw(
        6,
        wechatRow({
          交易时间: '2025-05-28 10:00:00',
          交易类型: '京东商城平台商户-退款',
          交易对方: '京东商城平台商户',
          商品: '京东商城平台商户',
          '收/支': '收入',
          '金额(元)': '100.00',
          当前状态: '已全额退款',
          交易单号: '5106',
        }),
      ),
    ])

    const expenses = result.txns.filter((txn) => txn.flowType === 'expense')
    expect(expenses).toHaveLength(3)
    for (const expense of expenses) {
      const decision = result.decisions.find((item) => item.txnId === expense.id)
      expect(decision?.action).toBe('accept')
      expect(decision?.dropReason).toBeUndefined()
    }
    // 三笔退款也都在账上，净支出 = 100.00 - 14.62
    expect(result.stats.drop).toBe(0)
  })

  it('同商户不同金额不配对', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易类型: '拼多多平台商户-退款',
          '收/支': '收入',
          '金额(元)': '30.00',
          交易单号: '1003',
        }),
      ),
    ])
    const expense = result.txns.find((txn) => txn.flowType === 'expense')
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('drop')
    expect(decision?.dropReason).toBe('refunded')
  })

  it('不同商户不配对', async () => {
    const result = await run([
      raw(1, wechatRow()),
      raw(
        2,
        wechatRow({
          交易对方: '淘宝',
          '收/支': '收入',
          交易类型: '淘宝退款',
          交易单号: '1004',
        }),
      ),
    ])
    const expense = result.txns.find((txn) => txn.merchant === '拼多多')
    const decision = result.decisions.find((item) => item.txnId === expense?.id)
    expect(decision?.action).toBe('drop')
  })
})
