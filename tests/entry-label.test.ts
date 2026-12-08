import { describe, expect, it } from 'vitest'

import { rowTitle } from '../src/core/entry/label'
import type { Entry } from '../src/core/model/types'

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    batchId: 'b',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 10000,
    direction: 'out',
    flowType: 'expense',
    merchant: '京东',
    merchantKey: '京东',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'wechat', batchId: 'b', rowNo: 1 },
    externalId: null,
    fingerprint: 'e1',
    dedupKey: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('rowTitle', () => {
  it('商户 + 商品说明：行标题两段都带上', () => {
    expect(rowTitle(entry({ merchant: '拼多多', description: '纯棉袜子 3 双' }))).toBe(
      '拼多多 · 纯棉袜子 3 双',
    )
  })

  it('只有商户：不拼分隔符', () => {
    expect(rowTitle(entry({ merchant: '京东' }))).toBe('京东')
  })

  it('商户为空：退化到商品说明', () => {
    expect(rowTitle(entry({ merchant: '', description: '快递柜付款' }))).toBe('快递柜付款')
  })

  it('商户与说明都为空：退化到交易类型', () => {
    expect(rowTitle(entry({ merchant: '', tradeType: '转账' }))).toBe('转账')
  })

  it('说明与交易类型都为空：退化到备注', () => {
    expect(rowTitle(entry({ merchant: '', note: '代付车费' }))).toBe('代付车费')
  })

  it('什么都没有：返回空串，不留占位符', () => {
    expect(rowTitle(entry({ merchant: '', description: '', tradeType: '', note: '' }))).toBe('')
  })

  it('空白字符不参与展示：商户名是纯空格按空处理', () => {
    expect(rowTitle(entry({ merchant: '   ', description: '外卖订单' }))).toBe('外卖订单')
  })
})
