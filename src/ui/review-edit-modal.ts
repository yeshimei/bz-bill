/**
 * 审核页点开一笔时的编辑弹窗。
 *
 * 原型里的「底部 sheet」：金额、日期、时间、商户、分类、处理方式、备注全可改，
 * 下面挂一段只读元信息（状态、支付方式、订单号全文、系统判定）。
 *
 * 和 `txn-edit-modal.ts` 的分工：那个是账单页改已入库的一笔，只有四个字段；
 * 这个是审核页改还没入库的一笔，多了分类、处理方式、备注——审核时用户要做的
 * 决定恰好是这三样。
 */

import { Modal } from 'obsidian'

import { buildTxnPatch } from '../core/entry/edit'
import type { Decision, ReviewAction, Txn } from '../core/model/types'
import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'

import type { CategoryOption } from './review-render'

export interface ReviewEditResult {
  /** 改动前的值，交给调用方判断「变了什么」再决定记哪条规则 */
  txn: Txn
  merchant: string
  categoryId: string
  subCategoryId: string
  action: ReviewAction
  note: string
}

export interface ReviewEditOptions {
  txn: Txn
  decision: Decision
  categories: readonly CategoryOption[]
  /** 系统判定的理由，只读显示 */
  reasonText: string
  onSave: (result: ReviewEditResult) => void
}

const ACTIONS: ReviewAction[] = ['accept', 'merge', 'drop', 'unknown']

function actionLabel(action: ReviewAction): string {
  if (action === 'merge') return t('revi.action.merge')
  if (action === 'drop') return t('revi.action.drop')
  if (action === 'unknown') return t('revi.action.unknown')
  return t('revi.action.accept')
}

export class ReviewEditModal extends Modal {
  private readonly options: ReviewEditOptions

  constructor(app: BzBillPlugin['app'], options: ReviewEditOptions) {
    super(app)
    this.options = options
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-rv-sheet', 'bz-sheet')
    this.contentEl.addClass('bz-rv-modal-card')
    this.render()
  }

  private metaRow(host: HTMLElement, key: string, value: string): void {
    if (value === '') return
    const row = host.createDiv({ cls: 'bz-rv-meta-row' })
    row.createSpan({ cls: 'bz-rv-meta-key', text: key })
    row.createSpan({ cls: 'bz-rv-meta-val', text: value })
  }

