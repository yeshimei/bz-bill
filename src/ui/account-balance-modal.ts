/**
 * 账户对账：填一次「某天结束时这个账户有多少钱」。
 *
 * 之后插件按账本流水推算当前余额。和银行 App 对不上，就是中间漏了账；
 * 这个弹窗只设基准，不改任何一笔账。
 */

import { Modal, Notice } from 'obsidian'

import { centsToYuan, parseAmountToCents } from '../core/normalize/money'
import type { Account } from '../core/model/types'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class AccountBalanceModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly account: Account
  private readonly onSaved: () => void

  constructor(
    app: BzBillPlugin['app'],
    plugin: BzBillPlugin,
    account: Account,
    onSaved: () => void,
  ) {
    super(app)
    this.plugin = plugin
    this.account = account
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

    root.createDiv({ cls: 'bz-entry-title', text: `核对「${this.account.name}」` })
    root.createDiv({
      cls: 'bz-set-note',
      text: '填的是那天结束时这个账户的实际余额（银行/支付宝/微信里看到的数）。之后插件只会按流水推算，不会改账。',
    })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })
    const field = (label: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.style.gridColumn = '1 / -1'
      wrap.createDiv({ cls: 'bz-field-head' }).createSpan({ cls: 'bz-field-label', text: label })
      return wrap
    }

    const dateInput = field('基准日期').createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: this.account.balanceAsOf ?? new Date().toISOString().slice(0, 10),
    })

    const amountInput = field('当天结束余额（元）', true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value:
        this.account.openingBalanceCents === undefined
          ? ''
          : centsToYuan(this.account.openingBalanceCents),
    })
    amountInput.inputMode = 'decimal'

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })
    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })
    button(btns, { label: '取消', onClick: () => this.close() })

    const save = button(btns, {
      label: '设为基准',
      variant: 'accent',
      onClick: () => {
        const amountCents = parseAmountToCents(amountInput.value)
        if (amountCents === null) {
          errors.empty()
          errors.removeClass('bz-hidden')
          errors.createDiv({ cls: 'bz-form-error', text: '余额格式不对' })
          return
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
          errors.empty()
          errors.removeClass('bz-hidden')
          errors.createDiv({ cls: 'bz-form-error', text: '日期格式不对' })
          return
        }

        save.disabled = true
        void (async () => {
          try {
            await this.plugin.repo.putAccount({
              ...this.account,
              openingBalanceCents: amountCents,
              balanceAsOf: dateInput.value,
            })
            new Notice('已设对账基准')
            this.close()
            this.onSaved()
          } catch (error) {
            errors.empty()
            errors.removeClass('bz-hidden')
            errors.createDiv({
              cls: 'bz-form-error',
              text: error instanceof Error ? error.message : String(error),
            })
            save.disabled = false
          }
        })()
      },
    })
  }
}
