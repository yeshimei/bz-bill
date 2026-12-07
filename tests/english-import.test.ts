/**
 * 英文 CSV 直接走内置解析器：表头别名 + 日期序 + 形态折叠一起验证。
 *
 * 这些文件在改动前是「嗅探 0 分 / 全部坏行」，所以断言都盯着
 * 归一后的字段，而不是「有没有报错」。
 */

import { describe, expect, it } from 'vitest'

import { BankParser } from '../src/core/ingest/bank'
import { GenericParser } from '../src/core/ingest/generic'
import { createDefaultParsers } from '../src/core/ingest/index'
import { sniffSource } from '../src/core/ingest/sniff'
import { rawToTxn } from '../src/core/pipeline/to-txn'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('Chase 信用卡 CSV（单列、购买为负、月/日/年）', () => {
  const csv = [
    'Transaction Date,Post Date,Description,Category,Type,Amount',
    '03/04/2026,03/06/2026,BLUE BOTTLE COFFEE,Food & Drink,Sale,-6.50',
    '03/05/2026,03/07/2026,UNITED AIRLINES,Travel,Sale,-412.30',
  ].join('\n')

  it('嗅探落到通用解析器', () => {
    const input = { fileName: 'chase-card.csv', bytes: bytes(csv) }
    expect(sniffSource(input, createDefaultParsers()).parser?.id).toBe('generic')
  })

  it('日期归一到 ISO、金额取正、方向为支出', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'chase-card.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易时间']).toBe('2026-03-04 00:00:00')
    expect(result.records[0]?.fields['金额(元)']).toBe('6.50')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    expect(result.records[0]?.fields['交易对方']).toBe('BLUE BOTTLE COFFEE')
  })
})

describe('Citi CSV（借方 / 贷方两列，都为正）', () => {
  const csv = [
    'Status,Date,Description,Debit,Credit',
    'POSTED,03/04/2026,WHOLE FOODS MARKET,84.20,',
    'POSTED,03/06/2026,PAYROLL DEPOSIT,,2500.00',
  ].join('\n')

  it('银行解析器收下，方向由列决定', async () => {
    const result = await new BankParser().parse({ fileName: 'citi.csv', bytes: bytes(csv) }, 'b1')
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['金额(元)']).toBe('84.20')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    expect(result.records[0]?.fields['交易时间']).toBe('2026-03-04 00:00:00')
    expect(result.records[1]?.fields['金额(元)']).toBe('2500.00')
    expect(result.records[1]?.fields['收/支']).toBe('收入')
  })
})

describe('Bank of America CSV（单列、出为负、带余额）', () => {
  const csv = [
    'Date,Description,Amount,Running Bal.',
    '03/04/2026,STARBUCKS #1234,-5.75,1940.25',
    '03/05/2026,DIRECT DEPOSIT ACME,2500.00,4440.25',
  ].join('\n')

  it('余额列不影响解析，负数读成支出', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'boa.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records[0]?.fields['金额(元)']).toBe('5.75')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    // 正数在「无收支列」的文件里按支出兜底（中文电商账单的既有约定），
    // BoA 的入账要靠自建来源把符号约定改成 negative-out 才准
  })
})

describe('Revolut CSV（ISO 日期时间、德式小数开关）', () => {
  it('按 decimalComma 读欧陆写法', async () => {
    const csv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-03-04 10:12:00,2026-03-04 10:12:05,Blue Bottle,"-6,50",0,USD,COMPLETED,"1000,00"',
    ].join('\n')

    const result = await new GenericParser().parse(
      { fileName: 'revolut.csv', bytes: bytes(csv), options: { decimalComma: true } },
      'b1',
    )
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.fields['金额(元)']).toBe('6.50')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    expect(result.records[0]?.fields['交易时间']).toBe('2026-03-04 10:12:00')
  })
})

describe('Amex 信用卡 CSV（Extended Details / Appears On Your Statement As）', () => {
  const csv = [
    'Date,Extended Details,Appears On Your Statement As,Description,Amount',
    '03/04/2026,REF 123456,BLUE BOTTLE COFFEE,BLUE BOTTLE COFFEE,6.50',
  ].join('\n')

  it('收/支不被 Extended Details 抢走，整笔按支出处理', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'amex-card.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.fields['收/支']).toBe('支出')

    const txn = rawToTxn(result.records[0]!, 'generic', { batchId: 'b1' })
    expect(txn?.flowType).toBe('expense')
    expect(txn?.merchant).toBe('BLUE BOTTLE COFFEE')
  })

  it('“Appears On Your Statement As” 不被当成交易状态列', async () => {
    const result = await new GenericParser().parse(
      { fileName: 'amex-card.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.records[0]?.fields['交易状态']).toBeUndefined()
  })

  it('同时有 Details 列时以 Details 为准，不被 Extended Details 覆盖', async () => {
    const withDetails = [
      'Date,Details,Extended Details,Description,Amount',
      '03/04/2026,CREDIT,REF 999,PAYMENT RECEIVED,6.50',
    ].join('\n')

    const result = await new GenericParser().parse(
      { fileName: 'amex-card-2.csv', bytes: bytes(withDetails) },
      'b1',
    )
    expect(result.records[0]?.fields['收/支']).toBe('收入')
  })
})

describe('英式账单 dd/mm：整列判定优先于英文表头的 mdy 默认', () => {
  it('通用解析器把 03/04/2026 读成 4 月 3 日', async () => {
    const csv = [
      'Date,Description,Amount',
      '03/04/2026,BRITISH SHOP,10.00',
      '25/12/2026,CHRISTMAS SHOP,20.00',
    ].join('\n')

    const result = await new GenericParser().parse(
      { fileName: 'uk-bank.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易时间']).toBe('2026-04-03 00:00:00')
    expect(result.records[1]?.fields['交易时间']).toBe('2026-12-25 00:00:00')
  })

  it('银行解析器同样按整列判定（含 25/12/2026 这一行）', async () => {
    const csv = [
      'Date,Description,Debit,Credit',
      '03/04/2026,BRITISH SHOP,10.00,',
      '25/12/2026,CHRISTMAS SHOP,20.00,',
    ].join('\n')

    const result = await new BankParser().parse(
      { fileName: 'uk-bank.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records[0]?.fields['交易时间']).toBe('2026-04-03 00:00:00')
    expect(result.records[1]?.fields['交易时间']).toBe('2026-12-25 00:00:00')
  })
})
