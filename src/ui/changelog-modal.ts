/**
 * 更新日志弹窗。
 *
 * 版式跟 bz Reader 的日志窗同一族：抬头一句「更新日志」，下面按版本竖排，
 * 每版三段（新增 / 改进 / 修复），每条左边一枚域名小标签。配色是 bz bill
 * 自己的墨绿，不照搬 Reader 的紫。
 *
 * 日志是**在线数据**（bz 主仓 docs/bzr-data.json 的 billChangelog，取法见
 * data/changelog），所以这一窗有四种状态：缓存秒开 / 加载中 / 没拉到（重试）/
 * 真的还没有内容。拉到新日志只重画列表区，不重开弹窗、不动焦点。
 *
 * 关闭动线交给 Modal 自带的四路（× / 点遮罩 / ESC /「知道了」）。
 */

import { Modal } from 'obsidian'

import type { App } from 'obsidian'

import {
  changelogStatus,
  currentChangelog,
  onChangelogChange,
  pickReleaseFor,
  refreshChangelog,
  type ChangelogEntry,
  type ChangelogRelease,
  type ChangelogStatus,
} from '../data/changelog'
import { openExternalUrl } from '../data/links'
import { locale, t } from '../i18n/strings'
import { button } from './kit'

/** `2026-11-29` → `2026.11.29`；解析不了原样返回 */
function formatDate(iso: string | undefined): string {
  const raw = String(iso ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!m) return raw
  const [, y, mo, d] = m
  if (y === undefined || mo === undefined || d === undefined) return raw
  return `${y}.${mo}.${d}`
}

/** 按界面语言取一半文案：日志只有中文与英文两版，其余语言读英文 */
function pick(text: { zh: string; en: string }): string {
  return locale() === 'zh' ? text.zh : text.en
}

export class ChangelogModal extends Modal {
  /** 打开时想定位的版本（从更新提示进来时给）；null = 只按最新在前铺开 */
  private readonly focusVersion: string | null
  private off: () => void = () => undefined
  private listEl: HTMLElement | null = null

  constructor(app: App, opts: { version?: string } = {}) {
    super(app)
    this.focusVersion = opts.version?.trim() || null
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-log-modal')
    this.contentEl.addClass('bz-log')
    this.render()
    /* 日志变了只重画列表：抬头与页脚不动，用户正在读的那一段不会被顶走 */
    this.off = onChangelogChange(() => this.renderList())
  }

  override onClose(): void {
    this.off()
    this.off = () => undefined
    this.contentEl.empty()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-log-head' })
    head.createDiv({ cls: 'bz-log-kicker', text: t('changelog.kicker') })
    const releases = currentChangelog()
    const version = this.focusVersion ?? releases[0]?.version ?? ''
    /* 没有版本号时不再补一行「更新日志」当标题：kicker 已经是那四个字，
       两行一样的字叠在一起，真机上看着像渲染错位。 */
    if (version) head.createDiv({ cls: 'bz-log-title', text: `v${version}` })

    this.listEl = root.createDiv({ cls: 'bz-log-list' })
    this.renderList()

    const foot = root.createDiv({ cls: 'bz-log-foot' })
    button(foot, { label: t('changelog.close'), variant: 'accent', onClick: () => this.close() })

    /* 每次打开都静默刷一次（force 绕过 60 秒节流；已有请求在飞时复用同一个）：
       24 小时缓存过期后，用户打开这一窗就是想看最新的。失败不打扰，列表照旧。 */
    void refreshChangelog({ force: true }).then(() => {
      if (this.listEl?.isConnected) this.renderList()
    })
  }

  /** 只重画列表区；按当前状态给四种样子 */
  private renderList(): void {
    const host = this.listEl
    if (!host) return
    host.empty()

    const list = currentChangelog()
    const status: ChangelogStatus = changelogStatus()

    if (list.length === 0) {
      if (status === 'loading') {
        host.createDiv({ cls: 'bz-log-note', text: t('changelog.loading') })
        return
      }
      if (status === 'failed') {
        const box = host.createDiv({ cls: 'bz-log-note bz-log-note-failed' })
        box.createSpan({ text: t('changelog.loadFailed') })
        button(box, {
          label: t('changelog.retry'),
          size: 'sm',
          onClick: () => {
            host.empty()
            host.createDiv({ cls: 'bz-log-note', text: t('changelog.loading') })
            void refreshChangelog({ force: true }).then(() => this.renderList())
          },
        })
        return
      }
      host.createDiv({ cls: 'bz-log-note', text: t('changelog.empty') })
      return
    }

    /* 从更新提示进来时，把那一版挪到最前面：用户点「有新版本」就是想看它 */
    const focused = this.focusVersion ? pickReleaseFor(list, this.focusVersion) : null
    const ordered = focused ? [focused, ...list.filter((r) => r !== focused)] : list
    for (const release of ordered) {
      this.renderRelease(host, release, release === ordered[0])
    }
  }

  private renderRelease(host: HTMLElement, release: ChangelogRelease, isFirst: boolean): void {
    const box = host.createDiv({ cls: `bz-log-rel${isFirst ? ' is-first' : ''}` })

    const head = box.createDiv({ cls: 'bz-log-rel-head' })
    head.createSpan({ cls: 'bz-log-ver', text: `v${release.version}` })
    const date = formatDate(release.date)
    if (date) head.createSpan({ cls: 'bz-log-date', text: date })

    this.renderSection(box, t('changelog.added'), release.added)
    this.renderSection(box, t('changelog.improved'), release.improved)
    this.renderSection(box, t('changelog.fixed'), release.fixed)
  }

  private renderSection(
    host: HTMLElement,
    label: string,
    entries: ChangelogEntry[] | undefined,
  ): void {
    if (!entries || entries.length === 0) return
    const section = host.createDiv({ cls: 'bz-log-sec' })
    section.createDiv({ cls: 'bz-log-sec-label', text: label })
    const list = section.createEl('ul', { cls: 'bz-log-items' })
    for (const entry of entries) {
      const item = list.createEl('li', { cls: 'bz-log-item' })
      item.createSpan({ cls: 'bz-log-tag', text: pick(entry.domain) })
      const body = item.createSpan({ cls: 'bz-log-text' })
      body.appendText(pick(entry.text))
      /* 只在有这个字段时才挂链接；地址在解析层已经过白名单，这里再核一次协议 */
      if (entry.issue !== undefined) {
        const link = body.createEl('button', {
          cls: 'bz-log-link',
          text: `#${entry.issue}`,
        })
        link.type = 'button'
        link.addEventListener('click', () => {
          openExternalUrl(`https://github.com/yeshimei/bz-bill/issues/${entry.issue}`)
        })
      }
      if (entry.qq !== undefined && entry.qq) {
        const link = body.createEl('button', { cls: 'bz-log-link', text: t('changelog.qq') })
        link.type = 'button'
        link.addEventListener('click', () => {
          openExternalUrl(entry.qq as string)
        })
      }
    }
  }
}
