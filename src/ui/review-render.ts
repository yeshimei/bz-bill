/**
 * 审核页的三段布局渲染。
 *
 * 结构照 `prototype/review-mobile-v5`：顶部固定、中间唯一滚动、底栏固定。
 * 这个文件只画 DOM，不持有状态——所有数据由 `review-view.ts` 算好递进来，
 * 所有动作通过 handlers 回调出去。
 *
 * 为什么不用 `innerHTML`：插件运行在有用户数据的 Obsidian 里，商户名和
 * 备注都是外部文本，拼字符串迟早会撞上 `<` 或者 `&`。全部走 DOM API。
 */

import type { ReviewTier } from '../core/model/types'
import type { PaneGroup, PaneKey } from '../core/review/pane-groups'
import { t, type MsgKey } from '../i18n/strings'
import { icon } from './kit'
import type { ReviewLineModel } from './review-model'

export type ReviewMenuAction =
  | 'aiReview'
  | 'failed'
  | 'changes'
  | 'screenshot'
  | 'manual'
  | 'importMore'
  | 'abandon'

/** 下拉里的一项分类 */
export interface CategoryOption {
  id: string
  label: string
}

export interface ReviewCounts {
  yellow: number
  orange: number
  green: number
  red: number
}

export interface ReviewSearchResult {
  total: number
  inPane: number
}

export interface ReviewRenderContext {
  title: string
  sub: string
  counts: ReviewCounts
  /** 当前看的档；红档也会出现在这里 */
  pane: PaneKey | 'red'
  query: string
  /** 当前档的卡片，已经按笔数排好 */
  groups: PaneGroup[]
  /** 抽一行明细；拿不到返回 null（交易被删掉了） */
  lineOf: (txnId: string) => ReviewLineModel | null
  /** 这张卡展开了几笔；0 表示收起 */
  shownOf: (groupKey: string) => number
  /** 分类下拉的选项 */
  categories: CategoryOption[]
  /** 搜索命中的交易 id；null 表示没在搜索 */
  hitIds: ReadonlySet<string> | null
  search: ReviewSearchResult | null
  /** 黄档 AI 栏的一句话；null 用默认提示 */
  aiHint: string | null
  /** AI 正在跑时的进度 */
  aiRunning: { done: number; total: number } | null
  total: number
  done: number
  /** 两档都清完了 */
  ready: boolean
  /** 失败行数量，决定菜单里那一项显不显示 */
  failedRows: number
  changes: number
  /** 菜单是否展开（重绘时保留） */
  menuOpen: boolean
  /** 这一批一笔都没有可录入的 */
  nothingToAdd: boolean
  /** 配额横幅、多批切换条这类「偶尔出现」的东西，挂在顶部下沿 */
  renderExtras?: (host: HTMLElement) => void
}

export interface ReviewHandlers {
  onPane(pane: PaneKey | 'red'): void
  onQuery(value: string): void
  onClearSearch(): void
  onExpand(groupKey: string): void
  onMoreLines(groupKey: string): void
  onToss(txnId: string): void
  onEdit(txnId: string, ownerName: string): void
  onGroupCategory(groupKey: string, categoryId: string): void
  onConfirmGroup(groupKey: string): void
  onGroupDrop(groupKey: string): void
  onGroupKeep(groupKey: string): void
  onBulkYellow(): void
  onBulkDropAll(): void
  onBulkKeepAll(): void
  onSubmit(): void
  onMenu(action: ReviewMenuAction): void
  onToggleMenu(): void
  onAiMerchant(): void
  onAbandon(): void
  onLinkRefund(txnId: string, anchor: HTMLElement): void
}

/** 每页一次画多少行；组里几百笔时不一次建完 DOM */
export const PAGE_SIZE = 20

const PANE_TITLE: Record<string, MsgKey> = {
  yellow: 'revi.rv.pane.yellow.title',
  orange: 'revi.rv.pane.orange.title',
  green: 'revi.rv.pane.green.title',
  red: 'revi.rv.pane.red.title',
}

