/**
 * 更新日志弹窗 —— 与 bz Reader 的日志窗同一副骨架。
 *
 * 左栏版本时间轴 + 右栏单版正文（新增 / 体验优化 / 修复三段），
 * 移动端整篇文档流。DOM 类名和 Reader 的 settings-panel/changelog-note.ts
 * 一致（bz-chgn-*），样式也直接搬自它的 styles.css；数据仍是 bill 自己的
 * 在线日志（data/changelog），链接按本插件改。
 */

import { Modal, type App } from 'obsidian'

import {
  changelogStatus,
  currentChangelog,
  onChangelogChange,
  pickReleaseFor,
  refreshChangelog,
  type ChangelogEntry,
  type ChangelogRelease,
} from '../data/changelog'
import { REPO_URL, openExternalUrl } from '../data/links'
import { currentPatrons } from '../data/patrons'
import { ABOUT_ICONS, QQ_GROUP_NUMBER } from './about-strip'
import { SupportModal } from './support-modal'
import { TutorialModal } from './tutorial-modal'

const SECTIONS = [
  { key: 'added', label: '新功能', cls: 'bz-chgn-g-add' },
  { key: 'improved', label: '体验优化', cls: 'bz-chgn-g-imp' },
  { key: 'fixed', label: '修复', cls: 'bz-chgn-g-fix' },
] as const

const CLOSE_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

