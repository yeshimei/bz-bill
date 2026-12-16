/**
 * 自建来源编辑器：名称、识别规则、解析规则、列映射。
 *
 * 从导入预览进来时带种子（文件名、表头、预览里选的日期序/符号/列映射），
 * 从设置页进来时要么空白、要么编辑已有档案。
 *
 * 只负责收集表单，不写设置：保存动作由调用方决定（设置页重绘 / 预览重新解析）。
 */

import { Modal, Setting, type App } from 'obsidian'

import type { CanonicalField, CustomSourceProfile } from '../core/ingest/profile'
import type { CustomSourceId, DayOrder, ParseOptions } from '../core/model/types'
import { t, type MsgKey } from '../i18n/strings'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

/** 从预览新建来源时的种子 */
export interface SourceSeed {
  name: string
  /** 当前文件的表头原文 */
  headers: string[]
  /** 预览里已经选好的解析选项 */
  options?: ParseOptions
  /** 预览里的中文键列映射（交易时间 / 金额(元) …） */
  columns?: Record<string, string>
}

/** 预览的中文键 → 档案的英文字段 */
const PREVIEW_TO_FIELD: Record<string, CanonicalField> = {
  交易时间: 'occurredAt',
  '金额(元)': 'amount',
  '收/支': 'flow',
  交易对方: 'merchant',
  备注: 'note',
  交易号: 'externalId',
  交易状态: 'status',
  交易类型: 'tradeType',
  支付方式: 'account',
}

const COLUMN_FIELDS: readonly { field: CanonicalField; labelKey: MsgKey }[] = [
  { field: 'occurredAt', labelKey: 'src.col.occurredAt' },
  { field: 'merchant', labelKey: 'src.col.merchant' },
  { field: 'amount', labelKey: 'src.col.amount' },
  { field: 'debit', labelKey: 'src.col.debit' },
  { field: 'credit', labelKey: 'src.col.credit' },
  { field: 'outflow', labelKey: 'src.col.outflow' },
  { field: 'inflow', labelKey: 'src.col.inflow' },
  { field: 'status', labelKey: 'src.col.status' },
  { field: 'externalId', labelKey: 'src.col.externalId' },
  { field: 'note', labelKey: 'src.col.note' },
  { field: 'account', labelKey: 'src.col.account' },
]

function newId(): CustomSourceId {
  const random = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')
  return `custom:${random}`
}

