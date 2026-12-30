/**
 * 单页外壳：整插件只有这一个视图。
 *
 * 布局照 bz Reader：左边品牌，中间一排页面切换，右边图标动作（导入 / 记一笔 / 设置）。
 * 手机上标签仍然横向常显（标签是主导航，收进菜单等于每次切页多点一层），
 * 顶栏右侧那三个图标动作收进「⋯」菜单。以前那种「一个功能一个标签页」的做法会把
 * Obsidian 的标签栏塞满，而且用户得自己记住哪个功能在哪个标签里。
 */

import { ItemView, type WorkspaceLeaf } from 'obsidian'

import { t, type MsgKey } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { BillsPane, type BillsDeepLink } from './bills-view'
import { ChatPane } from './chat-view'
import { HomePane } from './home-view'
import { InsightPane } from './insight-view'
import { Pane, type PaneId, type ShellHost } from './pane'
import { ReviewPane } from './review-view'
import { SettingsPane } from './settings-tab'
import { mountUpdateBar } from './update-bar'
import { setSvg } from './dom'
import { bindBillViewport } from './viewport'

export const SHELL_VIEW_TYPE = 'bz-bill-shell'

interface PaneSpec {
  id: PaneId
  /** 顶栏与菜单的显示名；渲染时现取 t()，切语言后重绘即跟着变 */
  labelKey: MsgKey
}

/** 顶栏里的顺序；手机端标签栏按这个顺序横向排 */
const PANES: readonly PaneSpec[] = [
  { id: 'home', labelKey: 'nav.home' },
  { id: 'bills', labelKey: 'nav.bills' },
  { id: 'insight', labelKey: 'nav.insight' },
  { id: 'chat', labelKey: 'nav.chat' },
  { id: 'review', labelKey: 'nav.review' },
]

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 原型的图标是一组手绘线条，和 lucide 不是同一套，改成 setIcon 反而会走形 */
function svg(parent: HTMLElement, markup: string): void {
  const element = parent.ownerDocument.createElementNS(SVG_NS, 'svg')
  element.setAttribute('viewBox', '0 0 24 24')
  setSvg(element, markup)
  parent.appendChild(element)
}

const ICON_IMPORT = '<path d="M12 4v11M8 11l4 4 4-4" /><path d="M4 19h16" />'
const ICON_PLUS = '<path d="M12 5v14M5 12h14" />'
const ICON_CLOSE = '<path d="M6 6l12 12M18 6L6 18" />'
/* 顶栏页签图标（2026-12-02 三改）：手绘线条与顶栏其它图标同一笔性，
   只做定位锚，不抢标签文字。 */
const ICON_TAB_HOME = '<path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9 21v-6h6v6" />'
const ICON_TAB_BILLS =
  '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h3" />'
const ICON_TAB_INSIGHT =
  '<path d="M4 19V5" /><path d="M4 19h16" /><path d="M7 15l4-4 3 3 5-6" />'
const ICON_TAB_CHAT =
  '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-4-.9L3 21l1.9-4.6A8.4 8.4 0 1 1 21 11.5z" />'
const ICON_TAB_REVIEW =
  '<path d="M9 11l3 3 8-8" /><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />'

const TAB_ICON: Record<string, string> = {
  home: ICON_TAB_HOME,
  bills: ICON_TAB_BILLS,
  insight: ICON_TAB_INSIGHT,
  chat: ICON_TAB_CHAT,
  review: ICON_TAB_REVIEW,
}
const ICON_GEAR =
  '<circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.1a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />'

/**
 * 插件身份图标（Obsidian 自带图标名）：侧边栏 ribbon 与主面板 tab 共用这一枚。
 * 用 receipt 不用 layout-dashboard——后者与 Obsidian 自带「新建数据库」撞图标，
 * 两个并排容易点错。
 */
export const PLUGIN_ICON = 'receipt'

export class ShellView extends ItemView implements ShellHost {
  private readonly plugin: BzBillPlugin

