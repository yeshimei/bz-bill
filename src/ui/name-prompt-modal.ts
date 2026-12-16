/**
 * 小表单弹窗：只收一个名称（可选附带一个下拉，如「父级分类」）。
 *
 * 设置页里付款方式、分类这类「只有名字」的列表统一用它做新增 / 改名：
 * 校验失败行内提示、不关窗；校验通过才保存。和确认弹窗共用同一套弹窗
 * 描边与按钮，草稿状态在重绘设置页时不受影响。
 */

import { Modal, type App } from 'obsidian'

import { t } from '../i18n/strings'
import { MAX_LIST_NAME_LENGTH, type ListNameCheck } from '../core/util/list-name'
import { button } from './kit'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

export interface NamePromptSpec {
  title: string
  label: string
  hint?: string
  initial?: string
  placeholder?: string
  saveLabel: string
  /** 返回可读的错误文案；合法返回 null */
  validate: (value: string) => string | null
  /** 额外表单内容（例如父级分类下拉），放在名称输入框下方 */
  extra?: (host: HTMLElement) => void
  onSave: (value: string) => void
}

export class NamePromptModal extends Modal {
  private readonly spec: NamePromptSpec
  private keyboardCleanup: (() => void) | null = null

  constructor(app: App, spec: NamePromptSpec) {
    super(app)
    this.spec = spec
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-pm-modal', 'bz-bill-sheet')
    this.contentEl.addClass('bz-entry', 'bz-pm')
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: this.spec.title })

    const form = root.createDiv({ cls: 'bz-form bz-pm-form' })
    const field = form.createDiv({ cls: 'bz-field bz-field-full' })
    const head = field.createDiv({ cls: 'bz-field-head' })
    head.createSpan({ cls: 'bz-field-label', text: this.spec.label })
    if (this.spec.hint !== undefined && this.spec.hint !== '') {
      head.createSpan({ cls: 'bz-field-hint', text: this.spec.hint })
    }

    const input = field.createEl('input', { cls: 'bz-input', type: 'text' })
    input.value = this.spec.initial ?? ''
    input.placeholder = this.spec.placeholder ?? ''
    input.autocomplete = 'off'
    input.spellcheck = false

    const extraHost = field.createDiv({ cls: 'bz-pm-extra' })
    this.spec.extra?.(extraHost)

    const error = field.createDiv({ cls: 'bz-form-error bz-hidden' })
    const showError = (text: string): void => {
      error.setText(text)
      error.removeClass('bz-hidden')
    }

    const submit = (): void => {
      const value = input.value.trim()
      const problem = this.spec.validate(value)
      if (problem !== null) {
        showError(problem)
        input.focus()
        return
      }
      this.close()
      this.spec.onSave(value)
    }

    input.addEventListener('input', () => error.addClass('bz-hidden'))
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      submit()
    })

    const foot = root.createDiv({ cls: 'bz-confirm-foot' })
    button(foot, {
      label: t('common.cancel'),
      onClick: () => this.close(),
    })
    button(foot, {
      label: this.spec.saveLabel,
      variant: 'accent',
      onClick: submit,
    })

    window.setTimeout(() => {
      input.focus()
      input.select()
    }, 0)
  }

  override onClose(): void {
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
  }
}

/** 名称校验结果 → 可读错误文案（空名 / 超长 / 重名） */
export function listNameProblem(check: ListNameCheck, subject: string): string | null {
  if (check.ok) return null
  if (check.error === 'empty') return t('err.listName.empty', { subject })
  if (check.error === 'tooLong') {
    return t('err.listName.tooLong', { max: String(MAX_LIST_NAME_LENGTH) })
  }
  return t('err.listName.duplicate', { name: check.name, subject })
}
