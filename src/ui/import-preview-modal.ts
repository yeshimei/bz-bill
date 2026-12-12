/**
 * 导入预览：先看一眼「它以为这是什么」，再决定导不导。
 *
 * 通用解析器把美团/京东的账单认成 `generic` 时，列名映射可能整批错位；
 * 以前只能等导完看失败的几百行。现在先给来源、置信度、全部解析行，
 * 认错了可以手选来源再导。
 *
 * 版式对照 prototype/import-preview.html：文件卡、来源行、说明、可滚动
 * 表格与底栏各占一段。表格只留五列，否则十几列横着铺既放不下也读不懂。
 */

import { Modal, type App } from 'obsidian'

import type { CustomSourceProfile } from '../core/ingest/profile'
import type { ParseOptions, Parser } from '../core/model/types'
import { SourceEditorModal, type SourceSeed } from './source-editor-modal'

import { createDefaultParsers } from '../core/ingest/index'
import type { SourceId } from '../core/model/types'
import { t, type MsgKey } from '../i18n/strings'
import { sourceName } from './format'
import { button, icon, obsidianIcon } from './kit'
import {
  previewOf,
  formatBytes,
  reduceChoice,
  type ImportChoice,
  type PreviewFile,
  type PreviewInfo,
} from './import-preview-data'
import { trackModal } from './modal-registry'
import { hideNativeClose } from './native-close'
import { AutoList } from './autolist'
import { PREVIEW_BATCH } from './list-window'
import {
  buildPreviewTable,
  type PreviewCell,
  type PreviewColumn,
  type PreviewRole,
} from './import-preview-table'

export type { PreviewFile, ImportChoice }

/** 允许手选的四个关键列；其余列走别名表 */
const COLUMN_FIELDS: readonly { key: string; labelKey: MsgKey }[] = [
  { key: '交易时间', labelKey: 'preview.col.time' },
  { key: '金额(元)', labelKey: 'preview.col.amount' },
  { key: '收/支', labelKey: 'preview.col.flow' },
  { key: '交易对方', labelKey: 'preview.col.merchant' },
]

/** 平台专属解析器的表头是固定的，不提供列覆盖 */
const FIXED_PARSERS: ReadonlySet<string> = new Set(['alipay', 'wechat'])

/** 分隔符取值 → i18n key（与来源编辑器下拉同一份口径） */
const DELIMITER_OPTION_LABEL: Record<'auto' | ',' | ';' | '\t', MsgKey> = {
  auto: 'src.delimiter.auto',
  ',': 'src.delimiter.comma',
  ';': 'src.delimiter.semicolon',
  '\t': 'src.delimiter.tab',
}

export class ImportPreviewModal extends Modal {
  private readonly files: PreviewFile[]
  private readonly onConfirm: (choices: Map<string, ImportChoice>) => void
  /** 用函数取而不是快照：用户刚在弹层里存了一条来源，要立刻能选 */
  private readonly parsersOf: () => Parser[]
  private readonly onSaveSource: ((profile: CustomSourceProfile) => void) | null
  private infos: PreviewInfo[] = []
  private choices = new Map<string, ImportChoice>()

  constructor(
    app: App,
    files: PreviewFile[],
    onConfirm: (choices: Map<string, ImportChoice>) => void,
    parsersOf: () => Parser[] = () => createDefaultParsers(),
    onSaveSource: ((profile: CustomSourceProfile) => void) | null = null,
  ) {
    super(app)
    this.files = files
    this.onConfirm = onConfirm
    this.parsersOf = parsersOf
    this.onSaveSource = onSaveSource
  }

  /** 卸载登记（见 ui/modal-registry）：插件禁用 / 重载时统一关掉 */
  private untrack: () => void = () => undefined
  /** 原生关闭叉的清理器；预览窗只留标题右侧那一颗 */
  private unhideNativeClose: () => void = () => undefined
  /** 预览是异步的：关闭后再 resolve，不能把内容写回已关闭的弹层 */
  private closed = false
  /** 表格自动加载实例；关闭/重绘前统一销毁 */
  private autos: { destroy: () => void }[] = []

  override async onOpen(): Promise<void> {
    this.untrack = trackModal(this)
    this.modalEl.addClass('bz-preview-modal', 'bz-sheet')
    this.unhideNativeClose = hideNativeClose(this.modalEl)
    this.contentEl.addClass('bz-entry', 'bz-preview')
    this.renderLoading()

    this.closed = false
    this.infos = await Promise.all(
      this.files.map((file) => this.previewOfFile(file)),
    )
    if (this.closed) return
    this.render()
  }