const PANE_SUB: Record<string, MsgKey> = {
  yellow: 'revi.rv.pane.yellow.sub',
  orange: 'revi.rv.pane.orange.sub',
  green: 'revi.rv.pane.green.sub',
  red: 'revi.rv.pane.red.sub',
}

const PANE_MARK: Record<string, { text: string; cls: string }> = {
  yellow: { text: '?', cls: '' },
  orange: { text: '!', cls: 'is-info' },
  green: { text: '✓', cls: 'is-ok' },
  red: { text: '×', cls: '' },
}

const DROP_NAME: Record<string, MsgKey> = {
  transfer: 'revi.rv.orange.name.transfer',
  refunded: 'revi.rv.orange.name.refunded',
  wealth: 'revi.rv.orange.name.wealth',
  card_repay: 'revi.rv.orange.name.card_repay',
  closed: 'revi.rv.orange.name.closed',
  coupon: 'revi.rv.orange.name.coupon',
  duplicate: 'revi.rv.orange.name.duplicate',
  invalid: 'revi.rv.orange.name.invalid',
  reversal: 'revi.rv.orange.name.reversal',
  self_transfer: 'revi.rv.orange.name.self_transfer',
}

/** 橙档卡片的标题：删除理由说人话，不说枚举名 */
export function dropGroupName(reason: string | undefined): string {
  const key = reason === undefined ? undefined : DROP_NAME[reason]
  return key === undefined ? t('revi.rv.orange.name.other') : t(key)
}

