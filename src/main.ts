import { Notice, Plugin, type WorkspaceLeaf } from 'obsidian'

import {
  aiClassifyTxns,
  applySuggestions,
  categoryTreeFingerprint,
  draftsToRecords,
  imageOfBytes,
  parseSuggestionCache,
  recognizeScreenshots,
  serializeSuggestions,
  suggestionKey,
} from './core/ai/index'
import type {
  AiClassifyResult,
  AiSuggestion,
  CacheMatchMeta,
  ChatPort,
} from './core/ai/index'
import {
  isAiConfigured,
  resolveAiRuntime,
  resolveModel,
  type AiRuntimeConfig,
  type AiSettingsLike,
} from './core/ai/providers'
import { migrateLegacyAi } from './core/ai/migrate'
import { parseChatSessions, serializeChatSessions, type ChatSession } from './core/chat/session'
import { BUILTIN_CATEGORIES } from './core/classify/index'
import { createParsers } from './core/ingest/index'
import { sniffSource } from './core/ingest/sniff'
import { askLedger } from './core/insight'
import type { AskLedgerResult, LedgerTurn } from './core/insight'
import { importManualEntry as importManualEntryCore } from './core/manual/commit'
import type { ManualEntryInput } from './core/manual/record'
import { applyRefundPairs } from './core/refund/apply'
import { pairRefunds } from './core/refund/pair'
import {
  importBytes,
  importRecords,
  type ImportResult,
} from './core/pipeline/index'
import { JsonlRepo } from './core/store/jsonl-repo'
import { safeBatchFilePath } from './core/store/batch-id'
import { clearLedger, type ClearLedgerResult } from './core/store/clear-ledger'
import { rawPruneCutoff } from './core/store/raw-prune'
import type { CommitResult } from './core/pipeline/commit'
import { resolvePendingTxn as resolvePendingTxnCore, type PendingAction } from './core/review/pending-actions'
import type { Account, Budget, Category, Entry, EntryFilter, ImportBatch, RawRecord, Rule, SourceId, Txn } from './core/model/types'
import type { VisionImage } from './core/ai/index'
import { createAiChatPort } from './platform/ai-service'
import { cachedReaderAi, ensureReaderAi } from './platform/reader-ai-share'
import {
  attachmentDirOf,
  backupDirOf,
  inboxDirOf,
  normalizeDataRoot,
  storeDirOf,
} from './platform/data-paths'
import { relocateRoot } from './platform/data-root-move'
import { flattenStoreDir, runStartupMigrations } from './platform/store-migration'
import { ObsidianFilePort } from './platform/obsidian-file-port'
import { ObsidianInbox } from './platform/obsidian-inbox'
import { nextRowBase } from './platform/import-rows'
import { AttachmentStore } from './platform/obsidian-attachments'
import { AuxCleaner, removeAuxFile } from './platform/aux-cleanup'
import { BackupStore } from './platform/obsidian-backup'
import type { BackupResult, RestoreResult } from './platform/obsidian-backup'
import { hostLanguageCode, initLocale, localeTag } from './i18n/index'
import { categoryDisplayName } from './i18n/labels'
import { t } from './i18n/strings'
import {
  activateLicense as activateLicenseOf,
  applyOnlineActivation,
  can,
  clearLicense as clearLicenseOf,
  confirmLicenseActiveByServer,
  currentLicenseCode,
  getLicenseState,
  isPaid,
  refreshLicense,
  setEntitlementVersions,
  setLicenseBackend,
  setMinVersionBlock,
  setOfflinePolicyBlock,
} from './license/entitlement'
import {
  markRevoked,
  markRevokedChecked,
  refreshRevoked,
  revokedLastFailure,
  setRevokedBackend,
  setRevokedHttp,
} from './license/revoked'
import {
  activateOnline,
  backfillOnline,
  checkOnline,
  deactivateOnline,
  licenseApiMeta,
  normalizePolicy,
  type LicenseApiResult,
  type LicenseNotice,
  type LicensePolicy,
} from './license/license-api'
import {
  currentLicenseApiBase,
  DEFAULT_LICENSE_API_BASE,
  LICENSE_CONFIG_TTL_MS,
  refreshLicenseApiConfig,
  setLicenseApiBase,
  type RefreshConfigOpts,
} from './license/license-config'
import { ensureLatestVersion, hasUpdate } from './license/plugin-update'
import { probeSources } from './license/remote-source'
import { createRevokedHttp } from './platform/license-http'
import { refreshChangelog, currentAnnouncement, resolveAnnouncement, type Announcement, type AnnouncementActionKind, type AnnouncementBlock, type AnnouncementTier } from './data/changelog'
import { hasAnnouncementBeenSeen, markAnnouncementSeen } from './data/announcement-seen'
import { refreshPatrons } from './data/patrons'
import { EntryModal } from './ui/entry-modal'
import { quickEntryTab, type EntryTab } from './ui/entry-gate'
import { ImportPreviewModal, type ImportChoice } from './ui/import-preview-modal'
import type { PaneId } from './ui/pane'
import { DEFAULT_SETTINGS, normalizeSettings, type BzBillSettings } from './ui/settings-tab'
import { setCurrency } from './core/ledger/currency'
import { localDateString } from './core/util/local-date'
import { registerSourceNames } from './core/ingest/source-names'
import type { CustomSourceProfile } from './core/ingest/profile'
import { shouldAutoOpenChangelog } from './ui/update-bar'
import { ChangelogModal } from './ui/changelog-modal'
import { AnnouncementModal } from './ui/announcement-modal'
import { closeTrackedModals } from './ui/modal-registry'
import { openUnlock } from './ui/unlock-modal'
import { PLUGIN_ICON, SHELL_VIEW_TYPE, ShellView } from './ui/shell-view'

