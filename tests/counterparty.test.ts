import { describe, expect, it } from 'vitest'

import type { Txn } from '../src/core/model/types'
import {
  buildTransferCards,
  defaultPlan,
  impactOf,
  netAmountOf,
  netTxnOf,
  rowFlows,
  type TransferCard,
} from '../src/core/review/counterparty'

/** 只填本模块真正读的字段，其余给稳定默认值 */
function makeTxn(patch: Partial<Txn> & { id: string }): Txn {
  const occurredAt = patch.occurredAt ?? '2026-03-01T09:00:00+08:00'
  return {
    batchId: 'b1',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: `fp-${patch.id}`,
    dedupKey: '',
    occurredAt,
    date: occurredAt.slice(0, 10),
    amountCents: 0,
    direction: 'out',
    flowType: 'transfer',
    merchant: '',
    merchantKey: '',
    tags: [],
    ...patch,
  }
}

function cardOf(cards: readonly TransferCard[], name: string): TransferCard {
  const card = cards.find((item) => item.name === name)
  if (card === undefined) throw new Error(`没有这张卡：${name}`)
  return card
}

describe('buildTransferCards', () => {
  it('把个人往来分成账户、红包、收款码、各对方与长尾', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 't1',
        merchant: '',
        merchantKey: '',
        tradeType: '零钱提现',
        description: '零钱提现',
        direction: 'out',
        amountCents: 500_000,
      }),
      makeTxn({
        id: 't2',
        merchant: '张三',
        merchantKey: '张三',
        tradeType: '微信红包（单发）',
        direction: 'out',
        amountCents: 20_000,
      }),
      makeTxn({
        id: 't3',
        merchant: '收款码',
        merchantKey: '收款码',
        tradeType: '二维码收款',
        direction: 'in',
        amountCents: 300_000,
      }),
      makeTxn({
        id: 't4',
        merchant: '阿岚',
        merchantKey: '阿岚',
        tradeType: '转账',
        direction: 'in',
        amountCents: 500_000,
      }),
      makeTxn({
        id: 't5',
        merchant: '阿岚',
        merchantKey: '阿岚',
        tradeType: '转账',
        direction: 'in',
        amountCents: 500_000,
      }),
      makeTxn({
        id: 't6',
        merchant: '路人甲',
        merchantKey: '路人甲',
        tradeType: '转账',
        direction: 'out',
        amountCents: 1_500,
      }),
    ])

    expect(cards.map((card) => card.kind)).toEqual([
      'account',
      'redpacket',
      'collect',
      'person',
      'longtail',
    ])
    expect(cardOf(cards, '阿岚').rows.map((row) => row.txnId)).toEqual(['t4', 't5'])
    expect(cardOf(cards, '阿岚').inCents).toBe(1_000_000)
    // 单笔 ¥15 的陌生对方并进长尾，不单独占一张卡
    expect(cards.at(-1)?.rows.map((row) => row.txnId)).toEqual(['t6'])
  })

  it('押金与退款这类本金行单独计数，不算进收支', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 'h1',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '3 月房租',
        direction: 'out',
        amountCents: 840_000,
      }),
      makeTxn({
        id: 'h2',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '押金',
        direction: 'out',
        amountCents: 100_000,
      }),
      makeTxn({
        id: 'h3',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '退押金',
        direction: 'in',
        amountCents: 625_000,
      }),
    ])

    const card = cardOf(cards, '李姐')
    expect(card.outCents).toBe(840_000)
    expect(card.inCents).toBe(0)
    expect(card.principalCents).toBe(725_000)
  })
})

