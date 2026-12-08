/**
 * 账单详情：看一笔账的全部字段、改它、删它、看它的截图。
 *
 * 这是「清洗完还能修」的落点。之前审核页只能改分类，导入之后连分类都改不了，
 * 截图认错金额只能整批放弃——详情页把金额、日期、商户、分类、备注、标签、
 * 报销状态都打开，保存时统一重算指纹。
 *
 * 2026-11-27 改版：金额/日期/时间排成一行，分类换成可搜索的下拉，
 * 报销改成分段，来源那类信息折起来——不是每笔账都要看见批次号。
 */

import { Modal, Notice, type App } from 'obsidian'

import { isImageAttachment } from '../core/attachments/paths'
import { BUILTIN_CATEGORIES } from '../core/classify'
import { buildEntryPatch, parseTagText } from '../core/entry/edit'
import type { EntryEditDraft } from '../core/entry/edit'
import { centsToYuan } from '../core/normalize/money'
import type { Account, Category, Entry } from '../core/model/types'
import type BzBillPlugin from '../main'
import { t, type MsgKey } from '../i18n/strings'
import { accountLabelOf } from '../i18n/labels'
import { currencySymbol, currencyUnit } from '../core/ledger/currency'
import { categoryIcon } from './category-icons'
import { confirmAction } from './confirm-modal'
import { flowName, formatCents, sourceName } from './format'
import { button, combobox, type ComboOption } from './kit'
import { notifySaved } from './saved-notify'

