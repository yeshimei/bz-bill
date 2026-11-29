/**
 * 设置界面。
 *
 * 以前它挂在 Obsidian 原生的「设置 → 第三方插件 → bz bill」里：用户要在两个
 * 窗口之间来回跳，改完一个开关还得关掉设置窗才能看见效果。现在设置是主界面
 * 的第六个 pane，和账单、分析同一层，改完立刻能回去看。
 *
 * 控件仍然用 Obsidian 的 `Setting`：原生开关、原生下拉，配色跟着主题走。
 */

import { Notice, Setting } from 'obsidian'

import { accountDisplayName } from '../i18n/labels'
import { LOCALE_NAMES, t, type LanguagePref } from '../i18n/strings'
import { BUILTIN_CATEGORIES } from '../core/classify/index'
import { buildClassifyPrompt } from '../core/ai/index'
import { computeAccountBalance } from '../core/account/balance'
import { sha1Hex } from '../core/util/sha1'
import type { Category, Rule } from '../core/model/types'
import {
  activateLicense,
  getLicenseState,
  licenseFacts,
  licenseTierText,
} from '../license/entitlement'
import { refreshRevoked, revokedCheckedAt, revokedLastFailure } from '../license/revoked'
import { checkLatestVersionNow, hasUpdate, readUpdateState } from '../license/plugin-update'
import type BzBillPlugin from '../main'
import { AccountBalanceModal } from './account-balance-modal'
import { ChangelogModal } from './changelog-modal'
import { SupportModal } from './support-modal'
import { confirmAction } from './confirm-modal'
import { formatCents } from './format'
import { Pane, type ShellHost } from './pane'

export interface BzBillSettings {
  /** 界面语言：跟随 Obsidian，或手动指定中/英 */
  language: LanguagePref
  defaultExportFormat: 'markdown' | 'json' | 'csv'
  keepRawDays: number
  /** OpenAI 兼容服务根地址，不带 /chat/completions */
  aiEndpoint: string
  aiApiKey: string
  /**
   * 唯一的一个模型：认商户、读截图、回答账本问题都用它。
   *
   * 以前分开配「分类模型」和「视觉模型」，实际用起来只会多一个配错的地方——
   * 现在的模型本来就能直接看图。
   */
  aiModel: string
  /** 账单信箱：监听库内文件夹，落进去自动导入 */
  inboxEnabled: boolean
  inboxDir: string
  /** 信箱导入后自动跑一轮 AI 认商户（会花 token） */
  inboxAutoAi: boolean
  /** 截图/收据附件的库内目录 */
  attachmentDir: string
  /** 已激活的码原文（data.json 是真相；localStorage 只是兜底） */
  licenseKey: string
  /** 激活时刻（毫秒，0 = 没激活过） */
  licenseActivatedAt: number
  /** 停用名单的本地标记（码 / 版本 / 核对时刻）；形状由 license/revoked 解释 */
  revokedMark: unknown
}

export const DEFAULT_SETTINGS: BzBillSettings = {
  language: 'auto',
  defaultExportFormat: 'markdown',
  keepRawDays: 90,
  aiEndpoint: 'https://api.deepseek.com',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  inboxEnabled: true,
  inboxDir: 'bz-bill-inbox',
  inboxAutoAi: false,
  attachmentDir: 'bz-bill-attachments',
  licenseKey: '',
  licenseActivatedAt: 0,
  revokedMark: null,
}