  override onClose(): void {
    this.closed = true
    for (const auto of this.autos) auto.destroy()
    this.autos = []
    this.untrack()
    this.untrack = () => undefined
    this.unhideNativeClose()
    this.unhideNativeClose = () => undefined
    this.contentEl.empty()
  }

  private renderLoading(): void {
    this.contentEl.empty()
    this.renderHead(t('preview.loading'))
  }

  private render(): void {
    const root = this.contentEl
    for (const auto of this.autos) auto.destroy()
    this.autos = []
    root.empty()
    this.renderHead(t('preview.desc'))

    const body = root.createDiv({ cls: 'bz-preview-body' })
    this.infos.forEach((info, index) => {
      this.renderItem(body, info, this.files[index]?.bytes.length ?? 0, index)
    })

    this.renderFoot(root)
  }

  private renderHead(desc: string): void {
    const head = this.contentEl.createDiv({ cls: 'bz-preview-head' })
    const main = head.createDiv({ cls: 'bz-preview-head-main' })
    main.createEl('h2', { cls: 'bz-preview-title', text: t('preview.title') })
    main.createDiv({ cls: 'bz-preview-desc', text: desc })

    // 平台自带的关闭按钮在移动端是一个浮在弹窗上方的白色大圆，
    // 和这里「标题右侧一枚细叉」的版式对不上；改用内容里自己的按钮。
    const close = head.createEl('button', {
      cls: 'bz-preview-close',
      attr: { type: 'button', 'aria-label': t('common.close') },
    })
    icon(close, 'close')
    close.addEventListener('click', () => this.close())
  }

  private renderItem(
    parent: HTMLElement,
    info: PreviewInfo,
    bytes: number,
    index: number,
  ): void {
    const item = parent.createDiv({ cls: 'bz-preview-item' })

    const file = item.createDiv({ cls: 'bz-preview-file' })
    file.createDiv({ cls: 'bz-preview-ext', text: extensionOf(info.fileName) })
    const fileMain = file.createDiv({ cls: 'bz-preview-file-main' })
    fileMain.createDiv({
      cls: 'bz-preview-name',
      text: info.fileName,
      attr: { title: info.fileName },
    })
    const meta = fileMain.createDiv({ cls: 'bz-preview-meta' })
    meta.createSpan({ text: formatBytes(bytes) })
    meta.createEl('i')
    meta.createSpan({ text: t('preview.rowsMeta', { n: info.rows.length }) })
    meta.createEl('i')
    meta.createSpan({
      text: info.guessed === null ? t('preview.unknown') : previewSourceName(info.guessed),
    })

    this.renderSource(item, info, index)
    this.renderOptions(item, info)
    if (info.guessed === 'generic') {
      this.renderWarnNote(item, t('preview.genericNote'))
    }
    this.renderNote(item, info)
    this.renderMapping(item, info)
    this.renderTable(item, info)

    if (info.rows.length > 0 && info.failed > 0) {
      this.renderWarnNote(item, t('preview.failedRows', { n: info.failed }))
    }
  }

  private renderSource(parent: HTMLElement, info: PreviewInfo, index: number): void {
    const row = parent.createDiv({ cls: 'bz-preview-source' })
    const selectId = `bz-preview-source-${index}`
    row.createEl('label', {
      cls: 'bz-preview-source-label',
      text: t('preview.sourceLabel'),
      attr: { for: selectId },
    })

    const wrap = row.createDiv({ cls: 'bz-preview-select-wrap' })
    const select = wrap.createEl('select', { cls: 'bz-preview-select', attr: { id: selectId } })
    const auto = select.createEl('option', {
      text:
        info.guessed === null
          ? t('preview.auto')
          : t('preview.autoGuessed', { source: previewSourceName(info.guessed) }),
    })
    auto.value = ''
    for (const parser of this.parsersOf()) {
      const option = select.createEl('option', { text: previewSourceName(parser.id) })
      option.value = parser.id
    }
    const add = select.createEl('option', { text: t('src.add') })
    add.value = '__new'
    select.value = this.choices.get(info.fileName)?.source ?? ''

    const conf = row.createDiv({ cls: 'bz-preview-conf' })
    this.renderConfidence(conf, info)

    select.addEventListener('change', () => {
      const value = select.value
      if (value === '__new') {
        select.value = this.choices.get(info.fileName)?.source ?? ''
        this.openEditor(info)
        return
      }
      this.setChoice(info.fileName, { source: value === '' ? undefined : (value as SourceId) })
      // 手选来源后要按新解析器重新解析并整体重绘：表格行数、列名、
      // 列映射区都得跟着变，否则预览与实际导入用的不是同一套解析。
      void this.reload()
    })
  }