export class BillDetailModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly entry: Entry
  private readonly notify: () => void
  private lightbox: HTMLElement | null = null
  private lightboxKeyHandler: ((event: KeyboardEvent) => void) | null = null
  private accounts: Account[] = []

  constructor(app: App, plugin: BzBillPlugin, entry: Entry, onSaved: () => void) {
    super(app)
    this.plugin = plugin
    this.entry = entry
    this.notify = notifySaved(plugin, onSaved)
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal', 'bz-sheet')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    try {
      this.accounts = await this.plugin.repo.listAccounts()
    } catch {
      this.accounts = []
    }
    this.render()
  }

  override onClose(): void {
    this.closeLightbox()
    this.contentEl.empty()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    const entry = this.entry
    const head = root.createDiv({ cls: 'bz-detail-head' })
    const amount = head.createDiv({ cls: 'bz-detail-amount' })
    amount.appendText(`${currencySymbol()}${formatCents(entry.amountCents)}`)
    const flow = head.createSpan({
      cls: `bz-detail-flow is-${entry.flowType}`,
      text: flowName(entry.flowType),
    })
    flow.setAttribute('title', entry.direction === 'in' ? t('detail.flow.in') : t('detail.flow.out'))
    head.createDiv({ cls: 'bz-detail-merchant', text: entry.merchant || t('home.noMerchant') })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })

    const field = (label: string, hint?: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.setCssProps({ gridColumn: '1 / -1' })
      const headEl = wrap.createDiv({ cls: 'bz-field-head' })
      headEl.createSpan({ cls: 'bz-field-label', text: label })
      if (hint !== undefined) headEl.createSpan({ cls: 'bz-field-hint', text: hint })
      return wrap
    }

    const amountInput = field(t('detail.field.amount', { cur: currencyUnit() })).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: centsToYuan(entry.amountCents),
    })
    amountInput.inputMode = 'decimal'

    const dateInput = field(t('detail.field.date')).createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: entry.occurredAt.slice(0, 10),
    })

    const timeInput = field(t('detail.field.time'), t('detail.field.timeHint')).createEl('input', {
      cls: 'bz-input',
      type: 'time',
      value: entry.occurredAt.slice(11, 16),
    })

    const merchantInput = field(t('detail.field.merchant'), t('detail.field.merchantHint'), true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: entry.merchant,
    })

    // 分类：一级 + 缩进的二级，可搜索；不再用系统下拉——层级在 select 里
    // 只能靠 optgroup 表达，展开一次要滚很久，也看不出图标
    let pickedCategory = entry.subCategoryId ?? entry.categoryId ?? ''
    const categoryWrap = field(t('settings.section.categories'), t('detail.searchCategory'), true)
    combobox(categoryWrap, {
      options: categoryChoices(
        entry.flowType === 'income' ? 'income' : 'expense',
        this.plugin.allCategories(),
      ),
      value: pickedCategory,
      placeholder: t('detail.placeholder.category'),
      allowCustom: false,
      icon: 'shapes',
      emptyText: t('entry.empty.category'),
      onChange: (value) => {
        pickedCategory = value
      },
    })

    const noteInput = field(t('detail.field.note'), t('detail.field.noteHint'), true).createEl('textarea', {
      cls: 'bz-input bz-textarea',
    })
    noteInput.rows = 2
    noteInput.value = entry.note ?? ''

    const tagsInput = field(t('detail.field.tags'), t('detail.field.tagsHint'), true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: (entry.tags ?? []).join(' '),
    })

    // 报销：三态用分段，比下拉少一次展开
    let reimbursement: 'none' | 'pending' | 'done' = entry.reimbursement ?? 'none'
    const reimburseField = field(t('detail.field.reimbursement'), undefined, true)
    const reimburseSeg = reimburseField.createDiv({ cls: 'bz-seg bz-reimburse' })
    const reimburseButtons: HTMLButtonElement[] = []
    for (const option of [
      { value: 'none' as const, label: t('detail.reimb.none') },
      { value: 'pending' as const, label: t('detail.reimb.pending') },
      { value: 'done' as const, label: t('detail.reimb.done') },
    ]) {
      const segButton = reimburseSeg.createEl('button', {
        cls: option.value === reimbursement ? 'is-active' : '',
        text: option.label,
      })
      segButton.type = 'button'
      segButton.addEventListener('click', () => {
        reimbursement = option.value
        for (const item of reimburseButtons) {
          item.classList.toggle('is-active', item === segButton)
        }
      })
      reimburseButtons.push(segButton)
    }

    this.renderAttachments(root, entry)
    this.renderMeta(root, entry)

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })

    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })

    button(btns, {
      label: t('detail.btn.delete'),
      icon: 'trash',
      onClick: () => void this.remove(),
    })

    button(btns, {
      label: t('common.cancel'),
      onClick: () => this.close(),
    })

    const save = button(btns, {
      label: t('detail.btn.save'),
      variant: 'accent',
      onClick: () => {
        const draft: EntryEditDraft = {
          amount: amountInput.value.trim(),
          date: dateInput.value.trim(),
          time: timeInput.value.trim(),
          merchant: merchantInput.value.trim(),
          categoryId: '',
          subCategoryId: '',
          note: noteInput.value,
          tags: parseTagText(tagsInput.value),
          reimbursement,
        }

        const picked = this.plugin.categoryById(pickedCategory)
        if (picked !== undefined) {
          if (picked.parentId !== undefined) {
            draft.categoryId = picked.parentId
            draft.subCategoryId = picked.id
          } else {
            draft.categoryId = picked.id
          }
        }

        const result = buildEntryPatch(entry, draft)
        if (!result.ok) {
          errors.empty()
          errors.removeClass('bz-hidden')
          for (const error of result.errors) errors.createDiv({ cls: 'bz-form-error', text: error })
          return
        }

        save.disabled = true
        save.setText(t('detail.btn.saving'))
        void (async () => {
          try {
            await this.plugin.repo.updateEntry(entry.id, result.patch ?? {})
            new Notice(t('detail.notice.saved'))
            this.close()
            this.notify()
          } catch (error) {
            errors.empty()
            errors.removeClass('bz-hidden')
            errors.createDiv({
              cls: 'bz-form-error',
              text: error instanceof Error ? error.message : String(error),
            })
            save.disabled = false
            save.setText(t('detail.btn.save'))
          }
        })()
      },
    })
  }

  private renderAttachments(root: HTMLElement, entry: Entry): void {
    const paths = entry.attachments ?? []
    if (paths.length === 0) return

    const section = root.createDiv({ cls: 'bz-detail-attach' })
    section.createDiv({ cls: 'bz-sec-title', text: t('detail.attachments', { n: paths.length }) })
    const strip = section.createDiv({ cls: 'bz-detail-thumbs' })

    for (const path of paths) {
      if (!isImageAttachment(path)) {
        strip.createDiv({ cls: 'bz-muted', text: path })
        continue
      }
      const wrap = strip.createDiv({ cls: 'bz-detail-thumb' })
      const img = wrap.createEl('img')
      img.src = this.plugin.attachments.resourcePath(path)
      img.alt = t('detail.attachAlt')
      img.title = t('detail.zoom')
      img.addEventListener('click', () => this.openLightbox(img.src))
    }
  }

  /**
   * 来源、账户、批次这类信息不是每笔账都要看，折起来；
   * 但保留在页面上——去重、对账、报 bug 都要靠它。
   */
  private renderMeta(root: HTMLElement, entry: Entry): void {
    const rows: [string, string][] = [
      [t('detail.meta.source'), sourceName(entry.sourceRef.source)],
      [t('detail.meta.account'), accountLabelOf(this.accounts, entry.fromAccountId)],
      [t('detail.meta.batch'), entry.sourceRef.batchId],
      [t('detail.meta.row'), String(entry.sourceRef.rowNo)],
    ]
    if (entry.externalId !== null && entry.externalId !== '') {
      rows.push([t('detail.meta.externalId'), entry.externalId])
    }
    if (entry.refundOf !== undefined) {
      rows.push([t('detail.meta.refundOf'), entry.refundOf])
    }
    if (entry.description !== undefined && entry.description !== '') {
      rows.push([t('field.description'), entry.description])
    }
    if (entry.payMethod !== undefined && entry.payMethod !== '') {
      rows.push([t('field.payMethod'), entry.payMethod])
    }
    if (entry.tradeType !== undefined && entry.tradeType !== '') {
      rows.push([t('field.tradeType'), entry.tradeType])
    }
    if (entry.sourceStatus !== undefined && entry.sourceStatus !== '') {
      rows.push([t('field.status'), entry.sourceStatus])
    }
    for (const [header, value] of Object.entries(entry.extraFields ?? {})) {
      if (value === '') continue
      rows.push([extraFieldLabel(header), value])
    }

    const meta = root.createEl('details', { cls: 'bz-detail-meta' })
    meta.createEl('summary', {
      cls: 'bz-detail-meta-summary',
      text: t('detail.metaCount', { n: rows.length }),
    })
    const grid = meta.createEl('dl', { cls: 'bz-detail-meta-grid' })
    for (const [label, value] of rows) {
      grid.createEl('dt', { text: label })
      grid.createEl('dd', { text: value })
    }
  }

  private async remove(): Promise<void> {
    const ok = await confirmAction(this.app, {
      title: t('confirm.delete.title'),
      body: t('detail.deleteConfirm', {
        merchant: this.entry.merchant || t('detail.noMerchantPlain'),
        amount: formatCents(this.entry.amountCents),
        cur: currencySymbol(),
      }),
      confirmLabel: t('common.delete'),
      danger: true,
      icon: 'trash',
    })
    if (!ok) return

    try {
      await this.plugin.repo.removeEntries([this.entry.id])
      new Notice(t('detail.notice.deleted'))
      this.close()
      this.notify()
    } catch (error) {
      new Notice(t('detail.notice.deleteFail', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }

  private openLightbox(src: string): void {
    this.closeLightbox()
    const box = document.body.createDiv({ cls: 'bz-lightbox' })
    const img = box.createEl('img')
    img.src = src
    img.alt = t('detail.attachAlt')
    const close = box.createEl('button', { cls: 'bz-lightbox-close', text: '×' })
    close.type = 'button'
    close.setAttribute('aria-label', t('detail.lightboxClose'))
    box.createDiv({ cls: 'bz-lightbox-caption', text: t('detail.lightboxHint') })

    const dismiss = (): void => this.closeLightbox()
    close.addEventListener('click', dismiss)
    img.addEventListener('click', dismiss)
    box.addEventListener('click', (event) => {
      if (event.target === box) dismiss()
    })
    this.lightbox = box
    this.lightboxKeyHandler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.closeLightbox()
      }
    }
    document.addEventListener('keydown', this.lightboxKeyHandler)
  }

  private closeLightbox(): void {
    if (this.lightboxKeyHandler !== null) {
      document.removeEventListener('keydown', this.lightboxKeyHandler)
      this.lightboxKeyHandler = null
    }
    this.lightbox?.remove()
    this.lightbox = null
  }
}