export function renderSettings(container: HTMLElement, plugin: BzBillPlugin): void {
  container.empty()
  container.addClass('bz-settings')

  container.createEl('h2', { text: t('settings.title') })
  container.createEl('p', {
    cls: 'bz-set-intro',
    text: t('settings.intro'),
  })

  container.createEl('h3', { text: t('settings.section.general') })
  const general = container.createDiv({ cls: 'bz-set-card' })
  new Setting(general)
    .setName(t('language.name'))
    .setDesc(t('language.desc'))
    .addDropdown((dropdown) => {
      dropdown.addOption('auto', t('language.auto'))
      dropdown.addOption('zh', LOCALE_NAMES.zh)
      dropdown.addOption('en', LOCALE_NAMES.en)
      dropdown.setValue(plugin.settings.language)
      dropdown.onChange(async (value) => {
        plugin.settings.language = value as LanguagePref
        await plugin.saveSettings()
        await plugin.applyLanguage()
      })
    })

  new Setting(general)
    .setName(t('settings.exportFormat.name'))
    .setDesc(t('settings.exportFormat.desc'))
    .addDropdown((dropdown) => {
      dropdown
        .addOption('markdown', t('settings.exportFormat.markdown'))
        .addOption('json', t('settings.exportFormat.json'))
        .addOption('csv', t('settings.exportFormat.csv'))
        .setValue(plugin.settings.defaultExportFormat)
        .onChange(async (value) => {
          plugin.settings.defaultExportFormat = value as BzBillSettings['defaultExportFormat']
          await plugin.saveSettings()
        })
    })

  new Setting(general)
    .setName(t('settings.keepRaw.name'))
    .setDesc(t('settings.keepRaw.desc'))
    .addText((text) => {
      text.inputEl.type = 'number'
      text.setValue(String(plugin.settings.keepRawDays)).onChange(async (value) => {
        const parsed = Number.parseInt(value, 10)
        if (Number.isFinite(parsed) && parsed >= 0) {
          plugin.settings.keepRawDays = parsed
          await plugin.saveSettings()
        }
      })
    })

  new Setting(general)
    .setName(t('settings.attachmentDir.name'))
    .setDesc(t('settings.attachmentDir.desc'))
    .addText((text) => {
      text
        .setPlaceholder('bz-bill-attachments')
        .setValue(plugin.settings.attachmentDir)
        .onChange(async (value) => {
          plugin.settings.attachmentDir = value.trim() || 'bz-bill-attachments'
          await plugin.saveSettings()
        })
    })

  container.createEl('h3', { text: t('settings.section.license') })
  renderLicense(container, plugin)

  container.createEl('h3', { text: t('settings.section.ai') })
  const ai = container.createDiv({ cls: 'bz-set-card' })

  container.createEl('p', {
    cls: 'bz-set-note',
    text: t('settings.ai.note'),
  })

  new Setting(ai)
    .setName(t('settings.ai.endpoint.name'))
    .setDesc(t('settings.ai.endpoint.desc'))
    .addText((text) => {
      text
        .setPlaceholder('https://api.deepseek.com')
        .setValue(plugin.settings.aiEndpoint)
        .onChange(async (value) => {
          plugin.settings.aiEndpoint = value.trim()
          await plugin.saveSettings()
        })
    })

  new Setting(ai)
    .setName(t('settings.ai.key.name'))
    .setDesc(t('settings.ai.key.desc'))
    .addText((text) => {
      text
        .setPlaceholder('sk-...')
        .setValue(plugin.settings.aiApiKey)
        .onChange(async (value) => {
          plugin.settings.aiApiKey = value.trim()
          await plugin.saveSettings()
        })
      // 密钥不该明文躺在屏幕上
      text.inputEl.type = 'password'
      text.inputEl.autocomplete = 'off'
    })

  new Setting(ai)
    .setName(t('settings.ai.model.name'))
    .setDesc(t('settings.ai.model.desc'))
    .addText((text) => {
      text
        .setPlaceholder('deepseek-chat')
        .setValue(plugin.settings.aiModel)
        .onChange(async (value) => {
          plugin.settings.aiModel = value.trim()
          await plugin.saveSettings()
        })
    })

  new Setting(ai)
    .setName(t('settings.ai.test.name'))
    .setDesc(t('settings.ai.test.desc'))
    .addButton((button) => {
      button.setButtonText(t('settings.ai.test.btn')).onClick(async () => {
        button.setDisabled(true)
        button.setButtonText(t('settings.ai.test.running'))
        try {
          const port = plugin.chatPort()
          if (port === null) throw new Error(t('settings.ai.test.noKey'))
          const { prompt } = buildClassifyPrompt(
            [{ merchantKey: '星巴克', merchant: '星巴克', flowType: 'expense' }],
            BUILTIN_CATEGORIES,
          )
          await port.chat({
            model: plugin.settings.aiModel,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0,
            json: true,
          })
          new Notice(t('settings.ai.test.ok'))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          new Notice(t('settings.ai.test.fail', { reason: message }))
        } finally {
          button.setDisabled(false)
          button.setButtonText(t('settings.ai.test.btn'))
        }
      })
    })

  container.createEl('h3', { text: t('settings.section.inbox') })
  const inbox = container.createDiv({ cls: 'bz-set-card' })

  new Setting(inbox)
    .setName(t('settings.inbox.enable.name'))
    .setDesc(t('settings.inbox.enable.desc'))
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxEnabled).onChange(async (value) => {
        plugin.settings.inboxEnabled = value
        await plugin.saveSettings()
        plugin.restartInbox()
      })
    })

  new Setting(inbox)
    .setName(t('settings.inbox.dir.name'))
    .setDesc(t('settings.inbox.dir.desc'))
    .addText((text) => {
      text
        .setPlaceholder('bz-bill-inbox')
        .setValue(plugin.settings.inboxDir)
        .onChange(async (value) => {
          plugin.settings.inboxDir = value.trim()
          await plugin.saveSettings()
          plugin.restartInbox()
        })
    })

  new Setting(inbox)
    .setName(t('settings.inbox.autoAi.name'))
    .setDesc(t('settings.inbox.autoAi.desc'))
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxAutoAi).onChange(async (value) => {
        plugin.settings.inboxAutoAi = value
        await plugin.saveSettings()
      })
    })

  new Setting(inbox)
    .setName(t('settings.inbox.scan.name'))
    .setDesc(t('settings.inbox.scan.desc'))
    .addButton((button) => {
      button.setButtonText(t('settings.inbox.scan.btn')).onClick(async () => {
        button.setDisabled(true)
        try {
          const count = await plugin.scanInboxNow()
          new Notice(count === 0 ? t('settings.inbox.scan.none') : t('settings.inbox.scan.done', { n: count }))
        } catch (error) {
          new Notice(
            t('settings.inbox.scan.fail', {
              reason: error instanceof Error ? error.message : String(error),
            }),
          )
        } finally {
          button.setDisabled(false)
        }
      })
    })

  container.createEl('h3', { text: t('settings.section.rules') })
  const rulesBox = container.createDiv({ cls: 'bz-set-card' })
  container.createEl('p', {
    cls: 'bz-set-note',
    text: t('settings.rules.note'),
  })
  void renderRules(rulesBox, container, plugin)

  container.createEl('h3', { text: t('settings.section.categories') })
  const catsBox = container.createDiv({ cls: 'bz-set-card' })
  container.createEl('p', {
    cls: 'bz-set-note',
    text: t('settings.categories.note'),
  })
  void renderCategories(catsBox, container, plugin)

  container.createEl('h3', { text: t('settings.section.data') })
  const data = container.createDiv({ cls: 'bz-set-card' })

  new Setting(data).setName(t('settings.data.dir')).setDesc(plugin.storeDir())

  new Setting(data)
    .setName(t('settings.data.backup.name'))
    .setDesc(t('settings.data.backup.desc'))
    .addButton((btn) => {
      btn.setButtonText(t('settings.data.backup.btn')).onClick(async () => {
        btn.setDisabled(true)
        try {
          const result = await plugin.backupNow()
          new Notice(t('settings.data.backup.done', { path: result.path, size: (result.bytes / 1024).toFixed(1) }))
        } catch (error) {
          new Notice(
            t('settings.data.backup.fail', {
              reason: error instanceof Error ? error.message : String(error),
            }),
          )
        } finally {
          btn.setDisabled(false)
        }
      })
    })

  new Setting(data)
    .setName(t('settings.data.restore.name'))
    .setDesc(t('settings.data.restore.desc'))
    .addButton((btn) => {
      btn.setButtonText(t('settings.data.restore.btn')).onClick(() => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = '.zip'
        input.addEventListener('change', () => {
          const file = input.files?.[0]
          if (file === undefined) return
          void (async () => {
            try {
              const bytes = new Uint8Array(await file.arrayBuffer())
              const createdAt = await plugin.backupStore.inspect(bytes)
              const ok = await confirmAction(plugin.app, {
                title: t('confirm.restore.title'),
                body: t('settings.data.restore.confirm', {
                  at: createdAt ?? t('settings.data.restore.unknownTime'),
                }),
                confirmLabel: t('confirm.restore.ok'),
                danger: true,
                icon: 'refresh',
              })
              if (!ok) return
              const result = await plugin.restoreBackup(bytes)
              const cleared =
                result.removed > 0 ? t('settings.data.restore.cleared', { n: result.removed }) : ''
              new Notice(t('settings.data.restore.done', { files: result.files, cleared }))
              renderSettings(container, plugin)
            } catch (error) {
              new Notice(
                t('settings.data.restore.fail', {
                  reason: error instanceof Error ? error.message : String(error),
                }),
              )
            }
          })()
        })
        input.click()
      })
    })

  const accountBox = data.createDiv({ cls: 'bz-account-list' })
  void renderAccounts(accountBox, container, plugin)

  const batchBox = data.createDiv({ cls: 'bz-batch-list' })
  void renderBatchHistory(batchBox, container, plugin)

  const danger = new Setting(data)
    .setName(t('settings.data.clear.name'))
    .setDesc(t('settings.data.clear.desc'))
    .addButton((button) => {
      button
        .setButtonText(t('settings.data.clear.btn'))
        .setWarning()
        .onClick(async () => {
          const entries = await plugin.repo.listEntries()
          if (entries.length === 0) return
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.clear.title'),
            body: t('settings.data.clear.confirm', { n: entries.length }),
            confirmLabel: t('confirm.clear.ok'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.removeEntries(entries.map((entry) => entry.id))
          if (plugin.lastImport) {
            plugin.lastImport = null
            await plugin.persistImport()
          }
          new Notice(t('settings.data.clear.done', { n: entries.length }))
          renderSettings(container, plugin)
        })
    })
  danger.setClass('bz-set-danger')

  renderAbout(container, plugin)
}

