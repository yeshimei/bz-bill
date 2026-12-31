/**
 * 公告弹窗：文字 / 图片 / 带链接的文字 / 视频 / 站内动作块，一条只弹一次。
 *
 * 内容来自和更新日志同一份在线数据（`announcement` 字段），远端不可信：
 * 解析层已经把协议、长度、块数都卡过，这里只负责画。图片走 `img` 直出
 * （不带 referrer），视频若不是直链文件就只给一颗「打开视频」，交给系统
 * 浏览器——站内嵌 iframe 在移动端 WebView 里基本放不了。
 *
 * 正常流程传入 `resolveAnnouncement` 的结果（已选文的扁平块）；授权服务
 * 通知等直构造场景不传 resolved，沿用 Announcement 上的 L10n 现取。
 */

import { Modal, Notice, type App } from 'obsidian'

import {
  currentQqGroupNumber,
  type Announcement,
  type AnnouncementActionKind,
  type ResolvedAnnouncement,
} from '../data/changelog'
import { openExternalUrl } from '../data/links'
import { locale, t } from '../i18n/strings'
import { trackModal } from './modal-registry'
import { hideNativeClose } from './native-close'
import { setHtml } from './dom'

const PLAY_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5v11l9-5.5-9-5.5z" fill="currentColor"/></svg>'

/** 直链视频文件才用原生播放器；B 站 / YouTube 这类页面链接只给外跳 */
const DIRECT_VIDEO_RE = /\.(mp4|webm|ogv|ogg|mov)(\?.*)?$/i

function pickText(text: { zh: string; en: string }): string {
  return locale() === 'en' ? text.en : text.zh
}

/** 站内动作块回调：settings 打开本插件设置，changelog 打开本插件更新日志 */
export interface AnnouncementModalHandlers {
  onAction?: (action: AnnouncementActionKind) => void
}

/** 渲染层统一的扁平块（resolved 结果或由旧版 Announcement 折算） */
type ModalBlockView =
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'video'; href: string }
  | { kind: 'action'; action: AnnouncementActionKind; text: string }

export class AnnouncementModal extends Modal {
  private readonly announcement: Announcement
  private readonly resolved: ResolvedAnnouncement | null
  private readonly handlers: AnnouncementModalHandlers
  private untrack: () => void = () => undefined
  private unhideNativeClose: () => void = () => undefined
  /** 不可关闭公告必须点动作才放行；只有动作点击会把它置 true */
  private allowClose = false
  /** 是否有可点的动作（外链链接 / 外链视频卡片 / 站内动作块）；直链视频不算动作 */
  private hasAction(): boolean {
    return this.viewBlocks().some(
      (b) =>
        b.kind === 'link' ||
        b.kind === 'action' ||
        (b.kind === 'video' && !DIRECT_VIDEO_RE.test(b.href)),
    )
  }
  private isLocked(): boolean {
    return this.announcement.dismissible === false && this.hasAction()
  }
  override close(): void {
    if (this.isLocked() && !this.allowClose) return
    super.close()
  }

  constructor(
    app: App,
    announcement: Announcement,
    opts: { resolved?: ResolvedAnnouncement; handlers?: AnnouncementModalHandlers } = {},
  ) {
    super(app)
    this.announcement = announcement
    this.resolved = opts.resolved ?? null
    this.handlers = opts.handlers ?? {}
  }

  override onOpen(): void {
    this.untrack = trackModal(this)
    this.modalEl.addClass('bz-announce-modal', 'bz-sp-skin', 'bz-overlay-popup', 'bz-bill-sheet')
    const sev = this.announcement.severity || 'info'
    this.modalEl.addClass('bz-announce-sev-' + sev)
    if (this.isLocked()) this.modalEl.addClass('bz-announce-locked')
    this.unhideNativeClose = hideNativeClose(this.modalEl)
    this.contentEl.empty()

    const shell = this.contentEl.createDiv({ cls: 'bz-announce' })
    const head = shell.createDiv({ cls: 'bz-announce-head' })
    const brand = head.createDiv({ cls: 'bz-announce-brand' })
    brand.createSpan({ cls: 'bz-announce-seal', text: 'BZ' })
    brand.createSpan({ cls: 'bz-announce-kicker', text: `BZ BILL · ${t('announce.title')}` })
    if (!this.isLocked()) {
      const x = head.createEl('button', { cls: 'bz-announce-x' })
      x.type = 'button'
      x.createSpan({ cls: 'bz-announce-sr', text: t('announce.close') })
      x.createSpan({ text: '×' })
      x.addEventListener('click', () => this.close())
    }
    const scroll = shell.createDiv({ cls: 'bz-announce-scroll' })

    const title =
      this.resolved?.title ??
      (this.announcement.title ? pickText(this.announcement.title) : t('announce.title'))
    scroll.createEl('h3', { cls: 'bz-announce-title', text: title })
    const summary = this.resolved?.summary
    if (summary !== undefined && summary !== null) {
      scroll.createEl('p', { cls: 'bz-announce-summary', text: summary })
    } else if (this.announcement.summary) {
      scroll.createEl('p', { cls: 'bz-announce-summary', text: pickText(this.announcement.summary) })
    }

    const body = scroll.createDiv({ cls: 'bz-announce-body' })
    for (const block of this.viewBlocks()) this.renderBlock(body, block)

    /* 不可关闭公告（dismissible:false 且有动作）：不渲染底部关闭，只能点动作 / 外链 */
    if (this.isLocked()) return
    const foot = shell.createDiv({ cls: 'bz-announce-foot' })
    const ok = foot.createEl('button', {
      cls: 'bz-btn bz-btn--primary',
      text: t('announce.close'),
    })
    ok.type = 'button'
    ok.addEventListener('click', () => this.close())
  }

