/**
 * 支付宝账单解析器。
 *
 * 支持两种导出：
 * - **交易明细**：有「交易号 / 交易订单号」，12 列，带交易状态与退款列；
 * - **记账本**（`cashbook_record_*.csv`）：8/9 列，没有交易号，表头是
 *   `记录时间,分类,收支类型,金额,备注,账户,来源,标签`。记账本把个人转账
 *   写成「收入 / 支出」，这里按「转账-XXX / 小荷包」收敛成不计收支，
 *   与交易明细的口径保持一致。
 *
 * 输入可能是：
 * - GBK 编码的 CSV（真实导出，前若干行是说明文字）
 * - ZIP（内含一个 .csv，可能是 GBK，也可能是 UTF-8）
 *
 * 职责边界：本模块只负责「文件字节 → RawRecord[]」，不做归一化、不判
 * flowType、不转金额单位（分）。这些都在 normalize/ 里完成。
 *
 * 行号约定：rowNo 是【解码后文本的物理行号】（1 起），说明行、表头行
 * 都算在内，方便拿原始文件对照排查。
 */

import { unzipSync } from 'fflate'
import Papa from 'papaparse'

import { parseAmountToCents } from '../normalize/money'
import { t } from '../../i18n/strings'
import { currencyUnit } from '../ledger/currency'
import { cashbookCounterparty } from './cashbook-note'
import { normalizeNewlines } from './rows'

import type { ParseInput, ParseResult, Parser, RawRecord, SourceId } from '../model/types'

const SOURCE: SourceId = 'alipay'

/** 表头定位关键词：同时出现的行才可能是表头 */
const AMOUNT_KEYWORD = '金额'

/**
 * 交易号列的几种写法。
 *
 * 老版导出是「交易号」，2026 版改成了「交易订单号」——后者**不含**「交易号」
 * 这个子串，用旧的 `includes('交易号')` 会让新版账单的表头一行都命中不了，
 * 嗅探直接 0 分，导入时只看到「认不出来源」。
 */
const TXN_ID_PATTERN = /交易号|交易订单号|支付宝交易号/

/** 表头里可以作为「交易号」列的名字，按优先级 */
const TXN_ID_COLUMNS: readonly string[] = ['交易号', '支付宝交易号', '交易订单号']

const REPLACEMENT_CHAR = '\uFFFD'

/** 一条 warning 里最多列几处问题，避免大文件刷屏 */
const MAX_LISTED = 5

/**
 * 逐行解析的坏行收集器。记账本与交易明细两套解析器共用同一套口径：
 * 坏行进 failedRows、计数累加、只有前 MAX_LISTED 条写成 warning。
 */
function createRowProblemTracker(warnings: string[]) {
  const failedRows: number[] = []
  let problems = 0
  let extraColumns = 0

  return {
    failedRows,
    note(lineNo: number, message: string): void {
      failedRows.push(lineNo)
      problems += 1
      if (problems <= MAX_LISTED) warnings.push(message)
    },
    noteExtraColumns(lineNo: number, width: number, have: number): void {
      extraColumns += 1
      if (extraColumns <= MAX_LISTED) {
        warnings.push(t('warn.row.extraCols', { line: lineNo, n: have - width }))
      }
    },
    get problems(): number {
      return problems
    },
    get extraColumns(): number {
      return extraColumns
    },
  }
}

// ============================================================
// 解码 / 解压
// ============================================================

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 先按 UTF-8 解；只有「确实不是合法 UTF-8」且 GBK 解出来明显更干净时才用 GBK。
 *
 * 旧实现只要出现一个 U+FFFD 就整份重解：合法 UTF-8 文本里自带一个真正的
 * U+FFFD（用户昵称、商品名里常有）会被当成 GBK 解成乱码，中文表头全错。
 */
function decodeBytes(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8').decode(bytes)
  if (!utf8.includes(REPLACEMENT_CHAR) || isValidUtf8(bytes)) {
    return stripBom(utf8)
  }

  const gbk = new TextDecoder('gbk').decode(bytes)
  return stripBom(replacementRatio(gbk) < replacementRatio(utf8) ? gbk : utf8)
}

