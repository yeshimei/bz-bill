import { Notice } from 'obsidian'

import { applyChanges } from '../core/change/apply'
import { FREE_MERCHANT_RULES, ruleQuotaStatus, type RuleQuotaStatus } from '../core/classify/quota'
import type { Category, ChangeRecord, Decision, Entry, Rule, Txn } from '../core/model/types'
import { commitDecisions, countAlreadyMatched } from '../core/pipeline/commit'
import type { ImportResult } from '../core/pipeline/index'
import { linkRefundsAfterCommit } from '../core/refund/link'
import { canSubmit } from '../core/review'
import {
  applyCandidateChoice,
  candidateViewsOf,
} from '../core/review/candidates'
import {
  applyConflictChoice,
  conflictChangesToApply,
  conflictPairsOf,
  type ConflictPair,
} from '../core/review/conflict'
import { buildDroppedRecords } from '../core/review/dropped'
import {
  defaultPlan,
  impactOf,
  netAmountOf,
  netTxnOf,
  rowFlows,
  type TransferCard,
  type TransferFlow,
  type TransferPlan,
} from '../core/review/counterparty'
import { applyGroupCategory as categorizeGroup } from '../core/review/group-category'
import { learnFromEdit } from '../core/review/learn'
import {
  fixedTierLookup,
  groupPane,
  nextPendingGroupKey,
  nextPendingPane,
  pendingGroups,
  type PaneGroup,
  type PaneKey,
  type TierLookup,
} from '../core/review/pane-groups'
import {
  buildReviewSnapshot,
  markRendered,
  needsRebuild,
  type ReviewRendered,
} from '../core/review/state'
import { tierOf } from '../core/review/tier'
import type { PickedCategory } from '../core/classify/category-tree'
import { t } from '../i18n/strings'
import { isPaid } from '../license/entitlement'
import type BzBillPlugin from '../main'
import { confirmAction } from './confirm-modal'
import { FailureListModal } from './failure-list-modal'
import { formatCents, batchSources } from './format'
import { button, createPage, emptyState } from './kit'
import { Pane, type ShellHost } from './pane'
import { captureScrollAnchor, restoreScrollAnchor } from './scroll-anchor'
import { ReviewEditModal } from './review-edit-modal'
import { CategoryPickerModal } from './category-picker'
import { ReviewInfoModal } from './review-info-modal'
import { lineModel, type ReviewLineModel } from './review-model'
import {
  PAGE_SIZE,
  renderReview,
  type ReviewMenuAction,
  type ReviewRenderContext,
  type ReviewHandlers,
} from './review-render'
import { openUnlock } from './unlock-modal'

/** 变更一句话说明，用户不需要看到字段名 */
function describeChange(change: ChangeRecord): string {
  if (change.kind === 'amount_changed') {
    const before = Number(change.before.amountCents)
    const after = Number(change.after.amountCents)
    return `¥${(before / 100).toFixed(2)} → ¥${(after / 100).toFixed(2)}`
  }
  if (change.kind === 'direction_changed') {
    const dir = (value: unknown): string =>
      t(value === 'in' ? 'revi.change.income' : 'revi.change.expense')
    return `${dir(change.before.direction)} → ${dir(change.after.direction)}`
  }
  const before =
    typeof change.before.sourceStatus === 'string' ? change.before.sourceStatus || '—' : '—'
  const after =
    typeof change.after.sourceStatus === 'string' ? change.after.sourceStatus || '—' : '—'
  return `${before} → ${after}`
}

interface EditSnapshot {
  decision: Decision
  txn: Txn
}

export class ReviewPane extends Pane {
  private decisions: Decision[] = []
  private decisionByTxnId = new Map<string, Decision>()
  private txns = new Map<string, Txn>()
  /** 这一屏是按哪一份 result、哪两个数组画的；AI 换数组后靠它发现要重建 */
  private rendered: ReviewRendered<ImportResult> | null = null
  /** 当前查看第几批；导入多份文件时不会互相顶掉 */
  private batchIndex = 0
  /** 本次导入检测到的平台侧变更（金额/状态/方向），按批次过滤后显示 */
  private changes: ChangeRecord[] = []
  /** 规则快照：配额判定的条数从这里读，渲染是同步的不能在 render 里现查 */
  private rules: Rule[] = []
  /** 上一轮 AI 的结果摘要，常驻在 AI 栏里——Notice 两秒就消失，用户回头看不到 */
  private aiSummary: string | null = null
  /** AI 正在跑：{done,total}；不跑时为 null */
  private aiRunning: { done: number; total: number } | null = null

  /** 当前看哪一档。红档只有出冲突才出现 */
  private activePane: PaneKey = 'yellow'
  private query = ''
  /** 每张卡展开到第几笔；0 表示收起 */
  private shown = new Map<string, number>()
  /**
   * 转账卡当前选的口径。按 groupKey 记，确认之前不写进 txn——
   * 改了流向就实时改 txn.flowType 的话，卡上的「支出/收入」汇总会当场翻面，
   * 用户会以为自己点错了。
   */
  private transferPlans = new Map<string, TransferPlan>()

  /**
   * 这一笔算哪一档：按**进档时**的档位，不跟着 action 实时变。
   *
   * 橙档点「留」会把 action 从 drop 改成 accept，实时算的话这一笔当场
   * 变成黄档、从橙档消失，用户刚点完就找不到它了。
   */
  private tierOfRow: TierLookup = (decision) => tierOf(decision)

  /**
   * 审核时手动指定的退款挂接：txnId → 已入库支出 Entry id。
   * 只在提交时写库；不落盘，切走再回来会丢，但自动配对能兜底。
   */
  private refundLinks = new Map<string, string>()
  /** 可关联的支出（已入库），挂接选择器从这里取 */
  private expenseEntries: Entry[] = []
  /** 全量已入库条目：重复导入核对用，不区分收支 */
  private ledgerEntries: Entry[] = []
  /** 红档「库里那条」：entryId → 已入库条目（渲染是同步的，先读好） */
  private conflictEntries = new Map<string, Entry>()
  /** 疑似重复候选：entryId → 已入库条目（Decision.candidates 只存 id） */
  private candidateEntries = new Map<string, Entry>()