  private renderConfidence(conf: HTMLElement, info: PreviewInfo): void {
    conf.empty()
    const chosen = this.choices.get(info.fileName)?.source
    if (chosen !== undefined) {
      conf.createSpan({ cls: 'bz-preview-manual', text: t('preview.manualBadge') })
      return
    }
    if (info.guessed === null) {
      conf.createSpan({ cls: 'bz-preview-unmatched', text: t('preview.unknown') })
      return
    }

    const percent = Math.round(info.confidence * 100)
    conf.createSpan({ cls: 'bz-preview-conf-label', text: t('preview.confidence') })
    const meter = conf.createSpan({ cls: 'bz-preview-meter' })
    meter.createEl('i').style.width = `${percent}%`
    conf.createEl('b', { text: `${percent}%` })
  }

  private renderNote(parent: HTMLElement, info: PreviewInfo): void {
    if (info.note === '') return
    const note = parent.createDiv({ cls: 'bz-preview-note' })
    if (info.guessed === null || info.rows.length === 0) note.addClass('is-warn')
    const icon = note.createSpan({ cls: 'bz-preview-note-icon' })
    obsidianIcon(icon, info.guessed === null ? 'alert-triangle' : 'info')
    note.createSpan({ cls: 'bz-preview-note-text', text: info.note })
  }

  private renderWarnNote(parent: HTMLElement, text: string): void {
    const note = parent.createDiv({ cls: 'bz-preview-note is-warn' })
    const icon = note.createSpan({ cls: 'bz-preview-note-icon' })
    obsidianIcon(icon, 'alert-triangle')
    note.createSpan({ cls: 'bz-preview-note-text', text })
  }

  private renderMapping(parent: HTMLElement, info: PreviewInfo): void {
    if (FIXED_PARSERS.has(info.guessed ?? '') || info.headers.length <= 1) return

    const map = parent.createDiv({ cls: 'bz-preview-map' })
    const head = map.createDiv({ cls: 'bz-preview-map-head' })
    head.createSpan({ cls: 'bz-preview-map-title', text: t('preview.mapTitle') })
    head.createSpan({ cls: 'bz-preview-map-hint', text: t('preview.mapHint') })

    const grid = map.createDiv({ cls: 'bz-preview-map-grid' })
    for (const field of COLUMN_FIELDS) {
      const wrap = grid.createDiv({ cls: 'bz-preview-col' })
      wrap.createSpan({ cls: 'bz-preview-col-label', text: t(field.labelKey) })
      const select = wrap.createEl('select', {
        cls: 'bz-preview-col-select',
        attr: { 'aria-label': t(field.labelKey) },
      })
      const auto = select.createEl('option', { text: t('preview.autoShort') })
      auto.value = ''
      for (const header of info.headers) {
        if (header === '') continue
        const option = select.createEl('option', { text: header })
        option.value = header
      }
      select.value = this.choices.get(info.fileName)?.columns?.[field.key] ?? ''
      select.addEventListener('change', () => {
        this.setColumn(info.fileName, field.key, select.value)
      })
    }
  }

