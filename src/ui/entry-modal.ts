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
import type BzBillPlugin from '../main'
import { categoryIcon } from './category-icons'
import { button, combobox, icon, type ComboHandle, type ComboOption } from './kit'

type Tab = 'screenshot' | 'manual'

const FLOW_OPTIONS: readonly { value: ManualFlow; label: string }[] = [
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'refund', label: '退款' },
  { value: 'transfer', label: '转账（不计收支）' },
]

/** 只接受这些图片类型，其他类型模型也不认 */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** 最近用过的商户单独成组；再多就淹没「其实常点的就那几个」 */
const RECENT_MERCHANT_COUNT = 3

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

/**
 * 分类下拉的选项：一级 + 缩进的二级。
 *
 * 一级分类本身也是可选项——商户是「餐饮」整体的时候，用户不该被迫
 * 往下钻一层。退款按收入侧给选项，因为它冲的是收入方向的流水。
 */
function categoryOptionsFor(flow: ManualFlow, categories: Category[]): ComboOption[] {
  if (flow === 'transfer') {
    return [{ value: '', label: '不计收支', icon: 'arrow-left-right' }]
  }

  // 退款冲的是支出，分类也应落在支出侧：给收入分类会让退款在统计里
  // 挂到「工资」这类名下，和「退款继承原消费分类」的口径正好相反。
  const kind = flow === 'income' ? 'income' : 'expense'
  const options: ComboOption[] = [
    { value: '', label: '自动判断', hint: '规则 + 词典', icon: 'sparkles' },
  ]

  for (const top of categories) {
    if (top.parentId !== undefined || top.kind !== kind || top.hidden) continue
    options.push({ value: top.id, label: top.name, icon: categoryIcon(top.id) })
    for (const child of categories.filter((category) => category.parentId === top.id)) {
      if (child.hidden) continue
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

export class EntryModal extends Modal {
  private readonly plugin: BzBillPlugin
  private tab: Tab = 'screenshot'

  private images: PickedImage[] = []

  /** 账本里出现过的商户，按最近一次出现排序 */
  private merchants: ComboOption[] = []
  private merchantCombo: ComboHandle | null = null
  private lightbox: HTMLElement | null = null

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

  constructor(app: App, plugin: BzBillPlugin, tab: Tab = 'screenshot') {
    super(app)
    this.plugin = plugin
    this.tab = tab
  }

  override onOpen(): void {
    // 没配 Key 时截图识别不可用：第一眼就给一个能用的表单，别让用户先看红色警告
    if (this.tab === 'screenshot' && this.plugin.settings.aiApiKey.trim() === '') {
      this.tab = 'manual'
    }
    this.modalEl.addClass('bz-entry-modal')
    this.contentEl.addClass('bz-entry')
    document.addEventListener('paste', this.pasteHandler)
    document.addEventListener('keydown', this.escapeHandler, true)
    this.render()
    void this.loadMerchants()
  }

  override onClose(): void {
    document.removeEventListener('paste', this.pasteHandler)
    document.removeEventListener('keydown', this.escapeHandler, true)
    this.closeLightbox()
    this.releaseImages()
    this.contentEl.empty()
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
      .map(([name, info], index) => ({
        value: name,
        label: name,
        hint: `${info.count} 笔`,
        // 商户用首字色块，不用统一图标：拼多多和拼多多平台商户必须一眼分开
        avatar: name,
        group: index < RECENT_MERCHANT_COUNT ? '最近用过' : '更多商户',
      }))

    this.merchantCombo?.setOptions(this.merchants)
  }

  private switchTab(tab: Tab): void {
    if (this.tab === tab) return
    this.tab = tab
    this.render()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: '记一笔账' })

    // 截图在前：这是更常用、更省事的入口，手动输入不该抢第一屏
    const tabs = root.createDiv({ cls: 'bz-entry-tabs' })
    const shot = tabs.createEl('button', {
      cls: `bz-entry-tab${this.tab === 'screenshot' ? ' is-active' : ''}`,
      text: '截图识别',
    })
    shot.type = 'button'
    shot.addEventListener('click', () => this.switchTab('screenshot'))
    const manual = tabs.createEl('button', {
      cls: `bz-entry-tab${this.tab === 'manual' ? ' is-active' : ''}`,
      text: '手动输入',
    })
    manual.type = 'button'
    manual.addEventListener('click', () => this.switchTab('manual'))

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
    errorBox.style.display = 'none'

    const field = (label: string, hint?: string, full = false): HTMLElement => {
      const wrap = form.createDiv({ cls: 'bz-field' })
      if (full) wrap.style.gridColumn = '1 / -1'
      const head = wrap.createDiv({ cls: 'bz-field-head' })
      head.createSpan({ cls: 'bz-field-label', text: label })
      if (hint !== undefined) head.createSpan({ cls: 'bz-field-hint', text: hint })
      return wrap
    }

    const dateInput = field('日期').createEl('input', { cls: 'bz-input', type: 'date' })
    dateInput.value = todayText()

    const timeInput = field('时间', '可空').createEl('input', {
      cls: 'bz-input',
      type: 'time',
    })
    timeInput.value = new Date().toTimeString().slice(0, 5)

    // 商户：账本里记过的名字直接挑，没记过的照常打字。
    // 下拉里带「12 笔」的提示，帮用户认出自己想选的是哪一个。
    const merchantField = field('商户 / 对方', '从账本里选，或直接输入', true)
    this.merchantCombo = combobox(merchantField, {
      options: this.merchants,
      placeholder: '搜一下，例如 瑞幸',
      allowCustom: true,
      icon: 'store',
      emptyText: '账本里没有这个商户，直接输入即可',
    })

    const amountWrap = field('金额（元）').createDiv({ cls: 'bz-amount-wrap' })
    amountWrap.createSpan({ cls: 'bz-currency', text: '¥' })
    const amountInput = amountWrap.createEl('input', { cls: 'bz-input bz-amount', type: 'text' })
    amountInput.placeholder = '18.00'
    amountInput.inputMode = 'decimal'

    const flowWrap = field('类型')
    const flowSelect = flowWrap.createEl('select', { cls: 'bz-input' })
    for (const option of FLOW_OPTIONS) {
      const element = flowSelect.createEl('option', { text: option.label })
      element.value = option.value
    }

    // 分类：一级 + 缩进的二级，带 Obsidian 原生图标；输入即可过滤
    const categoryField = field('分类', '可空，留空自动判断', true)
    const categoryCombo = combobox(categoryField, {
      options: categoryOptionsFor('expense', this.plugin.allCategories()),
      placeholder: '搜索分类，例如 咖啡',
      allowCustom: false,
      icon: 'shapes',
      emptyText: '没有匹配的分类',
    })

    flowSelect.addEventListener('change', () => {
      categoryCombo.setOptions(
        categoryOptionsFor(flowSelect.value as ManualFlow, this.plugin.allCategories()),
      )
      categoryCombo.setValue('')
    })

    const noteInput = field('备注', '可空，支持多行', true).createEl('textarea', {
      cls: 'bz-input bz-textarea',
    })
    noteInput.rows = 3
    noteInput.placeholder = '比如「和同事一起」「报销用」'

    // 提示位留空：金额与存储单位是内部实现，用户不需要在录入时被教育
    const btns = this.footer(root, '')

    button(btns, {
      label: '取消',
      onClick: () => this.close(),
    })

    const submit = button(btns, {
      label: '记下来',
      variant: 'accent',
      onClick: () => write(),
    })

    const showErrors = (errors: string[]): void => {
      errorBox.empty()
      errorBox.style.display = errors.length === 0 ? 'none' : 'block'
      for (const error of errors) errorBox.createDiv({ cls: 'bz-form-error', text: error })
    }

    const write = (): void => {
      const categoryId = categoryCombo.getValue().trim()
      const picked = this.plugin.allCategories().find((item) => item.id === categoryId)
      const categoryFields =
        categoryId === ''
          ? {}
          : picked?.parentId === undefined
            ? { categoryId }
            : { categoryId: picked.parentId, subCategoryId: categoryId }

      const input: ManualEntryInput = {
        date: dateInput.value.trim(),
        time: timeInput.value.trim(),
        merchant: this.merchantCombo?.getValue() ?? '',
        amount: amountInput.value.trim(),
        flow: flowSelect.value as ManualFlow,
        ...(noteInput.value.trim() === '' ? {} : { note: noteInput.value.trim() }),
        ...categoryFields,
      }

      const checked = validateManualEntry(input)
      if (!checked.ok) {
        showErrors(checked.errors)
        return
      }
      showErrors([])

      submit.disabled = true
      submit.setText('正在写入…')
      void (async () => {
        try {
          const result = await this.plugin.importManualEntry(input)
          if (result.added === 0) {
            new Notice('这笔账已经在账本里了，没有重复写入')
          } else {
            new Notice('已记一笔')
          }
          this.close()
        } catch (error) {
          showErrors([error instanceof Error ? error.message : String(error)])
        } finally {
          submit.disabled = false
          submit.setText('记下来')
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
    const hasKey = this.plugin.settings.aiApiKey.trim() !== ''

    const warn = root.createDiv({ cls: 'bz-shot-warn' })
    if (!hasKey) {
      warn.createSpan({ cls: 'bz-dot' })
      warn.createSpan({
        text: '还没有配置 API Key。去 设置 → bz bill → AI 里填一个。',
      })
    } else {
      warn.style.background = 'var(--bz-accent-soft)'
      warn.style.borderColor = 'transparent'
      warn.style.color = 'var(--bz-muted)'
      warn.createSpan({ cls: 'bz-dot' })
      warn.createSpan({
        text:
          this.images.length > 0
            ? `这次识别会调用 ${this.images.length} 次模型，按张计费。`
            : '粘贴（Ctrl / ⌘ + V）支付截图，可以一次放多张。',
      })
    }

    const drop = root.createDiv({ cls: 'bz-drop' })
    const badge = drop.createDiv({ cls: 'bz-drop-icon' })
    icon(badge, 'image')
    drop.createEl('b', { text: '拖入 / 点击选择 / 直接粘贴' })
    drop.createSpan({ text: '支付宝、微信、银行 App 的账单截图都行' })

    const picker = drop.createEl('input', { type: 'file' })
    picker.accept = IMAGE_TYPES.join(',')
    picker.multiple = true
    picker.style.display = 'none'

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
    steps.createSpan({ text: '1 识别' })
    steps.createSpan({ text: '2 审核' })
    steps.createSpan({ text: '3 入库' })
    steps.createSpan({ cls: 'bz-steps-end', text: '最多 6 张 · 单张 ≤ 5 MB' })

    const btns = this.footer(root, '识别结果进入审核页，不会直接写库')

    if (this.images.length > 0) {
      button(btns, {
        label: '清空',
        onClick: () => {
          this.releaseImages()
          this.render()
        },
      })
    }

    button(btns, {
      label: '取消',
      onClick: () => this.close(),
    })

    const submit = button(btns, {
      label: this.images.length > 0 ? `识别 ${this.images.length} 张截图` : '识别截图',
      variant: 'accent',
      disabled: this.images.length === 0 || !hasKey,
      onClick: () => {
        submit.disabled = true
        submit.setText('识别中…')
        void (async () => {
          try {
            const result = await this.plugin.importScreenshotImages(
              this.images.map((image) => ({
                mime: image.mime,
                bytes: image.bytes,
                name: image.name,
              })),
              (done, total) => submit.setText(`识别中… ${done}/${total}`),
            )
            for (const warning of result.warnings) new Notice(warning)
            if (result.drafts === 0) {
              new Notice('没有从截图里认出交易，换一张清楚的试试')
              submit.disabled = false
              submit.setText('重新识别')
              return
            }
            new Notice(`认出 ${result.drafts} 笔，去审核页确认`)
            this.close()
          } catch (error) {
            new Notice(`截图识别失败：${error instanceof Error ? error.message : String(error)}`)
            submit.disabled = false
            submit.setText('重新识别')
          }
        })()
      },
    })
  }

  private renderGallery(gallery: HTMLElement): void {
    gallery.empty()

    this.images.forEach((image, index) => {
      const card = gallery.createDiv({ cls: 'bz-thumb' })
      const preview = card.createEl('img')
      preview.src = image.objectUrl
      preview.alt = image.name
      preview.title = '点击放大查看'
      // 缩略图只有 72px，看不清金额和日期；点开看原图是识别前唯一的自检手段
      preview.addEventListener('click', () => this.openLightbox(image))

      const zoom = card.createEl('button', { cls: 'bz-thumb-zoom', text: '⤢' })
      zoom.type = 'button'
      zoom.setAttribute('aria-label', `放大查看 ${image.name}`)
      zoom.addEventListener('click', (event) => {
        event.stopPropagation()
        this.openLightbox(image)
      })

      const remove = card.createEl('button', { cls: 'bz-thumb-x', text: '×' })
      remove.type = 'button'
      remove.setAttribute('aria-label', `移除 ${image.name}`)
      remove.addEventListener('click', (event) => {
        event.stopPropagation()
        URL.revokeObjectURL(image.objectUrl)
        this.images.splice(index, 1)
        this.render()
      })
    })

    const add = gallery.createEl('button', { cls: 'bz-thumb-add', text: '+' })
    add.type = 'button'
    add.setAttribute('aria-label', '继续添加截图')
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
    close.setAttribute('aria-label', '关闭预览')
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
        new Notice(`${file.name} 读取失败`)
      }
    }

    if (accepted.length === 0) return
    this.images.push(...accepted)
    // 单张图最多 6 张：再多模型也会把多图混在一起认
    if (this.images.length > 6) {
      new Notice('一次最多识别 6 张，多余的已忽略')
      for (const extra of this.images.slice(6)) URL.revokeObjectURL(extra.objectUrl)
      this.images = this.images.slice(0, 6)
    }
    this.render()
  }
}