/** 落盘文件的形状校验：缺 batch/txns/decisions 的旧数据直接丢弃 */
function isImportResult(value: unknown): value is ImportResult {
  if (value === null || typeof value !== 'object') return false
  const item = value as { batch?: unknown; txns?: unknown; decisions?: unknown }
  return (
    item.batch !== null &&
    typeof item.batch === 'object' &&
    Array.isArray(item.txns) &&
    Array.isArray(item.decisions)
  )
}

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
  /** 票据附件（截图/收据）的读写 */
  attachments!: AttachmentStore
  /** 账本备份 / 恢复 */
  backupStore!: BackupStore

  /** 等待审核的批次。一次只显示一批，但导入新文件不会顶掉上一批。 */
  pendingImports: ImportResult[] = []

  /**
   * 最近一批。保留这个 getter/setter 是为了不把现有调用点全改一遍：
   * 读的时候拿最后一批，写 null 表示清空所有待审批次。
   */
  get lastImport(): ImportResult | null {
    return this.pendingImports[this.pendingImports.length - 1] ?? null
  }

  set lastImport(value: ImportResult | null) {
    if (value === null) {
      this.pendingImports = []
      return
    }
    const index = this.pendingImports.findIndex((item) => item.batch.id === value.batch.id)
    if (index >= 0) this.pendingImports[index] = value
    else this.pendingImports.push(value)
  }

  /** 跨插件门面（bz home 等）：把账本读写、导入审核、界面入口、AI 与命令全部暴露出来。
   *  新工作台组件可直接 `billApi.invoke(action, payload)` 或读静态数据，不必再改本插件。 */
  readonly billApi = {
    version: 1,
    /** 本插件全部已注册命令 */
    commands: (): Array<{ id: string; name: string }> => {
      const reg = (this.app as unknown as { commands?: { listCommands?: () => Array<{ id: string; name: string }> } }).commands;
      return (reg?.listCommands?.() ?? [])
        .filter((c) => c.id.startsWith('bz-bill:'))
        .map((c) => ({ id: c.id, name: c.name }));
    },
    /** 执行本插件命令；接受完整 id 或短 id */
    command: (id: string): boolean => {
      const raw = String(id ?? '').trim();
      if (!raw) return false;
      const full = raw.startsWith('bz-bill:') ? raw : `bz-bill:${raw}`;
      const reg = (this.app as unknown as { commands?: { listCommands?: () => Array<{ id: string; name: string }>; executeCommandById?: (id: string) => unknown } }).commands;
      if (!(reg?.listCommands?.() ?? []).some((c) => c.id === full)) return false;
      reg?.executeCommandById?.(full);
      return true;
    },
    /** 全量快照：账目 / 账户 / 分类 / 预算 / 规则 / 批次 / 变更 / 丢弃 / 待审核 */
    snapshot: async () => ({
      entries: await this.repo.listEntries(),
      accounts: await this.repo.listAccounts(),
      categories: await this.repo.listCategories(),
      budgets: await this.repo.listBudgets(),
      rules: await this.repo.listRules(),
      batches: await this.repo.listBatches(),
      changes: await this.repo.listChanges(),
      dropped: await this.repo.listDropped(),
      pending: this.pendingImports.map((p) => ({ ...p })),
    }),
    /** 账目读取与修改 */
    listEntries: async (filter?: EntryFilter): Promise<Entry[]> => this.repo.listEntries(filter),
    getEntry: async (id: string): Promise<Entry | null> => this.repo.getEntry(String(id ?? '')),
    updateEntry: async (id: string, patch: Partial<Entry>): Promise<void> => this.repo.updateEntry(String(id ?? ''), patch),
    updateEntries: async (patches: { id: string; patch: Partial<Entry> }[]): Promise<void> => this.repo.updateEntries(Array.isArray(patches) ? patches : []),
    removeEntries: async (ids: string[]): Promise<void> => this.repo.removeEntries(Array.isArray(ids) ? ids : []),
    /** 账户 / 分类 / 预算 / 规则 */
    listAccounts: async (): Promise<Account[]> => this.repo.listAccounts(),
    putAccount: async (account: Account): Promise<void> => this.repo.putAccount(account),
    listCategories: async (): Promise<Category[]> => this.repo.listCategories(),
    allCategories: (): Category[] => this.allCategories(),
    categoryById: (id?: string): Category | undefined => this.categoryById(id),
    putCategories: async (cats: Category[]): Promise<void> => this.repo.putCategories(Array.isArray(cats) ? cats : []),
    deleteCategories: async (ids: string[]): Promise<void> => this.repo.deleteCategories(Array.isArray(ids) ? ids : []),
    listBudgets: async (): Promise<Budget[]> => this.repo.listBudgets(),
    putBudget: async (budget: Budget): Promise<void> => this.repo.putBudget(budget),
    listRules: async (): Promise<Rule[]> => this.repo.listRules(),
    putRule: async (rule: Rule): Promise<void> => this.repo.putRule(rule),
    deleteRule: async (id: string): Promise<void> => this.repo.deleteRule(String(id ?? '')),
    /** 批次 / 原始记录 / 待审 / 变更 */
    listBatches: async (): Promise<ImportBatch[]> => this.repo.listBatches(),
    listTxns: async (batchId: string): Promise<Txn[]> => this.repo.listTxns(String(batchId ?? '')),
    getRawRecords: async (batchId: string): Promise<RawRecord[]> => this.repo.getRawRecords(String(batchId ?? '')),
    listDropped: async (batchId?: string): Promise<unknown[]> => this.repo.listDropped(batchId),
    listChanges: async (): Promise<unknown[]> => this.repo.listChanges(),
    getSettings: () => ({ ...this.settings }),
    /** 录入 / 导入 / 审核 */
    importManualEntry: (input: ManualEntryInput, opts: { open?: boolean } = {}): Promise<CommitResult> => this.importManualEntry(input, opts),
    confirmPending: (txnId?: unknown): Promise<boolean> => this.confirmPending(txnId),
    ignorePending: (txnId?: unknown): Promise<boolean> => this.ignorePending(txnId),
    importFromBytes: (fileName: string, bytes: Uint8Array) => this.importFromBytes(fileName, bytes),
    importFiles: (files: Array<{ name: string; bytes: Uint8Array }>, choices?: Map<string, ImportChoice>) => this.importFiles(files, choices),
    persistImport: (): Promise<boolean> => this.persistImport(),
    restoreImports: () => this.restoreImports(),
    restoreImport: () => this.restoreImport(),
    removePendingImport: (batchId: string): Promise<void> => this.removePendingImport(batchId),
    pairRefundsNow: (): Promise<number> => this.pairRefundsNow(),
    pruneRawRecords: (): Promise<void> => this.pruneRawRecords(),
    /** 备份 / 恢复 / 数据目录 */
    backupNow: () => this.backupNow(),
    restoreBackup: (zipBytes: Uint8Array) => this.restoreBackup(zipBytes),
    clearAllData: () => this.clearAllData(),
    storeDir: (): string => this.storeDir(),
    inboxDir: (): string => this.inboxDir(),
    attachmentDir: (): string => this.attachmentDir(),
    changeDataRoot: (raw: string) => this.changeDataRoot(raw),
    loadSettings: (): Promise<void> => this.loadSettings(),
    saveSettings: (): Promise<void> => this.saveSettings(),
    scanInboxNow: (): Promise<number> => this.scanInboxNow(),
    /** 界面入口 */
    openPane: (pane: PaneId, opts: { refresh?: boolean } = {}): Promise<void> => this.openPane(pane, opts),
    openHome: (): Promise<void> => this.openHome(),
    openReview: (): Promise<void> => this.openReview(),
    openBills: (opts?: { categoryId?: string; merchant?: string; id?: string }): Promise<void> => this.openBills(opts),
    openInsight: (): Promise<void> => this.openInsight(),
    openChat: (): Promise<void> => this.openChat(),
    openSettingsPane: (): Promise<void> => this.openSettingsPane(),
    openQuickEntry: (): void => this.openQuickEntry(),
    openEntryModal: (tab: EntryTab): void => this.openEntryModal(tab),
    pickFile: (): void => this.pickFile(),
    refreshViews: (): Promise<void> => this.refreshViews(),
    markPaneDirty: (pane: PaneId): void => this.markPaneDirty(pane),
    /** AI */
    aiConfigured: (): boolean => this.aiConfigured(),
    aiModelLabel: (): string => this.aiModelLabel(),
    aiModelName: (): Promise<string> => this.aiModelName(),
    loadAiCache: () => this.loadAiCache(),
    clearAiCache: (): Promise<boolean> => this.clearAiCache(),
    runAiClassify: (onProgress?: (done: number, total: number) => void, scope: 'unknown' | 'all' = 'unknown', target?: ImportResult) =>
      this.runAiClassify(onProgress, scope, target),
    askLedgerAi: (question: string, history: LedgerTurn[] = [], onDelta?: (delta: string) => void, signal?: AbortSignal, options: { recap?: boolean } = {}) =>
      this.askLedgerAi(question, history, onDelta, signal, options),
    loadChatSessions: () => this.loadChatSessions(),
    saveChatSessions: (sessions: ChatSession[]): Promise<void> => this.saveChatSessions(sessions),
    /** 通用动作入口：按 action 调本门面任意方法；参数用 payload.args 或常用命名参数 */
    invoke: async (action: string, payload: Record<string, unknown> = {}) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      const key = String(action ?? '').trim().replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      const api = this.billApi as unknown as Record<string, unknown>;
      const text = (v: unknown): string => typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
      let args: unknown[];
      switch (key) {
        case 'command': args = [text(p.id)]; break;
        case 'listEntries': args = [p.filter ?? (Object.keys(p).length ? p : undefined)]; break;
        case 'getEntry':
        case 'deleteRule': args = [text(p.id)]; break;
        case 'updateEntry': args = [text(p.id), p.patch ?? {}]; break;
        case 'updateEntries': args = [Array.isArray(p.patches) ? p.patches : []]; break;
        case 'removeEntries':
        case 'deleteCategories': args = [Array.isArray(p.ids) ? p.ids : []]; break;
        case 'putAccount': args = [p.account ?? p]; break;
        case 'putCategories': args = [Array.isArray(p.categories ?? p.cats) ? (p.categories ?? p.cats) : []]; break;
        case 'putBudget': args = [p.budget ?? p]; break;
        case 'putRule': args = [p.rule ?? p]; break;
        case 'listTxns':
        case 'getRawRecords':
        case 'removePendingImport': args = [text(p.batchId)]; break;
        case 'listDropped': args = [p.batchId]; break;
        case 'importManualEntry': args = [p.input ?? p, p.opts ?? {}]; break;
        case 'confirmPending':
        case 'ignorePending': args = [p.id ?? p.txnId]; break;
        case 'importFromBytes': args = [text(p.name ?? p.fileName), p.bytes]; break;
        case 'importFiles': args = [Array.isArray(p.files) ? p.files : [], p.choices instanceof Map ? p.choices : undefined]; break;
        case 'restoreBackup': args = [p.bytes ?? p.zipBytes]; break;
        case 'changeDataRoot': args = [text(p.path ?? p.dir)]; break;
        case 'openPane': args = [p.pane, p.opts ?? {}]; break;
        case 'openEntryModal': args = [p.tab]; break;
        case 'markPaneDirty': args = [p.pane]; break;
        case 'saveChatSessions': args = [Array.isArray(p.sessions) ? p.sessions : []]; break;
        case 'call': {
          const method = text(p.method).trim();
          if (!method || typeof api[method] !== 'function' || method === 'invoke') {
            return { ok: false, message: `不支持的动作：${action}` };
          }
          args = Array.isArray(p.args) ? p.args : [];
          break;
        }
        default:
          if (Array.isArray(p.args)) args = p.args;
          else if ('arg' in p) args = [p.arg];
          else args = Object.keys(p).length ? [p] : [];
      }
      const method = key === 'call' ? text(p.method).trim() : key;
      const fn = api[method];
      if (!fn || typeof fn !== 'function' || method === 'invoke') {
        return { ok: false, message: `不支持的动作：${action}` };
      }
      try {
        const value = await (fn as (...a: unknown[]) => unknown).apply(this.billApi, args);
        if (value && typeof value === 'object' && typeof (value as { ok?: unknown }).ok === 'boolean') {
          const r = value as { ok: boolean; message?: string; data?: unknown };
          return { ok: r.ok, ...(r.message ? { message: r.message } : {}), ...(r.data !== undefined ? { data: r.data } : {}) };
        }
        if (typeof value === 'boolean') {
          // aiConfigured 的 false 是「未配置」这一查询结果，不是动作失败
          return method === 'aiConfigured' ? { ok: true, data: value } : { ok: value, data: value };
        }
        return value === undefined ? { ok: true } : { ok: true, data: value };
      } catch (e: unknown) {
        return { ok: false, message: e instanceof Error && e.message ? e.message : '操作失败' };
      }
    },
    /** 动作清单：给新工作台组件做能力发现 */
    manifest: (): string[] => [
      'commands', 'command', 'snapshot', 'listEntries', 'getEntry', 'updateEntry', 'updateEntries', 'removeEntries',
      'listAccounts', 'putAccount', 'listCategories', 'allCategories', 'categoryById', 'putCategories', 'deleteCategories',
      'listBudgets', 'putBudget', 'listRules', 'putRule', 'deleteRule', 'listBatches', 'listTxns', 'getRawRecords',
      'listDropped', 'listChanges', 'getSettings', 'importManualEntry', 'confirmPending', 'ignorePending', 'importFromBytes',
      'importFiles', 'persistImport', 'restoreImports', 'restoreImport', 'removePendingImport', 'pairRefundsNow',
      'pruneRawRecords', 'backupNow', 'restoreBackup', 'clearAllData', 'storeDir', 'inboxDir', 'attachmentDir',
      'changeDataRoot', 'loadSettings', 'saveSettings', 'scanInboxNow', 'openPane', 'openHome', 'openReview', 'openBills',
      'openInsight', 'openChat', 'openSettingsPane', 'openQuickEntry', 'openEntryModal', 'pickFile', 'refreshViews',
      'markPaneDirty', 'aiConfigured', 'aiModelLabel', 'aiModelName', 'loadAiCache', 'clearAiCache', 'runAiClassify',
      'askLedgerAi', 'loadChatSessions', 'saveChatSessions', 'call',
    ],
  };

  /** AI 分类进行中：挡住连点重复发请求 */
  private aiRunning = false

  get isAiRunning(): boolean {
    return this.aiRunning
  }

  /** 自定义分类（内置之外的），启动时加载，新增/删除后刷新 */
  private customCategories: Category[] = []
  /** 内置 + 自定义的合并结果；分类名在列表里被逐行查询，不能每次重建 */
  private categoryCache: Category[] | null = null

  /** 账单信箱监听器 */
  private inbox: ObsidianInbox | null = null
  /** 信箱攒批缓冲：一次导入多个文件才能在同一个批次里去重 */
  private inboxPending = new Map<string, PendingInboxFile>()
  private inboxTimer: number | null = null
  /** 挂在 body 上的临时文件选择框，取消/卸载时都要清掉 */
  private filePicker: HTMLInputElement | null = null

  override async onload(): Promise<void> {
    await this.loadSettings()
    // 共享 Reader 配置先热一次：界面上那些同步判断才不用等异步读盘
    if (this.settings.aiShareReader) void ensureReaderAi(this.app, true)
    // 授权只落码原文：data.json 是真相，localStorage 只是换机 / 清缓存后的兜底
    setLicenseBackend({
      read: () => ({
        code: this.settings.licenseKey,
        activatedAt: this.settings.licenseActivatedAt,
      }),
      write: (raw) => {
        this.settings.licenseKey = raw.code
        this.settings.licenseActivatedAt = raw.activatedAt
        void this.saveSettings()
      },
    })
    // 界面文案在渲染时现取，必须在建任何视图之前把语言定下来
    initLocale(this.settings.language, hostLanguageCode())
    this.licenseClosed = false
    setLicenseApiBase(this.settings.licenseApiBase || '')

    // 停用名单要联网核对：core 不碰 obsidian，真正的 requestUrl 在平台层注入
    setRevokedHttp(createRevokedHttp())
    /* 停用标记也落正式数据：只清 localStorage 不该让「已判死」消失 */
    setRevokedBackend({
      read: () => this.settings.revokedMark,
      write: (raw) => {
        this.settings.revokedMark = raw
        void this.saveSettings()
      },
    })
    setEntitlementVersions(this.manifest.version)
    // 启动时核对一次（24 小时内不重复）。拉不到就放着，不能因此把人降级
    void refreshLicense()
    // 在线授权：先按缓存策略应用离线宽限 / 最低版本，再后台上报一次并按时钟复核
    this.applyOfflinePolicy(Date.now(), { startup: true })
    this.applyMinVersionPolicy(this.currentLicensePolicy())
    this.licenseReportTimer = window.setTimeout(() => {
      this.licenseReportTimer = null
      if (!this.licenseClosed) void this.reportLicenseCheck()
    }, 1500)
    if ((this.settings.licensePendingDeactivate || []).length) {
      this.licenseDeactivateTimer = window.setTimeout(() => {
        this.licenseDeactivateTimer = null
        if (!this.licenseClosed) void this.flushPendingDeactivate()
      }, 2000)
    }
    this.scheduleLicenseCheck()
    if (Date.now() - (Number(this.settings.licenseApiBaseAt) || 0) > LICENSE_CONFIG_TTL_MS) {
      void this.refreshLicenseApiBase({ gapMs: 0, timeoutMs: 4000, budgetMs: 6000 })
    }
    /* 三源探活：后台并发跑一次，不挡首屏。10 分钟内重复调用直接返回，
       结果只用来「先试哪条源」，不影响功能有没有。 */
    void probeSources()
    /* 支持者名单与更新日志：24 小时内成功拉到过就直接用缓存，不再发请求；
       没拉到（断网 / 三条源都不通）什么都不写，下次启动接着试。 */
    void refreshPatrons()
    void refreshChangelog()
    /* 更新检查：24 小时最多查一次，有新版就出提示条，失败静默。
       拿到线上版本号后回灌给授权层——试用码的版本门要用它判「是不是最新版」。 */
    void ensureLatestVersion().then((latest) => {
      if (!latest) return
      setEntitlementVersions(this.manifest.version, latest)
      /* 提示条是外壳渲染时算的，而这次检查多半回来得比渲染晚：
         逐窗补插一条，否则用户得等下次开窗才知道有新版本。 */
      for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
        const view = leaf.view
        if (view instanceof ShellView) view.showUpdateBar()
      }
    })

    // 启动期三道旧目录迁移并成一趟（旧账本搬到库根 / 散落收件箱・附件收进容器 / storage/ 上提）：
    // 五处目录探测并发发出，只有真探测到旧目录才搬；失败不挡启动
    try {
      const migration = await runStartupMigrations(
        this.app.vault.adapter,
        this.app.vault.configDir,
        this.settings.dataRoot,
        [
          ['bz-bill-inbox', this.inboxDir()],
          ['bz-bill-attachments', this.attachmentDir()],
        ],
      )
      if (migration.legacyMoved > 0) {
        new Notice(t('settings.data.migrated', { n: migration.legacyMoved }))
      }
      for (const item of migration.scattered) {
        if (item.moved > 0) {
          new Notice(t('settings.data.dirMigrated', { from: item.from, to: item.to }))
        }
      }
    } catch (error) {
      new Notice(
        t('settings.data.migrateFail', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
    }

    this.repo = new JsonlRepo(this.storeDir(), new ObsidianFilePort(this.app.vault.adapter))

    // 坏行不阻断启动，但必须让用户知道：静默跳过只会让人觉得「怎么少了几笔」。
    // 先触发一次索引构建，坏行计数才有值。
    void this.repo
      .listEntries()
      .then(() => {
        const bad = this.repo.takeBadLines()
        if (bad > 0) new Notice(t('main.notice.badRows', { n: bad }))
        /* 盘上的账本比本插件新：用户降级回了旧版。不阻断使用，但必须说一句——
           旧版重写整月分片时会把它不认识的字段抹掉。 */
        if (this.repo.storeIsNewer()) new Notice(t('main.notice.storeNewer'), 12000)
      })
      .catch(() => undefined)
    this.attachments = new AttachmentStore(this.app)
    this.backupStore = new BackupStore(this.app)
    // 待审队列文件与自定义分类互不依赖：两趟读盘一起发出（回收目录的残留清理会顺带跑，别串行等）
    const pendingImportsTask = this.restoreImports()
    await this.loadCustomCategories()

    this.registerView(SHELL_VIEW_TYPE, (leaf: WorkspaceLeaf) => new ShellView(leaf, this))
    this.watchModalContainers()

    // 侧边栏只留两个：进主面板、记一笔。页面切换在面板自己的顶栏里，
    // 不必在 Obsidian 的图标栏上再摆一遍。图标与主面板 tab 共用 PLUGIN_ICON。
    this.addRibbonIcon(PLUGIN_ICON, t('app.name'), () => {
      void this.openPane('home')
    })
    this.addRibbonIcon('plus-circle', t('ribbon.entry'), () => {
      // 通用「记一笔」：没解锁的人先看手动表单，别一上来就被付费页拦住
      this.openQuickEntry()
    })

    this.addCommand({
      id: 'open-home',
      name: t('cmd.openHome'),
      callback: () => void this.openHome(),
    })
    this.addCommand({
      id: 'open-review',
      name: t('cmd.openReview'),
      callback: () => void this.openReview(),
    })
    this.addCommand({
      id: 'open-bills',
      name: t('cmd.openBills'),
      callback: () => void this.openBills(),
    })
    this.addCommand({
      id: 'open-insight',
      name: t('cmd.openInsight'),
      callback: () => void this.openInsight(),
    })
    this.addCommand({
      id: 'open-chat',
      name: t('cmd.openChat'),
      callback: () => void this.openChat(),
    })
    this.addCommand({
      id: 'import-file',
      name: t('cmd.importFile'),
      callback: () => this.pickFile(),
    })
    this.addCommand({
      id: 'entry-manual',
      name: t('cmd.entryManual'),
      callback: () => this.openEntryModal('manual'),
    })
    this.addCommand({
      id: 'entry-screenshot',
      name: t('cmd.entryScreenshot'),
      callback: () => this.openEntryModal('screenshot'),
    })
    // 设置不再是 Obsidian 原生设置里的一个页签：它搬进了主界面，
    // 改完一个开关切回账单就能看见效果，不用在两个窗口之间来回跳。
    this.restartInbox()

    // 「原始账单保留天数」不能只是个设置项：启动时清掉过期的 raw 分片。
    // 先恢复待审批次，待审的原始行不能删——用户还没审就补不回来了。
    this.pendingImports = await pendingImportsTask
    void this.pruneRawRecords()
  }

  /**
   * 给 Obsidian 的 `.modal-container` 补标记类，替代 CSS `:has()`。
   *
   * 社区目录把 `:has()` 标成性能警告（大范围选择器失效），而容器层的那几条
   * 规则（隐藏原生关闭钮、手机抽屉贴底）只能用容器上的类来表达。宿主把
   * `.modal-container` 直接插在 body 下，这里只监听 body 的直接子节点；
   * 命中 bill 自己的弹窗才加类，不影响别的插件。弹窗先插入容器、`onOpen`
   * 里才添 `.bz-bill-sheet` 等类，所以下一拍再补一次标记。
   */
  private watchModalContainers(): void {
    const marked = (modal: Element): boolean =>
      modal.classList.contains('bz-bill-sheet') ||
      modal.classList.contains('bz-rw-modal') ||
      modal.classList.contains('bz-chg-note')
    const mark = (container: HTMLElement): void => {
      if (!container.classList.contains('modal-container')) return
      const modal = Array.from(container.children).find((el) => el.classList.contains('modal'))
      if (modal === undefined) return
      if (modal.classList.contains('bz-bill-sheet')) {
        container.addClass('bz-bill-sheet-host')
        container.addClass('bz-ours')
      }
      if (modal.classList.contains('bz-rw-modal') || modal.classList.contains('bz-chg-note')) {
        container.addClass('bz-ours')
      }
    }
    /** 容器在 onOpen 之前就插进来了：弹窗还没带类时等它 class 变化再补标记 */
    const watch = (container: HTMLElement): void => {
      mark(container)
      const modal = Array.from(container.children).find((el) => el.classList.contains('modal'))
      if (modal === undefined || marked(modal)) return
      const watcher = new MutationObserver(() => {
        if (!marked(modal)) return
        mark(container)
        watcher.disconnect()
      })
      watcher.observe(modal, { attributes: true, attributeFilter: ['class'] })
      window.setTimeout(() => watcher.disconnect(), 4000)
    }
    for (const container of document.body.findAll('.modal-container')) mark(container)
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (!node.instanceOf(HTMLElement)) continue
          const el = node
          if (el.classList.contains('modal-container')) watch(el)
          for (const nested of el.findAll('.modal-container')) watch(nested)
        }
      }
    })
    observer.observe(document.body, { childList: true })
    this.register(() => observer.disconnect())
  }

  /**
   * 升级后第一次打开主面板：弹一次这一版的更新日志。
   *
   * 与 Reader 同一口径——**每个版本只自动弹一次**，看过哪一版记在本机
   * data.json（不随库同步：电脑上看过，手机上还该弹）。
   * 用户点「更新提示条 → 看日志」不受影响，那扇窗随时能再开。
   */
  maybeShowChangelog(): boolean {
    const version = this.manifest.version
    if (!shouldAutoOpenChangelog(version, this.settings.changelogSeenVersion)) return false
    this.settings.changelogSeenVersion = version
    void this.saveSettings()
    new ChangelogModal(this.app, { version }).open()
    return true
  }

  /* ── 在线授权（2026-12-28 与 bz Reader 一比一对齐） ───────────── */

