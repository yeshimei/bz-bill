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
import { billFeedback, billRoadmap, billStats } from '../data/roadmap-filter'
import { currentRoadmapDoc, onRoadmapChange, refreshRoadmap } from '../data/roadmap'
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
  const doc = currentRoadmapDoc()
  const stats = billStats(doc)
  const roadmapCount = billRoadmap(doc).reduce((sum, theme) => sum + theme.items.length, 0)
  const featureCount = billFeedback(doc, 'feature').length
  const bugCount = billFeedback(doc, 'bug').length
  return (
    '<div class="bzs-chgn-topbar"><div class="bzs-chgn-toolbar">' +
    '<div class="bzs-chgn-mini" data-stats>' +
    `<button class="bzs-chgn-mini-stat reward" type="button" data-stat="reward">${STAT_HEART}<b>${stats?.reward ?? 0}</b><span>打赏</span>${chev}</button>` +
    `<button class="bzs-chgn-mini-stat sponsor" type="button" data-stat="pro">${STAT_STAR}<b>${stats?.pro ?? 0}</b><span>高级用户</span>${chev}</button>` +
    `<button class="bzs-chgn-mini-stat sponsor" type="button" data-stat="patrons">${STAT_SHIELD}<b>${stats?.patrons ?? currentPatrons().length}</b><span>赞助人</span>${chev}</button>` +
    '</div>' +
    '<div class="bzs-chgn-tools" data-tools>' +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-roadmap" type="button" data-view-btn="roadmap">${TOOL_ICON}<b>路线图</b><span class="bzs-chgn-tooln">${roadmapCount}</span></button>` +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-feature" type="button" data-view-btn="feature">${TOOL_ICON}<b>功能建议</b><span class="bzs-chgn-tooln">${featureCount}</span></button>` +
    `<button class="bzs-chgn-toolbtn bzs-chgn-rm-bugs" type="button" data-view-btn="bug">${TOOL_ICON}<b>问题反馈</b><span class="bzs-chgn-tooln">${bugCount}</span></button>` +
    '</div></div></div>'
  )
}

function escAttr(text: string): string {
  return esc(text).replace(/'/g, '&#39;')
}

/** 三视图只渲染 bill 自己的路线图 / 反馈；别家的条目在过滤层已经丢掉 */
function viewsHtml(): string {
  const doc = currentRoadmapDoc()
  const themes = billRoadmap(doc)
  const roadmap = themes.length
    ? themes
        .map((theme) => {
          const rows = theme.items
            .map((item) => {
              const state = item.state === 'done' ? '已完成' : item.state === 'doing' ? '进行中' : '计划中'
              const dot = `<i class="bzs-chgn-dot ${escAttr(item.state)}"></i>`
              const meta = `<div class="bzs-chgn-rmmeta"><span>账单</span><span>${state}</span></div>`
              return (
                '<div class="bzs-chgn-rmitem"><div class="bzs-chgn-rmhd">' +
                dot +
                `<div class="bzs-chgn-rmtitle">${esc(item.title)}</div></div>` +
                meta +
                '</div>'
              )
            })
            .join('')
          return (
            '<section class="bzs-chgn-rmtheme">' +
            `<div class="bzs-chgn-rmthemehd"><i class="bzs-chgn-bar" style="background:${escAttr(theme.color)}"></i>` +
            `<b>${esc(theme.theme)}</b></div>` +
            `<div class="bzs-chgn-rmitems">${rows}</div></section>`
          )
        })
        .join('')
    : '<div class="bzs-chgn-rmempty">账单还没有路线图条目。</div>'

  const feedbackHtml = (key: 'bug' | 'feature'): string => {
    const items = billFeedback(doc, key)
    if (items.length === 0) {
      return `<div class="bzs-chgn-fbempty">账单还没有${key === 'bug' ? '问题反馈' : '功能建议'}。</div>`
    }
    return items
      .map((item) => {
        const title = typeof item.title === 'string' ? item.title : ''
        const state = typeof item.state === 'string' ? item.state : ''
        return (
          '<div class="bzs-chgn-fbit"><div class="bzs-chgn-fbhd">' +
          `<div class="bzs-chgn-fbtitle">${esc(title)}</div></div>` +
          `<div class="bzs-chgn-fbmeta"><span class="bzs-chgn-fbstate ${escAttr(state)}">${esc(state)}</span>` +
          `<a class="bzs-chgn-fbsrc" href="${escAttr(REPO_URL)}" target="_blank" rel="noopener">账单仓库 ↗</a>` +
          '</div></div>'
        )
      })
      .join('')
  }

  return (
    '<div class="bzs-chgn-views" data-views>' +
    `<div class="bzs-chgn-view" data-view-page="roadmap"><div class="bzs-chgn-rmlist">${roadmap}</div></div>` +
    `<div class="bzs-chgn-view" data-view-page="feature"><div class="bzs-chgn-fblist">${feedbackHtml('feature')}</div></div>` +
    `<div class="bzs-chgn-view" data-view-page="bug"><div class="bzs-chgn-fblist">${feedbackHtml('bug')}</div></div>` +
    '</div>'
  )
}

export class ChangelogModal extends Modal {
  private readonly focusVersion: string | null
  private off: () => void = () => undefined
  private releases: ChangelogRelease[] = []
  private active = 0
  private shell: HTMLElement | null = null
  private offRoadmap: () => void = () => undefined
  private view: 'roadmap' | 'feature' | 'bug' | null = null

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
      viewsHtml() +
      `<footer class="bz-chgn-ft"><span class="bz-chgn-grow"></span>${this.footerLinks()}</footer>` +
      `<button class="bz-chgn-close" type="button" aria-label="关闭更新日志">${CLOSE_SVG}</button>` +
      '</div>' +
      '<div class="bz-chgn-m bzs-chgn-m">' +
      '<div class="bz-chgn-mbar"><div class="bz-chgn-mtitle">更新日志</div>' +
      `<button class="bz-chgn-close" type="button" aria-label="关闭更新日志">${CLOSE_SVG}</button>` +
      '</div>' +
      '<div class="bz-chgn-mpage"></div>' +
      viewsHtml() +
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
      const viewButton = target?.closest<HTMLElement>('[data-view-btn]')
      if (viewButton !== null && viewButton !== undefined) {
        const next = viewButton.dataset.viewBtn as 'roadmap' | 'feature' | 'bug'
        this.view = this.view === next ? null : next
        this.applyView()
        return
      }
      const stat = target?.closest<HTMLElement>('[data-stat]')?.dataset.stat
      if (stat === 'reward' || stat === 'patrons') {
        new SupportModal(this.app).open()
        return
      }
      if (stat === 'pro') {
        openExternalUrl(REPO_URL)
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
    this.offRoadmap = onRoadmapChange(() => this.paint())
    void refreshChangelog({ force: true }).then(() => this.paint())
    void refreshRoadmap(true).then(() => this.paint())
  }

  private footerLinks(): string {
    return (
      `<button class="bz-chg-link" type="button" data-act="repo" title="GitHub 仓库">${ABOUT_ICONS.github}</button>` +
      `<button class="bz-chg-link" type="button" data-act="qq" title="QQ 交流群 ${QQ_GROUP_NUMBER}">${ABOUT_ICONS.qq}</button>` +
      `<button class="bz-chg-link" type="button" data-act="video" title="视频教程">${ABOUT_ICONS.bili}</button>` +
      `<button class="bz-chg-link donate" type="button" data-act="donate" title="支持作者">${ABOUT_ICONS.heart}<span>支持作者</span><span class="bz-chg-count">+${billStats(currentRoadmapDoc())?.patrons ?? currentPatrons().length}</span></button>`
    )
  }

  private applyView(): void {
    const shell = this.shell
    if (shell === null) return
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('.bz-chgn, .bz-chgn-m')) ) {
      if (this.view === null) host.removeAttribute('data-view')
      else host.setAttribute('data-view', this.view)
    }
    shell.querySelectorAll<HTMLElement>('[data-view-btn]').forEach((button) => {
      const on = button.dataset.viewBtn === this.view
      button.toggleClass('on', on)
      button.setAttribute('aria-pressed', String(on))
    })
  }

  private paint(): void {
    const shell = this.shell
    if (shell === null || !shell.isConnected) return

    const toolbar = toolbarHtml()
    const statsHtml = toolbar.match(/<div class="bzs-chgn-mini" data-stats>[\s\S]*?<\/div>/)?.[0]
    const toolsHtml = toolbar.match(/<div class="bzs-chgn-tools" data-tools>([\s\S]*?)<\/div>/)?.[1]
    const statsHost = shell.querySelector<HTMLElement>('[data-stats]')
    const toolsHost = shell.querySelector<HTMLElement>('[data-tools]')
    if (statsHtml !== undefined && statsHost !== null) statsHost.outerHTML = statsHtml
    if (toolsHtml !== undefined && toolsHost !== null) toolsHost.innerHTML = toolsHtml
    for (const host of Array.from(shell.querySelectorAll<HTMLElement>('[data-views]')) ) host.outerHTML = viewsHtml()
    this.applyView()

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
    this.offRoadmap()
    this.off = () => undefined
    this.offRoadmap = () => undefined
    this.shell = null
    this.contentEl.empty()
  }
}