function esc(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function pick(text: { zh: string; en: string }): string {
  return text?.zh ?? ''
}

function fmtDate(date?: string): string {
  return esc(String(date ?? '').replace(/-/g, '.'))
}

function entryCount(release: ChangelogRelease): number {
  return SECTIONS.reduce((sum, section) => sum + (release[section.key]?.length ?? 0), 0)
}

function entryLinks(entry: ChangelogEntry): string {
  const parts: string[] = []
  if (entry.issue !== undefined) {
    parts.push(
      `<a class="bz-chgn-lnk" href="https://github.com/yeshimei/bz-bill/issues/${entry.issue}" ` +
        `target="_blank" rel="noopener">#${entry.issue}</a>`,
    )
  }
  if (entry.qq !== undefined && entry.qq !== '') {
    parts.push(`<a class="bz-chgn-lnk" href="${esc(entry.qq)}" target="_blank" rel="noopener">QQ 频道 ↗</a>`)
  }
  return parts.length === 0 ? '' : `<span class="bz-chgn-links">${parts.join('')}</span>`
}

function rowsHtml(list: readonly ChangelogEntry[] | undefined): string {
  return (list ?? [])
    .map(
      (entry) =>
        '<div class="bz-chgn-row">' +
        `<span class="bz-chgn-k">${esc(pick(entry.domain))}</span>` +
        `<span class="bz-chgn-t">${esc(pick(entry.text))}${entryLinks(entry)}</span>` +
        '</div>',
    )
    .join('')
}

function groupsHtml(release: ChangelogRelease): string {
  const out = SECTIONS.map((section) => {
    const list = release[section.key] ?? []
    if (list.length === 0) return ''
    return (
      '<section class="bz-chgn-grp">' +
      `<div class="bz-chgn-grp-hd"><i class="${section.cls}"></i>${section.label}` +
      `<span class="bz-chgn-grp-cnt">${list.length}</span></div>` +
      rowsHtml(list) +
      '</section>'
    )
  }).join('')
  return out === '' ? '<div class="bz-chgn-empty">这一版没有记录。</div>' : out
}

function headHtml(release: ChangelogRelease, isNewest: boolean): string {
  const total = entryCount(release)
  const parts = SECTIONS.filter((section) => (release[section.key]?.length ?? 0) > 0).map(
    (section) => `${section.label} ${release[section.key]?.length ?? 0}`,
  )
  const meta = [`共 ${total} 处改动`, ...parts].join('<span class="bz-chgn-sep"></span>')
  return (
    `<div class="bz-chgn-eyebrow">${isNewest ? '本次更新' : '历史版本'}</div>` +
    `<h1 class="bz-chgn-ver">v${esc(release.version)}<small>${fmtDate(release.date)}</small></h1>` +
    `<div class="bz-chgn-meta">${meta}</div>`
  )
}

function railHtml(list: readonly ChangelogRelease[], active: number): string {
  const items = list
    .map(
      (release, index) =>
        `<button class="bz-chgn-v${index === active ? ' on' : ''}" type="button" data-i="${index}"` +
        `${index === active ? ' aria-current="true"' : ''}>` +
        `<span class="v">v${esc(release.version)}</span>` +
        `<span class="d">${fmtDate(release.date)}</span>` +
        `<span class="n">共 ${entryCount(release)} 处</span>` +
        '</button>',
    )
    .join('')
  return (
    '<div class="bz-chgn-rail-hd"><b>版本历史</b>' +
    `<span>${list.length} 版</span></div>` +
    `<div class="bz-chgn-rail-list">${items}</div>`
  )
}

function mobileHtml(list: readonly ChangelogRelease[]): string {
  return list
    .map((release, index) => {
      const blocks = SECTIONS.map((section) => {
        const items = release[section.key] ?? []
        if (items.length === 0) return ''
        return (
          '<div class="bz-chgn-mblk">' +
          `<div class="bz-chgn-mblk-t"><i class="${section.cls}"></i>${section.label}` +
          `<span class="bz-chgn-mcnt">${items.length}</span></div>` +
          items
            .map(
              (entry) =>
                '<div class="bz-chgn-mit">' +
                `<span class="bz-chgn-mdom">${esc(pick(entry.domain))}</span>` +
                `<span class="bz-chgn-mtxt">${esc(pick(entry.text))}${entryLinks(entry)}</span>` +
                '</div>',
            )
            .join('') +
          '</div>'
        )
      }).join('')
      return (
        '<section class="bz-chgn-mrel">' +
        '<div class="bz-chgn-mrel-hd">' +
        `<span class="bz-chgn-mver">v${esc(release.version)}</span>` +
        (index === 0 ? '<span class="bz-chgn-mcur">当前</span>' : '') +
        `<span class="bz-chgn-mdate">${fmtDate(release.date)}</span>` +
        '</div>' +
        blocks +
        '</section>'
      )
    })
    .join('')
}


/* Reader 同款统计卡与三视图入口（数字随版本定稿，点击行为见各按钮 data） */
const STAT_HEART =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/></svg>'
const STAT_STAR =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z"/></svg>'
const STAT_SHIELD =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6Z"/><path d="m9 12 2 2 4-4"/></svg>'
const TOOL_ICON =
  '<svg class="bzs-chgn-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h10"/><circle cx="18" cy="19" r="2"/></svg>'

function toolbarHtml(): string {
  const chev = '<i class="bzs-chgn-mini-chev" aria-hidden="true">›</i>'
  return (
    '<div class="bzs-chgn-topbar"><div class="bzs-chgn-toolbar">' +
    '<div class="bzs-chgn-mini" data-stats>' +
    `<button class="bzs-chgn-mini-stat reward" type="button">${STAT_HEART}<b>6</b><span>打赏</span>${chev}</button>` +
    `<button class="bzs-chgn-mini-stat sponsor" type="button">${STAT_STAR}<b>78</b><span>高级用户</span>${chev}</button>` +
    `<button class="bzs-chgn-mini-stat sponsor" type="button">${STAT_SHIELD}<b>${currentPatrons().length || 24}</b><span>赞助人</span>${chev}</button>` +
    '</div>' +
    '<div class="bzs-chgn-tools" data-tools>' +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-roadmap" type="button">${TOOL_ICON}<b>路线图</b><span class="bzs-chgn-tooln">9</span></button>` +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-feature" type="button">${TOOL_ICON}<b>功能建议</b><span class="bzs-chgn-tooln">37</span></button>` +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-bug" type="button">${TOOL_ICON}<b>问题反馈</b><span class="bzs-chgn-tooln">38</span></button>` +
    '</div></div></div>'
  )
}

export class ChangelogModal extends Modal {
  private readonly focusVersion: string | null
  private off: () => void = () => undefined
  private releases: ChangelogRelease[] = []
  private active = 0
  private shell: HTMLElement | null = null

  constructor(app: App, opts: { version?: string } = {}) {
    super(app)
    this.focusVersion = opts.version?.trim() || null
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-chg-note', 'bz-sp-skin')
    this.modalEl.addClass('bz-overlay-popup')
    this.contentEl.empty()
    this.shell = document.createElement('div')
    this.shell.className = 'bz-log-shell'
    this.shell.innerHTML =
      '<div class="bz-chgn bzs-chgn">' +
      '<aside class="bz-chgn-rail"></aside>' +
      '<main class="bz-chgn-pane">' +
      '<div class="bz-chgn-hd"></div>' +
      toolbarHtml() +
      '<div class="bz-chgn-wrap">' +
      '<div class="bz-chgn-fade-top"></div>' +
      '<div class="bz-chgn-body"></div>' +
      '<div class="bz-chgn-fade-bot"></div>' +
      '</div>' +
      '</main>' +
      `<footer class="bz-chgn-ft"><span class="bz-chgn-grow"></span>${this.footerLinks()}</footer>` +
      `<button class="bz-chgn-close" type="button" aria-label="关闭更新日志">${CLOSE_SVG}</button>` +
      '</div>' +
      '<div class="bz-chgn-m bzs-chgn-m">' +
      '<div class="bz-chgn-mbar"><div class="bz-chgn-mtitle">更新日志</div>' +
      `<button class="bz-chgn-close" type="button" aria-label="关闭更新日志">${CLOSE_SVG}</button>` +
      '</div>' +
      '<div class="bz-chgn-mpage"></div>' +
      `<div class="bz-chgn-mtools">${this.footerLinks()}</div>` +
      '</div>'

    this.contentEl.appendChild(this.shell)
    this.shell.querySelectorAll('.bz-chgn-close').forEach((button) => {
      button.addEventListener('click', () => this.close())
    })
    this.shell.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const railButton = target?.closest<HTMLElement>('.bz-chgn-v')
      if (railButton !== null && railButton !== undefined) {
        this.active = Number(railButton.dataset.i ?? 0)
        this.paint()
        return
      }
      const act = target?.closest<HTMLElement>('[data-act]')?.dataset.act
      if (act === 'repo') openExternalUrl(REPO_URL)
      if (act === 'qq') void navigator.clipboard?.writeText(QQ_GROUP_NUMBER)
      if (act === 'video') new TutorialModal(this.app).open()
      if (act === 'donate') new SupportModal(this.app).open()
    })

    this.paint()
    this.off = onChangelogChange(() => this.paint())
    void refreshChangelog({ force: true }).then(() => this.paint())
  }

  private footerLinks(): string {
    return (
      `<button class="bz-chg-link" type="button" data-act="repo" title="GitHub 仓库">${ABOUT_ICONS.github}</button>` +
      `<button class="bz-chg-link" type="button" data-act="qq" title="QQ 交流群 ${QQ_GROUP_NUMBER}">${ABOUT_ICONS.qq}</button>` +
      `<button class="bz-chg-link" type="button" data-act="video" title="视频教程">${ABOUT_ICONS.bili}</button>` +
      `<button class="bz-chg-link donate" type="button" data-act="donate" title="支持作者">${ABOUT_ICONS.heart}<span>支持作者</span><span class="bz-chg-count">+${currentPatrons().length || 30}</span></button>`
    )
  }

  private paint(): void {
    const shell = this.shell
    if (shell === null || !shell.isConnected) return
    const all = currentChangelog().filter((release) => entryCount(release) > 0)
    this.releases = all
    const focus = this.focusVersion ? pickReleaseFor(all, this.focusVersion) : null
    const focusedIndex = focus ? all.indexOf(focus) : -1
    if (focusedIndex >= 0) this.active = focusedIndex
    if (this.active >= all.length) this.active = 0

    const rail = shell.querySelector<HTMLElement>('.bz-chgn-rail')
    const head = shell.querySelector<HTMLElement>('.bz-chgn-hd')
    const body = shell.querySelector<HTMLElement>('.bz-chgn-body')
    const mobile = shell.querySelector<HTMLElement>('.bz-chgn-mpage')
    const status = changelogStatus()
    const empty =
      all.length === 0
        ? status === 'loading'
          ? '<div class="bz-chgn-empty">日志加载中…</div>'
          : status === 'failed'
            ? '<div class="bz-chgn-empty">日志没加载出来</div>'
            : '<div class="bz-chgn-empty">还没有更新日志。</div>'
        : ''

    if (rail !== null) rail.innerHTML = all.length === 0 ? '' : railHtml(all, this.active)
    if (head !== null) head.innerHTML = all.length === 0 ? '' : headHtml(all[this.active]!, this.active === 0)
    if (body !== null) body.innerHTML = all.length === 0 ? empty : groupsHtml(all[this.active]!)
    if (mobile !== null) mobile.innerHTML = all.length === 0 ? empty : mobileHtml(all)
  }

  override onClose(): void {
    this.off()
    this.off = () => undefined
    this.shell = null
    this.contentEl.empty()
  }
}