describe('建议口径', () => {
  it('房东不按净额，押金默认不计', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 'h1',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '房租',
        direction: 'out',
        amountCents: 840_000,
      }),
      makeTxn({
        id: 'h2',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '押金',
        direction: 'out',
        amountCents: 100_000,
      }),
    ])

    const card = cardOf(cards, '李姐')
    expect(card.reason).toBe('landlord')
    expect(card.advice).toBe('expense')
    expect(defaultPlan(card)).toEqual({ flow: 'expense', net: false, excludePrincipal: true })
  })

  it('家人默认按净额，方向取大的一边', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 'f1',
        merchant: '老妈',
        merchantKey: '老妈',
        tradeType: '转账',
        direction: 'out',
        amountCents: 600_000,
      }),
      makeTxn({
        id: 'f2',
        merchant: '老妈',
        merchantKey: '老妈',
        tradeType: '转账',
        direction: 'in',
        amountCents: 539_200,
      }),
    ])

    const card = cardOf(cards, '老妈')
    expect(card.reason).toBe('family')
    expect(card.advice).toBe('expense')
    expect(defaultPlan(card)).toEqual({ flow: 'expense', net: true, excludePrincipal: false })
  })

  it('两边差不多平进平出，建议按往来', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 'p1',
        merchant: '小玉',
        merchantKey: '小玉',
        tradeType: '转账',
        direction: 'out',
        amountCents: 50_000,
      }),
      makeTxn({
        id: 'p2',
        merchant: '小玉',
        merchantKey: '小玉',
        tradeType: '转账',
        direction: 'in',
        amountCents: 50_000,
      }),
    ])

    expect(cardOf(cards, '小玉').advice).toBe('transfer')
  })

  it('红包按方向，收款码按收入', () => {
    const cards = buildTransferCards([
      makeTxn({
        id: 'r1',
        merchant: '张三',
        merchantKey: '张三',
        tradeType: '微信红包',
        direction: 'out',
        amountCents: 20_000,
      }),
      makeTxn({
        id: 'r2',
        merchant: '李四',
        merchantKey: '李四',
        tradeType: '微信红包',
        direction: 'in',
        amountCents: 14_778,
      }),
      makeTxn({
        id: 'c1',
        merchant: '王五',
        merchantKey: '王五',
        tradeType: '二维码收款',
        direction: 'in',
        amountCents: 300_000,
      }),
    ])

    expect(cards.find((card) => card.kind === 'redpacket')).toMatchObject({
      name: '',
      advice: 'both',
      reason: 'redpacket',
    })
    expect(cards.find((card) => card.kind === 'redpacket')?.rows.map((row) => row.txnId)).toEqual([
      'r1',
      'r2',
    ])
    expect(cards.find((card) => card.kind === 'collect')).toMatchObject({
      advice: 'income',
      reason: 'collect',
    })
  })

  it('红包只有一边时建议落到那一边，不能给一个按不下去的「按方向」', () => {
    const sent = buildTransferCards([
      makeTxn({
        id: 's1',
        merchant: '张三',
        merchantKey: '张三',
        tradeType: '微信红包',
        direction: 'out',
        amountCents: 2_000,
      }),
    ])
    const got = buildTransferCards([
      makeTxn({
        id: 'g1',
        merchant: '李四',
        merchantKey: '李四',
        tradeType: '微信红包',
        direction: 'in',
        amountCents: 1_478,
      }),
    ])

    expect(sent[0]!.advice).toBe('expense')
    expect(got[0]!.advice).toBe('income')
    // 单边的组没有「只记净额」这条路：差不出两边来
    expect(defaultPlan(sent[0]!).net).toBe(false)
  })
})

describe('impactOf', () => {
  const card = buildTransferCards([
    makeTxn({
      id: 'k1',
      merchant: '老K',
      merchantKey: '老K',
      tradeType: '转账',
      direction: 'out',
      amountCents: 3_479_206,
    }),
    makeTxn({
      id: 'k2',
      merchant: '老K',
      merchantKey: '老K',
      tradeType: '转账',
      direction: 'in',
      amountCents: 3_196_369,
    }),
  ])[0]!

  it('支出不按净额：只记支出侧，收入侧转往来', () => {
    expect(impactOf(card, { flow: 'expense', net: false, excludePrincipal: false })).toEqual({
      expenseCents: 3_479_206,
      incomeCents: 0,
      skipCents: 3_196_369,
      skipCount: 1,
      conflict: null,
      /** 净额模式下会新生成一条净额账 */
      netCents: 0,
      netCount: 0,
    })
  })

  it('支出按净额：只记差额，明细全部不计', () => {
    const impact = impactOf(card, { flow: 'expense', net: true, excludePrincipal: false })
    expect(impact.expenseCents).toBe(282_837)
    expect(impact.incomeCents).toBe(0)
    expect(impact.skipCents).toBe(6_675_575 - 282_837)
    expect(impact.skipCount).toBe(2)
    expect(impact.netCents).toBe(282_837)
    expect(impact.netCount).toBe(2)
  })

  it('按方向：两边都记', () => {
    expect(impactOf(card, { flow: 'both', net: false, excludePrincipal: false })).toMatchObject({
      expenseCents: 3_479_206,
      incomeCents: 3_196_369,
      skipCents: 0,
      skipCount: 0,
    })
  })

  it('选了收入但净额是流出：报冲突、不写账', () => {
    const impact = impactOf(card, { flow: 'income', net: true, excludePrincipal: false })
    expect(impact.incomeCents).toBe(0)
    expect(impact.conflict).toBe('net-out')
  })

  it('押金排除后支出只算房租水电', () => {
    const rent = buildTransferCards([
      makeTxn({
        id: 'r1',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '房租',
        direction: 'out',
        amountCents: 852_700,
      }),
      makeTxn({
        id: 'r2',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '押金',
        direction: 'out',
        amountCents: 100_000,
      }),
    ])[0]!

    const impact = impactOf(rent, { flow: 'expense', net: false, excludePrincipal: true })
    expect(impact.expenseCents).toBe(852_700)
    expect(impact.skipCents).toBe(100_000)
  })
})

