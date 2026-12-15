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

import type { Category } from '../core/model/types'
import type { CandidateView } from '../core/review/candidates'
import type { ConflictPair, ConflictSide } from '../core/review/conflict'
import type {
  TransferCard,
  TransferFlow,
  TransferPlan,
  TransferRow,
} from '../core/review/counterparty'
import { impactOf } from '../core/review/counterparty'
import type { PaneGroup, PaneKey } from '../core/review/pane-groups'
import { t, type MsgKey } from '../i18n/strings'
import { sourceName } from './format'
import { button, icon } from './kit'
import type { ReviewLineModel } from './review-model'

export type ReviewMenuAction =
  | 'aiReview'
  | 'failed'
  | 'changes'
  | 'screenshot'
  | 'manual'
  | 'importMore'
  | 'abandon'

export interface ReviewCounts {
  yellow: number
  orange: number
  green: number
  /** 红档还剩几笔没确认（标签上的数字） */
  red: number
  /** 红档一共几笔：决定红标签在不在，不因确认完就消失 */
  redTotal: number
  /** 每档还剩多少个待办分组（标签上「N 组」的那个数） */
  groups: Record<PaneKey, number>
}

export interface ReviewSearchResult {
  total: number
  inPane: number
}

export interface ReviewRenderContext {
  /** 副标题：来源 + 月份 + 笔数，挂在档内抬头右边，不单独占一行 */
  sub: string
  counts: ReviewCounts
  /** 当前看的档；红档也会出现在这里 */
  pane: PaneKey
  query: string
  /** 当前档的卡片，已经按笔数排好 */
  groups: PaneGroup[]
  /** 抽一行明细；拿不到返回 null（交易被删掉了） */
  lineOf: (txnId: string) => ReviewLineModel | null
  /** 红档：这一笔冲突的两边快照；拿不到返回 null */
  conflictOf: (txnId: string) => ConflictPair | null
  /** 疑似重复的候选；空数组表示没有 */
  candidatesOf: (txnId: string) => CandidateView[]
  /** 整条 decision 的相似分（0..1）。候选只存 entryId，没有逐条分数 */
  similarityOf: (txnId: string) => number
  /** 这张卡展开了几笔；0 表示收起 */
  shownOf: (groupKey: string) => number
  /** 转账卡当前选的流向与开关；没选过就是建议值 */
  transferPlanOf: (groupKey: string) => TransferPlan
  /** 分类选择器的全部分类，保留一级 / 二级父子关系 */
  categories: readonly Category[]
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
  /** 黄 / 橙 / 红三档都清完了：顶部三框高亮提示 */
  allClear: boolean
  /** 失败行数量，决定菜单里那一项显不显示 */
  failedRows: number
  changes: number
  /** 这一批一笔都没有可录入的 */
  nothingToAdd: boolean
  /** 本批里此前已经入库的笔数；0 表示不是重复导入 */
  duplicateCount: number
  /** 配额横幅、多批切换条这类「偶尔出现」的东西，挂在顶部下沿 */
  renderExtras?: (host: HTMLElement) => void
}

