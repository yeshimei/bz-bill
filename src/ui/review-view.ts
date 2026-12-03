import { Notice } from 'obsidian'

import {
  FREE_MERCHANT_RULES,
  judgeRuleQuota,
  ruleQuotaStatus,
  type RuleQuotaStatus,
} from '../core/classify/quota'
import type { ChangeRecord, Decision, Entry, ReviewTier, Rule, Txn } from '../core/model/types'
import { commitDecisions } from '../core/pipeline/commit'
import type { ImportResult } from '../core/pipeline/index'
import { applyChanges } from '../core/change/apply'
import { canSubmit, groupByMerchant, tierOf } from '../core/review/index'
import type { MerchantGroup } from '../core/review/index'
import { buildDroppedRecords } from '../core/review/dropped'
import { planReviewBatches, type ReviewBatchPlan } from '../core/review/batch-plan'
import { sha1Hex } from '../core/util/sha1'
import { isChineseUI, locale, t, type MsgKey } from '../i18n/strings'
import { currencyUnit } from '../core/ledger/currency'
import { isPaid } from '../license/entitlement'
import type BzBillPlugin from '../main'
import {
  dropReasonText,
  formatCents,
  formatShortTime,
  formatSigned,
  sourceName,
} from './format'
import {
  button,
  createPage,
  emptyState,
  pageHead,
  stat,
  type ChipSpec,
} from './kit'
import { Pane, type ShellHost } from './pane'
import { confirmAction } from './confirm-modal'
import { FailureListModal } from './failure-list-modal'
import { TxnEditModal } from './txn-edit-modal'
import { openUnlock } from './unlock-modal'
import { AutoList } from './autolist'
import { CHANGES_BATCH } from './list-window'

/**
 * 没有信息量的交易描述：中英文账单都常见。
 *
 * 匹配时原文与小写各比一次，英文首字母大写的 "Consumption" 也能滤掉；
 * 只影响第二行要不要显示这句描述，不改变任何账目数据。
 */
const NOISY_DESC = new Set([
  '消费', '支出', '收入', '其他', '交易', '转账', '退款',
  'consumption', 'expense', 'payment', 'income', 'other', 'transaction', 'transfer', 'refund',
])

/**
 * 规则 ID 的稳定后缀。
 *
 * 用商户名的哈希而不是时间戳：同一个商户反复确认必须落到**同一条**规则上，
 * 否则 `rules.jsonl` 会被同一个商户名堆出几十条互相打架的记录。
 */
function hashKey(value: string): string {
  return sha1Hex(value).slice(0, 12)
}

/**
 * 用户亲手选分类后的置信度。
 *
 * 卡在 0.85：绿区门槛是 0.9，所以卡片留在黄区，用户可以继续改、可以点「确认本组」。
 * 设成 1 的后果是卡片当场从黄区消失，用户刚点完下拉就找不到刚才那一组了。
 */
const USER_PICKED_CONFIDENCE = 0.85

const TIER_META: Record<
  ReviewTier,
  { titleKey: MsgKey; hintKey: MsgKey; icon: string; tone: string }
> = {
  green: { titleKey: 'revi.tier.green.title', hintKey: 'revi.tier.green.hint', icon: '✓', tone: '' },
  orange: { titleKey: 'revi.tier.orange.title', hintKey: 'revi.tier.orange.hint', icon: '!', tone: 'is-info' },
  yellow: { titleKey: 'revi.tier.yellow.title', hintKey: 'revi.tier.yellow.hint', icon: '?', tone: 'is-warn' },
  red: { titleKey: 'revi.tier.red.title', hintKey: 'revi.tier.red.hint', icon: '×', tone: 'is-warn' },
}

const ACTION_LABEL_KEYS: Record<Decision['action'], MsgKey> = {
  accept: 'revi.action.accept',
  merge: 'revi.action.merge',
  drop: 'revi.action.drop',
  unknown: 'revi.action.unknown',
}

function actionLabel(action: Decision['action']): string {
  const key = ACTION_LABEL_KEYS[action]
  return key ? t(key) : action
}

/** 变更记录的一句话说明，用户不需要看到字段名 */
function describeChange(change: ChangeRecord): string {
  if (change.kind === 'amount_changed') {
    return t('revi.change.amount', {
      before: formatCents(Number(change.before.amountCents)),
      after: formatCents(Number(change.after.amountCents)),
    })
  }
  if (change.kind === 'direction_changed') {
    const dir = (value: unknown): string =>
      t(value === 'in' ? 'revi.change.income' : 'revi.change.expense')
    return t('revi.change.direction', { before: dir(change.before.direction), after: dir(change.after.direction) })
  }
  const next = t(change.after.flowType === 'refund' ? 'revi.change.flowAdded' : 'revi.change.flowUpdate')
  const status = t('revi.change.status', {
    before: typeof change.before.sourceStatus === 'string' ? change.before.sourceStatus || '—' : '—',
    after: typeof change.after.sourceStatus === 'string' ? change.after.sourceStatus || '—' : '—',
  })
  /* 中文用全角括号自带间距，英文的圆括号前要一个空格 */
  return status + (isChineseUI() ? '' : ' ') + t('revi.change.note', { text: next })
}

export class ReviewPane extends Pane {
  private decisions: Decision[] = []
  private decisionByTxnId = new Map<string, Decision>()
  private txns = new Map<string, Txn>()
  private renderedFor: ImportResult | null = null
  /** 当前查看第几批；导入多份文件时不会互相顶掉 */
  private batchIndex = 0
  /** 本次导入检测到的平台侧变更（金额/状态/方向），按批次过滤后显示 */
  private changes: ChangeRecord[] = []
  /** 变更记录自动加载；每次重绘先销毁 */
  private changeAutos: { destroy: () => void }[] = []
  /** 黄区/列表自动加载；每次重绘先销毁 */
  private reviewAutos: { destroy: () => void }[] = []
  /** 「这批没有需要新增的账目」空态下，用户点了「看明细」就强制渲染明细 */
  private showEmptyDetail = false
  /** 拖拽监听只绑一次：contentEl 复用，重复 addEventListener 会让一次拖拽触发 N 次导入 */
  private dropBound = false
  /** 上一轮 AI 的结果摘要，常驻在 AI 栏里——Notice 两秒就消失，用户回头看不到 */
  private aiSummary: string | null = null
  /** 规则快照：配额判定的条数从这里读，渲染是同步的不能在 render 里现查 */
  private rules: Rule[] = []
  /**
   * 审核分批计划。每批只渲染一段决策，提交/撤销仍是整批。
   * 计划按「当前 ImportResult + 当时的决策」缓存，切批或改分类时不重排。
   */
  private batchPlan: ReviewBatchPlan | null = null
  private planFor: ImportResult | null = null
  private planIndex = 0