/**
 * 关于：版本、更新日志、支持者名单。
 *
 * 三件事收在同一个分区里，与 bz Reader 的「关于」组同一套：
 *   · 当前版本常显；联网查到过最新版就一起写出来，用户不用点也知道差几版；
 *   · 「检查更新」是用户主动要最新结果，跳过 24 小时节流，失败也要说话
 *     （自动检查那条路是静默的，两件事不能混）；
 *   · 日志与名单都是弹窗，打开时各自静默刷一次。
 */
function renderAbout(container: HTMLElement, plugin: BzBillPlugin): void {
  container.createEl('h3', { text: t('settings.section.about') })
  const box = container.createDiv({ cls: 'bz-set-card' })

  const current = plugin.manifest.version
  const state = readUpdateState()

  /** 一句「现在是什么版本」：查到过线上版本号就连它一起写 */
  const versionDesc = (): string => {
    const latest = state.latest.trim()
    if (!latest) return t('about.version.only', { now: current })
    if (hasUpdate(current, latest)) return t('about.version.newer', { now: current, latest })
    return t('about.version.latest', { now: current, latest })
  }

  new Setting(box)
    .setName(t('about.version.name'))
    .setDesc(versionDesc())
    .addButton((btn) => {
      btn.setButtonText(t('about.check')).onClick(async () => {
        btn.setDisabled(true)
        btn.setButtonText(t('about.checking'))
        try {
          const latest = await checkLatestVersionNow()
          if (!latest) {
            new Notice(t('about.checkFailed'))
            return
          }
          new Notice(
            hasUpdate(current, latest)
              ? t('about.checkNew', { latest })
              : t('about.checkOk', { now: current }),
          )
        } finally {
          btn.setDisabled(false)
          btn.setButtonText(t('about.check'))
        }
        /* 重绘整页：版本描述要用刚查到的新数字，不能停在旧值上 */
        renderSettings(container, plugin)
      })
    })

  new Setting(box)
    .setName(t('about.changelog.name'))
    .setDesc(t('about.changelog.desc'))
    .addButton((btn) => {
      btn.setButtonText(t('about.open')).onClick(() => {
        new ChangelogModal(plugin.app).open()
      })
    })

  new Setting(box)
    .setName(t('about.support.name'))
    .setDesc(t('about.support.desc'))
    .addButton((btn) => {
      btn.setButtonText(t('about.open')).onClick(() => {
        new SupportModal(plugin.app).open()
      })
    })
}