export interface ReviewHandlers {
  onPane(pane: PaneKey): void
  onQuery(value: string): void
  onClearSearch(): void
  onExpand(groupKey: string): void
  onMoreLines(groupKey: string): void
  onToss(txnId: string): void
  onEdit(txnId: string, ownerName: string): void
  /** 打开半屏分类选择器，给某一整组换分类 */
  onPickGroupCategory(groupKey: string): void
  onConfirmGroup(groupKey: string): void
  onGroupDrop(groupKey: string): void
  onGroupKeep(groupKey: string): void
  /** 转账卡换流向：支出 / 收入 / 按方向 / 往来 */
  onTransferFlow(groupKey: string, flow: TransferFlow): void
  /** 转账卡开关：只记净额 / 押金本金不计 */
  onTransferToggle(groupKey: string, key: 'net' | 'principal'): void
  /** 确认整张转账卡：按当前口径落账 */
  onConfirmTransfer(groupKey: string): void
  onConflictResolve(txnId: string, choice: 'library' | 'incoming'): void
  onCandidateChoice(txnId: string, choice: 'different' | 'duplicate'): void
  onBulkYellow(): void
  onBulkDropAll(): void
  /** 橙档：每张卡按它的建议口径一次性确认 */
  onBulkSuggest(): void
  onSubmit(): void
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

/** 分类名：优先二级，取不到回一级；都没有返回 undefined（触发器显示占位文案） */
function categoryName(
  categories: readonly Category[],
  categoryId: string | undefined,
  subCategoryId: string | undefined,
): string | undefined {
  if (categoryId === undefined || categoryId === '') return undefined
  const sub = subCategoryId ? categories.find((item) => item.id === subCategoryId) : undefined
  if (sub !== undefined) return sub.name
  return categories.find((item) => item.id === categoryId)?.name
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
  if (group.transfer !== undefined) {
    renderTransferSums(host, group.transfer)
    return
  }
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

/**
 * 转账卡的摘要写「转出 / 转入」，不写「支出 / 收入」。
 *
 * 零钱提现、买理财这些钱没有花掉，标成「支出」会让人以为这一组要进开销。
 * 本金行单独一枚：押金不是当期收支，混进转出里会让金额对不上。
 */
function renderTransferSums(host: HTMLElement, transfer: TransferCard): void {
  const out: TransferRow[] = []
  const inn: TransferRow[] = []
  const principal: TransferRow[] = []
  for (const row of transfer.rows) {
    if (row.principal) principal.push(row)
    else if (row.direction === 'in') inn.push(row)
    else out.push(row)
  }

  const strip = host.createDiv({ cls: 'bz-rv-card-sums' })
  const push = (rows: TransferRow[], label: MsgKey, tone: string): void => {
    if (rows.length === 0) return
    const cents = rows.reduce((sum, row) => sum + row.amountCents, 0)
    const chip = strip.createSpan({ cls: `bz-rv-sum ${tone}`.trim() })
    chip.setText(
      t('revi.rv.sum.chip', { label: t(label), n: rows.length, amount: money(cents) }),
    )
  }
  // 红包与收款码不用「转出 / 转入」：那笔钱是人情往来，说成转账会把性质讲错
  const outLabel: MsgKey =
    transfer.kind === 'redpacket' ? 'revi.rv.transfer.sum.sent' : 'revi.rv.transfer.sum.out'
  const inLabel: MsgKey =
    transfer.kind === 'redpacket' || transfer.kind === 'collect'
      ? 'revi.rv.transfer.sum.got'
      : 'revi.rv.transfer.sum.in'
  push(out, outLabel, '')
  push(inn, inLabel, '')
  push(principal, 'revi.rv.transfer.sum.principal', 'is-refund')
  if (strip.childElementCount === 0) strip.remove()
}

function renderTop(top: HTMLElement, ctx: ReviewRenderContext, handlers: ReviewHandlers): void {
  if (ctx.duplicateCount > 0) {
    const banner = top.createDiv({ cls: 'bz-rv-duplicate' })
    banner.setText(t('revi.duplicate.hint', { n: ctx.duplicateCount }))
  }

  const search = top.createEl('label', { cls: 'bz-rv-search' })
  const searchIcon = search.createSpan({ cls: 'bz-rv-search-icon' })
  icon(searchIcon, 'search')

  const input = search.createEl('input', { type: 'search' })
  input.placeholder = t('revi.rv.search.placeholder')
  input.value = ctx.query
  input.setAttribute('autocomplete', 'off')
  // 中文输入法拼字期间不能重绘：整页重建会把输入框连同输入法状态一起换掉，
  // 上屏前的候选字被打断。拼字期间先跳过，compositionend 后再统一过滤一次。
  let composing = false
  input.addEventListener('compositionstart', () => {
    composing = true
  })
  input.addEventListener('compositionend', () => {
    composing = false
    handlers.onQuery(input.value)
  })
  input.addEventListener('input', () => {
    // 中文输入法拼字期间不重绘：整页重建会把输入框连同输入法状态一起换掉，
    // 上屏前的候选字被打断。拼字期间先跳过，compositionend 后再统一过滤一次。
    // （不读 isComposing：那需要把 Event 断言成 InputEvent，社区目录判多余断言）
    if (composing) return
    handlers.onQuery(input.value)
  })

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
  if (ctx.allClear) tabs.addClass('is-all-clear')
  const entries: { key: PaneKey; label: string; count: number; groups: number }[] = [
    {
      key: 'yellow',
      label: t('revi.rv.tab.yellow'),
      count: ctx.counts.yellow,
      groups: ctx.counts.groups.yellow,
    },
    {
      key: 'orange',
      label: t('revi.rv.tab.orange'),
      count: ctx.counts.orange,
      groups: ctx.counts.groups.orange,
    },
    {
      key: 'green',
      label: t('revi.rv.tab.green'),
      count: ctx.counts.green,
      groups: ctx.counts.groups.green,
    },
  ]
  // 红档只有真出冲突才占位置：常态是 0 笔，多一个永久空标签只是噪音。
  // 用 total 判断：确认完最后一张卡时标签不能当场消失，否则用户还停在红档
  // 却找不到入口，卡片却在下面画着。
  if (ctx.counts.redTotal > 0) {
    entries.unshift({
      key: 'red',
      label: t('revi.rv.tab.red'),
      count: ctx.counts.red,
      groups: ctx.counts.groups.red,
    })
  }

  for (const entry of entries) {
    const tab = tabs.createEl('button', { cls: 'bz-rv-tab', type: 'button' })
    tab.setAttribute('role', 'tab')
    if (entry.key === ctx.pane) tab.addClass('is-on')
    // 清完的档数字变绿，但标签还能点回去看
    if (entry.key !== 'green' && entry.count === 0) tab.addClass('is-clear')
    tab.createEl('b', { text: String(entry.count) })
    tab.createSpan({ text: t('revi.rv.tab.meta', { label: entry.label, n: entry.groups }) })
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
  if (line.categoryChanged) {
    subRow.createSpan({ cls: 'bz-rv-line-tag is-warn', text: t('bills.category.deviated') })
  }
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
  const chev = button.createSpan({ cls: 'bz-rv-line-chev' })
  icon(chev, 'chevron-right')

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

/** 冲突的一边：日期 · 金额 · 方向 · 商户 */
function conflictSideText(side: ConflictSide): string {
  const dir = t(side.direction === 'in' ? 'revi.rv.red.in' : 'revi.rv.red.out')
  const merchant =
    side.merchant.trim() !== '' ? side.merchant : t('revi.rv.card.unrecognized')
  return t('revi.rv.red.side', {
    date: side.date,
    amount: money(side.amountCents),
    dir,
    merchant,
    order: side.externalId === null || side.externalId === '' ? '—' : side.externalId,
  })
}

/**
 * 红档的一笔：上面是「这次这条」的明细行，下面并排「库里那条 / 这次这条」，
 * 再给两个动作。两个动作都必须置 confirmed，否则 gate 会一直拦着这一批。
 */
function renderConflictLine(
  host: HTMLElement,
  line: ReviewLineModel,
  pair: ConflictPair | null,
  handlers: ReviewHandlers,
): void {
  renderLine(host, line, '', false, handlers)

  const box = host.createDiv({ cls: 'bz-rv-conflict' })
  if (pair !== null) {
    box.createDiv({
      cls: 'bz-rv-conflict-kind',
      text: t(
        pair.kind === 'direction_changed'
          ? 'revi.rv.red.kindDirection'
          : 'revi.rv.red.kindAmount',
      ),
    })
    for (const [label, side] of [
      ['revi.rv.red.library', pair.library],
      ['revi.rv.red.incoming', pair.incoming],
    ] as const) {
      const row = box.createDiv({ cls: 'bz-rv-conflict-side' })
      row.createSpan({ cls: 'bz-rv-conflict-tag', text: t(label) })
      row.createSpan({ cls: 'bz-rv-conflict-text', text: conflictSideText(side) })
    }
  } else {
    box.createDiv({ cls: 'bz-rv-conflict-missing', text: t('revi.rv.red.missing') })
  }

  const chosen =
    line.state === 'confirmed' ? (line.action === 'drop' ? 'library' : 'incoming') : null
  if (chosen !== null) {
    box.addClass(chosen === 'library' ? 'is-library' : 'is-incoming')
  }

  const ops = box.createDiv({ cls: 'bz-rv-conflict-ops' })
  button(ops, {
    label: t('revi.rv.red.useLibrary'),
    size: 'sm',
    onClick: () => handlers.onConflictResolve(line.txnId, 'library'),
  })
  button(ops, {
    label: t('revi.rv.red.useIncoming'),
    size: 'sm',
    variant: 'ink',
    onClick: () => handlers.onConflictResolve(line.txnId, 'incoming'),
  })
  if (chosen !== null) {
    ops.createSpan({
      cls: 'bz-rv-conflict-chosen',
      text: t(
        chosen === 'library'
          ? 'revi.rv.red.chosenLibrary'
          : 'revi.rv.red.chosenIncoming',
      ),
    })
  }
}

function renderGroupOps(
  card: HTMLElement,
  group: PaneGroup,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  // 个人往来卡先走自己的那一套：三个流向 + 两个开关 + 影响预览
  if (group.transfer !== undefined) {
    renderTransferOps(card, group, group.transfer, ctx, handlers)
    return
  }

  const pane = ctx.pane
  if (pane === 'yellow') {
    const ops = card.createDiv({ cls: 'bz-rv-card-ops' })

    const trigger = ops.createEl('button', { cls: 'bz-pill is-cat', type: 'button' })
    trigger.setAttribute('aria-label', t('revi.rv.edit.category'))
    trigger.setText(
      categoryName(ctx.categories, group.categoryId, group.subCategoryId) ??
        t('revi.rv.edit.category'),
    )
    icon(trigger, 'chevron-down')
    trigger.addEventListener('click', () => {
      handlers.onPickGroupCategory(group.key)
    })

    const confirm = ops.createEl('button', { cls: 'bz-btn', type: 'button' })
    confirm.setText(
      group.confirmed
        ? t('revi.rv.card.confirmed', { n: group.count })
        : t('revi.rv.card.confirm', { n: group.pending }),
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
      // 只报还没确认的笔数：已确认「留」的行不能被「都删」再盖回去
      text: t('revi.rv.card.dropAll', { n: group.pending }),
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

const FLOW_LABEL: Record<TransferFlow, MsgKey> = {
  expense: 'revi.rv.transfer.flow.expense',
  income: 'revi.rv.transfer.flow.income',
  both: 'revi.rv.transfer.flow.both',
  transfer: 'revi.rv.transfer.flow.transfer',
}

/** 转账卡卡头：账户与长尾没有对方名，用固定标题 */
function transferCardName(card: TransferCard): string {
  if (card.kind === 'account') return t('revi.rv.transfer.name.account')
  if (card.kind === 'redpacket') return t('revi.rv.transfer.name.redpacket')
  if (card.kind === 'collect') return t('revi.rv.transfer.name.collect')
  if (card.kind === 'longtail') return t('revi.rv.transfer.name.longtail')
  return card.name !== '' ? card.name : t('revi.rv.card.unrecognized')
}

/**
 * 一句话说清「为什么建议这么算」。文案只解释，不替用户做决定。
 *
 * 单边的组不能说「建议只记净额」：净额是两边的差额，一边没有钱就没有净额可言。
 */
function transferAdvice(card: TransferCard): string {
  const bothWays = card.outCents > 0 && card.inCents > 0
  const inbound = card.inCents > card.outCents
  if (card.reason === 'account') return t('revi.rv.transfer.advice.account')
  if (card.reason === 'redpacket') return t('revi.rv.transfer.advice.redpacket')
  if (card.reason === 'collect') return t('revi.rv.transfer.advice.collect')
  if (card.reason === 'platform') return t('revi.rv.transfer.advice.platform')
  if (card.reason === 'family') {
    if (!bothWays) {
      return t(inbound ? 'revi.rv.transfer.advice.familyIn' : 'revi.rv.transfer.advice.familyOut')
    }
    return t('revi.rv.transfer.advice.family')
  }
  if (card.reason === 'landlord') return t('revi.rv.transfer.advice.landlord')
  if (card.reason === 'small') return t('revi.rv.transfer.advice.small')
  if (card.reason === 'friend') {
    if (!bothWays) {
      return t(inbound ? 'revi.rv.transfer.advice.friendIn' : 'revi.rv.transfer.advice.friendOut')
    }
    return card.advice === 'transfer'
      ? t('revi.rv.transfer.advice.friendEven')
      : t('revi.rv.transfer.advice.friend')
  }
  return t('revi.rv.transfer.advice.unknown')
}

/**
 * 个人往来卡的操作区。
 *
 * 一张卡只回答一个问题：这组算支出、收入、按方向，还是往来。
 * 净额只对「两边都有」的组出现；押金开关只在本金行存在时出现——
 * 不给不相关的开关，用户就不用先理解它们。
 */
function renderTransferOps(
  card: HTMLElement,
  group: PaneGroup,
  transfer: TransferCard,
  ctx: ReviewRenderContext,
  handlers: ReviewHandlers,
): void {
  const plan = ctx.transferPlanOf(group.key)
  const impact = impactOf(transfer, plan)
  const bothWays = transfer.outCents > 0 && transfer.inCents > 0

  card.createDiv({ cls: 'bz-rv-advice', text: transferAdvice(transfer) })

  const flowRow = card.createDiv({ cls: 'bz-rv-flow' })
  const flows: TransferFlow[] = bothWays
    ? ['expense', 'income', 'both', 'transfer']
    : ['expense', 'income', 'transfer']
  for (const flow of flows) {
    const btn = flowRow.createEl('button', { cls: 'bz-rv-flow-btn', type: 'button' })
    btn.setText(t(FLOW_LABEL[flow]))
    if (plan.flow === flow) btn.addClass('is-on')
    btn.addEventListener('click', () => handlers.onTransferFlow(group.key, flow))
  }

  const toggles = card.createDiv({ cls: 'bz-rv-toggles' })
  if (bothWays && (plan.flow === 'expense' || plan.flow === 'income')) {
    const label = toggles.createEl('label', { cls: 'bz-rv-check' })
    const box = label.createEl('input', { type: 'checkbox' })
    box.checked = plan.net
    box.addEventListener('change', () => handlers.onTransferToggle(group.key, 'net'))
    label.createSpan({ text: t('revi.rv.transfer.net') })
  }
  if (transfer.principalCents > 0) {
    const label = toggles.createEl('label', { cls: 'bz-rv-check' })
    const box = label.createEl('input', { type: 'checkbox' })
    box.checked = plan.excludePrincipal
    box.addEventListener('change', () => handlers.onTransferToggle(group.key, 'principal'))
    label.createSpan({
      text: t('revi.rv.transfer.principal', { amount: money(transfer.principalCents) }),
    })
  }

  const impactEl = card.createDiv({ cls: 'bz-rv-impact' })
  if (impact.conflict !== null) {
    impactEl.addClass('is-warn')
    impactEl.setText(t('revi.rv.transfer.impact.conflict'))
  } else {
    const parts: string[] = []
    if (impact.expenseCents > 0) {
      parts.push(t('revi.rv.transfer.impact.expense', { amount: money(impact.expenseCents) }))
    }
    if (impact.incomeCents > 0) {
      parts.push(t('revi.rv.transfer.impact.income', { amount: money(impact.incomeCents) }))
    }
    if (impact.netCents > 0) {
      parts.push(t('revi.rv.transfer.impact.net', { n: impact.netCount }))
    }
    // 一句就能说完的组合不拆成两行：整组按往来时主行和跳过行说的是同一件事
    if (parts.length === 0 && impact.skipCents > 0) {
      impactEl.setText(
        // 整组都按往来：卡上方的「转出 33 笔 ¥14,728.56」已经报过同一组数字，
        // 再写一遍金额只是噪音；只报「不写账本」这个结论。
        plan.flow === 'transfer'
          ? t('revi.rv.transfer.impact.onlySkipAll')
          : t('revi.rv.transfer.impact.onlySkip', {
              n: impact.skipCount,
              amount: money(impact.skipCents),
            }),
      )
    } else if (parts.length === 0) {
      impactEl.setText(t('revi.rv.transfer.impact.none'))
    } else {
      impactEl.setText(parts.join(' · '))
      if (impact.skipCents > 0) {
        impactEl.createDiv({
          cls: 'bz-rv-impact-skip',
          text: t('revi.rv.transfer.impact.skip', {
            n: impact.skipCount,
            amount: money(impact.skipCents),
          }),
        })
      }
    }
  }

  const ops = card.createDiv({ cls: 'bz-rv-card-ops' })
  if (plan.flow !== 'transfer') {
    const trigger = ops.createEl('button', { cls: 'bz-pill is-cat', type: 'button' })
    trigger.setAttribute('aria-label', t('revi.rv.edit.category'))
    trigger.setText(
      categoryName(ctx.categories, group.categoryId, group.subCategoryId) ??
        t('revi.rv.edit.category'),
    )
    icon(trigger, 'chevron-down')
    trigger.addEventListener('click', () => handlers.onPickGroupCategory(group.key))
  }

  const confirm = ops.createEl('button', { cls: 'bz-btn', type: 'button' })
  confirm.setText(
    group.confirmed
      ? t('revi.rv.transfer.confirmed', { n: group.count })
      : t('revi.rv.transfer.confirm', { n: group.pending }),
  )
  if (group.confirmed) confirm.addClass('is-done')
  if (impact.conflict !== null) confirm.disabled = true
  confirm.addEventListener('click', () => handlers.onConfirmTransfer(group.key))
}

/**
 * 疑似重复候选卡。
 *
 * 只给「库里长什么样」和两个决定：不是同一笔（照常录入）/ 删除这条（按重复删）。
 * 没有候选数据就不画——不能拿一句「疑似重复」让用户盲选。
 */
function renderCandidates(
  host: HTMLElement,
  line: ReviewLineModel,
  candidates: CandidateView[],
  similarity: number,
  handlers: ReviewHandlers,
): void {
  const card = host.createDiv({ cls: 'bz-rv-cands' })
  if (line.state === 'confirmed') card.addClass('is-done')

  const head = card.createDiv({ cls: 'bz-rv-cands-head' })
  head.createSpan({ cls: 'bz-rv-cands-title', text: t('revi.rv.candidate.title') })
  head.createSpan({
    cls: 'bz-rv-cands-score',
    text: t('revi.rv.candidate.score', { n: Math.round(similarity * 100) }),
  })

  for (const candidate of candidates) {
    const row = card.createDiv({ cls: 'bz-rv-cand' })
    row.createSpan({ cls: 'bz-rv-cand-when', text: candidate.date.slice(5) })
    row.createSpan({
      cls: 'bz-rv-cand-main',
      text:
        candidate.merchant.trim() !== ''
          ? candidate.merchant
          : t('revi.rv.card.unrecognized'),
    })
    row.createSpan({ cls: 'bz-rv-cand-amount', text: `¥${money(candidate.amountCents)}` })
    row.createSpan({ cls: 'bz-rv-cand-source', text: sourceName(candidate.source) })
  }

  const ops = card.createDiv({ cls: 'bz-rv-cand-ops' })
  button(ops, {
    label: t('revi.rv.candidate.different'),
    size: 'sm',
    onClick: () => handlers.onCandidateChoice(line.txnId, 'different'),
  })
  button(ops, {
    label: t('revi.rv.candidate.drop'),
    size: 'sm',
    variant: 'ink',
    onClick: () => handlers.onCandidateChoice(line.txnId, 'duplicate'),
  })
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
  card.dataset.groupKey = group.key

  const head = card.createDiv({ cls: 'bz-rv-card-head' })
  const ownerName =
    group.transfer !== undefined
      ? transferCardName(group.transfer)
      : ctx.pane === 'orange'
        ? dropGroupName(group.dropReason)
        : ctx.pane === 'red'
          ? t('revi.rv.red.cardName')
          : group.name !== ''
            ? group.name
            : t('revi.rv.card.unrecognized')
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
    expand.toggleClass('is-open', shown > 0)
    expand.createSpan({
      cls: 'bz-rv-expand-label',
      text: shown > 0 ? t('revi.rv.card.collapse') : t('revi.rv.card.expand', { n: group.count }),
    })
    const chev = expand.createSpan({ cls: 'bz-rv-expand-chev' })
    icon(chev, 'chevron-down')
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
    if (ctx.pane === 'red') {
      renderConflictLine(lines, line, ctx.conflictOf(txnId), handlers)
    } else {
      renderLine(lines, line, ownerName, ctx.pane === 'orange', handlers)
      const candidates = ctx.candidatesOf(txnId)
      if (candidates.length > 0) {
        renderCandidates(lines, line, candidates, ctx.similarityOf(txnId), handlers)
      }
    }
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
    if (pending === 0) return
    const bulk = head.createEl('button', {
      cls: 'bz-btn bz-btn-ink bz-rv-pane-bulk',
      type: 'button',
      text: t('revi.rv.bulk.yellow', { n: pending }),
    })
    bulk.addEventListener('click', () => handlers.onBulkYellow())
    return
  }

  if (ctx.pane !== 'orange') return
  // 全确认完还摆着「确认删除这 0 笔」只是噪音
  if (ctx.counts.orange === 0) return

  const pair = head.createDiv({ cls: 'bz-rv-bulk-pair' })

  // 默认建议比「一键全删」更值得点：前者会区分支出/收入/往来，后者只是图省事
  const suggest = pair.createEl('button', {
    cls: 'bz-btn bz-btn-ink bz-rv-pane-bulk',
    type: 'button',
    text: t('revi.rv.bulk.orangeSuggest'),
  })
  suggest.addEventListener('click', () => handlers.onBulkSuggest())

  const drop = pair.createEl('button', {
    cls: 'bz-btn bz-rv-pane-bulk',
    type: 'button',
    text: t('revi.rv.bulk.orangeDrop', { n: ctx.counts.orange }),
  })
  drop.addEventListener('click', () => handlers.onBulkDropAll())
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

  const totalNow = ctx.pane === 'red' ? ctx.counts.redTotal : ctx.counts[ctx.pane]
  const cleared =
    ctx.pane === 'red'
      ? ctx.counts.red === 0
      : ctx.pane !== 'green' && totalNow === 0
  const titleKey = PANE_TITLE[ctx.pane] ?? 'revi.rv.pane.yellow.title'
  const headText = t('revi.rv.pane.head', {
    title: t(titleKey),
    n: cleared ? 0 : totalNow,
  })
  titleRow.createSpan({
    // 清零后不再带「0 笔」：`需要留意 0 笔 · 已全部确认` 在 390 宽的手机上
    // 会折成两行，标题条的留白全被吃掉。空档只报结论。
    text: cleared ? t('revi.rv.pane.headClear', { title: t(titleKey) }) : headText,
  })
  // 来源和月份原本在标题行里，标题行整条去掉之后挂到档内抬头右边，
  // 不再单独占一行高度。清零后不挂：`需要留意 · 已全部确认` 本身就要占满
  // 整行，右边再塞一段来源月份，390 宽下必折行。
  if (ctx.sub !== '' && !cleared) titleRow.createSpan({ cls: 'bz-rv-pane-meta', text: ctx.sub })

  // 清零后整档只剩空白和一句「这一档没有要处理的」，再用「系统把它们判成了
  // 不进收支」描述口径反而像还有活儿没干，直接不写。
  if (!cleared) {
    head.createDiv({ cls: 'bz-rv-pane-sub', text: t(PANE_SUB[ctx.pane] ?? 'revi.rv.pane.yellow.sub') })
  }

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
  })
  // 图标与文字分节点：提交进度只改文字节点，不把图标吃掉
  icon(submit, 'send')
  submit.createSpan({ cls: 'bz-rv-submit-label', text: t('revi.rv.submit') })
  // 未确认完也保持可点：点了要告诉用户还差哪一档、多少笔。
  // 灰着不响应，用户只会以为按钮坏了，然后去翻三个 tab 猜。
  if (!ctx.ready) {
    submit.addClass('is-locked')
    submit.setAttribute('aria-disabled', 'true')
  }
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
