/**
 * 导入预览：先看一眼「它以为这是什么」，再决定导不导。
 *
 * 通用解析器把美团/京东的账单认成 `generic` 时，列名映射可能整批错位；
 * 以前只能等导完看失败的几百行。现在先给来源、置信度、前几行，
 * 认错了可以手选来源再导。
 */

import { Modal, type App } from 'obsidian'

import { createDefaultParsers } from '../core/ingest/index'
import { readRowSet } from '../core/ingest/rows'
import { sniffSource } from '../core/ingest/sniff'
import type { SourceId } from '../core/model/types'
import { t, type MsgKey } from '../i18n/strings'
import { sourceName } from './format'
import { button } from './kit'

export interface PreviewFile {
  name: string
  bytes: Uint8Array
}

/** 用户在预览里做的选择：来源 + 列映射 */
export interface ImportChoice {
  source?: SourceId
  /** 统一字段名 → 表头原文 */
  columns?: Record<string, string>
}

interface PreviewInfo {
  fileName: string
  guessed: SourceId | null
  confidence: number
  headers: string[]
  rows: { fields: Record<string, string>; rawText: string }[]
  failed: number
  note: string
}

/** 允许手选的四个关键列；其余列走别名表 */
const COLUMN_FIELDS: readonly { key: string; labelKey: MsgKey }[] = [
  { key: '交易时间', labelKey: 'preview.col.time' },
  { key: '金额(元)', labelKey: 'preview.col.amount' },
  { key: '收/支', labelKey: 'preview.col.flow' },
  { key: '交易对方', labelKey: 'preview.col.merchant' },
]

/** 平台专属解析器的表头是固定的，不提供列覆盖 */
const FIXED_PARSERS: ReadonlySet<string> = new Set(['alipay', 'wechat'])

export class ImportPreviewModal extends Modal {
  private readonly files: PreviewFile[]
  private readonly onConfirm: (choices: Map<string, ImportChoice>) => void
  private infos: PreviewInfo[] = []
  private choices = new Map<string, ImportChoice>()