export class SettingsPane extends Pane {
  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override onOpen(): void {
    this.contentEl.addClass('bz-settings-pane')
    renderSettings(this.contentEl, this.plugin)
  }
}

/**
 * 最近的导入批次 + 撤销本批。
 *
 * 「可回滚」是三个卖点之一，之前只有「清空全部」；这里按 batchId 精确删掉
 * 某一次导入写入的账目，同时把它从待审队列里移除。
 */
async function renderBatchHistory(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const batches = (await plugin.repo.listBatches()).slice(-8).reverse()
  if (!host.isConnected) return
  if (batches.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.empty') })
    return
  }

  host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.hint') })

  for (const batch of batches) {
    if (!host.isConnected) return
    const entries = await plugin.repo.listEntries({ batchId: batch.id })
    const row = new Setting(host)
    row.setName(batch.fileName)
    row.setDesc(
      t('settings.batches.meta', {
        time: batch.createdAt.slice(0, 16).replace('T', ' '),
        parsed: batch.stats.parsed,
        stored: entries.length,
      }),
    )

    if (entries.length > 0) {
      row.addButton((btn) => {
        btn
          .setButtonText(t('settings.batches.undo'))
          .setWarning()
          .onClick(async () => {
            const ok = await confirmAction(plugin.app, {
              title: t('confirm.undoBatch.title'),
              body: t('settings.batches.undoConfirm', { file: batch.fileName, n: entries.length }),
              confirmLabel: t('confirm.undoBatch.ok'),
              danger: true,
              icon: 'refresh',
            })
            if (!ok) return
            // 撤销整批：entries、原始行、待审 txn、批次记录、变更记录一起清掉。
            // 只删 entries 会把整份账单原文留在插件目录里，审核页也会留一批
            // 没有来源的待审数据。
            await plugin.repo.removeBatch(batch.id)
            await plugin.removePendingImport(batch.id)
            new Notice(t('settings.batches.undone', { n: entries.length }))
            await plugin.refreshViews()
            renderSettings(page, plugin)
          })
      })
    }
  }
}

