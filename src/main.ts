import { Notice, Plugin, type WorkspaceLeaf } from 'obsidian'

import {
  aiClassifyTxns,
  applySuggestions,
  draftsToRecords,
  imageOfBytes,
  parseSuggestionCache,
  recognizeScreenshots,
  serializeSuggestions,
  suggestionKey,
} from './core/ai/index'
import type { AiClassifyResult, AiSuggestion, ChatPort } from './core/ai/index'
import { parseChatSessions, serializeChatSessions, type ChatSession } from './core/chat/session'
import { BUILTIN_CATEGORIES } from './core/classify/index'
import { createDefaultParsers } from './core/ingest/index'
import { sniffSource } from './core/ingest/sniff'
import { askLedger } from './core/insight'
import type { AskLedgerResult, LedgerTurn } from './core/insight'
import { buildManualRecord } from './core/manual/record'
import type { ManualEntryInput } from './core/manual/record'
import {
  commitDecisions,
  importBytes,
  importRecords,
  type ImportResult,
} from './core/pipeline/index'
import { JsonlRepo } from './core/store/jsonl-repo'
import type { CommitResult } from './core/pipeline/commit'
import type { RawRecord, SourceId } from './core/model/types'
import type { VisionImage } from './core/ai/index'
import { createObsidianChatPort } from './platform/obsidian-chat-port'
import { ObsidianFilePort } from './platform/obsidian-file-port'
import { ObsidianInbox } from './platform/obsidian-inbox'
import { BillsView, BILLS_VIEW_TYPE } from './ui/bills-view'
import { ChatView, CHAT_VIEW_TYPE } from './ui/chat-view'
import { EntryModal } from './ui/entry-modal'
import { HomeView, HOME_VIEW_TYPE } from './ui/home-view'
import { InsightView, INSIGHT_VIEW_TYPE } from './ui/insight-view'
import { ReviewView, REVIEW_VIEW_TYPE } from './ui/review-view'
import { BzBillSettingTab, DEFAULT_SETTINGS, type BzBillSettings } from './ui/settings-tab'

/** 多文件合并导入时，每个文件占用的行号号段 */
const ROW_BLOCK = 10_000

/** 信箱批量导入的攒批窗口：几个文件通常前后脚到齐 */
const INBOX_BATCH_MS = 1_200

interface PendingInboxFile {
  bytes: Uint8Array
  resolve: () => void
  reject: (error: unknown) => void
}

export default class BzBillPlugin extends Plugin {
  override settings: BzBillSettings = { ...DEFAULT_SETTINGS }
  repo!: JsonlRepo

  /** 最近一次导入的结果，审核页从这里取数据 */
  lastImport: ImportResult | null = null

  /** AI 分类进行中：挡住连点重复发请求 */
  private aiRunning = false

  /** 账单信箱监听器 */
  private inbox: ObsidianInbox | null = null
  /** 信箱攒批缓冲：一次导入多个文件才能在同一个批次里去重 */
  private inboxPending = new Map<string, PendingInboxFile>()
  private inboxTimer: ReturnType<typeof setTimeout> | null = null