  constructor(
    app: App,
    files: PreviewFile[],
    onConfirm: (choices: Map<string, ImportChoice>) => void,
  ) {
    super(app)
    this.files = files
    this.onConfirm = onConfirm
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    this.contentEl.createDiv({ cls: 'bz-entry-title', text: t('preview.title') })
    this.contentEl.createDiv({ cls: 'bz-set-note', text: t('preview.loading') })

    this.infos = await Promise.all(this.files.map((file) => previewOf(file)))
    this.render()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: t('preview.title') })
    root.createDiv({
      cls: 'bz-set-note',
      text: t('preview.desc'),
    })

    const list = root.createDiv({ cls: 'bz-preview-list' })
    for (const info of this.infos) {
      const card = list.createDiv({ cls: 'bz-preview-file' })
      const head = card.createDiv({ cls: 'bz-preview-head' })
      head.createSpan({ cls: 'bz-preview-name', text: info.fileName })
      head.createSpan({
        cls: 'bz-preview-badge',
        text:
          info.guessed === null
            ? t('preview.unknown')
            : `${sourceName(info.guessed)} · ${Math.round(info.confidence * 100)}%`,
      })

      const select = card.createEl('select', { cls: 'bz-input bz-preview-source' })
      const auto = select.createEl('option', { text: t('preview.auto') })
      auto.value = ''
      for (const parser of createDefaultParsers()) {
        const option = select.createEl('option', { text: sourceName(parser.id) })
        option.value = parser.id
      }
      select.value = this.choices.get(info.fileName)?.source ?? ''
      select.addEventListener('change', () => {
        const value = select.value as SourceId | ''
        this.setChoice(info.fileName, { source: value === '' ? undefined : value })
      })

      // 通用/银行解析器：列名认错时手动指定四个关键列
      if (!FIXED_PARSERS.has(info.guessed ?? '') && info.headers.length > 1) {
        const grid = card.createDiv({ cls: 'bz-preview-cols' })
        for (const field of COLUMN_FIELDS) {
          const wrap = grid.createDiv({ cls: 'bz-preview-col' })
          wrap.createSpan({ cls: 'bz-preview-col-label', text: t(field.labelKey) })
          const columnSelect = wrap.createEl('select', { cls: 'bz-input' })
          const autoOption = columnSelect.createEl('option', { text: t('preview.autoShort') })
          autoOption.value = ''
          for (const header of info.headers) {
            if (header === '') continue
            const option = columnSelect.createEl('option', { text: header })
            option.value = header
          }
          columnSelect.value = this.choices.get(info.fileName)?.columns?.[field.key] ?? ''
          columnSelect.addEventListener('change', () => {
            this.setColumn(info.fileName, field.key, columnSelect.value)
          })
        }
      }

      if (info.note !== '') {
        card.createDiv({ cls: 'bz-preview-note', text: info.note })
      }

      if (info.rows.length > 0) {
        const table = card.createEl('table', { cls: 'bz-preview-table' })
        const header = table.createEl('tr')
        const keys = Object.keys(info.rows[0]?.fields ?? {}).slice(0, 5)
        for (const key of keys) header.createEl('th', { text: key })
        for (const row of info.rows) {
          const tr = table.createEl('tr')
          for (const key of keys) {
            tr.createEl('td', { text: row.fields[key] ?? '' })
          }
        }
        if (info.failed > 0) {
          card.createDiv({
            cls: 'bz-preview-note is-warn',
            text: t('preview.failedRows', { n: info.failed }),
          })
        }
      } else {
        card.createDiv({ cls: 'bz-preview-note is-warn', text: t('preview.noRows') })
      }
    }

    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })
    button(btns, { label: t('common.cancel'), onClick: () => this.close() })
    button(btns, {
      label: t('preview.confirm', { n: this.files.length }),
      variant: 'accent',
      onClick: () => {
        this.close()
        this.onConfirm(this.choices)
      },
    })
  }

  private setChoice(fileName: string, patch: Partial<ImportChoice>): void {
    const next: ImportChoice = { ...(this.choices.get(fileName) ?? {}), ...patch }
    const columns = next.columns
    const empty =
      next.source === undefined && (columns === undefined || Object.keys(columns).length === 0)
    if (empty) this.choices.delete(fileName)
    else this.choices.set(fileName, next)
  }

  private setColumn(fileName: string, field: string, value: string): void {
    const columns = { ...(this.choices.get(fileName)?.columns ?? {}) }
    if (value === '') delete columns[field]
    else columns[field] = value
    this.setChoice(fileName, {
      columns: Object.keys(columns).length > 0 ? columns : undefined,
    })
  }
}

async function previewOf(file: PreviewFile): Promise<PreviewInfo> {
  const parsers = createDefaultParsers()
  const input = { fileName: file.name, bytes: file.bytes }
  const sniffed = sniffSource(input, parsers)
  const parser = sniffed.parser
  const headers = guessHeaders(input)

  if (parser === null) {
    return {
      fileName: file.name,
      guessed: null,
      confidence: 0,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.manualNote'),
    }
  }

  try {
    const parsed = await parser.parse(input, 'preview')
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence: sniffed.confidence,
      headers,
      rows: parsed.records.slice(0, 5).map((record) => ({
        fields: record.fields,
        rawText: record.rawText,
      })),
      failed: parsed.failedRows.length,
      note: parsed.warnings.slice(0, 2).join('；'),
    }
  } catch (error) {
    return {
      fileName: file.name,
      guessed: parser.id,
      confidence: sniffed.confidence,
      headers,
      rows: [],
      failed: 0,
      note: t('preview.parseFail', {
        reason: error instanceof Error ? error.message : String(error),
      }),
    }
  }
}

/** 表头行猜法：前 15 行里非空单元格最多的一行（说明行通常只有一格） */
function guessHeaders(input: { fileName: string; bytes: Uint8Array }): string[] {
  try {
    const { rows } = readRowSet(input)
    let best: string[] = []
    for (const row of rows.slice(0, 15)) {
      const cells = row.map((cell) => cell.trim()).filter((cell) => cell !== '')
      if (cells.length > best.length) best = cells
    }
    return best
  } catch {
    return []
  }
}
