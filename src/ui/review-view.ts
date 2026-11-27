import { Notice } from 'obsidian'

import { BUILTIN_CATEGORIES } from '../core/classify/index'
import type { ChangeRecord, Decision, ReviewTier, Rule, Txn } from '../core/model/types'
import { commitDecisions } from '../core/pipeline/commit'
import type { ImportResult } from '../core/pipeline/index'
import { applyChanges } from '../core/change/apply'
import { canSubmit, groupByMerchant, tierOf } from '../core/review/index'
import type { MerchantGroup } from '../core/review/index'
import { sha1Hex } from '../core/util/sha1'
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
import { FailureListModal } from './failure-list-modal'
import { TxnEditModal } from './txn-edit-modal'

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
  { title: string; hint: string; icon: string; tone: string }
> = {
  green: { title: '已自动确认', hint: '逐项核对过商户与金额，滑过即可；想改随时改。', icon: '✓', tone: '' },
  orange: { title: '需要留意', hint: '合并与删除会动数据，请看一遍。', icon: '!', tone: 'is-info' },
  yellow: { title: '需要你判断', hint: '这些商户名认不出来，选个分类就行。', icon: '?', tone: 'is-warn' },
  red: { title: '存在冲突', hint: '与已入库数据冲突，必须处理。', icon: '×', tone: 'is-warn' },
}

const ACTION_LABEL: Record<Decision['action'], string> = {
  accept: '录入',
  merge: '合并',
  drop: '删除',
  unknown: '待定',
}