/** 字节序列是否是合法 UTF-8（合法时，文本里的 U+FFFD 是原文自带，不能重解） */
function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** 替换字符占比，用来比较两种解码谁更干净 */
function replacementRatio(text: string): number {
  if (text.length === 0) return 0
  let count = 0
  for (const char of text) {
    if (char === REPLACEMENT_CHAR) count += 1
  }
  return count / text.length
}

function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
}

interface ZipCsv {
  name: string
  data: Uint8Array
}

/** 从 zip 里取第一个 .csv（按压缩包内顺序），不是 zip 或没有 csv 返回 null */
function firstCsvInZip(bytes: Uint8Array): ZipCsv | null {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    return null
  }
  for (const name of Object.keys(entries)) {
    if (!/\.csv$/i.test(name)) continue
    if (/(^|\/)__MACOSX\//.test(name)) continue
    const data = entries[name]
    if (!data) continue
    return { name, data }
  }
  return null
}

interface DecodedInput {
  /** 拿不到文本时为 null（例如 zip 里没有 csv） */
  text: string | null
  warnings: string[]
}

function readInput(input: ParseInput): DecodedInput {
  const warnings: string[] = []

  if (looksLikeZip(input.bytes)) {
    const csv = firstCsvInZip(input.bytes)
    if (!csv) {
      return { text: null, warnings: [t('warn.zip.noCsv')] }
    }
    warnings.push(t('warn.zip.read', { name: csv.name }))
    return { text: normalizeNewlines(decodeBytes(csv.data)), warnings }
  }

  return { text: normalizeNewlines(decodeBytes(input.bytes)), warnings }
}

// ============================================================
// 嗅探
// ============================================================

/** 按表头关键词打分，不依赖文件名 */
function confidenceOfText(text: string): number {
  if (text === '') return 0
  // 记账本的表头没有交易号，必须放在交易明细的 TXN_ID_PATTERN 之前判断
  if (findCashbookHeaderIndex(splitLines(text).lines) >= 0) return 0.95
  if (!TXN_ID_PATTERN.test(text)) return 0
  // 商家订单号 + 商品名称/商品说明：支付宝账单的固定组合，其余 App 不会同时有
  if (
    text.includes('商家订单号') &&
    (text.includes('商品名称') || text.includes('商品说明'))
  ) {
    return 0.95
  }
  if (text.includes(AMOUNT_KEYWORD)) return 0.8
  return 0
}

// ============================================================
// 文本工具
// ============================================================

interface TextLines {
  lines: string[]
  /** 每行在原文中的起始偏移 */
  starts: number[]
}

function splitLines(text: string): TextLines {
  const lines: string[] = []
  const starts: number[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code !== 10 && code !== 13) continue
    lines.push(text.slice(start, i))
    starts.push(start)
    if (code === 13 && text.charCodeAt(i + 1) === 10) i += 1
    start = i + 1
  }
  lines.push(text.slice(start))
  starts.push(start)
  return { lines, starts }
}

/** 真实表头独有的列名，用来把说明文字行和真表头区分开 */
const HEADER_HINTS: readonly string[] = [
  '收/支',
  '交易状态',
  '交易对方',
  '商品名称',
  '商品说明',
  '交易分类',
  '对方账号',
]

/**
 * 候选表头行的得分：同时含「交易号」「金额」且带分隔符是硬条件，
 * 再按真实表头独有的列名加分。
 *
 * 说明行里偶尔也会写「交易号,金额」，但它们不会有 收/支 / 交易状态 /
 * 交易对方 这些列，打分会把真表头顶上去；一个都没有时仍可能误判，
 * 但那时会走「没有金额列 / 没有数据行」的 warning 分支，不再整批抛错。
 */
function scoreHeaderLine(line: string): number {
  if (!TXN_ID_PATTERN.test(line) || !line.includes(AMOUNT_KEYWORD)) return -1
  if (!line.includes(',') && !line.includes('\t')) return -1

  let score = 1
  for (const hint of HEADER_HINTS) {
    if (line.includes(hint)) score += 2
  }
  return score
}

