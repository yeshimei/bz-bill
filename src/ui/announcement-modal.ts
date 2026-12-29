/**
 * 公告弹窗：文字 / 图片 / 带链接的文字 / 视频，一条只弹一次。
 *
 * 内容来自和更新日志同一份在线数据（`announcement` 字段），远端不可信：
 * 解析层已经把协议、长度、块数都卡过，这里只负责画。图片走 `img` 直出
 * （不带 referrer），视频若不是直链文件就只给一颗「打开视频」，交给系统
 * 浏览器——站内嵌 iframe 在移动端 WebView 里基本放不了。
 */

import { Modal, Notice, type App } from 'obsidian'

import { currentQqGroupNumber, type Announcement, type AnnouncementBlock } from '../data/changelog'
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

export class AnnouncementModal extends Modal {
  private readonly announcement: Announcement
  private untrack: () => void = () => undefined
  private unhideNativeClose: () => void = () => undefined
  /** 不可关闭公告必须点动作才放行；只有动作点击会把它置 true */
  private allowClose = false
  /** 是否有可点的动作（block 里的外链或视频卡片）；直链视频不算动作 */
  private hasAction(): boolean {
    return this.announcement.blocks.some((b) => b.type === 'link' || (b.type === 'video' && !DIRECT_VIDEO_RE.test(b.href)))
  }
  private isLocked(): boolean {
    return this.announcement.dismissible === false && this.hasAction()
  }
  override close(): void {
    if (this.isLocked() && !this.allowClose) return
    super.close()
  }

  constructor(app: App, announcement: Announcement) {
    super(app)
    this.announcement = announcement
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
    const scroll = shell.createDiv({ cls: 'bz-announce-scroll' })
    const title = this.announcement.title
      ? pickText(this.announcement.title)
      : t('announce.title')
    scroll.createEl('h3', { cls: 'bz-announce-title', text: title })
    if (this.announcement.summary) {
      scroll.createEl('p', { cls: 'bz-announce-summary', text: pickText(this.announcement.summary) })
    }
    const body = scroll.createDiv({ cls: 'bz-announce-body' })
    for (const block of this.announcement.blocks) this.renderBlock(body, block)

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

  private renderBlock(body: HTMLElement, block: AnnouncementBlock): void {
    if (block.type === 'text') {
      body.createEl('p', { cls: 'bz-announce-text', text: pickText(block.text) })
      return
    }

    if (block.type === 'image') {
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

    if (block.type === 'link') {
      const link = body.createEl('button', { cls: 'bz-announce-link' })
      link.type = 'button'
      link.createSpan({ cls: 'bz-announce-link-text', text: pickText(block.text) })
      if (!block.href.startsWith('qq-group:')) {
        link.createSpan({ cls: 'bz-announce-link-arrow', text: '↗' })
      }
      link.addEventListener('click', () => {
        this.runAction(block.href)
        if (this.isLocked()) {
          this.allowClose = true
          this.close()
        }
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
      if (this.isLocked()) {
        this.allowClose = true
        this.close()
      }
    })
  }
}
