/**
 * OFX / QFX：银行下载交易的默认格式。
 *
 * 真实文件是 SGML（标签不闭合、大小写混用），所以这里按裸标签取值，
 * 解析器绝不能指望 XML 结构合法。
 */

import { describe, expect, it } from 'vitest'

import { OfxParser } from '../src/core/ingest/ofx'
import { createDefaultParsers } from '../src/core/ingest/index'
import { sniffSource } from '../src/core/ingest/sniff'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

const OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>USD
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260304
<TRNAMT>-6.50
<FITID>2026030400001
<NAME>BLUE BOTTLE COFFEE
<MEMO>CARD PURCHASE
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20260306120000
<TRNAMT>1200.00
<FITID>2026030600002
<NAME>PAYMENT RECEIVED
</STMTTRN>
</BANKTRANLIST>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`

describe('OfxParser', () => {
  it('文件头标记能认出来，且排在通用解析器之前', () => {
    const input = { fileName: 'statement.ofx', bytes: bytes(OFX) }
    expect(new OfxParser().sniff(input)).toBeCloseTo(0.92, 5)

    const parsers = createDefaultParsers()
    expect(sniffSource(input, parsers).parser?.id).toBe('bank')
  })

  it('逐笔解析：日期、金额取正、方向、FITID、币种', async () => {
    const result = await new OfxParser().parse(
      { fileName: 'statement.ofx', bytes: bytes(OFX) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records).toHaveLength(2)

    const first = result.records[0]?.fields ?? {}
    expect(first['交易时间']).toBe('2026-03-04 00:00:00')
    expect(first['金额(元)']).toBe('6.50')
    expect(first['收/支']).toBe('支出')
    expect(first['交易对方']).toBe('BLUE BOTTLE COFFEE')
    expect(first['交易号']).toBe('2026030400001')
    expect(first['币种']).toBe('USD')

    const second = result.records[1]?.fields ?? {}
    expect(second['交易时间']).toBe('2026-03-06 12:00:00')
    expect(second['金额(元)']).toBe('1200.00')
    expect(second['收/支']).toBe('收入')
  })

  it('坏行（日期或金额读不出）按行跳过', async () => {
    const broken = OFX.replace('<DTPOSTED>20260304', '<DTPOSTED>not-a-date')
    const result = await new OfxParser().parse(
      { fileName: 'statement.ofx', bytes: bytes(broken) },
      'b1',
    )
    expect(result.failedRows).toEqual([1])
    expect(result.records).toHaveLength(1)
  })

  it('没有交易块时给 warning，不抛错', async () => {
    const empty = 'OFXHEADER:100\n<OFX><CURDEF>USD</OFX>'
    const result = await new OfxParser().parse(
      { fileName: 'empty.ofx', bytes: bytes(empty) },
      'b1',
    )
    expect(result.records).toEqual([])
    expect(result.warnings.length).toBeGreaterThan(0)
  })
})
