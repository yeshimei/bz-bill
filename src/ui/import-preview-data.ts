/**
 * 导入预览的数据准备：认来源、读表头、跑一遍解析。
 *
 * 刻意不放 `import-preview-modal.ts`：这里不碰 Obsidian、不画 DOM，
 * 只把字节变成「这个文件看起来是什么、前几行长什么样」，方便 Node 下直接测。
 */

import { isCashbookHeaders } from '../core/ingest/alipay'
import { createDefaultParsers } from '../core/ingest/index'
import { readRowSet } from '../core/ingest/rows'
import { sniffSource } from '../core/ingest/sniff'
import type { ParseInput, ParseOptions, Parser, SourceId } from '../core/model/types'
import { t } from '../i18n/strings'
import { sourceName } from './format'

export interface PreviewFile {
  name: string
  bytes: Uint8Array
}

export interface PreviewRow {
  fields: Record<string, string>
  rawText: string
}

export interface PreviewInfo {
  fileName: string
  guessed: SourceId | null
  confidence: number
  headers: string[]
  rows: PreviewRow[]
  failed: number
  note: string
  /** 支付宝记账本导出：表头有「记录时间 / 收支类型」，预览要标成记账本而不是交易明细 */
  cashbook: boolean
}

/** 下拉里的解析器名：支付宝 / 微信写全称，其余用来源名 */
export function previewParserName(id: SourceId): string {
  if (id === 'alipay') return t('preview.alipayName')
  if (id === 'wechat') return t('preview.wechatName')
  if (id === 'generic') return t('preview.genericName')
  return sourceName(id)
}

/** 文件名旁与「自动识别」里的来源名：记账本标格式，底层来源仍是 alipay */
export function previewSourceLabel(info: Pick<PreviewInfo, 'guessed' | 'cashbook'>): string {
  if (info.guessed === null) return t('preview.unknown')
  if (info.guessed === 'alipay' && info.cashbook) return t('preview.alipayCashbookName')
  return previewParserName(info.guessed)
}

/** 用户在预览里做的选择：来源 + 列映射 + 解析选项 */
export interface ImportChoice {
  source?: SourceId
  /** 统一字段名 → 表头原文 */
  columns?: Record<string, string>
  /** 文件级解析选项：日期序 / 符号约定 / 小数 / 分隔符 */
  options?: ParseOptions
}

/**
 * 合并预览选择并判断「还没选任何东西」。
 *
 * 三个字段任一非空都要留下 choice：只改「日期顺序 / 金额符号」时
 * source 与 columns 都是空的，旧判空会把刚设的 options 一起删掉，
 * 下拉框随即弹回 auto（评审 P1-6）。
 */
export function reduceChoice(
  prev: ImportChoice | undefined,
  patch: Partial<ImportChoice>,
): ImportChoice | undefined {
  const next: ImportChoice = { ...(prev ?? {}), ...patch }
  const columns = next.columns
  const options = next.options
  const empty =
    next.source === undefined &&
    (columns === undefined || Object.keys(columns).length === 0) &&
    (options === undefined || Object.keys(options).length === 0)
  return empty ? undefined : next
}

/** 文件体积：预览卡片的第二行只放得下三小段，保持短 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export async function previewOf(
  file: PreviewFile,
  parsers: Parser[] = createDefaultParsers(),
  options?: ParseOptions,
  forcedSource?: SourceId,
): Promise<PreviewInfo> {
  const input = {
    fileName: file.name,
    bytes: file.bytes,
    ...(options === undefined ? {} : { options }),
  }
  const sniffed = sniffSource(input, parsers)
  // 用户在来源下拉里手选后必须按那个解析器重跑：否则表格还是嗅探器的
  // 结果，预览与实际导入对不上（评审 P1-17）。
  const parser =
    forcedSource === undefined
      ? sniffed.parser
      : (parsers.find((item) => item.id === forcedSource) ?? sniffed.parser)
  const headers = guessHeaders(input)
  const cashbook = parser !== null && parser.id === 'alipay' && isCashbookHeaders(headers)

  if (parser === null) {
    return {
      fileName: file.name,
      guessed: null,
      confidence: 0,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.manualNote'),
      cashbook: false,
    }
  }

  // 手选来源后置信度也要按该解析器重算；嗅探路径直接用嗅探结果
  const confidence = forcedSource === undefined ? sniffed.confidence : sniffScore(parser, input)

  try {
    const parsed = await parser.parse(input, 'preview')
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence,
      headers,
      rows: parsed.records.map((record) => ({
        fields: record.fields,
        rawText: record.rawText,
      })),
      failed: parsed.failedRows.length,
      note: parsed.warnings.slice(0, 2).join(t('common.listSep')),
      cashbook,
    }
  } catch (error) {
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.parseFail', {
        reason: error instanceof Error ? error.message : String(error),
      }),
      cashbook,
    }
  }
}

/** 手选来源后重新算置信度：表格的「已识别」分数也要跟着来源变 */
function sniffScore(parser: Parser, input: ParseInput): number {
  try {
    return parser.sniff(input)
  } catch {
    return 0
  }
}

/** 表头行猜法：前 40 行里非空单元格最多的一行（说明行通常只有一格）
 *
 * 40 与通用解析器的 findHeader 上限一致：表头在第 21 行的账单也要能
 * 给列映射拿到真正的列名，不能退成第一行说明文字。
 */
function guessHeaders(input: { fileName: string; bytes: Uint8Array }): string[] {
  try {
    const { rows } = readRowSet(input)
    let best: string[] = []
    for (const row of rows.slice(0, 40)) {
      const cells = row.map((cell) => cell.trim()).filter((cell) => cell !== '')
      if (cells.length > best.length) best = cells
    }
    return best
  } catch {
    return []
  }
}