const ACCOUNT_KIND_KEYS = {
  wallet: 'settings.account.kind.wallet',
  credit: 'settings.account.kind.credit',
  debit: 'settings.account.kind.debit',
  invest: 'settings.account.kind.invest',
  cash: 'settings.account.kind.cash',
  external: 'settings.account.kind.external',
} as const

function accountKindLabel(kind: string): string {
  const key = ACCOUNT_KIND_KEYS[kind as keyof typeof ACCOUNT_KIND_KEYS]
  return key ? t(key) : kind
}

/**
 * 账户列表：支付方式自动归档的结果。
 *
 * 只读展示，不做余额对账——清洗器的目标是「知道钱从哪出」，
 * 不是替用户维护账户余额。
 */
async function renderAccounts(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const accounts = await plugin.repo.listAccounts()
  if (!host.isConnected) return
  if (accounts.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.accounts.empty') })
    return
  }

  const entries = await plugin.repo.listEntries()
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.fromAccountId, (counts.get(entry.fromAccountId) ?? 0) + 1)
  }

  host.createDiv({
    cls: 'bz-set-note',
    text: t('settings.accounts.hint'),
  })

  for (const account of accounts) {
    if (!host.isConnected) return
    const row = host.createDiv({ cls: 'bz-account-row' })
    const main = row.createDiv({ cls: 'bz-account-main' })
    main.createSpan({ cls: 'bz-account-name', text: accountDisplayName(account) })

    const balance = computeAccountBalance(entries, account)
    const meta = t('settings.accounts.meta', {
      kind: accountKindLabel(account.kind),
      n: counts.get(account.id) ?? 0,
    })
    main.createSpan({
      cls: 'bz-account-meta',
      text:
        balance === null
          ? meta
          : t('settings.accounts.balanceMeta', {
              meta,
              amount: formatCents(balance.currentCents),
              date: account.balanceAsOf ?? '',
            }),
    })

    const buttonEl = row.createEl('button', {
      cls: 'bz-btn bz-btn-sm bz-btn-quiet',
      text: t(
        account.balanceAsOf === undefined
          ? 'settings.accounts.reconcile'
          : 'settings.accounts.reconcileAgain',
      ),
    })
    buttonEl.type = 'button'
    buttonEl.addEventListener('click', () => {
      new AccountBalanceModal(plugin.app, plugin, account, () => renderSettings(page, plugin)).open()
    })
  }
}

