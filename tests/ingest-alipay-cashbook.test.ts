/**
 * 支付宝「记账本」导出（cashbook_record_*.csv）。
 *
 * 和「交易明细」不是同一种文件：
 * - 表头是「记录时间,分类,收支类型,金额,备注,账户,来源,标签」，没有交易号；
 * - 前 10 行是说明文字，数据段可能是 LF，表头可能多一个尾部空列；
 * - 金额用全角逗号做千分位（2，000.00），不能按 CSV 分隔符拆开。
 *
 * 以前支付宝解析器只认「交易号 + 金额」的表头，通用解析器又因为说明行里
 * 出现「支付宝」而主动让路，结果整份文件 0 行、认不出来源。
 */

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { AlipayParser } from '../src/core/ingest/alipay'
import { createDefaultParsers } from '../src/core/ingest/index'
import { sniffSource } from '../src/core/ingest/sniff'
import { GenericParser } from '../src/core/ingest/generic'
import { importBytes } from '../src/core/pipeline/import'
import { rawToTxn } from '../src/core/pipeline/to-txn'
import { MemoryRepo } from '../src/core/store/memory-repo'

const HEADER = '记录时间,分类,收支类型,金额,备注,账户,来源,标签,'

const PREAMBLE = [
  '特别提示：',
  '1.本记账单内容可表明支付宝受理了相应支付记录，以实际交易情况为准。',
  '2.本记账单仅展示支付宝记账本中的记录，不代表实际资金流水。',
  '3.如需作为证明，请以支付宝交易明细为准。',
  '4.本记账单生成时间：2026-12-13 17:50:52',
  '5.记账本数据由用户手动记录或账单同步生成。',
  '6.部分记录可能包含用户备注，请注意隐私保护。',
  '7.本文件为 UTF-8/GBK 编码的 CSV，请勿用 Excel 直接保存。',
  '8.金额单位为元。',
  '',
]

const ROWS = [
  '2025-12-01 12:14:52,生活服务,支出,2，000.00,为176****4080交费20.00元,中国农业银行|网商银行,账单同步,,',
  '2025-12-02 09:00:00,餐饮,支出,19.66,米线,余额,账单同步,,',
  '2025-12-03 10:00:00,生意,收入,54.00,收钱码收款-来自**良,,账单同步,,',
  '2025-12-04 11:00:00,转账,收入,50，000.00,转账-亲妈(**茹),余额,账单同步,,',
  '2025-12-05 12:00:00,转账,支出,400.00,河南税务征收社保费(侯松阳),花呗,账单同步,,',
  '2025-12-06 13:00:00,转账,支出,200.00,支付宝小荷包-转入-支付宝小荷包(吃喝玩乐小基金),中国农业银行,账单同步,,',
  '2025-12-07 14:00:00,退款,不计收支,189.00,退款-奥克斯饮水机,余额,账单同步,,',
]

/** 前 10 行 CRLF、表头与数据 LF —— 和真实导出一致；表头尾部多一个空列 */
function cashbookFile(rows: readonly string[] = ROWS, header = HEADER): Uint8Array {
  const head = PREAMBLE.map((line) => `${line}\r\n`).join('')
  const body = [header, ...rows].map((line) => `${line}\n`).join('')
  return new TextEncoder().encode(head + body)
}

function txnOf(record: Parameters<typeof rawToTxn>[0]) {
  return rawToTxn(record, 'alipay', { batchId: 'batch-cashbook' })
}

describe('AlipayParser 识别记账本表头', () => {
  const parser = new AlipayParser()

  it('带说明行、9 列（尾部空列）的记账本 → 高分', () => {
    expect(parser.sniff({ fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() }))
      .toBeGreaterThanOrEqual(0.9)
  })

  it('8 列（没有尾部空列）的旧版记账本也能认', () => {
    const header = '记录时间,分类,收支类型,金额,备注,账户,来源,标签'
    const row = '2026-08-31 19:32:15,生活服务,支出,8.00,方中山胡辣汤,余额,账单同步,'
    expect(
      parser.sniff({ fileName: 'cashbook_record_20261213_071101.csv', bytes: cashbookFile([row], header) }),
    ).toBeGreaterThanOrEqual(0.9)
  })

  it('通用解析器仍然让路，不会被抢单', () => {
    const input = { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() }
    expect(new GenericParser().sniff(input)).toBe(0)
    expect(sniffSource(input, createDefaultParsers()).parser?.id).toBe('alipay')
  })
})