/** 找到最像表头的一行（分数最高，同分取先出现的）；找不到返回 -1 */
function findHeaderIndex(lines: string[]): number {
  let bestIndex = -1
  let bestScore = 0
  for (let i = 0; i < lines.length; i += 1) {
    const score = scoreHeaderLine(lines[i] ?? '')
    if (score > bestScore) {
      bestIndex = i
      bestScore = score
    }
  }
  return bestIndex
}

// ============================================================
// 记账本表头
// ============================================================

/** 记账本表头：没有交易号，靠这组列名识别（8 列与 9 列两种导出都覆盖） */
const CASHBOOK_HEADER_COLUMNS: readonly string[] = [
  '记录时间',
  '分类',
  '收支类型',
  '金额',
  '备注',
  '账户',
  '来源',
  '标签',
]

/** 三个列名同时出现才认，避免把说明文字里单独提到的「金额」当成表头 */
const CASHBOOK_REQUIRED_COLUMNS: readonly string[] = ['记录时间', '收支类型', '金额']

/** 传入的是已拆开的表头单元格：三个记账本列名同时出现才算 */
function matchesCashbookColumns(cells: readonly string[]): boolean {
  const names = cells.map((cell) => normalizeHeaderName(cell))
  return CASHBOOK_REQUIRED_COLUMNS.every((name) => names.includes(name))
}

/** 预览层判断一个表头是不是记账本；与解析器共用同一组必含列，避免各认一套 */
export function isCashbookHeaders(headers: readonly string[]): boolean {
  return matchesCashbookColumns(headers)
}

/** 一行按逗号/制表符拆开后，是否是记账本表头；是则返回列名 */
function cashbookHeaderCells(line: string): string[] | null {
  if (!line.includes(',') && !line.includes('\t')) return null
  const cells = line.split(/[,\t]/).map((cell) => normalizeHeaderName(cell))
  return matchesCashbookColumns(cells) ? cells : null
}

/** 记账本表头得分：必含三列，再按可选的记账本列名加分 */
function scoreCashbookHeaderLine(line: string): number {
  const cells = cashbookHeaderCells(line)
  if (cells === null) return 0
  let score = 1
  for (const name of CASHBOOK_HEADER_COLUMNS) {
    if (cells.includes(name)) score += 1
  }
  return score
}

/** 找到记账本表头；找不到返回 -1 */
function findCashbookHeaderIndex(lines: string[]): number {
  let bestIndex = -1
  let bestScore = 0
  for (let i = 0; i < lines.length; i += 1) {
    const score = scoreCashbookHeaderLine(lines[i] ?? '')
    if (score > bestScore) {
      bestIndex = i
      bestScore = score
    }
  }
  return bestIndex
}

/** 表头行里制表符比逗号多就按 TSV 解析，否则按 CSV */
function detectDelimiter(headerLine: string): string {
  const tabs = headerLine.split('\t').length - 1
  const commas = headerLine.split(',').length - 1
  return tabs > commas ? '\t' : ','
}

function countLineBreaks(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 13) {
      count += 1
      if (text.charCodeAt(i + 1) === 10) i += 1
    } else if (code === 10) {
      count += 1
    }
  }
  return count
}

/** 去掉开头的空行（papaparse 会跳过这些行，但物理行号要算上） */
function dropLeadingBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/g, '')
}

/** 表头名只做最小清理，保留原始列名（金额（元）、收/支 等） */
function normalizeHeaderName(name: string): string {
  return stripBom(name).trim()
}

/** 只用于匹配列语义，不用于 fields 的键 */
function columnKey(name: string): string {
  return name
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
}

/** 金额列：`金额（元）` / `金额(元)` / `金额`，以及改过名的 `交易金额（元）` */
const AMOUNT_COLUMN_RE = /^(?:交易)?金额(?:\(元\))?$/

// ============================================================
// CSV 扫描
// ============================================================

interface ScannedRow {
  lineNo: number
  cells: string[]
  rawText: string
}

interface ScanResult {
  headerCells: string[]
  rows: ScannedRow[]
}

/**
 * 用 papaparse 的 step 模式扫表头之后的文本。
 * meta.cursor 是「已消费到的原文偏移」，据此还原每条记录的原始行文本与
 * 物理行号（包括被 skipEmptyLines 跳过的空行、以及引号内的换行）。
 */
