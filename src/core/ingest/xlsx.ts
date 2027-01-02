/**
 * 极简 xlsx 读取器
 *
 * xlsx 本质是一个 zip，核心数据在 `xl/worksheets/sheetN.xml`，字符串多半放在
 * `xl/sharedStrings.xml`。本模块只做「xlsx 字节 → 二维字符串矩阵」：
 *
 * - 不认样式（金额的 ¥ 格式、日期的显示格式都不管，单元格是数字就返回数字原文）
 * - 不处理合并单元格（合并区域的非左上角单元格本来就缺失，补 '' 即可）
 * - 公式只取缓存的 `<v>`，不计算公式
 *
 * 单元格类型：
 * - `t="s"`         共享字符串索引，查 sharedStrings
 * - `t="inlineStr"` 内联字符串，取 `<is><t>`（富文本会拼所有 `<t>`）
 * - 其它（含无 t）   普通值，取 `<v>`
 *
 * 行/列都按 `r="A1"` 的引用占位：数据可能跳行、跳列，缺失的位置补 ''，
 * 这样上层拿到的下标 + 1 就是 Excel 里的物理行号。
 */

import { strFromU8, unzipSync } from 'fflate'

import { t } from '../../i18n/strings'

const WORKBOOK_PATH = 'xl/workbook.xml'
const WORKBOOK_RELS_PATH = 'xl/_rels/workbook.xml.rels'
const SHARED_STRINGS_PATH = 'xl/sharedStrings.xml'

/** Excel 规范上限：1048576 行 × 16384 列（XFD） */
const MAX_ROW_NUMBER = 1_048_576
const MAX_COLUMN_COUNT = 16_384

/** 同类 warning 最多收集几条，避免畸形文件把 warnings 撑爆 */
const MAX_WARNINGS = 5

// ============================================================
// XML 小工具（够用即可，不做通用解析）
// ============================================================

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** 解码五个预定义实体 + 数字字符引用（&#10; / &#x0A;） */
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return NAMED_ENTITIES[body] ?? whole
  })
}

type XmlAttrs = Record<string, string>

function parseAttrs(source: string): XmlAttrs {
  const attrs: XmlAttrs = {}
  const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(source)) !== null) {
    const name = match[1]
    if (name === undefined) continue
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? '')
  }
  return attrs
}

interface XmlElement {
  attrs: XmlAttrs
  inner: string
}

/** 找起始标签的结束 `>`，跳过属性值引号里的 `>` */
function findTagEnd(xml: string, from: number): number {
  let quote = ''
  for (let i = from; i < xml.length; i += 1) {
    const char = xml[i]
    if (quote !== '') {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '>') return i
  }
  return -1
}

/**
 * 逐个产出同名元素的属性与内部文本。
 *
 * xlsx 里 `<t>` / `<si>` / `<row>` / `<c>` 都不会同名嵌套，所以从起始标签
 * 往后找第一个同名闭合标签即可；自闭合标签的内部文本为空。
 */
function* findElements(xml: string, name: string): Generator<XmlElement> {
  const openRe = new RegExp(`<${name}(?=[\\s/>])`, 'g')
  let match: RegExpExecArray | null
  while ((match = openRe.exec(xml)) !== null) {
    const attrsStart = match.index + match[0].length
    const tagEnd = findTagEnd(xml, attrsStart)
    if (tagEnd < 0) throw new Error(t('warn.xlsx.unclosedTag', { tag: name }))

    const attrsText = xml.slice(attrsStart, tagEnd)
    if (attrsText.trimEnd().endsWith('/')) {
      yield { attrs: parseAttrs(attrsText), inner: '' }
      openRe.lastIndex = tagEnd + 1
      continue
    }

    const closeAt = xml.indexOf(`</${name}>`, tagEnd + 1)
    if (closeAt < 0) throw new Error(t('warn.xlsx.missingClose', { tag: name }))
    yield { attrs: parseAttrs(attrsText), inner: xml.slice(tagEnd + 1, closeAt) }
    openRe.lastIndex = closeAt + name.length + 3
  }
}

/** 拼一个节点里所有 `<t>` 的文本（富文本 `<r><t>` 也适用） */
function collectText(xml: string): string {
  let text = ''
  for (const element of findElements(xml, 't')) text += decodeEntities(element.inner)
  return text
}

/** 取第一个 `<v>` 的文本，没有则空串 */
function collectValue(xml: string): string {
  for (const element of findElements(xml, 'v')) return decodeEntities(element.inner)
  return ''
}

// ============================================================
// 工作簿定位
// ============================================================

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readXml(files: Record<string, Uint8Array>, path: string): string | null {
  const data = files[path]
  return data === undefined ? null : strFromU8(data)
}

function normalizeZipPath(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join('/')
}

/** 一个工作表：名字保留 workbook.xml 里的原文，rows 与 readXlsxRows 同口径 */
export interface XlsxSheet {
  name: string
  rows: string[][]
}

interface SheetSpec {
  name: string
  path: string
}

