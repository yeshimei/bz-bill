/**
 * src/ui/import-preview-data.ts：预览前的数据准备。
 *
 * 用户在确认导入前要能翻完整份账单；只留前五行会让后面几百行变成盲区。
 */

import { describe, expect, it } from 'vitest'

import {
  previewOf,
  previewSourceLabel,
  formatBytes,
  reduceChoice,
} from '../src/ui/import-preview-data'

import type { ParseInput, ParseResult, Parser } from '../src/core/model/types'

const CSV = [
  '支付宝交易记录明细查询',
  '账号:[test@example.com]',
  '交易号,交易创建时间,交易对方,商品名称,金额（元）,收/支,交易状态',
  ...Array.from({ length: 8 }, (_, index) => {
    const n = index + 1
    const day = String(20 + n).padStart(2, '0')
    return `T${n},2026-11-${day} 10:0${index}:00,商户${n},商品${n},${n * 10}.00,支出,交易成功`
  }),
].join('\n')

describe('previewOf', () => {
  it('保留整份账单的行，不只前五行', async () => {
    const info = await previewOf({
      name: '支付宝账单.csv',
      bytes: new TextEncoder().encode(CSV),
    })

    expect(info.guessed).toBe('alipay')
    expect(info.cashbook).toBe(false)
    expect(previewSourceLabel(info)).toBe('支付宝账单')
    expect(info.rows).toHaveLength(8)
    expect(info.rows[7]?.fields['交易对方']).toBe('商户8')
    expect(info.rows[7]?.fields['金额（元）']).toBe('80.00')
  })

  it('表头在第 21 行的通用账单，列映射拿到真正的表头', async () => {
    const generic = [
      ...Array.from({ length: 20 }, (_, index) => `说明行 ${index + 1}`),
      '交易时间,交易类型,商户名称,说明,实付金额,收/支',
      '2026-11-29 20:41,外卖,美团外卖,套餐,49.90,支出',
    ].join('\n')

    const info = await previewOf({
      name: '小店账单.csv',
      bytes: new TextEncoder().encode(generic),
    })

    expect(info.guessed).toBe('generic')
    expect(info.headers).toEqual(['交易时间', '交易类型', '商户名称', '说明', '实付金额', '收/支'])
    expect(info.rows).toHaveLength(1)
  })
})

describe('previewOf 支付宝记账本', () => {
  const CASHBOOK = [
    '本记账单仅展示支付宝记账本中的记录',
    '记录时间,分类,收支类型,金额,备注,账户,来源,标签,',
    '2025-12-01 12:14:52,生活服务,支出,19.66,拼多多-抽纸,支付宝,,',
  ].join('\n')

  it('表头是记录时间 / 收支类型时标记为记账本，来源仍是支付宝', async () => {
    const info = await previewOf({
      name: 'cashbook_record_20261213.csv',
      bytes: new TextEncoder().encode(CASHBOOK),
    })

    expect(info.guessed).toBe('alipay')
    expect(info.cashbook).toBe(true)
    expect(previewSourceLabel(info)).toBe('支付宝记账本')
    expect(info.rows).toHaveLength(1)
    expect(info.rows[0]?.fields['交易对方']).toBe('拼多多')
  })
})

describe('formatBytes', () => {
  it('按 B / KB / MB 取短格式', () => {
    expect(formatBytes(900)).toBe('900 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1_500_000)).toBe('1.43 MB')
  })
})

describe('reduceChoice', () => {
  it('只改解析选项时保留 choice，不被判空删掉', () => {
    expect(reduceChoice(undefined, { options: { dayOrder: 'dmy' } })).toEqual({
      options: { dayOrder: 'dmy' },
    })
  })

  it('来源、列映射、选项三样都空才删除', () => {
    expect(
      reduceChoice(
        { source: 'bank', columns: { '交易时间': 'Date' }, options: { dayOrder: 'dmy' } },
        { source: undefined, columns: undefined, options: undefined },
      ),
    ).toBeUndefined()
  })

  it('换来源时保留已设的解析选项', () => {
    expect(
      reduceChoice(
        { source: 'generic', options: { amountSign: 'positive-out' } },
        { source: 'bank' },
      ),
    ).toEqual({ source: 'bank', options: { amountSign: 'positive-out' } })
  })

  it('保留 decimalComma / delimiter 新选项，不被判空删掉', () => {
    expect(reduceChoice(undefined, { options: { decimalComma: true, delimiter: ';' } })).toEqual({
      options: { decimalComma: true, delimiter: ';' },
    })
  })

  it('叠加新选项时已有的日期序 / 符号约定不丢', () => {
    expect(
      reduceChoice(
        { options: { dayOrder: 'dmy', amountSign: 'positive-out' } },
        {
          options: {
            dayOrder: 'dmy',
            amountSign: 'positive-out',
            decimalComma: true,
            delimiter: ';',
          },
        },
      ),
    ).toEqual({
      options: { dayOrder: 'dmy', amountSign: 'positive-out', decimalComma: true, delimiter: ';' },
    })
  })
})

describe('previewOf forcedSource', () => {
  // 这份表恰好被通用解析器认成 generic，银行解析器认不出（没有收支分列）
  const BANKISH = [
    'Date,Description,Amount,Balance',
    '03/04/2026,STARBUCKS,-5.75,1940.25',
    '03/05/2026,PAYROLL,2500.00,4440.25',
  ].join('\n')

  it('默认仍按嗅探结果预览', async () => {
    const info = await previewOf({
      name: 'bankish.csv',
      bytes: new TextEncoder().encode(BANKISH),
    })
    expect(info.guessed).toBe('generic')
    expect(info.rows).toHaveLength(2)
  })

  it('手选来源后按指定解析器重新解析，不沿用嗅探结果', async () => {
    const info = await previewOf(
      { name: 'bankish.csv', bytes: new TextEncoder().encode(BANKISH) },
      undefined,
      undefined,
      'bank',
    )

    expect(info.guessed).toBe('bank')
    expect(info.rows).toHaveLength(0)
    expect(info.note).not.toBe('')
  })
})

describe('previewOf 解析选项透传', () => {
  it('decimalComma / delimiter 原样传给选中的解析器', async () => {
    const seen: ParseInput[] = []
    const stub: Parser = {
      id: 'generic',
      sniff: () => 0.9,
      async parse(input: ParseInput): Promise<ParseResult> {
        seen.push(input)
        return { source: 'generic', confidence: 0.9, records: [], warnings: [], failedRows: [] }
      },
    }

    await previewOf(
      { name: 'eu.csv', bytes: new TextEncoder().encode('a;b\n1;2') },
      [stub],
      { decimalComma: true, delimiter: ';' },
      'generic',
    )

    expect(seen[0]?.options).toEqual({ decimalComma: true, delimiter: ';' })
  })

  it('分号分隔 + 德式小数的表在选项下被救回', async () => {
    const csv = 'Date;Description;Amount\n03/04/2026;BLUE BOTTLE;6,50'
    const info = await previewOf(
      { name: 'eu.csv', bytes: new TextEncoder().encode(csv) },
      undefined,
      { delimiter: ';', decimalComma: true },
      'generic',
    )

    expect(info.rows).toHaveLength(1)
    expect(info.rows[0]?.fields['金额(元)']).toBe('6.50')
  })
})