function scanCsv(body: string, headerLineNo: number, delimiter: string): ScanResult {
  let headerCells: string[] = []
  const rows: ScannedRow[] = []
  let lineNo = headerLineNo
  let prev = 0

  Papa.parse<string[]>(body, {
    header: false,
    delimiter,
    newline: '\n',
    skipEmptyLines: 'greedy',
    step: (results) => {
      const cursor = results.meta.cursor
      const chunk = body.slice(prev, cursor)
      prev = cursor

      const totalBreaks = countLineBreaks(chunk)
      const record = dropLeadingBlankLines(chunk)
      const innerBreaks = countLineBreaks(record)
      const rowLineNo = lineNo + (totalBreaks - innerBreaks)
      lineNo += totalBreaks

      const cells = Array.isArray(results.data) ? results.data : []

      if (headerCells.length === 0) {
        headerCells = cells
        return
      }

      rows.push({
        lineNo: rowLineNo,
        cells,
        rawText: record.replace(/(?:\r\n|\n|\r)+$/, ''),
      })
    },
  })

  return { headerCells, rows }
}

// ============================================================
// 记账本解析
// ============================================================

/**
 * 记账本把个人转账记成「收入 / 支出」，和交易明细的「不计收支」口径不一致。
 *
 * 只收敛平台自己写明的个人往来：
 * - `转账-亲妈` / `转账-冰玉`：备注以「转账-」开头；
 * - `支付宝小荷包-转入`：自己账户之间搬运。
 *
 * 社保费、淘宝提现这类有明确用途的「转账」保持原方向——它们不是往来，
 * 一刀切成不计收支会把真实支出/收入也删掉。
 */
function cashbookFlow(flow: string, category: string, note: string): string {
  if (category === '转账' && (note.startsWith('转账-') || note.includes('小荷包'))) {
    return '不计收支'
  }
  return flow
}

/** 记账本：列名固定，直接收敛成交易明细的字段名，归一化层无需改代码 */
function parseCashbook(
  text: string,
  lines: string[],
  starts: number[],
  headerIndex: number,
  batchId: string,
  confidence: number,
  warnings: string[],
): ParseResult {
  const headerLineNo = headerIndex + 1
  const headerLine = lines[headerIndex] ?? ''
  if (headerLineNo > 1) {
    warnings.push(t('warn.header.skip', { line: headerLineNo, n: headerLineNo - 1 }))
  }

  const body = text.slice(starts[headerIndex] ?? 0)
  const { headerCells, rows } = scanCsv(body, headerLineNo, detectDelimiter(headerLine))
  const headers = headerCells.map(normalizeHeaderName)

  if (headers.length === 0) {
    warnings.push(t('warn.alipay.emptyHeader'))
    return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
  }

  const keys = headers.map(columnKey)
  const columnOf = (name: string): number => keys.indexOf(name)
  const timeCol = columnOf('记录时间')
  const flowCol = columnOf('收支类型')
  const amountCol = columnOf('金额')
  const categoryCol = columnOf('分类')
  const noteCol = columnOf('备注')
  const accountCol = columnOf('账户')

  if (timeCol < 0 || flowCol < 0 || amountCol < 0) {
    warnings.push(t('warn.alipay.noHeader'))
    return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
  }

  // 9 列导出的表头末尾带一个没有名字的空列。列宽按有效列算，
  // 否则数据行只要没写末尾那个逗号，就会被整行判成「列数不足」丢掉。
  let width = headers.length
  while (width > 0 && (headers[width - 1] ?? '') === '') width -= 1

  const records: RawRecord[] = []
  const tracker = createRowProblemTracker(warnings)

  for (const row of rows) {
    const cells = row.cells.slice()
    while (cells.length > width && (cells[cells.length - 1] ?? '') === '') cells.pop()

    if (cells.length < width) {
      tracker.note(
        row.lineNo,
        t('warn.row.tooFewCols', {
          line: row.lineNo,
          got: cells.length,
          want: width,
        }),
      )
      continue
    }
    // 有内容的额外列保留数据，只记 warning
    if (cells.length > width) {
      tracker.noteExtraColumns(row.lineNo, width, cells.length)
    }

    const cell = (column: number): string =>
      column < 0 ? '' : (cells[column] ?? '')
    const amount = cell(amountCol).trim()
    if (amount === '') {
      tracker.note(row.lineNo, t('warn.row.emptyAmount', { line: row.lineNo }))
      continue
    }

    const amountCents = parseAmountToCents(amount)
    if (amountCents !== null && amountCents < 0) {
      tracker.note(
        row.lineNo,
        t('warn.row.negativeAmount', { line: row.lineNo, amount }),
      )
      continue
    }

    const category = cell(categoryCol).trim()
    const note = cell(noteCol).trim()
    records.push({
      batchId,
      rowNo: row.lineNo,
      fields: {
        '交易时间': cell(timeCol).trim(),
        '金额': amount,
        '收/支': cashbookFlow(cell(flowCol).trim(), category, note),
        '交易分类': category,
        // 记账本没有商户列，按备注里的平台前缀 / 转账对象 / 店铺后缀还原，
        // 让归一化层与交易明细走同一套字段名
        '交易对方': cashbookCounterparty(note),
        '商品说明': note,
        '收/付款方式': cell(accountCol).trim(),
      },
      rawText: row.rawText,
    })
  }

  if (tracker.problems > MAX_LISTED) {
    warnings.push(
      t('warn.alipay.moreProblems', { n: tracker.problems - MAX_LISTED, total: tracker.problems }),
    )
  }
  if (tracker.extraColumns > MAX_LISTED) {
    warnings.push(t('warn.alipay.moreExtra', { n: tracker.extraColumns - MAX_LISTED }))
  }
  if (records.length === 0) {
    warnings.push(t('warn.alipay.noRows'))
  }

  return { source: SOURCE, confidence, records, warnings, failedRows: tracker.failedRows }
}