  private tabButtons = new Map<PaneId, HTMLButtonElement>()
  private paneEls = new Map<PaneId, HTMLElement>()
  private panes = new Map<PaneId, Pane>()
  private reviewBadge: HTMLSpanElement | null = null
  private reviewPill: HTMLButtonElement | null = null
  private pillLabel: HTMLSpanElement | null = null
  private moreMenu: HTMLElement | null = null
  private moreBtn: HTMLElement | null = null
  /** 顶栏菜单里审核页那一段（含上方的分割线），只在审核页且有待审批次时出现 */
  private reviewMenuSection: HTMLElement | null = null
  private reviewMenuDivider: HTMLElement | null = null
  /** document 的 click-away 监听只注册一次，切语言重建外壳不重复挂 */
  private clickAwayBound = false
  /** 数据自上次绘制后变过：切回来时补一次重绘 */
  private dirty = new Set<PaneId>()
  private current: PaneId = 'home'
  /** 切页序号：连点两个 tab 时只让最后那次落地 */
  private switchToken = 0
  /** 可视视口监听解绑：键盘避让的 --bz-vvh 变量与键盘态类名 */
  private viewportCleanup: (() => void) | null = null

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return SHELL_VIEW_TYPE
  }

  override getDisplayText(): string {
    return t('app.title')
  }

  override getIcon(): string {
    return PLUGIN_ICON
  }

  override async onOpen(): Promise<void> {
    this.viewportCleanup = bindBillViewport()
    this.renderShell()
    this.go('home', { refresh: false })
    /* 升级后第一次打开主面板：弹一次这一版的更新日志（每版一次，
       记录在 data.json 的 changelogSeenVersion）。放在 go() 之后，
       不抢首屏渲染。更新日志弹了就先不叠公告，下次开面板再说。 */
    const changelogShown = this.plugin.maybeShowChangelog()
    if (!changelogShown) this.plugin.showAnnouncementWhenReady()
  }

  /** 外部（命令 / 侧边栏 / 其它界面）请求换页 */
  go(pane: PaneId, opts: { refresh?: boolean; deepLink?: BillsDeepLink } = {}): void {
    void this.goAsync(pane, opts)
  }

  private async goAsync(pane: PaneId, opts: { refresh?: boolean; deepLink?: BillsDeepLink } = {}): Promise<void> {
    const token = ++this.switchToken
    // 借 Reader 配置的话，切页前先把缓存对齐；TTL 内只是一次内存判断
    await this.plugin.refreshAiShare()

    this.current = pane
    for (const [id, element] of this.paneEls) {
      element.toggleClass('is-active', id === pane)
    }
    for (const [id, buttonElement] of this.tabButtons) {
      const active = id === pane
      buttonElement.toggleClass('is-active', active)
      if (active) buttonElement.setAttribute('aria-current', 'page')
      else buttonElement.removeAttribute('aria-current')
    }
    this.moreMenu?.hide()

    let instance = this.panes.get(pane)
    if (!instance) {
      const element = this.paneEls.get(pane)
      if (!element) return
      const created = this.createPane(pane, element)
      if (!created) return
      instance = created
      this.panes.set(pane, instance)
      this.dirty.delete(pane)
      await instance.onOpen()
      if (opts.deepLink && instance instanceof BillsPane) await instance.applyDeepLink(opts.deepLink)
      this.updateBadge()
      return
    }

    // 顶栏点一下就重绘会把用户刚打的字、刚滚到的位置全丢掉；
    // 只有数据真变了（dirty）或者调用方明确要求刷新时才重绘。
    if (opts.refresh !== false || this.dirty.has(pane)) {
      await instance.refresh()
      this.dirty.delete(pane)
      if (token !== this.switchToken) return
    }
    if (opts.deepLink && instance instanceof BillsPane) await instance.applyDeepLink(opts.deepLink)
    this.updateBadge()
  }

  /** 数据变了（导入、入库、清空）：标记所有开着的页面为脏，当前页立刻重绘 */
  async refreshAll(): Promise<void> {
    for (const id of this.panes.keys()) this.dirty.add(id)
    const current = this.panes.get(this.current)
    if (current !== undefined) {
      await current.refresh()
      this.dirty.delete(this.current)
    }
    this.updateBadge()
  }

  /**
   * 只标记某一页为脏：下次切过去时重绘。
   *
   * 设置页改了只影响别页显示的东西（如概括页模块开关）用它，
   * 不必让整个账本重算一遍。
   */
  markPaneDirty(pane: PaneId): void {
    this.dirty.add(pane)
  }

  /**
   * 切语言后重建整副外壳：顶栏 tab、手机菜单、各页文案都现取 t()，
   * 只重绘当前 pane 会留下一半旧语言的按钮。
   */
  async rebuildForLocale(): Promise<void> {
    for (const instance of this.panes.values()) instance.unload()
    this.panes.clear()
    this.paneEls.clear()
    this.tabButtons.clear()
    this.reviewBadge = null
    this.reviewPill = null
    this.pillLabel = null
    this.moreMenu = null
    const current = this.current
    this.renderShell()
    this.go(current, { refresh: false })
  }

  private createPane(id: PaneId, element: HTMLElement): Pane | null {
    switch (id) {
      case 'home':
        return new HomePane(this.plugin, this, element)
      case 'bills':
        return new BillsPane(this.plugin, this, element)
      case 'insight':
        return new InsightPane(this.plugin, this, element)
      case 'chat':
        return new ChatPane(this.plugin, this, element)
      case 'review':
        return new ReviewPane(this.plugin, this, element)
      case 'settings':
        return new SettingsPane(this.plugin, this, element)
      default:
        return null
    }
  }

  // ============================================================
  // 骨架
  // ============================================================

  private renderShell(): void {
    const root = this.contentEl
    root.empty()
    root.addClass('bz-shell')

    const topbar = root.createEl('header', { cls: 'bz-topbar' })

    const tabs = topbar.createEl('nav', { cls: 'bz-nav-tabs' })
    for (const spec of PANES) {
      const buttonElement = tabs.createEl('button', { cls: 'bz-nav-tab' })
      buttonElement.type = 'button'
      const iconWrap = buttonElement.createSpan({ cls: 'bz-nav-tab-icon' })
      svg(iconWrap, TAB_ICON[spec.id] ?? '')
      buttonElement.createSpan({ cls: 'bz-nav-tab-label', text: t(spec.labelKey) })
      if (spec.id === 'review') {
        const badge = buttonElement.createSpan({ cls: 'bz-badge' })
        badge.hide()
        this.reviewBadge = badge
      }
      buttonElement.addEventListener('click', () => void this.go(spec.id, { refresh: false }))
      this.tabButtons.set(spec.id, buttonElement)
    }

    const actions = topbar.createDiv({ cls: 'bz-top-actions' })

    const pill = actions.createEl('button', { cls: 'bz-review-pill' })
    pill.type = 'button'
    pill.createSpan({ cls: 'bz-dot' })
    const pillLabel = pill.createSpan({ cls: 'bz-label' })
    pill.setAttribute('title', t('nav.pendingTip'))
    pill.addEventListener('click', () => void this.go('review'))
    pill.hide()
    this.reviewPill = pill
    this.pillLabel = pillLabel

    const importButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    importButton.type = 'button'
    importButton.setAttribute('title', t('nav.import'))
    svg(importButton, ICON_IMPORT)
    importButton.addEventListener('click', () => this.plugin.pickFile())

    const entryButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    entryButton.type = 'button'
    entryButton.setAttribute('title', t('nav.entry'))
    svg(entryButton, ICON_PLUS)
    entryButton.addEventListener('click', () => this.plugin.openQuickEntry())

    const gearButton = actions.createEl('button', { cls: 'bz-icon-btn' })
    gearButton.type = 'button'
    gearButton.setAttribute('title', t('nav.settings'))
    svg(gearButton, ICON_GEAR)
    gearButton.addEventListener('click', () => void this.go('settings'))

    // 手机端入口挂在顶栏外面：顶栏是 sticky，fixed 定位的子元素会被它的包含块拽走
    const moreButton = root.createEl('button', { cls: 'bz-icon-btn bz-more-btn' })
    moreButton.type = 'button'
    moreButton.setAttribute('title', t('nav.more'))
    moreButton.setAttribute('aria-label', t('nav.more'))
    const dots = moreButton.createSpan({ cls: 'bz-more-dots' })
    dots.createEl('i')
    dots.createEl('i')
    dots.createEl('i')
    moreButton.addEventListener('click', (event) => {
      event.stopPropagation()
      this.toggleMoreMenu()
    })
    this.moreBtn = moreButton

    const moreMenu = root.createDiv({ cls: 'bz-more-menu' })
    moreMenu.hide()
    this.moreMenu = moreMenu

    // 手机上导航标签仍然完整可见，菜单只放顶栏收起来的那三个动作；
    // 再把「概括 / 账单 / 分析…」列一遍只会和标签栏重复。
    const menuItem = (label: string, draw: string, onClick: () => void): void => {
      const item = moreMenu.createEl('button')
      item.type = 'button'
      svg(item, draw)
      item.createSpan({ text: label })
      item.addEventListener('click', () => {
        moreMenu.hide()
        onClick()
      })
    }
    menuItem(t('nav.import'), ICON_IMPORT, () => this.plugin.pickFile())
    menuItem(t('nav.entry'), ICON_PLUS, () => this.plugin.openQuickEntry())
    menuItem(t('nav.settings'), ICON_GEAR, () => void this.go('settings'))
    menuItem(t('nav.close'), ICON_CLOSE, () => void this.leaf.detach())

    // 审核页原来自己有一条标题行 + 一个「⋯」，占掉整屏一行高度。
    // 那一行去掉，它的菜单并到这里，用分割线和外壳自己的动作分开。
    const divider = moreMenu.createDiv({ cls: 'bz-more-sep' })
    divider.hide()
    this.reviewMenuDivider = divider
    const section = moreMenu.createDiv({ cls: 'bz-more-review' })
    section.hide()
    this.reviewMenuSection = section

    const panesHost = root.createDiv({ cls: 'bz-panes' })
    for (const spec of PANES) {
      const element = panesHost.createEl('section', { cls: 'bz-pane' })
      element.dataset.pane = spec.id
      this.paneEls.set(spec.id, element)
    }
    const settingsElement = panesHost.createEl('section', { cls: 'bz-pane' })
    settingsElement.dataset.pane = 'settings'
    this.paneEls.set('settings', settingsElement)

    /* 更新提示条：只在「线上比本机新、且这一版还没被忽略」时插一条，
       其余时候连元素都不建（不多占一行高度）。 */
    mountUpdateBar(root, panesHost, this.plugin.manifest.version, this.app)

    // 切语言会重建外壳，但 registerDomEvent 挂在视图上、不会随 renderShell
    // 自动注销。只注册一次，闭包读 this.moreMenu 的最新值即可。
    if (!this.clickAwayBound) {
      this.clickAwayBound = true
      this.registerDomEvent(document, 'click', (event) => {
        if (this.moreMenu === null || this.moreMenu.isShown() === false) return
        const target = event.target as Node | null
        if (target !== null && this.moreMenu.contains(target)) return
        this.moreMenu.hide()
      })
      // 旋转屏幕 / 拖窗口后按钮位置变了，开着的菜单要跟着重新贴一次
      this.registerDomEvent(window, 'resize', () => {
        if (this.moreMenu?.isShown() === true) this.positionMoreMenu()
      })
    }

    this.updateBadge()
  }

  private toggleMoreMenu(): void {
    if (this.moreMenu === null) return
    if (this.moreMenu.isShown()) {
      this.moreMenu.hide()
      return
    }
    this.refreshReviewMenu()
    this.positionMoreMenu()
    this.moreMenu.show()
  }

  /**
   * 重建顶栏菜单里的审核段。
   *
   * 只在「当前就在审核页、且真的有一批待审」时显示：别的页面上它没有意义，
   * 没有批次时点进去只会弹一个空列表。
   */
  private refreshReviewMenu(): void {
    const section = this.reviewMenuSection
    const divider = this.reviewMenuDivider
    if (section === null || divider === null) return
    section.empty()

    const pane = this.panes.get('review')
    if (this.current !== 'review' || !(pane instanceof ReviewPane) || !pane.hasBatch()) {
      section.hide()
      divider.hide()
      return
    }

    const counts = pane.menuCounts()
    const add = (label: string, danger: boolean, run: () => void): void => {
      const item = section.createEl('button')
      item.type = 'button'
      if (danger) item.addClass('is-danger')
      item.createSpan({ text: label })
      item.addEventListener('click', () => {
        this.moreMenu?.hide()
        run()
      })
    }

    add(t('revi.rv.menu.aiReview'), false, () => pane.runMenuAction('aiReview'))
    add(t('revi.rv.menu.failed', { n: counts.failed }), false, () =>
      pane.runMenuAction('failed'),
    )
    add(t('revi.rv.menu.changes', { n: counts.changes }), false, () =>
      pane.runMenuAction('changes'),
    )
    add(t('revi.rv.menu.abandon'), true, () => pane.runMenuAction('abandon'))

    section.show()
    divider.show()
  }

  /** 菜单挂在 ⋯ 下方；顶栏更高时让到顶栏下沿，别压住页签 */
  private positionMoreMenu(): void {
    const menu = this.moreMenu
    const anchor = this.moreBtn
    if (menu === null || anchor === null) return
    const base =
      (menu.offsetParent as HTMLElement | null)?.getBoundingClientRect() ??
      this.contentEl.getBoundingClientRect()
    const button = anchor.getBoundingClientRect()
    // 双排顶栏比按钮高：菜单挂在顶栏下沿，别压住页签底边
    const topbar = this.contentEl.querySelector<HTMLElement>('.bz-topbar')
    const topbarBottom = topbar?.getBoundingClientRect().bottom ?? 0
    menu.setCssProps({
      top: `${Math.round(Math.max(button.bottom, topbarBottom) - base.top + 6)}px`,
      right: `${Math.round(base.right - button.right)}px`,
      left: 'auto',
    })
  }

  /**
   * 补插更新提示条。
   *
   * 后台的版本检查通常比外壳渲染晚一步回来：那时 `renderShell` 早就跑完了，
   * 光靠渲染时算一次的话，用户要等到下次开窗才看得见「有新版本」。
   * 这里只补一条提示，不重建页面、不动正在编辑的内容；已经有条时直接返回。
   */
  showUpdateBar(): void {
    const root = this.contentEl
    if (!root.hasClass('bz-shell') || root.querySelector('.bz-updbar') !== null) return
    const panesHost = root.querySelector<HTMLElement>('.bz-panes')
    mountUpdateBar(root, panesHost, this.plugin.manifest.version, this.app)
  }

  /** 顶栏「待审核 N」跟着账本状态走，别写死一个数字骗人 */
  private updateBadge(): void {
    const pending =
      this.plugin.lastImport?.decisions.filter((decision) => decision.action !== 'drop').length ??
      0

    if (this.reviewBadge !== null) {
      if (pending > 0) {
        this.reviewBadge.setText(String(pending))
        this.reviewBadge.show()
      } else {
        this.reviewBadge.hide()
      }
    }

    if (this.reviewPill !== null && this.pillLabel !== null) {
      if (pending > 0) {
        this.pillLabel.setText(t('nav.pending', { n: pending }))
        this.reviewPill.show()
      } else {
        this.reviewPill.hide()
      }
    }
  }

  override async onClose(): Promise<void> {
    this.viewportCleanup?.()
    this.viewportCleanup = null
    for (const instance of this.panes.values()) instance.unload()
    this.panes.clear()
    this.paneEls.clear()
    this.tabButtons.clear()
  }
}
