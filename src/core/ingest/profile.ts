/**
 * 自建来源解析器：按用户的「来源档案」读一份导出。
 *
 * 与内置解析器的分工：
 * - 内置：表头、形态、符号约定都写死在代码里，跟随插件升级
 * - 自建：识别规则与解析规则由用户给，存在设置里（不进账本）
 *
 * 嗅探上限 0.88：低于支付宝（0.95 / 0.8）与微信（0.90），
 * 避免用户建了一个宽泛的来源后把平台账单抢走；同分时内置在数组前面，
 * 由 `createParsers` 的顺序兜底。
 *
 * 解析器**负责把日期与金额归一好**再交给下游：`to-txn` 只认
 * `YYYY-MM-DD HH:mm:ss` 与正数金额，这里不把歧义往下传。
 */

import { foldAmount, type AmountShape } from './amount-shape'
import { canonHeader, stripNonUniqueId } from './columns'
import { normalizeDateText, resolveDayOrder } from './dates'
import { excelSerialToText, readRowSet } from './rows'
import { centsToYuan } from '../normalize/money'
import { t } from '../../i18n/strings'

import type {
  AmountSign,
  CustomSourceId,
  DayOrder,
  ParseInput,
  ParseResult,
  Parser,
  RawRecord,
  SourceId,
} from '../model/types'

/** 统一字段：持久化用英文键，写入 RawRecord 时换成现有中文键 */
export type CanonicalField =
  | 'occurredAt'
  | 'amount'
  | 'debit'
  | 'credit'
  | 'outflow'
  | 'inflow'
  | 'merchant'
  | 'description'
  | 'flow'
  | 'status'
  | 'externalId'
  | 'note'
  | 'account'
  | 'payMethod'
  | 'tradeType'

/** 用户自建的来源档案（存在插件设置里） */
export interface CustomSourceProfile {
  /** `custom:` + 8 位；创建后不可变 */
  id: CustomSourceId
  name: string
  enabled: boolean
  /** 识别：文件名或前 6 行出现任一词 */
  keywords: string[]
  /** 识别：表头必须出现的原文列名 */
  headers: string[]
  amountShape: AmountShape
  amountSign: AmountSign
  dayOrder: DayOrder
  decimalComma: boolean
  delimiter: 'auto' | ',' | ';' | '\t'
  /** null = 跟账本本位币（多币种落地前先忽略） */
  currency: string | null
  /** 统一字段 → 表头原文 */
  columns: Partial<Record<CanonicalField, string>>
}

/** 关键词 + 表头指纹双中；上限必须低于平台解析器 */
const CONFIDENCE_BOTH = 0.88
const CONFIDENCE_KEYWORD = 0.7
const CONFIDENCE_HEADER = 0.6

/** 表头最多往下找多少行（QBO 报表前面有标题与日期区间） */
const MAX_SCAN = 40

/** 识别时看前几行 */
const MARKER_ROWS = 6

/** 日期顺序判定最多取多少行 */
const SAMPLE_ROWS = 200

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value.trim()
}

/** 档案里配了哪些列（去掉空值） */
function mappedColumns(profile: CustomSourceProfile): [CanonicalField, string][] {
  const out: [CanonicalField, string][] = []
  for (const [field, name] of Object.entries(profile.columns)) {
    const text = nonEmpty(name)
    if (text !== undefined) out.push([field as CanonicalField, text])
  }
  return out
}

/**
 * 找表头行：档案写了 `headers` 就按它全部命中；
 * 没写就退而要求至少两列映射的列名能对上（至少 1 列时放宽到 1）。
 */
function findProfileHeader(rows: string[][], profile: CustomSourceProfile): number | null {
  const required = profile.headers.map((name) => canonHeader(name)).filter((name) => name !== '')
  const mapped = mappedColumns(profile).map(([, name]) => canonHeader(name))
  const limit = Math.min(rows.length, MAX_SCAN)

  for (let index = 0; index < limit; index += 1) {
    const row = rows[index]
    if (row === undefined || row.every((cell) => cell.trim() === '')) continue
    const canon = row.map(canonHeader)

    if (required.length > 0) {
      if (required.every((name) => canon.includes(name))) return index
      continue
    }
    const hits = mapped.filter((name) => canon.includes(name)).length
    const need = Math.min(2, mapped.length)
    if (need > 0 && hits >= need) return index
  }
  return null
}

/** 关键词命中：文件名 + 前几行（含表头），小写比较 */
function keywordHit(input: ParseInput, rows: string[][], profile: CustomSourceProfile): boolean {
  const keywords = profile.keywords.map((word) => word.trim().toLowerCase()).filter((word) => word !== '')
  if (keywords.length === 0) return false
  const head = rows
    .slice(0, MARKER_ROWS)
    .map((row) => row.join(' '))
    .join(' ')
  const haystack = `${input.fileName} ${head}`.toLowerCase()
  return keywords.some((word) => haystack.includes(word))
}

/** 取某列的样本文本（判日期顺序用） */
function sampleColumn(rows: string[][], headerIndex: number, index: number | undefined): string[] {
  if (index === undefined) return []
  const values: string[] = []
  const last = Math.min(rows.length, headerIndex + 1 + SAMPLE_ROWS)
  for (let cursor = headerIndex + 1; cursor < last; cursor += 1) {
    const value = (rows[cursor] ?? [])[index]
    if (value !== undefined && value.trim() !== '') values.push(value.trim())
  }
  return values
}

export class ProfileParser implements Parser {
  readonly id: SourceId

  constructor(private readonly profile: CustomSourceProfile) {
    this.id = profile.id
  }