  /** 编辑弹窗打开前的快照：算「改了什么」必须拿改之前的值 */
  private editSnapshot: EditSnapshot | null = null
  private persistTimer: number | null = null

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
    contentEl.addClass('bz-review-pane')
  }

  override onunload(): void {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer)
      this.persistTimer = null
      // 用户刚改完决策就切页/重载：防抖还没落地，立刻补写一次，别丢审核结果
      void this.plugin.persistImport()
    }
    super.onunload()
  }

  /**
   * 决策状态变了就落盘。
   *
   * `this.decisions` 里的对象就是 `pendingImports` 里那一份，改完不写盘的话，
   * 切个标签页或重载插件，用户审了半天的结果全丢。
   */
  private persistDecisions(): void {
    if (this.persistTimer !== null) window.clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null
      void this.plugin.persistImport()
    }, 300)
  }

  override async onOpen(): Promise<void> {
    if (this.plugin.pendingImports.length === 0) {
      this.plugin.pendingImports = await this.plugin.restoreImports()
      this.batchIndex = Math.max(0, this.plugin.pendingImports.length - 1)
    }
    await this.reloadChanges()
    await this.reloadConflictEntries()
    await this.reloadCandidateEntries()
    await this.reloadRules()
    await this.reloadExpenseEntries()
    this.render()
  }

  private current(): ImportResult | null {
    const batches = this.plugin.pendingImports
    if (batches.length === 0) return null
    return batches[Math.min(this.batchIndex, batches.length - 1)] ?? null
  }

  /** 退款挂接的候选：已入库支出，按发生时间倒序取最近 200 笔 */
  private async reloadExpenseEntries(): Promise<void> {
    try {
      const entries = await this.plugin.repo.listEntries()
      this.ledgerEntries = entries
      this.expenseEntries = entries
        .filter((entry) => entry.flowType === 'expense')
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, 200)
    } catch {
      this.expenseEntries = []
      this.ledgerEntries = []
    }
  }

  /** 规则快照。渲染是同步的，配额判定要用的条数必须在这里先读好 */
  private async reloadRules(): Promise<void> {
    try {
      this.rules = await this.plugin.repo.listRules()
    } catch {
      this.rules = []
    }
  }

  private async reloadChanges(): Promise<void> {
    try {
      this.changes = (await this.plugin.repo.listChanges()).filter(
        (change) => change.state === 'detected',
      )
    } catch {
      this.changes = []
    }
  }

  /** 红档要并排显示「库里那条」，把冲突对应的已入库条目先读好 */
  private async reloadConflictEntries(): Promise<void> {
    const result = this.current()
    const entries = new Map<string, Entry>()
    if (result !== null) {
      for (const change of this.changes) {
        if (change.batchId !== result.batch.id) continue
        if (change.kind === 'status_changed') continue
        try {
          const entry = await this.plugin.repo.getEntry(change.entryId)
          if (entry !== null) entries.set(entry.id, entry)
        } catch {
          // 读不到就只显示「这次」这一边，不拦着用户确认
        }
      }
    }
    this.conflictEntries = entries
  }

  /** 候选卡要显示商户、日期、金额、来源：按 id 把已入库条目读好 */
  private async reloadCandidateEntries(): Promise<void> {
    const result = this.current()
    const entries = new Map<string, Entry>()
    if (result !== null) {
      const ids = new Set<string>()
      for (const decision of result.decisions) {
        for (const entryId of decision.candidates ?? []) {
          if (ids.size >= 100) break
          ids.add(entryId)
        }
      }
      for (const entryId of ids) {
        try {
          const entry = await this.plugin.repo.getEntry(entryId)
          if (entry !== null) entries.set(entry.id, entry)
        } catch {
          // 读不到就不画这张候选卡，不拦着用户做别的决定
        }
      }
    }
    this.candidateEntries = entries
  }

  // ============================================================
  // 渲染
  // ============================================================

  render(): void {
    const root = this.contentEl
    const result = this.current()
    if (result === null) {
      this.renderEmpty(root)
      return
    }

    if (needsRebuild(this.rendered, result)) this.syncFromResult(result)

    const page = createPage(root, 'bz-rv-page')
    renderReview(page, this.context(result), this.handlers(result))
  }

  /**
   * 按 result 重建这一屏的状态。
   *
   * AI 换掉 txns / decisions 后也走这里：不重建的话页面停在 AI 之前，
   * 用户接着改的分类写进旧对象、提交却拿 result.txns，改动被静默丢掉（P0-2）；
   * 档位表也会停在旧的，复核标出的冲突行仍按绿区自动确认（P1-9）。
   *
   * 换批次才重置浏览状态；AI 重建保持用户正在看的那一档和搜索词。
   */
  private syncFromResult(result: ImportResult): void {
    const switched = this.rendered?.result !== result
    const snapshot = buildReviewSnapshot(result)

    // 直接引用 batch 里的对象：关掉标签页再打开时，用户的修改不能丢
    this.decisions = snapshot.decisions
    this.decisionByTxnId = snapshot.decisionByTxnId
    this.txns = snapshot.txns
    // 锁定进档时的档位：用户改 action 之后行不跳档，
    // 这正是「点完『留』还能看见自己点过什么」的前提
    this.tierOfRow = fixedTierLookup(snapshot.tiers)
    this.rendered = markRendered(result)

    if (switched) {
      this.shown.clear()
      this.query = ''
      this.activePane = 'yellow'
      this.transferPlans.clear()
    }
  }

  /** 某一档共几笔、还剩几笔没确认 */
  private paneCounts(pane: PaneKey): { total: number; pending: number } {
    let total = 0
    let pending = 0
    for (const decision of this.decisions) {
      if (this.tierOfRow(decision) !== pane) continue
      total += 1
      // 绿档不用点确认
      if (decision.state !== 'confirmed') pending += 1
    }
    return { total, pending }
  }

  /** 各档标签上的数字：黄橙红显示「还剩多少」，绿档显示总数；另带每档剩余组数 */
  private tabCounts(): {
    yellow: number
    orange: number
    green: number
    red: number
    redTotal: number
    groups: Record<PaneKey, number>
  } {
    const red = this.paneCounts('red')
    const groups = {} as Record<PaneKey, number>
    for (const pane of ['yellow', 'orange', 'green', 'red'] as PaneKey[]) {
      const paneGroups = this.groupsFor(pane)
      // 绿档不用处理，组数显示总数；其余三档数还挂着待办的组
      groups[pane] = pane === 'green' ? paneGroups.length : pendingGroups(paneGroups).length
    }
    return {
      yellow: this.paneCounts('yellow').pending,
      orange: this.paneCounts('orange').pending,
      green: this.paneCounts('green').total,
      red: red.pending,
      redTotal: red.total,
      groups,
    }
  }

  /** 黄 / 橙 / 红三档都没有待办了：顶部三框高亮提示，不用再去空组里翻 */
  private allClear(): boolean {
    return (
      this.paneCounts('yellow').pending === 0 &&
      this.paneCounts('orange').pending === 0 &&
      this.paneCounts('red').pending === 0
    )
  }

  /** 底部进度：绿档全算完成，黄橙按已确认算 */
  private doneCount(): number {
    let done = 0
    for (const decision of this.decisions) {
      const tier = this.tierOfRow(decision)
      if (tier === 'green') done += 1
      else if (decision.state === 'confirmed') done += 1
    }
    return done
  }

  private readyToSubmit(): boolean {
    return canSubmit(
      this.decisions.map((decision) => ({
        tier: this.tierOfRow(decision),
        state: decision.state,
      })),
    )
  }

  /** 选择器用的全部分类：隐藏的不进列表，保留一级 / 二级父子关系 */
  private categoryList(): Category[] {
    return this.plugin.allCategories().filter((category) => !category.hidden)
  }

  private categoryLabelOf(categoryId: string | undefined): string {
    if (categoryId === undefined || categoryId === '') return ''
    return this.plugin.categoryById(categoryId)?.name ?? ''
  }

  /** 每一行画两行字要用的东西，整批只算一次 */
  private lineModels(): Map<string, ReviewLineModel> {
    const models = new Map<string, ReviewLineModel>()
    for (const decision of this.decisions) {
      const txn = this.txns.get(decision.txnId)
      if (txn === undefined) continue

      const ownerName = txn.merchant
      const model = lineModel({
        txn,
        decision,
        ownerName,
        categoryLabel: this.categoryLabelOf(txn.categoryId),
        rules: this.rules,
      })

      // 退款行给一个手动挂接的入口：自动配对配不上时靠它
      if (txn.flowType === 'refund' && decision.action !== 'drop') {
        const linkedId = this.refundLinks.get(txn.id)
        const linked =
          linkedId === undefined
            ? undefined
            : this.expenseEntries.find((entry) => entry.id === linkedId)
        model.refundLink =
          linked === undefined
            ? t('revi.refundLink.action')
            : t('revi.refundLink.linked', { name: `${linked.merchant} ${linked.date.slice(5)}` })
      }

      models.set(decision.txnId, model)
    }
    return models
  }

  /** 搜索用的可搜文本：商户、订单号、金额、支付方式、状态、分类都在里面 */
  private searchIndex(): Map<string, string> {
    const index = new Map<string, string>()
    for (const decision of this.decisions) {
      const txn = this.txns.get(decision.txnId)
      if (txn === undefined) continue
      const amount = (txn.amountCents / 100).toFixed(2)
      index.set(
        decision.txnId,
        [
          txn.date,
          txn.merchant,
          txn.externalId ?? '',
          txn.payMethod ?? '',
          txn.sourceStatus ?? '',
          amount,
          this.categoryLabelOf(txn.categoryId),
        ]
          .join(' ')
          .toLowerCase(),
      )
    }
    return index
  }

  private hiddenByQuery(query: string): Set<string> | null {
    if (query === '') return null
    const needle = query.toLowerCase()
    const hidden = new Set<string>()
    for (const [txnId, text] of this.searchIndex()) {
      if (!text.includes(needle)) hidden.add(txnId)
    }
    return hidden
  }

  private groupsFor(pane: PaneKey): PaneGroup[] {
    return groupPane({
      txns: [...this.txns.values()],
      decisions: this.decisions,
      pane,
      tierOfRow: this.tierOfRow,
      ...(pane === 'red' ? { conflicts: this.conflictPairs() } : {}),
    })
  }

  /** 红档每笔的「库里那条 / 这次这条」，只算当前批次的变更 */
  private conflictPairs(): Map<string, ConflictPair> {
    const result = this.current()
    if (result === null) return new Map()
    return conflictPairsOf({
      changes: this.changes.filter((change) => change.batchId === result.batch.id),
      txns: [...this.txns.values()],
      entries: this.conflictEntries,
    })
  }

  /** 搜索时只留下有命中的卡，且卡里只画命中的行 */
  private visibleGroups(groups: PaneGroup[], hidden: Set<string> | null): PaneGroup[] {
    if (hidden === null) return groups
    return groups.filter((group) => group.txnIds.some((txnId) => !hidden.has(txnId)))
  }

  /**
   * 这张卡展开到第几笔。
   *
   * 橙档、红档默认全铺开：这两档的每一笔都要单独决定（删还是留 / 以哪边为准），
   * 收起来等于让用户多点一次才能看见本该逐笔看的东西。
   * 用户收起过（显式存了 0）就按用户的来。
   */
  private shownOf(key: string, groups: readonly PaneGroup[]): number {
    const explicit = this.shown.get(key)
    if (explicit !== undefined) return explicit
    if (this.activePane !== 'orange' && this.activePane !== 'red') return 0
    const group = groups.find((item) => item.key === key)
    // 转账卡是「一组一个决定」，明细默认收起；几十笔全铺开会把别的卡挤到屏幕外
    if (group?.transfer !== undefined) return 0
    return group?.count ?? 0
  }

  private context(result: ImportResult): ReviewRenderContext {
    const models = this.lineModels()
    const hidden = this.hiddenByQuery(this.query)
    const groups = this.visibleGroups(this.groupsFor(this.activePane), hidden)
    const conflicts =
      this.activePane === 'red' ? this.conflictPairs() : new Map<string, ConflictPair>()

    let hitTotal = 0
    let hitInPane = 0
    if (hidden !== null) {
      for (const decision of this.decisions) {
        if (hidden.has(decision.txnId)) continue
        hitTotal += 1
        if (this.tierOfRow(decision) === this.activePane) hitInPane += 1
      }
    }

    const counts = this.tabCounts()
    // 副标题要短：文件名太长会被截断，用户看到的是「微信支付账单流水文…」，
    // 真正有用的是「哪个月、多少笔」。
    const monthOf = (date: string): string => t('revi.rv.month', { month: Number(date.slice(5, 7)) })
    const from = result.batch.periodFrom
    const to = result.batch.periodTo
    const period =
      from !== undefined && to !== undefined
        ? from.slice(0, 7) === to.slice(0, 7)
          ? monthOf(from)
          : `${monthOf(from)} — ${monthOf(to)}`
        : result.batch.fileName

    return {
      sub: t('revi.rv.sub', {
        source: batchSources(result.batch.sources, result.batch.source),
        period,
        n: this.decisions.length,
      }),
      counts,
      pane: this.activePane,
      query: this.query,
      groups,
      lineOf: (txnId) => models.get(txnId) ?? null,
      conflictOf: (txnId) => conflicts.get(txnId) ?? null,
      candidatesOf: (txnId) => {
        const decision = this.decisionByTxnId.get(txnId)
        return decision === undefined
          ? []
          : candidateViewsOf(decision, this.candidateEntries)
      },
      similarityOf: (txnId) => this.decisionByTxnId.get(txnId)?.confidence ?? 0,
      shownOf: (key) => this.shownOf(key, groups),
      transferPlanOf: (key) => this.transferPlanOf(key),
      categories: this.categoryList(),
      hitIds: hidden === null ? null : this.hitIdsOf(hidden),
      search: hidden === null ? null : { total: hitTotal, inPane: hitInPane },
      aiHint: this.aiSummary,
      aiRunning: this.aiRunning,
      total: this.decisions.length,
      done: this.doneCount(),
      ready: this.readyToSubmit(),
      allClear: this.allClear(),
      failedRows: result.failedRows.length,
      changes: this.changes.filter((change) => change.batchId === result.batch.id).length,
      nothingToAdd: this.decisions.every((decision) => decision.action === 'drop'),
      duplicateCount: countAlreadyMatched(result.txns, this.ledgerEntries),
      renderExtras: (host) => this.renderExtras(host, result),
    }
  }

  private hitIdsOf(hidden: Set<string>): Set<string> {
    const hit = new Set<string>()
    for (const decision of this.decisions) {
      if (!hidden.has(decision.txnId)) hit.add(decision.txnId)
    }
    return hit
  }

  /** 顶部下沿：配额满了的横幅、多批共存时的切换条 */
  private renderExtras(host: HTMLElement, result: ImportResult): void {
    const batches = this.plugin.pendingImports
    if (batches.length > 1) {
      const bar = host.createDiv({ cls: 'bz-batch-bar' })
      bar.createSpan({
        cls: 'bz-batch-label',
        text: t('revi.batch.pending', { n: batches.length, i: this.batchIndex + 1 }),
      })
      const select = bar.createEl('select', { cls: 'bz-input bz-batch-select' })
      select.setAttribute('aria-label', t('revi.batch.switch'))
      batches.forEach((batch, index) => {
        const option = select.createEl('option', {
          text: t('revi.batch.option', {
            i: index + 1,
            file: batch.batch.fileName,
            n: batch.batch.stats.parsed,
          }),
        })
        option.value = String(index)
        if (batch.batch.id === result.batch.id) option.selected = true
      })
      select.addEventListener('change', () => {
        this.batchIndex = Number(select.value)
        this.rendered = null
        // 红档的「库里那条」和候选卡都是异步读的，切批后要按新批次重读
        void Promise.all([this.reloadConflictEntries(), this.reloadCandidateEntries()]).then(() =>
          this.render(),
        )
      })
    }

    const quota = this.quotaState()
    if (!quota.full) return

    const banner = host.createDiv({ cls: `bz-rules-bar${quota.granted ? ' is-over' : ''}` })
    banner.createDiv({ cls: 'bz-rules-glyph', text: quota.granted ? '✓' : '!' })
    const text = banner.createDiv({ cls: 'bz-rules-text' })
    text.createDiv({
      cls: 'bz-rules-title',
      text: quota.granted
        ? t('revi.quota.grantedTitle', { n: quota.used, limit: FREE_MERCHANT_RULES })
        : t('revi.quota.fullTitle', { limit: FREE_MERCHANT_RULES }),
    })
    text.createDiv({
      cls: 'bz-rules-body',
      text: quota.granted ? t('revi.quota.grantedBody') : t('revi.quota.fullBody'),
    })
    button(banner, {
      label: t('revi.quota.viewPlan'),
      size: 'sm',
      onClick: () => openUnlock(this.plugin.app, 'rules'),
    })
  }

  private handlers(result: ImportResult): ReviewHandlers {
    return {
      onPane: (pane) => {
        this.activePane = pane
        this.shown.clear()
        this.scrollToTop()
        this.render()
      },
      onQuery: (value) => {
        this.query = value
        this.ensurePaneHasHits()
        this.shown.clear()
        this.render()
        this.focusSearch()
      },
      onClearSearch: () => {
        this.query = ''
        this.render()
        this.focusSearch()
      },
      onExpand: (key) => {
        const group = this.groupsFor(this.activePane).find((item) => item.key === key)
        const current = this.shownOf(key, group === undefined ? [] : [group])
        const next = current > 0 ? 0 : Math.min(PAGE_SIZE, group?.count ?? PAGE_SIZE)
        this.shown.set(key, next)
        this.renderKeepingScroll()
      },
      onMoreLines: (key) => {
        const group = this.groupsFor(this.activePane).find((item) => item.key === key)
        const current = this.shownOf(key, group === undefined ? [] : [group])
        this.shown.set(key, current + PAGE_SIZE)
        this.renderKeepingScroll()
      },
      onToss: (txnId) => this.toggleToss(txnId),
      onEdit: (txnId) => this.openEditor(txnId),
      onPickGroupCategory: (key) => this.openGroupCategoryPicker(key),
      onConfirmGroup: (key) => this.confirmGroup(key),
      onGroupDrop: (key) => this.setGroupAction(key, 'drop'),
      onGroupKeep: (key) => this.setGroupAction(key, 'accept'),
      onTransferFlow: (key, flow) => this.setTransferFlow(key, flow),
      onTransferToggle: (key, kind) => this.toggleTransfer(key, kind),
      onConfirmTransfer: (key) => this.confirmTransfer(key),
      onConflictResolve: (txnId, choice) => this.resolveConflict(txnId, choice),
      onCandidateChoice: (txnId, choice) => this.resolveCandidate(txnId, choice),
      onBulkYellow: () => void this.bulkConfirmYellow(),
      onBulkDropAll: () => {
        for (const decision of this.decisions) {
          if (this.tierOfRow(decision) !== 'orange') continue
          // 只处理还没定过的行：已确认「留」的不该被「都删」再盖回去
          if (decision.state === 'confirmed') continue
          decision.action = 'drop'
          decision.state = 'confirmed'
        }
        this.persistDecisions()
        this.render()
      },
      onBulkSuggest: () => void this.bulkSuggestOrange(),
      onSubmit: () => void this.submit(),
      onAiMerchant: () => void this.runAiMerchant(),
      onAbandon: () => void this.abandon(result),
      onLinkRefund: (txnId, anchor) => this.openRefundPicker(txnId, anchor),
    }
  }

  private scrollToTop(): void {
    const scroller = this.contentEl.querySelector('.bz-rv-scroll')
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0
  }

  /** 重绘后把光标放回搜索框末尾，用户可以接着打字 */
  private focusSearch(): void {
    const input = this.contentEl.querySelector('.bz-rv-search input')
    if (!(input instanceof HTMLInputElement)) return
    input.focus()
    const end = input.value.length
    input.setSelectionRange(end, end)
  }

  /** 当前档搜不到、别的档搜得到 → 自动切过去，省得用户自己找 */
  private ensurePaneHasHits(): void {
    const query = this.query.trim()
    if (query === '') return
    const hidden = this.hiddenByQuery(query)
    if (hidden === null) return

    const hasHit = (pane: PaneKey): boolean =>
      this.decisions.some(
        (decision) => this.tierOfRow(decision) === pane && !hidden.has(decision.txnId),
      )

    if (hasHit(this.activePane)) return
    const order: PaneKey[] = ['yellow', 'orange', 'green', 'red']
    for (const pane of order) {
      if (pane !== this.activePane && hasHit(pane)) {
        this.activePane = pane
        return
      }
    }
  }

  // ============================================================
  // 操作
  // ============================================================

  /** 橙档的「删 / 留」开关：点一下切换，并记住这个商户以后怎么处理 */
  private toggleToss(txnId: string): void {
    const decision = this.decisionByTxnId.get(txnId)
    const txn = this.txns.get(txnId)
    if (decision === undefined) return

    const before: Decision = { ...decision }
    const keep = decision.action !== 'accept'

    decision.action = keep ? 'accept' : 'drop'
    decision.state = 'confirmed'
    if (keep) {
      delete decision.dropReason
    } else if (decision.dropReason === undefined) {
      decision.dropReason = 'invalid'
    }

    if (txn !== undefined) {
      // 用户明确说「这类账别删」→ 记一条 keep 规则，下一批同样商户直接录入
      const learned = learnFromEdit({
        txn,
        before,
        after: { action: decision.action },
      })
      if (learned.rules.length > 0) void this.rememberRules(learned.rules)
    }

    this.persistDecisions()
    this.renderKeepingScroll()
  }

  /**
   * 红档的两个选择。
   *
   * 「以库里为准」按现有删除路径处理（不入库、进已忽略）；
   * 「以这次为准」在提交时把这条变更应用到库里那一条。
   * 两者都置 confirmed，否则 gate 永远拦着这一批。
   */
  private resolveConflict(txnId: string, choice: 'library' | 'incoming'): void {
    const decision = this.decisionByTxnId.get(txnId)
    if (decision === undefined) return
    applyConflictChoice(decision, choice)
    this.persistDecisions()
    this.renderKeepingScroll()
  }

  /** 疑似重复的两个动作：不是同一笔 → 录入；删除这条 → 按重复删掉 */
  private resolveCandidate(txnId: string, choice: 'different' | 'duplicate'): void {
    const decision = this.decisionByTxnId.get(txnId)
    if (decision === undefined) return
    applyCandidateChoice(decision, choice)
    this.persistDecisions()
    this.renderKeepingScroll()
  }

  private findGroup(key: string): PaneGroup | undefined {
    return this.groupsFor(this.activePane).find((group) => group.key === key)
  }

  /** 打开半屏分类选择器，给某一整组换分类 */
  private openGroupCategoryPicker(key: string): void {
    const group = this.findGroup(key)
    if (group === undefined) return

    new CategoryPickerModal(this.app, {
      categories: this.categoryList(),
      value:
        group.categoryId === undefined || group.categoryId === ''
          ? undefined
          : { categoryId: group.categoryId, subCategoryId: group.subCategoryId },
      onPick: (pick) => {
        if (pick !== null) this.applyGroupCategory(key, pick)
      },
    }).open()
  }

  /** 整组选分类：组内每一笔都改成这个分类，并记一条商户规则 */
  private applyGroupCategory(key: string, pick: PickedCategory): void {
    const group = this.findGroup(key)
    if (group === undefined) return

    const rows: { txn: Txn; decision: Decision }[] = []
    for (const txnId of group.txnIds) {
      const txn = this.txns.get(txnId)
      const decision = this.decisionByTxnId.get(txnId)
      if (txn === undefined || decision === undefined) continue
      rows.push({ txn, decision })
    }

    if (pick.categoryId === '') {
      // 「不分类」：清掉组内分类，不记规则
      for (const { txn } of rows) {
        txn.categoryId = undefined
        txn.subCategoryId = undefined
      }
    } else {
      // 改数据与学规则放在 core 里一起做：先改后学的话比较恒等，
      // 整组选分类永远记不下规则（P1-10）
      const rules = categorizeGroup(rows, pick.categoryId, pick.subCategoryId)
      if (rules.length > 0) void this.rememberRules(rules)
    }

    this.persistDecisions()
    this.renderKeepingScroll()
  }

  /** 确认本组：整组标已确认，分类已经在选择器里落过了 */
  private confirmGroup(key: string): void {
    const group = this.findGroup(key)
    if (group === undefined) return

    for (const txnId of group.txnIds) {
      const decision = this.decisionByTxnId.get(txnId)
      if (decision === undefined || decision.state === 'confirmed') continue
      decision.state = 'confirmed'
    }
    this.persistDecisions()
    this.advanceAfterGroup(key)
  }

  /** 橙档整组改动作：都删 / 都改为录入 */
  private setGroupAction(key: string, action: 'drop' | 'accept'): void {
    const group = this.findGroup(key)
    if (group === undefined) return

    for (const txnId of group.txnIds) {
      const decision = this.decisionByTxnId.get(txnId)
      // 已确认过的行保持原判：整组「都删 / 都改为录入」不能覆盖用户逐笔点过的结果
      if (decision === undefined || decision.state === 'confirmed') continue
      decision.action = action
      decision.state = 'confirmed'
    }
    this.persistDecisions()
    this.advanceAfterGroup(key)
  }

  // ── 转账卡：一组一个决定 ──

  private transferPlanOf(key: string): TransferPlan {
    const stored = this.transferPlans.get(key)
    if (stored !== undefined) return stored
    const group = this.findGroup(key)
    if (group?.transfer === undefined) {
      return { flow: 'transfer', net: false, excludePrincipal: false }
    }
    return defaultPlan(group.transfer)
  }

  /** 换流向：净额开关回到该流向的建议值，不把上一个流向的开关带过来 */
  private setTransferFlow(key: string, flow: TransferFlow): void {
    const group = this.findGroup(key)
    if (group?.transfer === undefined) return
    const plan = this.transferPlanOf(key)
    const advice = defaultPlan(group.transfer)
    const keepNet = flow === plan.flow
    this.transferPlans.set(key, {
      flow,
      net: flow === advice.flow ? (keepNet ? plan.net : advice.net) : false,
      excludePrincipal: plan.excludePrincipal,
    })
    this.renderKeepingScroll()
  }

  private toggleTransfer(key: string, kind: 'net' | 'principal'): void {
    const group = this.findGroup(key)
    if (group?.transfer === undefined) return
    const plan = this.transferPlanOf(key)
    this.transferPlans.set(
      key,
      kind === 'net'
        ? { ...plan, net: !plan.net }
        : { ...plan, excludePrincipal: !plan.excludePrincipal },
    )
    this.renderKeepingScroll()
  }

  /**
   * 确认一张转账卡：把每笔改成选定的流向，净额时另写一条汇总账。
   *
   * 净额不能靠「把反向的笔删掉」实现——删掉的金额跟差额不是一回事
   * （收 3,196 / 支 3,479 的差额是 283，不是任何一笔）。所以明细统一
   * 记往来，钱由一条「与某某往来净额」承载，账面对得上，来源也查得到。
   */
  private confirmTransfer(key: string): void {
    const result = this.current()
    const group = this.findGroup(key)
    if (result === null || group?.transfer === undefined) return

    const plan = this.transferPlanOf(key)
    if (impactOf(group.transfer, plan).conflict !== null) {
      new Notice(t('revi.rv.transfer.conflictNotice'))
      return
    }

    this.applyTransferPlan(result, group, plan)
    this.persistDecisions()
    this.advanceAfterGroup(key)
  }

  /** 把一张转账卡的口径落到每笔交易上；单笔确认与批量「按建议确认」共用 */
  private applyTransferPlan(
    result: ImportResult,
    group: PaneGroup,
    plan: TransferPlan,
  ): void {
    const card = group.transfer
    if (card === undefined) return
    if (impactOf(card, plan).conflict !== null) return

    for (const [txnId, flow] of rowFlows(card, plan)) {
      const txn = this.txns.get(txnId)
      const decision = this.decisionByTxnId.get(txnId)
      if (txn === undefined || decision === undefined) continue
      txn.flowType = flow
      decision.action = flow === 'transfer' ? 'drop' : 'accept'
      decision.state = 'confirmed'
    }

    this.replaceNetTxn(result, card, plan, group)
  }

  /**
   * 橙档「按建议确认」：每张转让卡套它的建议口径，其余理由卡照原判删。
   *
   * 先给一句影响汇总再动手：这一下会写几百笔，不给预览等于让他闭眼按。
   */
  private async bulkSuggestOrange(): Promise<void> {
    const result = this.current()
    if (result === null) return

    const groups = this.groupsFor('orange').filter((group) => group.pending > 0)
    if (groups.length === 0) return

    let expense = 0
    let income = 0
    let transfer = 0
    let dropped = 0
    for (const group of groups) {
      if (group.transfer === undefined) {
        dropped += group.pending
        continue
      }
      for (const flow of rowFlows(group.transfer, defaultPlan(group.transfer)).values()) {
        if (flow === 'expense') expense += 1
        else if (flow === 'income') income += 1
        else transfer += 1
      }
    }

    const ok = await confirmAction(this.app, {
      title: t('revi.rv.bulk.suggestTitle'),
      body: t('revi.rv.bulk.suggestBody', {
        out: expense,
        in: income,
        skip: transfer,
        drop: dropped,
      }),
      confirmLabel: t('revi.rv.bulk.suggestConfirm'),
    })
    if (!ok) return

    for (const group of groups) {
      if (group.transfer !== undefined) {
        this.applyTransferPlan(result, group, defaultPlan(group.transfer))
        continue
      }
      for (const txnId of group.txnIds) {
        const decision = this.decisionByTxnId.get(txnId)
        if (decision === undefined || decision.state === 'confirmed') continue
        decision.action = 'drop'
        decision.state = 'confirmed'
      }
    }

    this.persistDecisions()
    this.render()
  }

  /**
   * 写入 / 换掉这一组的净额汇总账。
   *
   * 确认过一次再改口径时，旧的那条必须先摘掉：同一组留着两条净额账，
   * 账面上就多出一笔凭空的收入或支出。
   */
  private replaceNetTxn(
    result: ImportResult,
    card: TransferCard,
    plan: TransferPlan,
    group: PaneGroup,
  ): void {
    const id = `net:${result.batch.id}:${card.key}`
    if (this.txns.has(id)) {
      this.txns.delete(id)
      this.decisionByTxnId.delete(id)
      const txnIndex = result.txns.findIndex((item) => item.id === id)
      if (txnIndex >= 0) result.txns.splice(txnIndex, 1)
      const localIndex = this.decisions.findIndex((item) => item.txnId === id)
      if (localIndex >= 0) this.decisions.splice(localIndex, 1)
      const resultIndex = result.decisions.findIndex((item) => item.txnId === id)
      if (resultIndex >= 0) result.decisions.splice(resultIndex, 1)
    }

    const net = netAmountOf(card, plan)
    if (net === null) return

    const merchant = card.name !== '' ? card.name : t('revi.rv.transfer.netMerchant')
    let carrier: Txn | undefined
    let latest = ''
    for (const row of card.rows) {
      const item = this.txns.get(row.txnId)
      if (item !== undefined && item.occurredAt > latest) {
        latest = item.occurredAt
        carrier = item
      }
    }

    const txn = netTxnOf(card, plan, {
      batchId: result.batch.id,
      source: result.batch.source,
      merchant,
      tag: t('revi.rv.transfer.netTag'),
      note: t('revi.rv.transfer.netNote', {
        name: merchant,
        n: net.count,
        out: formatCents(net.grossOutCents),
        in: formatCents(net.grossInCents),
        amount: formatCents(net.cents),
      }),
      ...(carrier?.sourceRef === undefined ? {} : { carrier: { sourceRef: carrier.sourceRef, accountId: carrier.accountId } }),
      ...(group.categoryId === undefined ? {} : { categoryId: group.categoryId }),
      ...(group.subCategoryId === undefined ? {} : { subCategoryId: group.subCategoryId }),
    })
    if (txn === null) return

    result.txns.push(txn)
    this.txns.set(txn.id, txn)

    const decision: Decision = {
      txnId: txn.id,
      action: 'accept',
      confidence: 1,
      origin: 'user',
      locked: true,
      state: 'confirmed',
      reasonText: txn.note,
    }
    result.decisions.push(decision)
    this.decisions.push(decision)
    this.decisionByTxnId.set(txn.id, decision)
  }

  /**
   * 整组确认 / 整组删留之后：先在本档找下一个还有待办的组并滚过去；
   * 本档清完就切到下一个有待办的档；都清完留在原地（三框高亮提示）。
   */
  private advanceAfterGroup(currentKey: string): void {
    const paneGroups = this.groupsFor(this.activePane)
    const nextKey = nextPendingGroupKey(paneGroups, currentKey)
    if (nextKey !== null) {
      this.renderWithAnchor(nextKey)
      return
    }

    const panePending = (['yellow', 'orange', 'red', 'green'] as PaneKey[]).map((pane) => ({
      key: pane,
      pending: this.paneCounts(pane).pending,
    }))
    const nextPane = nextPendingPane(panePending, this.activePane)
    if (nextPane !== null) {
      this.activePane = nextPane
      this.shown.clear()
      this.render()
      this.scrollToTop()
      return
    }
    this.render()
  }

  private scrollerEl(): HTMLElement | null {
    const scroller = this.contentEl.querySelector('.bz-rv-scroll')
    return scroller instanceof HTMLElement ? scroller : null
  }

  /**
   * 展开 / 收起分组卡后重绘：先记下滚动距离，重绘后原样写回。
   * 整页重建会把空掉瞬间塌到 0 的内容高度夹成 scrollTop 0，不恢复就跳回顶部。
   */
  private renderKeepingScroll(): void {
    const anchor = captureScrollAnchor(this.scrollerEl())
    this.render()
    restoreScrollAnchor(this.scrollerEl(), anchor)
  }

  /** 重绘后把目标组滚到可视区；找不到（被搜索过滤掉等）就保持重绘前的滚动位置 */
  private renderWithAnchor(anchorKey: string): void {
    const before = this.scrollerEl()?.scrollTop ?? 0
    this.render()
    const after = this.scrollerEl()
    if (after === null) return
    for (const card of after.findAll('[data-group-key]')) {
      if (card.dataset.groupKey === anchorKey) {
        card.scrollIntoView({ block: 'nearest' })
        return
      }
    }
    after.scrollTop = before
  }

  private openEditor(txnId: string): void {
    const txn = this.txns.get(txnId)
    const decision = this.decisionByTxnId.get(txnId)
    if (txn === undefined || decision === undefined) return

    // 快照必须在弹窗改数据之前拍：改完再比就永远「没变」
    this.editSnapshot = { decision: { ...decision }, txn: { ...txn } }

    const modal = new ReviewEditModal(this.app, {
      txn,
      decision,
      categories: this.categoryList(),
      reasonText: decision.reasonText ?? '',
      onSave: (result) => this.applyEdit(result),
    })
    modal.open()
  }

  private applyEdit(result: {
    merchant: string
    categoryId: string
    subCategoryId: string
    action: Decision['action']
    flow: Txn['flowType']
    note: string
  }): void {
    const snapshot = this.editSnapshot
    this.editSnapshot = null
    if (snapshot === null) return

    const txn = this.txns.get(snapshot.txn.id)
    const decision = this.decisionByTxnId.get(snapshot.txn.id)
    if (txn === undefined || decision === undefined) return

    txn.categoryId = result.categoryId === '' ? undefined : result.categoryId
    txn.subCategoryId = result.subCategoryId === '' ? undefined : result.subCategoryId
    txn.note = result.note === '' ? undefined : result.note
    txn.flowType = result.flow
    decision.action = result.action
    // 用户亲手定过的一律算确认：他不点第二遍
    decision.state = 'confirmed'

    const learned = learnFromEdit({
      txn: snapshot.txn,
      before: snapshot.decision,
      after: {
        action: result.action,
        categoryId: result.categoryId,
        merchant: result.merchant,
      },
    })

    if (learned.rules.length > 0) {
      void this.rememberRules(learned.rules).then(() => {
        new Notice(t('revi.rv.remembered'))
      })
    }

    this.persistDecisions()
    // 编辑弹窗关掉后回原位置：整页重建会把滚动位置夹成 0
    this.renderKeepingScroll()
  }

  /**
   * 写规则。同一个商户反复改只会覆盖同一条，不会把 rules.jsonl 越攒越大。
   *
   * 配额只在「已经满额且换了批次」时拦；本批第一次超额仍然照记，
   * 否则一批里记到一半停下，剩下的商户下次还是不认识。
   */
  private async rememberRules(rules: Rule[]): Promise<void> {
    if (rules.length === 0) return

    const batchId = this.current()?.batch.id ?? ''
    for (const rule of rules) {
      if (rule.scope.type === 'merchant') {
        const verdict = this.judgeQuota(rule, batchId)
        if (verdict === 'blocked') {
          openUnlock(this.plugin.app, 'rules')
          return
        }
      }
      try {
        await this.plugin.repo.putRule(rule)
      } catch {
        new Notice(t('revi.notice.ruleFail'))
        return
      }
    }
    await this.reloadRules()
  }

  private judgeQuota(rule: Rule, batchId: string): 'ok' | 'blocked' {
    const overflow = this.plugin.settings.ruleOverflowBatchId
    const existing = this.rules.some((item) => item.id === rule.id)
    if (existing) return 'ok'

    const status = ruleQuotaStatus({
      rules: this.rules,
      batchId,
      paid: isPaid(),
      overflowBatchId: overflow === '' ? null : overflow,
    })
    if (!status.full) return 'ok'
    if (status.blocked) return 'blocked'

    // 本批第一次超额：记下这一批，本批后面不再拦
    this.plugin.settings.ruleOverflowBatchId = batchId
    void this.plugin.saveSettings()
    return 'ok'
  }

  private quotaState(): RuleQuotaStatus {
    const overflow = this.plugin.settings.ruleOverflowBatchId
    return ruleQuotaStatus({
      rules: this.rules,
      batchId: this.current()?.batch.id ?? '',
      paid: isPaid(),
      overflowBatchId: overflow === '' ? null : overflow,
    })
  }

  // ============================================================
  // 菜单（外壳顶栏的「更多」里调用）
  // ============================================================

  /** 有没有待审的批次：没有时外壳不该显示审核那一段菜单 */
  hasBatch(): boolean {
    return this.current() !== null
  }

  /** 菜单上要显示的两个数字 */
  menuCounts(): { failed: number; changes: number } {
    const result = this.current()
    if (result === null) return { failed: 0, changes: 0 }
    return {
      failed: result.failedRows.length,
      changes: this.changes.filter((change) => change.batchId === result.batch.id).length,
    }
  }

  /**
   * 审核页的批量动作入口。
   *
   * 以前是页面里自己的「⋯」菜单，现在整条标题行去掉了，
   * 这些动作并到外壳顶栏那个「⋯」里，中间用一条分割线和外壳动作分开。
   */
  runMenuAction(action: ReviewMenuAction): void {
    this.runMenu(action)
  }

  private runMenu(action: ReviewMenuAction): void {
    const result = this.current()
    if (result === null) return

    switch (action) {
      case 'aiReview':
        void this.runAiReview()
        return
      case 'failed':
        new FailureListModal(this.app, this.plugin, result.batch, result.failedRows).open()
        return
      case 'changes':
        this.openChangesPanel(result)
        return
      case 'screenshot':
        this.plugin.openEntryModal('screenshot')
        return
      case 'manual':
        this.plugin.openEntryModal('manual')
        return
      case 'importMore':
        this.plugin.pickFile()
        return
      case 'abandon':
        void this.abandon(result)
        return
    }
  }

  private openChangesPanel(result: ImportResult): void {
    const items = this.changes.filter((change) => change.batchId === result.batch.id)
    new ReviewInfoModal(this.app, {
      title: t('revi.rv.menu.changes', { n: items.length }),
      sub: t('revi.changes.hint'),
      build: (body) => {
        if (items.length === 0) {
          body.createDiv({ cls: 'bz-rv-empty', text: t('revi.changes.none') })
          return
        }
        for (const change of items) {
          const card = body.createDiv({ cls: 'bz-rv-meta' })
          const title = card.createDiv()
          title.createEl('b', {
            text:
              [change.before.merchant, change.after.merchant].find(
                (value): value is string => typeof value === 'string' && value !== '',
              ) ?? t('detail.noMerchant'),
          })
          card.createDiv({ text: describeChange(change) })

          const ops = card.createDiv({ cls: 'bz-rv-card-ops' })
          button(ops, {
            label: t('revi.changes.apply'),
            size: 'sm',
            variant: 'ink',
            onClick: () => void this.applyChange(change),
          })
          button(ops, {
            label: t('revi.changes.ignore'),
            size: 'sm',
            variant: 'quiet',
            onClick: () => void this.ignoreChange(change),
          })
        }
      },
    }).open()
  }

  private async applyChange(change: ChangeRecord): Promise<void> {
    const outcome = await applyChanges(this.plugin.repo, [change])
    if (outcome.applied === 0) {
      new Notice(t('revi.notice.changeDone'))
    } else {
      new Notice(
        t(change.kind === 'status_changed' ? 'revi.notice.changeRefund' : 'revi.notice.changeUpdated'),
      )
      await this.plugin.pairRefundsNow()
    }
    await this.reloadChanges()
    this.render()
    void this.plugin.refreshViews()
  }

  private async ignoreChange(change: ChangeRecord): Promise<void> {
    await this.plugin.repo.updateChange(change.id, { state: 'ignored' })
    this.changes = this.changes.filter((item) => item.id !== change.id)
    this.render()
  }

  private async abandon(result: ImportResult): Promise<void> {
    const ok = await confirmAction(this.app, {
      title: t('confirm.abandon.title'),
      body: t('confirm.abandon.body', { n: result.decisions.length }),
      confirmLabel: t('confirm.abandon.ok'),
      danger: true,
      icon: 'trash',
    })
    if (!ok) return
    await this.finishBatch(result, 'review')
  }

  // ============================================================
  // AI
  // ============================================================

  /** 黄档抬头那个小按钮：按商户问一次，不按笔数花钱 */
  private async runAiMerchant(): Promise<void> {
    if (this.plugin.isAiRunning) {
      new Notice(t('revi.notice.aiBusy'))
      return
    }

    const groups = this.groupsFor('yellow')
    const total = groups.length
    this.aiRunning = { done: 0, total }
    this.render()

    try {
      await this.plugin.runAiClassify(
        (done, count) => {
          this.aiRunning = { done, total: count }
          this.render()
        },
        'unknown',
        this.current() ?? undefined,
      )

      this.aiSummary = t('revi.rv.ai.done', { n: total })
    } catch (error) {
      new Notice(
        t('revi.notice.aiFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    } finally {
      this.aiRunning = null
      this.render()
    }
  }

  private async runAiReview(): Promise<void> {
    if (this.plugin.isAiRunning) {
      new Notice(t('revi.notice.aiBusy'))
      return
    }

    try {
      const outcome = await this.plugin.runAiClassify(
        () => {
          /* 页面级复核没有进度条，跑完一次性看结果 */
        },
        'all',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice(t('revi.notice.noRows'))
        return
      }
      this.render()
      new Notice(t('revi.notice.aiDiff'))
    } catch (error) {
      new Notice(
        t('revi.notice.aiFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  // ============================================================
  // 退款挂接
  // ============================================================

  private openRefundPicker(txnId: string, anchor: HTMLElement): void {
    const txn = this.txns.get(txnId)
    if (txn === undefined) return
    this.toggleRefundPicker(anchor, txn)
  }

  /** 挂接选择器：列出最近 200 笔支出，点一笔就挂上 */
  private toggleRefundPicker(anchor: HTMLElement, txn: Txn): void {
    const existing = anchor.parentElement?.querySelector('.bz-refund-picker')
    if (existing instanceof HTMLElement) {
      existing.remove()
      return
    }

    const picker = createPage(createDiv(), 'bz-refund-picker')
    const host = anchor.parentElement ?? anchor
    host.appendChild(picker)

    const search = picker.createEl('input', { cls: 'bz-input', type: 'text' })
    search.placeholder = t('revi.refundLink.search')
    const list = picker.createDiv({ cls: 'bz-refund-list' })

    const paint = (keyword: string): void => {
      list.empty()
      const needle = keyword.trim().toLowerCase()
      const matches = this.expenseEntries
        .filter((entry) =>
          needle === ''
            ? true
            : `${entry.merchant} ${entry.date} ${(entry.amountCents / 100).toFixed(2)}`
                .toLowerCase()
                .includes(needle),
        )
        .slice(0, 20)

      if (matches.length === 0) {
        list.createDiv({ cls: 'bz-muted', text: t('revi.refundLink.empty') })
        return
      }

      for (const entry of matches) {
        const row = list.createDiv({ cls: 'bz-refund-option' })
        row.createSpan({ text: `${entry.merchant} ${entry.date.slice(5)}` })
        row.createSpan({ cls: 'bz-muted', text: `¥${(entry.amountCents / 100).toFixed(2)}` })
        row.addEventListener('click', () => {
          this.refundLinks.set(txn.id, entry.id)
          picker.remove()
          this.render()
        })
      }
    }

    search.addEventListener('input', () => paint(search.value))
    paint('')
  }

  /**
   * 提交之后挂接用户手动指定的退款。
   *
   * 必须在 commit 之后：挂接的是「已入库的退款条目」，提交前它还不存在。
   * 旧实现把支出 entry id 和待入库的 txn id 反着传给 linkRefund，
   * 必然失败，调用点还不看返回值（P1-12）。失败要逐条告诉用户原因。
   */
  private async applyRefundLinks(
    result: ImportResult,
    decisions: readonly Decision[],
  ): Promise<void> {
    if (this.refundLinks.size === 0) return

    // 用户后来把某笔退款改成「删」的，不要再去挂
    const accepted = new Set(
      decisions
        .filter((decision) => decision.action === 'accept' && decision.state === 'confirmed')
        .map((decision) => decision.txnId),
    )
    const requests = [...this.refundLinks]
      .filter(([txnId]) => accepted.has(txnId))
      .map(([txnId, expenseEntryId]) => ({ txnId, expenseEntryId }))
    if (requests.length === 0) return

    const outcome = await linkRefundsAfterCommit(this.plugin.repo, result.batch.id, requests)
    for (const failure of outcome.failed) {
      const key =
        failure.reason === 'missing-parent'
          ? 'revi.notice.refundLink.missing'
          : failure.reason === 'over-limit'
            ? 'revi.notice.refundLink.over'
            : 'revi.notice.refundLink.notWritten'
      new Notice(t(key))
    }
  }

  // ============================================================
  // 提交
  // ============================================================

  /** 提交前给用户看的账：写几笔、三类金额、多少笔不写 */
  private submitPreview(): {
    count: number
    out: number
    income: number
    refund: number
    drop: number
  } {
    let count = 0
    let out = 0
    let income = 0
    let refund = 0
    let drop = 0
    for (const decision of this.decisions) {
      const tier = this.tierOfRow(decision)
      const writes =
        decision.action === 'accept' && (tier === 'green' || decision.state === 'confirmed')
      if (!writes) {
        if (decision.action === 'drop') drop += 1
        continue
      }
      const txn = this.txns.get(decision.txnId)
      if (txn === undefined) continue
      count += 1
      if (txn.flowType === 'expense') out += txn.amountCents
      else if (txn.flowType === 'income') income += txn.amountCents
      else if (txn.flowType === 'refund') refund += txn.amountCents
    }
    return { count, out, income, refund, drop }
  }

  /**
   * 判断档「一键确认」。
   *
   * 直接落库太粗暴：这一档里既有已经分好类的餐饮，也有落回「其他」的杂项。
   * 先按当前分类报一份分布，用户看到「其他 37 笔」就知道该不该先改分类。
   */
  private async bulkConfirmYellow(): Promise<void> {
    const pending = this.decisions.filter(
      (decision) => this.tierOfRow(decision) === 'yellow' && decision.state !== 'confirmed',
    )
    if (pending.length === 0) return

    const byCategory = new Map<string, number>()
    for (const decision of pending) {
      const txn = this.txns.get(decision.txnId)
      const label =
        txn === undefined
          ? t('revi.rv.edit.category')
          : this.categoryLabelOf(txn.categoryId) || t('revi.rv.edit.category')
      byCategory.set(label, (byCategory.get(label) ?? 0) + 1)
    }
    const listed = [...byCategory.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, n]) => t('revi.submit.catItem', { label, n }))
      .join(t('common.listSep'))

    const out = pending.filter((decision) => {
      const txn = this.txns.get(decision.txnId)
      return txn !== undefined && txn.flowType === 'expense'
    }).length
    const income = pending.length - out

    const ok = await confirmAction(this.app, {
      title: t('revi.submit.yellowTitle', { n: pending.length }),
      body: t('revi.submit.yellowBody', { cat: listed, out, in: income }),
      confirmLabel: t('revi.rv.bulk.yellow.confirm', { n: pending.length }),
    })
    if (!ok) return

    for (const decision of pending) decision.state = 'confirmed'
    this.persistDecisions()
    this.render()
  }

  private async submit(): Promise<void> {
    // 必须用「当前正在看的那一批」：用户可以切到前面批次再提交，
    // 用 lastImport（最后导入的一批）会把没审的那批移出队列、当前批却不写入。
    const result = this.current()
    if (!result) return

    const items = this.decisions.map((decision) => ({
      tier: this.tierOfRow(decision),
      state: decision.state,
    }))
    if (!canSubmit(items)) {
      let yellow = 0
      let orange = 0
      let red = 0
      for (const decision of this.decisions) {
        const tier = this.tierOfRow(decision)
        if (decision.state === 'confirmed' || tier === 'green') continue
        if (tier === 'yellow') yellow += 1
        else if (tier === 'orange') orange += 1
        else if (tier === 'red') red += 1
      }
      // 只报真正挡路的档：清完的那一档挂个「留意 0 笔」只会让人以为自己漏看
      // 了什么，三段全塞进一条 toast 还会在 390 宽下顶到状态栏。
      const parts: string[] = []
      if (yellow > 0) parts.push(t('revi.notice.unconfirmedYellow', { n: yellow }))
      if (orange > 0) parts.push(t('revi.notice.unconfirmedOrange', { n: orange }))
      if (red > 0) parts.push(t('revi.notice.unconfirmedRed', { n: red }))
      new Notice(t('revi.notice.unconfirmedDetail', { parts: parts.join(t('common.listSep')) }))
      return
    }

    const preview = this.submitPreview()
    const ok = await confirmAction(this.app, {
      title: t('revi.submit.confirmTitle', { n: preview.count }),
      body: t('revi.submit.confirmBody', {
        out: formatCents(preview.out),
        in: formatCents(preview.income),
        refund: formatCents(preview.refund),
        drop: preview.drop,
      }),
      confirmLabel: t('revi.rv.submit'),
    })
    if (!ok) return

    // 绿区不需要人工确认：提交时补成 confirmed，否则 commitDecisions 只写 confirmed
    // 的条目，全绿批次会「提交成功、写入 0 笔」。
    const decisions = this.decisions.map((decision) =>
      this.tierOfRow(decision) === 'green' && decision.state !== 'confirmed'
        ? { ...decision, state: 'confirmed' as const }
        : decision,
    )

    const submitButton = this.contentEl.querySelector('.bz-rv-submit')
    const label = submitButton?.querySelector('.bz-rv-submit-label')
    const submitLabel = label?.textContent ?? ''
    if (submitButton instanceof HTMLButtonElement) submitButton.disabled = true

    try {
      const committed = await commitDecisions(
        result.txns,
        decisions,
        this.plugin.repo,
        () => new Date().toISOString(),
        (done, total) => {
          if (label) label.textContent = t('revi.submit.progress', { done, total })
        },
      )
      if (committed.added > 0) {
        // 先落用户指定的挂接，再让自动配对补剩下的
        await this.applyRefundLinks(result, decisions)
        await this.plugin.pairRefundsNow()
      }

      // 红档选「以这次为准」：把新值写回库里那一条。
      // commit 按 dedupKey 复核会跳过重复，不能指望它再写一条——
      // 不显式应用变更，用户选了也等于数据照旧（P0-1）。
      const resolutions = conflictChangesToApply(
        this.changes.filter((change) => change.batchId === result.batch.id),
        decisions,
      )
      if (resolutions.length > 0) {
        await applyChanges(this.plugin.repo, resolutions)
        await this.reloadChanges()
        new Notice(t('revi.notice.conflictApplied', { n: resolutions.length }))
      }

      // 没入库的账单独留档：账单页「已忽略」靠它搜索与恢复，判错能改回来
      const dropped = buildDroppedRecords(result.txns, decisions, new Date().toISOString())
      if (dropped.length > 0) await this.plugin.repo.putDropped(dropped)
      new Notice(t('revi.notice.committed', { n: committed.added }))
      await this.finishBatch(result, 'bills')
      // 账单页/分析页可能正开着，数据变了必须重算
      void this.plugin.refreshViews()
    } catch (error) {
      new Notice(
        t('revi.notice.commitFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
      if (submitButton instanceof HTMLButtonElement) {
        submitButton.disabled = false
      }
      if (label) label.textContent = submitLabel
    }
  }

  /**
   * 一批的收尾：从待审队列移除、清掉本地渲染状态、切到下一批或账单页。
   *
   * 提交和「放弃本批」走同一条路：队列里的批次必须真正移除，
   * 否则下次打开审核页又冒出已经处理过的数据。
   */
  private async finishBatch(result: ImportResult, next: 'bills' | 'review'): Promise<void> {
    // 这一批没处理的变更随批次一起作废，避免留成永远没人看的孤儿记录
    for (const change of this.changes.filter((item) => item.batchId === result.batch.id)) {
      await this.plugin.repo.updateChange(change.id, { state: 'ignored' })
    }
    this.changes = this.changes.filter((item) => item.batchId !== result.batch.id)

    await this.plugin.removePendingImport(result.batch.id)
    this.rendered = null
    this.decisions = []
    this.txns.clear()
    this.decisionByTxnId.clear()
    this.conflictEntries.clear()
    this.candidateEntries.clear()

    const left = this.plugin.pendingImports.length
    this.batchIndex = Math.min(this.batchIndex, Math.max(0, left - 1))
    // 下一批也可能有冲突行和候选：按新批次重读，别让用户看到「库里那条读不到」
    await this.reloadConflictEntries()
    await this.reloadCandidateEntries()
    this.render()
    void this.plugin.refreshViews()

    if (next === 'bills' && left === 0) void this.host.go('bills')
  }

  // ============================================================
  // 空态
  // ============================================================

  private renderEmpty(root: HTMLElement): void {
    const page = createPage(root, 'bz-rv-page')

    emptyState(page, {
      icon: 'receipt',
      title: t('revi.empty.import.title'),
      desc: t('revi.empty.import.desc'),
      actions: (host) => {
        button(host, {
          label: t('revi.rv.empty.import'),
          variant: 'accent',
          onClick: () => this.plugin.pickFile(),
        })
        button(host, {
          label: t('revi.btn.screenshot'),
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: t('revi.btn.manual'),
          variant: 'quiet',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
      },
    })
  }
}