  private renderTable(parent: HTMLElement, info: PreviewInfo): void {
    if (info.rows.length === 0) {
      this.renderWarnNote(parent, t('preview.noRows'))
      return
    }

    const table = buildPreviewTable(info.rows, info.guessed)
    if (table.columns.length === 0) {
      this.renderWarnNote(parent, t('preview.noRows'))
      return
    }

    const block = parent.createDiv({ cls: 'bz-preview-tableblock' })
    const cap = block.createDiv({ cls: 'bz-preview-cap' })
    const left = cap.createDiv({ cls: 'bz-preview-cap-left' })
    left.createSpan({
      cls: 'bz-preview-cap-strong',
      text: t('preview.rowsAll', { n: table.rows.length }),
    })
    if (table.rows.length > PREVIEW_BATCH) {
      left.createSpan({
        cls: 'bz-preview-cap-rule',
        text: ` · ${t('preview.rowsWindow', { n: PREVIEW_BATCH })}`,
      })
    }
    if (info.guessed !== null) {
      left.createSpan({
        cls: 'bz-preview-cap-rule',
        text:
          info.guessed === 'generic'
            ? ` · ${t('preview.genericRule')}`
            : ` · ${t('preview.rule', { source: previewSourceName(info.guessed) })}`,
      })
    }
    cap.createSpan({ cls: 'bz-preview-cap-scroll', text: t('preview.rowsScroll') })

    const scroll = block.createDiv({ cls: 'bz-preview-scroll' })
    const el = scroll.createEl('table', { cls: 'bz-preview-table' })
    el.setAttribute('aria-label', t('preview.title'))

    const headRow = el.createEl('thead').createEl('tr')
    for (const column of table.columns) {
      const th = headRow.createEl('th', { text: column.label })
      th.addClass(roleClass(column.role))
    }

    const tbody = el.createEl('tbody')
    const paint = (rows: readonly PreviewCell[][], start: number): void => {
      const fragment = createFragment()
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        if (row === undefined) continue
        const tr = createEl('tr')
        tr.dataset.row = String(start + i)
        row.forEach((cell, cellIndex) => {
          tr.appendChild(tableCell(cell, table.columns[cellIndex]))
        })
        fragment.appendChild(tr)
      }
      tbody.appendChild(fragment)
    }
    const first = table.rows.slice(0, PREVIEW_BATCH)
    paint(first, 0)
    if (table.rows.length > first.length) {
      const sentinel = scroll.createDiv({ cls: 'bz-auto-sentinel' })
      this.autos.push(new AutoList<PreviewCell[]>({
        host: tbody,
        sentinel,
        items: table.rows,
        start: PREVIEW_BATCH,
        batch: PREVIEW_BATCH,
        render: paint,
      }))
    }
  }

  /** 解析选项：日期顺序 / 金额符号 / 小数写法 / 分隔符（判错就是整批反向，必须在主流程里） */
  private renderOptions(parent: HTMLElement, info: PreviewInfo): void {
    if (info.headers.length <= 1) return

    const wrap = parent.createDiv({ cls: 'bz-preview-options' })
    const head = wrap.createDiv({ cls: 'bz-preview-map-head' })
    head.createSpan({ cls: 'bz-preview-map-title', text: t('preview.opt.title') })
    head.createSpan({ cls: 'bz-preview-map-hint', text: t('preview.opt.hint') })

    const grid = wrap.createDiv({ cls: 'bz-preview-map-grid' })

    const dayWrap = grid.createDiv({ cls: 'bz-preview-col' })
    dayWrap.createSpan({ cls: 'bz-preview-col-label', text: t('preview.opt.dayOrder') })
    const day = dayWrap.createEl('select', { cls: 'bz-preview-col-select' })
    for (const value of ['auto', 'mdy', 'dmy', 'ymd'] as const) {
      const option = day.createEl('option', { text: t(`src.dayOrder.${value}`) })
      option.value = value
    }
    day.value = this.optionsOf(info.fileName)?.dayOrder ?? 'auto'
    day.addEventListener('change', () => {
      this.setOption(info.fileName, 'dayOrder', day.value as ParseOptions['dayOrder'])
    })

    const signWrap = grid.createDiv({ cls: 'bz-preview-col' })
    signWrap.createSpan({ cls: 'bz-preview-col-label', text: t('preview.opt.sign') })
    const sign = signWrap.createEl('select', { cls: 'bz-preview-col-select' })
    for (const value of ['negative-out', 'positive-out'] as const) {
      const option = sign.createEl('option', { text: t(`src.sign.${value}`) })
      option.value = value
    }
    sign.value = this.optionsOf(info.fileName)?.amountSign ?? 'negative-out'
    sign.addEventListener('change', () => {
      this.setOption(info.fileName, 'amountSign', sign.value as ParseOptions['amountSign'])
    })

    const decWrap = grid.createDiv({ cls: 'bz-preview-col' })
    decWrap.createSpan({ cls: 'bz-preview-col-label', text: t('src.decimal') })
    const dec = decWrap.createEl('select', { cls: 'bz-preview-col-select' })
    for (const value of ['us', 'eu'] as const) {
      const option = dec.createEl('option', { text: t(`src.decimal.${value}`) })
      option.value = value
    }
    dec.value = this.optionsOf(info.fileName)?.decimalComma === true ? 'eu' : 'us'
    dec.addEventListener('change', () => {
      this.setOption(info.fileName, 'decimalComma', dec.value === 'eu')
    })

    const delimWrap = grid.createDiv({ cls: 'bz-preview-col' })
    delimWrap.createSpan({ cls: 'bz-preview-col-label', text: t('src.delimiter') })
    const delim = delimWrap.createEl('select', { cls: 'bz-preview-col-select' })
    for (const value of ['auto', ',', ';', '\t'] as const) {
      const option = delim.createEl('option', {
        text: t(DELIMITER_OPTION_LABEL[value]),
      })
      option.value = value
    }
    delim.value = this.optionsOf(info.fileName)?.delimiter ?? 'auto'
    delim.addEventListener('change', () => {
      this.setOption(info.fileName, 'delimiter', delim.value as ParseOptions['delimiter'])
    })
  }

  private optionsOf(fileName: string): ParseOptions | undefined {
    return this.choices.get(fileName)?.options
  }

  private setOption(fileName: string, key: keyof ParseOptions, value: ParseOptions[keyof ParseOptions]): void {
    const options: ParseOptions = { ...(this.optionsOf(fileName) ?? {}) }
    if (value === undefined || value === 'auto') delete options[key]
    else (options as Record<string, unknown>)[key] = value
    this.setChoice(fileName, { options: Object.keys(options).length > 0 ? options : undefined })
    void this.reload()
  }

  /** 选项变了要重新解析：预览里看到的行必须和确认导入后一致 */
  private async reload(): Promise<void> {
    this.infos = await Promise.all(
      this.files.map((file) => this.previewOfFile(file)),
    )
    if (!this.closed) this.render()
  }

  /** 按该文件当前的选择（来源 / 选项）重新准备预览数据 */
  private previewOfFile(file: PreviewFile): Promise<PreviewInfo> {
    const choice = this.choices.get(file.name)
    return previewOf(file, this.parsersOf(), choice?.options, choice?.source)
  }

  private openEditor(info: PreviewInfo): void {
    const seed: SourceSeed = {
      name: info.fileName.replace(/\.[^.]+$/, ''),
      headers: info.headers,
      ...(this.optionsOf(info.fileName) === undefined ? {} : { options: this.optionsOf(info.fileName) }),
      ...(this.choices.get(info.fileName)?.columns === undefined
        ? {}
        : { columns: this.choices.get(info.fileName)?.columns }),
    }
    new SourceEditorModal(this.app, null, seed, (profile) => {
      this.onSaveSource?.(profile)
      void this.reload()
    }).open()
  }

  private renderFoot(root: HTMLElement): void {
    const foot = root.createDiv({ cls: 'bz-preview-foot' })
    foot.createDiv({ cls: 'bz-preview-foot-hint', text: t('preview.footHint') })
    const actions = foot.createDiv({ cls: 'bz-preview-actions' })
    button(actions, {
      label: t('common.cancel'),
      onClick: () => this.close(),
    })
    button(actions, {
      label: t('preview.confirm', { n: this.files.length }),
      variant: 'accent',
      onClick: () => {
        this.close()
        this.onConfirm(this.choices)
      },
    })
  }

  private setChoice(fileName: string, patch: Partial<ImportChoice>): void {
    const next = reduceChoice(this.choices.get(fileName), patch)
    if (next === undefined) this.choices.delete(fileName)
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

/** 预览里的来源名按原型写全称：文件名旁只写「支付宝」看不出是账单规则 */
function previewSourceName(id: SourceId): string {
  if (id === 'alipay') return t('preview.alipayName')
  if (id === 'wechat') return t('preview.wechatName')
  if (id === 'generic') return t('preview.genericName')
  return sourceName(id)
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot + 1) : ''
  return (ext === '' ? 'file' : ext).toUpperCase().slice(0, 4)
}

function roleClass(role: PreviewRole): string {
  return `is-${role}`
}

function tableCell(cell: PreviewCell, column: PreviewColumn | undefined): HTMLTableCellElement {
  const td = createEl('td')
  if (column !== undefined) {
    td.classList.add(roleClass(column.role))
  }
  if (cell.tone === 'in' || cell.tone === 'even') {
    td.classList.add(`is-${cell.tone}`)
  }
  if (cell.title !== undefined && cell.title !== '') {
    td.setAttribute('title', cell.title)
  }

  if (cell.tag === true) {
    const tag = createSpan()
    tag.className = `bz-preview-kind is-${cell.tone}`
    tag.appendChild(createEl('i'))
    tag.appendChild(document.createTextNode(cell.text === '' ? '—' : cell.text))
    td.appendChild(tag)
  } else {
    td.textContent = cell.text === '' ? '—' : cell.text
  }

  if (cell.sub !== undefined) {
    const sub = createEl('small')
    sub.className = 'bz-preview-amount-sub'
    sub.textContent = cell.sub
    td.appendChild(sub)
  }

  return td
}
