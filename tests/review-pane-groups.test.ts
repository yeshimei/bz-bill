/**
 * 审核页「一档拆成卡片」的测试。
 *
 * 最重要的一条在最后那个 describe：词典命中、置信度 0.82 的商户
 * 也必须聚成一张卡。真实账单里这种商户占黄档大多数，不聚合它们，
 * 用户就得为同一个拼多多滑 76 次——那正是他要摆脱的「翻很久」。
 */

import { describe, expect, it } from 'vitest'

import type { ConflictPair } from '../src/core/review/conflict'
import {
  fixedTierLookup,
  groupPane,
  nextPendingGroupKey,
  nextPendingPane,
  pendingGroups,
  pendingOf,
  totalOf,
} from '../src/core/review/pane-groups'
import type { Decision, Txn } from '../src/core/model/types'
import type { PaneGroup, PaneKey } from '../src/core/review/pane-groups'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'b1',
    occurredAt: '2025-12-16T12:30:00+08:00',
    date: '2025-12-16',
    amountCents: 3999,
    direction: 'out',
    flowType: 'expense',
    merchant: '拼多多平台商户',
    merchantKey: '拼多多平台商户',
    categoryId: 'cat_shopping',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 2 },
    externalId: 'XP1',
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

describe('groupPane · 黄档按商户聚合', () => {
  it('同一个商户的两笔 → 一张卡，两笔都在里面', () => {
    const txns = [txn({ id: 'a' }), txn({ id: 'b' })]
    const decisions = [decision({ txnId: 'a' }), decision({ txnId: 'b' })]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(2)
    expect(groups[0]!.txnIds).toEqual(['a', 'b'])
  })

  it('同一商户但一个是支出一个是退款 → 两张卡（钱的方向不同，不能一起删）', () => {
    const txns = [
      txn({ id: 'a', flowType: 'expense' }),
      txn({ id: 'b', flowType: 'refund', direction: 'in' }),
    ]
    const decisions = [decision({ txnId: 'a' }), decision({ txnId: 'b' })]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(2)
  })

  it('没有商户名的行归一张「未识别」卡：渲染笔数与这一档的计数对得上', () => {
    const txns = [
      txn({ id: 'a' }),
      txn({ id: 'b' }),
      txn({ id: 'c', merchant: '', merchantKey: '' }),
    ]
    const decisions = ['a', 'b', 'c'].map((id) =>
      decision({ txnId: id, confidence: 0.6 }),
    )

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups.reduce((count, group) => count + group.count, 0)).toBe(3)
    const unnamed = groups.find((group) => group.name === '')
    expect(unnamed?.txnIds).toEqual(['c'])
  })

  it('两笔空商户归同一张卡，不各占一张', () => {
    const txns = [
      txn({ id: 'a', merchant: '', merchantKey: '' }),
      txn({ id: 'b', merchant: '', merchantKey: '' }),
    ]
    const decisions = ['a', 'b'].map((id) => decision({ txnId: id }))

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(2)
  })

  it('支出和退款分开数：一张卡里两种都有时各算各的', () => {
    const txns = [
      txn({ id: 'a', flowType: 'expense', amountCents: 1000 }),
      txn({ id: 'b', flowType: 'expense', amountCents: 2000 }),
      txn({ id: 'c', flowType: 'refund', direction: 'in', amountCents: 500 }),
    ]
    const decisions = [
      decision({ txnId: 'a' }),
      decision({ txnId: 'b' }),
      decision({ txnId: 'c' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })
    const allSums = groups.flatMap((group) => group.sums)
    const out = allSums.find((sum) => sum.kind === 'out')
    const refund = allSums.find((sum) => sum.kind === 'refund')

    expect(out?.count).toBe(2)
    expect(out?.cents).toBe(3000)
    expect(refund?.count).toBe(1)
    expect(refund?.cents).toBe(500)
  })

  it('笔数多的卡排在前面', () => {
    const txns = [
      txn({ id: 'a1', merchant: '小店', merchantKey: '小店' }),
      txn({ id: 'b1', merchant: '大店', merchantKey: '大店' }),
      txn({ id: 'b2', merchant: '大店', merchantKey: '大店' }),
      txn({ id: 'b3', merchant: '大店', merchantKey: '大店' }),
    ]
    const decisions = ['a1', 'b1', 'b2', 'b3'].map((id) => decision({ txnId: id }))

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups.map((group) => group.name)).toEqual(['大店', '小店'])
  })

  it('词典命中（0.82、有分类、不是 merchant_unknown）的商户照样聚成一张卡', () => {
    const txns = [
      txn({ id: 'a' }),
      txn({ id: 'b' }),
      txn({ id: 'c' }),
    ]
    const decisions = [
      decision({ txnId: 'a', confidence: 0.82, issueGroup: undefined }),
      decision({ txnId: 'b', confidence: 0.82, issueGroup: undefined }),
      decision({ txnId: 'c', confidence: 0.82, issueGroup: undefined }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(3)
  })

  it('只收本档的行：橙档的账不会混进黄档卡片', () => {
    const txns = [txn({ id: 'a' }), txn({ id: 'b', flowType: 'transfer' })]
    const decisions = [
      decision({ txnId: 'a' }),
      decision({ txnId: 'b', action: 'drop', dropReason: 'transfer' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'yellow' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.txnIds).toEqual(['a'])
  })
})

describe('groupPane · 橙档按理由分组', () => {
  it('同一个删除理由的账聚成一张卡', () => {
    const txns = [
      txn({ id: 'a', flowType: 'transfer' }),
      txn({ id: 'b', flowType: 'transfer' }),
      txn({ id: 'c', flowType: 'refund' }),
    ]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'closed' }),
      decision({ txnId: 'b', action: 'drop', dropReason: 'closed' }),
      decision({ txnId: 'c', action: 'drop', dropReason: 'refunded' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups).toHaveLength(2)
    const closed = groups.find((group) => group.dropReason === 'closed')
    expect(closed?.count).toBe(2)
  })

  it('部分退款那组标成 risky（整笔删掉会让净支出少算）', () => {
    const txns = [txn({ id: 'a', flowType: 'expense' })]
    const decisions = [decision({ txnId: 'a', action: 'drop', dropReason: 'refunded' })]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups[0]!.risky).toBe(true)
  })

  it('用户把某笔改成「留」→ 组里删/留各数各的，那一笔仍留在橙档', () => {
    const txns = [
      txn({ id: 'a', flowType: 'transfer' }),
      txn({ id: 'b', flowType: 'transfer' }),
    ]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'b', action: 'accept', dropReason: 'transfer' }),
    ]
    // 进档时两笔都在橙档；改成 accept 之后实时算会变成黄档，那样就当场跳走了
    const tiers = new Map([
      ['a', 'orange' as const],
      ['b', 'orange' as const],
    ])

    const groups = groupPane({
      txns,
      decisions,
      pane: 'orange',
      tierOfRow: fixedTierLookup(tiers),
    })

    expect(groups[0]!.dropCount).toBe(1)
    expect(groups[0]!.keepCount).toBe(1)
  })

  it('整组确认过 → confirmed 为真', () => {
    const txns = [txn({ id: 'a', flowType: 'transfer' })]
    const decisions = [
      decision({ txnId: 'a', action: 'drop', dropReason: 'transfer', state: 'confirmed' }),
    ]

    expect(groupPane({ txns, decisions, pane: 'orange' })[0]!.confirmed).toBe(true)
  })
})