/** 变更记录的一句话说明，用户不需要看到字段名 */
function describeChange(change: ChangeRecord): string {
  if (change.kind === 'amount_changed') {
    return `金额 ${formatCents(Number(change.before.amountCents))} → ${formatCents(
      Number(change.after.amountCents),
    )}`
  }
  if (change.kind === 'direction_changed') {
    return `方向 ${change.before.direction === 'in' ? '收入' : '支出'} → ${
      change.after.direction === 'in' ? '收入' : '支出'
    }`
  }
  const next = change.after.flowType === 'refund' ? '将新增冲销' : '按新状态更新'
  return `状态 ${String(change.before.sourceStatus || '—')} → ${String(
    change.after.sourceStatus || '—',
  )}（${next}）`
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
  /** 「这批没有需要新增的账目」空态下，用户点了「看明细」就强制渲染明细 */
  private showEmptyDetail = false
  /** 拖拽监听只绑一次：contentEl 复用，重复 addEventListener 会让一次拖拽触发 N 次导入 */
  private dropBound = false
  /** 上一轮 AI 的结果摘要，常驻在 AI 栏里——Notice 两秒就消失，用户回头看不到 */
  private aiSummary: string | null = null

  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    if (this.plugin.pendingImports.length === 0) {
      this.plugin.pendingImports = await this.plugin.restoreImports()
      this.batchIndex = Math.max(0, this.plugin.pendingImports.length - 1)
    }
    await this.reloadChanges()
    this.render()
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

    const page = createPage(root)
    this.renderHeader(page, result)
    this.renderChanges(page, result)
    this.renderBatchBar(page, result)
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

    this.renderSections(page)
    this.renderFooter(page)
  }

  private renderNothingToAdd(page: HTMLElement, result: ImportResult): void {
    emptyState(page, {
      icon: 'check',
      title: `这 ${result.decisions.length} 笔没有需要新增的账目`,
      desc: `文件 ${result.batch.fileName} 里的每一笔，要么已经导入过，要么属于转账、还款、退款这类不计收支的记录。重复导入不会产生重复账目。`,
      actions: (host) => {
        button(host, {
          label: '看看明细（可改回录入）',
          variant: 'quiet',
          onClick: () => {
            this.showEmptyDetail = true
            this.render()
          },
        })
        button(host, {
          label: '去看账单',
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
      title: '还没有导入账单',
      desc: '把支付宝或微信导出的账单文件拖到这里，或者点下面的按钮。也可以把文件丢进「账单信箱」文件夹，插件会自动处理。',
      actions: (host) => {
        button(host, {
          label: '选择账单文件',
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
        button(host, {
          label: '截图录入',
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: '手动记一笔',
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
      },
      footnote: '支持支付宝 / 微信导出、美团京东等 App 导出的 csv / xlsx、银行流水。',
    })

    root.addEventListener('dragover', this.onDragOver)
    if (!this.dropBound) {
      this.dropBound = true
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
        new Notice(`已解析 ${imported.stats.parsed} 笔`)
        this.renderedFor = null
        this.render()
      } catch (error) {
        new Notice(`导入失败：${error instanceof Error ? error.message : String(error)}`)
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
    const items = this.changes.filter((change) => change.batchId === result.batch.id)
    if (items.length === 0) return

    const section = page.createDiv({ cls: 'bz-changes' })
    const head = section.createDiv({ cls: 'bz-changes-head' })
    head.createSpan({ cls: 'bz-changes-title', text: `平台侧变了 ${items.length} 条` })
    head.createSpan({ cls: 'bz-muted', text: '只记录，不会自动改已入库的账' })

    for (const change of items) {
      const row = section.createDiv({ cls: 'bz-change' })
      const text = row.createDiv({ cls: 'bz-change-text' })
      text.createDiv({
        cls: 'bz-change-merchant',
        text: String(change.before.merchant ?? change.after.merchant ?? '（无对方）'),
      })
      text.createDiv({ cls: 'bz-change-detail', text: describeChange(change) })

      const ops = row.createDiv({ cls: 'bz-change-ops' })
      button(ops, {
        label: '应用',
        size: 'sm',
        variant: 'ink',
        onClick: () => void this.applyChange(change),
      })
      button(ops, {
        label: '忽略',
        size: 'sm',
        variant: 'quiet',
        onClick: () => void this.ignoreChange(change),
      })
    }
  }

  private async applyChange(change: ChangeRecord): Promise<void> {
    const result = await applyChanges(this.plugin.repo, [change])
    if (result.applied === 0) {
      new Notice('这条变更已经处理过了')
    } else {
      new Notice(change.kind === 'status_changed' ? '已新增一条退款冲销' : '已按平台新值更新')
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
    if (this.plugin.settings.aiApiKey.trim() === '') return

    const bar = page.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const btn = button(host, {
      label: 'AI 复核本批分类',
      variant: 'quiet',
      size: 'sm',
      onClick: () => void this.runAiReview(btn),
    })
    bar.createSpan({
      cls: 'bz-ai-note',
      text: '复核整批；和现有分类不一致只标出来，不会覆盖你的选择',
    })
  }

  private async runAiReview(buttonEl: HTMLButtonElement): Promise<void> {
    buttonEl.disabled = true
    buttonEl.setText('复核中…')
    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => buttonEl.setText(`复核中… ${done}/${total}`),
        'all',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice('没有可复核的行')
        return
      }
      this.renderedFor = null
      this.decisions = []
      this.txns.clear()
      this.decisionByTxnId.clear()
      this.render()
      new Notice('已标出分类分歧，逐条看过再确认')
    } catch (error) {
      new Notice(`AI 复核失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      buttonEl.disabled = false
      buttonEl.setText('AI 复核本批分类')
    }
  }

  /** 多批共存时的切换条；只有一批时不占地方 */
  private renderBatchBar(page: HTMLElement, current: ImportResult): void {
    const batches = this.plugin.pendingImports
    if (batches.length <= 1) return

    const bar = page.createDiv({ cls: 'bz-batch-bar' })
    bar.createSpan({
      cls: 'bz-batch-label',
      text: `待审 ${batches.length} 批，当前第 ${this.batchIndex + 1} 批`,
    })

    const select = bar.createEl('select', { cls: 'bz-input bz-batch-select' })
    select.setAttribute('aria-label', '切换待审批次')
    batches.forEach((batch, index) => {
      const option = select.createEl('option', {
        text: `${index + 1}. ${batch.batch.fileName}（${batch.batch.stats.parsed} 笔）`,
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
    chips.push({ label: `${this.decisions.length} 笔` })

    const failed = result.failedRows.length
    pageHead(page, {
      eyebrow: '导入批次',
      title: `分好 ${counts.accept} 笔，`,
      accent: waiting > 0 ? `${waiting} 笔要你看一眼。` : '都可以入库。',
      lede:
        failed > 0
          ? `其中有 ${failed} 行没看懂，已跳过；不影响这一批正常入库。`
          : '自动确认的已经落位，需要决定的单独放一组，看过就能提交。',
      chips,
      actions: (host) => {
        if (failed > 0) {
          button(host, {
            label: `看没看懂的 ${failed} 行`,
            icon: 'alert',
            onClick: () => {
              new FailureListModal(this.app, this.plugin, result.batch, result.failedRows).open()
            },
          })
        }
        button(host, {
          label: '截图录入',
          icon: 'image',
          onClick: () => this.plugin.openEntryModal('screenshot'),
        })
        button(host, {
          label: '手动记一笔',
          icon: 'plus',
          onClick: () => this.plugin.openEntryModal('manual'),
        })
        button(host, {
          label: '再导一份',
          icon: 'download',
          variant: 'ink',
          onClick: () => this.plugin.pickFile(),
        })
      },
    })

    const stats = page.createDiv({ cls: 'bz-stats' })
    stat(stats, '直接录入', counts.accept, 'accept')
    stat(stats, '合并', counts.merge, 'merge')
    stat(stats, '删除', counts.drop, 'drop')
    stat(stats, '待定', counts.unknown, 'unknown')
  }

  private renderSections(page: HTMLElement): void {
    const buckets = new Map<ReviewTier, Decision[]>([
      ['red', []],
      ['yellow', []],
      ['orange', []],
      ['green', []],
    ])
    for (const decision of this.decisions) {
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
    title.createSpan({ text: `${meta.title} ${items.length} 笔` })

    const confirmed = items.filter((item) => item.state === 'confirmed').length
    title.createSpan({
      cls: 'bz-group-progress',
      text: confirmed === items.length ? '已全部确认' : `已确认 ${confirmed}`,
    })
    left.createDiv({ cls: 'bz-group-sub', text: meta.hint })

    const headActions = head.createDiv({ cls: 'bz-head-actions' })
    const confirmAll = button(headActions, {
      label: tier === 'yellow' ? '按当前选择全部确认' : '整组确认',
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
          label: `再显示 ${Math.min(step, items.length - shown)} 笔`,
          variant: 'quiet',
          size: 'sm',
          cls: 'bz-more',
          onClick: () => {
            const next = items.slice(shown, shown + step)
            for (const decision of next) list.appendChild(this.renderRow(decision, tier))
            shown += next.length
            if (shown >= items.length) more.remove()
            else more.setText(`再显示 ${Math.min(step, items.length - shown)} 笔`)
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

    for (const group of groups) {
      list.appendChild(this.renderMerchantGroup(group))
    }

    const rest = items.filter((decision) => !grouped.has(decision.txnId))
    for (const decision of rest) {
      list.appendChild(this.renderRow(decision, 'yellow'))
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
          ? `认出全部 ${answered} 个商户`
          : `认出 ${answered} 个，还有 ${left} 个需要你指定`
    }

    const bar = section.createDiv({ cls: 'bz-ai-bar' })
    const host = bar.createDiv({ cls: 'bz-head-actions' })
    const aiButton = button(host, {
      label: 'AI 认商户',
      variant: 'ink',
      size: 'sm',
      onClick: () => void this.runAi(aiButton),
    })
    bar.createSpan({
      cls: this.aiSummary === null ? 'bz-ai-note' : 'bz-ai-summary',
      text:
        this.aiSummary === null
          ? `${merchantCount} 个商户名，按商户问一次，不按笔数花钱`
          : this.aiSummary,
    })
  }

  private async runAi(buttonEl: HTMLButtonElement): Promise<void> {
    buttonEl.disabled = true
    buttonEl.setText('AI 正在认…')

    try {
      const outcome = await this.plugin.runAiClassify(
        (done, total) => {
          buttonEl.setText(`AI 正在认… ${done}/${total}`)
        },
        'unknown',
        this.current() ?? undefined,
      )
      if (outcome === null) {
        new Notice('没有待识别的商户')
        return
      }

      const answered = outcome.suggestions.filter((item) => item.categoryId !== null).length
      const total = outcome.suggestions.length
      const left = total - answered
      const cached = outcome.batches === 0 ? '（命中缓存，没花钱）' : ''
      this.aiSummary =
        left === 0
          ? `认出了全部 ${total} 个商户${cached}`
          : `认出 ${answered} 个，还有 ${left} 个需要你指定${cached}`
      new Notice(`已填好 ${answered} 个商户的分类`)

      for (const warning of outcome.warnings) new Notice(warning)

      // txn / decision 都是新对象了，必须整页重建
      this.renderedFor = null
      this.render()
    } catch (error) {
      new Notice(`AI 分类失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      buttonEl.disabled = false
      buttonEl.setText('AI 认商户')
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
    head.createSpan({ cls: 'bz-mgroup-name', text: group.merchant || '（无对方）' })
    head.createSpan({ cls: 'bz-mgroup-meta', text: `${group.count} 笔` })
    if (group.uniformCents !== undefined && group.count > 1) {
      head.createSpan({
        cls: 'bz-mgroup-meta',
        text: `每笔 ${formatCents(group.uniformCents)} 元`,
      })
    }
    head.createSpan({ cls: 'bz-mgroup-meta', text: `合计 ${formatCents(group.totalCents)} 元` })

    // 只有一笔时不值得展开，直接把时间写在标题行；
    // 多笔的显示「最近一次性发生在哪天」，不展开也能有个时间锚点
    if (group.count === 1) {
      const txn = this.txns.get(group.txnIds[0]!)
      if (txn !== undefined) {
        head.createSpan({ cls: 'bz-mgroup-when', text: formatShortTime(txn.occurredAt) })
      }
    } else {
      head.createSpan({ cls: 'bz-mgroup-when', text: `最近 ${group.lastAt.slice(5, 10)}` })
    }

    const ops = card.createDiv({ cls: 'bz-mgroup-ops' })

    const select = ops.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(select)
    // 组的 categoryId 只在「AI 给了建议」或「用户改过」时才存在，
    // 兜底值 cat_other 不会带上来，所以这里直接用它就行
    select.value = group.subCategoryId ?? group.categoryId ?? ''

    const first = this.decisionByTxnId.get(group.txnIds[0]!)
    if (group.categoryId !== undefined && first?.origin === 'ai') {
      ops.createSpan({ cls: 'bz-ai-tag', text: 'AI 建议' })
    }

    const remember = ops.createEl('label', { cls: 'bz-remember' })
    const checkbox = remember.createEl('input', { type: 'checkbox' })
    checkbox.checked = true
    remember.createSpan({ text: '记住' })
    // 窄屏放不下整句，只留「记住」——四个字差 48px，正好决定「展开」换不换行
    remember.createSpan({ text: '这个商户', cls: 'bz-hide-narrow' })
    remember.setAttribute('title', '勾上之后，同样的商户名下次导入会自动分类')

    // 右下角操作区：「展开 N 笔」与「确认本组」并排，确认紧贴展开右侧。
    // 之前两个按钮各自 margin-left:auto，被 flex 平分到卡片两端，中间空一大片，
    // 用户得横跨半个卡片才能从「展开」摸到「确认」。
    const actions = ops.createDiv({ cls: 'bz-mgroup-actions' })
    if (group.count > 1) this.renderGroupDetail(card, actions, group)
    const confirm = button(actions, { label: '确认本组', size: 'sm' })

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
        new Notice('先给这个商户选一个分类')
        return
      }
      for (const txnId of group.txnIds) {
        const decision = this.decisionByTxnId.get(txnId)
        if (decision !== undefined) decision.state = 'confirmed'
      }
      if (checkbox.checked) void this.rememberMerchant(group, picked.id)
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
      label: `展开 ${group.count} 笔`,
      variant: 'quiet',
      size: 'sm',
    })
    const detail = card.createDiv({ cls: 'bz-mgroup-detail bz-hidden' })

    const rows = group.txnIds
      .map((id) => this.txns.get(id))
      .filter((txn): txn is Txn => txn !== undefined)
      .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : 1))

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
      toggle.setText(opening ? '收起明细' : `展开 ${group.count} 笔`)
    })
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
      new Notice('规则保存失败，但本次分类照常生效')
    }
  }

  private noteText(decision: Decision, txn: Txn): string {
    if (decision.action === 'drop') {
      return dropReasonText(decision.dropReason) || decision.reasonText || '不计入收支'
    }
    if (decision.action === 'merge') return '与已有记录合并'
    if (decision.confidence < 0.75) {
      return `分类待确认 ${Math.round(decision.confidence * 100)}%`
    }
    const category = txn.subCategoryId ?? txn.categoryId
    return category ? '' : '未分类'
  }

  private renderRow(decision: Decision, tier: ReviewTier): HTMLElement {
    const txn = this.txns.get(decision.txnId)
    const row = createDiv({ cls: 'bz-txn' })
    if (decision.state === 'confirmed') row.addClass('is-confirmed')

    if (!txn) {
      row.createSpan({ cls: 'bz-txn-merchant', text: `缺失的交易：${decision.txnId}` })
      return row
    }

    row.createDiv({ cls: 'bz-txn-time', text: formatShortTime(txn.occurredAt) })

    const merchant = row.createDiv({ cls: 'bz-txn-merchant' })
    merchant.createEl('strong', { text: txn.merchant || '（无对方）' })

    // 第二行放「从哪来 · 是什么 · 要留意什么」，删掉原来那列窄窄的备注：
    // 备注只有 130px，一长就截断，用户永远看不到结论。
    // 「消费」「支出」这类描述等于没说，别占地方。
    const desc = (txn.description ?? txn.payMethod ?? '').trim()
    const noisy = ['消费', '支出', '收入', '其他', '交易', '转账', '退款'].includes(desc)
    const subParts = [
      sourceName(txn.sourceRef.source),
      noisy ? '' : desc,
      this.noteText(decision, txn),
    ].filter((part) => part !== '')
    merchant.createSpan({ text: subParts.join(' · ') })

    const income = txn.flowType === 'income' || txn.flowType === 'refund'
    const amountEl = row.createDiv({
      cls: `bz-txn-amount${income ? ' is-in' : ''}`,
      text: formatSigned(txn.amountCents, txn.flowType),
    })
    // OCR 认错金额是常态：点金额就能改，不必先入库再去账单页返工
    amountEl.addClass('is-editable')
    amountEl.setAttribute('title', '点击修改金额 / 日期 / 商户')
    amountEl.addEventListener('click', () => {
      new TxnEditModal(this.app, this.plugin, txn, () => this.render()).open()
    })

    const catWrap = row.createDiv({ cls: 'bz-txn-cat' })
    const catSelect = catWrap.createEl('select', { cls: 'bz-pill is-cat' })
    this.fillCategoryOptions(catSelect)
    catSelect.value = txn.subCategoryId ?? txn.categoryId ?? ''
    catSelect.disabled = decision.action === 'drop'
    catSelect.setAttribute('aria-label', '分类')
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
    select.setAttribute('aria-label', '处理方式')
    for (const action of ['accept', 'merge', 'drop', 'unknown'] as const) {
      const option = select.createEl('option', { text: ACTION_LABEL[action] })
      option.value = action
      if (decision.action === action) option.selected = true
    }
    select.addEventListener('change', () => {
      const value = select.value as Decision['action']
      decision.action = value
      decision.state = 'reviewing'
      decision.locked = true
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

  /** 分类下拉：一级分组 + 二级选项，构造一次可复用；含自定义分类 */
  private fillCategoryOptions(select: HTMLSelectElement): void {
    const none = select.createEl('option', { text: '（不分类）' })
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
    note.appendText(ready ? `将写入 ${accepted} 笔` : `已确认 ${accepted} 笔`)
    if (!ready) {
      note.createSpan({ text: ' · ' })
      note.createSpan({ text: `${waiting} 笔待确认`, cls: 'bz-muted' })
    }

    const actions = footer.createDiv({ cls: 'bz-foot-actions' })
    if (this.decisions.length > 0) {
      button(actions, {
        label: '放弃本批',
        onClick: () => {
          void (async () => {
            const result = this.current()
            if (result === null) return
            await this.finishBatch(result, 'review')
          })()
        },
      })
    }

    const submit = button(actions, {
      label: '提交入库',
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
      new Notice('还有未确认的条目，不能提交')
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
      if (committed.added > 0) await this.plugin.pairRefundsNow()
      new Notice(`已入库 ${committed.added} 笔`)
      await this.finishBatch(result, 'bills')
      // 账单页/分析页可能正开着，数据变了必须重算
      void this.plugin.refreshViews()
    } catch (error) {
      new Notice(`入库失败：${error instanceof Error ? error.message : String(error)}`)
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

    if (next === 'bills' && left === 0) await this.host.go('bills')
  }
}