function splitList(text: string): string[] {
  return text
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

export class SourceEditorModal extends Modal {
  private draft: CustomSourceProfile
  private readonly headers: string[]
  private colsHost: HTMLElement | null = null
  private keyboardCleanup: (() => void) | null = null

  constructor(
    app: App,
    existing: CustomSourceProfile | null,
    seed: SourceSeed | null,
    private readonly onSave: (profile: CustomSourceProfile) => void,
  ) {
    super(app)
    this.headers = seed?.headers.filter((header) => header.trim() !== '') ?? []
    this.draft = existing ?? {
      id: newId(),
      name: seed?.name ?? '',
      enabled: true,
      keywords: [],
      headers: this.headers.slice(0, 3),
      amountShape: 'single',
      amountSign: 'negative-out',
      dayOrder: seed?.options?.dayOrder ?? 'auto',
      decimalComma: seed?.options?.decimalComma ?? false,
      delimiter: seed?.options?.delimiter ?? 'auto',
      currency: null,
      columns: {},
    }

    if (existing === null && seed?.columns !== undefined) {
      for (const [key, name] of Object.entries(seed.columns)) {
        const field = PREVIEW_TO_FIELD[key]
        if (field !== undefined) this.draft.columns[field] = name
      }
    }
  }

  override onOpen(): void {
    this.contentEl.empty()
    this.contentEl.addClass('bz-source-editor')
    this.modalEl.addClass('bz-source-editor-modal', 'bz-bill-sheet')
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })
    this.titleEl.setText(this.draft.name === '' ? t('src.title.new') : t('src.title.edit'))

    new Setting(this.contentEl)
      .setName(t('src.name'))
      .setDesc(t('src.nameHint'))
      .addText((text) => {
        text.setValue(this.draft.name)
        text.onChange((value) => {
          this.draft.name = value.trim()
        })
      })

    new Setting(this.contentEl)
      .setName(t('src.keywords'))
      .setDesc(t('src.keywordsHint'))
      .addText((text) => {
        text.setValue(this.draft.keywords.join(', '))
        text.onChange((value) => {
          this.draft.keywords = splitList(value)
        })
      })

    new Setting(this.contentEl)
      .setName(t('src.headers'))
      .setDesc(t('src.headersHint'))
      .addText((text) => {
        text.setValue(this.draft.headers.join(', '))
        text.onChange((value) => {
          this.draft.headers = splitList(value)
        })
      })

    new Setting(this.contentEl).setName(t('src.shape')).addDropdown((dropdown) => {
      dropdown.addOption('single', t('src.shape.single'))
      dropdown.addOption('debit-credit', t('src.shape.debit-credit'))
      dropdown.addOption('outflow-inflow', t('src.shape.outflow-inflow'))
      dropdown.setValue(this.draft.amountShape)
      dropdown.onChange((value) => {
        this.draft.amountShape = value as CustomSourceProfile['amountShape']
        if (this.colsHost !== null) this.render(this.colsHost)
      })
    })

    new Setting(this.contentEl).setName(t('src.sign')).addDropdown((dropdown) => {
      dropdown.addOption('negative-out', t('src.sign.negative-out'))
      dropdown.addOption('positive-out', t('src.sign.positive-out'))
      dropdown.setValue(this.draft.amountSign)
      dropdown.onChange((value) => {
        this.draft.amountSign = value as CustomSourceProfile['amountSign']
      })
    })

    new Setting(this.contentEl).setName(t('src.dayOrder')).addDropdown((dropdown) => {
      for (const value of ['auto', 'mdy', 'dmy', 'ymd'] as const) {
        dropdown.addOption(value, t(`src.dayOrder.${value}`))
      }
      dropdown.setValue(this.draft.dayOrder)
      dropdown.onChange((value) => {
        this.draft.dayOrder = value as DayOrder
      })
    })

    new Setting(this.contentEl).setName(t('src.decimal')).addDropdown((dropdown) => {
      dropdown.addOption('us', t('src.decimal.us'))
      dropdown.addOption('eu', t('src.decimal.eu'))
      dropdown.setValue(this.draft.decimalComma ? 'eu' : 'us')
      dropdown.onChange((value) => {
        this.draft.decimalComma = value === 'eu'
      })
    })

    new Setting(this.contentEl).setName(t('src.delimiter')).addDropdown((dropdown) => {
      dropdown.addOption('auto', t('src.delimiter.auto'))
      dropdown.addOption(',', t('src.delimiter.comma'))
      dropdown.addOption(';', t('src.delimiter.semicolon'))
      dropdown.addOption('\t', t('src.delimiter.tab'))
      dropdown.setValue(this.draft.delimiter)
      dropdown.onChange((value) => {
        this.draft.delimiter = value as CustomSourceProfile['delimiter']
      })
    })

    const colsHost = this.contentEl.createDiv({ cls: 'bz-source-cols-host' })
    this.colsHost = colsHost
    this.render(colsHost)

    const foot = this.contentEl.createDiv({ cls: 'bz-preview-actions' })
    const cancel = foot.createEl('button', { cls: 'bz-btn', text: t('common.cancel') })
    cancel.addEventListener('click', () => this.close())
    const save = foot.createEl('button', {
      cls: 'bz-btn bz-btn-accent',
      text: t('common.save'),
    })
    save.addEventListener('click', () => this.submit())
  }

  override onClose(): void {
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
  }

  /** 列映射：形态变了要重画（单列 vs 借贷两列） */
  private render(host: HTMLElement): void {
    host.empty()

    const wrap = host.createDiv({ cls: 'bz-source-cols' })
    const head = wrap.createDiv({ cls: 'bz-preview-map-head' })
    head.createSpan({ cls: 'bz-preview-map-title', text: t('src.columns') })

    const candidates = this.columnCandidates()
    const fields = COLUMN_FIELDS.filter((item) => this.shows(item.field))

    for (const item of fields) {
      new Setting(wrap).setName(t(item.labelKey)).addDropdown((dropdown) => {
        dropdown.addOption('', t('src.none'))
        for (const header of candidates) dropdown.addOption(header, header)
        dropdown.setValue(this.draft.columns[item.field] ?? '')
        dropdown.onChange((value) => {
          if (value === '') delete this.draft.columns[item.field]
          else this.draft.columns[item.field] = value
        })
      })
    }
  }

  private shows(field: CanonicalField): boolean {
    const shape = this.draft.amountShape
    if (field === 'debit' || field === 'credit') return shape === 'debit-credit'
    if (field === 'outflow' || field === 'inflow') return shape === 'outflow-inflow'
    if (field === 'amount') return shape === 'single'
    return true
  }

  /** 可选的列名：当前文件表头 + 已选过的列（编辑旧档案时表头不在手上） */
  private columnCandidates(): string[] {
    const out = [...this.headers]
    for (const name of Object.values(this.draft.columns)) {
      if (name !== undefined && name !== '' && !out.includes(name)) out.push(name)
    }
    return out
  }

  private submit(): void {
    if (this.draft.name === '') {
      // 名称是唯一必填项：没有名字的来源在账单页与导出里都显示成 `custom:xxx`
      const note = this.contentEl.createDiv({ cls: 'bz-preview-note is-warn' })
      note.createSpan({ cls: 'bz-preview-note-text', text: t('src.needName') })
      return
    }
    this.onSave({ ...this.draft, columns: { ...this.draft.columns } })
    this.close()
  }
}
