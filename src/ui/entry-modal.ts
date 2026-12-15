/**
 * 录入弹窗：截图识别 / 手动记一笔。
 *
 * 两个入口共用同一个弹窗，因为用户的心智是「我要补一笔账」，
 * 而不是「我要用某个功能」。选哪种方式只是手段。
 *
 * 默认落在「截图识别」：真实场景里九成是「付完钱立刻截图，回头再补」，
 * 手动输入只留给现场没截到图、或者事后凭记忆补的一笔。
 *
 * 边界：这里只收集输入、做即时校验、把脏活交给插件层。金额换算、
 * 去重、分类一律不在这里做——那些逻辑必须留在 core 里可测。
 */

import { Modal, Notice, type App } from 'obsidian'

import type { Category, Entry } from '../core/model/types'
import type { ManualEntryInput, ManualFlow } from '../core/manual/record'
import { validateManualEntry } from '../core/manual/record'
import { enabledPaymentMethodNames } from '../core/payment/methods'
import { categoryLabelOf, categoryPatch, type PickedCategory } from '../core/classify/category-tree'
import type BzBillPlugin from '../main'
import { t, type MsgKey } from '../i18n/strings'
import { currencySymbol, currencyUnit } from '../core/ledger/currency'
import { can } from '../license/entitlement'
import { confirmAction } from './confirm-modal'
import { CategoryPickerModal } from './category-picker'
import { entryTabNeedsUnlock, entryTabsView, type EntryTab } from './entry-gate'
import { formatCents } from './format'
import { focusScrollDelta, type RectLike } from './focus-scroll'
import { button, combobox, icon, type ComboHandle, type ComboOption } from './kit'
import { trackModal } from './modal-registry'
import { openUnlock } from './unlock-modal'
import { bindViewportChange } from './viewport'

const FLOW_OPTIONS: readonly { value: ManualFlow; labelKey: MsgKey }[] = [
  { value: 'expense', labelKey: 'entry.flow.expense' },
  { value: 'income', labelKey: 'entry.flow.income' },
  { value: 'refund', labelKey: 'entry.flow.refund' },
  { value: 'transfer', labelKey: 'entry.flow.transfer' },
]

/** 只接受这些图片类型，其他类型模型也不认 */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

const TAB_LABELS: Record<EntryTab, MsgKey> = {
  screenshot: 'entry.tab.screenshot',
  manual: 'entry.tab.manual',
}

interface PickedImage {
  name: string
  mime: string
  bytes: Uint8Array
  objectUrl: string
}