// ============================================================
// Parser
// ============================================================

export class AlipayParser implements Parser {
  readonly id: SourceId = SOURCE

  sniff(input: ParseInput): number {
    const { text } = readInput(input)
    if (text === null) return 0
    return confidenceOfText(text)
  }

  async parse(input: ParseInput, batchId: string): Promise<ParseResult> {
    const { text, warnings } = readInput(input)

    if (text === null) {
      return { source: SOURCE, confidence: 0, records: [], warnings, failedRows: [] }
    }

    const confidence = confidenceOfText(text)
    const { lines, starts } = splitLines(text)

    // 记账本优先：它没有交易号，走 findHeaderIndex 一定找不到表头
    const cashbookHeaderIndex = findCashbookHeaderIndex(lines)
    if (cashbookHeaderIndex >= 0) {
      return parseCashbook(
        text,
        lines,
        starts,
        cashbookHeaderIndex,
        batchId,
        confidence,
        warnings,
      )
    }

    const headerIndex = findHeaderIndex(lines)

    // 解析器可以整份解析失败，但不能整批抛错：找不到表头时返回空结果 + warning，
    // 让用户看得到文件、也看得到原因。
    if (headerIndex < 0) {
      warnings.push(t('warn.alipay.noHeader'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }

    const headerLineNo = headerIndex + 1
    const headerLine = lines[headerIndex] ?? ''
    if (headerLineNo > 1) {
      warnings.push(t('warn.header.skip', { line: headerLineNo, n: headerLineNo - 1 }))
    }

    const body = text.slice(starts[headerIndex] ?? 0)
    const { headerCells, rows } = scanCsv(body, headerLineNo, detectDelimiter(headerLine))
    const headers = headerCells.map(normalizeHeaderName)

    if (headers.length === 0) {
      warnings.push(t('warn.alipay.emptyHeader'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }

    const keys = headers.map(columnKey)
    const amountCol = keys.findIndex((key) => AMOUNT_COLUMN_RE.test(key))
    if (amountCol < 0) {
      warnings.push(t('warn.alipay.noAmount'))
      return { source: SOURCE, confidence, records: [], warnings, failedRows: [] }
    }
    const txnIdCol = keys.findIndex((key) => TXN_ID_COLUMNS.includes(key))
    if (txnIdCol < 0) {
      warnings.push(t('warn.alipay.noId'))
    }
    const refundCol = keys.findIndex((key) => /^成功退款(?:\(元\))?$/.test(key))

    // 同名列只保留第一列：后一列覆盖前一列会让整表字段错位
    const keepColumn: boolean[] = headers.map(() => true)
    const seenHeaders = new Set<string>()
    let duplicateHeaders = 0
    for (let column = 0; column < headers.length; column += 1) {
      const name = headers[column] ?? `列${column + 1}`
      if (seenHeaders.has(name)) {
        keepColumn[column] = false
        duplicateHeaders += 1
        if (duplicateHeaders <= MAX_LISTED) {
          warnings.push(t('warn.header.dupColumn', { name, col: column + 1 }))
        }
        continue
      }
      seenHeaders.add(name)
    }

    const records: RawRecord[] = []
    const tracker = createRowProblemTracker(warnings)
    let refundNotices = 0

    for (const row of rows) {
      // 列数少于表头：这一行确实坏了，后面的字段对不上
      if (row.cells.length < headers.length) {
        tracker.note(
          row.lineNo,
          t('warn.row.tooFewCols', {
            line: row.lineNo,
            got: row.cells.length,
            want: headers.length,
          }),
        )
        continue
      }
      // 列数多于表头：真实导出末尾可能带空列，保留数据，只记 warning
      if (row.cells.length > headers.length) {
        tracker.noteExtraColumns(row.lineNo, headers.length, row.cells.length)
      }

      const fields: Record<string, string> = {}
      for (let i = 0; i < headers.length; i += 1) {
        if (keepColumn[i] !== true) continue
        fields[headers[i] ?? `列${i + 1}`] = row.cells[i] ?? ''
      }

      // 交易号允许为空（部分转账/资金类记录），集成层把 externalId 置 null 走指纹兜底。
      // 解析器只拦「金额为空 / 金额为负」这两种，避免丢数据。
      const amount = (fields[headers[amountCol] ?? ''] ?? '').trim()
      if (amount === '') {
        tracker.note(row.lineNo, t('warn.row.emptyAmount', { line: row.lineNo }))
        continue
      }

      const amountCents = parseAmountToCents(amount)
      // 负数可能是退款、冲正或导出错误，不猜方向；归一化层同样会拒绝
      if (amountCents !== null && amountCents < 0) {
        tracker.note(
          row.lineNo,
          t('warn.row.negativeAmount', { line: row.lineNo, amount }),
        )
        continue
      }

      // 「成功退款（元）」> 0：先给一条 warning 让用户知道这笔不是普通消费。
      // 全额 / 部分退款的落地标记在归一化层（to-txn.ts）完成。
      if (refundCol >= 0) {
        const refundRaw = (fields[headers[refundCol] ?? ''] ?? '').trim()
        const refundCents = parseAmountToCents(refundRaw)
        if (refundCents !== null && refundCents > 0 && amountCents !== null) {
          refundNotices += 1
          if (refundNotices <= MAX_LISTED) {
            const kind = t(refundCents >= amountCents ? 'warn.refundKind.full' : 'warn.refundKind.partial')
            warnings.push(
              t('warn.row.refund', {
                line: row.lineNo,
                kind,
                refund: refundRaw,
                amount,
                cur: currencyUnit(),
              }),
            )
          }
        }
      }

      records.push({ batchId, rowNo: row.lineNo, fields, rawText: row.rawText })
    }

    if (refundNotices > MAX_LISTED) {
      warnings.push(t('warn.alipay.moreRefund', { n: refundNotices - MAX_LISTED }))
    }
    if (tracker.problems > MAX_LISTED) {
      warnings.push(
        t('warn.alipay.moreProblems', { n: tracker.problems - MAX_LISTED, total: tracker.problems }),
      )
    }
    if (tracker.extraColumns > MAX_LISTED) {
      warnings.push(t('warn.alipay.moreExtra', { n: tracker.extraColumns - MAX_LISTED }))
    }
    if (records.length === 0) {
      warnings.push(t('warn.alipay.noRows'))
    }

    return { source: SOURCE, confidence, records, warnings, failedRows: tracker.failedRows }
  }
}