/** 在线授权定时上报的定时器 */
  private licenseCheckTimer: number | null = null
  /** 启动后延迟上报 / 补发待注销的一次性定时器（卸载时清掉） */
  private licenseReportTimer: number | null = null
  private licenseDeactivateTimer: number | null = null
  /** 一次只弹一条服务端公告 */
  private licenseNoticeBusy = false
  /** 插件卸载后停止一切在线回报 */
  private licenseClosed = false
  /** 同一会话公告只查一次（spec 2.4：不在 onload / 定时器里弹） */
  private announcementCheckedThisSession = false

  /** 在线授权：设备安装标识（首次生成后落盘，服务端按它认设备名额） */
  private ensureLicenseInstallId(): string {
    const cur = String(this.settings.licenseInstallId || '').trim()
    if (cur) return cur
    let next = ''
    try {
      next = crypto.randomUUID()
    } catch {
      next = ''
    }
    if (!next) next = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    this.settings.licenseInstallId = next
    void this.saveSettings()
    return next
  }

  /** 在线授权：随机库标识（不是库名 / 路径，只用于按库定向公告） */
  private ensureLicenseVaultId(): string {
    const cur = String(this.settings.licenseVaultId || '').trim()
    if (cur) return cur
    let next = ''
    try {
      next = crypto.randomUUID()
    } catch {
      next = ''
    }
    if (!next) next = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    this.settings.licenseVaultId = next
    void this.saveSettings()
    return next
  }

  /** 在线授权请求的公共环境信息；库名只给管理台辨认，不参与判定。 */
  private licenseMeta(installId: string) {
    let vaultLabel = ''
    try {
      vaultLabel = String(this.app.vault.getName() || '')
    } catch {
      vaultLabel = ''
    }
    return licenseApiMeta(
      installId,
      String(this.manifest?.version || ''),
      this.ensureLicenseVaultId(),
      vaultLabel,
    )
  }

  /** 这次请求没拿到「授权结论」，而是接口本身没走通：断网 / 超时 / 5xx / 地址失效。 */
  private licenseEndpointUnavailable(res: LicenseApiResult): boolean {
    const err = res.error || ''
    return (
      err === 'offline' ||
      err === 'timeout' ||
      err === 'server_error' ||
      err === 'server_misconfigured' ||
      /^http_\d+$/.test(err)
    )
  }

  /** 上次 check 缓存的策略；离线时也能读，不依赖网络。 */
  private currentLicensePolicy(): LicensePolicy | undefined {
    const raw = this.settings.licensePolicy as Record<string, unknown> | undefined
    if (!raw || typeof raw !== 'object' || typeof raw.version !== 'number') return undefined
    return normalizePolicy(raw)
  }

  /**
   * 按缓存策略算离线宽限；0=不限制，-1=每次启动必须联网，>0=天数。
   * startup=true 时 -1 先不锁，沿用上次状态，等 reportLicenseCheck 结果。
   */
  private applyOfflinePolicy(now = Date.now(), opts: { startup?: boolean } = {}): boolean {
    const p = this.currentLicensePolicy()
    const hasLicense = Boolean(currentLicenseCode())
    let blocked = false
    if (hasLicense && p && p.offlineGraceDays !== 0) {
      const last = Number(this.settings.licenseLastCheckAt) || 0
      if (p.offlineGraceDays < 0) {
        blocked = !opts.startup
      } else {
        blocked = !last || now - last > p.offlineGraceDays * 24 * 60 * 60 * 1000
      }
    }
    const before = getLicenseState().offlineBlocked === true
    setOfflinePolicyBlock(blocked)
    return blocked !== before
  }

  /** 服务端策略要求的最低版本：当前版本低于门槛时临时关闭高级功能。 */
  private applyMinVersionPolicy(policy?: LicensePolicy): boolean {
    const min = String(policy?.minPluginVersion || '').trim()
    const now = String(this.manifest?.version || '').trim()
    const blocked = Boolean(min && now && hasUpdate(now, min))
    const before = getLicenseState().minVersionBlocked === true
    setMinVersionBlock(blocked)
    return blocked !== before
  }

  /** 缓存服务端策略；值变了才落盘，并按新的 check 间隔重排定时器。 */
  private rememberLicensePolicy(policy?: LicensePolicy): boolean {
    if (!policy) return false
    const minChanged = this.applyMinVersionPolicy(policy)
    const prev = JSON.stringify(this.settings.licensePolicy ?? null)
    const next = JSON.stringify(policy)
    if (prev === next) return minChanged
    this.settings.licensePolicy = policy
    this.settings.licensePolicyAt = Date.now()
    void this.saveSettings()
    if (this.licenseCheckTimer !== null) {
      window.clearInterval(this.licenseCheckTimer)
      this.licenseCheckTimer = null
      this.scheduleLicenseCheck()
    }
    return minChanged
  }

  /** 授权态变化：通知界面重绘。 */
  private notifyLicenseChanged(): void {
    try {
      document.dispatchEvent(new Event('bz-bill:license-changed', { bubbles: true }))
    } catch {
      /* 纯函数测试环境：忽略 */
    }
  }

  /** 服务端公告 → 现有公告弹窗的数据形状。 */
  private licenseNoticeToAnnouncement(n: LicenseNotice): Announcement {
    const blocks: AnnouncementBlock[] = [{ type: 'text', text: { zh: n.body, en: n.body } }]
    if (n.actionUrl) {
      blocks.push({
        type: 'link',
        text: {
          zh: n.actionLabel || t('announce.licenseOpen'),
          en: n.actionLabel || t('announce.licenseOpen'),
        },
        href: n.actionUrl,
      })
    }
    return {
      id: `license:${n.id}`,
      title: n.title ? { zh: n.title, en: n.title } : { zh: t('announce.licenseNotice'), en: t('announce.licenseNotice') },
      blocks,
      severity: n.severity,
      dismissible: n.dismissible,
    }
  }

  /** 只弹一条优先级最高的未读公告；once=false 的不记账，下次 check 还会出现。 */
  private async maybeShowLicenseNotice(notices?: LicenseNotice[]): Promise<void> {
    if (this.licenseClosed || this.licenseNoticeBusy || !notices?.length) return
    if (this.currentLicensePolicy()?.announcementsEnabled === false) return
    const seen = new Set(this.settings.licenseNoticeSeenIds || [])
    const next = notices
      .filter((n) => n && n.id && !seen.has(n.id))
      .sort((a, b) => b.priority - a.priority)[0]
    if (!next) return
    this.licenseNoticeBusy = true
    try {
      if (next.once) {
        this.settings.licenseNoticeSeenIds = [
          ...(this.settings.licenseNoticeSeenIds || []),
          next.id,
        ].slice(-80)
        await this.saveSettings()
      }
      new AnnouncementModal(this.app, this.licenseNoticeToAnnouncement(next)).open()
    } finally {
      this.licenseNoticeBusy = false
    }
  }

  /** 按策略里的 checkIntervalHours 定时上报；卸载时清掉。 */
  private scheduleLicenseCheck(): void {
    if (this.licenseCheckTimer !== null || this.licenseClosed) return
    const hours = Math.max(1, this.currentLicensePolicy()?.checkIntervalHours ?? 6)
    this.licenseCheckTimer = window.setInterval(
      () => void this.reportLicenseCheck(),
      hours * 60 * 60 * 1000,
    )
  }

  /**
   * 已激活用户启动后上报一次并定期再报：服务端返回 revoked / policy / notices 都就地生效。
   * 在线接口不可达时才退回旧停用名单备用核对。
   */
  private async reportLicenseCheck(
    opts: { legacyFallback?: boolean } = {},
  ): Promise<'hit' | 'clear' | 'expired' | 'unknown' | 'unavailable'> {
    if (this.licenseClosed) return 'unknown'
    const code = currentLicenseCode()
    if (!code) return 'unknown'
    const meta = this.licenseMeta(this.ensureLicenseInstallId())
    let res = await checkOnline(code, meta)
    if (this.licenseClosed) return 'unknown'
    let uiChanged = this.rememberLicensePolicy(res.policy)

    if (this.licenseEndpointUnavailable(res)) {
      const moved = await this.refreshLicenseApiBase({ gapMs: 0, timeoutMs: 4000, budgetMs: 6000 })
      if (this.licenseClosed) return 'unknown'
      if (moved) {
        res = await checkOnline(code, meta)
        if (this.licenseClosed) return 'unknown'
        uiChanged = this.rememberLicensePolicy(res.policy) || uiChanged
      }
    }

    if (this.licenseEndpointUnavailable(res)) {
      if (res.error === 'offline' || res.error === 'timeout') {
        if (this.applyOfflinePolicy()) uiChanged = true
      } else {
        console.warn('[bz-bill] online license check:', res.error || 'failed')
      }
      if (opts.legacyFallback !== false) this.watchRevoked()
      if (uiChanged) this.notifyLicenseChanged()
      return 'unavailable'
    }

    let effective = res
    if (res.ok && res.known === false) {
      const policy = res.policy ?? this.currentLicensePolicy()
      if (policy?.backfillEnabled !== false) {
        const bf = await backfillOnline(code, meta)
        if (this.licenseClosed) return 'unknown'
        uiChanged = this.rememberLicensePolicy(bf.policy) || uiChanged
        if (bf.ok || bf.revoked || bf.error === 'revoked' || bf.status === 'revoked') {
          effective = bf
        } else if (!this.licenseEndpointUnavailable(bf)) {
          console.warn('[bz-bill] license backfill:', bf.error)
        }
      }
      if (effective === res) {
        if (uiChanged) this.notifyLicenseChanged()
        return 'unknown'
      }
    }

    if (effective.revoked || effective.error === 'revoked' || effective.status === 'revoked') {
      const at = Date.parse(effective.serverTime || '') || Date.now()
      markRevoked(code, at, 'server')
      markRevokedChecked(Date.now())
      await this.saveSettings()
      new Notice(t('notice.license.revoked', { id: effective.codeId || getLicenseState().licenseId || '' }))
      const ban = effective.notice || (effective.notices || []).find((n) => n.severity === 'error')
      await this.maybeShowLicenseNotice(ban ? [ban] : effective.notices)
      this.notifyLicenseChanged()
      return 'hit'
    }

    if (effective.ok) {
      if (effective.known !== false) confirmLicenseActiveByServer(Date.now())
      this.settings.licenseLastCheckAt = Date.now()
      await this.saveSettings()
      setOfflinePolicyBlock(false)
      if (effective.notices?.length) await this.maybeShowLicenseNotice(effective.notices)
      if (uiChanged) this.notifyLicenseChanged()
      return effective.status === 'expired' ? 'expired' : 'clear'
    }

    console.warn('[bz-bill] online license check:', effective.error || 'failed')
    if (uiChanged) this.notifyLicenseChanged()
    return 'unknown'
  }

  /** 拉一次在线授权地址配置（docs/license.json）并落到插件数据；返回地址是否真的变了。 */
  private async refreshLicenseApiBase(opts?: RefreshConfigOpts): Promise<boolean> {
    const before = currentLicenseApiBase()
    const res = await refreshLicenseApiConfig(opts)
    if (!res.ok) return false
    const next = setLicenseApiBase(res.apiBase)
    this.settings.licenseApiBase = next === DEFAULT_LICENSE_API_BASE ? '' : next
    this.settings.licenseApiBaseAt = Date.now()
    void this.saveSettings()
    return next !== before
  }

  /**
   * 激活码唯一入口：在线服务端先行（验签 / 封禁 / 设备上限）；
   * 服务端只做复核与落盘；接口本身不可达才按策略决定是否退回旧版本地激活。
   */
  async activateOnlineLicense(
    code: string,
  ): Promise<{ ok: boolean; message: string; revoked?: boolean }> {
    const clean = String(code || '').trim()
    if (!clean) return { ok: false, message: t('lic.noCode') }
    const meta = this.licenseMeta(this.ensureLicenseInstallId())
    let online = await activateOnline(clean, meta)
    this.rememberLicensePolicy(online.policy)

    if (this.licenseEndpointUnavailable(online)) {
      const moved = await this.refreshLicenseApiBase({ gapMs: 0, timeoutMs: 4000, budgetMs: 6000 })
      if (moved) {
        online = await activateOnline(clean, meta)
        this.rememberLicensePolicy(online.policy)
      }
      if (this.licenseEndpointUnavailable(online)) {
        const policy = this.currentLicensePolicy()
        if (policy?.requireOnlineActivation !== false) {
          console.warn(
            '[bz-bill] online license unavailable; offline activation not allowed:',
            online.error,
          )
          return {
            ok: false,
            message:
              online.error === 'offline' || online.error === 'timeout'
                ? t('lic.needOnline')
                : t('lic.sourceUnreachable'),
          }
        }
        console.warn('[bz-bill] online license unavailable, falling back to local activation:', online.error)
        return this.activateLicenseFallback(clean)
      }
    }

    if (!online.ok && online.error === 'code_not_found') {
      const bf = await backfillOnline(clean, meta)
      this.rememberLicensePolicy(bf.policy)
      if (this.licenseEndpointUnavailable(bf)) {
        console.warn('[bz-bill] online license backfill unavailable:', bf.error)
        return {
          ok: false,
          message:
            bf.error === 'offline' || bf.error === 'timeout'
              ? t('lic.needOnline')
              : t('lic.sourceUnreachable'),
        }
      }
      online = bf
    }

    const revokedVerdict = online.revoked || online.error === 'revoked' || online.status === 'revoked'
    const revocationIgnored =
      revokedVerdict && (online.policy ?? this.currentLicensePolicy())?.enforceRevocation === false
    if (revocationIgnored) {
      online = {
        ...online,
        ok: true,
        error: undefined,
        status: 'active',
        revoked: undefined,
        notice: undefined,
        notices: [],
      }
    }
    if (revokedVerdict && !revocationIgnored) {
      markRevoked(clean, Date.parse(online.serverTime || '') || Date.now(), 'server')
      if (currentLicenseCode() === clean) {
        await this.saveSettings()
      }
      const ban = online.notice || (online.notices || []).find((n) => n.severity === 'error')
      new Notice(t('notice.license.revoked', { id: online.codeId || getLicenseState().licenseId || '' }))
      await this.maybeShowLicenseNotice(ban ? [ban] : [])
      this.notifyLicenseChanged()
      return { ok: false, message: t('lic.err.revoked'), revoked: true }
    }

    if (!online.ok) {
      if (online.error === 'max_activations' || online.status === 'device_limit') {
        return { ok: false, message: t('lic.deviceLimit', { max: online.maxAct ?? 0 }) }
      }
      if (online.error === 'expired' || online.status === 'expired') {
        return {
          ok: false,
          message: t('lic.expired', {
            date: online.exp ? new Date(online.exp).toLocaleDateString() : '',
          }),
        }
      }
      if (online.error === 'code_not_found') return { ok: false, message: t('lic.codeNotFound') }
      if (online.error === 'invalid_code_format' || online.error === 'code_required') {
        return { ok: false, message: t('lic.badFormat') }
      }
      return { ok: false, message: t('lic.invalid') }
    }

    const local = await applyOnlineActivation(clean)
    if (!local.ok) return local
    const now = Date.now()
    confirmLicenseActiveByServer(now)
    this.settings.licenseLastCheckAt = now
    this.settings.licenseKey = clean
    setOfflinePolicyBlock(false)
    this.applyMinVersionPolicy(this.currentLicensePolicy())
    const notices = [...(online.notices || [])]
    if (online.notice) notices.push(online.notice)
    await this.saveSettings()
    await this.maybeShowLicenseNotice(notices)
    this.notifyLicenseChanged()
    return local
  }

  /** 在线接口连不上时的退路：纯本地激活（验签 → 停用名单 → 试用码最新版检查 → 落盘）。 */
  private async activateLicenseFallback(
    clean: string,
  ): Promise<{ ok: boolean; message: string; revoked?: boolean }> {
    const res = await activateLicenseOf(clean)
    if (!res.ok) return res
    await this.saveSettings()
    this.notifyLicenseChanged()
    return res
  }

  /**
   * 设置页「注销」按钮：清授权状态 + 落盘码一起清；
   * 释放服务端设备名额，接口不可用先记入 pending 下次启动补发。
   */
  async clearOnlineLicense(): Promise<boolean> {
    const beforeCode = String(this.settings.licenseKey || currentLicenseCode() || '').trim()
    const beforeInstall = this.ensureLicenseInstallId()
    const had = clearLicenseOf()
    setOfflinePolicyBlock(false)
    setMinVersionBlock(false)
    if (!had) return false
    if (beforeCode) this.queuePendingDeactivate(beforeCode, beforeInstall)
    this.settings.licenseKey = ''
    await this.saveSettings()
    void this.flushPendingDeactivate()
    this.notifyLicenseChanged()
    return true
  }

  /** 设置页「核对」：在线优先，在线接口不可达才退回旧停用名单。 */
  async recheckRevokedOnline(): Promise<'hit' | 'clear' | 'expired' | 'unknown' | 'skipped'> {
    const code = currentLicenseCode()
    if (!code) return 'unknown'
    const online = await this.reportLicenseCheck({ legacyFallback: false })
    if (online === 'hit') return 'hit'
    if (online === 'expired') {
      const v = getLicenseState()
      new Notice(t('lic.expired', { date: v.exp ? new Date(v.exp).toLocaleDateString() : '' }))
      this.notifyLicenseChanged()
      return 'expired'
    }
    if (online === 'clear') {
      new Notice(t('notice.license.rechecked'))
      this.notifyLicenseChanged()
      return 'clear'
    }
    if (online !== 'unavailable') {
      new Notice(t('notice.license.recheckFailed'))
      this.notifyLicenseChanged()
      return 'unknown'
    }

    const verdict = await refreshRevoked(code, { force: true })
    if (verdict === 'hit') {
      new Notice(t('notice.license.revoked', { id: getLicenseState().licenseId || '' }))
    } else if (verdict === 'clear') {
      new Notice(t('notice.license.rechecked'))
    } else {
      new Notice(
        t(
          revokedLastFailure() === 'offline'
            ? 'notice.license.recheckOffline'
            : 'notice.license.recheckSource',
        ),
      )
    }
    this.notifyLicenseChanged()
    return verdict
  }

  /** 记一条待释放的设备名额（清除授权时调用；去重，最多留最近 5 条）。 */
  queuePendingDeactivate(code: string, installId: string): void {
    const clean = String(code || '').trim()
    if (!clean) return
    const entry = { code: clean, installId: String(installId || '').trim() }
    const list = Array.isArray(this.settings.licensePendingDeactivate)
      ? this.settings.licensePendingDeactivate
      : []
    const next = list.filter((x) => !(x && x.code === entry.code && x.installId === entry.installId))
    next.push(entry)
    this.settings.licensePendingDeactivate = next.slice(-5)
  }

  /** 补发待释放的设备名额；接口不可用就留着，下次启动再试。 */
  async flushPendingDeactivate(): Promise<void> {
    const list = Array.isArray(this.settings.licensePendingDeactivate)
      ? [...this.settings.licensePendingDeactivate]
      : []
    if (!list.length) return
    const removed = new Set<string>()
    for (const item of list) {
      if (!item || !item.code) continue
      const res = await deactivateOnline(
        item.code,
        this.licenseMeta(item.installId || this.ensureLicenseInstallId()),
      )
      if (res.ok || !this.licenseEndpointUnavailable(res)) removed.add(`${item.installId}\n${item.code}`)
    }
    if (!removed.size) return
    this.settings.licensePendingDeactivate = (this.settings.licensePendingDeactivate || []).filter(
      (x) => !removed.has(`${x.installId}\n${x.code}`),
    )
    await this.saveSettings()
  }

  /**
   * 旧停用名单的后台看守——**只作为备用方案**。
   * 在线授权服务可用时不调用；只有 reportLicenseCheck 确认在线接口不可达后才退回这里。
   */
  private watchRevoked(): void {
    const code = currentLicenseCode()
    if (!code) return
    void refreshRevoked(code, { force: true })
      .then((verdict) => {
        if (this.licenseClosed) return
        if (verdict === 'hit') {
          new Notice(t('notice.license.revoked', { id: getLicenseState().licenseId || '' }))
          this.notifyLicenseChanged()
        } else if (verdict === 'clear') {
          this.notifyLicenseChanged()
        }
      })
      .catch(() => {
        /* 拉名单失败什么都不说：离线用户不该被打扰 */
      })
  }

  /**
   * 公告：与更新日志同一份在线数据。时间窗 / 插件 / 档位 / 语言由 resolveAnnouncement
   * 过滤；已读走六插件共用文件，本插件自己的 announcementSeenId 照旧兜底。
   */
  async maybeShowAnnouncement(): Promise<void> {
    if (this.announcementCheckedThisSession) return
    this.announcementCheckedThisSession = true

    const parsed = currentAnnouncement()
    if (!parsed) return

    const adapter = this.app.vault.adapter
    const configDir = this.app.vault.configDir
    if (await hasAnnouncementBeenSeen(adapter, configDir, parsed.id, this.settings.announcementSeenId)) return

    const resolved = resolveAnnouncement(parsed, {
      now: new Date(),
      plugin: 'bz-bill',
      tier: this.currentAnnouncementTier(),
      locale: localeTag(),
    })
    if (!resolved) return

    await markAnnouncementSeen(adapter, configDir, parsed.id)
    this.settings.announcementSeenId = parsed.id
    try {
      await this.saveSettings()
    } catch {
      /* 兜底已读写失败不拦弹窗 */
    }
    new AnnouncementModal(this.app, parsed, {
      resolved,
      handlers: { onAction: (action) => this.runAnnouncementAction(action) },
    }).open()
  }

  /** 公告档位判定（spec 第 3 节 bz-bill 一行）：isPaid() 且码内 patron===true 为 sponsor，
   *  其余付费为 pro；未解锁 / 拿不到授权一律 basic。 */
  private currentAnnouncementTier(): AnnouncementTier {
    if (!isPaid()) return 'basic'
    return getLicenseState().payload?.patron === true ? 'sponsor' : 'pro'
  }

  /** 站内动作块：settings 打开本插件设置页；changelog 打开更新日志弹窗，点击后关闭公告 */
  private runAnnouncementAction(action: AnnouncementActionKind): void {
    if (action === 'settings') {
      void this.openSettingsPane()
    } else if (action === 'changelog') {
      new ChangelogModal(this.app, {}).open()
    }
  }

  /** 外壳打开时调：先把在线数据对齐，再决定弹不弹公告（同一会话只查一次） */
  showAnnouncementWhenReady(): void {
    void refreshChangelog().then(() => void this.maybeShowAnnouncement())
  }

  override onunload(): void {
    this.licenseClosed = true
    if (this.licenseCheckTimer !== null) window.clearInterval(this.licenseCheckTimer)
    this.licenseCheckTimer = null
    if (this.licenseReportTimer !== null) window.clearTimeout(this.licenseReportTimer)
    this.licenseReportTimer = null
    if (this.licenseDeactivateTimer !== null) window.clearTimeout(this.licenseDeactivateTimer)
    this.licenseDeactivateTimer = null
    /* 宿主不会替我们关弹窗：不禁用这两行，重载后旧日志窗还挂在页面上，
       里面是旧代码渲染的数字（2026-11-30 真机撞到）。 */
    closeTrackedModals()
    this.inbox?.stop()
    this.inbox = null
    if (this.inboxTimer !== null) window.clearTimeout(this.inboxTimer)
    this.inboxTimer = null
    this.filePicker?.remove()
    this.filePicker = null
  }

  /** 账本目录（相对 vault 根），跨桌面与移动端一致 */
  storeDir(): string {
    return storeDirOf(this.settings.dataRoot)
  }

  /** 收件箱与附件的实际路径：空串表示跟随数据容器 */
  inboxDir(): string {
    return inboxDirOf(this.settings.dataRoot)
  }

  attachmentDir(): string {
    return attachmentDirOf(this.settings.dataRoot)
  }

  /**
   * 改数据容器：备份 → 复制 → 逐份校验 → 落盘指针 → 重建 repo → 删旧目录。
   *
   * 顺序不能反：旧目录要等 data.json 里指针落盘成功后才删。落盘失败时回滚
   * 内存指针，新旧两份数据都保留——重启后 data.json 仍指向旧目录，账本不会
   * 「看起来没了」。迁移前的自动备份是最后一道回退手段。
   */
  async changeDataRoot(raw: string): Promise<{ ok: boolean; message: string }> {
    const next = normalizeDataRoot(raw)
    const from = this.settings.dataRoot
    if (next === from) return { ok: true, message: t('settings.data.sameDir') }
    /* 搬之前先停监听器：否则它可能一边读旧目录、文件一边被复制走。
       失败时按原设置重新监听，成功时下面切完指针再重启。 */
    this.inbox?.stop()
    this.inbox = null

    const result = await relocateRoot(this.app.vault.adapter, from, next, {
      backup: async () => {
        /* 空账本没有可备份的内容；有账本却备份失败时中止迁移 */
        if (await this.backupStore.hasLedger(this.storeDir())) await this.backupNow()
      },
      persist: async () => {
        this.settings.dataRoot = next
        await this.saveSettings()
      },
      rollback: () => {
        this.settings.dataRoot = from
      },
      afterPersist: async () => {
        await flattenStoreDir(this.app.vault.adapter, next)
        this.repo = new JsonlRepo(this.storeDir(), new ObsidianFilePort(this.app.vault.adapter))
        // 待审队列与自定义分类都还留在旧容器的内存里：不重载的话，审核页会把
        // 旧容器的待审交易写进新账本，分类下拉也还是旧的自定义分类。
        this.pendingImports = await this.restoreImports()
        await this.loadCustomCategories()
      },
    })
    if (!result.ok) {
      this.restartInbox()
      return { ok: false, message: result.message }
    }

    this.restartInbox()
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      if (leaf.view instanceof ShellView) await leaf.view.refreshAll()
    }
    return { ok: true, message: result.message }
  }

  /**
   * 内置 + 自定义分类。
   *
   * 内置优先：用户即使从备份里导入了同 id 的记录，也不能覆盖内置分类的
   * 名称与层级——否则历史账目的分类会整体漂移。
   */
  allCategories(): Category[] {
    if (this.categoryCache !== null) return this.categoryCache
    const byId = new Map(
      BUILTIN_CATEGORIES.map((category) => [
        category.id,
        { ...category, name: categoryDisplayName(category) },
      ]),
    )
    for (const category of this.customCategories) {
      if (!byId.has(category.id)) byId.set(category.id, category)
    }
    this.categoryCache = [...byId.values()]
    return this.categoryCache
  }

  categoryById(id: string | undefined): Category | undefined {
    if (id === undefined || id === '') return undefined
    return this.allCategories().find((category) => category.id === id)
  }

  async loadCustomCategories(): Promise<void> {
    try {
      const stored = await this.repo.listCategories()
      // 停用（hidden）的自定义分类也留在 allCategories 里：历史账目还要靠它
      // 显示分类名，设置页也要列出它们好重新启用；可选中的地方各自按
      // hidden 过滤（见 entry-modal / bill-detail-modal / bills-view / review-view）。
      this.customCategories = stored.filter((category) => !category.builtin)
    } catch {
      this.customCategories = []
    }
    this.categoryCache = null
  }

  /** 分类增删后调用：重新加载并刷新界面 */
  async refreshCategories(): Promise<void> {
    await this.loadCustomCategories()
    await this.refreshViews()
  }

  /** 备份账本到库内 zip */
  async backupNow(): Promise<BackupResult> {
    return this.backupStore.create(this.storeDir(), backupDirOf(this.settings.dataRoot))
  }

  /**
   * 从备份恢复。
   *
   * 覆盖当前 store 后必须重置仓库索引：不清的话，内存里的 id→分片、
   * 指纹集合还是恢复前的旧数据，读出来的账目会对不上。
   */
  async restoreBackup(zipBytes: Uint8Array): Promise<RestoreResult> {
    const result = await this.backupStore.restore(this.storeDir(), zipBytes)
    this.repo.reset()
    this.pendingImports = await this.restoreImports()
    await this.loadCustomCategories()
    await this.refreshViews()
    return result
  }

  /**
   * 清理超过 `keepRawDays` 的原始行。
   *
   * 删 `raw/<batchId>.jsonl`，同批的已忽略记录一起清：已忽略里的商户、金额、
   * 单号是同一份账单原文，只删 raw 等于把隐私留在 `dropped/` 里。
   * 已入库账目、去重指纹、审核队列都不动；待审批次哪怕很旧也保留。
   */
  async pruneRawRecords(): Promise<void> {
    const cutoff = rawPruneCutoff(this.settings.keepRawDays, Date.now())
    // 0 / 负数 / 非有限数 = 永久保留：raw / dropped 都不删。
    if (cutoff === null) return

    const pending = new Set(this.pendingImports.map((item) => item.batch.id))
    const adapter = this.app.vault.adapter

    try {
      for (const batch of await this.repo.listBatches()) {
        if (pending.has(batch.id)) continue
        const created = Date.parse(batch.createdAt)
        if (Number.isNaN(created) || created >= cutoff) continue
        // 批次 id 先过白名单 + 目录边界校验：脏 id（../、绝对路径、分隔符、
        // 非法字符）跳过整批，不删 storage 外的任何文件。
        const rawPath = safeBatchFilePath(`${this.storeDir()}/raw`, batch.id, '.jsonl')
        if (rawPath === null) continue
        if (await adapter.exists(rawPath)) await adapter.remove(rawPath)
        const dropped = await this.repo.listDropped(batch.id)
        if (dropped.length > 0) {
          await this.repo.removeDropped(dropped.map((record) => record.id))
        }
      }
    } catch {
      /* 清理失败不影响启动 */
    }
  }

  // ============================================================
  // 导入
  // ============================================================

  /**
   * 从字节导入。测试与真机验证都走这里，不经过文件选择框。
   */
  async importFromBytes(fileName: string, bytes: Uint8Array): Promise<ImportResult> {
    const result = await importBytes({ fileName, bytes }, this.repo, {
      parsers: createParsers(this.settings.customSources),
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
   * 行号按文件动态分段：普通文件留 10000 行空档，单份超过 10000 行时按
   * 实际最大行号继续往后排，避免两个文件的第 2 行撞成同一个 Txn.id。
   */
  async importFiles(
    files: { name: string; bytes: Uint8Array }[],
    choices?: Map<string, ImportChoice>,
  ): Promise<ImportResult> {
    if (files.length === 0) throw new Error(t('main.err.noFiles'))
    const first = files[0]!
    if (files.length === 1 && choices === undefined) {
      return this.importFromBytes(first.name, first.bytes)
    }

    const parsers = createParsers(this.settings.customSources)
    const records: RawRecord[] = []
    const sourceOf = new Map<RawRecord, SourceId>()
    const warnings: string[] = []
    const failedRows: number[] = []
    let rowBase = 0

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]!
      const choice = choices?.get(file.name)
      const input = {
        fileName: file.name,
        bytes: file.bytes,
        ...(choice?.columns === undefined ? {} : { columnOverrides: choice.columns }),
        ...(choice?.options === undefined ? {} : { options: choice.options }),
      }
      const sniffed = sniffSource(input, parsers)
      // 用户在预览里手选了来源，就以他选的为准：通用解析器认错时这是唯一出口
      const forced = choice?.source
      const parser =
        forced === undefined ? sniffed.parser : (parsers.find((item) => item.id === forced) ?? sniffed.parser)
      if (parser === null) {
        warnings.push(t('main.warn.unknownSource', { file: file.name }))
        continue
      }

      const parsed = await parser.parse(input, 'pending')
      const base = rowBase
      for (const raw of parsed.records) {
        const shifted: RawRecord = { ...raw, batchId: '', rowNo: base + raw.rowNo }
        records.push(shifted)
        sourceOf.set(shifted, parsed.source)
      }
      for (const row of parsed.failedRows) failedRows.push(base + row)
      for (const warning of parsed.warnings) {
        warnings.push(t('common.joinColon', { a: file.name, b: warning }))
      }
      rowBase = nextRowBase(base, parsed.records, parsed.failedRows)
    }

    if (records.length === 0) {
      throw new Error(
        warnings.length > 0 ? warnings.join(t('common.listSep')) : t('main.err.noRecords'),
      )
    }

    const result = await importRecords(
      {
        source: (record) => sourceOf.get(record) ?? 'generic',
        fileName: t('main.fileCount', { n: files.length }),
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

  /**
   * 写待审核缓存。返回 false 表示落盘失败（例如库里文件被占用）。
   *
   * 清空账本要据此告诉用户「缓存没删掉」：只改内存不删文件的话，
   * 重开插件会把已经清掉的批次又读回来。
   */
  async persistImport(): Promise<boolean> {
    const path = this.pendingPath()
    try {
      if (this.pendingImports.length === 0) {
        if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path)
        return true
      }
      // v2：数组，多批共存；旧版本是单个 ImportResult，restore 里兼容
      await this.app.vault.adapter.write(
        path,
        JSON.stringify({ version: 2, batches: this.pendingImports }),
      )
      return true
    } catch {
      // 落盘失败不影响当前会话，由调用方决定要不要提示
      return false
    }
  }

  /**
   * 清空账本并连带收掉附件原图、AI 缓存、对话记录。
   *
   * 附属数据单项删不掉只在结果 `aux` 里标 false，不回滚账本清理；
   * 上层据此提示用户重开插件后再清一次。
   */
  async clearAllData(): Promise<ClearLedgerResult> {
    const cleaner = new AuxCleaner(this.app.vault.adapter, {
      aiCache: this.aiCachePath(),
      chatSessions: this.chatSessionsPath(),
      attachments: this.attachmentDir(),
    })
    const result = await clearLedger(this.repo, cleaner)
    // 账单原文 / 待审数据 / 已忽略记录没删掉时不能只报「已清空」：
    // 这些文件里有金额、商户、单号，留在盘上会跟着云同步。
    if (result.failedFiles !== undefined && result.failedFiles.length > 0) {
      new Notice(t('detail.notice.deleteFail', { reason: result.failedFiles.join(', ') }), 12000)
    }
    return result
  }

  /** 读回待审核批次；兼容旧版单对象格式 */
  async restoreImports(): Promise<ImportResult[]> {
    const path = this.pendingPath()
    try {
      if (!(await this.app.vault.adapter.exists(path))) return []
      const parsed = JSON.parse(await this.app.vault.adapter.read(path)) as unknown

      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { batches?: unknown }).batches)
      ) {
        return ((parsed as { batches: unknown[] }).batches).filter(isImportResult)
      }
      if (isImportResult(parsed)) return [parsed]
      return []
    } catch {
      return []
    }
  }

  /** 兼容旧调用：只关心「最近一批」的代码继续用这个 */
  async restoreImport(): Promise<ImportResult | null> {
    const batches = await this.restoreImports()
    return batches[batches.length - 1] ?? null
  }

  /** 从待审队列里移除一批（提交或放弃时） */
  async removePendingImport(batchId: string): Promise<void> {
    this.pendingImports = this.pendingImports.filter((item) => item.batch.id !== batchId)
    await this.persistImport()
  }

  /** 打开系统文件选择框，导入后跳到审核页 */
  pickFile(): void {
    const input = createEl('input')
    input.type = 'file'
    input.accept = '.csv,.xlsx,.zip'
    input.multiple = true
    input.setCssProps({ display: 'none' })
    document.body.appendChild(input)
    // 用户取消系统选择框时 change 不触发；把 input 存下来，cancel 与插件
    // 卸载时都能清掉，避免 body 里攒一堆隐藏 input。
    this.filePicker = input
    input.addEventListener('cancel', () => {
      input.remove()
      if (this.filePicker === input) this.filePicker = null
    })

    input.addEventListener('change', () => {
      input.remove()
      if (this.filePicker === input) this.filePicker = null
      const files = Array.from(input.files ?? [])
      if (files.length === 0) return

      void (async () => {
        try {
          const payload: { name: string; bytes: Uint8Array }[] = []
          for (const file of files) {
            payload.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })
          }

          // 先预览再导：来源认错时用户能在这一步改，而不是等几百行失败
          new ImportPreviewModal(
            this.app,
            payload,
            (choices) => {
              void (async () => {
                try {
                  const result = await this.importFiles(payload, choices)
                  new Notice(t('main.notice.parsedPending', { n: result.stats.parsed }))
                  await this.openReview()
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error)
                  new Notice(t('main.notice.importFail', { reason: message }))
                }
              })()
            },
            () => createParsers(this.settings.customSources),
            (profile) => {
              void this.saveSourceProfile(profile)
            },
          ).open()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          new Notice(t('main.notice.importFail', { reason: message }))
        }
      })()
    })

    input.click()
  }

  // ============================================================
  // 手动 / 截图录入
  // ============================================================

  /**
   * 通用「记一笔」：解锁截图的人仍落在截图识别，没解锁的人先给手动表单。
   *
   * 截图页签仍留在录入弹窗里；用户点它时弹窗会自己转去对照表，
   * 而不是在入口处直接甩一张付费页。
   */
  openQuickEntry(): void {
    this.openEntryModal(quickEntryTab(can('screenshot')))
  }

  openEntryModal(tab: EntryTab): void {
    // 截图识别是高级版能力（设计 §25.5）；手动录入始终免费。
    // 明确点「截图识别」的人仍直接看对照表，不必先填一半再被挡。
    if (tab === 'screenshot' && !can('screenshot')) {
      openUnlock(this.app, 'screenshot')
      return
    }
    new EntryModal(this.app, this, tab).open()
  }

  /**
   * 手动记一笔：直接入库。
   *
   * 手动录入不经过审核页——用户亲手敲的数字不需要再审一遍。
   * 但**重复判定照走**：同一笔重复记两次会被指纹拦住，实现见 core/manual/commit.ts。
   *
   * `open: false` 给外部联动入口（如 bz home 工作台的「记一笔」卡片）用：
   * 写库、配退款、刷新视图照做，但不再把用户从当前界面弹去账单列表。
   */
  async importManualEntry(input: ManualEntryInput, opts: { open?: boolean } = {}): Promise<CommitResult> {
    const result = await importManualEntryCore(input, this.repo)
    if (result.added > 0) {
      await this.pairRefundsNow()
      await this.refreshViews()
      // 记完一笔就跳到账单列表：确认这笔真的写进去了，比停在弹窗上更有用
      if (opts.open !== false) await this.openBills()
    }
    return result
  }

  /** 跨插件联动（bz home 工作台）：确认一笔待审核流水并直接入库 */
  async confirmPending(txnId?: unknown): Promise<boolean> {
    return this.resolvePendingTxn(txnId, 'confirm')
  }

  /** 跨插件联动（bz home 工作台）：忽略一笔待审核流水（留档到已忽略） */
  async ignorePending(txnId?: unknown): Promise<boolean> {
    return this.resolvePendingTxn(txnId, 'ignore')
  }

  private async resolvePendingTxn(txnId: unknown, action: PendingAction): Promise<boolean> {
    const id = typeof txnId === 'string' ? txnId.trim() : ''
    if (!id) return false
    for (let index = 0; index < this.pendingImports.length; index += 1) {
      const batch = this.pendingImports[index]
      if (!batch || !batch.txns.some((txn) => txn.id === id)) continue
      const res = await resolvePendingTxnCore(batch, id, action, this.repo)
      if (!res.ok) return false
      if (res.batch) this.pendingImports[index] = res.batch
      else this.pendingImports.splice(index, 1)
      await this.persistImport()
      if (res.added > 0) await this.pairRefundsNow()
      await this.refreshViews()
      return true
    }
    return false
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
    const port = await this.chatPort()
    if (port === null) throw new Error(t('main.err.noKey'))
    const model = await this.aiModelName()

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

    // 截图随账保存：每张有交易的图只存一次，同一张图识别出的多笔共用这份附件。
    // 存图失败不挡识别——账目比原图重要，用户至少还能入库。
    const attachmentsByImage = new Map<number, string[]>()
    const usedImages = new Set(
      recognized.drafts
        .map((draftItem) => draftItem.imageIndex)
        .filter((index): index is number => index !== undefined),
    )
    for (const index of usedImages) {
      const image = images[index]
      if (image === undefined) continue
      try {
        const path = await this.attachments.save({
          dir: this.attachmentDir(),
          date: localDateString(),
          fileName: image.name,
          mime: image.mime,
          bytes: image.bytes,
        })
        attachmentsByImage.set(index, [path])
      } catch {
        recognized.warnings.push(t('main.warn.attachFail', { name: image.name }))
      }
    }

    const records = draftsToRecords(recognized.drafts, 1, attachmentsByImage)
    const result = await importRecords(
      {
        source: 'screenshot',
        fileName: t('main.fileScreenshots', { n: images.length }),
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

  /**
   * 打开面板并切到某一页。
   *
   * 整个插件只有一个视图：以前 openBills 会新开一个标签页，现在只是把
   * 已经开着的外壳切到账单页；没开就先开外壳。
   */
  async openPane(pane: PaneId, opts: { refresh?: boolean; deepLink?: { categoryId?: string; merchant?: string; id?: string } } = {}): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)
    const first = existing[0]
    if (first) {
      this.app.workspace.setActiveLeaf(first, { focus: true })
      const view = first.view
      if (view instanceof ShellView) view.go(pane, opts)
      return
    }
    const leaf = this.app.workspace.getLeaf('tab')
    await leaf.setViewState({ type: SHELL_VIEW_TYPE, active: true })
    void this.app.workspace.revealLeaf(leaf)
    const view = leaf.view
    if (view instanceof ShellView) view.go(pane, opts)
  }

  async openHome(): Promise<void> {
    await this.openPane('home')
  }

  async openReview(): Promise<void> {
    await this.openPane('review')
  }

  async openBills(opts: { categoryId?: string; merchant?: string; id?: string } = {}): Promise<void> {
    const deepLink = opts && typeof opts === 'object' && (opts.categoryId || opts.merchant || opts.id) ? opts : undefined
    await this.openPane('bills', deepLink ? { deepLink } : {})
  }

  async openInsight(): Promise<void> {
    await this.openPane('insight')
  }

  async openChat(): Promise<void> {
    await this.openPane('chat')
  }

  async openSettingsPane(): Promise<void> {
    await this.openPane('settings')
  }

  /** 入库/清空后刷新正在看的那一页 */
  async refreshViews(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof ShellView) await view.refreshAll()
    }
  }

  /** 只让某一页下次显示时重绘（设置变了但不影响账本数据时用） */
  markPaneDirty(pane: PaneId): void {
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof ShellView) view.markPaneDirty(pane)
    }
  }

  /**
   * 切换界面语言：先按新偏好算出 locale，再把每个打开的外壳整副重建。
   *
   * 只 `refreshAll()` 不够——顶栏 tab、手机菜单、各页标题都是渲染时取词的，
   * 不重建会留下一半旧语言的按钮。
   */
  async applyLanguage(): Promise<void> {
    initLocale(this.settings.language, hostLanguageCode())
    // 分类名是渲染时从 allCategories() 现取的，缓存里还是旧语言，必须作废
    this.categoryCache = null
    for (const leaf of this.app.workspace.getLeavesOfType(SHELL_VIEW_TYPE)) {
      const view = leaf.view
      if (view instanceof ShellView) await view.rebuildForLocale()
    }
  }

  /**
   * 退款配对：把「退款」和它冲的那笔消费挂起来。
   *
   * 在每次入库后跑一遍。已经是配对的退款会跳过，重复跑只花一次全表读，
   * 不会反复写。
   */
  async pairRefundsNow(): Promise<number> {
    try {
      const entries = await this.repo.listEntries()
      return await applyRefundPairs(this.repo, pairRefunds(entries))
    } catch {
      // 配对是锦上添花，失败不能影响入库结果
      return 0
    }
  }

  /**
   * 读设置。
   *
   * 两道处理，顺序不能反：
   *   1. `migrateLegacyAi` 把旧版的「地址 + 密钥 + 模型」搬进新结构（只搬一次）；
   *   2. `normalizeSettings` 逐字段夹回合法值——data.json 是用户能手改的文件，
   *      也会被同步工具揉进半份旧值。以前这里是浅合并：少一个字段就是
   *      undefined，设置页读到 `s.aiCustomProtocol.toUpperCase()` 整页白屏。
   */
  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Record<string, unknown> | null
    const migrated = stored === null ? {} : migrateLegacyAi(stored)
    this.settings = normalizeSettings(migrated)
    setCurrency(this.settings.currency)
    registerSourceNames(this.settings.customSources)
    // 旧版「地址 + 密钥 + 模型」只迁一次：迁完立刻落盘，下次启动不再重复判断
    if (stored !== null && migrated !== stored) await this.saveSettings()
  }
  async saveSettings(): Promise<void> {
    setCurrency(this.settings.currency)
    registerSourceNames(this.settings.customSources)
    await this.saveData(this.settings)
  }

  /** 从导入预览「保存为我的来源」：同 id 覆盖，否则追加 */
  async saveSourceProfile(profile: CustomSourceProfile): Promise<void> {
    const rest = this.settings.customSources.filter((item) => item.id !== profile.id)
    this.settings.customSources = [...rest, profile]
    await this.saveSettings()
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
      getInboxDir: () => this.inboxDir(),
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(t('main.notice.inbox', { message })),
    })
    this.inbox.start()
  }

  /** 设置页的「立即扫描」。自动导入关着时也能手动扫一次 */
  async scanInboxNow(): Promise<number> {
    if (this.inbox !== null) return this.inbox.scan()

    const scanner = new ObsidianInbox({
      app: this.app,
      getInboxDir: () => this.inboxDir(),
      onFile: (path, name, bytes) => this.enqueueInbox(name, bytes),
      onError: (message) => new Notice(t('main.notice.inbox', { message })),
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
      if (this.inboxTimer !== null) window.clearTimeout(this.inboxTimer)
      this.inboxTimer = window.setTimeout(() => void this.flushInbox(), INBOX_BATCH_MS)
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
          if (!message.includes(t('main.err.noMerchants'))) {
            new Notice(t('main.notice.autoAiFail', { reason: message }))
          }
        }
      }

      new Notice(t('main.notice.inboxParsed', { n: result.stats.parsed }))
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

  /**
   * 本次真正生效的 AI 配置。
   *
   * 自己的配置完整就用自己；不完整且开着「共享 Reader」时借 Reader 那一份。
   * 借来的只在内存里用，不写回账单设置。
   */
  private async effectiveAiSettings(): Promise<AiSettingsLike> {
    const own = this.settings as unknown as AiSettingsLike
    if (isAiConfigured(own)) return own
    if (!this.settings.aiShareReader) return own
    const shared = await ensureReaderAi(this.app)
    return shared ?? own
  }

  /** 重读 Reader 配置（切页/打开设置时调用，让同步判断跟上对方刚填的值） */
  async refreshAiShare(force = false): Promise<void> {
    if (!this.settings.aiShareReader) return
    await ensureReaderAi(this.app, force)
  }

  /** 界面上「AI 能不能用」的同步判断（异步借配置在启动时预热过一次） */
  private currentAiSettings(): AiSettingsLike {
    const own = this.settings as unknown as AiSettingsLike
    if (isAiConfigured(own)) return own
    if (!this.settings.aiShareReader) return own
    return cachedReaderAi() ?? own
  }

  aiConfigured(): boolean {
    return isAiConfigured(this.currentAiSettings())
  }

  /** 对话头部显示的模型名（借 Reader 配置时也显示真正在用的那个） */
  aiModelLabel(): string {
    return resolveModel(this.currentAiSettings())
  }

  /** 当前生效模型名；借 Reader 配置时要等异步解析 */
  async aiModelName(): Promise<string> {
    return resolveModel(await this.effectiveAiSettings())
  }

  /** 解析一次完整通道配置（设置页测试、拉模型也走这里；ownOnly = 只看本插件设置，不借 Reader） */
  async aiRuntimeFor(providerId?: string, ownOnly = false): Promise<AiRuntimeConfig> {
    const settings = ownOnly ? (this.settings as unknown as AiSettingsLike) : await this.effectiveAiSettings()
    return resolveAiRuntime(settings, providerId)
  }

  /** 没配好时返回 null，调用方据此提示用户去设置 */
  async chatPort(signal?: AbortSignal): Promise<ChatPort | null> {
    const settings = await this.effectiveAiSettings()
    if (!isAiConfigured(settings)) return null
    return createAiChatPort(resolveAiRuntime(settings), signal === undefined ? {} : { signal })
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
   * 其余保留。记录带上模型名与分类树指纹；换模型 / 改树后旧记录命中时
   * 由 core 层过滤，落盘时再按当前口径重写一份干净的。
   */
  async saveAiCache(fresh: AiSuggestion[], meta?: CacheMatchMeta): Promise<void> {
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
      await this.app.vault.adapter.write(path, serializeSuggestions([...merged.values()], meta))
    } catch {
      /* 缓存写失败不影响本次结果 */
    }
  }

  /** 清空 AI 缓存文件；返回是否已清掉（文件不存在也算）。设置页「清空 AI 缓存」入口。 */
  async clearAiCache(): Promise<boolean> {
    return removeAuxFile(this.app.vault.adapter, this.aiCachePath())
  }

  /**
   * 跑一轮 AI 分类，结果直接落到 `lastImport` 的 txn / decision 上。
   *
   * 抛错交给调用方提示；返回 null 表示没有待审核数据或正在跑。
   */
  async runAiClassify(
    onProgress?: (done: number, total: number) => void,
    scope: 'unknown' | 'all' = 'unknown',
    target?: ImportResult,
  ): Promise<AiClassifyResult | null> {
    // 多批次共存时，AI 必须作用在「当前正在看的那一批」上，不能默认最新一批
    const result = target ?? this.lastImport
    if (!result) return null
    if (this.aiRunning) return null

    // 先占坑再 await：否则连点两下时，两次都会在 chatPort 返回前看到 false，
    // 然后并发发两轮 AI 请求，互相覆盖结果。
    this.aiRunning = true
    try {
      const port = await this.chatPort()
      if (port === null) {
        throw new Error(t('main.err.noKeyClassify'))
      }

      // unknown：只问「商户未识别」的那批，省钱；
      // all：复核整批可录入的行，AI 与现有分类不一致时只标冲突、不覆盖
      const targets = new Set(
        result.decisions
          .filter(
            (decision) =>
              decision.action === 'accept' &&
              !decision.locked &&
              (scope === 'all' || decision.issueGroup === 'merchant_unknown'),
          )
          .map((decision) => decision.txnId),
      )
      const pool = result.txns.filter((txn) => targets.has(txn.id))
      if (pool.length === 0) throw new Error(t('main.err.noMerchants'))

      const cache = await this.loadAiCache()
      const model = await this.aiModelName()
      const meta: CacheMatchMeta = {
        model,
        tree: categoryTreeFingerprint(this.allCategories()),
      }
      const outcome = await aiClassifyTxns(pool, {
        port,
        model,
        // 停用的分类不给 AI 选：它不该被「建议」进已停用的分类里
        categories: this.allCategories().filter((category) => !category.hidden),
        cache,
        ...(onProgress === undefined ? {} : { onProgress }),
      })

      // 缓存命中的记录重写一遍也无害（值完全相同），省掉一次比对的复杂度
      await this.saveAiCache(outcome.suggestions, meta)

      const applied = applySuggestions(result.txns, result.decisions, outcome.suggestions, {
        mode: scope === 'all' ? 'review' : 'unknown',
        // 分类树要带自定义分类：菜单按 allCategories() 生成，落地却只认内置的话，
        // 用户自建的分类会被当成「模型编造」丢掉；停用的不可选
        categories: this.allCategories().filter((category) => !category.hidden),
      })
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
    signal?: AbortSignal,
    options: { recap?: boolean } = {},
  ): Promise<AskLedgerResult> {
    // AI 问答（含认商户、复核整批）是高级版能力（设计 §25.5）。
    // 拦在发请求前：基础版用户不会白等一次网络往返才被拒。
    if (!can('ai')) throw new Error(t('main.err.aiProOnly'))
    // 信号在创建通道时绑定：core/insight 的 askLedger 不需要知道取消这回事
    const port = await this.chatPort(signal)
    if (port === null) throw new Error(t('main.err.noKeyChat'))

    const entries = await this.repo.listEntries()
    if (entries.length === 0) throw new Error(t('main.err.emptyLedger'))

    const categoryNames: Record<string, string> = {}
    for (const category of this.allCategories()) categoryNames[category.id] = category.name

    return askLedger(question, entries, {
      port,
      model: await this.aiModelName(),
      history,
      categoryNames,
      ...(onDelta === undefined ? {} : { onDelta }),
      ...(options.recap === true ? { recap: true } : {}),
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
