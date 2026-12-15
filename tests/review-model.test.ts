/**
 * 明细行文字的测试。
 *
 * 这一层的价值全在「用户能不能一眼看出这笔是什么」，
 * 所以断言都写成人能读的句子，而不是字段比对。
 */

import { describe, expect, it } from 'vitest'

import { isRefundLine, lineModel } from '../src/ui/review-model'
import type { Decision, Rule, Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'b1',
    occurredAt: '2025-12-31T09:03:00+08:00',
    date: '2025-12-31',
    amountCents: 3999,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    categoryId: 'cat_shopping',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP22251222161003467270280',
    fingerprint: 'fp1',
    dedupKey: 'dd1',
    ...overrides,
  }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    txnId: 'txn_1',
    action: 'accept',
    confidence: 0.82,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...overrides,
  }
}

const base = {
  before: decision(),
  ownerName: '拼多多平台商户',
  categoryLabel: '购物',
  rules: [] as Rule[],
}

describe('isRefundLine', () => {
  it('「部分退款(¥37.52)」算退款行', () => {
    expect(isRefundLine(txn({ sourceStatus: '部分退款(¥37.52)' }))).toBe(true)
  })

  it('「已全额退款」算退款行（中间插了「全额」，不能拿 includes 判）', () => {
    expect(isRefundLine(txn({ sourceStatus: '已全额退款' }))).toBe(true)
  })

  it('「交易成功」不算', () => {
    expect(isRefundLine(txn({ sourceStatus: '交易成功' }))).toBe(false)
  })
})

describe('lineModel · 标题优先级', () => {
  it('退款行 → 标题直接是平台状态', () => {
    const line = lineModel({
      ...base,
      txn: txn({ sourceStatus: '部分退款(¥37.52)' }),
      decision: decision(),
    })

    expect(line.title).toBe('部分退款(¥37.52)')
    expect(line.isWarn).toBe(true)
  })

  it('商户名跟卡头不一样 → 标题写商户名（卡里混了别家要看得见）', () => {
    const line = lineModel({
      ...base,
      txn: txn({ merchant: '天豪便利店', sourceStatus: '交易成功' }),
      decision: decision(),
    })

    expect(line.title).toBe('天豪便利店')
  })

  it('商户名跟卡头一样、有分类 → 写分类名（比订单尾号好认）', () => {
    const line = lineModel({
      ...base,
      txn: txn({ sourceStatus: '交易成功' }),
      decision: decision(),
    })

    expect(line.title).toBe('购物')
  })

  it('没有分类、有订单号 → 退回末四位', () => {
    const line = lineModel({
      ...base,
      txn: txn({ sourceStatus: '交易成功' }),
      decision: decision(),
      categoryLabel: '',
    })

    expect(line.title).toBe('订单 0280')
  })

  it('往来行没有分类 → 写「转账 · 日期」，不再甩订单尾号', () => {
    const line = lineModel({
      ...base,
      txn: txn({
        sourceStatus: '交易成功',
        flowType: 'transfer',
        merchant: '出门记得带雨伞',
        occurredAt: '2026-10-13T09:12:00+08:00',
      }),
      decision: decision(),
      categoryLabel: '',
      ownerName: '出门记得带雨伞',
    })

    expect(line.title).toBe('转账 · 10-13')
  })

  it('没有订单号但状态是「到账」→ 写状态', () => {
    const line = lineModel({
      ...base,
      txn: txn({ externalId: null, sourceStatus: '已到账' }),
      decision: decision(),
    })

    expect(line.title).toBe('已到账')
  })

  it('什么线索都没有 → 退回分类名', () => {
    const line = lineModel({
      ...base,
      txn: txn({ externalId: null, sourceStatus: '交易成功' }),
      decision: decision(),
    })

    expect(line.title).toBe('购物')
  })

  it('连分类都没有 → 一个破折号，不留空', () => {
    const line = lineModel({
      ...base,
      txn: txn({ externalId: null, sourceStatus: '交易成功' }),
      decision: decision(),
      categoryLabel: '',
    })

    expect(line.title).toBe('—')
  })
})

describe('lineModel · 副标题', () => {
  it('有支付方式就写支付方式', () => {
    const line = lineModel({
      ...base,
      txn: txn({ payMethod: '农业银行储蓄卡(0474)', tradeType: '扫二维码付款' }),
      decision: decision(),
    })

    expect(line.sub).toBe('农业银行储蓄卡(0474)')
  })

  it('没有支付方式就退到交易类型', () => {
    const line = lineModel({
      ...base,
      txn: txn({ payMethod: undefined, tradeType: '扫二维码付款' }),
      decision: decision(),
    })

    expect(line.sub).toBe('扫二维码付款')
  })

  it('交易类型是「其他」等于没说，留空', () => {
    const line = lineModel({
      ...base,
      txn: txn({ payMethod: undefined, tradeType: '其他' }),
      decision: decision(),
    })

    expect(line.sub).toBe('')
  })

  it('组合支付带「金额未拆」标记，单渠道不带', () => {
    const combo = lineModel({
      ...base,
      txn: txn({ payMethod: '花呗&红包' }),
      decision: decision(),
    })
    expect(combo.sub).toBe('花呗&红包 · 金额未拆')

    const single = lineModel({
      ...base,
      txn: txn({ payMethod: '花呗' }),
      decision: decision(),
    })
    expect(single.sub).toBe('花呗')
  })
})

describe('lineModel · 日期与金额', () => {
  it('日期是「月-日 时:分」', () => {
    const line = lineModel({ ...base, txn: txn(), decision: decision() })
    expect(line.dateText).toBe('12-31 09:03')
  })

  it('退款金额带加号，并标成收入', () => {
    const line = lineModel({
      ...base,
      txn: txn({ flowType: 'refund', direction: 'in', amountCents: 3752 }),
      decision: decision(),
    })

    expect(line.amountText.startsWith('+')).toBe(true)
    expect(line.isIncome).toBe(true)
  })

  it('支出金额不带加号', () => {
    const line = lineModel({ ...base, txn: txn(), decision: decision() })
    expect(line.amountText.startsWith('+')).toBe(false)
  })

  it('外币行按原币 + 币种代码显示，不冒充人民币', () => {
    const line = lineModel({
      ...base,
      txn: txn({ amountCents: 5000, currency: 'USD', originalAmountCents: 5000 }),
      decision: decision(),
    })

    expect(line.amountText).toBe('-USD 50.00')
  })
})

describe('lineModel · 分类被手改', () => {
  it('当前分类与规则重算一致 → 不标偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '拼多多平台商户' },
        action: 'categorize',
        categoryId: 'cat_shopping',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    const line = lineModel({
      ...base,
      txn: txn({ categoryId: 'cat_shopping' }),
      decision: decision(),
      rules,
    })

    expect(line.categoryChanged).toBe(false)
  })

  it('当前分类被手改成别的 → 标偏离', () => {
    const rules: Rule[] = [
      {
        id: 'r1',
        scope: { type: 'merchant', value: '拼多多平台商户' },
        action: 'categorize',
        categoryId: 'cat_shopping',
        enabled: true,
        origin: 'user',
        hitCount: 0,
        priority: 0,
      },
    ]
    const line = lineModel({
      ...base,
      txn: txn({ categoryId: 'cat_food' }),
      decision: decision(),
      rules,
    })

    expect(line.categoryChanged).toBe(true)
  })
})