  override async onload(): Promise<void> {
    await this.loadSettings()

    this.repo = new JsonlRepo(this.storeDir(), new ObsidianFilePort(this.app.vault.adapter))

    this.registerView(HOME_VIEW_TYPE, (leaf: WorkspaceLeaf) => new HomeView(leaf, this))
    this.registerView(REVIEW_VIEW_TYPE, (leaf: WorkspaceLeaf) => new ReviewView(leaf, this))
    this.registerView(BILLS_VIEW_TYPE, (leaf: WorkspaceLeaf) => new BillsView(leaf, this))
    this.registerView(INSIGHT_VIEW_TYPE, (leaf: WorkspaceLeaf) => new InsightView(leaf, this))
    this.registerView(CHAT_VIEW_TYPE, (leaf: WorkspaceLeaf) => new ChatView(leaf, this))

    // 主面板排在侧边栏第一个：只有一个入口，别的视图都从这里进
    this.addRibbonIcon('layout-dashboard', 'bz bill · 主面板', () => {
      void this.openHome()
    })
    this.addRibbonIcon('receipt', 'bz bill · 审核账单', () => {
      void this.openReview()
    })
    this.addRibbonIcon('plus-circle', 'bz bill · 记一笔', () => {
      // 记一笔默认落在截图识别，手动输入是次要入口
      this.openEntryModal('screenshot')
    })
    this.addRibbonIcon('bar-chart-2', 'bz bill · 账单分析', () => {
      void this.openInsight()
    })

    this.addCommand({
      id: 'open-home',
      name: '打开主面板',
      callback: () => void this.openHome(),
    })
    this.addCommand({
      id: 'open-review',
      name: '打开账单审核',
      callback: () => void this.openReview(),
    })
    this.addCommand({
      id: 'open-bills',
      name: '打开账单视图',
      callback: () => void this.openBills(),
    })
    this.addCommand({
      id: 'open-insight',
      name: '打开账单分析',
      callback: () => void this.openInsight(),
    })
    this.addCommand({
      id: 'open-chat',
      name: '打开 AI 对话',
      callback: () => void this.openChat(),
    })
    this.addCommand({
      id: 'import-file',
      name: '导入账单文件',
      callback: () => this.pickFile(),
    })
    this.addCommand({
      id: 'entry-manual',
      name: '手动记一笔',
      callback: () => this.openEntryModal('manual'),
    })
    this.addCommand({
      id: 'entry-screenshot',
      name: '截图录入账单',
      callback: () => this.openEntryModal('screenshot'),
    })

    this.addSettingTab(new BzBillSettingTab(this.app, this))

    this.restartInbox()
  }

  override onunload(): void {
    this.inbox?.stop()
    this.inbox = null
    if (this.inboxTimer !== null) clearTimeout(this.inboxTimer)
    this.inboxTimer = null
  }

  /** 插件数据目录（相对 vault 根），跨桌面与移动端一致 */
  storeDir(): string {
    return `.obsidian/plugins/${this.manifest.id}/store`
  }

  // ============================================================
  // 导入
  // ============================================================

  /**
   * 从字节导入。测试与真机验证都走这里，不经过文件选择框。
   */
  async importFromBytes(fileName: string, bytes: Uint8Array): Promise<ImportResult> {
    const result = await importBytes({ fileName, bytes }, this.repo, {
      parsers: createDefaultParsers(),
    })
    this.lastImport = result
    await this.persistImport()
    return result
  }

  /**
   * 多文件合并导入。
   *
   * 为什么要合成**一个**批次：`matchTxns` 只做「同批次内 + 已入库」两段查重，
   * 分开导两次的话，两份重叠的导出（比如支付宝和微信都记了同一笔转账）
   * 互相看不见，会重复入账。合成一批后，跨文件重复能在批内自比对里抓到。
   *
   * 行号按 `ROW_BLOCK` 分段，避免两个文件的第 2 行撞成同一个 Txn.id。
   */
  async importFiles(files: { name: string; bytes: Uint8Array }[]): Promise<ImportResult> {
    if (files.length === 0) throw new Error('没有可导入的文件')
    const first = files[0]!
    if (files.length === 1) return this.importFromBytes(first.name, first.bytes)

    const parsers = createDefaultParsers()
    const records: RawRecord[] = []
    const sourceOf = new Map<RawRecord, SourceId>()
    const warnings: string[] = []
    const failedRows: number[] = []

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]!
      const input = { fileName: file.name, bytes: file.bytes }
      const sniffed = sniffSource(input, parsers)
      const parser = sniffed.parser
      if (parser === null) {
        warnings.push(`${file.name}：认不出来源，已跳过`)
        continue
      }