/** 自由字段表头 → 友好文案；认不出的表头照原样显示 */
const EXTRA_LABEL_PATTERNS: ReadonlyArray<[RegExp, MsgKey]> = [
  [/^(商家订单号|商户单号)$/, 'field.merchantOrderId'],
  [/^(对方账号|对方账户)$/, 'field.counterpartyAccount'],
  [/^(服务费（元）|服务费\(元\)|服务费|手续费（元）|手续费\(元\)|手续费)$/, 'field.fee'],
]

function extraFieldLabel(header: string): string {
  for (const [pattern, key] of EXTRA_LABEL_PATTERNS) {
    if (pattern.test(header)) return t(key)
  }
  return header
}

/** 分类下拉：一级 + 缩进的二级，一级本身也能选；自定义分类一并进入 */
export function fillCategoryOptions(
  select: HTMLSelectElement,
  categories: Category[] = BUILTIN_CATEGORIES,
): void {
  const none = select.createEl('option', { text: t('detail.noCategory') })
  none.value = ''

  for (const top of categories) {
    if (top.parentId !== undefined) continue
    const children = categories.filter((category) => category.parentId === top.id)
    if (children.length === 0) {
      const option = select.createEl('option', { text: top.name })
      option.value = top.id
      continue
    }
    const group = select.createEl('optgroup', { attr: { label: top.name } })
    const topOption = group.createEl('option', { text: top.name })
    topOption.value = top.id
    for (const child of children) {
      const option = group.createEl('option', { text: child.name })
      option.value = child.id
    }
  }
}

/** 详情页的分类选项：只给当前收支方向对应的那一侧 */
function categoryChoices(kind: 'expense' | 'income', categories: Category[]): ComboOption[] {
  const options: ComboOption[] = [{ value: '', label: t('detail.noCategory'), icon: 'circle-help' }]

  for (const top of categories) {
    if (top.parentId !== undefined || top.kind !== kind || top.hidden) continue
    options.push({ value: top.id, label: top.name, icon: categoryIcon(top.id) })
    for (const child of categories) {
      if (child.parentId !== top.id || child.hidden) continue
      options.push({
        value: child.id,
        label: child.name,
        icon: categoryIcon(child.id),
        depth: 1,
      })
    }
  }

  return options
}