function todayText(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function inferMime(file: File): string {
  if (file.type !== '') return file.type
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

/** 某一流向下可选的分类：转账不计收支不给分类；退款冲支出侧 */
function categoriesForFlow(flow: ManualFlow, all: readonly Category[]): Category[] {
  if (flow === 'transfer') return []
  const kind = flow === 'income' ? 'income' : 'expense'
  return all.filter((category) => !category.hidden && category.kind === kind)
}

export class EntryModal extends Modal {
  private readonly plugin: BzBillPlugin
  private tab: EntryTab = 'screenshot'
  /** 点的是「截图录入」但没配 Key，自动退回手动输入：渲染时补一句原因 */
  private fellBackToManual = false

  private images: PickedImage[] = []

  /** 账本里出现过的商户，按最近一次出现排序 */
  private merchants: ComboOption[] = []
  private merchantCombo: ComboHandle | null = null
  private lightbox: HTMLElement | null = null
  /** 视口监听解绑；键盘弹出 / 收起后把聚焦字段再滚进可视区 */
  private viewportCleanup: (() => void) | null = null

  /** 聚焦任一表单字段时滚进内容区可视范围，不被软键盘挡住 */
  private readonly handleFocusIn = (event: FocusEvent): void => {
    const target = event.target
    if (target instanceof HTMLElement) this.scrollFocusedIntoView(target)
  }

  private readonly pasteHandler = (event: ClipboardEvent): void => {
    if (this.tab !== 'screenshot') return
    const items = event.clipboardData?.items
    if (items === undefined) return
    const files: File[] = []
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      if (item === undefined || item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file !== null && IMAGE_TYPES.includes(inferMime(file))) files.push(file)
    }
    if (files.length === 0) return
    event.preventDefault()
    void this.addFiles(files)
  }

  private readonly escapeHandler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    if (this.lightbox === null) return
    event.stopPropagation()
    this.closeLightbox()
  }

  constructor(app: App, plugin: BzBillPlugin, tab: EntryTab = 'screenshot') {
    super(app)
    this.plugin = plugin
    this.tab = tab
  }

  /** 卸载登记（见 ui/modal-registry）：插件禁用 / 重载时统一关掉 */
  private untrack: () => void = () => undefined

  override onOpen(): void {
    this.untrack = trackModal(this)
    // 没配 Key 时截图识别不可用：第一眼就给一个能用的表单，别让用户先看红色警告。
    // 但要说明为什么点的「截图录入」变成了手动输入，否则像是点错了。
    if (this.tab === 'screenshot' && !this.plugin.aiConfigured()) {
      this.tab = 'manual'
      this.fellBackToManual = true
    }
    this.modalEl.addClass('bz-entry-modal', 'bz-bill-sheet')
    this.contentEl.addClass('bz-entry')
    document.addEventListener('paste', this.pasteHandler)
    document.addEventListener('keydown', this.escapeHandler, true)
    this.render()
    this.contentEl.addEventListener('focusin', this.handleFocusIn)
    this.bindViewportReflow()
    void this.loadMerchants()
  }

  override onClose(): void {
    this.untrack()
    this.untrack = () => undefined
    document.removeEventListener('paste', this.pasteHandler)
    document.removeEventListener('keydown', this.escapeHandler, true)
    this.contentEl.removeEventListener('focusin', this.handleFocusIn)
    this.viewportCleanup?.()
    this.viewportCleanup = null
    this.closeLightbox()
    this.releaseImages()
    this.contentEl.empty()
  }

  /** 键盘弹出 / 收起后，重新把当前聚焦字段滚进可视区 */
  private bindViewportReflow(): void {
    const reflow = (): void => {
      const active = document.activeElement
      if (active instanceof HTMLElement && this.contentEl.contains(active)) {
        this.scrollFocusedIntoView(active)
      }
    }
    this.viewportCleanup = bindViewportChange(reflow)
  }

  /** 容器与可视视口的交集：键盘挡住的下半截不算可视区 */
  private visibleRect(container: RectLike): RectLike {
    const vv = window.visualViewport
    if (vv == null) return container
    const top = Math.max(container.top, vv.offsetTop)
    const bottom = Math.min(container.bottom, vv.offsetTop + vv.height)
    return { top, bottom }
  }

  /** 把聚焦字段滚到可视区内，留 12px 呼吸位；已在区内则不动 */
  private scrollFocusedIntoView(target: HTMLElement): void {
    const containerRect = this.contentEl.getBoundingClientRect()
    const delta = focusScrollDelta(target.getBoundingClientRect(), this.visibleRect(containerRect), 12)
    if (delta !== 0) this.contentEl.scrollTop += delta
  }

  private releaseImages(): void {
    for (const image of this.images) URL.revokeObjectURL(image.objectUrl)
    this.images = []
  }

  /**
   * 读账本里出现过的商户，给下拉兜底。
   *
   * 失败就当没有历史数据——不能因为读不出账本，连手输都不让用。
   */
  private async loadMerchants(): Promise<void> {
    let entries: Entry[] = []
    try {
      entries = await this.plugin.repo.listEntries()
    } catch {
      return
    }

    const seen = new Map<string, { count: number; last: string }>()
    for (const entry of entries) {
      const name = entry.merchant.trim()
      if (name === '') continue
      const current = seen.get(name)
      if (current === undefined) seen.set(name, { count: 1, last: entry.date })
      else {
        current.count += 1
        if (entry.date > current.last) current.last = entry.date
      }
    }

    this.merchants = [...seen.entries()]
      .sort((a, b) => b[1].last.localeCompare(a[1].last))
      .slice(0, 400)
      .map(([name, info]) => ({ value: name, label: name, hint: t('insight.merchant.count', { n: info.count }) }))

    this.merchantCombo?.setOptions(this.merchants)
  }

  private switchTab(tab: EntryTab): void {
    if (this.tab === tab) return
    // 未解锁时截图页签不切过去，直接把用户送到对照表的截图那一行；
    // 背后的手动表单保留，关掉对照表还能接着填。
    if (entryTabNeedsUnlock(tab, can('screenshot'))) {
      openUnlock(this.app, 'screenshot')
      return
    }
    this.tab = tab
    this.render()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: t('entry.title') })

    // 两个页签始终可见：截图是高级能力，但不该被藏起来。
    // 未解锁时点截图页签会转去对照表（见 switchTab），而不是什么都不发生。
    const tabsView = entryTabsView(this.tab, can('screenshot'))
    const tabs = root.createDiv({ cls: 'bz-entry-tabs' })
    for (const tab of tabsView.tabs) {
      const locked = tabsView.locked.includes(tab)
      const buttonEl = tabs.createEl('button', {
        cls: `bz-entry-tab${tab === tabsView.active ? ' is-active' : ''}`,
      })
      buttonEl.type = 'button'
      buttonEl.createSpan({ text: t(TAB_LABELS[tab]) })
      if (locked) buttonEl.createSpan({ cls: 'bz-tab-pro', text: t('plan.col.pro') })
      buttonEl.addEventListener('click', () => this.switchTab(tab))
    }

    if (this.tab === 'manual' && this.fellBackToManual) {
      root.createDiv({ cls: 'bz-shot-warn', text: t('entry.noKeyFallback') })
    }

    if (this.tab === 'manual') this.renderManual(root)
    else this.renderScreenshot(root)
  }

  private footer(root: HTMLElement, hint: string): HTMLElement {
    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    if (hint !== '') foot.createDiv({ cls: 'bz-entry-hint', text: hint })
    return foot.createDiv({ cls: 'bz-entry-btns' })
  }

  // ============================================================
  // 手动
  // ============================================================

  private renderManual(root: HTMLElement): void {
    const form = root.createDiv({ cls: 'bz-form' })

    const errorBox = form.createDiv({ cls: 'bz-form-errors' })
    errorBox.setCssProps({ display: 'none' })

    const field = (label: string, hint?: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.addClass('bz-field-full')
      const head = wrap.createDiv({ cls: 'bz-field-head' })
      head.createSpan({ cls: 'bz-field-label', text: label })
      if (hint !== undefined) head.createSpan({ cls: 'bz-field-hint', text: hint })
      return wrap
    }

    const dateInput = field(t('entry.field.date')).createEl('input', { cls: 'bz-input', type: 'date' })
    dateInput.value = todayText()

    const timeInput = field(t('entry.field.time'), t('entry.field.timeHint')).createEl('input', {
      cls: 'bz-input',
      type: 'time',
    })
    timeInput.value = new Date().toTimeString().slice(0, 5)

    // 商户：账本里记过的名字直接挑，没记过的照常打字。
    // 下拉里带「12 笔」的提示，帮用户认出自己想选的是哪一个。
    const merchantField = field(
      t('entry.field.merchant'),
      t('entry.field.merchantHint'),
      true,
    )
    this.merchantCombo = combobox(merchantField, {
      options: this.merchants,
      placeholder: t('entry.placeholder.merchant'),
      allowCustom: true,
      icon: 'store',
      emptyText: t('entry.empty.merchant'),
    })

    const amountWrap = field(t('entry.field.amount', { cur: currencyUnit() })).createDiv({ cls: 'bz-amount-wrap' })
    amountWrap.createSpan({ cls: 'bz-currency', text: currencySymbol() })
    const amountInput = amountWrap.createEl('input', { cls: 'bz-input bz-amount', type: 'text' })
    amountInput.placeholder = '18.00'
    amountInput.inputMode = 'decimal'

    const flowWrap = field(t('entry.field.flow'))
    const flowSelect = flowWrap.createEl('select', { cls: 'bz-input' })
    for (const option of FLOW_OPTIONS) {
      const element = flowSelect.createEl('option', { text: t(option.labelKey) })
      element.value = option.value
    }

    // 退款挂到哪笔：只在选「退款」时出现。不选就交给 pairRefunds 自动找
    const refundWrap = field(t('entry.field.refundOf'), t('entry.field.refundOfHint'), true)
    refundWrap.setCssProps({ display: 'none' })
    let refundOfId = ''
    let refundCandidates: Entry[] = []
    let refundOptionsLoaded = false
    const refundCombo = combobox(refundWrap, {
      options: [],
      placeholder: t('entry.placeholder.refundOf'),
      allowCustom: false,
      icon: 'receipt',
      emptyText: t('entry.empty.refundOf'),
      onChange: (value) => {
        refundOfId = value
        const picked = refundCandidates.find((entry) => entry.id === value)
        // 商户为空时顺手填上原支出的商户，省得用户再敲一遍
        if (picked !== undefined && (this.merchantCombo?.getValue() ?? '').trim() === '') {
          this.merchantCombo?.setValue(picked.merchant)
        }
      },
    })
    // 手动清空输入时把选中的账也清掉，避免写库时挂着旧值
    refundCombo.input.addEventListener('input', () => {
      refundOfId = ''
    })
    const loadRefundOptions = (): void => {
      if (refundOptionsLoaded) return
      refundOptionsLoaded = true
      void (async () => {
        const entries = await this.plugin.repo.listEntries()
        refundCandidates = entries
          .filter((entry) => entry.flowType === 'expense')
          .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
          .slice(0, 80)
        refundCombo.setOptions(
          refundCandidates.map((entry) => ({
            value: entry.id,
            label: `${entry.merchant} · ${entry.date.slice(5)} · ${currencySymbol()}${formatCents(entry.amountCents)}`,
          })),
        )
      })()
    }

    // 分类：半屏选择器，一级 / 二级都能选；留空交给规则 + 词典自动判断
    let pickedCategory: PickedCategory = { categoryId: '' }
    const categoryField = field(t('entry.field.category'), t('entry.field.categoryHint'), true)
    const categoryTrigger = categoryField.createEl('button', {
      cls: 'bz-input bz-cat-trigger',
      type: 'button',
    })
    const paintCategory = (): void => {
      categoryTrigger.setText(
        categoryLabelOf(
          this.plugin.allCategories(),
          pickedCategory.categoryId,
          pickedCategory.subCategoryId,
        ) ?? t('entry.flow.auto'),
      )
    }
    paintCategory()
    categoryTrigger.addEventListener('click', () => {
      const flow = flowSelect.value as ManualFlow
      new CategoryPickerModal(this.app, {
        categories: categoriesForFlow(flow, this.plugin.allCategories()),
        value: pickedCategory.categoryId === '' ? undefined : pickedCategory,
        noneLabel: t('entry.flow.auto'),
        onPick: (pick) => {
          if (pick === null) return
          pickedCategory = pick
          paintCategory()
        },
      }).open()
    })

    flowSelect.addEventListener('change', () => {
      const flow = flowSelect.value as ManualFlow
      pickedCategory = { categoryId: '' }
      paintCategory()
      categoryField.setCssProps({ display: flow === 'transfer' ? 'none' : '' })
      const needsRefund = flow === 'refund'
      refundWrap.setCssProps({ display: needsRefund ? '' : 'none' })
      if (needsRefund) loadRefundOptions()
    })

    // 付款方式：选项来自设置里启用的项；一条启用的都没有时整栏隐藏。
    // 选填，默认带出上次用过的（仍启用时），否则「不填」。
    const enabledMethods = enabledPaymentMethodNames(this.plugin.settings.paymentMethods)
    let payMethodSelect: HTMLSelectElement | null = null
    if (enabledMethods.length > 0) {
      const payField = field(t('entry.field.payMethod'), t('entry.field.payMethodHint'), true)
      payMethodSelect = payField.createEl('select', { cls: 'bz-input' })
      const none = payMethodSelect.createEl('option', { text: t('entry.payMethod.none') })
      none.value = ''
      const last = this.plugin.settings.lastPaymentMethod
      const preferred = enabledMethods.includes(last) ? last : ''
      for (const name of enabledMethods) {
        const option = payMethodSelect.createEl('option', { text: name })
        option.value = name
      }
      payMethodSelect.value = preferred
    }

    const noteInput = field(t('entry.field.note'), t('entry.field.noteHint'), true).createEl(
      'textarea',
      {
        cls: 'bz-input bz-textarea',
      },
    )
    noteInput.rows = 3
    noteInput.placeholder = t('entry.placeholder.note')

    // 提示位留空：金额与存储单位是内部实现，用户不需要在录入时被教育
    const btns = this.footer(root, '')

    button(btns, {
      label: t('entry.btn.cancel'),
      onClick: () => this.close(),
    })

    const submit = button(btns, {
      label: t('entry.btn.save'),
      variant: 'accent',
      onClick: () => write(),
    })

    const showErrors = (errors: string[]): void => {
      errorBox.empty()
      errorBox.style.display = errors.length === 0 ? 'none' : 'block'
      for (const error of errors) errorBox.createDiv({ cls: 'bz-form-error', text: error })
    }

    const write = (): void => {
      const pickedPatch = categoryPatch(pickedCategory)
      const categoryFields =
        pickedPatch === null
          ? {}
          : {
              categoryId: pickedPatch.categoryId,
              ...(pickedPatch.subCategoryId === undefined
                ? {}
                : { subCategoryId: pickedPatch.subCategoryId }),
            }

      const payMethod = payMethodSelect?.value ?? ''
      const input: ManualEntryInput = {
        date: dateInput.value.trim(),
        time: timeInput.value.trim(),
        merchant: this.merchantCombo?.getValue() ?? '',
        amount: amountInput.value.trim(),
        flow: flowSelect.value as ManualFlow,
        ...(payMethod === '' ? {} : { payMethod }),
        ...(noteInput.value.trim() === '' ? {} : { note: noteInput.value.trim() }),
        ...(flowSelect.value === 'refund' && refundOfId !== '' ? { refundOf: refundOfId } : {}),
        ...categoryFields,
      }

      const checked = validateManualEntry(input)
      if (!checked.ok) {
        showErrors(checked.errors)
        return
      }
      showErrors([])

      submit.disabled = true
      submit.setText(t('entry.btn.saving'))
      void (async () => {
        try {
          const result = await this.plugin.importManualEntry(input)
          if (result.added === 0) {
            new Notice(t('entry.notice.duplicate'))
          } else {
            // 记住这次选过的付款方式，下次记账默认带出
            if (payMethod !== '' && this.plugin.settings.lastPaymentMethod !== payMethod) {
              this.plugin.settings.lastPaymentMethod = payMethod
              try {
                await this.plugin.saveSettings()
              } catch {
                /* 账已记下，设置落盘失败不阻断 */
              }
            }
            new Notice(t('entry.notice.saved'))
          }
          this.close()
        } catch (error) {
          showErrors([error instanceof Error ? error.message : String(error)])
        } finally {
          submit.disabled = false
          submit.setText(t('entry.btn.save'))
        }
      })()
    }

    amountInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') write()
    })

    window.setTimeout(() => this.merchantCombo?.focus(), 0)
  }

  // ============================================================
  // 截图
  // ============================================================

  private renderScreenshot(root: HTMLElement): void {
    // 不再区分「分类模型 / 视觉模型」：现在用的模型直接看图，
    // 只要 API Key 配好就能识别，少一个容易配错的设置项。
    const hasKey = this.plugin.aiConfigured()

    const warn = root.createDiv({ cls: 'bz-shot-warn' })
    if (!hasKey) {
      warn.createSpan({ cls: 'bz-dot' })
      warn.createSpan({
        text: t('entry.noKey'),
      })
    } else {
      warn.setCssProps({
        background: 'var(--bz-accent-soft)',
        borderColor: 'transparent',
        color: 'var(--bz-muted)',
      })
      warn.createSpan({ cls: 'bz-dot' })
      warn.createSpan({
        text:
          this.images.length > 0
            ? t('entry.cost', { n: this.images.length })
            : t('entry.paste'),
      })
    }

    const drop = root.createDiv({ cls: 'bz-drop' })
    const badge = drop.createDiv({ cls: 'bz-drop-icon' })
    icon(badge, 'image')
    drop.createEl('b', { text: t('entry.drop.title') })
    drop.createSpan({ text: t('entry.drop.desc') })

    const picker = drop.createEl('input', { type: 'file' })
    picker.accept = IMAGE_TYPES.join(',')
    picker.multiple = true
    picker.setCssProps({ display: 'none' })

    drop.addEventListener('click', () => picker.click())
    picker.addEventListener('change', () => {
      const files = Array.from(picker.files ?? [])
      if (files.length > 0) void this.addFiles(files)
      picker.value = ''
    })

    drop.addEventListener('dragover', (event) => {
      event.preventDefault()
      drop.addClass('is-over')
    })
    drop.addEventListener('dragleave', () => drop.removeClass('is-over'))
    drop.addEventListener('drop', (event) => {
      event.preventDefault()
      drop.removeClass('is-over')
      const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
        IMAGE_TYPES.includes(inferMime(file)),
      )
      if (files.length > 0) void this.addFiles(files)
    })

    const gallery = root.createDiv({ cls: 'bz-thumbs' })
    this.renderGallery(gallery)

    const steps = root.createDiv({ cls: 'bz-steps' })
    steps.createSpan({ text: t('entry.step.one') })
    steps.createSpan({ text: t('entry.step.two') })
    steps.createSpan({ text: t('entry.step.three') })
    steps.createSpan({ cls: 'bz-steps-end', text: t('entry.limitHint') })

    const btns = this.footer(root, t('entry.footer.screenshot'))

    if (this.images.length > 0) {
      button(btns, {
        label: t('entry.btn.clear'),
        onClick: () => {
          this.releaseImages()
          this.render()
        },
      })
    }

    button(btns, {
      label: t('entry.btn.cancel'),
      onClick: () => this.close(),
    })

    const submit = button(btns, {
      label:
        this.images.length > 0
          ? t('entry.btn.recognizeN', { n: this.images.length })
          : t('entry.btn.recognize'),
      variant: 'accent',
      disabled: this.images.length === 0 || !hasKey,
      onClick: () => {
        submit.disabled = true
        submit.setText(t('entry.btn.recognizing'))
        void (async () => {
          try {
            const result = await this.plugin.importScreenshotImages(
              this.images.map((image) => ({
                mime: image.mime,
                bytes: image.bytes,
                name: image.name,
              })),
              (done, total) => submit.setText(t('entry.btn.recognizingN', { done, total })),
            )
            for (const warning of result.warnings) new Notice(warning)
            if (result.drafts === 0) {
              new Notice(t('entry.notice.noDrafts'))
              submit.disabled = false
              submit.setText(t('entry.btn.retry'))
              return
            }
            new Notice(t('entry.notice.drafts', { n: result.drafts }))
            this.close()
          } catch (error) {
            new Notice(
              t('entry.notice.fail', {
                reason: error instanceof Error ? error.message : String(error),
              }),
            )
            submit.disabled = false
            submit.setText(t('entry.btn.retry'))
          }
        })()
      },
    })
  }

  private renderGallery(gallery: HTMLElement): void {
    gallery.empty()

    this.images.forEach((image) => {
      const card = gallery.createDiv({ cls: 'bz-thumb' })
      const preview = card.createEl('img')
      preview.src = image.objectUrl
      preview.alt = image.name
      preview.title = t('entry.preview.zoom')
      // 缩略图只有 72px，看不清金额和日期；点开看原图是识别前唯一的自检手段
      preview.addEventListener('click', () => this.openLightbox(image))

      const zoom = card.createEl('button', { cls: 'bz-thumb-zoom', text: '⤢' })
      zoom.type = 'button'
      zoom.setAttribute('aria-label', t('entry.aria.zoom', { name: image.name }))
      zoom.addEventListener('click', (event) => {
        event.stopPropagation()
        this.openLightbox(image)
      })

      const remove = card.createEl('button', { cls: 'bz-thumb-x', text: '×' })
      remove.type = 'button'
      remove.setAttribute('aria-label', t('entry.aria.remove', { name: image.name }))
      remove.addEventListener('click', (event) => {
        event.stopPropagation()
        void (async () => {
          const ok = await confirmAction(this.app, {
            title: t('confirm.removeAttachment.title'),
            body: t('confirm.removeAttachment.body'),
            confirmLabel: t('confirm.removeAttachment.ok'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          URL.revokeObjectURL(image.objectUrl)
          this.images = this.images.filter((item) => item !== image)
          this.render()
        })()
      })
    })

    const add = gallery.createEl('button', { cls: 'bz-thumb-add', text: '+' })
    add.type = 'button'
    add.setAttribute('aria-label', t('entry.aria.add'))
    add.addEventListener('click', () => {
      const picker = gallery.parentElement?.querySelector<HTMLInputElement>('input[type="file"]')
      picker?.click()
    })
  }

  /** 全屏查看截图：弹窗里 72px 的缩略图认不出金额 */
  private openLightbox(image: PickedImage): void {
    this.closeLightbox()

    const box = document.body.createDiv({ cls: 'bz-lightbox' })
    const img = box.createEl('img')
    img.src = image.objectUrl
    img.alt = image.name

    const close = box.createEl('button', { cls: 'bz-lightbox-close', text: '×' })
    close.type = 'button'
    close.setAttribute('aria-label', t('entry.aria.close'))
    box.createDiv({ cls: 'bz-lightbox-caption', text: image.name })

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

  private async addFiles(files: File[]): Promise<void> {
    const accepted: PickedImage[] = []
    for (const file of files) {
      const mime = inferMime(file)
      if (!IMAGE_TYPES.includes(mime)) continue
      try {
        const buffer = await file.arrayBuffer()
        accepted.push({
          name: file.name,
          mime,
          bytes: new Uint8Array(buffer),
          objectUrl: URL.createObjectURL(file),
        })
      } catch {
        new Notice(t('entry.notice.readFail', { name: file.name }))
      }
    }

    if (accepted.length === 0) return
    this.images.push(...accepted)
    // 单张图最多 6 张：再多模型也会把多图混在一起认
    if (this.images.length > 6) {
      new Notice(t('entry.notice.tooMany'))
      for (const extra of this.images.slice(6)) URL.revokeObjectURL(extra.objectUrl)
      this.images = this.images.slice(0, 6)
    }
    this.render()
  }
}