/** workbook.xml 的 r:id → rels 里的 Target（相对 xl/ 的路径） */
function relationshipTargets(files: Record<string, Uint8Array>): Map<string, string> {
  const targets = new Map<string, string>()
  const relsXml = readXml(files, WORKBOOK_RELS_PATH)
  if (relsXml === null) return targets

  for (const rel of findElements(relsXml, 'Relationship')) {
    const id = rel.attrs['Id']
    const target = rel.attrs['Target']
    if (id === undefined || target === undefined) continue
    const normalized = normalizeZipPath(target)
    targets.set(id, normalized.startsWith('xl/') ? normalized : `xl/${normalized}`)
  }
  return targets
}

/**
 * 解析 workbook 里所有 sheet 的路径，顺序与 workbook 一致。
 *
 * rels 缺失或单个 Target 对不上时，按同序号 Worksheet 兜底；这样
 * 老导出（只有 sheet1.xml）和新导出（多 sheet）都能读。
 */
function resolveSheetSpecs(files: Record<string, Uint8Array>, workbookXml: string): SheetSpec[] {
  const targets = relationshipTargets(files)
  const specs: SheetSpec[] = []

  let ordinal = 1
  for (const element of findElements(workbookXml, 'sheet')) {
    const name = element.attrs['name'] ?? t('warn.xlsx.unnamed')
    const relId = element.attrs['r:id']
    let path = relId === undefined ? undefined : targets.get(relId)
    if (path === undefined) {
      const fallback = `xl/worksheets/sheet${ordinal}.xml`
      if (files[fallback] !== undefined) path = fallback
    }
    ordinal += 1
    if (path === undefined || files[path] === undefined) continue
    if (!/^xl\/worksheets\/[^/]+\.xml$/i.test(path)) continue
    if (specs.some((spec) => spec.path === path)) continue
    specs.push({ name, path })
  }

  if (specs.length > 0) return specs

  // workbook 没有 sheet 节点或 rels 全坏时，按文件序号兜底。
  const anySheet = Object.keys(files)
    .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = /sheet(\d+)\.xml$/i.exec(a)?.[1]
      const nb = /sheet(\d+)\.xml$/i.exec(b)?.[1]
      if (na !== undefined && nb !== undefined) return Number(na) - Number(nb)
      return a.localeCompare(b)
    })[0]
  if (anySheet !== undefined) return [{ name: t('warn.xlsx.unnamed'), path: anySheet }]

  throw new Error(t('warn.xlsx.sheetNotFound', { name: t('warn.xlsx.unnamed') }))
}

// ============================================================
// 单元格 / 行
// ============================================================

/** `A1` / `AB12` → 0 基列号；引用非法返回 null */
function columnIndexOf(ref: string): number | null {
  const match = /^([A-Za-z]+)[0-9]*$/.exec(ref.trim())
  if (!match) return null
  const letters = (match[1] ?? '').toUpperCase()
  let index = 0
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64)
  return index - 1
}

/** 收集 warning 的回调；调用方不关心时传空实现 */
type WarnFn = (message: string) => void

/**
 * 单元格取值。
 *
 * 共享字符串索引坏掉（越界 / 不是数字）时**降级为空字符串**并记 warning：
 * 一个坏单元格不该让整份账单变成 0 条。
 */
function cellText(inner: string, attrs: XmlAttrs, sharedStrings: string[], warn: WarnFn): string {
  const type = attrs['t'] ?? 'n'
  const ref = attrs['r'] ?? t('warn.xlsx.noRef')

  if (type === 'inlineStr') return collectText(inner)

  const raw = collectValue(inner)

  if (type === 's') {
    const trimmedRaw = raw.trim()
    // 只接受纯十进制整数：`1.5` / 空串这种坏引用不能 parseInt 成 1 / 0 蒙混过去
    const index = /^\d+$/.test(trimmedRaw) ? Number(trimmedRaw) : Number.NaN
    if (!Number.isInteger(index)) {
      warn(t('warn.xlsx.badSharedIndex', { ref, raw: trimmedRaw }))
      return ''
    }
    const value = sharedStrings[index]
    if (value === undefined) {
      warn(
        t('warn.xlsx.missingShared', { ref, index, total: sharedStrings.length }),
      )
      return ''
    }
    return value
  }

  // t="str"（公式字符串）、t="b"、t="e"、t="n"、无 t：都直接用 <v> 原文；
  // 公式单元格取的是缓存值
  return raw
}

