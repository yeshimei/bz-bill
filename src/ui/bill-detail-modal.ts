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
import { resolveAccount } from '../core/account/resolve'
import { buildEntryPatch, parseTagText } from '../core/entry/edit'
import type { EntryEditDraft } from '../core/entry/edit'
import { enabledPaymentMethodNames } from '../core/payment/methods'
import { displayCentsOf } from '../core/ledger/currency'
import { centsToYuan } from '../core/normalize/money'
import type { Account, Entry, FlowType } from '../core/model/types'
import { categoryLabelOf, categoryPatch, type PickedCategory } from '../core/classify/category-tree'
import type BzBillPlugin from '../main'
import { t, type MsgKey } from '../i18n/strings'
import { accountDisplayName, accountLabelOf } from '../i18n/labels'
import { confirmAction } from './confirm-modal'
import {
  entryAmountEditPatch,
  entryAmountPrefix,
  entryAmountText,
  entryCurrencyUnitText,
  flowName,
  formatCents,
  payMethodDisplayText,
  sourceName,
} from './format'
import { button } from './kit'
import { CategoryPickerModal } from './category-picker'
import { notifySaved } from './saved-notify'
import { bindSheetKeyboardAvoidance } from './sheet-keyboard'

export class BillDetailModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly entry: Entry
  private readonly notify: () => void
  private lightbox: HTMLElement | null = null
  private lightboxKeyHandler: ((event: KeyboardEvent) => void) | null = null
  private accounts: Account[] = []
  private keyboardCleanup: (() => void) | null = null

  constructor(app: App, plugin: BzBillPlugin, entry: Entry, onSaved: () => void) {
    super(app)
    this.plugin = plugin
    this.entry = entry
    this.notify = notifySaved(plugin, onSaved)
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal', 'bz-bill-sheet')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    this.keyboardCleanup = bindSheetKeyboardAvoidance({ content: this.contentEl })
    try {
      this.accounts = await this.plugin.repo.listAccounts()
    } catch {
      this.accounts = []
    }
    this.render()
  }

  override onClose(): void {
    this.closeLightbox()
    this.keyboardCleanup?.()
    this.keyboardCleanup = null
    this.contentEl.empty()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    const entry = this.entry
    const head = root.createDiv({ cls: 'bz-detail-head' })
    const amount = head.createDiv({ cls: 'bz-detail-amount' })
    // 外币按原币 + 币种代码显示，不能把 ¥ 印在美元金额前面
    amount.appendText(entryAmountText(entry))
    const flow = head.createSpan({
      cls: `bz-detail-flow is-${entry.flowType}`,
      text: flowName(entry.flowType),
    })
    flow.setAttribute('title', entry.direction === 'in' ? t('detail.flow.in') : t('detail.flow.out'))
    head.createDiv({ cls: 'bz-detail-merchant', text: entry.merchant || t('home.noMerchant') })

    const form = root.createDiv({ cls: 'bz-form bz-detail-form' })

    const field = (label: string, hint?: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      // 整行字段靠 .bz-field-full 横跨全列（setCssProps 落不到 grid-column 上）
      if (full) wrap.addClass('bz-field-full')
      const headEl = wrap.createDiv({ cls: 'bz-field-head' })
      headEl.createSpan({ cls: 'bz-field-label', text: label })
      if (hint !== undefined) headEl.createSpan({ cls: 'bz-field-hint', text: hint })
      return wrap
    }

    const amountInput = field(t('detail.field.amount', { cur: entryCurrencyUnitText(entry) })).createEl('input', {
      cls: 'bz-input',
      type: 'text',
      // 输入框按原币金额编辑；保存时 amountCents 与 originalAmountCents 一起写
      value: centsToYuan(displayCentsOf(entry)),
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

    // 分类：半屏选择器，一级 / 二级都能选；可清空成不分类
    let pickedCategory: PickedCategory =
      entry.subCategoryId !== undefined
        ? { categoryId: entry.categoryId ?? '', subCategoryId: entry.subCategoryId }
        : entry.categoryId !== undefined
          ? { categoryId: entry.categoryId }
          : { categoryId: '' }
    const categoryWrap = field(t('settings.section.categories'), t('detail.searchCategory'), true)
    const categoryTrigger = categoryWrap.createEl('button', {
      cls: 'bz-input bz-cat-trigger',
      type: 'button',
    })
    const paintCategory = (): void => {
      categoryTrigger.setText(
        categoryLabelOf(
          this.plugin.allCategories(),
          pickedCategory.categoryId,
          pickedCategory.subCategoryId,
        ) ?? t('detail.noCategory'),
      )
    }
    paintCategory()
    categoryTrigger.addEventListener('click', () => {
      const kind = flowValue === 'income' ? 'income' : 'expense'
      new CategoryPickerModal(this.app, {
        categories: this.plugin.allCategories().filter((category) => !category.hidden && category.kind === kind),
        value: pickedCategory.categoryId === '' ? undefined : pickedCategory,
        onPick: (pick) => {
          if (pick === null) return
          pickedCategory = pick
          paintCategory()
        },
      }).open()
    })

    // 这一笔算：账户划转卡 / 个人往来卡按组定口径，个别行定错了要能单改。
    // 只在四种流向里选，方向由流向推导，不单独暴露 direction。
    let flowValue: FlowType = entry.flowType
    const flowField = field(t('detail.field.flow'), undefined, true)
    const flowSeg = flowField.createDiv({ cls: 'bz-seg bz-flow-seg' })
    const flowButtons: HTMLButtonElement[] = []
    const flowOptions: FlowType[] = ['expense', 'income', 'refund', 'transfer']
    for (const option of flowOptions) {
      const segButton = flowSeg.createEl('button', {
        cls: option === flowValue ? 'is-active' : '',
        text: flowName(option),
      })
      segButton.type = 'button'
      segButton.addEventListener('click', () => {
        flowValue = option
        // 分类跟着流向走：支出分类与收入分类不通用，切过去先清空，让用户重选
        if (option !== entry.flowType) {
          pickedCategory = { categoryId: '' }
          paintCategory()
        }
        for (const item of flowButtons) {
          item.classList.toggle('is-active', item === segButton)
        }
      })
      flowButtons.push(segButton)
    }

    // 付款方式：选项来自设置里启用的项；当前值已停用 / 已删除 / 来自导入账单时
    // 仍保留为可选项并标「未启用」，不因为打开详情就把原值弄丢。
    const enabledMethods = enabledPaymentMethodNames(this.plugin.settings.paymentMethods)
    const currentPayMethod = entry.payMethod ?? ''
    const payOptions = [...enabledMethods]
    if (currentPayMethod !== '' && !payOptions.includes(currentPayMethod)) {
      payOptions.push(currentPayMethod)
    }
    const payField = field(t('detail.field.payMethod'), t('detail.field.payMethodHint'), true)
    const paySelect = payField.createEl('select', { cls: 'bz-input' })
    const nonePay = paySelect.createEl('option', { text: t('entry.payMethod.none') })
    nonePay.value = ''
    for (const name of payOptions) {
      const option = paySelect.createEl('option', {
        text: enabledMethods.includes(name)
          ? name
          : t('detail.payMethod.disabledOption', { name }),
      })
      option.value = name
    }
    paySelect.value = currentPayMethod

    const noteInput = field(t('detail.field.note'), t('detail.field.noteHint'), true).createEl('textarea', {      cls: 'bz-input bz-textarea',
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
    const accountCell = this.renderMeta(root, entry)

    // 改付款方式时，折叠区里的「账户」即时按新值重算，保存前就能看到归到哪
    const accountNameOf = (value: string): string => {
      const resolved = resolveAccount(
        value.trim() === '' ? undefined : value.trim(),
        entry.sourceRef.source,
      )
      return resolved.id === 'acct_external'
        ? t('settings.account.kind.external')
        : accountDisplayName(resolved)
    }
    let payMethodTouched = false
    if (accountCell !== null) {
      paySelect.addEventListener('change', () => {
        payMethodTouched = true
        accountCell.setText(accountNameOf(paySelect.value))
      })
    } else {
      paySelect.addEventListener('change', () => {
        payMethodTouched = true
      })
    }

    const errors = root.createDiv({ cls: 'bz-form-errors bz-hidden' })

    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })

    button(btns, {
      label: t('detail.btn.delete'),
      icon: 'trash',
      cls: 'bz-btn-danger-quiet',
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
          flow: flowValue,
          // 只改了别的字段时不动付款方式与账户（旧调用方语义不变）
          ...(payMethodTouched ? { payMethod: paySelect.value.trim() } : {}),
        }

        const pickedPatch = categoryPatch(pickedCategory)
        if (pickedPatch !== null) {
          draft.categoryId = pickedPatch.categoryId
          draft.subCategoryId = pickedPatch.subCategoryId ?? ''
        }

        const result = buildEntryPatch(entry, draft)
        if (!result.ok) {
          errors.empty()
          errors.removeClass('bz-hidden')
          for (const error of result.errors) errors.createDiv({ cls: 'bz-form-error', text: error })
          return
        }

        // 外币：输入的是原币金额，两个金额字段必须同步，否则展示与折算口径漂移
        const patch = result.patch ?? {}
        Object.assign(
          patch,
          entryAmountEditPatch(entry, patch.amountCents ?? displayCentsOf(entry)),
        )

        save.disabled = true
        save.setText(t('detail.btn.saving'))
        void (async () => {
          try {
            // 改完付款方式后归类到的账户可能还不存在：先补建账户记录，
            // 设置里的账户列表和详情里的「账户」才跟得上
            if (payMethodTouched) {
              const resolved = resolveAccount(
                paySelect.value.trim() === '' ? undefined : paySelect.value.trim(),
                entry.sourceRef.source,
              )
              if (resolved.id !== 'acct_external') {
                const { origin: _origin, ...account } = resolved
                await this.plugin.repo.putAccount(account)
              }
            }
            await this.plugin.repo.updateEntry(entry.id, patch)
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
  private renderMeta(root: HTMLElement, entry: Entry): HTMLElement | null {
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
      rows.push([t('field.payMethod'), payMethodDisplayText(entry.payMethod)])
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
    let accountCell: HTMLElement | null = null
    for (const [label, value] of rows) {
      grid.createEl('dt', { text: label })
      const dd = grid.createEl('dd', { text: value })
      if (label === t('detail.meta.account')) accountCell = dd
    }
    return accountCell
  }

  private async remove(): Promise<void> {
    const ok = await confirmAction(this.app, {
      title: t('confirm.delete.title'),
      body: t('detail.deleteConfirm', {
        merchant: this.entry.merchant || t('detail.noMerchantPlain'),
        amount: formatCents(displayCentsOf(this.entry)),
        cur: entryAmountPrefix(this.entry),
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