describe('AlipayParser.parse - 记账本', () => {
  const parser = new AlipayParser()

  it('跳过 10 行说明，7 条数据全部解析，行号从 12 开始', async () => {
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() },
      'batch-cashbook',
    )
    expect(result.records).toHaveLength(ROWS.length)
    expect(result.failedRows).toEqual([])
    expect(result.records.map((record) => record.rowNo)).toEqual([12, 13, 14, 15, 16, 17, 18])
    expect(result.confidence).toBeGreaterThanOrEqual(0.9)
  })

  it('9 列表头下，数据行没有末尾空列也能解析', async () => {
    const row = '2025-12-08 10:00:00,餐饮,支出,12.00,烧饼,余额,账单同步,日常'
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile([row]) },
      'batch-cashbook',
    )
    expect(result.records).toHaveLength(1)
    expect(result.failedRows).toEqual([])
    expect(result.records[0]?.fields['商品说明']).toBe('烧饼')
  })

  it('字段收敛成支付宝交易明细的列名，供归一化层直接复用', async () => {
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() },
      'batch-cashbook',
    )
    const first = result.records[0]!
    expect(first.fields['交易时间']).toBe('2025-12-01 12:14:52')
    expect(first.fields['金额']).toBe('2，000.00')
    expect(first.fields['收/支']).toBe('支出')
    expect(first.fields['交易分类']).toBe('生活服务')
    expect(first.fields['商品说明']).toBe('为176****4080交费20.00元')
    expect(first.fields['收/付款方式']).toBe('中国农业银行|网商银行')
    // 多余的空列不进 fields
    expect(Object.keys(first.fields)).not.toContain('')
  })

  it('全角逗号金额归一化成整数分，不按 CSV 拆列', async () => {
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() },
      'batch-cashbook',
    )
    const first = txnOf(result.records[0]!)
    expect(first?.amountCents).toBe(200_000)
    expect(first?.flowType).toBe('expense')
    expect(first?.tradeType).toBe('生活服务')
    expect(first?.payMethod).toBe('中国农业银行|网商银行')
    expect(first?.description).toBe('为176****4080交费20.00元')
  })

  it('个人转账按「不计收支」导入，50,000 不会虚增收入/支出', async () => {
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() },
      'batch-cashbook',
    )
    const income = result.records.find((record) => record.fields['商品说明'] === '转账-亲妈(**茹)')
    const expense = result.records.find((record) => record.fields['商品说明'] === '河南税务征收社保费(侯松阳)')
    const pocket = result.records.find((record) => record.fields['商品说明']?.includes('小荷包'))

    expect(income?.fields['收/支']).toBe('不计收支')
    expect(txnOf(income!)?.flowType).toBe('transfer')
    // 有明确用途的社保费保留支出
    expect(expense?.fields['收/支']).toBe('支出')
    expect(txnOf(expense!)?.flowType).toBe('expense')
    // 小荷包是自己账户间搬运
    expect(pocket?.fields['收/支']).toBe('不计收支')
    expect(txnOf(pocket!)?.flowType).toBe('transfer')
  })

  it('退款行仍是「不计收支」，不假装成收入', async () => {
    const result = await parser.parse(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes: cashbookFile() },
      'batch-cashbook',
    )
    const refund = result.records.find((record) => record.fields['商品说明'] === '退款-奥克斯饮水机')
    expect(refund?.fields['收/支']).toBe('不计收支')
    expect(txnOf(refund!)?.flowType).toBe('transfer')
  })
})

const YEAR_SAMPLE = 'samples/alipay-cashbook-2025.csv'
const HAS_YEAR_SAMPLE = existsSync(YEAR_SAMPLE)

describe.skipIf(!HAS_YEAR_SAMPLE)('真实支付宝记账本整年样本 → 完整管线', () => {
  it('397 条全部解析，关键口径符合预期', async () => {
    const bytes = new Uint8Array(readFileSync(YEAR_SAMPLE))
    const result = await importBytes(
      { fileName: 'cashbook_record_20261213_175052.csv', bytes },
      new MemoryRepo(),
      { parsers: createDefaultParsers(), now: () => '2026-12-13T10:00:00.000Z' },
    )

    expect(result.stats.total).toBe(397)
    expect(result.stats.failed).toBe(0)
    expect(result.failedRows).toEqual([])
    expect(result.txns).toHaveLength(397)

    const byNote = (needle: string) =>
      result.txns.find((txn) => (txn.description ?? '').includes(needle))

    const bigTransfer = byNote('转账-亲妈')
    expect(bigTransfer?.flowType).toBe('transfer')
    expect(bigTransfer?.amountCents).toBe(5_000_000)

    const social = byNote('河南税务征收社保费')
    expect(social?.flowType).toBe('expense')
    expect(social?.amountCents).toBe(40_000)

    const pocket = byNote('小荷包-转入')
    expect(pocket?.flowType).toBe('transfer')

    // 餐饮这类语义明确的平台分类要兜底成功，不能全落「其他」
    expect(result.txns.some((txn) => txn.categoryId === 'cat_food')).toBe(true)
    expect(result.txns.filter((txn) => txn.categoryId === 'cat_other').length).toBeLessThan(60)
  })
})