      const parsed = await parser.parse(input, 'pending')
      const base = index * ROW_BLOCK
      for (const raw of parsed.records) {
        const shifted: RawRecord = { ...raw, batchId: '', rowNo: base + raw.rowNo }
        records.push(shifted)
        sourceOf.set(shifted, parsed.source)
      }
      for (const row of parsed.failedRows) failedRows.push(row)
      for (const warning of parsed.warnings) warnings.push(`${file.name}：${warning}`)
    }

    if (records.length === 0) {
      throw new Error(warnings.length > 0 ? warnings.join('；') : '没有解析出任何记录')
    }

    const result = await importRecords(
      {
        source: (record) => sourceOf.get(record) ?? 'generic',
        fileName: `${files.length} 个文件`,
        records,
        warnings,
        failedRows,
      },
      this.repo,
      { parsers },
    )
    this.lastImport = result
    await this.persistImport()
    return result
  }

  /** 审核队列落盘路径。不落盘的话，切个标签页或重载插件，995 笔审核结果就没了。 */
  private pendingPath(): string {
    return `${this.storeDir()}/last-import.json`
  }

  async persistImport(): Promise<void> {
    const path = this.pendingPath()
    try {
      if (!this.lastImport) {
        if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path)
        return
      }
      await this.app.vault.adapter.write(path, JSON.stringify(this.lastImport))
    } catch {
      /* 落盘失败不影响当前会话 */
    }
  }

  async restoreImport(): Promise<ImportResult | null> {
    const path = this.pendingPath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return null
      const parsed = JSON.parse(await this.app.vault.adapter.read(path)) as ImportResult
      if (!parsed.batch || !Array.isArray(parsed.txns) || !Array.isArray(parsed.decisions)) {
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  /** 打开系统文件选择框，导入后跳到审核页 */
  pickFile(): void {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,.xlsx,.zip'
    input.multiple = true
    input.style.display = 'none'
    document.body.appendChild(input)

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      input.remove()
      if (files.length === 0) return

      void (async () => {
        try {
          const payload: { name: string; bytes: Uint8Array }[] = []
          for (const file of files) {
            payload.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })
          }
          const result = await this.importFiles(payload)
          new Notice(`已解析 ${result.stats.parsed} 笔，待审核`)
          await this.openReview()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          new Notice(`导入失败：${message}`)
        }
      })()
    })

    input.click()
  }

  // ============================================================
  // 手动 / 截图录入
  // ============================================================

  openEntryModal(tab: 'manual' | 'screenshot'): void {
    new EntryModal(this.app, this, tab).open()
  }

  /**
   * 手动记一笔：直接入库。
   *
   * 手动录入不经过审核页——用户亲手敲的数字不需要再审一遍。
   * 但**重复判定照走**：同一笔重复记两次仍然会被 dedupKey 拦住。
   */
  async importManualEntry(input: ManualEntryInput): Promise<CommitResult> {
    const record = buildManualRecord(input)
    if (record === null) throw new Error('表单内容不完整')

    const created = await importRecords(
      { source: 'manual', fileName: `手动 ${input.date}`, records: [record] },
      this.repo,
      { parsers: [] },
    )

    if (created.decisions.some((decision) => decision.dropReason === 'duplicate')) {
      return { added: 0, skipped: 1 }
    }

    for (const txn of created.txns) {
      if (input.categoryId !== undefined) txn.categoryId = input.categoryId
      if (input.subCategoryId !== undefined) txn.subCategoryId = input.subCategoryId
    }

    // 用户明确说了「记这笔」，除了重复一律按录入处理：
    // 转账也不该在这里被删，用户可能只是想留个痕迹。
    const decisions = created.decisions.map((decision) => ({
      ...decision,
      action: 'accept' as const,
      state: 'confirmed' as const,
      origin: 'user' as const,
      locked: true,
      confidence: 1,
      issueGroup: undefined,
      dropReason: undefined,
      reasonText: undefined,
    }))

    const result = await commitDecisions(created.txns, decisions, this.repo)
    await this.refreshViews()
    // 记完一笔就跳到账单列表：确认这笔真的写进去了，比停在弹窗上更有用
    if (result.added > 0) await this.openBills()
    return result
  }

  /**
   * 截图识别 → 走审核页。
   *
   * 不直接入库：OCR 会认错金额和商户，必须给用户一次过目的机会。
   *
   * 不再单独配置「视觉模型」：现在这类模型直接看图，同一个模型名既能认商户
   * 也能读截图。多一个设置项只会多一个配错的地方。
   */
  async importScreenshotImages(
    images: { mime: string; bytes: Uint8Array; name: string }[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ drafts: number; warnings: string[] }> {
    const port = this.chatPort()
    if (port === null) throw new Error('还没有配置 API Key，去 设置 → bz bill → AI 里填一个')
    const model = this.settings.aiModel.trim() || DEFAULT_SETTINGS.aiModel

    const visionImages: VisionImage[] = images.map((image) =>
      imageOfBytes(image.mime, image.bytes, image.name),
    )
    const recognized = await recognizeScreenshots(visionImages, {
      port,
      model,
      ...(onProgress === undefined ? {} : { onProgress }),
    })

    if (recognized.drafts.length === 0) {
      return { drafts: 0, warnings: recognized.warnings }
    }

    const records = draftsToRecords(recognized.drafts, 1)
    const result = await importRecords(
      {
        source: 'screenshot',
        fileName: `截图 ${images.length} 张`,
        records,
        warnings: recognized.warnings,
      },
      this.repo,
      { parsers: [] },
    )

    this.lastImport = result
    await this.persistImport()
    await this.openReview()
    return { drafts: recognized.drafts.length, warnings: recognized.warnings }
  }

  // ============================================================
  // 视图
  // ============================================================

  async openHome(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(HOME_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      const view = first.view
      if (view instanceof HomeView) await view.refresh()
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: HOME_VIEW_TYPE, active: true })
    this.app.workspace.revealLeaf(leaf)
  }

  async openReview(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      // 审核页已经开着时可能还停在空状态：导入完成后必须重绘一次，
      // 否则用户导完账单看到的还是「还没有导入账单」
      const view = first.view
      if (view instanceof ReviewView) view.render()
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true })
    this.app.workspace.revealLeaf(leaf)
  }

  async openBills(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(BILLS_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      // 已提交入库或清空之后，旧视图里的数据是陈的，必须重新拉一遍
      const view = first.view
      if (view instanceof BillsView) await view.refresh()
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: BILLS_VIEW_TYPE, active: true })
    this.app.workspace.revealLeaf(leaf)
  }

  async openInsight(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(INSIGHT_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      const view = first.view
      if (view instanceof InsightView) await view.refresh()
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: INSIGHT_VIEW_TYPE, active: true })
    this.app.workspace.revealLeaf(leaf)
  }

  async openChat(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      const view = first.view
      if (view instanceof ChatView) await view.refresh()
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: CHAT_VIEW_TYPE, active: true })
    this.app.workspace.revealLeaf(leaf)
  }

  /** 入库/清空后刷新已经开着的账单页与分析页 */
  async refreshViews(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(HOME_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof HomeView) await view.refresh()
    }
    for (const leaf of this.app.workspace.getLeavesOfType(BILLS_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof BillsView) await view.refresh()
    }
    for (const leaf of this.app.workspace.getLeavesOfType(INSIGHT_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof InsightView) await view.refresh()
    }
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<BzBillSettings> | null
    this.settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  // ============================================================
  // 账单信箱
  // ============================================================

  /** 设置变更后重启监听（改了目录/开关时调用） */
  restartInbox(): void {
    this.inbox?.stop()
    this.inbox = null

    if (!this.settings.inboxEnabled) return

    this.inbox = new ObsidianInbox({
      app: this.app,
      getInboxDir: () => this.settings.inboxDir,
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(`账单信箱：${message}`),
    })
    this.inbox.start()
  }

  /** 设置页的「立即扫描」。自动导入关着时也能手动扫一次 */
  async scanInboxNow(): Promise<number> {
    if (this.inbox !== null) return this.inbox.scan()

    const scanner = new ObsidianInbox({
      app: this.app,
      getInboxDir: () => this.settings.inboxDir,
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(`账单信箱：${message}`),
    })
    scanner.start()
    const count = await scanner.scan()

    if (this.settings.inboxEnabled) {
      this.inbox = scanner
    } else {
      // 自动导入是关的：扫完就停，别在后台继续监听
      scanner.stop()
    }
    return count
  }

  /**
   * 信箱文件入队。
   *
   * 攒一小会儿再一起导：一次拖进三个文件时，分开导会让后一个覆盖前一个的
   * 审核队列，而且跨文件重复抓不到。返回的 Promise 在导入结束后才 resolve，
   * 监听器据此决定要不要把文件移进「已导入」。
   */
  private enqueueInbox(name: string, bytes: Uint8Array): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.inboxPending.set(name, { bytes, resolve, reject })
      if (this.inboxTimer !== null) clearTimeout(this.inboxTimer)
      this.inboxTimer = setTimeout(() => void this.flushInbox(), INBOX_BATCH_MS)
    })
  }

  private async flushInbox(): Promise<void> {
    this.inboxTimer = null
    const batch = [...this.inboxPending.entries()]
    this.inboxPending.clear()
    if (batch.length === 0) return

    try {
      const result = await this.importFiles(
        batch.map(([name, item]) => ({ name, bytes: item.bytes })),
      )

      if (this.settings.inboxAutoAi) {
        try {
          await this.runAiClassify()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          // 「没有需要识别的商户」是正常情况（整批都自动分好类了），不要当失败弹提示
          if (!message.includes('没有需要识别')) new Notice(`自动 AI 分类失败：${message}`)
        }
      }

      new Notice(`账单信箱：已解析 ${result.stats.parsed} 笔，待审核`)
      await this.openReview()
      for (const [, item] of batch) item.resolve()
    } catch (error) {
      for (const [, item] of batch) item.reject(error)
    }
  }

  // ============================================================
  // AI 分类
  // ============================================================

  /** 分类结果缓存。同一商户问过一次就不再花钱 */
  private aiCachePath(): string {
    return `${this.storeDir()}/ai-cache.jsonl`
  }

  /** 没配密钥时返回 null，调用方据此提示用户去设置 */
  chatPort(): ChatPort | null {
    if (this.settings.aiApiKey.trim() === '') return null
    return createObsidianChatPort({
      endpoint: this.settings.aiEndpoint,
      apiKey: this.settings.aiApiKey,
    })
  }

  async loadAiCache(): Promise<AiSuggestion[]> {
    const path = this.aiCachePath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      return parseSuggestionCache(await this.app.vault.adapter.read(path))
    } catch {
      // 缓存读不出来只是多花点钱，不能挡着导入
      return []
    }
  }

  /**
   * 落盘缓存。按 `flowType + merchantKey` 合并：新结果覆盖旧的同键记录，
   * 其余保留。这意味着商户改名、模型升级都不会让整份缓存作废。
   */
  async saveAiCache(fresh: AiSuggestion[]): Promise<void> {
    if (fresh.length === 0) return
    const path = this.aiCachePath()
    try {
      const merged = new Map<string, AiSuggestion>()
      for (const item of await this.loadAiCache()) {
        merged.set(suggestionKey(item.flowType, item.merchantKey), item)
      }
      for (const item of fresh) {
        merged.set(suggestionKey(item.flowType, item.merchantKey), item)
      }
      await this.app.vault.adapter.write(path, serializeSuggestions([...merged.values()]))
    } catch {
      /* 缓存写失败不影响本次结果 */
    }
  }

  /**
   * 跑一轮 AI 分类，结果直接落到 `lastImport` 的 txn / decision 上。
   *
   * 抛错交给调用方提示；返回 null 表示没有待审核数据或正在跑。
   */
  async runAiClassify(
    onProgress?: (done: number, total: number) => void,
  ): Promise<AiClassifyResult | null> {
    const result = this.lastImport
    if (!result) return null
    if (this.aiRunning) return null

    const port = this.chatPort()
    if (port === null) {
      throw new Error('还没有配置 API Key，去 设置 → bz bill → AI 分类 里填一个')
    }

    this.aiRunning = true
    try {
      // 只问「商户未识别」的那批：删除、合并、已自动确认的行问了也没用，
      // 白花钱还拖慢整体（真实账单里能砍掉四分之一）
      const targets = new Set(
        result.decisions
          .filter(
            (decision) =>
              decision.issueGroup === 'merchant_unknown' &&
              decision.action === 'accept' &&
              !decision.locked,
          )
          .map((decision) => decision.txnId),
      )
      const pool = result.txns.filter((txn) => targets.has(txn.id))
      if (pool.length === 0) throw new Error('没有需要识别的商户')

      const cache = await this.loadAiCache()
      const outcome = await aiClassifyTxns(pool, {
        port,
        model: this.settings.aiModel.trim() || DEFAULT_SETTINGS.aiModel,
        categories: BUILTIN_CATEGORIES,
        cache,
        ...(onProgress === undefined ? {} : { onProgress }),
      })

      // 缓存命中的记录重写一遍也无害（值完全相同），省掉一次比对的复杂度
      await this.saveAiCache(outcome.suggestions)

      const applied = applySuggestions(result.txns, result.decisions, outcome.suggestions)
      result.txns = applied.txns
      result.decisions = applied.decisions
      await this.persistImport()
      return outcome
    } finally {
      this.aiRunning = false
    }
  }

  // ============================================================
  // AI 对话
  // ============================================================

  /**
   * 基于当前账本问一句。
   *
   * 只把**统计摘要**发给模型，不发 995 行原文：token 省两个数量级，
   * 而且加减法由确定性代码先算好，模型改不了数字。
   *
   * 给了 `onDelta` 就走流式；通道不支持流式时 `askLedger` 会自动退回一次性全文。
   *
   * 返回的不只是回答：摘要一并带回去，对话面板要用它把 `chart` 代码块
   * 画成图。重算一遍太浪费——刚算好的这份就是最新的。
   */
  async askLedgerAi(
    question: string,
    history: LedgerTurn[] = [],
    onDelta?: (delta: string) => void,
  ): Promise<AskLedgerResult> {
    const port = this.chatPort()
    if (port === null) throw new Error('还没有配置 API Key，去 设置 → bz bill 里填一个')

    const entries = await this.repo.listEntries()
    if (entries.length === 0) throw new Error('账本还是空的，先导入账单')

    const categoryNames: Record<string, string> = {}
    for (const category of BUILTIN_CATEGORIES) categoryNames[category.id] = category.name

    return askLedger(question, entries, {
      port,
      model: this.settings.aiModel.trim() || DEFAULT_SETTINGS.aiModel,
      history,
      categoryNames,
      ...(onDelta === undefined ? {} : { onDelta }),
    })
  }

  /** 对话记录落盘路径。和审核队列、AI 缓存放在同一个 store 目录下。 */
  private chatSessionsPath(): string {
    return `${this.storeDir()}/chat-sessions.json`
  }

  async loadChatSessions(): Promise<ChatSession[]> {
    const path = this.chatSessionsPath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      return parseChatSessions(await this.app.vault.adapter.read(path))
    } catch {
      // 读不出来就当没有历史：不能因为附属数据坏了让对话面板打不开
      return []
    }
  }

  async saveChatSessions(sessions: ChatSession[]): Promise<void> {
    const path = this.chatSessionsPath()
    try {
      const dir = this.storeDir()
      if (!(await this.app.vault.adapter.exists(dir))) {
        await this.app.vault.adapter.mkdir(dir)
      }
      await this.app.vault.adapter.write(path, serializeChatSessions(sessions))
    } catch {
      /* 会话保存失败不该打断对话本身 */
    }
  }
}