function money(cents: number): string {
  return (Math.abs(cents) / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function sumLabelKey(kind: string): MsgKey {
  if (kind === 'refund') return 'revi.rv.sum.refund'
  if (kind === 'in') return 'revi.rv.sum.in'
  return 'revi.rv.sum.out'
}

function sumTone(kind: string): string {
  if (kind === 'refund') return 'is-refund'
  return ''
}

function renderSums(host: HTMLElement, group: PaneGroup): void {
  if (group.sums.length === 0) return
  const strip = host.createDiv({ cls: 'bz-rv-card-sums' })
  for (const sum of group.sums) {
    const chip = strip.createSpan({ cls: `bz-rv-sum ${sumTone(sum.kind)}`.trim() })
    chip.setText(
      t('revi.rv.sum.chip', {
        label: t(sumLabelKey(sum.kind)),
        n: sum.count,
        amount: money(sum.cents),
      }),
    )
  }
}

function renderMenu(top: HTMLElement, ctx: ReviewRenderContext, handlers: ReviewHandlers): void {
  const menu = top.createDiv({ cls: 'bz-rv-menu' })
  if (!ctx.menuOpen) menu.hidden = true

  const item = (label: string, action: ReviewMenuAction, danger = false): void => {
    const row = menu.createDiv({
      cls: danger ? 'bz-rv-menu-item is-danger' : 'bz-rv-menu-item',
    })
    row.setText(label)
    row.addEventListener('click', (event) => {
      event.stopPropagation()
      handlers.onMenu(action)
    })
  }

  item(t('revi.rv.menu.aiReview'), 'aiReview')
  item(t('revi.rv.menu.failed', { n: ctx.failedRows }), 'failed')
  item(t('revi.rv.menu.changes', { n: ctx.changes }), 'changes')
  menu.createDiv({ cls: 'bz-rv-menu-sep' })
  item(t('revi.rv.menu.screenshot'), 'screenshot')
  item(t('revi.rv.menu.manual'), 'manual')
  item(t('revi.rv.menu.importMore'), 'importMore')
  menu.createDiv({ cls: 'bz-rv-menu-sep' })
  item(t('revi.rv.menu.abandon'), 'abandon', true)
}

function renderTop(top: HTMLElement, ctx: ReviewRenderContext, handlers: ReviewHandlers): void {
  const titleRow = top.createDiv({ cls: 'bz-rv-title-row' })
  titleRow.createSpan({ cls: 'bz-rv-title', text: ctx.title })
  titleRow.createSpan({ cls: 'bz-rv-sub', text: ctx.sub })

  const more = titleRow.createEl('button', {
    cls: 'bz-rv-more',
    type: 'button',
    text: '⋯',
  })
  more.setAttribute('aria-label', t('revi.rv.menu.more'))
  more.addEventListener('click', (event) => {
    event.stopPropagation()
    handlers.onToggleMenu()
  })

  renderMenu(top, ctx, handlers)

  const search = top.createEl('label', { cls: 'bz-rv-search' })
  const searchIcon = search.createSpan({ cls: 'bz-rv-search-icon' })
  icon(searchIcon, 'search')

  const input = search.createEl('input', { type: 'search' })
  input.placeholder = t('revi.rv.search.placeholder')
  input.value = ctx.query
  input.setAttribute('autocomplete', 'off')
  input.addEventListener('input', () => handlers.onQuery(input.value))

  if (ctx.query !== '') {
    const clear = search.createEl('button', {
      cls: 'bz-rv-search-clear',
      type: 'button',
      text: '×',
    })
    clear.addEventListener('click', (event) => {
      event.preventDefault()
      handlers.onClearSearch()
    })
  }

  const tabs = top.createDiv({ cls: 'bz-rv-tabs' })
  const entries: { key: PaneKey | 'red'; label: string; count: number }[] = [
    { key: 'yellow', label: t('revi.rv.tab.yellow'), count: ctx.counts.yellow },
    { key: 'orange', label: t('revi.rv.tab.orange'), count: ctx.counts.orange },
    { key: 'green', label: t('revi.rv.tab.green'), count: ctx.counts.green },
  ]
  // 红档只有真出冲突才占位置：常态是 0 笔，多一个永久空标签只是噪音
  if (ctx.counts.red > 0) {
    entries.unshift({ key: 'red', label: t('revi.rv.tab.red'), count: ctx.counts.red })
  }

  for (const entry of entries) {
    const tab = tabs.createEl('button', { cls: 'bz-rv-tab', type: 'button' })
    tab.setAttribute('role', 'tab')
    if (entry.key === ctx.pane) tab.addClass('is-on')
    // 清完的档数字变绿，但标签还能点回去看
    if (entry.key !== 'green' && entry.count === 0) tab.addClass('is-clear')
    tab.createEl('b', { text: String(entry.count) })
    tab.createSpan({ text: entry.label })
    tab.addEventListener('click', () => handlers.onPane(entry.key))
  }

  if (ctx.renderExtras !== undefined) ctx.renderExtras(top)
}

function renderLine(
  host: HTMLElement,
  line: ReviewLineModel,
  ownerName: string,
  tossable: boolean,
  handlers: ReviewHandlers,
): void {
  const row = host.createDiv({ cls: 'bz-rv-lrow' })

  const button = row.createEl('button', { cls: 'bz-rv-line', type: 'button' })
  button.createSpan({ cls: 'bz-rv-line-time', text: line.dateText })

  const main = button.createSpan({ cls: 'bz-rv-line-main' })
  const titleCls = ['bz-rv-line-title']
  if (line.isWarn) titleCls.push('is-warn')
  main.createSpan({ cls: titleCls.join(' '), text: line.title })
  const subRow = main.createSpan({ cls: 'bz-rv-line-sub-row' })
  subRow.createSpan({ cls: 'bz-rv-line-sub', text: line.sub })
  // 退款行可以手动指定挂到哪一笔支出；自动配对配不上时靠它
  if (line.refundLink !== undefined) {
    const link = subRow.createEl('button', {
      cls: 'bz-rv-line-link',
      type: 'button',
      text: line.refundLink,
    })
    link.addEventListener('click', (event) => {
      event.stopPropagation()
      handlers.onLinkRefund(line.txnId, link)
    })
  }

  const amountCls = line.isIncome ? 'bz-rv-line-amount is-in' : 'bz-rv-line-amount'
  button.createSpan({ cls: amountCls, text: line.amountText })
  button.createSpan({ cls: 'bz-rv-line-chev', text: '›' })

  button.addEventListener('click', () => handlers.onEdit(line.txnId, ownerName))

  if (!tossable) return

  const keep = line.action === 'accept'
  const toss = row.createEl('button', {
    cls: keep ? 'bz-rv-toss is-keep' : 'bz-rv-toss',
    type: 'button',
    text: keep ? t('revi.rv.toss.keep') : t('revi.rv.toss.drop'),
  })
  toss.setAttribute('title', t('revi.rv.toss.tip'))
  toss.addEventListener('click', (event) => {
    event.stopPropagation()
    handlers.onToss(line.txnId)
  })
}

function renderGroupOps(
  card: HTMLElement,
  group: PaneGroup,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  const pane = ctx.pane
  if (pane === 'yellow') {
    const ops = card.createDiv({ cls: 'bz-rv-card-ops' })

    const select = ops.createEl('select', { cls: 'bz-pill is-cat' })
    select.setAttribute('aria-label', t('revi.rv.edit.category'))
    const blank = select.createEl('option', { text: t('revi.rv.edit.category') })
    blank.value = ''
    for (const category of ctx.categories) {
      const option = select.createEl('option', { text: category.label })
      option.value = category.id
    }
    select.value = group.categoryId ?? ''
    select.addEventListener('change', () => {
      if (select.value !== '') handlers.onGroupCategory(group.key, select.value)
    })

    const confirm = ops.createEl('button', { cls: 'bz-btn', type: 'button' })
    confirm.setText(
      group.confirmed
        ? t('revi.rv.card.confirmed', { n: group.count })
        : t('revi.rv.card.confirm', { n: group.count }),
    )
    if (group.confirmed) confirm.addClass('is-done')
    confirm.addEventListener('click', () => handlers.onConfirmGroup(group.key))
    return
  }

  if (pane === 'orange') {
    const ops = card.createDiv({ cls: 'bz-rv-card-ops' })
    const drop = ops.createEl('button', {
      cls: 'bz-btn',
      type: 'button',
      text: t('revi.rv.card.dropAll', { n: group.count }),
    })
    drop.addEventListener('click', () => handlers.onGroupDrop(group.key))

    const keep = ops.createEl('button', {
      cls: 'bz-btn',
      type: 'button',
      text: t('revi.rv.card.keepAll'),
    })
    keep.addEventListener('click', () => handlers.onGroupKeep(group.key))

    const tally = card.createDiv({ cls: 'bz-rv-card-tally' })
    tally.setText(t('revi.rv.card.tally', { drop: group.dropCount, keep: group.keepCount }))
  }
}

function renderCard(
  host: HTMLElement,
  group: PaneGroup,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  const classes = ['bz-rv-card']
  if (group.risky) classes.push('is-risky')
  if (group.confirmed) classes.push('is-done')
  const card = host.createDiv({ cls: classes.join(' ') })

  const head = card.createDiv({ cls: 'bz-rv-card-head' })
  const ownerName =
    ctx.pane === 'orange' ? dropGroupName(group.dropReason) : group.name
  head.createSpan({ cls: 'bz-rv-card-name', text: ownerName })
  head.createSpan({ cls: 'bz-rv-card-when', text: t('revi.rv.card.when', { n: group.count }) })

  renderSums(card, group)

  if (group.risky) {
    card.createDiv({ cls: 'bz-rv-card-warn', text: t('revi.rv.orange.warn.refunded') })
  }

  renderGroupOps(card, group, ctx, handlers)

  const searching = ctx.hitIds !== null
  // 搜索时强制展开：用户搜一个词就是想看见那几笔，
  // 卡片还收着等于告诉他「有 3 笔命中，但你得自己点开找」。
  const shown = searching ? group.count : ctx.shownOf(group.key)

  if (!searching) {
    const expand = card.createEl('button', { cls: 'bz-rv-expand', type: 'button' })
    expand.setText(
      shown > 0 ? t('revi.rv.card.collapse') : t('revi.rv.card.expand', { n: group.count }),
    )
    expand.addEventListener('click', () => handlers.onExpand(group.key))
  }

  if (shown === 0) return

  const lines = card.createDiv({ cls: 'bz-rv-lines' })
  const visible = searching
    ? group.txnIds.filter((txnId) => ctx.hitIds?.has(txnId) === true)
    : group.txnIds

  const limit = searching ? visible.length : Math.min(shown, visible.length)
  for (const txnId of visible.slice(0, limit)) {
    const line = ctx.lineOf(txnId)
    if (line === null) continue
    renderLine(lines, line, ownerName, ctx.pane === 'orange', handlers)
  }

  if (searching) {
    lines.createDiv({
      cls: 'bz-rv-lines-foot',
      text: t('revi.rv.card.hit', { n: visible.length, m: group.count }),
    })
    return
  }

  const rest = visible.length - limit
  if (rest > 0) {
    const more = lines.createEl('button', { cls: 'bz-rv-more-lines', type: 'button' })
    more.setText(t('revi.rv.card.more', { n: Math.min(PAGE_SIZE, rest), m: rest }))
    more.addEventListener('click', () => handlers.onMoreLines(group.key))
  } else {
    lines.createDiv({
      cls: 'bz-rv-lines-foot',
      text: t('revi.rv.card.allShown', { n: visible.length }),
    })
  }
}

function renderBulk(
  head: HTMLElement,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  // 搜索时批量按钮必须收：用户搜到一笔点「确认本组」，
  // 会把整组几十笔没搜到的账一起确认掉。
  if (ctx.query !== '') return

  if (ctx.pane === 'yellow') {
    const pending = ctx.counts.yellow
    const bulk = head.createEl('button', {
      cls: 'bz-btn bz-btn-ink bz-rv-pane-bulk',
      type: 'button',
      text: t('revi.rv.bulk.yellow', { n: pending }),
    })
    bulk.addEventListener('click', () => handlers.onBulkYellow())
    return
  }

  if (ctx.pane !== 'orange') return

  const pair = head.createDiv({ cls: 'bz-rv-bulk-pair' })

  const drop = pair.createEl('button', {
    cls: 'bz-btn bz-btn-ink bz-rv-pane-bulk',
    type: 'button',
    text: t('revi.rv.bulk.orangeDrop', { n: ctx.counts.orange }),
  })
  drop.addEventListener('click', () => handlers.onBulkDropAll())

  const keep = pair.createEl('button', {
    cls: 'bz-btn bz-rv-pane-bulk',
    type: 'button',
    text: t('revi.rv.bulk.orangeKeep'),
  })
  keep.addEventListener('click', () => handlers.onBulkKeepAll())
}

function renderAiBar(head: HTMLElement, ctx: ReviewRenderContext, handlers: ReviewHandlers): void {
  if (ctx.pane !== 'yellow') return

  const bar = head.createDiv({ cls: 'bz-rv-ai' })
  const run = bar.createEl('button', { cls: 'bz-rv-ai-btn', type: 'button' })
  run.setText(ctx.aiRunning === null ? t('revi.rv.ai.run') : t('revi.rv.ai.running', {
    done: ctx.aiRunning.done,
    total: ctx.aiRunning.total,
  }))
  if (ctx.aiRunning !== null) run.disabled = true
  run.addEventListener('click', () => handlers.onAiMerchant())

  const hint =
    ctx.aiRunning !== null
      ? t('revi.rv.ai.running', { done: ctx.aiRunning.done, total: ctx.aiRunning.total })
      : ctx.aiHint ?? t('revi.rv.ai.hint', { n: ctx.groups.length })
  bar.createSpan({ cls: 'bz-rv-ai-hint', text: hint })
}

function renderPaneBody(
  body: HTMLElement,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  if (ctx.query !== '') body.addClass('bz-rv-searching')

  const head = body.createDiv({ cls: 'bz-rv-pane-head' })
  const titleRow = head.createDiv({ cls: 'bz-rv-pane-title' })
  const mark = PANE_MARK[ctx.pane] ?? { text: '?', cls: '' }
  titleRow.createSpan({ cls: `bz-rv-pane-mark ${mark.cls}`.trim(), text: mark.text })

  const totalNow = ctx.counts[ctx.pane === 'red' ? 'red' : ctx.pane]
  const cleared =
    ctx.pane !== 'green' && ctx.pane !== 'red' && totalNow === 0
  const titleKey = PANE_TITLE[ctx.pane] ?? 'revi.rv.pane.yellow.title'
  const headText = t('revi.rv.pane.head', {
    title: t(titleKey),
    n: cleared ? 0 : totalNow,
  })
  titleRow.createSpan({
    text: cleared ? `${headText} ${t('revi.rv.pane.allConfirmed')}` : headText,
  })

  head.createDiv({ cls: 'bz-rv-pane-sub', text: t(PANE_SUB[ctx.pane] ?? 'revi.rv.pane.yellow.sub') })

  renderAiBar(head, ctx, handlers)
  renderBulk(head, ctx, handlers)

  if (ctx.search !== null) {
    const result = body.createDiv({ cls: 'bz-rv-result' })
    result.setText(
      ctx.search.total === 0
        ? t('revi.rv.search.none', { q: ctx.query })
        : ctx.search.inPane === ctx.search.total
          ? t('revi.rv.search.hit', { n: ctx.search.total })
          : t('revi.rv.search.hitPane', { n: ctx.search.total, m: ctx.search.inPane }),
    )
  }

  if (ctx.groups.length === 0) {
    body.createDiv({
      cls: 'bz-rv-empty',
      text:
        ctx.query === ''
          ? ctx.nothingToAdd
            ? t('revi.empty.nothing.title', { n: ctx.total })
            : t('revi.rv.pane.empty')
          : t('revi.rv.search.empty', { q: ctx.query }),
    })
    return
  }

  for (const group of ctx.groups) {
    renderCard(body, group, ctx, handlers)
  }
}

function renderBottom(
  bottom: HTMLElement,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  const bar = bottom.createDiv({ cls: 'bz-rv-bottom-bar' })
  const fill = bar.createEl('i')
  const ratio = ctx.total === 0 ? 0 : Math.min(1, ctx.done / ctx.total)
  fill.setCssProps({ width: `${Math.round(ratio * 100)}%` })

  const row = bottom.createDiv({ cls: 'bz-rv-bottom-row' })
  const text = row.createDiv({ cls: 'bz-rv-bottom-text' })
  if (ctx.ready) {
    text.setText(t('revi.rv.foot.done', { n: ctx.total }))
  } else {
    text.setText(
      t('revi.rv.foot.progress', {
        done: ctx.done,
        total: ctx.total,
        yellow: ctx.counts.yellow,
        orange: ctx.counts.orange,
      }),
    )
  }

  const submit = row.createEl('button', {
    cls: 'bz-btn bz-btn-accent bz-rv-submit',
    type: 'button',
    text: t('revi.rv.submit'),
  })
  submit.disabled = !ctx.ready
  submit.addEventListener('click', () => handlers.onSubmit())
}

/**
 * 画整页。
 *
 * 每次状态变化都整页重画：三档只有一档在 DOM 里，行数上限也由分页兜住，
 * 重画的代价远小于维护一套增量更新。搜索框重建后光标在末尾，
 * 正好是用户接着打字的那个位置。
 */
export function renderReview(
  root: HTMLElement,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  const shell = root.createDiv({ cls: 'bz-rv' })

  const top = shell.createDiv({ cls: 'bz-rv-top' })
  renderTop(top, ctx, handlers)

  const scroll = shell.createDiv({ cls: 'bz-rv-scroll' })
  renderPaneBody(scroll, ctx, handlers)

  const bottom = shell.createDiv({ cls: 'bz-rv-bottom' })
  renderBottom(bottom, ctx, handlers)
}
