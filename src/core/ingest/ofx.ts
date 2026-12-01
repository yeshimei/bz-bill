/**
 * OFX / QFX / QBO 解析。
 *
 * 银行与卡组织「下载交易」最常给的格式：SGML（也可能被包成 XML），一笔一个
 * `<STMTTRN>`，字段是裸标签 + 值，不闭合。**不能用 XML 解析器**——真正的
 * OFX 1.x 大量标签没有闭合，XML 解析器会直接报错。
 *
 * 好处是 `FITID` 天生就是稳定交易号，比 CSV 更适合做去重：同一份账单重复
 * 导入时 `dedupKey` 直接命中。
 */

import { decodeText } from './rows'
import { parseDateTime } from '../normalize/datetime'
import { centsToYuan, parseAmountToCents } from '../normalize/money'
import { t } from '../../i18n/strings'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'

/** 归到「银行流水」：它本来就是银行导出的，不新造来源 */
const SOURCE: SourceId = 'bank'

/** OFX 内部结构稳定，认出来就给高分；仍低于支付宝的逐字段强匹配 */
const CONFIDENCE_OFX = 0.92

/** 一笔交易的标签 */
const TRN_FIELDS = ['TRNTYPE', 'DTPOSTED', 'TRNAMT', 'FITID', 'NAME', 'MEMO', 'CHECKNUM'] as const

interface OfxTxn {
  type: string
  posted: string
  amount: string
  fitid: string
  name: string
  memo: string
  check: string
}

/** 取某个裸标签的值（不要求闭合标签，取到下一个「<」为止） */
function tagValue(block: string, tag: string): string {
  const index = block.toUpperCase().indexOf(`<${tag}>`)
  if (index < 0) return ''
  const start = index + tag.length + 2
  const rest = block.slice(start)
  const end = rest.indexOf('<')
  const raw = end < 0 ? rest : rest.slice(0, end)
  // 有些实现写 `<TAG>值</TAG>`，把闭合尾巴去掉
  return raw.replace(new RegExp(`</${tag}>$`, 'i'), '').trim()
}

/** `20260304` / `20260304120000` / `20260304120000.000[+8:CST]` → `YYYY-MM-DD HH:mm:ss` */
function parseOfxDate(text: string): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2}))?/.exec(text.trim())
  if (match === null) return null

  const [year, month, day, hour = '00', minute = '00', second = '00'] = [
    match[1] ?? '',
    match[2] ?? '',
    match[3] ?? '',
    match[4],
    match[5],
    match[6],
  ]
  const iso = `${year}-${month}-${day} ${hour ?? '00'}:${minute ?? '00'}:${second ?? '00'}`
  const parsed = parseDateTime(iso)
  return parsed === null ? null : parsed.slice(0, 19).replace('T', ' ')
}

function blocks(text: string): string[] {
  const out: string[] = []
  const pattern = /<STMTTRN>([\s\S]*?)(?=<STMTTRN>|<\/STMTTRN>|<\/BANKTRANLIST>|$)/gi
  let match = pattern.exec(text)
  while (match !== null) {
    out.push(match[1] ?? '')
    match = pattern.exec(text)
  }
  return out
}

export class OfxParser implements Parser {
  readonly id: SourceId = SOURCE

  /** 只看文件头前 2KB：OFX 有固定的 `OFXHEADER` 或 `<OFX>` 标记 */
  sniff(input: ParseInput): number {
    const head = decodeText(input.bytes.subarray(0, 2048)).toUpperCase()
    if (head.includes('OFXHEADER') || head.includes('<OFX>')) return CONFIDENCE_OFX
    return 0
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const warnings: string[] = []
    const records: RawRecord[] = []
    const failedRows: number[] = []
    const confidence = this.sniff(input)

    const text = decodeText(input.bytes)
    const currency = tagValue(text, 'CURDEF').toUpperCase()
    const trns = blocks(text)

    if (trns.length === 0) {
      warnings.push(t('warn.ofx.noRows'))
      return { source: SOURCE, confidence, records, warnings, failedRows }
    }

    trns.forEach((block, index) => {
      const rowNo = index + 1
      const txn: OfxTxn = {
        type: tagValue(block, 'TRNTYPE'),
        posted: tagValue(block, 'DTPOSTED'),
        amount: tagValue(block, 'TRNAMT'),
        fitid: tagValue(block, 'FITID'),
        name: tagValue(block, 'NAME'),
        memo: tagValue(block, 'MEMO'),
        check: tagValue(block, 'CHECKNUM'),
      }

      const dateText = parseOfxDate(txn.posted)
      const cents = parseAmountToCents(txn.amount)
      if (dateText === null || cents === null || cents === 0) {
        failedRows.push(rowNo)
        return
      }

      const fields: Record<string, string> = {
        交易时间: dateText,
        '金额(元)': centsToYuan(Math.abs(cents)),
        '收/支': cents < 0 ? '支出' : '收入',
      }

      const merchant = txn.name !== '' ? txn.name : txn.memo
      if (merchant !== '') fields['交易对方'] = merchant
      if (txn.memo !== '' && txn.memo !== merchant) fields['商品'] = txn.memo
      if (txn.fitid !== '') fields['交易号'] = txn.fitid
      if (txn.check !== '') fields['备注'] = txn.check
      if (txn.type !== '') fields['交易类型'] = txn.type
      if (currency !== '') fields['币种'] = currency

      records.push({ batchId, rowNo, fields, rawText: block.slice(0, 500) })
    })

    if (records.length === 0) warnings.push(t('warn.ofx.noRows'))
    return { source: SOURCE, confidence, records, warnings, failedRows }
  }
}

/** 测试与调用方共用的标签列表（导出只为说明结构，避免外部重复抄） */
export const OFX_TAGS: readonly string[] = TRN_FIELDS