describe('groupPane · 橙档个人往来按对方拆卡', () => {
  it('同一个对方的多笔转账 → 一张转账卡，带建议与两边金额', () => {
    const txns = [
      txn({
        id: 'k1',
        merchant: '老K',
        merchantKey: '老K',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 3_479_206,
      }),
      txn({
        id: 'k2',
        merchant: '老K',
        merchantKey: '老K',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'in',
        amountCents: 3_196_369,
      }),
    ]
    const decisions = [
      decision({ txnId: 'k1', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'k2', action: 'drop', dropReason: 'transfer' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.transfer).toMatchObject({
      name: '老K',
      kind: 'person',
      outCents: 3_479_206,
      inCents: 3_196_369,
    })
    expect(groups[0]!.count).toBe(2)
    // 摘要由渲染层按「转出 / 转入 / 本金」重算，分组层不再产「支出」口径的数字
    expect(groups[0]!.sums).toEqual([])
  })

  it('不同对方各成一张卡，不再是一张「个人转账与红包」理由卡', () => {
    const txns = [
      txn({
        id: 'a1',
        merchant: '阿岚',
        merchantKey: '阿岚',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'in',
        amountCents: 2_124_074,
      }),
      txn({
        id: 'a2',
        merchant: '阿岚',
        merchantKey: '阿岚',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'in',
        amountCents: 2_124_074,
      }),
      txn({
        id: 'b1',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '房租',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 840_000,
      }),
      txn({
        id: 'b2',
        merchant: '李姐',
        merchantKey: '李姐',
        tradeType: '转账',
        note: '押金',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 100_000,
      }),
    ]
    const decisions = ['a1', 'a2', 'b1', 'b2'].map((id) =>
      decision({ txnId: id, action: 'drop', dropReason: 'transfer' }),
    )

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups.map((group) => group.transfer?.name).sort()).toEqual(['李姐', '阿岚'].sort())
    expect(groups.filter((group) => group.dropReason === 'transfer')).toHaveLength(0)
  })

  it('账户搬运并成一张账户卡，零钱通和理财不各占一张', () => {
    const txns = [
      txn({
        id: 'w1',
        merchant: '',
        merchantKey: '',
        tradeType: '零钱提现',
        description: '零钱提现',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 371_787,
      }),
      txn({
        id: 'w2',
        merchant: '理财通',
        merchantKey: '理财通',
        tradeType: '转入零钱通-来自零钱',
        description: '转入零钱通',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 3_934_036,
      }),
    ]
    const decisions = [
      decision({ txnId: 'w1', action: 'drop', dropReason: 'transfer' }),
      decision({ txnId: 'w2', action: 'drop', dropReason: 'wealth' }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.transfer?.kind).toBe('account')
    expect(groups[0]!.count).toBe(2)
  })

  it('单笔小额散人并进长尾卡，不各占一张', () => {
    const txns = [
      txn({
        id: 'x1',
        merchant: '路人甲',
        merchantKey: '路人甲',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'out',
        amountCents: 1_500,
      }),
      txn({
        id: 'x2',
        merchant: '路人乙',
        merchantKey: '路人乙',
        tradeType: '转账',
        flowType: 'transfer',
        direction: 'in',
        amountCents: 2_000,
      }),
    ]
    const decisions = ['x1', 'x2'].map((id) =>
      decision({ txnId: id, action: 'drop', dropReason: 'transfer' }),
    )

    const groups = groupPane({ txns, decisions, pane: 'orange' })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.transfer?.kind).toBe('longtail')
    expect(groups[0]!.count).toBe(2)
  })
})

describe('groupPane · 红档按冲突聚卡', () => {
  function pair(txnId: string): ConflictPair {
    return {
      txnId,
      entryId: `e_${txnId}`,
      kind: 'amount_changed',
      library: {
        externalId: 'XP1',
        date: '2026-11-20',
        amountCents: 1200,
        direction: 'out',
        flowType: 'expense',
        merchant: '京东',
      },
      incoming: {
        externalId: 'XP1',
        date: '2026-12-01',
        amountCents: 1500,
        direction: 'out',
        flowType: 'expense',
        merchant: '京东',
      },
    }
  }

  it('不同商户的冲突也聚成一张卡（红档按「冲突」聚，不按商户拆）', () => {
    const txns = [
      txn({ id: 'a', merchant: '京东', merchantKey: '京东' }),
      txn({ id: 'b', merchant: '淘宝', merchantKey: '淘宝' }),
    ]
    const decisions = [
      decision({ txnId: 'a', conflict: true, action: 'drop', dropReason: 'duplicate' }),
      decision({ txnId: 'b', conflict: true, action: 'drop', dropReason: 'duplicate' }),
    ]

    const groups = groupPane({
      txns,
      decisions,
      pane: 'red',
      conflicts: new Map([
        ['a', pair('a')],
        ['b', pair('b')],
      ]),
    })

    expect(groups).toHaveLength(1)
    expect(groups[0]!.count).toBe(2)
    expect(groups[0]!.conflicts?.map((item) => item.txnId)).toEqual(['a', 'b'])
  })

  it('红档渲染笔数 == 红档计数：没有库里快照的冲突也进卡', () => {
    const txns = ['a', 'b', 'c'].map((id) => txn({ id }))
    const decisions = ['a', 'b', 'c'].map((id) =>
      decision({ txnId: id, conflict: true, action: 'drop', dropReason: 'duplicate' }),
    )

    const groups = groupPane({
      txns,
      decisions,
      pane: 'red',
      conflicts: new Map([['a', pair('a')]]),
    })

    expect(groups.reduce((count, group) => count + group.count, 0)).toBe(3)
    expect(groups[0]!.conflicts).toHaveLength(1)
  })

  it('不冲突的行不进红档卡片', () => {
    const txns = [txn({ id: 'a' }), txn({ id: 'b' })]
    const decisions = [
      decision({ txnId: 'a', conflict: true, action: 'drop', dropReason: 'duplicate' }),
      decision({ txnId: 'b', confidence: 0.6 }),
    ]

    const groups = groupPane({ txns, decisions, pane: 'red' })

    expect(groups.reduce((count, group) => count + group.count, 0)).toBe(1)
  })
})

describe('pendingOf / totalOf', () => {
  it('totalOf 数这一档一共几笔，pendingOf 只数没确认的', () => {
    const decisions = [
      decision({ txnId: 'a', confidence: 0.82, state: 'pending' }),
      decision({ txnId: 'b', confidence: 0.82, state: 'confirmed' }),
      decision({ txnId: 'c', action: 'drop', dropReason: 'transfer', state: 'pending' }),
    ]

    expect(totalOf(decisions, 'yellow')).toBe(2)
    expect(pendingOf(decisions, 'yellow')).toBe(1)
    expect(totalOf(decisions, 'orange')).toBe(1)
    expect(pendingOf(decisions, 'orange')).toBe(1)
  })
})

describe('pendingGroups / nextPendingGroupKey · 确认后跳到下一组', () => {
  function yellowGroups(
    spec: Array<{ id: string; merchant: string; state: Decision['state'] }>,
  ): PaneGroup[] {
    const txns = spec.map((row) =>
      txn({ id: row.id, merchant: row.merchant, merchantKey: row.merchant }),
    )
    const decisions = spec.map((row) =>
      decision({ txnId: row.id, state: row.state, confidence: 0.82 }),
    )
    return groupPane({ txns, decisions, pane: 'yellow' })
  }

  it('pendingGroups 只留还有待办的组，展示顺序不变', () => {
    const groups = yellowGroups([
      { id: 'a', merchant: '小店', state: 'pending' },
      { id: 'b', merchant: '大店', state: 'confirmed' },
      { id: 'c', merchant: '中店', state: 'pending' },
    ])

    expect(pendingGroups(groups).map((group) => group.name)).toEqual(
      groups.filter((group) => group.pending > 0).map((group) => group.name),
    )
  })

  it('确认当前组后 → 下一个有待办的组；当前已是最后一组 → null', () => {
    const groups = yellowGroups([
      { id: 'a', merchant: '小店', state: 'pending' },
      { id: 'b', merchant: '中店', state: 'pending' },
    ])
    const pending = pendingGroups(groups)

    expect(nextPendingGroupKey(groups, pending[0]!.key)).toBe(pending[1]!.key)
    expect(nextPendingGroupKey(groups, pending[1]!.key)).toBeNull()
  })

  it('没给当前组 → 第一个有待办的组；全部确认 → null', () => {
    const confirmed = yellowGroups([
      { id: 'a', merchant: '小店', state: 'confirmed' },
      { id: 'b', merchant: '中店', state: 'confirmed' },
    ])
    expect(nextPendingGroupKey(confirmed, null)).toBeNull()

    const mixed = yellowGroups([
      { id: 'a', merchant: '小店', state: 'pending' },
      { id: 'b', merchant: '中店', state: 'confirmed' },
    ])
    const pending = pendingGroups(mixed)
    expect(nextPendingGroupKey(mixed, null)).toBe(pending[0]!.key)
  })
})

describe('nextPendingPane · 档间流转', () => {
  it('当前档清完 → 按 yellow → orange → red → green 顺序找下一个有待办的档', () => {
    const panes: Array<{ key: PaneKey; pending: number }> = [
      { key: 'yellow', pending: 0 },
      { key: 'orange', pending: 2 },
      { key: 'red', pending: 0 },
      { key: 'green', pending: 0 },
    ]

    expect(nextPendingPane(panes, 'yellow')).toBe('orange')
    expect(nextPendingPane(panes, 'orange')).toBeNull()
  })

  it('后面的档都空了，绕回前面找有待办的档', () => {
    const panes: Array<{ key: PaneKey; pending: number }> = [
      { key: 'yellow', pending: 1 },
      { key: 'orange', pending: 0 },
      { key: 'red', pending: 3 },
      { key: 'green', pending: 0 },
    ]

    expect(nextPendingPane(panes, 'red')).toBe('yellow')
  })

  it('当前档自己还挂着待办：不能绕回自己，返回 null', () => {
    const panes: Array<{ key: PaneKey; pending: number }> = [
      { key: 'yellow', pending: 2 },
      { key: 'orange', pending: 0 },
      { key: 'red', pending: 0 },
      { key: 'green', pending: 0 },
    ]

    expect(nextPendingPane(panes, 'yellow')).toBeNull()
  })
})
