/**
 * 审核阶段改一笔：金额、日期、时间、商户。
 *
 * 截图识别和解析都可能把金额/商户认错，而审核页原来只能改分类。
 * 这里改完直接更新内存里的 txn（还没入库），提交时就是修正后的值。
 */

import { Modal } from 'obsidian'

import { buildTxnPatch } from '../core/entry/edit'
import type { Txn } from '../core/model/types'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class TxnEditModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly txn: Txn
  private readonly onSaved: () => void

  constructor(app: BzBillPlugin['app'], plugin: BzBillPlugin, txn: Txn, onSaved: () => void) {
    super(app)
    this.plugin = plugin
    this.txn = txn
    this.onSaved = onSaved
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    this.render()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: '改这一笔' })
    root.createDiv({
      cls: 'bz-set-note',
      text: '改完仍在审核页，确认分类后一起提交；去重指纹会自动重算。',
    })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })
    const field = (label: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.style.gridColumn = '1 / -1'
      wrap.createDiv({ cls: 'bz-field-head' }).createSpan({ cls: 'bz-field-label', text: label })
      return wrap
    }

    const amountInput = field('金额（元）').createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: (this.txn.amountCents / 100).toFixed(2),
    })
    amountInput.inputMode = 'decimal'

    const dateInput = field('日期').createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: this.txn.occurredAt.slice(0, 10),
    })

    const timeInput = field('时间').createEl('input', {
      cls: 'bz-input',
      type: 'time',
      value: this.txn.occurredAt.slice(11, 16),
    })

    const merchantInput = field('商户 / 对方', true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: this.txn.merchant,
    })

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })
    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })

    button(btns, { label: '取消', onClick: () => this.close() })

    const save = button(btns, {
      label: '保存修改',
      variant: 'accent',
      onClick: () => {
        const result = buildTxnPatch(this.txn, {
          amount: amountInput.value.trim(),
          date: dateInput.value.trim(),
          time: timeInput.value.trim(),
          merchant: merchantInput.value.trim(),
        })

        if (!result.ok) {
          errors.empty()
          errors.removeClass('bz-hidden')
          for (const error of result.errors) errors.createDiv({ cls: 'bz-form-error', text: error })
          return
        }

        Object.assign(this.txn, result.patch)
        save.disabled = true
        this.close()
        this.onSaved()
      },
    })
  }
}
