/**
 * 自建来源解析器：识别（关键词 / 表头指纹）与解析（形态 / 符号 / 日期序）。
 *
 * 重点是「用户存一次，下次自动认出」：嗅探要压住内置来源，但也不能高到
 * 把支付宝/微信抢走；解析失败要按行跳过，不能整批抛错。
 */

import { describe, expect, it } from 'vitest'

import { createParsers, ProfileParser, type CustomSourceProfile } from '../src/core/ingest/index'
import { sniffSource } from '../src/core/ingest/sniff'
import { rawToTxn } from '../src/core/pipeline/to-txn'

import type { RawRecord } from '../src/core/model/types'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

const AMEX_CSV = [
  'Date,Description,Amount',
  '03/04/2026,BLUE BOTTLE COFFEE,6.50',
  '03/06/2026,PAYMENT RECEIVED - THANK YOU,-1200.00',
].join('\n')

function amexProfile(overrides: Partial<CustomSourceProfile> = {}): CustomSourceProfile {
  return {
    id: 'custom:amex0001',
    name: 'Amex 白金卡',
    enabled: true,
    keywords: ['amex'],
    headers: ['Date', 'Description', 'Amount'],
    amountShape: 'single',
    amountSign: 'positive-out',
    dayOrder: 'mdy',
    decimalComma: false,
    delimiter: 'auto',
    currency: 'USD',
    columns: { occurredAt: 'Date', merchant: 'Description', amount: 'Amount' },
    ...overrides,
  }
}

describe('ProfileParser · 嗅探', () => {
  const input = { fileName: 'amex_activity_2026.csv', bytes: bytes(AMEX_CSV) }

  it('关键词 + 表头指纹双中 → 0.88', () => {
    expect(new ProfileParser(amexProfile()).sniff(input)).toBeCloseTo(0.88, 5)
  })

  it('只有关键词 → 0.70（表头对不上）', () => {
    const csv = 'Fecha,Detalle,Monto\n03/04/2026,CAFE,6.50'
    const parser = new ProfileParser(amexProfile())
    expect(parser.sniff({ fileName: 'amex_other.csv', bytes: bytes(csv) })).toBeCloseTo(0.7, 5)
  })

  it('只有表头 → 0.60（文件名不含关键词）', () => {
    const parser = new ProfileParser(amexProfile())
    expect(parser.sniff({ fileName: 'export.csv', bytes: bytes(AMEX_CSV) })).toBeCloseTo(0.6, 5)
  })

  it('都不中 → 0', () => {
    const csv = 'foo,bar\n1,2'
    const parser = new ProfileParser(amexProfile())
    expect(parser.sniff({ fileName: 'x.csv', bytes: bytes(csv) })).toBe(0)
  })

  it('自建来源永远排在支付宝之后（0.88 < 0.95）', () => {
    const alipay = [
      '交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-03-02 12:00:00,餐饮,星巴克,拿铁,支出,32.00,余额,交易成功,2026A1,M1,',
    ].join('\n')
    const input2 = { fileName: 'amex_alipay.csv', bytes: bytes(alipay) }
    const parsers = createParsers([amexProfile()])
    const result = sniffSource(input2, parsers)
    expect(result.parser?.id).toBe('alipay')
  })
})

describe('ProfileParser · 解析', () => {
  it('单列 + 正数=支出：消费支出、还款收入', async () => {
    const result = await new ProfileParser(amexProfile()).parse(
      { fileName: 'amex_activity_2026.csv', bytes: bytes(AMEX_CSV) },
      'b1',
    )
    expect(result.source).toBe('custom:amex0001')
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['交易时间']).toBe('2026-03-04 00:00:00')
    expect(result.records[0]?.fields['金额(元)']).toBe('6.50')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    expect(result.records[0]?.fields['交易对方']).toBe('BLUE BOTTLE COFFEE')
    expect(result.records[1]?.fields['金额(元)']).toBe('1200.00')
    expect(result.records[1]?.fields['收/支']).toBe('收入')
  })

  it('出 / 入两列（YNAB 形态）：另一列写 0.00 不影响', async () => {
    const csv = [
      'Account,Flag,Date,Payee,Memo,Outflow,Inflow,Cleared',
      'Checking,,03/04/2026,Blue Bottle,,$6.50,$0.00,Cleared',
      'Checking,,03/06/2026,Salary,, $0.00 ,"$1,200.00",Cleared',
    ].join('\n')
    const profile = amexProfile({
      id: 'custom:ynab0001',
      name: 'YNAB 预算本',
      keywords: ['ynab'],
      headers: ['Account', 'Date', 'Payee', 'Outflow', 'Inflow'],
      amountShape: 'outflow-inflow',
      columns: { occurredAt: 'Date', merchant: 'Payee', note: 'Memo', outflow: 'Outflow', inflow: 'Inflow' },
    })
    const result = await new ProfileParser(profile).parse(
      { fileName: 'ynab-register.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.records).toHaveLength(2)
    expect(result.records[0]?.fields['金额(元)']).toBe('6.50')
    expect(result.records[0]?.fields['收/支']).toBe('支出')
    expect(result.records[1]?.fields['金额(元)']).toBe('1200.00')
    expect(result.records[1]?.fields['收/支']).toBe('收入')
  })

  it('日期读不出的行按行跳过，不整批失败', async () => {
    const csv = ['Date,Description,Amount', 'not-a-date,CAFE,6.50', '03/05/2026,CAFE,7.00'].join('\n')
    const result = await new ProfileParser(amexProfile()).parse(
      { fileName: 'amex.csv', bytes: bytes(csv) },
      'b1',
    )
    expect(result.failedRows).toEqual([2])
    expect(result.records).toHaveLength(1)
    expect(result.warnings.some((w) => w.includes('日期'))).toBe(true)
  })

  it('预览选项覆盖档案（把符号约定改回负数=支出）', async () => {
    const result = await new ProfileParser(amexProfile()).parse(
      {
        fileName: 'amex.csv',
        bytes: bytes(AMEX_CSV),
        options: { amountSign: 'negative-out' },
      },
      'b1',
    )
    expect(result.records[0]?.fields['收/支']).toBe('收入')
  })
})

describe('createParsers', () => {
  it('只装配启用的档案', () => {
    const enabled = amexProfile()
    const disabled = amexProfile({ id: 'custom:off00001', name: '停用的', enabled: false })
    const ids = createParsers([enabled, disabled]).map((parser) => parser.id)
    expect(ids).toContain('custom:amex0001')
    expect(ids).not.toContain('custom:off00001')
  })
})

describe('自建来源进入归一化', () => {
  it('rawToTxn 认 custom 来源，不再因缺映射表判坏行', () => {
    const raw: RawRecord = {
      batchId: 'b1',
      rowNo: 3,
      fields: { 交易时间: '2026-03-04 00:00:00', '金额(元)': '6.50', '收/支': '支出', 交易对方: 'BLUE BOTTLE' },
      rawText: '...',
    }
    const txn = rawToTxn(raw, 'custom:amex0001', { batchId: 'b1' })
    expect(txn).not.toBeNull()
    expect(txn?.flowType).toBe('expense')
    expect(txn?.amountCents).toBe(650)
    expect(txn?.dedupKey).toBe('')
  })
})