/** 规则动作的中文名 */
function ruleActionLabel(action: Rule['action']): string {
  if (action === 'drop') return t('settings.rules.action.drop')
  if (action === 'mark_transfer') return t('settings.rules.action.transfer')
  return t('settings.rules.action.categorize')
}

/** 分类下拉的平铺选项：一级 + 缩进的二级 */
function flatCategoryOptions(plugin: BzBillPlugin): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  for (const top of plugin.allCategories().filter((category) => category.parentId === undefined)) {
    out.push({ value: top.id, label: top.name })
    for (const child of plugin.allCategories().filter((category) => category.parentId === top.id)) {
      out.push({ value: child.id, label: `　${child.name}` })
    }
  }
  return out
}

/** 核对时刻：本地时区的「YYYY-MM-DD HH:mm」，不显示秒 */
function checkedAtText(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 授权：当前档位 + 激活码输入 + 重新核对。
 *
 * 激活要联网核对一次，所以按钮在过程中禁用；失败原因直接显示在提示条里，
 * 用户能对着「网络没连上」去修，而不是只看到一句「失败」。
 */
function renderLicense(container: HTMLElement, plugin: BzBillPlugin): void {
  const card = container.createDiv({ cls: 'bz-set-card' })
  card.createDiv({ cls: 'bz-set-note', text: t('settings.license.note') })

  const state = getLicenseState()
  /* 只有「名单命中」才叫停用；过期 / 试用版本不符都别吓用户（2026-11-28） */
  const revoked = licenseFacts().reason === 'revoked'

  /** 核对一次并给出人话；失败时按「本机没网」/「源不可达」分开说 */
  const recheck = async (): Promise<void> => {
    const code = getLicenseState().code
    if (!code) return
    const verdict = await refreshRevoked(code, { force: true })
    if (verdict === 'hit') new Notice(t('notice.license.revoked'))
    else if (verdict === 'clear') new Notice(t('notice.license.rechecked'))
    else
      new Notice(
        t(
          revokedLastFailure() === 'offline'
            ? 'notice.license.recheckOffline'
            : 'notice.license.recheckSource',
        ),
      )
    renderSettings(container, plugin)
  }

  new Setting(card)
    .setName(t('settings.license.tier.name'))
    .setDesc(licenseTierText())
    .addButton((btn) => {
      btn.setButtonText(t('settings.license.refresh')).onClick(async () => {
        btn.setDisabled(true)
        await recheck()
        btn.setDisabled(false)
      })
    })

  /* 上次核对（2026-11-28）：封 / 解封不是立刻可见，用户需要知道最后一次
     成功拉到名单是什么时候；失败时把原因写清，并在原地给一枚重试。 */
  if (state.code) {
    const row = new Setting(card).setName(t('settings.license.lastCheck'))
    const at = revokedCheckedAt()
    const fail = revokedLastFailure()
    const when = at
      ? t('settings.license.checkedAt', { time: checkedAtText(at) })
      : t('settings.license.checkedNever')
    row.setDesc(
      fail
        ? `${when} · ${t(
            fail === 'offline' ? 'settings.license.fail.offline' : 'settings.license.fail.source',
          )}`
        : when,
    )
    if (fail) {
      row.addButton((btn) => {
        btn.setButtonText(t('settings.license.retry')).onClick(async () => {
          btn.setDisabled(true)
          await recheck()
          btn.setDisabled(false)
        })
      })
    }
  }

  let draft = state.code
  new Setting(card)
    .setName(t('settings.license.code.name'))
    .setDesc(t('settings.license.code.desc'))
    .addText((text) => {
      text.setPlaceholder(t('settings.license.code.placeholder')).setValue(state.code)
      text.onChange((value) => {
        draft = value
      })
    })
    .addButton((btn) => {
      btn.setButtonText(t('settings.license.activate'))
      btn.setCta()
      btn.onClick(async () => {
        btn.setDisabled(true)
        btn.setButtonText(t('settings.license.activating'))
        const result = await activateLicense(draft)
        if (result.ok) {
          new Notice(t('lic.ok'))
          renderSettings(container, plugin)
          return
        }
        new Notice(t('settings.license.failed', { reason: result.message }))
        btn.setDisabled(false)
        btn.setButtonText(t('settings.license.activate'))
      })
    })

  if (revoked) {
    card.createDiv({
      cls: 'bz-set-note bz-license-revoked',
      text: t('settings.license.revokedNote'),
    })
  }
}

/**
 * 分类规则列表：改分类、启停、删除。
 *
 * 规则是「记住这个商户」写下的，之前只能写不能管；记错一次（把「星巴克」
 * 记成购物）就永久错下去。这里至少能改回来。
 */
async function renderRules(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const rules = (await plugin.repo.listRules()).sort((a, b) => b.priority - a.priority)
  if (!host.isConnected) return

  if (rules.length === 0) {
    host.createDiv({
      cls: 'bz-set-note',
      text: t('settings.rules.empty'),
    })
    return
  }

  const options = flatCategoryOptions(plugin)
  for (const rule of rules) {
    if (!host.isConnected) return
    const row = new Setting(host)
    row.setName(ruleScopeText(rule))

    const categoryName = plugin.categoryById(rule.categoryId)?.name
    row.setDesc(
      `${ruleActionLabel(rule.action)}${categoryName === undefined ? '' : ` → ${categoryName}`}` +
        (rule.enabled ? '' : ` · ${t('settings.rules.disabled')}`),
    )

    if (rule.action === 'categorize') {
      row.addDropdown((dropdown) => {
        dropdown.addOption('', t('settings.rules.noCategory'))
        for (const option of options) dropdown.addOption(option.value, option.label)
        dropdown.setValue(rule.categoryId ?? '')
        dropdown.onChange(async (value) => {
          await plugin.repo.putRule({
            ...rule,
            categoryId: value === '' ? undefined : value,
            subCategoryId: undefined,
          })
          renderSettings(page, plugin)
        })
      })
    }

    row.addToggle((toggle) => {
      toggle.setValue(rule.enabled).onChange(async (value) => {
        await plugin.repo.putRule({ ...rule, enabled: value })
        renderSettings(page, plugin)
      })
    })

    row.addButton((btn) => {
      btn
        .setButtonText(t('common.delete'))
        .setWarning()
        .onClick(async () => {
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.ruleDelete.title'),
            body: t('settings.rules.deleteConfirm', { scope: ruleScopeText(rule) }),
            confirmLabel: t('common.delete'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.deleteRule(rule.id)
          renderSettings(page, plugin)
        })
    })
  }
}

/**
 * 分类管理：内置只读，自定义可增可删。
 *
 * 删除用 hidden=true 而不是真删：历史账目里的 categoryId 还指着它，
 * 真删了那些账目就会显示成一串 ID。
 */
async function renderCategories(
  host: HTMLElement,
  page: HTMLElement,
  plugin: BzBillPlugin,
): Promise<void> {
  const all = plugin.allCategories()
  const custom = all.filter((category) => !category.builtin)
  if (!host.isConnected) return

  host.createDiv({
    cls: 'bz-set-note',
    text: t('settings.categories.count', { builtin: all.length - custom.length, custom: custom.length }),
  })

  for (const category of custom) {
    if (!host.isConnected) return
    const row = new Setting(host)
    row.setName(category.name)
    row.setDesc(
      `${t(category.parentId === undefined ? 'settings.categories.level.top' : 'settings.categories.level.sub')} · ${t(
        category.kind === 'expense'
          ? 'settings.categories.kind.expense'
          : category.kind === 'income'
            ? 'settings.categories.kind.income'
            : 'settings.categories.kind.transfer',
      )}`,
    )
    row.addButton((btn) => {
      btn
        .setButtonText(t('common.delete'))
        .setWarning()
        .onClick(async () => {
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.categoryHide.title'),
            body: t('settings.categories.hideConfirm', { name: category.name }),
            confirmLabel: t('confirm.categoryHide.ok'),
            danger: true,
            icon: 'trash',
          })
          if (!ok) return
          await plugin.repo.putCategories([{ ...category, hidden: true }])
          await plugin.refreshCategories()
          renderSettings(page, plugin)
        })
    })
  }

  const form = host.createDiv({ cls: 'bz-cat-form' })
  const nameInput = form.createEl('input', {
    cls: 'bz-input',
    type: 'text',
    placeholder: t('settings.categories.placeholder'),
  })

  const parentSelect = form.createEl('select', { cls: 'bz-input' })
  const topOption = parentSelect.createEl('option', { text: t('settings.categories.asTop') })
  topOption.value = ''
  for (const top of all.filter(
    (category) => category.parentId === undefined && category.kind !== 'transfer',
  )) {
    const option = parentSelect.createEl('option', { text: top.name })
    option.value = top.id
  }

  const add = form.createEl('button', { cls: 'bz-btn bz-btn-ink', text: t('settings.categories.add') })
  add.type = 'button'
  add.addEventListener('click', () => {
    const name = nameInput.value.trim()
    if (name === '') {
      new Notice(t('settings.categories.needName'))
      return
    }

    const parentId = parentSelect.value
    const parent = plugin.categoryById(parentId)
    const category: Category = {
      id: `cat_user_${sha1Hex(`${name}\u0000${parentId}`).slice(0, 8)}`,
      name,
      kind: parent?.kind ?? 'expense',
      builtin: false,
      hidden: false,
      order: 100,
    }
    if (parentId !== '') category.parentId = parentId

    void (async () => {
      await plugin.repo.putCategories([category])
      await plugin.refreshCategories()
      renderSettings(page, plugin)
    })()
  })
}

/** 规则作用域的可读文本；金额规则没有 value 字段 */
function ruleScopeText(rule: Rule): string {
  const scope = rule.scope
  if (scope.type === 'amount') {
    const min =
      scope.minCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.minCents / 100).toFixed(2) })
    const max =
      scope.maxCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.maxCents / 100).toFixed(2) })
    return t('settings.rules.scope.amount', { min, max })
  }
  const type = t(
    scope.type === 'merchant'
      ? 'settings.rules.scope.merchant'
      : scope.type === 'keyword'
        ? 'settings.rules.scope.keyword'
        : 'settings.rules.scope.regex',
  )
  return t('settings.rules.scope.text', { type, value: scope.value })
}
