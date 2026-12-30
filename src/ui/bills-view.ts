import { Modal, Notice } from 'obsidian'

import { entriesForExport, toCsv, toJson, toMarkdown, type ExportScope } from '../core/export/index'
import { toMonthlyReport } from '../core/export/report'
import {
  anchorOf,
  clampAnchor,
  daysInMonth,
  periodLabel,
  rangeOf,
  stepAnchor,
} from '../core/ledger/period'
import type { PeriodAnchor, PeriodDim } from '../core/ledger/period'
import {
  categoryBuckets,
  monthBuckets,
  totalsOf,
  yearsOf,
} from '../core/ledger/stats'
import type { MonthBucket, Totals } from '../core/ledger/stats'
import type { Account, DroppedRecord, Entry, FlowType, Rule } from '../core/model/types'
import { entryMatchesKeyword } from '../core/ledger/search'
import { resolveAccount } from '../core/account/resolve'
import { enabledPaymentMethodNames } from '../core/payment/methods'
import {
  buildBillUnits,
  buildMonthUnits,
  selectBillUnits,
  unitDate,
  unitEntries,
  type BillUnit,
  type BillUnitFilter,
} from '../core/refund/units'
import { RefundPairCache } from '../core/refund/cache'
import { pairRefunds, type RefundPair } from '../core/refund/pair'
import { pendingRefunds, refundLinkStatus } from '../core/refund/status'
import { linkRefund } from '../core/refund/link'
import { rowTitle } from '../core/entry/label'
import { categoryLabelOf, categoryPatch, type PickedCategory } from '../core/classify/category-tree'
import { filterDropped, groupDroppedByReason } from '../core/review/ignored'
import { restoreDroppedRecords } from '../core/pipeline/restore'
import { renderIgnoredList } from './ignored-list'
import { captureScrollAnchor, restoreScrollAnchor } from './scroll-anchor'
import { AutoList } from './autolist'
import { autolistStart, BILLS_BATCH } from './list-window'
import type BzBillPlugin from '../main'
import { BillDetailModal } from './bill-detail-modal'
import { CategoryPickerModal } from './category-picker'
import { bindClickAway, type ClickAway } from './click-away'
import { clearOnReset } from './bills-selection'
import { confirmAction } from './confirm-modal'
import {
  allCollapsed,
  allExpanded,
  parseCollapsed,
  serializeCollapsed,
  setAllCollapsed,
  toggleMonth,
} from './fold'
import { locale, t, type MsgKey } from '../i18n/strings'
import { accountDisplayName } from '../i18n/labels'
import {
  entryAmountText,
  entrySignedAmountText,
  formatCents,
  formatShortTime,
  sourceName,
} from './format'
import { button, createPage, emptyState, fillAvatar, icon, pageHead } from './kit'
import type { IconName } from './kit'
import { Pane, type ShellHost } from './pane'

type FlowFilter = 'all' | 'expense' | 'income' | 'refund' | 'other' | 'reimburse' | 'ignored'

const FILTERS: readonly { value: FlowFilter; labelKey: MsgKey }[] = [
  { value: 'all', labelKey: 'bills.filter.all' },
  { value: 'expense', labelKey: 'settings.categories.kind.expense' },
  { value: 'income', labelKey: 'settings.categories.kind.income' },
  { value: 'refund', labelKey: 'bills.filter.refund' },
  { value: 'other', labelKey: 'bills.filter.other' },
  { value: 'reimburse', labelKey: 'detail.reimb.pending' },
  { value: 'ignored', labelKey: 'bills.filter.ignored' },
]

const DIMS: readonly { value: PeriodDim; labelKey: MsgKey }[] = [
  { value: 'day', labelKey: 'bills.dim.day' },
  { value: 'month', labelKey: 'bills.dim.month' },
  { value: 'year', labelKey: 'bills.dim.year' },
]

const FLOW_KEYS: Record<FlowType, MsgKey> = {
  expense: 'settings.categories.kind.expense',
  income: 'settings.categories.kind.income',
  refund: 'flow.refund',
  transfer: 'settings.categories.kind.transfer',
}

/** 模块级不能调 t()：加载时的语言会被固化，切到英文仍是中文 */
function flowLabelOf(flow: FlowType): string {
  return t(FLOW_KEYS[flow])
}

function weekNames(): string[] {
  return [
    t('bills.weekday.sun'),
    t('bills.weekday.mon'),
    t('bills.weekday.tue'),
    t('bills.weekday.wed'),
    t('bills.weekday.thu'),
    t('bills.weekday.fri'),
    t('bills.weekday.sat'),
  ]
}

/** 折叠是界面状态，不进账本、不跟仓库同步 */
const FOLD_STORAGE_KEY = 'bz-bill:year-fold'

/** 结余可以为负：只导了支出没导收入的月份，硬显示 0.00 会骗人 */
function signedCents(cents: number): string {
  return cents < 0 ? `-${formatCents(cents)}` : formatCents(cents)
}

function dayNameOf(date: string): string {
  const [, month, day] = date.split('-')
  return t('bills.dateLabel', { month: Number(month), day: Number(day) })
}

function weekNameOf(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return weekNames()[new Date(year ?? 2000, (month ?? 1) - 1, day ?? 1).getDay()] ?? ''
}

/** 天小计：净支出 / 净退款 / 全额退款 / 收入，和列表里的行对得上 */
function dayTotalText(totals: Totals): string {
  if (totals.netExpenseCents > 0) {
    return t('bills.dayNet', { amount: formatCents(totals.netExpenseCents) })
  }
  if (totals.netExpenseCents < 0) {
    return t('bills.day.refund', { amount: formatCents(-totals.netExpenseCents) })
  }
  if (totals.refundCents > 0) return t('bills.day.refunded')
  return t('bills.dayIncome', { amount: formatCents(totals.incomeCents) })
}

export interface BillsDeepLink {
  categoryId?: string
  merchant?: string
  id?: string
}

export class BillsPane extends Pane {
  /** 重绘/卸载前要注销的 document click 监听（弹层关闭器） */
  private clickAway: ClickAway | null = null
  /** 当前页容器与期间数据：搜索/筛选变化时只重绘列表部分，保住输入框焦点 */
  private page: HTMLElement | null = null
  private periodEntries: Entry[] = []
  /** 全账本：跨月退款要靠它在展示段外找到父行 */
  private allEntries: Entry[] = []
  /** 已忽略记录（「已忽略」栏用，搜索时局部重绘靠它；不按期间裁剪） */
  private allDropped: DroppedRecord[] = []
  private keyword = ''
  private filter: FlowFilter = 'all'
  /** 当前时间维度：日 / 月 / 年 */
  private dim: PeriodDim = 'month'
  private anchor: PeriodAnchor = anchorOf(new Date())
  /**
   * 分类筛选。只对当前这一段生效：切维度、切期间时清空，
   * 否则用户会以为自己筛的是「全部账本」，其实只剩某个月。
   */
  private categoryFilter: string | null = null
  /** 分类条默认只露前四个，剩下的折叠 */
  private chipsExpanded = false
  /** 月份选择器正在翻的年份：点箭头只改候选年，不改当前期间 */
  private pickerYear = this.anchor.year
  /** 批量改分类：先勾几笔，再一次性挪过去 */
  private selectMode = false
  private selected = new Set<string>()
  /** 渲染序号，挡住 refresh() 与 onOpen() 的并发重绘 */
  private renderToken = 0
  /** 列表自动加载实例；每次重绘先销毁，避免旧 observer 挂在已移除节点上 */
  private listAutos: { destroy: () => void }[] = []
  private ignoredAutos: { destroy: () => void }[] = []
  /** 首次进入账单页是否已经做过「自动落到最近有账月份」，只做一次，不跟用户抢翻页 */
  private anchoredOnce = false
  /** 退款配对结果缓存：条目没变时重绘不重跑全表配对 */
  private refundCache = new RefundPairCache()
  /** 本次渲染用到的确定性配对结果：用来反推自动 / 手动挂载 */
  private currentPairs: RefundPair[] = []
  /** 已摘掉挂载、规则又能配上的退款：从支出子行剔出，并进待挂载区 */
  private pendingStandalone: Entry[] = []
  /** 用户规则：分类偏离判定要拿它重算默认分类 */
  private rules: Rule[] = []