describe('rowFlows', () => {
  const card = buildTransferCards([
    makeTxn({
      id: 'k1',
      merchant: '老K',
      merchantKey: '老K',
      tradeType: '转账',
      direction: 'out',
      amountCents: 3_479_206,
    }),
    makeTxn({
      id: 'k2',
      merchant: '老K',
      merchantKey: '老K',
      tradeType: '转账',
      direction: 'in',
      amountCents: 3_196_369,
    }),
  ])[0]!

  it('不按净额：支出侧记账、收入侧往来', () => {
    expect([...rowFlows(card, { flow: 'expense', net: false, excludePrincipal: false })]).toEqual([
      ['k1', 'expense'],
      ['k2', 'transfer'],
    ])
  })

  it('按净额：明细全部记往来，钱由净额账承载', () => {
    expect([...rowFlows(card, { flow: 'expense', net: true, excludePrincipal: false })]).toEqual([
      ['k1', 'transfer'],
      ['k2', 'transfer'],
    ])
  })

  it('按方向：出记支出、入记收入', () => {
    expect([...rowFlows(card, { flow: 'both', net: false, excludePrincipal: false })]).toEqual([
      ['k1', 'expense'],
      ['k2', 'income'],
    ])
  })
})

describe('netTxnOf', () => {
  const card = buildTransferCards([
    makeTxn({
      id: 'k1',
      merchant: '老K',
      merchantKey: '老K',
      occurredAt: '2026-03-01T09:00:00+08:00',
      tradeType: '转账',
      direction: 'out',
      amountCents: 3_479_206,
    }),
    makeTxn({
      id: 'k2',
      merchant: '老K',
      merchantKey: '老K',
      occurredAt: '2026-03-08T19:00:00+08:00',
      tradeType: '转账',
      direction: 'in',
      amountCents: 3_196_369,
    }),
  ])[0]!

  it('净额账是一条真实的待入库交易：金额等于差额、结算日取最晚一笔', () => {
    const txn = netTxnOf(card, { flow: 'expense', net: true, excludePrincipal: false }, {
      batchId: 'b1',
      source: 'wechat',
      merchant: '老K',
      tag: '往来净额',
      note: '与老K往来净额',
      carrier: { sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 } },
    })

    expect(txn).toMatchObject({
      id: 'net:b1:老K',
      amountCents: 282_837,
      direction: 'out',
      flowType: 'expense',
      merchant: '老K',
      occurredAt: '2026-03-08T19:00:00+08:00',
      date: '2026-03-08',
      tags: ['往来净额'],
      dedupKey: '',
    })
    expect(txn?.sourceRef.rowNo).toBe(2)
  })

  it('不按净额就没有这条账', () => {
    expect(
      netTxnOf(card, { flow: 'expense', net: false, excludePrincipal: false }, {
        batchId: 'b1',
        source: 'wechat',
        merchant: '老K',
        tag: '往来净额',
        note: '',
      }),
    ).toBeNull()
  })
})

describe('netAmountOf', () => {
  const card = buildTransferCards([
    makeTxn({
      id: 'k1',
      merchant: '老K',
      merchantKey: '老K',
      occurredAt: '2026-03-01T09:00:00+08:00',
      tradeType: '转账',
      direction: 'out',
      amountCents: 3_479_206,
    }),
    makeTxn({
      id: 'k2',
      merchant: '老K',
      merchantKey: '老K',
      occurredAt: '2026-03-08T19:00:00+08:00',
      tradeType: '转账',
      direction: 'in',
      amountCents: 3_196_369,
    }),
  ])[0]!

  it('净额给出金额、方向与结算日', () => {
    expect(netAmountOf(card, { flow: 'expense', net: true, excludePrincipal: false })).toEqual({
      flowType: 'expense',
      cents: 282_837,
      occurredAt: '2026-03-08T19:00:00+08:00',
      count: 2,
      grossOutCents: 3_479_206,
      grossInCents: 3_196_369,
    })
  })

  it('不按净额时没有净额账', () => {
    expect(netAmountOf(card, { flow: 'expense', net: false, excludePrincipal: false })).toBeNull()
  })
})