function parseSheet(sheetXml: string, sharedStrings: string[], warn: WarnFn): string[][] {
  const rows: string[][] = []
  let nextRowIndex = 0

  for (const rowElement of findElements(sheetXml, 'row')) {
    const rowNumber = Number.parseInt(rowElement.attrs['r'] ?? '', 10)
    const hasRowNumber = Number.isFinite(rowNumber) && rowNumber > 0

    // r 没有上限时，一个 r="50000000" 就能让下面补空行补到 OOM
    if (hasRowNumber && rowNumber > MAX_ROW_NUMBER) {
      warn(t('warn.xlsx.rowTooLarge', { row: rowNumber, max: MAX_ROW_NUMBER }))
      continue
    }

    // 没有 r 就按出现顺序排；有 r 就按物理行号就位，跳行补空行
    const rowIndex = hasRowNumber ? rowNumber - 1 : nextRowIndex
    nextRowIndex = rowIndex + 1

    const cells: string[] = []
    let nextColumnIndex = 0

    for (const cell of findElements(rowElement.inner, 'c')) {
      const referenced = columnIndexOf(cell.attrs['r'] ?? '')

      // 列号同样有上限：XFE 已经是第 16385 列，补空列会白吃内存
      if (referenced !== null && referenced >= MAX_COLUMN_COUNT) {
        warn(
          t('warn.xlsx.cellColTooLarge', {
            ref: cell.attrs['r'] ?? t('warn.xlsx.noRef'),
            max: MAX_COLUMN_COUNT,
          }),
        )
        continue
      }

      const columnIndex = referenced ?? nextColumnIndex
      if (columnIndex >= MAX_COLUMN_COUNT) {
        warn(t('warn.xlsx.rowColTooLarge', { row: rowIndex + 1, max: MAX_COLUMN_COUNT }))
        continue
      }
      nextColumnIndex = columnIndex + 1

      // 跳列时补 ''，保证列下标和 Excel 一致
      while (cells.length < columnIndex) cells.push('')
      cells[columnIndex] = cellText(cell.inner, cell.attrs, sharedStrings, warn)
    }

    while (rows.length < rowIndex) rows.push([])
    rows[rowIndex] = cells
  }

  return rows
}

// ============================================================
// 入口
// ============================================================

function readXlsxSheetList(
  bytes: Uint8Array,
  warnings: string[] | undefined,
  meta: { date1904?: boolean } | undefined,
  limit: number,
): XlsxSheet[] {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch (error) {
    throw new Error(t('warn.xlsx.notZip', { reason: errorMessage(error) }))
  }

  const workbookXml = readXml(files, WORKBOOK_PATH)
  if (workbookXml === null) {
    throw new Error(t('warn.xlsx.noWorkbook', { path: WORKBOOK_PATH }))
  }
  if (meta !== undefined) meta.date1904 = readDate1904(workbookXml)

  const specs = resolveSheetSpecs(files, workbookXml)
  const sink = warnings ?? []
  let pushed = 0
  let suppressed = 0
  const warn: WarnFn = (message) => {
    if (pushed < MAX_WARNINGS) {
      sink.push(message)
      pushed += 1
    } else {
      suppressed += 1
    }
  }

  const sharedStrings = readSharedStrings(readXml(files, SHARED_STRINGS_PATH))
  const sheets: XlsxSheet[] = []
  for (const spec of specs.slice(0, limit)) {
    const sheetXml = readXml(files, spec.path)
    if (sheetXml === null) {
      warn(t('warn.xlsx.sheetUnreadableWarn', { name: spec.name, path: spec.path }))
      continue
    }
    sheets.push({ name: spec.name, rows: parseSheet(sheetXml, sharedStrings, warn) })
  }

  if (suppressed > 0) sink.push(t('warn.xlsx.malformedSuppressed', { n: suppressed }))
  if (sheets.length === 0) {
    throw new Error(t('warn.xlsx.sheetUnreadable', { path: specs[0]?.path ?? WORKBOOK_PATH }))
  }
  return sheets
}

/**
 * 读取 xlsx 里所有 sheet 的全部行，顺序与 workbook 一致。
 *
 * 每张表的 rows 口径与 readXlsxRows 相同：下标 + 1 = Excel 物理行号。
 * 单张表 XML 读不出来时只跳过该表并记 warning，不整份失败；
 * 一张都读不出来才抛结构性错误。
 */
export function readXlsxSheets(
  bytes: Uint8Array,
  warnings?: string[],
  meta?: { date1904?: boolean },
): XlsxSheet[] {
  return readXlsxSheetList(bytes, warnings, meta, Number.POSITIVE_INFINITY)
}

/**
 * 读取 xlsx 里第一个 sheet 的全部行。
 *
 * 兼容旧调用方；需要跨 sheet 找表头时用 readXlsxSheets。
 */
export function readXlsxRows(
  bytes: Uint8Array,
  warnings?: string[],
  meta?: { date1904?: boolean },
): string[][] {
  return readXlsxSheetList(bytes, warnings, meta, 1)[0]?.rows ?? []
}

function readSharedStrings(xml: string | null): string[] {
  if (xml === null) return []
  const list: string[] = []
  for (const si of findElements(xml, 'si')) list.push(collectText(si.inner))
  return list
}

/** `xl/workbook.xml` 的 `<workbookPr date1904="1"/>` 是否开启 1904 日期系统 */
function readDate1904(workbookXml: string): boolean {
  const element = findElements(workbookXml, 'workbookPr').next()
  if (element.done) return false
  const value = element.value.attrs['date1904']?.trim().toLowerCase()
  return value === '1' || value === 'true'
}
