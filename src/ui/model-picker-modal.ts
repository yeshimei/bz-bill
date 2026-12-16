/**
 * 模型选择弹窗：把「获取模型名」拉到的列表摊开让用户点。
 *
 * 带搜索是因为聚合网关（OpenRouter / 硅基流动）动辄几百个模型，
 * 一路滚到底比手打模型名还慢。选中即回填，不选中直接关掉。
 */

import { Modal, type App } from 'obsidian'

import type { ModelOption } from '../platform/ai-service'
import { t } from '../i18n/strings'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

export interface ModelPickerOptions {
  title: string
  current: string
  models: ModelOption[]
  onPick: (id: string) => void
}

export class ModelPickerModal extends Modal {
  private readonly options: ModelPickerOptions
  private listEl: HTMLElement | null = null
  private keyword = ''
  private keyboardCleanup: (() => void) | null = null

  constructor(app: App, options: ModelPickerOptions) {
    super(app)
    this.options = options
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-model-picker', 'bz-bill-sheet')
    this.titleEl.setText(this.options.title)
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })

    const search = this.contentEl.createEl('input', { cls: 'bz-model-search' })
    search.type = 'search'
    search.placeholder = t('settings.ai.models.search')
    search.addEventListener('input', () => {
      this.keyword = search.value.trim().toLowerCase()
      this.renderList()
    })

    this.listEl = this.contentEl.createDiv({ cls: 'bz-model-list' })
    this.renderList()
    // 弹窗动画 / 焦点陷阱落地前同步 focus 留不住，延后一帧再聚焦搜索框
    window.setTimeout(() => search.focus(), 0)
  }

  private renderList(): void {
    if (this.listEl === null) return
    this.listEl.empty()

    const hit = this.options.models.filter(
      (model) => this.keyword === '' || model.id.toLowerCase().includes(this.keyword),
    )
    if (hit.length === 0) {
      this.listEl.createDiv({ cls: 'bz-model-empty', text: t('settings.ai.models.empty') })
      return
    }

    for (const model of hit) {
      const row = this.listEl.createEl('button', { cls: 'bz-model-row' })
      row.type = 'button'
      if (model.id === this.options.current) row.addClass('is-current')
      row.createSpan({ cls: 'bz-model-id', text: model.id })
      if (model.detail !== undefined) row.createSpan({ cls: 'bz-model-detail', text: model.detail })
      row.addEventListener('click', () => {
        this.options.onPick(model.id)
        this.close()
      })
    }
  }

  override onClose(): void {
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
  }
}