  /** 年视图里收起了哪些月，key 形如 `2026-11` */
  private foldedMonths = new Set<string>()
  /** 本地存储只读一次：之后以用户当前操作为准 */
  private foldLoaded = false
  /** 当前年视图里有账目的月份，倒序；「全部展开 / 收起」按它算 */
  private yearMonthKeys: string[] = []
  private foldButtons: { expand: HTMLButtonElement; collapse: HTMLButtonElement } | null = null

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    await this.render()
  }

  /** 工作台下钻：按分类 / 商户 / 单条流水定位到对应月份并筛选 */
  async applyDeepLink(link: BillsDeepLink): Promise<void> {
    if (!link || typeof link !== 'object') {
      await this.render()
      return
    }
    this.anchoredOnce = true
    if (link.id) {
      const entries = await this.plugin.repo.listEntries()
      const hit = entries.find((e) => e.id === link.id)
      if (hit) {
        this.dim = 'month'
        this.anchor = anchorOf(new Date(`${hit.date}T00:00:00`))
        this.filter = 'all'
        this.keyword = hit.merchant || ''
      }
    } else if (link.categoryId) {
      this.dim = 'month'
      this.anchor = anchorOf(new Date())
      this.filter = 'all'
      this.keyword = ''
      this.categoryFilter = link.categoryId
    } else if (link.merchant) {
      this.dim = 'month'
      this.anchor = anchorOf(new Date())
      this.filter = 'all'
      this.categoryFilter = null
      this.keyword = link.merchant
    }
    await this.render()
  }

  /** 提交入库或清空之后，已有的账单视图需要重新拉一遍数据 */
  override async refresh(): Promise<void> {
    await this.render()
  }

  private async render(): Promise<void> {
    // 渲染令牌：refresh() 与 onOpen() 会并发进来，两边都先 empty 再 await 取数，
    // 后回来的会把先回来的那份重画一遍——页面上就出现两套账单。只让最后发起的那个落地。
    const token = ++this.renderToken

    const entries = await this.plugin.repo.listEntries()
    if (token !== this.renderToken) return
    this.rules = await this.plugin.repo.listRules()
    if (token !== this.renderToken) return
    // 「已忽略」要读另一份数据；只有切到这一栏时才读，平时不多一次 IO
    const dropped = this.filter === 'ignored' ? await this.plugin.repo.listDropped() : []
    if (token !== this.renderToken) return

    this.contentEl.addClass('bz-bills')
    const page = createPage(this.contentEl, 'bz-bills-page')
    this.page = page

    if (entries.length === 0 && dropped.length === 0) {
      this.renderHead(page, null)
      emptyState(page, {
        icon: 'wallet',
        title: t('bills.empty.title'),
        desc: t('bills.head.emptyDesc2'),
        actions: (host) => {
          button(host, {
            label: t('bills.empty.action'),
            variant: 'ink',
            onClick: () => void this.host.go('review'),
          })
        },
      })
      return
    }

    if (this.filter === 'ignored') {
      this.renderIgnored(page, dropped)
      return
    }

    // 导入完进账单页时默认锚在「今天」；一年的账都在过去月份，用户会以为
    // 「什么都没导进来」。第一次进来且当前期间为空时，自动落到最近一笔账的
    // 月份；之后用户手动翻页就不再拽走。
    if (!this.anchoredOnce) {
      this.anchoredOnce = true
      const current = rangeOf(this.dim, this.anchor)
      const hasRows = entries.some(
        (entry) => entry.date >= current.from && entry.date <= current.to,
      )
      if (!hasRows) {
        const latest = entries[entries.length - 1]!
        this.anchor = anchorOf(new Date(`${latest.date}T12:00:00`))
        this.dim = 'month'
      }
    }

    const range = rangeOf(this.dim, this.anchor)
    const periodEntries = entries.filter(
      (entry) => entry.date >= range.from && entry.date <= range.to,
    )
    this.page = page
    this.periodEntries = periodEntries
    this.allEntries = entries

    this.renderHead(page, periodEntries, entries.length)
    // 期间行和右侧的导出/月报/分析挤一行；分类筛选条挂在搜索栏下面，
    // 先把期间和搜索定下来，再看要从哪一类切进去
    this.renderPeriodBar(page, entries)
    this.renderToolbar(page)
    this.renderChips(page, periodEntries)
    this.renderFilterBar(page, periodEntries)

    const list = page.createDiv({ cls: 'bz-bills-body' })
    this.renderList(list, periodEntries)

    this.renderBatchOps(page, periodEntries)
  }

  // ============================================================
  // 已忽略：洗掉但留着、可搜索、可恢复的账
  // ============================================================

  private renderIgnored(page: HTMLElement, dropped: DroppedRecord[]): void {
    // 不跟期间走：一年的洗掉记录要能一次搜完，逼用户逐月翻等于找不到
    this.allDropped = dropped

    pageHead(page, {
      eyebrow: t('bills.ignored.eyebrowAll'),
      title: t('bills.ignored.title', { n: dropped.length }),
      lede: t('bills.ignored.lede'),
    })

    this.renderToolbar(page)
    this.renderIgnoredBody(page, dropped)
  }

  private renderIgnoredBody(page: HTMLElement, records: readonly DroppedRecord[]): void {
    for (const auto of this.ignoredAutos) auto.destroy()
    this.ignoredAutos = []
    page.querySelector('.bz-ignored-body')?.remove()
    const body = page.createDiv({ cls: 'bz-ignored-body' })
    const rows = filterDropped(records, { keyword: this.keyword })

    if (rows.length === 0) {
      emptyState(body, {
        icon: 'search',
        title: t('bills.ignored.empty.title'),
        desc: t('bills.ignored.empty.desc'),
      })
      return
    }

    renderIgnoredList(body, groupDroppedByReason(rows), {
      restore: (items) => void this.restoreDropped(items),
    }, (dispose) => this.ignoredAutos.push({ destroy: dispose }))
  }

  /**
   * 恢复已忽略的账。查重、批量写库、精确删已忽略都在 core 里（有测试），
   * 这里只管两件 UI 的事：恢复后配对退款、刷新账单页。
   */
  private async restoreDropped(records: DroppedRecord[]): Promise<void> {
    try {
      let result = await restoreDroppedRecords(records, this.plugin.repo)

      // 库里已有同单号/同指纹：默认拦下，但用户明确说「这条判错了」时可以强制写回
      if (result.skippedIds.length > 0) {
        const ok = await confirmAction(this.app, {
          title: t('bills.ignored.forceTitle'),
          body: t('bills.ignored.forceBody', { n: result.skippedIds.length }),
          confirmLabel: t('bills.ignored.forceOk'),
          danger: true,
          icon: 'alert',
        })
        if (ok) {
          const targets = records.filter((record) => result.skippedIds.includes(record.id))
          const forced = await restoreDroppedRecords(targets, this.plugin.repo, { force: true })
          result = {
            added: result.added + forced.added,
            skipped: 0,
            skippedIds: [],
          }
        }
      }

      if (result.added > 0) {
        // 恢复的两行正好凑成一对退款时，支出那行要留住，跟提交路径同口径
        await this.plugin.pairRefundsNow()
        this.refundCache.invalidate()
        void this.plugin.refreshViews()
      }
      new Notice(
        result.skipped > 0
          ? t('bills.ignored.restoreSkipped', { added: result.added, skipped: result.skipped })
          : t('bills.ignored.restored', { n: result.added }),
      )
      await this.render()
    } catch (error) {
      new Notice(
        t('bills.ignored.restoreAll', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  /**
   * 搜索/筛选变化后的局部重绘：保留工具栏（含输入框与其焦点），
   * 只重建依赖关键词的分类条、筛选条和账单列表。
   */
  /** 挂弹层的 click-away 监听；重绘前先注销上一个，避免孤儿监听累积 */
  private bindClickAway(close: (event: MouseEvent) => void): void {
    this.cancelClickAway()
    this.clickAway = bindClickAway(document, window, close)
  }

  private cancelClickAway(): void {
    this.clickAway?.cancel()
    this.clickAway = null
  }

  override onunload(): void {
    this.cancelClickAway()
    super.onunload()
  }

  private refreshFiltered(): void {
    const page = this.page
    if (page === null) return

    // 「已忽略」只有列表随关键词变，工具栏不用动
    if (this.filter === 'ignored') {
      this.renderIgnoredBody(page, this.allDropped)
      return
    }

    this.cancelClickAway()
    // 批量操作栏也一起重建：关键词变化时勾选集合已被清空，留着旧节点会显示
    // 旧的「已选 N 笔」，且「应用」按钮还保持可点（disabled 是建节点时定的）。
    // 顺序必须与 render() 一致：分类条 → 筛选条 → 列表 → 批量条。
    for (const cls of ['bz-cat-strip', 'bz-filter-bar', 'bz-bills-body', 'bz-batch-ops']) {
      page.querySelector(`.${cls}`)?.remove()
    }
    this.renderChips(page, this.periodEntries)
    this.renderFilterBar(page, this.periodEntries)
    const list = page.createDiv({ cls: 'bz-bills-body' })
    this.renderList(list, this.periodEntries)
    this.renderBatchOps(page, this.periodEntries)
  }

  private renderHead(page: HTMLElement, periodEntries: Entry[] | null, total = 0): void {
    if (periodEntries === null) {
      pageHead(page, {
        eyebrow: t('nav.bills'),
        title: t('bills.head.emptyTitle'),
        accent: '',
        lede: t('bills.head.emptyLede2'),
      })
      return
    }

    const totals = totalsOf(periodEntries)
    const activeDays = Math.max(1, totals.activeDays)
    const avg = Math.round(Math.abs(totals.netExpenseCents) / activeDays)
    // 只有退款没有支出的月份，净额是负的：标题要写「退回来」，
    // 写成「花了 -500.00」会让人以为账算错了
    const refundMonth = totals.netExpenseCents < 0
    // 月头只写净额会让人以为「这个月就花了这么多」：把原支出和退款冲减一起列出来
    const refundNote =
      totals.refundCents > 0
        ? // 英文句号后要空格，中文「元。」后面直接接
          `${locale() === 'zh' ? '' : ' '}${t('bills.head.refundNote', {
            gross: formatCents(totals.expenseCents),
            refund: formatCents(totals.refundCents),
          })}`
        : ''
    const titleBase =
      this.dim === 'day'
        ? t('bills.head.titleDay')
        : this.dim === 'year'
          ? t('bills.head.titleYear')
          : t('bills.head.titleMonth')
    // 中文的「，」后面不需要空格，英文没有空格会粘在一起
    const title = locale() === 'zh' ? titleBase : `${titleBase} `

    pageHead(page, {
      eyebrow: t('bills.dim.allLabel', { n: total, period: periodLabel(this.dim, this.anchor) }),
      title,
      accent: refundMonth
        ? t('bills.head.refundAccent', { amount: formatCents(-totals.netExpenseCents) })
        : t('bills.head.spentAccent', { amount: signedCents(totals.netExpenseCents) }),
      lede:
        t('bills.head.ledeDaily', {
          avg: formatCents(avg),
          income: formatCents(totals.incomeCents),
          balance: signedCents(totals.balanceCents),
        }) + refundNote,
    })
  }

  // ============================================================
  // 期间：日 / 月 / 年 + 跳转
  // ============================================================

  private renderPeriodBar(page: HTMLElement, entries: Entry[]): void {
    const bar = page.createDiv({ cls: 'bz-period' })
    // 左：日/月/年 + 这一段是哪一段；右：导出/月报/分析，一行摆平
    const side = bar.createDiv({ cls: 'bz-period-side' })

    const seg = side.createDiv({ cls: 'bz-seg' })
    for (const item of DIMS) {
      const tab = seg.createEl('button', {
        cls: item.value === this.dim ? 'is-active' : '',
        text: t(item.labelKey),
      })
      tab.type = 'button'
      tab.addEventListener('click', () => {
        if (this.dim === item.value) return
        this.dim = item.value
        // 换粒度等于换了「当前这一段」，筛选和勾选都不该跟过去
        this.categoryFilter = null
        this.chipsExpanded = false
        clearOnReset(this.selected, 'dim')
        void this.render()
      })
    }

    const nav = side.createDiv({ cls: 'bz-period-nav' })

    const prev = nav.createEl('button', { cls: 'bz-period-arrow' })
    prev.type = 'button'
    prev.setAttribute('aria-label', t('bills.dim.prev'))
    icon(prev, 'chevron-left')
    prev.addEventListener('click', () => this.step(-1))

    const label = nav.createEl('button', {
      cls: 'bz-period-label',
      text: periodLabel(this.dim, this.anchor),
    })
    label.type = 'button'
    label.addEventListener('click', () => this.openPeriodPop(nav, entries))

    const next = nav.createEl('button', { cls: 'bz-period-arrow' })
    next.type = 'button'
    next.setAttribute('aria-label', t('bills.dim.next'))
    icon(next, 'chevron-right')
    next.addEventListener('click', () => this.step(1))

    this.renderPeriodActions(bar)
  }

  /**
   * 导出 / 月报 / 分析。宽的时候三个并排，窄了只剩图标，
   * 手机宽度收进「⋯」——不然三个按钮会被挤到第二行，孤零零吊在右边。
   */
  private renderPeriodActions(bar: HTMLElement): void {
    const actions = bar.createDiv({ cls: 'bz-period-actions' })
    // 窄下去只留图标，文字 span 会被藏起来，所以补 aria-label / title，
    // 不然三个图标谁也认不出是谁
    const action = (
      text: string,
      iconName: IconName,
      run: () => void,
      ink = false,
    ): void => {
      const element = button(actions, {
        label: text,
        icon: iconName,
        variant: ink ? 'ink' : undefined,
        onClick: run,
      })
      element.setAttribute('aria-label', text)
      element.setAttribute('title', text)
    }
    action(t('bills.btn.export'), 'download', () => void this.exportAll('view'))
    action(t('bills.btn.report'), 'receipt', () => void this.exportReport())
    action(t('nav.insight'), 'chart', () => void this.host.go('insight'), true)

    const more = bar.createDiv({ cls: 'bz-period-more' })
    const toggle = more.createEl('button', { cls: 'bz-period-more-btn', text: '⋯' })
    toggle.type = 'button'
    toggle.setAttribute('aria-label', t('detail.moreActions'))

    const menu = more.createDiv({ cls: 'bz-period-more-menu' })
    const close = (event: MouseEvent): void => {
      if (more.contains(event.target as Node)) return
      menu.removeClass('is-open')
    }
    const item = (text: string, iconName: IconName, run: () => void): void => {
      const entry = menu.createEl('button', { cls: 'bz-period-more-item' })
      entry.type = 'button'
      icon(entry, iconName)
      entry.createSpan({ text })
      entry.addEventListener('click', () => {
        menu.removeClass('is-open')
        run()
      })
    }
    const viewCount = this.currentUnits(this.periodEntries).flatMap(unitEntries).length
    item(
      t('bills.btn.exportView', { n: viewCount }),
      'download',
      () => void this.exportAll('view'),
    )
    item(
      t('bills.btn.exportAll', { n: this.allEntries.length }),
      'download',
      () => void this.exportAll('all'),
    )
    item(t('bills.btn.report'), 'receipt', () => void this.exportReport())
    item(t('nav.insight'), 'chart', () => void this.host.go('insight'))

    toggle.addEventListener('click', (event) => {
      event.stopPropagation()
      if (menu.hasClass('is-open')) {
        menu.removeClass('is-open')
        this.cancelClickAway()
        return
      }
      menu.addClass('is-open')
      this.bindClickAway(close)
    })
  }

  private step(delta: number): void {
    this.anchor = stepAnchor(this.dim, this.anchor, delta)
    // 跨段之后旧筛选不再成立，直接清掉
    this.categoryFilter = null
    clearOnReset(this.selected, 'period')
    void this.render()
  }

  private yearBounds(entries: Entry[]): { min: number; max: number } {
    const years = yearsOf(entries)
    const current = new Date().getFullYear()
    return {
      min: years[0] ?? current,
      max: Math.max(years[years.length - 1] ?? current, current),
    }
  }

  private openPeriodPop(host: HTMLElement, entries: Entry[]): void {
    const existing = host.querySelector('.bz-period-pop')
    if (existing !== null) {
      existing.remove()
      return
    }

    const pop = host.createDiv({ cls: 'bz-period-pop' })

    if (this.dim === 'month') {
      this.pickerYear = this.anchor.year
      this.renderMonthPicker(pop, entries)
    } else if (this.dim === 'year') {
      this.renderYearPicker(pop, entries)
    } else {
      this.renderDayPicker(pop)
    }

    // 点外面关掉；延迟一帧绑定，避免这次点击立刻把它关掉
    const close = (event: MouseEvent): void => {
      if (pop.contains(event.target as Node)) return
      pop.remove()
    }
    this.bindClickAway(close)
  }

  private renderMonthPicker(pop: HTMLElement, entries: Entry[]): void {
    const { min, max } = this.yearBounds(entries)
    const yearRow = pop.createDiv({ cls: 'bz-period-year' })

    const prev = yearRow.createEl('button', { cls: 'bz-period-year-arrow', text: '‹' })
    prev.type = 'button'
    prev.addEventListener('click', () => {
      if (this.pickerYear <= min) return
      this.pickerYear -= 1
      pop.empty()
      this.renderMonthPicker(pop, entries)
    })

    yearRow.createSpan({ cls: 'bz-period-year-label', text: t('bills.yearLabel', { year: this.pickerYear }) })

    const next = yearRow.createEl('button', { cls: 'bz-period-year-arrow', text: '›' })
    next.type = 'button'
    next.addEventListener('click', () => {
      if (this.pickerYear >= max) return
      this.pickerYear += 1
      pop.empty()
      this.renderMonthPicker(pop, entries)
    })

    const grid = pop.createDiv({ cls: 'bz-period-months' })
    for (let month = 1; month <= 12; month += 1) {
      const active = month === this.anchor.month && this.pickerYear === this.anchor.year
      const button = grid.createEl('button', {
        cls: active ? 'is-active' : '',
        text: t('bills.monthLabel', { month }),
      })
      button.type = 'button'
      button.addEventListener('click', () => {
        this.anchor = clampAnchor({ year: this.pickerYear, month, day: this.anchor.day })
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  private renderYearPicker(pop: HTMLElement, entries: Entry[]): void {
    const { min, max } = this.yearBounds(entries)
    const list = pop.createDiv({ cls: 'bz-period-years' })

    for (let year = max; year >= min; year -= 1) {
      const count = monthBuckets(entries, year).reduce((sum, item) => sum + item.count, 0)
      const button = list.createEl('button', {
        cls: year === this.anchor.year ? 'is-active' : '',
      })
      button.type = 'button'
      button.createSpan({ text: t('bills.yearLabel', { year }) })
      button.createSpan({ cls: 'bz-period-year-hint', text: t('bills.countLabel', { n: count }) })
      button.addEventListener('click', () => {
        this.anchor = { year, month: this.anchor.month, day: 1 }
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  private renderDayPicker(pop: HTMLElement): void {
    const head = pop.createDiv({ cls: 'bz-period-year' })

    const shiftMonth = (delta: number): void => {
      const next = stepAnchor('month', this.anchor, delta)
      this.anchor = clampAnchor({
        year: next.year,
        month: next.month,
        day: Math.min(this.anchor.day, daysInMonth(next.year, next.month)),
      })
      pop.empty()
      this.renderDayPicker(pop)
    }

    const prev = head.createEl('button', { cls: 'bz-period-year-arrow', text: '‹' })
    prev.type = 'button'
    prev.addEventListener('click', () => shiftMonth(-1))

    head.createSpan({
      cls: 'bz-period-year-label',
      text: t('bills.anchorLabel', { year: this.anchor.year, month: this.anchor.month }),
    })

    const nextButton = head.createEl('button', { cls: 'bz-period-year-arrow', text: '›' })
    nextButton.type = 'button'
    nextButton.addEventListener('click', () => shiftMonth(1))

    const weekHead = pop.createDiv({ cls: 'bz-period-week' })
    for (const name of [
    t('bills.axis.mon'),
    t('bills.axis.tue'),
    t('bills.axis.wed'),
    t('bills.axis.thu'),
    t('bills.axis.fri'),
    t('bills.axis.sat'),
    t('bills.axis.sun'),
  ]) {
      weekHead.createSpan({ text: name })
    }

    const grid = pop.createDiv({ cls: 'bz-period-cal' })
    const first = new Date(this.anchor.year, this.anchor.month - 1, 1)
    const offset = (first.getDay() + 6) % 7
    for (let blank = 0; blank < offset; blank += 1) {
      grid.createEl('button', { cls: 'is-empty', text: '' })
    }

    const days = daysInMonth(this.anchor.year, this.anchor.month)
    for (let day = 1; day <= days; day += 1) {
      const active = day === this.anchor.day
      const button = grid.createEl('button', {
        cls: active ? 'is-active' : '',
        text: String(day),
      })
      button.type = 'button'
      button.addEventListener('click', () => {
        this.anchor = { year: this.anchor.year, month: this.anchor.month, day }
        this.categoryFilter = null
        void this.render()
      })
    }
  }

  // ============================================================
  // 分类筛选条
  // ============================================================

  private renderChips(page: HTMLElement, periodEntries: Entry[]): void {
    const buckets = categoryBuckets(periodEntries)
    const wrap = page.createDiv({ cls: 'bz-cat-strip' })

    const items = buckets.expense.map((bucket) => ({
      id: bucket.categoryId,
      label: this.plugin.categoryById(bucket.categoryId)?.name ?? t('bills.month.other'),
      cents: bucket.amountCents,
    }))
    if (buckets.incomeCents > 0) {
      items.push({ id: 'income', label: t('settings.categories.kind.income'), cents: buckets.incomeCents })
    }

    if (items.length === 0) {
      wrap.createSpan({ cls: 'bz-muted', text: t('bills.cat.noExpense') })
      return
    }

    const visible = this.chipsExpanded ? items : items.slice(0, 4)
    for (const item of visible) {
      const active = this.categoryFilter === item.id
      const button = wrap.createEl('button', {
        cls: `bz-chip bz-chip-btn${active ? ' is-active' : ''}${
          this.categoryFilter !== null && !active ? ' is-muted' : ''
        }`,
      })
      button.type = 'button'
      button.createSpan({ cls: 'bz-dot' })
      button.createSpan({ text: `${item.label} ${formatCents(item.cents)}` })
      button.addEventListener('click', () => {
        this.categoryFilter = active ? null : item.id
        clearOnReset(this.selected, 'category')
        void this.render()
      })
    }

    if (items.length > 4) {
      const more = wrap.createEl('button', { cls: 'bz-chip bz-chip-more' })
      more.type = 'button'
      more.textContent = this.chipsExpanded ? t('bills.cat.collapse') : t('bills.cat.more', { n: items.length - 4 })
      more.addEventListener('click', () => {
        this.chipsExpanded = !this.chipsExpanded
        this.repaintChips()
      })
    }
  }

  /** 只重画分类条：展开 / 收起剩余分类时不动列表，也不把页面顶回顶部 */
  private repaintChips(): void {
    const page = this.page
    if (page === null) return
    page.querySelector('.bz-cat-strip')?.remove()
    this.renderChips(page, this.periodEntries)
    const strip = page.querySelector<HTMLElement>('.bz-cat-strip')
    const anchor =
      page.querySelector('.bz-filter-bar') ?? page.querySelector('.bz-bills-body')
    if (strip !== null && anchor !== null) page.insertBefore(strip, anchor)
  }

  private renderFilterBar(page: HTMLElement, periodEntries: Entry[]): void {
    if (this.categoryFilter === null) return

    const bar = page.createDiv({ cls: 'bz-filter-bar' })
    const n = this.currentUnits(periodEntries).flatMap(unitEntries).length
    const label =
      this.categoryFilter === 'income'
        ? t('settings.categories.kind.income')
        : this.plugin.categoryById(this.categoryFilter)?.name ?? t('bills.month.other')
    bar.createSpan({
      cls: 'bz-filter-text',
      text: t('bills.filter.only', { period: periodLabel(this.dim, this.anchor), label, n }),
    })

    button(bar, {
      label: t('bills.filter.clear'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        this.categoryFilter = null
        clearOnReset(this.selected, 'category')
        void this.render()
      },
    })
  }

  private renderToolbar(page: HTMLElement): void {
    const toolbar = page.createDiv({ cls: 'bz-toolbar' })

    const search = toolbar.createEl('label', { cls: 'bz-search' })
    icon(search, 'search')
    const input = search.createEl('input', { type: 'text' })
    input.placeholder = t('bills.search.placeholder')
    input.value = this.keyword
    input.addEventListener('input', () => {
      this.keyword = input.value
      // 换了一批可见行，旧勾选不能再带到新结果上
      clearOnReset(this.selected, 'keyword')
      // 不整页重绘：createPage 会 empty() 掉输入框，焦点丢失后连续输入
      // 每敲一个字就得重新点一次。这里只重绘依赖关键词的分类条/筛选条/列表。
      this.refreshFiltered()
    })

    const seg = toolbar.createDiv({ cls: 'bz-seg' })
    for (const filter of FILTERS) {
      const tab = seg.createEl('button', {
        cls: filter.value === this.filter ? 'is-active' : '',
        text: t(filter.labelKey),
      })
      tab.type = 'button'
      tab.addEventListener('click', () => {
        this.filter = filter.value
        clearOnReset(this.selected, 'filter')
        void this.render()
      })
    }

    // 「已忽略」没有可批量改的分类：这些账还没进账本
    if (this.filter !== 'ignored') {
      button(toolbar, {
        label: this.selectMode ? t('bills.batch.exit') : t('bills.batch.enter'),
        size: 'sm',
        variant: 'quiet',
        onClick: () => {
          this.selectMode = !this.selectMode
          this.selected.clear()
          void this.render()
        },
      })
    }
  }

  // ============================================================
  // 列表
  // ============================================================

  /** 单条账目是否命中关键词与分类筛选（方向筛选在单元级判断） */
  private entryPassesFilters(entry: Entry): boolean {
    if (!entryMatchesKeyword(entry, this.keyword)) return false
    if (this.categoryFilter === null) return true
    if (this.categoryFilter === 'income') return entry.flowType === 'income'
    return entry.categoryId === this.categoryFilter
  }

  /** 当前区间 + 分类 + 方向 + 搜索之后的展示单元，按主条目时间倒序 */
  private currentUnits(periodEntries: Entry[]): BillUnit[] {
    // 账单页反推「自动 / 手动」要对已挂退款再算一遍规则，所以这里不跳过已挂条目；
    // 写库路径（main.ts 的 pairRefundsNow → applyRefundPairs）用默认 skipLinked，不重提已挂的。
    const pairs = this.refundCache.pairsFor(this.allEntries, (entries) =>
      pairRefunds(entries, { skipLinked: false }),
    )
    this.currentPairs = pairs
    this.pendingStandalone = []
    const allUnits = buildBillUnits(periodEntries, this.allEntries, pairs)
    const units: BillUnit[] = []
    for (const unit of allUnits) {
      if (unit.kind !== 'expense') {
        units.push(unit)
        continue
      }
      // 用户明确摘掉挂载的退款，规则即使还能配上也不留在支出子行：
      // 否则子行按钮已是「挂到账单」，副文案却还写着冲销哪笔支出，首帧自相矛盾。
      const kept: Entry[] = []
      for (const refund of unit.refunds) {
        if (refundLinkStatus(refund, pairs) === 'pending') this.pendingStandalone.push(refund)
        else kept.push(refund)
      }
      units.push({ ...unit, refunds: kept })
    }
    const filtered = units.filter((unit) =>
      unitEntries(unit).some((entry) => this.entryPassesFilters(entry)),
    )
    // 未挂载退款单独进「待挂载」区，不混在日常账单列表里翻
    const attached = filtered.filter((unit) => !(unit.kind === 'refund' && unit.expense === null))
    const filter: BillUnitFilter = this.filter === 'ignored' ? 'all' : this.filter
    return selectBillUnits(attached, filter)
  }

  private renderList(container: HTMLElement, periodEntries: Entry[]): void {
    for (const auto of this.listAutos) auto.destroy()
    this.listAutos = []
    container.empty()
    const units = this.currentUnits(periodEntries)
    const pendingRule = pendingRefunds(
      this.allEntries.filter((entry) => entry.flowType === 'refund'),
      this.currentPairs,
    )
    const pendingIds = new Set(pendingRule.map((entry) => entry.id))
    const pending = pendingRule
      .concat(this.pendingStandalone.filter((entry) => !pendingIds.has(entry.id)))
      .filter((entry) => this.entryPassesFilters(entry))

    if (units.length === 0 && pending.length === 0) {
      emptyState(container, {
        icon: 'search',
        title: this.categoryFilter !== null ? t('bills.empty.categoryTitle') : t('bills.empty.periodTitle'),
        desc:
          this.categoryFilter !== null
            ? t('bills.empty.categoryDesc')
            : t('bills.empty.periodDesc'),
      })
      return
    }

    if (pending.length > 0) this.renderPendingSection(container, pending)

    if (this.dim === 'year') {
      // 年视图按账目统计：单元展开成条目，方向/关键词/分类筛选与列表同口径
      this.renderYearView(
        container,
        units.flatMap(unitEntries),
      )
      return
    }

    const byDay = new Map<string, BillUnit[]>()
    for (const unit of units) {
      const day = unitDate(unit)
      const bucket = byDay.get(day)
      if (bucket) bucket.push(unit)
      else byDay.set(day, [unit])
    }

    const days = [...byDay.keys()].sort((a, b) => b.localeCompare(a))
    let sentinelEl: HTMLElement | null = null
    const paint = (batch: readonly string[]): void => {
      for (const day of batch) this.renderDay(container, day, byDay.get(day) ?? [], sentinelEl)
    }
    paint(days.slice(0, BILLS_BATCH))
    if (days.length > BILLS_BATCH) {
      const sentinel = container.createDiv({ cls: 'bz-auto-sentinel' })
      sentinelEl = sentinel
      this.listAutos.push(new AutoList<string>({
        host: container,
        sentinel,
        items: days,
        start: BILLS_BATCH,
        batch: BILLS_BATCH,
        render: paint,
      }))
    }
  }

  private renderDay(container: HTMLElement, day: string, units: BillUnit[], before: HTMLElement | null = null): void {
    const section = container.createDiv({ cls: 'bz-day' })
    if (before) container.insertBefore(section, before)
    const head = section.createDiv({ cls: 'bz-day-head' })
    head.createSpan({ cls: 'bz-day-name', text: dayNameOf(day) })
    head.createSpan({ cls: 'bz-day-week', text: weekNameOf(day) })

    // 天小计按单元展开：父行的原额和挂在它下面的退款一起算，净额才和列表对得上
    const totals = totalsOf(units.flatMap(unitEntries))
    head.createSpan({ cls: 'bz-day-total', text: dayTotalText(totals) })

    const paintUnits = (batch: readonly BillUnit[]): void => {
      for (const unit of batch) this.renderUnit(section, unit, sentinelEl)
    }
    let sentinelEl: HTMLElement | null = null
    paintUnits(units.slice(0, BILLS_BATCH))
    const start = autolistStart(units.length, BILLS_BATCH)
    if (start !== null) {
      const sentinel = section.createDiv({ cls: 'bz-auto-sentinel' })
      // 后续批次要插在哨兵前面：不赋值的话新行会落到哨兵后面，顺序被打乱
      sentinelEl = sentinel
      this.listAutos.push(new AutoList<BillUnit>({
        host: section,
        sentinel,
        items: units,
        start,
        batch: BILLS_BATCH,
        render: paintUnits,
      }))
    }
  }

  private renderUnit(section: HTMLElement, unit: BillUnit, before: HTMLElement | null = null): void {
    if (unit.kind === 'expense') {
      this.renderBill(section, unit.expense, before, unit.refunds)
      for (const refund of unit.refunds) this.renderRefundRow(section, refund, unit.expense, before)
      return
    }
    if (unit.kind === 'refund') {
      this.renderRefundRow(section, unit.refund, unit.expense, before)
      return
    }
    this.renderBill(section, unit.kind === 'income' ? unit.income : unit.transfer, before)
  }

  private renderBill(
    section: HTMLElement,
    entry: Entry,
    before: HTMLElement | null = null,
    refunds: readonly Entry[] = [],
  ): void {
    const row = section.createDiv({ cls: 'bz-bill' })
    if (before) section.insertBefore(row, before)

    if (this.selectMode) {
      row.addClass('is-select')
      const checkbox = row.createEl('input', { type: 'checkbox', cls: 'bz-batch-check' })
      checkbox.checked = this.selected.has(entry.id)
      checkbox.addEventListener('click', (event) => event.stopPropagation())
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.selected.add(entry.id)
        else this.selected.delete(entry.id)
        this.syncBatchBar()
      })
    }

    const tone =
      entry.flowType === 'income'
        ? ' is-info'
        : entry.flowType === 'refund' || entry.flowType === 'transfer'
          ? ' is-warm'
          : ''
    const avatar = row.createDiv({ cls: `bz-avatar${tone}` })
    fillAvatar(avatar, entry.merchant)

    const main = row.createDiv({ cls: 'bz-bill-main' })
    const name = main.createDiv({ cls: 'bz-bill-name' })
    name.createSpan({ text: rowTitle(entry) || t('home.noMerchant') })
    name.createSpan({ cls: 'bz-src', text: sourceName(entry.sourceRef.source) })
    const refundSum = refunds.reduce((sum, refund) => sum + refund.amountCents, 0)
    if (refunds.length > 0) {
      name.createSpan({
        cls: `bz-bill-tag${refundSum >= entry.amountCents ? ' is-done' : ' is-refund'}`,
        text:
          refundSum >= entry.amountCents
            ? t('bills.refund.tagFull')
            : t('bills.refund.tag', { amount: formatCents(refundSum) }),
      })
    }

    const sub = main.createDiv({ cls: 'bz-bill-sub' })
    sub.createSpan({ text: formatShortTime(entry.occurredAt) })
    sub.createSpan({ cls: 'bz-sep' })
    const categoryId = entry.subCategoryId ?? entry.categoryId
    sub.createSpan({
      text: categoryId ? (this.plugin.categoryById(categoryId)?.name ?? t('home.uncategorized')) : t('home.uncategorized'),
    })
    // 标签与报销：出差垫付这类账不改变收支，但需要一眼看出「还没报」
    for (const tag of (entry.tags ?? []).slice(0, 3)) {
      sub.createSpan({ cls: 'bz-bill-tag', text: `#${tag}` })
    }
    if (entry.reimbursement === 'pending') {
      sub.createSpan({ cls: 'bz-bill-tag is-warn', text: t('detail.reimb.pending') })
    } else if (entry.reimbursement === 'done') {
      sub.createSpan({ cls: 'bz-bill-tag is-done', text: t('detail.reimb.done') })
    }

    const amount = row.createDiv({
      cls: `bz-bill-amount${entry.flowType === 'income' ? ' is-in' : ''}`,
    })
    // 逐条按原币写：外币不能只写数字，否则和本位币行看起来同币种
    amount.appendText(entrySignedAmountText(entry))
    if (refunds.length > 0) {
      amount.createEl('small', {
        cls: 'is-net',
        text: t('bills.refund.net', { amount: formatCents(entry.amountCents - refundSum) }),
      })
    } else {
      amount.createEl('small', { text: flowLabelOf(entry.flowType) })
    }

    // 整行可点：改金额/日期/商户、删除、看截图都在详情页
    row.addClass('is-clickable')
    row.addEventListener('click', () => {
      new BillDetailModal(this.app, this.plugin, entry, () => void this.render()).open()
    })
  }

  /**
   * 退款子行：挂在支出下面，显示退款金额和「冲销哪笔」。
   * 没有父行的未匹配退款也走这里，只是副标题换成提示。
   *
   * 行内分四栏：连接线、状态 / 说明、金额、操作按钮各自独立——
   * 以前状态标签、金额、按钮挤在同一行，窄屏上互相压住、显示不全。
   */
  private renderRefundRow(
    section: HTMLElement,
    refund: Entry,
    parent: Entry | null,
    before: HTMLElement | null = null,
  ): void {
    const row = section.createDiv({ cls: 'bz-bill is-refund' })
    if (before) section.insertBefore(row, before)

    // 子行不参与批量勾选：退款跟着父行走，单独勾一笔退款没有意义
    row.createDiv({ cls: 'bz-refund-rail' })

    const main = row.createDiv({ cls: 'bz-bill-main' })
    const name = main.createDiv({ cls: 'bz-bill-name' })
    name.createSpan({ text: flowLabelOf('refund') })
    name.createSpan({ cls: 'bz-src', text: sourceName(refund.sourceRef.source) })
    const linkStatus = refundLinkStatus(refund, this.currentPairs)
    if (linkStatus === 'auto') {
      name.createSpan({ cls: 'bz-bill-tag is-refund', text: t('bills.refund.auto') })
    }

    const sub = main.createDiv({ cls: 'bz-bill-sub' })
    sub.createSpan({ text: formatShortTime(refund.occurredAt) })
    sub.createSpan({ cls: 'bz-sep' })
    // 待挂载状态的退款不显示「冲销哪笔支出」：父行只在确实挂着时才参与副文案，
    // 避免按钮与副文案各说各话。
    const displayParent = linkStatus === 'pending' ? null : parent
    if (displayParent === null) {
      sub.createSpan({ cls: 'bz-bill-tag is-warn', text: t('bills.refund.unmatched') })
    } else {
      const full = refund.amountCents >= displayParent.amountCents
      sub.createSpan({
        text: `${full ? t('bills.refund.full') : t('bills.refund.partial')} · ${t(
          'bills.refund.offset',
          { date: displayParent.date.slice(5) },
        )}`,
      })
    }

    const amount = row.createDiv({ cls: 'bz-bill-amount is-in' })
    amount.appendText(entrySignedAmountText(refund))
    amount.createEl('small', { text: flowLabelOf('refund') })

    const actions = row.createDiv({ cls: 'bz-bill-actions' })
    if (linkStatus === 'pending') {
      const attachBtn = button(actions, {
        label: t('bills.refund.attach'),
        size: 'sm',
        variant: 'quiet',
        onClick: () => this.openExpensePicker(refund),
      })
      attachBtn.addEventListener('click', (event) => event.stopPropagation())
    } else {
      const unlinkBtn = button(actions, {
        label: t('bills.refund.unlink'),
        size: 'sm',
        variant: 'quiet',
        onClick: () => void this.unlinkRefund(refund),
      })
      unlinkBtn.addEventListener('click', (event) => event.stopPropagation())
    }

    row.addClass('is-clickable')
    row.addEventListener('click', () => {
      new BillDetailModal(this.app, this.plugin, refund, () => void this.render()).open()
    })
  }

  /** 待挂载退款专区：没挂上原消费的退款集中在这里，不用去日常列表里翻 */
  private renderPendingSection(container: HTMLElement, refunds: readonly Entry[]): void {
    const section = container.createDiv({ cls: 'bz-pending-refunds' })
    const head = section.createDiv({ cls: 'bz-pending-head' })
    head.createSpan({ cls: 'bz-pending-title', text: t('bills.refund.pendingTitle') })
    head.createSpan({ cls: 'bz-pending-count', text: t('bills.countLabel', { n: refunds.length }) })
    section.createDiv({ cls: 'bz-pending-hint', text: t('bills.refund.pendingHint') })
    for (const refund of refunds) this.renderRefundRow(section, refund, null)
  }

  /** 选一笔支出挂到退款上：弹窗内搜索商户 / 备注，点选即写库 */
  private openExpensePicker(refund: Entry): void {
    const expenses = this.allEntries.filter((entry) => entry.flowType === 'expense')
    const modal = new Modal(this.app)
    modal.modalEl.addClass('bz-bill-sheet')
    modal.contentEl.addClass('bz-refund-picker-modal')

    const root = modal.contentEl
    root.empty()
    root.createEl('h2', { cls: 'bz-picker-title', text: t('bills.refund.pickTitle') })
    const search = root.createEl('input', {
      cls: 'bz-input bz-picker-search',
      type: 'text',
      placeholder: t('bills.refund.pickSearch'),
    })
    const list = root.createDiv({ cls: 'bz-refund-picker-list' })

    const paint = (needle: string): void => {
      list.empty()
      const keyword = needle.trim().toLowerCase()
      const hits = expenses.filter((entry) => {
        if (keyword === '') return true
        const haystack = `${entry.merchant} ${entry.description ?? ''} ${entry.note ?? ''}`
        return haystack.toLowerCase().includes(keyword)
      })
      if (hits.length === 0) {
        list.createDiv({ cls: 'bz-refund-picker-empty', text: t('bills.refund.pickEmpty') })
        return
      }
      for (const expense of hits) {
        const item = list.createEl('button', { cls: 'bz-refund-picker-item' })
        item.type = 'button'
        item.createSpan({ text: rowTitle(expense) })
        item.createSpan({
          cls: 'bz-refund-picker-meta',
          text: `${expense.date} · ${entryAmountText(expense)}`,
        })
        item.addEventListener('click', () => {
          void (async () => {
            const ok = await linkRefund(this.plugin.repo, refund.id, expense.id)
            modal.close()
            if (!ok) {
              new Notice(t('bills.refund.pickEmpty'))
              return
            }
            this.refundCache.invalidate()
            new Notice(t('bills.refund.linkedOk'))
            const anchor = captureScrollAnchor(this.scrollerEl())
            await this.render()
            restoreScrollAnchor(this.scrollerEl(), anchor)
            void this.plugin.refreshViews()
          })()
        })
      }
    }

    search.addEventListener('input', () => paint(search.value))
    paint('')
    modal.open()
  }

  /** 列表滚动容器：重绘前后用锚点保住滚动距离，不把用户顶回顶部 */
  private scrollerEl(): HTMLElement | null {
    return this.contentEl
  }

  /** 撤销挂载：把退款退回待挂载区，规则重算不会再自动占这笔支出的额度 */
  private async unlinkRefund(refund: Entry): Promise<void> {
    const ok = await confirmAction(this.app, {
      title: t('bills.refund.unlink'),
      body: t('bills.refund.unlinkBody'),
      confirmLabel: t('bills.refund.unlink'),
      danger: true,
      icon: 'alert',
    })
    if (!ok) return
    await this.plugin.repo.updateEntry(refund.id, { refundOf: undefined })
    this.refundCache.invalidate()
    new Notice(t('bills.refund.unlinkedOk'))
    const anchor = captureScrollAnchor(this.scrollerEl())
    await this.render()
    restoreScrollAnchor(this.scrollerEl(), anchor)
    void this.plugin.refreshViews()
  }

  // ============================================================
  // 年视图：12 个月柱状 + 分类排行 + 月份行
  // ============================================================

  private renderYearView(container: HTMLElement, rows: Entry[]): void {
    const year = this.anchor.year
    const buckets = monthBuckets(rows, year)
    const max = Math.max(1, ...buckets.map((bucket) => bucket.expenseCents))

    const chart = container.createDiv({ cls: 'bz-year-chart' })
    const chartHead = chart.createDiv({ cls: 'bz-year-chart-head' })
    chartHead.createSpan({ cls: 'bz-year-chart-title', text: t('bills.chart.monthTitle') })
    chartHead.createSpan({ cls: 'bz-year-chart-hint', text: t('bills.chart.monthHint') })

    const bars = chart.createDiv({ cls: 'bz-year-bars' })
    for (const bucket of buckets) {
      const button = bars.createEl('button', { cls: 'bz-year-bar' })
      button.type = 'button'
      button.title = t('bills.monthRow', { month: bucket.month, amount: formatCents(bucket.expenseCents) })
      const fill = button.createEl('i')
      fill.style.height =
        bucket.expenseCents > 0
          ? `${Math.max(2, Math.round((bucket.expenseCents / max) * 100))}%`
          : '0%'
      button.addEventListener('click', () => {
        this.dim = 'month'
        this.anchor = { year, month: bucket.month, day: 1 }
        this.categoryFilter = null
        void this.render()
      })
    }

    const labels = chart.createDiv({ cls: 'bz-year-bar-labels' })
    for (const bucket of buckets) labels.createSpan({ text: String(bucket.month) })

    // 分类排行
    const ranked = categoryBuckets(rows).expense.slice(0, 8)
    if (ranked.length > 0) {
      const section = container.createDiv({ cls: 'bz-year-rank' })
      const head = section.createDiv({ cls: 'bz-year-chart-head' })
      head.createSpan({ cls: 'bz-year-chart-title', text: t('insight.cat.title') })
      head.createSpan({ cls: 'bz-year-chart-hint', text: t('insight.cat.hint') })

      const top = ranked[0]?.amountCents ?? 1
      for (const item of ranked) {
        const row = section.createDiv({ cls: 'bz-rank-row' })
        row.createSpan({
          cls: 'bz-rank-name',
          text: this.plugin.categoryById(item.categoryId)?.name ?? t('bills.month.other'),
        })
        const track = row.createDiv({ cls: 'bz-rank-track' })
        const fill = track.createDiv({ cls: 'bz-rank-fill' })
        fill.style.width = `${Math.max(2, Math.round((item.amountCents / top) * 100))}%`
        row.createSpan({ cls: 'bz-rank-amount', text: formatCents(item.amountCents) })
      }
    }

    // 月份行：点整行展开这个月的明细，右侧箭头进月视图
    const table = container.createDiv({ cls: 'bz-year-months' })
    const head = table.createDiv({ cls: 'bz-year-chart-head' })
    head.createSpan({ cls: 'bz-year-chart-title', text: t('bills.dim.byMonth') })

    const actions = head.createDiv({ cls: 'bz-year-month-actions' })
    const expandAll = button(actions, {
      label: t('bills.month.expandAll'),
      size: 'sm',
      variant: 'quiet',
      cls: 'bz-fold-btn',
      onClick: () => this.setAllFolded(false),
    })
    const collapseAll = button(actions, {
      label: t('bills.month.collapseAll'),
      size: 'sm',
      variant: 'quiet',
      cls: 'bz-fold-btn',
      onClick: () => this.setAllFolded(true),
    })
    this.foldButtons = { expand: expandAll, collapse: collapseAll }

    this.yearMonthKeys = buckets
      .filter((bucket) => bucket.count > 0)
      .map((bucket) => `${year}-${String(bucket.month).padStart(2, '0')}`)
    this.loadFold()

    for (let index = buckets.length - 1; index >= 0; index -= 1) {
      const bucket = buckets[index]
      if (bucket === undefined || bucket.count === 0) continue
      this.renderYearMonthRow(table, year, bucket, rows)
    }

    this.syncFoldButtons()
  }

  /** 年视图里的一行：拉手 + 月份 + 笔数/收入 + 支出 + 进入月视图 */
  private renderYearMonthRow(
    table: HTMLElement,
    year: number,
    bucket: MonthBucket,
    rows: Entry[],
  ): void {
    const key = `${year}-${String(bucket.month).padStart(2, '0')}`
    const folded = this.foldedMonths.has(key)

    const block = table.createDiv({
      cls: `bz-year-month-block${folded ? ' is-collapsed' : ''}`,
    })
    block.dataset.month = key

    const row = block.createDiv({ cls: 'bz-year-month-row' })
    row.setAttribute('role', 'button')
    row.setAttribute('aria-expanded', String(!folded))
    row.tabIndex = 0

    const caret = row.createSpan({ cls: 'bz-year-month-caret' })
    icon(caret, 'chevron-down')
    row.createSpan({ cls: 'bz-year-month-name', text: t('bills.monthLabel', { month: bucket.month }) })
    row.createSpan({
      cls: 'bz-year-month-meta',
      text:
        t('bills.countLabel', { n: bucket.count }) +
        (bucket.incomeCents > 0 ? t('bills.monthRowIncome', { amount: formatCents(bucket.incomeCents) }) : ''),
    })
    row.createSpan({
      cls: 'bz-year-month-amount',
      text: bucket.expenseCents > 0 ? formatCents(bucket.expenseCents) : '—',
    })

    const enter = row.createEl('button', { cls: 'bz-year-month-enter', text: '→' })
    enter.type = 'button'
    enter.setAttribute('aria-label', t('bills.dim.enter', { month: bucket.month }))
    enter.title = t('bills.dim.onlyMonth', { month: bucket.month })
    enter.addEventListener('click', (event) => {
      event.stopPropagation()
      this.openMonth(year, bucket.month)
    })

    row.addEventListener('click', () => this.toggleMonthFold(key))
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      this.toggleMonthFold(key)
    })

    const body = block.createDiv({ cls: 'bz-year-month-body' })
    const inner = body.createDiv({ cls: 'bz-year-month-inner' })

    // 月份块里也要按「支出 + 退款子行」画：以前拍平成普通行，
    // 一出一退会显示成两条互不相干的账。
    const units = buildMonthUnits(rows, key, this.allEntries, this.currentPairs)
    if (units.length === 0) {
      inner.createDiv({ cls: 'bz-muted', text: t('bills.month.empty') })
    } else {
      const paint = (batch: readonly BillUnit[]): void => {
        for (const unit of batch) this.renderUnit(inner, unit)
      }
      paint(units.slice(0, BILLS_BATCH))
      if (units.length > BILLS_BATCH) {
        const sentinel = body.createDiv({ cls: 'bz-auto-sentinel' })
        this.listAutos.push(new AutoList<BillUnit>({
          host: inner,
          sentinel,
          items: units,
          start: BILLS_BATCH,
          batch: BILLS_BATCH,
          render: paint,
        }))
      }
    }
  }

  private openMonth(year: number, month: number): void {
    this.dim = 'month'
    this.anchor = { year, month, day: 1 }
    this.categoryFilter = null
    void this.render()
  }

  // ============================================================
  // 按月折叠
  // ============================================================

  private loadFold(): void {
    if (this.foldLoaded) return
    this.foldLoaded = true

    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(FOLD_STORAGE_KEY)
    } catch {
      // 隐私模式或存储被禁用：不记忆，折叠本身照常可用
      raw = null
    }

    // 第一次进年视图默认全收起：先看全年汇总，想看明细再点开；
    // 存过就按存的来，用户上次怎么折的这次还怎么折
    this.foldedMonths =
      raw === null
        ? new Set(this.yearMonthKeys)
        : new Set(parseCollapsed(raw, this.yearMonthKeys))
  }

  private persistFold(): void {
    try {
      window.localStorage.setItem(
        FOLD_STORAGE_KEY,
        serializeCollapsed([...this.foldedMonths]),
      )
    } catch {
      /* 写不进去不影响本次浏览 */
    }
  }

  private toggleMonthFold(key: string): void {
    this.foldedMonths = new Set(toggleMonth([...this.foldedMonths], key))
    this.persistFold()
    this.applyFoldToDom()
    this.syncFoldButtons()
  }

  private setAllFolded(closed: boolean): void {
    this.foldedMonths = new Set(setAllCollapsed(this.yearMonthKeys, closed))
    this.persistFold()
    this.applyFoldToDom()
    this.syncFoldButtons()
  }

  private syncFoldButtons(): void {
    if (this.foldButtons === null) return
    const folded = [...this.foldedMonths]
    this.foldButtons.expand.disabled = allExpanded(this.yearMonthKeys, folded)
    this.foldButtons.collapse.disabled = allCollapsed(this.yearMonthKeys, folded)
  }

  /** 只改 class，不整页重绘：收起时得保住滚动位置 */
  private applyFoldToDom(): void {
    const blocks = this.contentEl.querySelectorAll<HTMLElement>('.bz-year-month-block')
    blocks.forEach((block) => {
      const key = block.dataset.month
      if (key === undefined) return
      const folded = this.foldedMonths.has(key)
      block.toggleClass('is-collapsed', folded)
      block.querySelector('.bz-year-month-row')?.setAttribute('aria-expanded', String(!folded))
    })
  }

  // ============================================================
  // 批量
  // ============================================================

  /** 勾选变化只刷新批量条上的计数与按钮可用态，不整页重绘（保留滚动位置） */
  private syncBatchBar(): void {
    const bar = this.page?.querySelector<HTMLElement>('.bz-batch-ops')
    if (bar === null || bar === undefined) return
    const count = bar.querySelector<HTMLElement>('.bz-batch-count')
    if (count !== null) count.setText(t('bills.batch.selected', { n: this.selected.size }))
    const apply = bar.querySelector<HTMLButtonElement>('.bz-batch-apply')
    if (apply !== null) apply.disabled = this.selected.size === 0
  }

  /** 批量操作条：勾了几笔、挪到哪个分类 / 改哪个付款方式 */
  private renderBatchOps(page: HTMLElement, periodEntries: Entry[]): void {
    if (!this.selectMode) return

    const rows = this.currentUnits(periodEntries).flatMap((unit) =>
      // 已挂到支出下的退款跟着父行走，不单独进批量选择
      unit.kind === 'expense' ? [unit.expense] : unitEntries(unit),
    )
    const byId = new Map(rows.map((entry) => [entry.id, entry]))
    const bar = page.createDiv({ cls: 'bz-batch-ops' })
    const count = bar.createSpan({ cls: 'bz-batch-count', text: t('bills.batch.selected', { n: this.selected.size }) })

    // 批量改分类：半屏选择器；选二级时一级 + 二级一起写入，保持多笔同改的语义
    let pickedBatch: PickedCategory = { categoryId: '' }
    const batchTrigger = bar.createEl('button', {
      cls: 'bz-input bz-batch-cat bz-cat-trigger',
      type: 'button',
    })
    const paintBatchCategory = (): void => {
      batchTrigger.setText(
        categoryLabelOf(
          this.plugin.allCategories(),
          pickedBatch.categoryId,
          pickedBatch.subCategoryId,
        ) ?? t('bills.batch.recategorise'),
      )
    }
    paintBatchCategory()
    batchTrigger.addEventListener('click', () => {
      new CategoryPickerModal(this.app, {
        categories: this.plugin.allCategories().filter((category) => !category.hidden),
        value: pickedBatch.categoryId === '' ? undefined : pickedBatch,
        onPick: (pick) => {
          if (pick === null) return
          pickedBatch = pick
          paintBatchCategory()
        },
      }).open()
    })

    // 批量改付款方式：只列启用项；和分类二选一或同时改，共用「应用到选中」
    const batchPaySelect = bar.createEl('select', { cls: 'bz-input bz-batch-pm' })
    const nonePay = batchPaySelect.createEl('option', { text: t('bills.batch.payMethod') })
    nonePay.value = ''
    for (const name of enabledPaymentMethodNames(this.plugin.settings.paymentMethods)) {
      const option = batchPaySelect.createEl('option', { text: name })
      option.value = name
    }

    button(bar, {
      label: t('bills.batch.selectAll'),
      size: 'sm',
      variant: 'quiet',
      onClick: () => {
        for (const entry of rows) this.selected.add(entry.id)
        count.setText(t('bills.batch.selected', { n: this.selected.size }))
        void this.render()
      },
    })

    button(bar, {
      label: t('bills.batch.apply'),
      cls: 'bz-batch-apply',
      size: 'sm',
      variant: 'ink',
      disabled: this.selected.size === 0,
      onClick: () => {
        const categoryPart = categoryPatch(pickedBatch)
        const payMethod = batchPaySelect.value.trim()
        if (categoryPart === null && payMethod === '') {
          new Notice(t('bills.batch.noTarget'))
          return
        }

        const patches: { id: string; patch: Partial<Entry> }[] = []
        const accounts = new Map<string, Account>()
        for (const id of this.selected) {
          const entry = byId.get(id)
          if (entry === undefined) continue
          const patch: Partial<Entry> = {}
          if (categoryPart !== null) {
            patch.categoryId = categoryPart.categoryId
            if (categoryPart.subCategoryId !== undefined) {
              patch.subCategoryId = categoryPart.subCategoryId
            }
          }
          if (payMethod !== '') {
            const resolved = resolveAccount(payMethod, entry.sourceRef.source)
            patch.payMethod = payMethod
            patch.fromAccountId = resolved.id
            patch.accountOrigin = resolved.origin === 'fallback' ? 'fallback' : 'rule'
            if (resolved.id !== 'acct_external') {
              const { origin: _origin, ...account } = resolved
              accounts.set(account.id, account)
            }
          }
          patches.push({ id, patch })
        }

        void (async () => {
          // 批量改分类 / 付款方式：按分片合并写，逐条 updateEntry 会把同一个月重写 N 次
          for (const account of accounts.values()) await this.plugin.repo.putAccount(account)
          await this.plugin.repo.updateEntries(patches)
          this.refundCache.invalidate()
          const n = patches.length
          if (categoryPart !== null && payMethod === '') {
            const renamed =
              categoryLabelOf(
                this.plugin.allCategories(),
                categoryPart.categoryId,
                categoryPart.subCategoryId,
              ) ?? ''
            new Notice(t('bills.batch.renamed', { n, name: renamed }))
          } else if (payMethod !== '' && categoryPart === null) {
            new Notice(t('bills.batch.renamed', { n, name: payMethod }))
          } else {
            new Notice(t('bills.batch.updated', { n }))
          }
          this.selected.clear()
          this.selectMode = false
          await this.render()
          void this.plugin.refreshViews()
        })()
      },
    })
  }

  /**
   * 月报：把最近一个月写成一篇可读的 Markdown 笔记。
   *
   * 和「导出」不同：导出是给机器/备份的固定格式，月报是给人翻的——
   * 收支、分类、商户、异常，一屏能看完。
   */
  private async exportReport(): Promise<void> {
    const all = await this.plugin.repo.listEntries()
    if (all.length === 0) {
      new Notice(t('bills.notice.noReport'))
      return
    }

    const month = [...all].sort((a, b) => b.date.localeCompare(a.date))[0]?.date.slice(0, 7)
    if (month === undefined) return

    const categoryNameMap: Record<string, string> = {}
    for (const category of this.plugin.allCategories()) {
      categoryNameMap[category.id] = category.name
    }

    try {
      const markdown = toMonthlyReport(all, month, { categoryNameMap, detailLimit: 200 })
      /* 路径固定用中文「账单」：这是数据目录约定，不跟界面语言走。
         换成 Bills 会让英文用户和老用户看到两套目录（见 core/export/markdown 的同一条注释）。 */
      const folder = '账单/报告'
      if (!(await this.app.vault.adapter.exists('账单'))) {
        await this.app.vault.adapter.mkdir('账单')
      }
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder)
      }
      const path = `${folder}/${month}.md`
      await this.app.vault.adapter.write(path, markdown)
      new Notice(t('bills.notice.reportWritten', { path }))
    } catch (error) {
      new Notice(t('bills.notice.reportFail2', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }

  private async exportAll(scope: ExportScope): Promise<void> {
    const all = await this.plugin.repo.listEntries()

    // 当前视图：期间、搜索、收支方向、分类筛选全部生效；全库备份则绕过这些，
    // 把所有期间的条目都带上。两个入口在菜单上分别标了各自的笔数。
    const range = rangeOf(this.dim, this.anchor)
    const periodEntries = all.filter(
      (entry) => entry.date >= range.from && entry.date <= range.to,
    )
    const view = this.currentUnits(periodEntries).flatMap(unitEntries)
    const scoped = entriesForExport(all, view, scope)

    if (scoped.length === 0) {
      new Notice(t('bills.notice.noExport'))
      return
    }
    try {
      const categoryNameMap: Record<string, string> = {}
      for (const category of this.plugin.allCategories()) categoryNameMap[category.id] = category.name
      // 账户名要从库里读：只映射 external 会让导出文件里出现 acct_wechat_wallet
      // 这类内部 ID，用户拿到 md / csv 根本看不懂
      const accountNameMap: Record<string, string> = { external: t('settings.account.kind.external') }
      for (const account of await this.plugin.repo.listAccounts()) {
        /* 内置账户（微信零钱等）的 name 是入库时的中文原名，导出按当前界面语言取 */
        accountNameMap[account.id] = accountDisplayName(account)
      }

      const files = new Map<string, string>()
      if (this.plugin.settings.defaultExportFormat === 'markdown') {
        const markdown = toMarkdown(scoped, {
          monthFiles: true,
          includeSummary: true,
          categoryNameMap,
          accountNameMap,
        })
        for (const [path, content] of markdown) files.set(path, content)
      } else if (this.plugin.settings.defaultExportFormat === 'json') {
        files.set(
          '账单/export.json',
          toJson(scoped, {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            appVersion: this.plugin.manifest.version,
            scope,
          }),
        )
      } else {
        files.set('账单/export.csv', toCsv(scoped, { categoryNameMap, accountNameMap }))
      }

      for (const [path, content] of files) {
        const folder = path.slice(0, path.lastIndexOf('/'))
        if (folder && !(await this.app.vault.adapter.exists(folder))) {
          await this.app.vault.adapter.mkdir(folder)
        }
        await this.app.vault.adapter.write(path, content)
      }

      new Notice(t('bills.notice.exported2', { n: scoped.length, files: files.size, folder: '账单' }))
    } catch (error) {
      new Notice(t('bills.notice.exportFail2', { reason: error instanceof Error ? error.message : String(error) }))
    }
  }
}