  override onClose(): void {
    this.untrack()
    this.unhideNativeClose()
    this.contentEl.empty()
  }

  /** 折算成渲染用扁平块：优先 resolved 结果，否则按旧版 Announcement 的 L10n 现取 */
  private viewBlocks(): ModalBlockView[] {
    if (this.resolved) {
      return this.resolved.blocks.map((b) => {
        switch (b.type) {
          case 'text':
            return { kind: 'text', text: b.text }
          case 'image':
            return { kind: 'image', src: b.src }
          case 'link':
            return { kind: 'link', text: b.text, href: b.href }
          case 'video':
            return { kind: 'video', href: b.href }
          case 'action':
            return { kind: 'action', action: b.action, text: b.text }
        }
      })
    }
    return this.announcement.blocks.map((b) => {
      switch (b.type) {
        case 'text':
          return { kind: 'text', text: pickText(b.text) }
        case 'image':
          return { kind: 'image', src: b.src }
        case 'link':
          return { kind: 'link', text: pickText(b.text), href: b.href }
        case 'video':
          return { kind: 'video', href: b.href }
        case 'action':
          return { kind: 'action', action: b.action, text: pickText(b.text) }
      }
    })
  }

  /** 执行公告动作：QQ 群前缀复制群号，其它外链交给系统浏览器 */
  private runAction(href: string): void {
    if (href.startsWith('qq-group:')) {
      const num = href.slice('qq-group:'.length).trim() || currentQqGroupNumber()
      const pending = navigator.clipboard?.writeText?.(num)
      if (pending !== undefined) {
        void pending.then(() => new Notice(t('announce.qqCopied', { num }))).catch(() => undefined)
      }
      return
    }
    openExternalUrl(href)
  }

  /** 外链 / 视频卡片点完：锁态公告才放行关闭，普通公告保持弹窗不关 */
  private actedOnExternal(): void {
    if (this.isLocked()) {
      this.allowClose = true
      this.close()
    }
  }

  /** 站内动作块点完：放行关闭并关窗（spec 8.4：点击后关闭公告） */
  private actedOnAction(): void {
    if (this.isLocked()) this.allowClose = true
    this.close()
  }

  private renderBlock(body: HTMLElement, block: ModalBlockView): void {
    if (block.kind === 'text') {
      body.createEl('p', { cls: 'bz-announce-text', text: block.text })
      return
    }

    if (block.kind === 'image') {
      const figure = body.createEl('figure', { cls: 'bz-announce-figure' })
      const img = figure.createEl('img', { cls: 'bz-announce-img' })
      img.src = block.src
      img.alt = t('announce.imageAlt')
      img.loading = 'lazy'
      img.referrerPolicy = 'no-referrer'
      /* 图挂了不留一块破图：整块收起 */
      img.addEventListener('error', () => figure.hide())
      return
    }

    if (block.kind === 'link') {
      const link = body.createEl('button', { cls: 'bz-announce-link' })
      link.type = 'button'
      link.createSpan({ cls: 'bz-announce-link-text', text: block.text })
      if (!block.href.startsWith('qq-group:')) {
        link.createSpan({ cls: 'bz-announce-link-arrow', text: '↗' })
      }
      link.addEventListener('click', () => {
        this.runAction(block.href)
        this.actedOnExternal()
      })
      return
    }

    if (block.kind === 'action') {
      const btn = body.createEl('button', { cls: 'bz-announce-link bz-announce-action' })
      btn.type = 'button'
      btn.createSpan({ cls: 'bz-announce-link-text', text: block.text })
      btn.addEventListener('click', () => {
        this.handlers.onAction?.(block.action)
        this.actedOnAction()
      })
      return
    }

    /* video */
    if (DIRECT_VIDEO_RE.test(block.href)) {
      const video = body.createEl('video', { cls: 'bz-announce-video' })
      video.src = block.href
      video.controls = true
      video.preload = 'metadata'
      return
    }
    const card = body.createEl('button', { cls: 'bz-announce-video-card' })
    card.type = 'button'
    const icon = card.createSpan({ cls: 'bz-announce-play' })
    setHtml(icon, PLAY_SVG)
    card.createSpan({ cls: 'bz-announce-video-text', text: t('announce.video') })
    card.addEventListener('click', () => {
      this.runAction(block.href)
      this.actedOnExternal()
    })
  }
}