  /** 档案指定的分隔符在用户没显式选时生效 */
  private withDelimiter(input: ParseInput): ParseInput {
    if (this.profile.delimiter === 'auto') return input
    const chosen = input.options?.delimiter
    if (chosen !== undefined && chosen !== 'auto') return input
    return { ...input, options: { ...input.options, delimiter: this.profile.delimiter } }
  }

  sniff(input: ParseInput): number {
    try {
      const rows = readRowSet(this.withDelimiter(input)).rows
      const headerIndex = findProfileHeader(rows, this.profile)
      const header = headerIndex !== null
      const keyword = keywordHit(input, rows, this.profile)

      if (header && keyword) return CONFIDENCE_BOTH
      if (keyword) return CONFIDENCE_KEYWORD
      if (header) return CONFIDENCE_HEADER
      return 0
    } catch {
      return 0
    }
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const effective = this.withDelimiter(input)
    const { rows, warnings: rowWarnings, kind, date1904 } = readRowSet(effective)
    const warnings = [...rowWarnings]
    const confidence = this.sniff(input)
    const records: RawRecord[] = []
    const failedRows: number[] = []

    const headerIndex = findProfileHeader(rows, this.profile)
    if (headerIndex === null) {
      warnings.push(t('warn.profile.noHeader', { name: this.profile.name }))
      return { source: this.profile.id, confidence, records, warnings, failedRows }
    }

    const header = rows[headerIndex] ?? []
    const canonHeaderRow = header.map(canonHeader)

    /** 统一字段 → 列下标 */
    const indexOf = new Map<CanonicalField, number>()
    for (const [field, name] of mappedColumns(this.profile)) {
      const target = canonHeader(name)
      const index = canonHeaderRow.indexOf(target)
      if (index >= 0) indexOf.set(field, index)
    }

    const dateIndex = indexOf.get('occurredAt')
    if (dateIndex === undefined) {
      warnings.push(t('warn.profile.noHeader', { name: this.profile.name }))
      return { source: this.profile.id, confidence, records, warnings, failedRows }
    }

    const dayOrder = resolveDayOrder(
      sampleColumn(rows, headerIndex, dateIndex),
      effective.options?.dayOrder ?? this.profile.dayOrder,
    )
    const decimalComma = effective.options?.decimalComma ?? this.profile.decimalComma
    const amountSign = effective.options?.amountSign ?? this.profile.amountSign

    let skippedNoAmount = 0
    let skippedNoDate = 0

    for (let cursor = headerIndex + 1; cursor < rows.length; cursor += 1) {
      const cells = rows[cursor] ?? []
      const rowNo = cursor + 1

      if (cells.every((cell) => cell.trim() === '')) {
        failedRows.push(rowNo)
        continue
      }

      const cellOf = (field: CanonicalField): string => {
        const index = indexOf.get(field)
        return index === undefined ? '' : (cells[index] ?? '').trim()
      }

      const rawDate = cellOf('occurredAt')
      // xlsx 的日期列可能存的是 Excel 序列号（1900 / 1904 两种系统），
      // 先按序列号还原；还原不出（文本日期 / 越界数字）再走文本解析。
      // CSV 的纯数字时间不在此列，沿用原有预检口径。
      const serialText =
        kind === 'xlsx' ? excelSerialToText(rawDate, date1904 === true) : null
      const dateText =
        rawDate === '' ? null : (serialText ?? normalizeDateText(rawDate, dayOrder))
      if (dateText === null) {
        failedRows.push(rowNo)
        skippedNoDate += 1
        continue
      }

      const folded = foldAmount({
        shape: this.profile.amountShape,
        sign: amountSign,
        amount: cellOf('amount'),
        debit: cellOf('debit'),
        credit: cellOf('credit'),
        outflow: cellOf('outflow'),
        inflow: cellOf('inflow'),
        flag: cellOf('flow'),
        options: { decimalComma },
      })
      if (folded.cents === null) {
        failedRows.push(rowNo)
        skippedNoAmount += 1
        continue
      }

      const fields: Record<string, string> = {
        交易时间: dateText,
        '金额(元)': centsToYuan(folded.cents),
      }
      if (folded.flow !== '') fields['收/支'] = folded.flow

      const merchant = cellOf('merchant')
      if (merchant !== '') fields['交易对方'] = merchant

      const description = cellOf('description')
      if (description !== '') fields['商品'] = description

      const externalId = cellOf('externalId')
      if (externalId !== '') fields['交易号'] = externalId

      const note = cellOf('note')
      if (note !== '') fields['备注'] = note

      const status = cellOf('status')
      if (status !== '') fields['交易状态'] = status

      const payMethod = cellOf('payMethod') || cellOf('account')
      if (payMethod !== '') fields['支付方式'] = payMethod

      const tradeType = cellOf('tradeType')
      if (tradeType !== '') fields['交易类型'] = tradeType

      if (this.profile.currency !== null) fields['币种'] = this.profile.currency

      records.push({
        batchId,
        rowNo,
        fields,
        rawText: cells.join(',').slice(0, 500),
      })
    }

    // 卡号 / 账户号这类整列常量被误认成单号时，整批撤掉
    stripNonUniqueId(records)

    if (skippedNoAmount > 0) {
      warnings.push(t('warn.profile.noAmount', { n: skippedNoAmount }))
    }
    if (skippedNoDate > 0) {
      warnings.push(t('warn.profile.noDate', { n: skippedNoDate }))
    }
    if (records.length === 0) {
      warnings.push(t('warn.profile.noRows', { name: this.profile.name }))
    }

    return { source: this.profile.id, confidence, records, warnings, failedRows }
  }
}
