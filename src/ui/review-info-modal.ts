/**
 * 审核页「只读面板」。
 *
 * 失败行、平台侧变更、AI 复核结果三处共用：标题 + 一句说明 + 一段内容，
 * 底部一个「知道了」。这三样都是「看一眼就好」，不值得各写一个弹窗。
 */

import { Modal } from 'obsidian'

import { t } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { hideNativeClose } from './native-close'

export interface ReviewInfoOptions {
  title: string
  sub: string
  /** 往内容区里画东西；调用方负责用 bz-rv-meta 这类类名 */
  build: (body: HTMLElement) => void
}

export class ReviewInfoModal extends Modal {
  private readonly options: ReviewInfoOptions
  /** 原生关闭叉的清理器；卡片里只留自己画的那颗 */
  private unhideNativeClose: () => void = () => undefined

  constructor(app: BzBillPlugin['app'], options: ReviewInfoOptions) {
    super(app)
    this.options = options
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-rv-sheet', 'bz-bill-sheet')
    this.unhideNativeClose = hideNativeClose(this.modalEl)
    this.contentEl.addClass('bz-rv-modal-card')
    this.render()
  }

  override onClose(): void {
    this.unhideNativeClose()
    this.unhideNativeClose = () => undefined
    this.contentEl.empty()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-rv-modal-head' })
    const text = head.createDiv()
    text.createDiv({ cls: 'bz-rv-modal-title', text: this.options.title })
    text.createDiv({ cls: 'bz-rv-modal-sub', text: this.options.sub })

    const close = head.createEl('button', { cls: 'bz-rv-modal-x', type: 'button', text: '×' })
    close.setAttribute('aria-label', t('revi.rv.edit.close'))
    close.addEventListener('click', () => this.close())

    const body = root.createDiv({ cls: 'bz-rv-modal-scroll' })
    this.options.build(body)

    const foot = root.createDiv({ cls: 'bz-rv-modal-foot' })
    const ok = foot.createEl('button', {
      cls: 'bz-btn bz-btn-ink',
      type: 'button',
      text: t('revi.rv.info.ok'),
    })
    ok.addEventListener('click', () => this.close())
  }
}