  /**
   * 审核时手动指定的退款挂接：txnId → 已入库支出 Entry id。
   * 只在提交时写库；不落盘，切走再回来会丢，但自动配对能兜底。
   */
  private refundLinks = new Map<string, string>()
  /** 可关联的支出（已入库），挂接选择器从这里取 */
  private expenseEntries: Entry[] = []

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    if (this.plugin.pendingImports.length === 0) {
      this.plugin.pendingImports = await this.plugin.restoreImports()
      this.batchIndex = Math.max(0, this.plugin.pendingImports.length - 1)
    }
    await this.reloadChanges()
    await this.reloadRules()
    await this.reloadExpenseEntries()
    this.render()
  }

  /** 退款挂接的候选：已入库支出，按发生时间倒序取最近 200 笔 */
  private async reloadExpenseEntries(): Promise<void> {
    try {
      const entries = await this.plugin.repo.listEntries()
      this.expenseEntries = entries
        .filter((entry) => entry.flowType === 'expense')
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, 200)
    } catch {
      this.expenseEntries = []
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

  /** 当前批；索引越界时退回最后一批，删批次后不会白屏 */
  private current(): ImportResult | null {
    const batches = this.plugin.pendingImports
    if (batches.length === 0) return null
    const index = Math.min(Math.max(0, this.batchIndex), batches.length - 1)
    return batches[index] ?? null
  }

  render(): void {
    for (const auto of this.reviewAutos) auto.destroy()
    this.reviewAutos = []
    for (const auto of this.changeAutos) auto.destroy()
    this.changeAutos = []
    const root = this.contentEl
    root.addClass('bz-bill-review')

    const result = this.current()
    if (!result) {
      this.renderEmpty(root)
      return
    }

    if (this.renderedFor !== result) {
      this.renderedFor = result
      // 直接引用 batch 里的 decision 对象：关掉标签页再打开时，用户的修改不能丢
      this.decisions = [...result.decisions]
      this.decisionByTxnId = new Map(this.decisions.map((decision) => [decision.txnId, decision]))
      this.txns = new Map(result.txns.map((txn) => [txn.id, txn]))
    }

    const plan =
      this.planFor === result && this.batchPlan !== null
        ? this.batchPlan
        : planReviewBatches(this.decisions, this.txns, this.plugin.settings.reviewBatchSize)
    if (this.planFor !== result) this.planIndex = 0
    this.planFor = result
    this.batchPlan = plan

    const page = createPage(root)
    this.renderHeader(page, result)
    this.renderQuotaBar(page)
    this.renderChanges(page, result)
    this.renderBatchBar(page, result)
    this.renderBatchStrip(page, plan)
    this.renderAiReview(page)

    // 整批都没有要新增的账目时，不要装作有 995 笔待审核；
    // 但必须留一个「看明细」的入口，否则用户想把某笔改回「录入」都没有路。
    // 判断要用实时状态：用户把 accept 全改成 drop 之后也应该进空态。
    const nothingToAdd = this.decisions.every((decision) => decision.action === 'drop')
    if (nothingToAdd && !this.showEmptyDetail) {
      this.renderNothingToAdd(page, result)
      this.renderFooter(page)
      return
    }

    this.renderSections(page, plan.batches[this.planIndex] ?? [])
    this.renderFooter(page)
  }

  private renderNothingToAdd(page: HTMLElement, result: ImportResult): void {
    emptyState(page, {
      icon: 'check',
      title: t('revi.empty.nothing.title', { n: result.decisions.length }),
      desc: t('revi.empty.nothing.desc', { file: result.batch.fileName }),
      actions: (host) => {
        button(host, {
          label: t('revi.empty.nothing.detail'),
          variant: 'quiet',
          onClick: () => {
            this.showEmptyDetail = true
            this.render()
          },
        })
        button(host, {
          label: t('revi.empty.nothing.bills'),
          variant: 'ink',
          onClick: () => {
            void this.finishBatch(result, 'bills')
          },
        })
      },
    })
  }

  private renderEmpty(root: HTMLElement): void {
    const page = createPage(root)

    emptyState(page, {
      icon: 'receipt',
      title: t('revi.empty.import.title'),
      desc: t('revi.empty.import.desc'),
      actions: (host) => {
        button(host, {
          label: t('revi.empty.import.choose'),
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
        button(host, {
          label: t('revi.empty.import.screenshot'),
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: t('revi.empty.import.manual'),
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
      },
      footnote: t('revi.empty.import.footnote'),
    })

    if (!this.dropBound) {
      this.dropBound = true
      root.addEventListener('dragover', this.onDragOver)
      root.addEventListener('drop', this.onDrop)
    }
  }

  private readonly onDragOver = (event: DragEvent): void => {
    event.preventDefault()
  }

  private readonly onDrop = (event: DragEvent): void => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    void (async () => {
      try {
        const buffer = await file.arrayBuffer()
        const imported = await this.plugin.importFromBytes(file.name, new Uint8Array(buffer))
        new Notice(t('revi.notice.parsed', { n: imported.stats.parsed }))
        this.renderedFor = null
        this.render()
      } catch (error) {
        new Notice(
          t('revi.notice.importFail', {
            reason: error instanceof Error ? error.message : String(error),
          }),
        )
      }
    })()
  }

  private counts(): Record<Decision['action'], number> {
    const counts: Record<Decision['action'], number> = {
      accept: 0,
      merge: 0,
      drop: 0,
      unknown: 0,
    }
    for (const decision of this.decisions) counts[decision.action] += 1
    return counts
  }

  /** 决策变更落盘（防抖 300ms）：改一笔写一次盘，1000 笔会卡 */
  private persistTimer: number | null = null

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

  /** 需要用户再确认一次才能提交的笔数 */
  private waitingCount(): number {
    return this.decisions.filter(
      (decision) => tierOf(decision) !== 'green' && decision.state !== 'confirmed',
    ).length
  }

  /**
   * 平台侧变更：同一笔在两次导出之间金额/方向/状态变了。
   *
   * 只提示、不自动改：先导成功、后退款的情况，用户需要看到「原消费还在，
   * 退款另记一条冲销」，而不是原来的支出凭空消失。
   */
  private renderChanges(page: HTMLElement, result: ImportResult): void {
    for (const auto of this.changeAutos) auto.destroy()
    this.changeAutos = []
    const items = this.changes.filter((change) => change.batchId === result.batch.id)
    if (items.length === 0) return

    const section = page.createDiv({ cls: 'bz-changes' })
    const head = section.createDiv({ cls: 'bz-changes-head' })
    head.createSpan({ cls: 'bz-changes-title', text: t('revi.changes.title', { n: items.length }) })
    head.createSpan({ cls: 'bz-muted', text: t('revi.changes.hint') })

    let sentinelEl: HTMLElement | null = null
    const paint = (batch: readonly ChangeRecord[]): void => {
      for (const change of batch) {
        const row = section.createDiv({ cls: 'bz-change' })
        if (sentinelEl) section.insertBefore(row, sentinelEl)
        const text = row.createDiv({ cls: 'bz-change-text' })
        text.createDiv({
          cls: 'bz-change-merchant',
          text: [
            change.before.merchant,
            change.after.merchant,
            t('detail.noMerchant'),
          ].find((v): v is string => typeof v === 'string' && v !== '') ?? '',
        })
        text.createDiv({ cls: 'bz-change-detail', text: describeChange(change) })

        const ops = row.createDiv({ cls: 'bz-change-ops' })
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
    }
    paint(items.slice(0, CHANGES_BATCH))
    if (items.length > CHANGES_BATCH) {
      const sentinel = section.createDiv({ cls: 'bz-auto-sentinel' })
      sentinelEl = sentinel
      const auto = new AutoList<ChangeRecord>({
        host: section,
        sentinel,
        items,
        start: CHANGES_BATCH,
        batch: CHANGES_BATCH,
        render: paint,
      })
      this.changeAutos.push({ destroy: () => auto.destroy() })
    }
  }

  private async applyChange(change: ChangeRecord): Promise<void> {
    const result = await applyChanges(this.plugin.repo, [change])
    if (result.applied === 0) {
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

  /** AI 复核整批：只标分歧，不覆盖用户已选的分类 */
  private renderAiReview(page: HTMLElement): void {
    if (!this.plugin.aiConfigured()) return

    const bar = page.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const btn = button(host, {
      label: t('revi.ai.review'),
      variant: 'quiet',
      size: 'sm',
      onClick: () => void this.runAiReview(btn),
    })
    bar.createSpan({
      cls: 'bz-ai-note',
      text: t('revi.ai.reviewHint'),
    })
  }

  private async runAiReview(buttonEl: HTMLButtonElement): Promise<void> {
    if (this.plugin.isAiRunning) {
      new Notice(t('revi.notice.aiBusy'))
      return
    }
    buttonEl.disabled = true
    buttonEl.setText(t('revi.ai.reviewing'))
    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => buttonEl.setText(t('revi.ai.reviewingN', { done, total })),
        'all',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice(t('revi.notice.noRows'))
        return
      }
      this.renderedFor = null
      this.decisions = []
      this.txns.clear()
      this.decisionByTxnId.clear()
      this.render()
      new Notice(t('revi.notice.aiDiff'))
    } catch (error) {
      new Notice(
        t('revi.notice.aiFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    } finally {
      buttonEl.disabled = false
      buttonEl.setText(t('revi.ai.review'))
    }
  }

  /** 多批共存时的切换条；只有一批时不占地方 */
  private renderBatchBar(page: HTMLElement, current: ImportResult): void {
    const batches = this.plugin.pendingImports
    if (batches.length <= 1) return

    const bar = page.createDiv({ cls: 'bz-batch-bar' })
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
      if (batch.batch.id === current.batch.id) option.selected = true
    })

    select.addEventListener('change', () => {
      this.batchIndex = Number(select.value)
      this.renderedFor = null
      this.decisions = []
      this.txns.clear()
      this.decisionByTxnId.clear()
      this.render()
    })
  }

  /**
   * 规则配额状态。
   *
   * 三个数：用了几条、是不是满了、这一批是不是「放行批」。
   * 满额只影响界面默认值与点下去之后的行为，不挡分类确认。
   */
  private quotaState(): RuleQuotaStatus {
    const overflow = this.plugin.settings.ruleOverflowBatchId
    return ruleQuotaStatus({
      rules: this.rules,
      batchId: this.current()?.batch.id ?? '',
      paid: isPaid(),
      overflowBatchId: overflow === '' ? null : overflow,
    })
  }

  /**
   * 规则满额时的常驻横幅。
   *
   * 为什么是横幅不是 Notice：Notice 两秒就消失，用户还没读完就没了。
   * 这条又必须被读到——它决定了「这一批记不记」与「下一批要不要升级」。
   */
  private renderQuotaBar(page: HTMLElement): void {
    const state = this.quotaState()
    if (!state.full) return

    const bar = page.createDiv({ cls: `bz-rules-bar${state.granted ? ' is-over' : ''}` })
    bar.createDiv({ cls: 'bz-rules-glyph', text: state.granted ? '✓' : '!' })

    const text = bar.createDiv({ cls: 'bz-rules-text' })
    text.createDiv({
      cls: 'bz-rules-title',
      text: state.granted
        ? t('revi.quota.grantedTitle', { n: state.used, limit: FREE_MERCHANT_RULES })
        : t('revi.quota.fullTitle', { limit: FREE_MERCHANT_RULES }),
    })
    text.createDiv({
      cls: 'bz-rules-body',
      text: state.granted ? t('revi.quota.grantedBody') : t('revi.quota.fullBody'),
    })

    button(bar, {
      label: t('revi.quota.viewPlan'),
      size: 'sm',
      onClick: () => openUnlock(this.plugin.app, 'rules'),
    })
  }

  private renderHeader(page: HTMLElement, result: ImportResult): void {
    const counts = this.counts()
    const waiting = this.waitingCount()
    const chips: ChipSpec[] = [
      { label: sourceName(result.batch.source), dot: true },
      { label: result.batch.fileName },
    ]
    if (result.batch.periodFrom !== undefined && result.batch.periodTo !== undefined) {
      chips.push({ label: `${result.batch.periodFrom} — ${result.batch.periodTo}` })
    }
    chips.push({ label: t('revi.chip.count', { n: this.decisions.length }) })

    const failed = result.failedRows.length
    pageHead(page, {
      eyebrow: t('revi.head.eyebrow'),
      title: t('revi.head.title', { n: this.decisions.length }),
      accent: waiting > 0 ? t('revi.head.accentWaiting', { n: waiting }) : t('revi.head.accentAll'),
      lede: failed > 0 ? t('revi.head.ledeFailed', { n: failed }) : t('revi.head.ledeNormal'),
      chips,
      actions: (host) => {
        if (failed > 0) {
          button(host, {
            label: t('revi.head.viewFailed', { n: failed }),
            icon: 'alert',
            onClick: () => {
              new FailureListModal(this.app, this.plugin, result.batch, result.failedRows).open()
            },
          })
        }
        button(host, {
          label: t('revi.btn.screenshot'),
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: t('revi.btn.manual'),
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
        button(host, {
          label: t('revi.btn.importMore'),
          icon: 'download',
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
      },
    })

    const stats = page.createDiv({ cls: 'bz-stats' })
    stat(stats, t('revi.stat.accept'), counts.accept, 'accept')
    stat(stats, t('revi.stat.merge'), counts.merge, 'merge')
    stat(stats, t('revi.stat.drop'), counts.drop, 'drop')
    stat(stats, t('revi.stat.unknown'), counts.unknown, 'unknown')
  }

  /**
   * 分批审核条：一次只铺一批，同商户不拆。
   *
   * 不是「分批提交」——提交仍按整批走，这里只控制屏幕上画多少行。
   * 一年 682 笔一次全建 DOM，手机端会直接卡住。
   */
  private renderBatchStrip(page: HTMLElement, plan: ReviewBatchPlan): void {
    if (plan.batches.length <= 1) return

    const indexes = plan.batches[this.planIndex] ?? []
    const merchants = new Set(
      indexes
        .map((index) => this.txns.get(this.decisions[index]!.txnId)?.merchantKey ?? '')
        .filter((key) => key !== ''),
    )

    const strip = page.createDiv({ cls: 'bz-review-batches' })
    const text = strip.createDiv({ cls: 'bz-review-batch-text' })
    text.createSpan({
      cls: 'bz-review-batch-index',
      text: t('revi.batches.index', { i: this.planIndex + 1, n: plan.batches.length }),
    })
    text.createSpan({
      cls: 'bz-review-batch-meta',
      text: t('revi.batches.meta', { count: indexes.length, merchants: merchants.size }),
    })

    const nav = strip.createDiv({ cls: 'bz-review-batch-nav' })
    button(nav, {
      label: t('revi.batches.prev'),
      size: 'sm',
      variant: 'quiet',
      disabled: this.planIndex === 0,
      onClick: () => {
        if (this.planIndex === 0) return
        this.planIndex -= 1
        this.render()
      },
    })
    button(nav, {
      label: t('revi.batches.next'),
      size: 'sm',
      variant: 'quiet',
      disabled: this.planIndex >= plan.batches.length - 1,
      onClick: () => {
        if (this.planIndex >= plan.batches.length - 1) return
        this.planIndex += 1
        this.render()
      },
    })
  }

  private renderSections(page: HTMLElement, indexes: readonly number[]): void {
    const buckets = new Map<ReviewTier, Decision[]>([
      ['red', []],
      ['yellow', []],
      ['orange', []],
      ['green', []],
    ])
    for (const index of indexes) {
      const decision = this.decisions[index]
      if (decision === undefined) continue
      buckets.get(tierOf(decision))?.push(decision)
    }

    for (const tier of ['red', 'yellow', 'orange', 'green'] as const) {
      const items = buckets.get(tier) ?? []
      if (items.length === 0) continue
      this.renderSection(page, tier, items)
    }
  }

  private renderSection(page: HTMLElement, tier: ReviewTier, items: Decision[]): void {
    const meta = TIER_META[tier]
    const section = page.createDiv({ cls: `bz-group ${meta.tone}`.trim() })

    const head = section.createDiv({ cls: 'bz-group-head' })
    const left = head.createDiv()
    const title = left.createDiv({ cls: 'bz-group-title' })
    title.createSpan({ cls: 'bz-group-mark', text: meta.icon })
    title.createSpan({ text: t('revi.group.title', { title: t(meta.titleKey), n: items.length }) })

    const confirmed = items.filter((item) => item.state === 'confirmed').length
    title.createSpan({
      cls: 'bz-group-progress',
      text:
        confirmed === items.length
          ? t('revi.group.allConfirmed')
          : t('revi.group.confirmed', { n: confirmed }),
    })
    left.createDiv({ cls: 'bz-group-sub', text: t(meta.hintKey) })

    const headActions = head.createDiv({ cls: 'bz-head-actions' })
    const confirmAll = button(headActions, {
      label: t(tier === 'yellow' ? 'revi.group.confirmAllPicked' : 'revi.group.confirmAll'),
      size: 'sm',
      onClick: () => {
        for (const decision of items) {
          if (decision.state !== 'confirmed') decision.state = 'confirmed'
        }
        this.persistDecisions()
        this.render()
      },
    })
    if (confirmed === items.length) confirmAll.disabled = true

    // 黄区先分组：AI 栏要显示「多少个商户已经有分类了」，得先知道组
    const groups = tier === 'yellow' ? groupByMerchant([...this.txns.values()], items) : []

    // AI 入口必须在列表前面：追加到 section 末尾的话，170 笔卡片会把它挤到页尾
    if (tier === 'yellow') this.renderAiBar(section, items, groups)

    const list = section.createDiv({ cls: 'bz-list' })

    if (tier === 'yellow') {
      this.renderYellowList(list, items, groups)
    } else {
      const collapsed = items.length > 30
      const limit = collapsed ? 8 : items.length
      for (const decision of items.slice(0, limit)) {
        list.appendChild(this.renderRow(decision, tier))
      }

      if (collapsed) {
        // 一次 50 行，而不是「展开其余 475 笔」：后者会一次性建几百个节点，
        // 手机端直接卡住；分批至少让用户能看到自己在往哪走。
        let shown = limit
        const step = 50
        const more = button(section, {
          label: t('revi.group.more', { n: Math.min(step, items.length - shown) }),
          variant: 'quiet',
          size: 'sm',
          cls: 'bz-more',
          onClick: () => {
            const next = items.slice(shown, shown + step)
            for (const decision of next) list.appendChild(this.renderRow(decision, tier))
            shown += next.length
            if (shown >= items.length) more.remove()
            else more.setText(t('revi.group.more', { n: Math.min(step, items.length - shown) }))
          },
        })
      }
    }
  }

  /**
   * 黄色区渲染：先按商户聚成组，再把剩下的逐行画。
   *
   * 分组的价值不是省鼠标，是**让用户只做一次决定**。真实账单里 170 笔
   * 「商户未识别」只对应 81 个商户，逐行审核等于让用户对同一个「天豪」
   * 做 11 次一模一样的判断。
   */
  private renderYellowList(
    list: HTMLElement,
    items: Decision[],
    groups: MerchantGroup[],
  ): void {
    const grouped = new Set<string>()
    for (const group of groups) {
      for (const txnId of group.txnIds) grouped.add(txnId)
    }

    const rest = items.filter((decision) => !grouped.has(decision.txnId))
    type Unit = { kind: 'group'; group: MerchantGroup } | { kind: 'row'; decision: Decision }
    const units: Unit[] = [
      ...groups.map((group): Unit => ({ kind: 'group', group })),
      ...rest.map((decision): Unit => ({ kind: 'row', decision })),
    ]
    let sentinelEl: HTMLElement | null = null
    const paint = (batch: readonly Unit[]): void => {
      for (const unit of batch) {
        const node =
          unit.kind === 'group'
            ? this.renderMerchantGroup(unit.group)
            : this.renderRow(unit.decision, 'yellow')
        if (sentinelEl) list.insertBefore(node, sentinelEl)
        else list.appendChild(node)
      }
    }
    paint(units.slice(0, CHANGES_BATCH))
    if (units.length > CHANGES_BATCH) {
      const sentinel = list.createDiv({ cls: 'bz-auto-sentinel' })
      sentinelEl = sentinel
      const auto = new AutoList<Unit>({
        host: list,
        sentinel,
        items: units,
        start: CHANGES_BATCH,
        batch: CHANGES_BATCH,
        render: paint,
      })
      this.reviewAutos.push({ destroy: () => auto.destroy() })
    }
  }

  /** AI 入口：只在真的有商户名可认时才出现 */
  private renderAiBar(
    section: HTMLElement,
    items: Decision[],
    groups: MerchantGroup[],
  ): void {
    const candidates = items.filter(
      (decision) => decision.issueGroup === 'merchant_unknown' && decision.action === 'accept',
    )
    if (candidates.length === 0) return

    const merchantCount = new Set(
      candidates
        .map((decision) => this.txns.get(decision.txnId))
        .filter((txn): txn is Txn => txn !== undefined && txn.merchantKey !== '')
        .map((txn) => `${txn.flowType}\u0000${txn.merchantKey}`),
    ).size

    // 视图重建（切标签页、重载插件）之后 aiSummary 会丢，从数据里重新数一遍：
    // 用户得能看出来「AI 已经跑过了」，否则会重复点
    const answered = groups.filter((group) => group.categoryId !== undefined).length
    if (answered > 0) {
      const left = groups.length - answered
      this.aiSummary =
        left === 0
          ? t('revi.merchant.allAnswered', { n: answered })
          : t('revi.merchant.partial', { n: answered, left })
    }

    const bar = section.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const aiButton = button(host, {
      label: t('revi.merchant.run'),
      variant: 'ink',
      size: 'sm',
      onClick: () => void this.runAi(aiButton),
    })
    bar.createSpan({
      cls: this.aiSummary === null ? 'bz-ai-note' : 'bz-ai-summary',
      text:
        this.aiSummary === null
          ? t('revi.merchant.hint', { n: merchantCount })
          : this.aiSummary,
    })
  }

  private async runAi(buttonEl: HTMLButtonElement): Promise<void> {
    if (this.plugin.isAiRunning) {
      new Notice(t('revi.notice.aiBusy'))
      return
    }
    buttonEl.disabled = true
    buttonEl.setText(t('revi.merchant.running'))

    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => {
          buttonEl.setText(t('revi.merchant.runningN', { done, total }))
        },
        'unknown',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice(t('revi.notice.noMerchant'))
        return
      }

      const answered = outcome.suggestions.filter((item) => item.categoryId !== null).length
      const total = outcome.suggestions.length
      const left = total - answered
      const cached = outcome.batches === 0 ? t('revi.merchant.cached') : ''
      // 中文括号自带视觉间隔，英文需要一颗空格才不会贴在一起
      const gap = cached === '' || locale() === 'zh' ? '' : ' '
      this.aiSummary =
        left === 0
          ? t('revi.merchant.allAnswered', { n: total }) + gap + cached
          : t('revi.merchant.partial', { n: answered, left }) + gap + cached
      new Notice(t('revi.merchant.filled', { n: answered }))

      for (const warning of outcome.warnings) new Notice(warning)

      // txn / decision 都是新对象了，必须整页重建
      this.renderedFor = null
      this.render()
    } catch (error) {
      new Notice(
        t('revi.notice.aiClassifyFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    } finally {
      buttonEl.disabled = false
      buttonEl.setText(t('revi.merchant.run'))
    }
  }

  /**
   * 一个商户的分组卡片。
   *
   * 组内明细只读：操作一律作用在整组上。想让某一笔走别的分类，
   * 就在下面逐行的列表里改——那是「非 merchant_unknown」的行该做的事。
   */
  private renderMerchantGroup(group: MerchantGroup): HTMLElement {
    const card = createDiv({ cls: 'bz-mgroup' })
    const states = group.txnIds.map((id) => this.decisionByTxnId.get(id)?.state)
    if (states.every((state) => state === 'confirmed')) card.addClass('is-confirmed')

    const head = card.createDiv({ cls: 'bz-mgroup-head' })
    head.createSpan({ cls: 'bz-mgroup-name', text: group.merchant || t('detail.noMerchant') })
    head.createSpan({ cls: 'bz-mgroup-meta', text: t('revi.mgroup.count', { n: group.count }) })
    if (group.uniformCents !== undefined && group.count > 1) {
      head.createSpan({
        cls: 'bz-mgroup-meta',
        text: t('revi.mgroup.uniform', { amount: formatCents(group.uniformCents), cur: currencyUnit() }),
      })
    }
    head.createSpan({
      cls: 'bz-mgroup-meta',
      text: t('revi.mgroup.total', { amount: formatCents(group.totalCents), cur: currencyUnit() }),
    })

    // 只有一笔时不值得展开，直接把时间写在标题行；
    // 多笔的显示「最近一次性发生在哪天」，不展开也能有个时间锚点
    if (group.count === 1) {
      const txn = this.txns.get(group.txnIds[0]!)
      if (txn !== undefined) {
        head.createSpan({ cls: 'bz-mgroup-when', text: formatShortTime(txn.occurredAt) })
      }
    } else {
      head.createSpan({ cls: 'bz-mgroup-when', text: t('revi.mgroup.last', { date: group.lastAt.slice(5, 10) }) })
    }

    const ops = card.createDiv({ cls: 'bz-mgroup-ops' })

    const select = ops.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(select)
    // 组的 categoryId 只在「AI 给了建议」或「用户改过」时才存在，
    // 兜底值 cat_other 不会带上来，所以这里直接用它就行
    select.value = group.subCategoryId ?? group.categoryId ?? ''

    const first = this.decisionByTxnId.get(group.txnIds[0]!)
    if (group.categoryId !== undefined && first?.origin === 'ai') {
      ops.createSpan({ cls: 'bz-ai-tag', text: t('revi.mgroup.aiTag') })
    }

    const remember = ops.createEl('label', { cls: 'bz-remember' })
    const checkbox = remember.createEl('input', { type: 'checkbox' })
    const ruleId = `rule_merchant_${hashKey(group.merchantKey)}`
    const alreadyHasRule = this.rules.some((rule) => rule.id === ruleId)
    const quota = this.quotaState()
    // 满额且这一批还没放行时默认不勾：用户从没点过它，拦点就永远触发不了。
    // 已经有规则的商户不受影响——改分类只覆盖同一条，不涨额度。
    checkbox.checked = alreadyHasRule || !quota.full || quota.granted
    remember.createSpan({ text: t('revi.mgroup.remember') })
    // 窄屏放不下整句，只留「记住」——四个字差 48px，正好决定「展开」换不换行
    remember.createSpan({ text: t('revi.mgroup.rememberThis'), cls: 'bz-hide-narrow' })
    remember.setAttribute('title', t('revi.mgroup.rememberTip'))

    if (quota.full || alreadyHasRule) {
      const badge = ops.createSpan({ cls: 'bz-remember-quota' })
      const paint = (): void => {
        if (alreadyHasRule) {
          badge.setText(t('revi.quota.reuse'))
          badge.addClass('is-ok')
          return
        }
        badge.setText(
          checkbox.checked
            ? t('revi.quota.counting', { n: quota.used + 1, limit: FREE_MERCHANT_RULES })
            : t('revi.quota.full', { n: quota.used, limit: FREE_MERCHANT_RULES }),
        )
        badge.toggleClass('is-ok', checkbox.checked)
      }
      paint()
      checkbox.addEventListener('change', () => {
        // 规格 §25.4：下一批起「再点记住这个商户」就弹对照表——拦点就在勾选框上，
        // 不能等用户点完确认才发现记不上。勾选框回滚，分类确认照常进行。
        // 只拦 blocked：从没放行过的那批仍要放行，别把第一批超额也挡了。
        if (quota.blocked && !alreadyHasRule && checkbox.checked) {
          checkbox.checked = false
          paint()
          openUnlock(this.plugin.app, 'rules')
          return
        }
        paint()
      })
    }

    // 右下角操作区：「展开 N 笔」与「确认本组」并排，确认紧贴展开右侧。
    // 之前两个按钮各自 margin-left:auto，被 flex 平分到卡片两端，中间空一大片，
    // 用户得横跨半个卡片才能从「展开」摸到「确认」。
    const actions = ops.createDiv({ cls: 'bz-mgroup-actions' })
    if (group.count > 1) this.renderGroupDetail(card, actions, group)
    const confirm = button(actions, { label: t('revi.mgroup.confirm'), size: 'sm' })

    select.addEventListener('change', () => {
      const picked = this.plugin.categoryById(select.value)
      if (!picked) return
      for (const txnId of group.txnIds) {
        const txn = this.txns.get(txnId)
        if (txn === undefined) continue
        if (picked.parentId) {
          txn.categoryId = picked.parentId
          txn.subCategoryId = picked.id
        } else {
          txn.categoryId = picked.id
          delete txn.subCategoryId
        }
        const decision = this.decisionByTxnId.get(txnId)
        if (decision !== undefined) {
          decision.state = 'reviewing'
          // 不能设成 1：绿区门槛是 0.9，设 1 会让这组当场从黄区消失，
          // 用户「刚选完分类就找不到了」。留在黄区，点「确认本组」才落定。
          decision.confidence = USER_PICKED_CONFIDENCE
          // 用户亲手改过就不再是「AI 建议」：不改 origin 的话，
          // 重绘后标签会照着旧值又画出来
          decision.origin = 'user'
        }
      }
      this.persistDecisions()
      this.render()
    })

    confirm.addEventListener('click', () => {
      const picked = this.plugin.categoryById(select.value)
      if (!picked) {
        new Notice(t('revi.notice.pickCategory'))
        return
      }
      for (const txnId of group.txnIds) {
        const decision = this.decisionByTxnId.get(txnId)
        if (decision !== undefined) decision.state = 'confirmed'
      }
      if (checkbox.checked) void this.applyRemember(group, picked.id)
      this.persistDecisions()
      this.render()
    })

    return card
  }

  /**
   * 组内明细：只列时间与金额，帮用户想起「那天在这个商户买了什么」。
   *
   * 默认收起。81 个商户全展开的话，手机上滚十分钟也过不完；
   * 需要回忆线索时点一下展开，DOM 也是那时候才建。
   */
  private renderGroupDetail(card: HTMLElement, actions: HTMLElement, group: MerchantGroup): void {
    const toggle = button(actions, {
      label: t('revi.mgroup.expand', { n: group.count }),
      variant: 'quiet',
      size: 'sm',
    })
    const detail = card.createDiv({ cls: 'bz-mgroup-detail bz-hidden' })

    const rows = group.txnIds
      .map((id) => this.txns.get(id))
      .filter((txn): txn is Txn => txn !== undefined)
      .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0))

    let drawn = false
    toggle.addEventListener('click', () => {
      if (!drawn) {
        for (const txn of rows) {
          const line = detail.createDiv({ cls: 'bz-mgroup-line' })
          line.createSpan({ text: formatShortTime(txn.occurredAt) })
          line.createSpan({
            cls: 'bz-mgroup-line-amount',
            text: formatSigned(txn.amountCents, txn.flowType),
          })
        }
        drawn = true
      }
      const opening = detail.hasClass('bz-hidden')
      detail.toggleClass('bz-hidden', !opening)
      toggle.setText(
        opening
          ? t('revi.mgroup.collapse')
          : t('revi.mgroup.expand', { n: group.count }),
      )
    })
  }

  /**
   * 「记住这个商户」的入口：先过配额，再写。
   *
   * 被拦下时**不写规则，但不打断分类确认**——用户来这一趟是为了确认分类，
   * 规则只是顺带；为了一条规则把整组确认挡回去，是拿错东西换对东西。
   */
  private async applyRemember(group: MerchantGroup, categoryId: string): Promise<void> {
    const ruleId = `rule_merchant_${hashKey(group.merchantKey)}`
    const overflow = this.plugin.settings.ruleOverflowBatchId
    const verdict = judgeRuleQuota({
      rules: this.rules,
      ruleId,
      batchId: this.current()?.batch.id ?? '',
      paid: isPaid(),
      overflowBatchId: overflow === '' ? null : overflow,
    })

    if (verdict.verdict === 'blocked') {
      openUnlock(this.plugin.app, 'rules')
      return
    }

    // 收窄一次就够：granted 之外 overflowBatchId 一定还是旧值，不该写盘
    const nextBatch = verdict.verdict === 'granted' ? verdict.overflowBatchId : null
    if (nextBatch !== null) {
      this.plugin.settings.ruleOverflowBatchId = nextBatch
      await this.plugin.saveSettings()
    }

    await this.rememberMerchant(group, categoryId)
    await this.reloadRules()

    // 只有「本批刚被放行」需要重绘：横幅要从「已满」切成「已放行」，
    // 其余情况重绘只会打断用户手里正在改的下一组
    if (nextBatch !== null) this.render()
  }

  /**
   * 把「这个商户 → 这个分类」存成规则。
   *
   * 规则 ID 由商户名派生，同一个商户反复确认只会覆盖同一条，
   * 不会把 rules.jsonl 越攒越大。
   */
  private async rememberMerchant(group: MerchantGroup, categoryId: string): Promise<void> {
    const picked = this.plugin.categoryById(categoryId)
    if (!picked) return

    const rule: Rule = {
      id: `rule_merchant_${hashKey(group.merchantKey)}`,
      scope: { type: 'merchant', value: group.merchantKey },
      action: 'categorize',
      categoryId: picked.parentId ?? picked.id,
      origin: 'user',
      hitCount: 0,
      priority: 100,
      enabled: true,
    }
    // 用户选的是二级分类时也记下来，否则下次命中规则会退化成一级
    if (picked.parentId !== undefined) rule.subCategoryId = picked.id

    try {
      await this.plugin.repo.putRule(rule)
    } catch {
      new Notice(t('revi.notice.ruleFail'))
    }
  }

  private noteText(decision: Decision, txn: Txn): string {
    if (decision.action === 'drop') {
      return dropReasonText(decision.dropReason) || decision.reasonText || t('revi.reason.notInTotals')
    }
    if (decision.action === 'merge') return t('revi.reason.merged')
    if (decision.confidence < 0.75) {
      return t('revi.reason.pendingCat', { n: Math.round(decision.confidence * 100) })
    }
    const category = txn.subCategoryId ?? txn.categoryId
    return category ? '' : t('home.uncategorized')
  }

  private renderRow(decision: Decision, tier: ReviewTier): HTMLElement {
    const txn = this.txns.get(decision.txnId)
    const row = createDiv({ cls: 'bz-txn' })
    if (decision.state === 'confirmed') row.addClass('is-confirmed')

    if (!txn) {
      row.createSpan({ cls: 'bz-txn-merchant', text: t('revi.txn.missing', { id: decision.txnId }) })
      return row
    }

    row.createDiv({ cls: 'bz-txn-time', text: formatShortTime(txn.occurredAt) })

    const merchant = row.createDiv({ cls: 'bz-txn-merchant' })
    merchant.createEl('strong', { text: txn.merchant || t('detail.noMerchant') })

    // 第二行放「从哪来 · 是什么 · 要留意什么」，删掉原来那列窄窄的备注：
    // 备注只有 130px，一长就截断，用户永远看不到结论。
    // 「消费」「支出」这类描述等于没说，别占地方；英文账单的同类描述一并滤掉。
    const desc = (txn.description ?? txn.payMethod ?? '').trim()
    const noisy = NOISY_DESC.has(desc) || NOISY_DESC.has(desc.toLowerCase())
    const subParts = [
      sourceName(txn.sourceRef.source),
      noisy ? '' : desc,
      this.noteText(decision, txn),
    ].filter((part) => part !== '')
    merchant.createSpan({ text: subParts.join(' · ') })

    // 退款行：允许直接指定挂到哪笔支出。不指定就走自动配对
    if (txn.flowType === 'refund' && decision.action !== 'drop') {
      const linkedId = this.refundLinks.get(txn.id)
      const linked =
        linkedId === undefined
          ? undefined
          : this.expenseEntries.find((entry) => entry.id === linkedId)
      const linkBtn = merchant.createEl('button', { cls: 'bz-inline-link', type: 'button' })
      linkBtn.setText(
        linked === undefined
          ? t('revi.refundLink.action')
          : t('revi.refundLink.linked', { name: `${linked.merchant} ${linked.date.slice(5)}` }),
      )
      linkBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        this.toggleRefundPicker(row, txn)
      })
    }

    const income = txn.flowType === 'income' || txn.flowType === 'refund'
    const amountEl = row.createDiv({
      cls: `bz-txn-amount${income ? ' is-in' : ''}`,
      text: formatSigned(txn.amountCents, txn.flowType),
    })
    // OCR 认错金额是常态：点金额就能改，不必先入库再去账单页返工
    amountEl.addClass('is-editable')
    amountEl.setAttribute('title', t('revi.amountTip'))
    amountEl.addEventListener('click', () => {
      new TxnEditModal(this.app, this.plugin, txn, () => this.render()).open()
    })

    const catWrap = row.createDiv({ cls: 'bz-txn-cat' })
    const catSelect = catWrap.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(catSelect)
    catSelect.value = txn.subCategoryId ?? txn.categoryId ?? ''
    catSelect.disabled = decision.action === 'drop'
    catSelect.setAttribute('aria-label', t('revi.category'))
    catSelect.addEventListener('change', () => {
      const picked = this.plugin.categoryById(catSelect.value)
      if (!picked) return
      if (picked.parentId) {
        txn.categoryId = picked.parentId
        txn.subCategoryId = picked.id
      } else {
        txn.categoryId = picked.id
        delete txn.subCategoryId
      }
      decision.state = 'reviewing'
      decision.confidence = 1
      // 逐行的行没有「确认」这个动作，改分类本身就是「我处理完了」的信号，
      // 所以这里仍然推满置信度让它离开黄区；分组卡片另有一套（见 USER_PICKED_CONFIDENCE）
      this.persistDecisions()
      this.render()
    })

    const statusWrap = row.createDiv({ cls: 'bz-txn-status' })
    const select = statusWrap.createEl('select', { cls: 'bz-pill' })
    select.setAttribute('aria-label', t('revi.howto'))
    for (const action of ['accept', 'merge', 'drop', 'unknown'] as const) {
      const option = select.createEl('option', { text: actionLabel(action) })
      option.value = action
      if (decision.action === action) option.selected = true
    }
    select.addEventListener('change', () => {
      const value = select.value as Decision['action']
      const previous = decision.action
      decision.action = value
      // 用户亲手改的动作：已忽略列表靠 origin 区分「手动删除」与「规则判掉」，
      // 不置 user 的话，用户把一笔改成删除，到了已忽略里会归进「其他」
      decision.origin = 'user'
      decision.state = 'reviewing'
      decision.locked = true
      // 从别的动作改成删除：原来没有删除理由，清掉后归到「手动删除」；
      // 本来就是删除的保留原理由（转账 / 重复），用户只改动作不改原因
      if (value === 'drop' && previous !== 'drop') delete decision.dropReason
      // 改了动作就把旧理由清掉，否则「录入」的行还挂着「商户未识别」之类的删除理由
      if (value !== 'drop') {
        delete decision.dropReason
        delete decision.reasonText
      }
      if (value !== 'merge') {
        delete decision.mergeGroupId
        delete decision.candidates
      }
      // 改了动作会让分档变化，整页重排
      this.persistDecisions()
      this.render()
    })

    row.setAttribute('data-tier', tier)
    return row
  }

  /**
   * 退款挂接选择器：挂在审核行下面，搜商户或金额挑一笔支出。
   * 再点一次收起；选中后整页重绘，行上显示「已挂 …」。
   */
  private toggleRefundPicker(row: HTMLElement, txn: Txn): void {
    const next = row.nextElementSibling
    if (next !== null && next.classList.contains('bz-refund-picker')) {
      next.remove()
      return
    }

    const picker = createDiv({ cls: 'bz-refund-picker' })
    row.parentElement?.insertBefore(picker, row.nextElementSibling)

    const search = picker.createEl('input', { cls: 'bz-input', type: 'text' })
    search.placeholder = t('revi.refundLink.search')
    const list = picker.createDiv({ cls: 'bz-refund-picker-list' })

    const paint = (keyword: string): void => {
      list.empty()
      const needle = keyword.trim().toLowerCase()
      const rows = this.expenseEntries
        .filter(
          (entry) =>
            needle === '' ||
            `${entry.merchant} ${formatCents(entry.amountCents)}`.toLowerCase().includes(needle),
        )
        .slice(0, 12)
      if (rows.length === 0) {
        list.createDiv({ cls: 'bz-refund-picker-empty', text: t('revi.refundLink.empty') })
        return
      }
      for (const entry of rows) {
        const item = list.createEl('button', { cls: 'bz-refund-picker-item' })
        item.type = 'button'
        item.createSpan({ text: entry.merchant })
        item.createSpan({
          cls: 'bz-refund-picker-meta',
          text: `${entry.date.slice(5)} · ${formatCents(entry.amountCents)}`,
        })
        item.addEventListener('click', () => {
          this.refundLinks.set(txn.id, entry.id)
          this.render()
        })
      }
    }
    paint('')
    search.addEventListener('input', () => paint(search.value))
    search.focus()
  }

  /** 把审核里指定的退款挂接写进新入库条目；指向的不是支出就跳过 */
  private async applyRefundLinks(txns: Txn[]): Promise<void> {
    if (this.refundLinks.size === 0) return
    const byId = new Map(txns.map((txn) => [txn.id, txn]))
    for (const [txnId, expenseId] of this.refundLinks) {
      const txn = byId.get(txnId)
      if (txn === undefined || txn.flowType !== 'refund') continue
      const target = await this.plugin.repo.getEntry(expenseId)
      if (target === null || target.flowType !== 'expense') continue
      const entryId = `e_${txn.id}`
      const entry = await this.plugin.repo.getEntry(entryId)
      if (entry !== null) await this.plugin.repo.updateEntry(entryId, { refundOf: expenseId })
    }
    this.refundLinks.clear()
  }

  /** 分类下拉：一级分组 + 二级选项，构造一次可复用；含自定义分类 */
  private fillCategoryOptions(select: HTMLSelectElement): void {
    const none = select.createEl('option', { text: t('detail.noCategory') })
    none.value = ''
    const categories = this.plugin.allCategories()
    for (const top of categories) {
      if (top.parentId) continue
      const children = categories.filter((category) => category.parentId === top.id)
      if (children.length === 0) {
        const option = select.createEl('option', { text: top.name })
        option.value = top.id
        continue
      }
      const group = select.createEl('optgroup', { attr: { label: top.name } })
      // 一级分类本身也要能选，否则 txn.categoryId 落在一级上时下拉匹配不到、显示空白。
      // 选项文字直接用分类名：加「（不限）」的话，选中之后那一格会显示成
      // 「购物（不限）」，看着像还没选完。
      const topOption = group.createEl('option', { text: top.name })
      topOption.value = top.id
      for (const child of children) {
        const option = group.createEl('option', { text: child.name })
        option.value = child.id
      }
    }
  }

  private renderFooter(page: HTMLElement): void {
    const footer = page.createDiv({ cls: 'bz-footbar' })
    const ready = canSubmit(
      this.decisions.map((decision) => ({
        tier: tierOf(decision),
        state: decision.state,
      })),
    )

    // 绿区不用点确认也算「将写入」，否则全绿批次 footer 会显示「将写入 0 笔」
    const accepted = this.decisions.filter(
      (decision) =>
        decision.action === 'accept' &&
        (decision.state === 'confirmed' || tierOf(decision) === 'green'),
    ).length
    const waiting = this.waitingCount()

    const note = footer.createDiv({ cls: 'bz-foot-note' })
    note.appendText(
      ready
        ? t('revi.footer.ready', { n: accepted })
        : t('revi.footer.confirmed', { n: accepted }),
    )
    if (!ready) {
      note.createSpan({ text: ' · ' })
      note.createSpan({ text: t('revi.footer.waiting', { n: waiting }), cls: 'bz-muted' })
    }

    const actions = footer.createDiv({ cls: 'bz-foot-actions' })
    if (this.decisions.length > 0) {
      button(actions, {
        label: t('revi.btn.abandon'),
        onClick: () => {
          void (async () => {
            const result = this.current()
            if (result === null) return
            const ok = await confirmAction(this.app, {
              title: t('confirm.abandon.title'),
              body: t('confirm.abandon.body', { n: result.decisions.length }),
              confirmLabel: t('confirm.abandon.ok'),
              danger: true,
              icon: 'trash',
            })
            if (!ok) return
            await this.finishBatch(result, 'review')
          })()
        },
      })
    }

    const submit = button(actions, {
      label: t('revi.btn.commit'),
      variant: 'accent',
      disabled: !ready,
      onClick: () => void this.submit(),
    })
    submit.addClass('bz-submit')
  }

  private async submit(): Promise<void> {
    // 必须用「当前正在看的那一批」：用户可以切到前面批次再提交，
    // 用 lastImport（最后导入的一批）会把没审的那批移出队列、当前批却不写入。
    const result = this.current()
    if (!result) return

    // 提交前用数据状态重新裁决一次，不能只信按钮当下的 disabled
    const items = this.decisions.map((decision) => ({
      tier: tierOf(decision),
      state: decision.state,
    }))
    if (!canSubmit(items)) {
      new Notice(t('revi.notice.unconfirmed'))
      this.render()
      return
    }

    // 绿区不需要人工确认：提交时补成 confirmed，否则 commitDecisions 只写 confirmed
    // 的条目，全绿批次会「提交成功、写入 0 笔」。
    const decisions = this.decisions.map((decision) =>
      tierOf(decision) === 'green' && decision.state !== 'confirmed'
        ? { ...decision, state: 'confirmed' as const }
        : decision,
    )

    const submitButton = this.contentEl.querySelector('.bz-submit')
    if (submitButton instanceof HTMLButtonElement) submitButton.disabled = true

    try {
      const committed = await commitDecisions(result.txns, decisions, this.plugin.repo)
      if (committed.added > 0) {
        // 先落用户指定的挂接，再让自动配对补剩下的
        await this.applyRefundLinks(result.txns)
        await this.plugin.pairRefundsNow()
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
      if (submitButton instanceof HTMLButtonElement) submitButton.disabled = false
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
    this.renderedFor = null
    this.decisions = []
    this.txns.clear()
    this.decisionByTxnId.clear()

    const left = this.plugin.pendingImports.length
    this.batchIndex = Math.min(this.batchIndex, Math.max(0, left - 1))
    this.render()
    void this.plugin.refreshViews()

    if (next === 'bills' && left === 0) void this.host.go('bills')
  }
}
