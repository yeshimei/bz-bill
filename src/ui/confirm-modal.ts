/**
 * 二次确认弹窗。
 *
 * Obsidian 插件里 `window.confirm` 会弹出一个系统原生对话框：字体、配色、圆角
 * 全跟宿主主题无关，手机上还可能被 WebView 拦掉。删除账目、清空账本、撤销
 * 批次这类不可逆操作都要问一次，所以这里自己画一个，和插件其他弹窗共用同一
 * 套描边、圆角与按钮。
 *
 * 职责只有「问一句」：它不执行删除，返回 true/false 由调用方自己动手。
 * 这样每个调用点都能按原来的方式 catch 失败、弹 Notice，不会把异常吞进弹窗。
 *
 * 交互约定：
 * - 不给 `requireText` 时，默认焦点落在「取消」上，误按回车不会删数据；
 * - Enter 永远等于取消，Esc / 点遮罩也等于取消；
 * - 给了 `requireText` 时，必须手打这个词，确认按钮才亮；焦点给输入框，
 *   打对了按 Enter 等于确认（打错仍是取消）。
 */

import { Modal, type App } from 'obsidian'

import { t } from '../i18n/strings'
import { matchesConfirmWord } from '../core/util/confirm'
import { button, icon, type IconName } from './kit'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

export { matchesConfirmWord }

export interface ConfirmSpec {
  title: string
  /** 一句话说清楚会发生什么、能不能反悔 */
  body: string
  /** 确认按钮的动词，如「删除」「清空」「撤销」 */
  confirmLabel: string
  /** 不传就是通用的「取消」 */
  cancelLabel?: string
  /** 危险动作用红色主按钮 + 警示图标 */
  danger?: boolean
  icon?: IconName
  /** 必须手打的词（如插件名）：输入完全一致才允许确认 */
  requireText?: string
  /** 输入框提示；不给就用 `requireText` 本身 */
  requireHint?: string
}

export class ConfirmModal extends Modal {
  private readonly spec: ConfirmSpec
  private settled = false
  private resolveResult: (value: boolean) => void = () => undefined
  private keyboardCleanup: (() => void) | null = null

  readonly result: Promise<boolean>

  constructor(app: App, spec: ConfirmSpec) {
    super(app)
    this.spec = spec
    this.result = new Promise<boolean>((resolve) => {
      this.resolveResult = resolve
    })
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-confirm-modal', 'bz-bill-sheet')
    this.contentEl.addClass('bz-confirm')
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })

    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-confirm-head' })
    const badge = head.createDiv({
      cls: `bz-confirm-icon${this.spec.danger === true ? ' is-danger' : ''}`,
    })
    icon(badge, this.spec.icon ?? (this.spec.danger === true ? 'alert' : 'check'))

    head.createEl('h2', { cls: 'bz-confirm-title', text: this.spec.title })
    head.createEl('p', { cls: 'bz-confirm-body', text: this.spec.body })

    let typedOk = this.spec.requireText === undefined
    let confirmButton: HTMLButtonElement | null = null
    let requireInput: HTMLInputElement | null = null

    // 清空账本这类不可逆操作：要手打插件名，手滑点不到「确定」
    if (this.spec.requireText !== undefined) {
      const type = root.createDiv({ cls: 'bz-confirm-type' })
      const input = type.createEl('input', { type: 'text' })
      requireInput = input
      input.placeholder = this.spec.requireHint ?? this.spec.requireText
      input.setAttribute('autocomplete', 'off')
      input.setAttribute('spellcheck', 'false')
      input.addClass('bz-confirm-input')
      const sync = (): void => {
        typedOk =
          this.spec.requireText !== undefined &&
          matchesConfirmWord(input.value, this.spec.requireText)
        if (confirmButton !== null) confirmButton.disabled = !typedOk
      }
      input.addEventListener('input', sync)
      sync()
    }

    const foot = root.createDiv({ cls: 'bz-confirm-foot' })
    const cancel = button(foot, {
      label: this.spec.cancelLabel ?? t('common.cancel'),
      variant: 'default',
      onClick: () => this.finish(false),
    })
    cancel.addClass('bz-confirm-cancel')

    const confirm = button(foot, {
      label: this.spec.confirmLabel,
      variant: this.spec.danger === true ? 'danger' : 'ink',
      onClick: () => this.finish(true),
    })
    confirm.addClass('bz-confirm-ok')
    confirmButton = confirm
    if (!typedOk) confirm.disabled = true

    // 危险操作默认不给回车捷径：焦点在取消上，手快按回车也不会误删。
    // 要手打词时打对了回车就是确认，打错了仍是取消。
    this.scope.register([], 'Enter', (event) => {
      event.preventDefault()
      this.finish(this.spec.requireText !== undefined && typedOk)
      return false
    })

    if (this.spec.requireText === undefined) cancel.focus()
    else requireInput?.focus()
  }

  override onClose(): void {
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
    // 点遮罩 / Esc 直接关掉时没有走按钮分支，这里补一次「没确认」
    if (!this.settled) {
      this.settled = true
      this.resolveResult(false)
    }
  }

  private finish(ok: boolean): void {
    if (this.settled) return
    this.settled = true
    this.resolveResult(ok)
    this.close()
  }
}

/** 打开确认弹窗并等用户选：确认 true，取消 false */
export function confirmAction(app: App, spec: ConfirmSpec): Promise<boolean> {
  const modal = new ConfirmModal(app, spec)
  modal.open()
  return modal.result
}
