/**
 * 多币种：外币账不折算就不进本位币汇总。
 *
 * 这条口径的理由：把 100 美元按 1:1 混进人民币总额，比少算更糟——
 * 用户不会发现，还会拿它去对账。宁可先排除，等填了汇率再进来。
 */

import { afterEach, describe, expect, it } from 'vitest'

import { baseCentsOf, setCurrency } from '../src/core/ledger/currency'
import { categoryBuckets, totalsOf } from '../src/core/ledger/stats'
import { summarizeEntries } from '../src/core/insight/summary'
import { BankParser } from '../src/core/ingest/bank'
import { GenericParser } from '../src/core/ingest/generic'
import { rawToTxn } from '../src/core/pipeline/to-txn'
import type { Entry, RawRecord } from '../src/core/model/types'

afterEach(() => {
  setCurrency('CNY')
})

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    txnId: 't_1',
    batchId: 'batch_1',
    date: '2026-11-01',
    occurredAt: '2026-11-01T12:00:00+08:00',
    amountCents: 1000,
    direction: 'out',
    flowType: 'expense',
    merchant: '测试',
    merchantKey: '测试',
    tags: [],
    fromAccountId: 'external',
    accountOrigin: 'fallback',
    sourceRef: { source: 'manual', batchId: 'batch_1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'dk_1',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('baseCentsOf', () => {
  it('没有币种 / 与本位币一致 → 原金额', () => {
    expect(baseCentsOf({ amountCents: 1234 })).toBe(1234)
    expect(baseCentsOf({ amountCents: 1234, currency: 'CNY' })).toBe(1234)
  })

  it('外币且未折算 → null', () => {
    expect(baseCentsOf({ amountCents: 1234, currency: 'USD' })).toBeNull()
  })

  it('外币有汇率 → 折算成本位币分，四舍五入到分', () => {
    // 12.34 美元 × 7.2 = 88.848 元 → 8885 分
    expect(baseCentsOf({ amountCents: 1234, currency: 'USD', fxRate: 7.2 })).toBe(8885)
  })

  it('整数分口径：汇率转 ppm 后整数乘除 + half-up，不被浮点误差带偏', () => {
    // 1.005 × 100 分 = 100.5 → half-up = 101 分。
    // 直接算 100 * 1.005 得 100.49999999999999，Math.round 会错成 100。
    expect(baseCentsOf({ amountCents: 100, currency: 'USD', fxRate: 1.005 })).toBe(101)
    // 边界：2.5 分也按 half-up 进到 3 分（不许银行家舍入）
    expect(baseCentsOf({ amountCents: 5, currency: 'USD', fxRate: 0.5 })).toBe(3)
  })

  it('汇率不合法（0 / 负 / 非有限）一律 null', () => {
    for (const fxRate of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(baseCentsOf({ amountCents: 1234, currency: 'USD', fxRate })).toBeNull()
    }
  })

  it('切了本位币后，原来的外币变成可汇总', () => {
    setCurrency('USD')
    expect(baseCentsOf({ amountCents: 1234, currency: 'USD' })).toBe(1234)
    expect(baseCentsOf({ amountCents: 1234, currency: 'CNY' })).toBeNull()
  })
})

describe('汇总跳过外币', () => {
  it('totalsOf 不计外币支出', () => {
    const totals = totalsOf([
      entry({ amountCents: 10000 }),
      entry({ id: 'e_2', amountCents: 5000, currency: 'USD', originalAmountCents: 5000 }),
    ])
    expect(totals.expenseCents).toBe(10000)
  })

  it('categoryBuckets 不计外币', () => {
    const buckets = categoryBuckets([
      entry({ amountCents: 10000, categoryId: 'cat_food' }),
      entry({ id: 'e_2', amountCents: 5000, currency: 'USD', categoryId: 'cat_food' }),
    ])
    expect(buckets.expense[0]?.amountCents).toBe(10000)
  })

  it('summarizeEntries 的月度与分类都不计外币', () => {
    const summary = summarizeEntries([
      entry({ amountCents: 10000, categoryId: 'cat_food' }),
      entry({ id: 'e_2', amountCents: 5000, currency: 'USD', categoryId: 'cat_food' }),
    ])
    expect(summary.expenseCents).toBe(10000)
    expect(summary.categories[0]?.amountCents).toBe(10000)
    expect(summary.months[0]?.expenseCents).toBe(10000)
  })
})

describe('to-txn · 币种通道', () => {
  it('外币原样标出来，amountCents 保持原币金额', () => {
    const raw: RawRecord = {
      batchId: 'b1',
      rowNo: 2,
      fields: {
        交易时间: '2026-11-01 12:00:00',
        '金额(元)': '12.34',
        '收/支': '支出',
        交易对方: 'Blue Bottle',
        币种: 'usd',
      },
      rawText: '...',
    }
    const txn = rawToTxn(raw, 'custom:amex0001', { batchId: 'b1' })
    expect(txn?.currency).toBe('USD')
    expect(txn?.originalAmountCents).toBe(1234)
    expect(txn?.amountCents).toBe(1234)
  })

  it('与本位币一致时不标币种', () => {
    const raw: RawRecord = {
      batchId: 'b1',
      rowNo: 2,
      fields: {
        交易时间: '2026-11-01 12:00:00',
        '金额(元)': '12.34',
        '收/支': '支出',
        币种: 'CNY',
      },
      rawText: '...',
    }
    expect(rawToTxn(raw, 'manual', { batchId: 'b1' })?.currency).toBeUndefined()
  })
})

describe('解析器 · 币种列', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

  it('通用英文导出的 Currency 列原样写成「币种」', async () => {
    const csv = [
      'Type,Started Date,Description,Amount,Currency',
      'CARD_PAYMENT,2026-03-04 10:12:00,Blue Bottle,6.50,USD',
    ].join('\n')

    const result = await new GenericParser().parse(
      { fileName: 'revolut.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records[0]?.fields['币种']).toBe('USD')

    const txn = rawToTxn(result.records[0]!, 'generic', { batchId: 'b1' })
    expect(txn?.currency).toBe('USD')
    expect(txn?.originalAmountCents).toBe(650)
    expect(txn?.amountCents).toBe(650)
  })

  it('银行流水的 Currency 列同样识别', async () => {
    const csv = [
      'Date,Description,Debit,Credit,Currency',
      '03/04/2026,STARBUCKS,5.75,,USD',
    ].join('\n')

    const result = await new BankParser().parse(
      { fileName: 'citi.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.records[0]?.fields['币种']).toBe('USD')

    const txn = rawToTxn(result.records[0]!, 'bank', { batchId: 'b1' })
    expect(txn?.currency).toBe('USD')
  })
})
