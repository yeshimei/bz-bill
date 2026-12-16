/**
 * 半屏分类选择器（审核页调用；后续其它弹窗再统一接过来）。
 *
 * 取代 Obsidian 原生 suggest / 整屏铺满的列表：插件自绘底部抽屉，移动端贴底、
 * 桌面端居中半屏。顶部搜索框固定，列表自己滚动；点遮罩或 Esc 关闭且不回填；
 * 选中一级或二级立即回填并关闭。
 *
 * 数据层（搭树 / 过滤 / 解析回填）在 `core/classify/category-tree.ts`，纯函数可测；
 * 本文件只负责 DOM 与交互。
 */

import { Modal, type App } from 'obsidian'

import type { Category } from '../core/model/types'
import {
  buildCategoryTree,
  filterCategoryTree,
  resolveCategoryPick,
  type CategoryNode,
  type PickedCategory,
} from '../core/classify/category-tree'
import { t } from '../i18n/strings'
import { categoryIcon } from './category-icons'
import { obsidianIcon } from './kit'
import { captureScrollAnchor, restoreScrollAnchor } from './scroll-anchor'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

export interface CategoryPickerOptions {
  /** 标题；不给用默认「选择分类」 */
  title?: string
  categories: readonly Category[]
  /** 当前选中，用来高亮 */
  value?: PickedCategory
  /** 清空行文案；不给用默认「不分类」 */
  noneLabel?: string
  /** 选中回填；点遮罩 / Esc 取消时回调 null */
  onPick: (pick: PickedCategory | null) => void
}

export class CategoryPickerModal extends Modal {
  private readonly options: CategoryPickerOptions
  private listEl: HTMLElement | null = null
  private searchEl: HTMLInputElement | null = null
  /** 用户手动收起的一级分类 id；搜索时强制展开，不看这个集合 */
  private collapsed = new Set<string>()
  private settled = false
  private keyboardCleanup: (() => void) | null = null

  constructor(app: App, options: CategoryPickerOptions) {
    super(app)
    this.options = options
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-cat-picker', 'bz-bill-sheet')

    const head = this.contentEl.createDiv({ cls: 'bz-cat-picker-head' })
    head.createDiv({ cls: 'bz-cat-picker-title', text: this.options.title ?? t('picker.title') })

    const search = this.contentEl.createEl('input', {
      cls: 'bz-cat-picker-search',
      type: 'search',
    })
    search.placeholder = t('picker.search.placeholder')
    search.setAttribute('autocomplete', 'off')
    search.addEventListener('input', () => this.renderList())
    this.searchEl = search

    this.listEl = this.contentEl.createDiv({ cls: 'bz-cat-picker-list' })
    this.renderList()
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })
    search.focus()

    this.scope.register([], 'Escape', () => {
      this.close()
      return false
    })

    // 点遮罩关闭：点在弹窗卡片之外（容器 / 背景）视为取消。监听挂在容器上，
    // 卡片内部的点击冒泡上来时用 contains 挡住。
    this.modalEl.parentElement?.addEventListener('click', this.onContainerClick)
  }

  private onContainerClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null
    if (target !== null && this.modalEl.contains(target)) return
    this.close()
  }

  private renderList(): void {
    if (this.listEl === null) return
    this.listEl.empty()

    const keyword = this.searchEl?.value ?? ''
    const roots = filterCategoryTree(buildCategoryTree(this.options.categories), keyword)

    // 「不分类」一直挂在最上面，跟搜索无关
    const none = this.listEl.createEl('button', { cls: 'bz-cat-row', type: 'button' })
    none.createSpan({ cls: 'bz-cat-row-label', text: this.options.noneLabel ?? t('revi.rv.edit.noCategory') })
    none.addEventListener('click', () => this.clearPick())

    if (roots.length === 0) {
      this.listEl.createDiv({ cls: 'bz-cat-picker-empty', text: t('picker.empty') })
      return
    }

    for (const node of roots) this.renderNode(this.listEl, node, keyword.trim() !== '')
  }

  private renderNode(host: HTMLElement, node: CategoryNode, searching: boolean): void {
    const current = this.options.value
    const row = host.createEl('button', { cls: 'bz-cat-row', type: 'button' })
    const iconBox = row.createSpan({ cls: 'bz-cat-row-icon' })
    obsidianIcon(iconBox, categoryIcon(node.category.id))
    row.createSpan({ cls: 'bz-cat-row-label', text: node.category.name })

    if (current?.categoryId === node.category.id && current.subCategoryId === undefined) {
      row.addClass('is-current')
    }

    const expanded = searching || !this.collapsed.has(node.category.id)
    if (node.children.length > 0) {
      const toggle = row.createSpan({ cls: 'bz-cat-row-caret' })
      obsidianIcon(toggle, expanded ? 'chevron-down' : 'chevron-right')
      toggle.addEventListener('click', (event) => {
        event.stopPropagation()
        if (this.collapsed.has(node.category.id)) this.collapsed.delete(node.category.id)
        else this.collapsed.add(node.category.id)
        this.renderListKeepingScroll()
      })
    }
    row.addEventListener('click', () => this.pick(node.category.id))

    if (!expanded) return

    for (const child of node.children) {
      const childRow = host.createEl('button', { cls: 'bz-cat-row is-sub', type: 'button' })
      const childIcon = childRow.createSpan({ cls: 'bz-cat-row-icon' })
      obsidianIcon(childIcon, categoryIcon(child.category.id))
      childRow.createSpan({ cls: 'bz-cat-row-label', text: child.category.name })
      if (current?.subCategoryId === child.category.id) childRow.addClass('is-current')
      childRow.addEventListener('click', () => this.pick(child.category.id))
    }
  }

  /** 分组展开 / 收起后重画列表：先记下滚动距离，重画后原样写回 */
  private renderListKeepingScroll(): void {
    const anchor = captureScrollAnchor(this.listEl)
    this.renderList()
    restoreScrollAnchor(this.listEl, anchor)
  }

  private pick(id: string): void {
    const resolved = resolveCategoryPick(this.options.categories, id)
    this.settled = true
    this.close()
    this.options.onPick(resolved ?? null)
  }

  private clearPick(): void {
    this.settled = true
    this.close()
    this.options.onPick({ categoryId: '' })
  }

  override onClose(): void {
    this.modalEl.parentElement?.removeEventListener('click', this.onContainerClick)
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
    // 走按钮 / 选项分支已经回调过；遮罩、Esc 关闭这里补一次取消，别把取消当选中
    if (!this.settled) {
      this.settled = true
      this.options.onPick(null)
    }
  }
}
