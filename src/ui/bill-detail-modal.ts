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
import type { Category, Entry } from '../core/model/types'
import type BzBillPlugin from '../main'
import { categoryIcon } from './category-icons'
import { FLOW_NAMES, formatCents, sourceName } from './format'
import { button, combobox, type ComboOption } from './kit'

export class BillDetailModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly entry: Entry
  private readonly onSaved: () => void
  private lightbox: HTMLElement | null = null
  private accountName: string | null = null

  constructor(app: App, plugin: BzBillPlugin, entry: Entry, onSaved: () => void) {
    super(app)
    this.plugin = plugin
    this.entry = entry
    this.onSaved = onSaved
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    try {
      const accounts = await this.plugin.repo.listAccounts()
      this.accountName =
        accounts.find((account) => account.id === this.entry.fromAccountId)?.name ?? null
    } catch {
      this.accountName = null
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
    amount.appendText(`¥${formatCents(entry.amountCents)}`)
    const flow = head.createSpan({
      cls: `bz-detail-flow is-${entry.flowType}`,
      text: FLOW_NAMES[entry.flowType],
    })
    flow.setAttribute('title', entry.direction === 'in' ? '钱进来了' : '钱出去了')
    head.createDiv({ cls: 'bz-detail-merchant', text: entry.merchant || '（无对方）' })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })

    const field = (label: string, hint?: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.style.gridColumn = '1 / -1'
      const headEl = wrap.createDiv({ cls: 'bz-field-head' })
      headEl.createSpan({ cls: 'bz-field-label', text: label })
      if (hint !== undefined) headEl.createSpan({ cls: 'bz-field-hint', text: hint })
      return wrap
    }

    const amountInput = field('金额（元）').createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: centsToYuan(entry.amountCents),
    })
    amountInput.inputMode = 'decimal'

    const dateInput = field('日期').createEl('input', {
      cls: 'bz-input',
      type: 'date',
      value: entry.occurredAt.slice(0, 10),
    })

    const timeInput = field('时间', '可空').createEl('input', {
      cls: 'bz-input',
      type: 'time',
      value: entry.occurredAt.slice(11, 16),
    })

    const merchantInput = field('商户 / 对方', '改这里会重算去重指纹', true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: entry.merchant,
    })

    // 分类：一级 + 缩进的二级，可搜索；不再用系统下拉——层级在 select 里
    // 只能靠 optgroup 表达，展开一次要滚很久，也看不出图标
    let pickedCategory = entry.subCategoryId ?? entry.categoryId ?? ''
    const categoryWrap = field('分类', '点开可搜', true)
    combobox(categoryWrap, {
      options: categoryChoices(
        entry.flowType === 'income' ? 'income' : 'expense',
        this.plugin.allCategories(),
      ),
      value: pickedCategory,
      placeholder: '搜分类，比如「咖啡」',
      allowCustom: false,
      icon: 'shapes',
      emptyText: '没有匹配的分类',
      onChange: (value) => {
        pickedCategory = value
      },
    })

    const noteInput = field('备注', '可空，支持多行', true).createEl('textarea', {
      cls: 'bz-input bz-textarea',
    })
    noteInput.rows = 2
    noteInput.value = entry.note ?? ''

    const tagsInput = field('标签', '逗号或空格分隔，例如 出差 客户', true).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      value: (entry.tags ?? []).join(' '),
    })

    // 报销：三态用分段，比下拉少一次展开
    let reimbursement: 'none' | 'pending' | 'done' = entry.reimbursement ?? 'none'
    const reimburseField = field('报销', undefined, true)
    const reimburseSeg = reimburseField.createDiv({ cls: 'bz-seg bz-reimburse' })
    const reimburseButtons: HTMLButtonElement[] = []
    for (const option of [
      { value: 'none' as const, label: '不报销' },
      { value: 'pending' as const, label: '待报销' },
      { value: 'done' as const, label: '已报销' },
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
      label: '删除这笔',
      icon: 'trash',
      onClick: () => void this.remove(),
    })

    button(btns, {
      label: '取消',
      onClick: () => this.close(),
    })

    const save = button(btns, {
      label: '保存修改',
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
        save.setText('保存中…')
        void (async () => {
          try {
            await this.plugin.repo.updateEntry(entry.id, result.patch ?? {})
            new Notice('已保存')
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
            save.setText('保存修改')
          }
        })()
      },
    })
  }

  private renderAttachments(root: HTMLElement, entry: Entry): void {
    const paths = entry.attachments ?? []
    if (paths.length === 0) return

    const section = root.createDiv({ cls: 'bz-detail-attach' })
    section.createDiv({ cls: 'bz-sec-title', text: `票据附件 ${paths.length} 张` })
    const strip = section.createDiv({ cls: 'bz-detail-thumbs' })

    for (const path of paths) {
      if (!isImageAttachment(path)) {
        strip.createDiv({ cls: 'bz-muted', text: path })
        continue
      }
      const wrap = strip.createDiv({ cls: 'bz-detail-thumb' })
      const img = wrap.createEl('img')
      img.src = this.plugin.attachments.resourcePath(path)
      img.alt = '票据截图'
      img.title = '点击放大'
      img.addEventListener('click', () => this.openLightbox(img.src))
    }
  }

  /**
   * 来源、账户、批次这类信息不是每笔账都要看，折起来；
   * 但保留在页面上——去重、对账、报 bug 都要靠它。
   */
  private renderMeta(root: HTMLElement, entry: Entry): void {
    const rows: [string, string][] = [
      ['来源', sourceName(entry.sourceRef.source)],
      [
        '账户',
        this.accountName ??
          (entry.fromAccountId === 'external' ? '未识别' : entry.fromAccountId),
      ],
      ['批次', entry.sourceRef.batchId],
      ['原文件行号', String(entry.sourceRef.rowNo)],
    ]
    if (entry.externalId !== null && entry.externalId !== '') {
      rows.push(['平台单号', entry.externalId])
    }
    if (entry.refundOf !== undefined) {
      rows.push(['冲销的原账', entry.refundOf])
    }

    const meta = root.createEl('details', { cls: 'bz-detail-meta' })
    meta.createEl('summary', {
      cls: 'bz-detail-meta-summary',
      text: `来源、账户、批次等 ${rows.length} 项`,
    })
    const grid = meta.createEl('dl', { cls: 'bz-detail-meta-grid' })
    for (const [label, value] of rows) {
      grid.createEl('dt', { text: label })
      grid.createEl('dd', { text: value })
    }
  }

  private async remove(): Promise<void> {
    const ok = window.confirm(
      `删除这一笔「${this.entry.merchant || '无对方'} ¥${formatCents(this.entry.amountCents)}」？\n\n` +
        '删除后重新导入同一份账单可以把它补回来。',
    )
    if (!ok) return

    try {
      await this.plugin.repo.removeEntries([this.entry.id])
      new Notice('已删除')
      this.close()
      this.onSaved()
    } catch (error) {
      new Notice(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private openLightbox(src: string): void {
    this.closeLightbox()
    const box = document.body.createDiv({ cls: 'bz-lightbox' })
    const img = box.createEl('img')
    img.src = src
    img.alt = '票据截图'
    const close = box.createEl('button', { cls: 'bz-lightbox-close', text: '×' })
    close.type = 'button'
    close.setAttribute('aria-label', '关闭预览')
    box.createDiv({ cls: 'bz-lightbox-caption', text: '点击任意处关闭' })

    const dismiss = (): void => this.closeLightbox()
    close.addEventListener('click', dismiss)
    img.addEventListener('click', dismiss)
    box.addEventListener('click', (event) => {
      if (event.target === box) dismiss()
    })
    this.lightbox = box
  }

  private closeLightbox(): void {
    this.lightbox?.remove()
    this.lightbox = null
  }
}

/** 分类下拉：一级 + 缩进的二级，一级本身也能选；自定义分类一并进入 */
export function fillCategoryOptions(
  select: HTMLSelectElement,
  categories: Category[] = BUILTIN_CATEGORIES,
): void {
  const none = select.createEl('option', { text: '（不分类）' })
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
  const options: ComboOption[] = [{ value: '', label: '（不分类）', icon: 'circle-help' }]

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