  private render(): void {
    const { txn, decision, categories } = this.options
    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-rv-modal-head' })
    const headText = head.createDiv()
    headText.createDiv({ cls: 'bz-rv-modal-title', text: t('revi.rv.edit.title') })
    headText.createDiv({ cls: 'bz-rv-modal-sub', text: t('revi.rv.edit.sub') })

    const close = head.createEl('button', {
      cls: 'bz-rv-modal-x',
      type: 'button',
      text: '×',
    })
    close.setAttribute('aria-label', t('revi.rv.edit.close'))
    close.addEventListener('click', () => this.close())

    const body = root.createDiv({ cls: 'bz-rv-modal-scroll' })

    const field = (label: string): HTMLElement => {
      const wrap = body.createDiv({ cls: 'bz-rv-field' })
      wrap.createEl('label', { cls: 'bz-rv-label', text: label })
      return wrap
    }

    const merchantInput = field(t('revi.rv.edit.merchant')).createEl('input', {
      cls: 'bz-rv-input',
      type: 'text',
      value: txn.merchant,
    })

    const amountRow = body.createDiv({ cls: 'bz-rv-field-row' })
    const amountWrap = amountRow.createDiv({ cls: 'bz-rv-field' })
    amountWrap.createEl('label', {
      cls: 'bz-rv-label',
      text: t('revi.rv.edit.amount'),
    })
    const amountInput = amountWrap.createEl('input', {
      cls: 'bz-rv-input',
      type: 'text',
      value: (txn.amountCents / 100).toFixed(2),
    })
    amountInput.inputMode = 'decimal'

    const dateWrap = amountRow.createDiv({ cls: 'bz-rv-field' })
    dateWrap.createEl('label', { cls: 'bz-rv-label', text: t('revi.rv.edit.date') })
    const dateInput = dateWrap.createEl('input', {
      cls: 'bz-rv-input',
      type: 'date',
      value: txn.occurredAt.slice(0, 10),
    })

    const timeRow = body.createDiv({ cls: 'bz-rv-field-row' })
    const timeWrap = timeRow.createDiv({ cls: 'bz-rv-field' })
    timeWrap.createEl('label', { cls: 'bz-rv-label', text: t('revi.rv.edit.time') })
    const timeInput = timeWrap.createEl('input', {
      cls: 'bz-rv-input',
      type: 'time',
      value: txn.occurredAt.slice(11, 16),
    })

    const actionWrap = timeRow.createDiv({ cls: 'bz-rv-field' })
    actionWrap.createEl('label', { cls: 'bz-rv-label', text: t('revi.rv.edit.action') })
    const actionSelect = actionWrap.createEl('select', { cls: 'bz-rv-input' })
    for (const action of ACTIONS) {
      const option = actionSelect.createEl('option', { text: actionLabel(action) })
      option.value = action
    }
    actionSelect.value = decision.action

    const categoryWrap = field(t('revi.rv.edit.category'))
    const categorySelect = categoryWrap.createEl('select', { cls: 'bz-rv-input' })
    const none = categorySelect.createEl('option', { text: t('revi.rv.edit.noCategory') })
    none.value = ''
    for (const category of categories) {
      const option = categorySelect.createEl('option', { text: category.label })
      option.value = category.id
    }
    categorySelect.value = txn.categoryId ?? ''

    const noteInput = field(t('revi.rv.edit.note')).createEl('input', {
      cls: 'bz-rv-input',
      type: 'text',
      value: txn.note ?? '',
    })
    noteInput.placeholder = t('revi.rv.edit.notePlaceholder')

    // 用户要的是「改一次，以后别再问」：这里不给他一个「要不要记住」的选择，
    // 直接说明会自动记，省得他每次还要多点一下。
    body.createDiv({ cls: 'bz-rv-remember', text: t('revi.rv.remember') })

    const meta = body.createDiv({ cls: 'bz-rv-meta' })
    this.metaRow(meta, t('revi.rv.edit.metaState'), txn.sourceStatus ?? '')
    this.metaRow(meta, t('revi.rv.edit.metaPay'), txn.payMethod ?? '')
    this.metaRow(meta, t('revi.rv.edit.metaOrder'), txn.externalId ?? '')
    this.metaRow(meta, t('revi.rv.edit.metaReason'), this.options.reasonText)

    const errors = body.createDiv({ cls: 'bz-form-errors bz-hidden' })

    const foot = root.createDiv({ cls: 'bz-rv-modal-foot' })
    const cancel = foot.createEl('button', {
      cls: 'bz-btn',
      type: 'button',
      text: t('revi.rv.edit.cancel'),
    })
    cancel.addEventListener('click', () => this.close())

    const save = foot.createEl('button', {
      cls: 'bz-btn bz-btn-accent',
      type: 'button',
      text: t('revi.rv.edit.save'),
    })
    save.addEventListener('click', () => {
      const patch = buildTxnPatch(txn, {
        amount: amountInput.value.trim(),
        date: dateInput.value.trim(),
        time: timeInput.value.trim(),
        merchant: merchantInput.value.trim(),
      })

      if (!patch.ok) {
        errors.empty()
        errors.removeClass('bz-hidden')
        for (const error of patch.errors) {
          errors.createDiv({ cls: 'bz-form-error', text: error })
        }
        return
      }

      const result: ReviewEditResult = {
        txn,
        merchant: merchantInput.value.trim(),
        categoryId: categorySelect.value,
        subCategoryId: '',
        action: actionSelect.value as ReviewAction,
        note: noteInput.value.trim(),
      }

      Object.assign(txn, patch.patch)
      this.close()
      this.options.onSave(result)
    })
  }
}
