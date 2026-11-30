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
import { LOCALE_NAMES, locale, t, type LanguagePref } from '../i18n/strings'
import {
  AI_PROVIDER_REGISTRY,
  getProviderDescriptor,
  isAiConfigured,
  maxOutputCapOf,
  providerKeyDescOf,
  providerKeyLabelOf,
  providerLabelOf,
  resolveMaxTokens,
  resolveModel,
  resolveProviderId,
  thinkingLevelsOf,
  type AiSettingsLike,
} from '../core/ai/providers'
import { fetchProviderModels, testAiConnection } from '../platform/ai-service'
import { resetReaderAiCache } from '../platform/reader-ai-share'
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
import { ModelPickerModal } from './model-picker-modal'

export interface BzBillSettings {
  /** 界面语言：跟随 Obsidian，或手动指定中/英 */
  language: LanguagePref
  defaultExportFormat: 'markdown' | 'json' | 'csv'
  keepRawDays: number
  /** 当前 AI 服务商（注册表 id；空串 = 用户主动关掉） */
  aiProvider: string
  /** 各服务商密钥（键 = 注册表 id；DeepSeek 兼容旧的 aiApiKey） */
  aiApiKeys: Record<string, string>
  /** 自定义（OpenAI 兼容 / Anthropic）地址与密钥 */
  aiCustomEndpoint: string
  aiCustomApiKey: string
  aiCustomProtocol: 'openai' | 'anthropic'
  /** 自定义网关要求的附加请求头，一行一个 `Header: value` */
  aiCustomHeaders: string
  /** 按服务商存的模型与最大输出覆盖 */
  aiModelOverrides: Record<string, string>
  aiMaxTokensOverrides: Record<string, number>
  aiThinkingOverrides: Record<string, string>
  /** 自己没配好时借用 bz Reader 的那一份（只读） */
  aiShareReader: boolean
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
  aiProvider: 'deepseek',
  aiApiKeys: {},
  aiCustomEndpoint: '',
  aiCustomApiKey: '',
  aiCustomProtocol: 'openai',
  aiCustomHeaders: '',
  aiModelOverrides: {},
  aiMaxTokensOverrides: {},
  aiThinkingOverrides: {},
  aiShareReader: true,
  inboxEnabled: true,
  inboxDir: 'bz-bill-inbox',
  inboxAutoAi: false,
  attachmentDir: 'bz-bill-attachments',
  licenseKey: '',
  licenseActivatedAt: 0,
  revokedMark: null,
}

/* ============================================================
 * 设置页主体：关于条 + 双栏分组卡片
 *
 * 版式照 bz Reader / bz Review 的内页设置：顶部一条「关于」，
 * 下面两列分组卡片，每张卡一个主题。控件仍用 Obsidian 原生 Setting，
 * 由下面的 CSS 把它映射成同一套行样式，不再另造一套交互。
 * ============================================================ */

function settingsGroup(parent: HTMLElement, title: string, english: string): HTMLElement {
  const card = parent.createEl('section', { cls: 'bzs-setgrp' })
  card.setAttr('data-en', english)
  card.createEl('h3', { text: title })
  return card
}

function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  const bar = page.createDiv({ cls: 'bzs-about' })
  const meta = bar.createDiv({ cls: 'bzs-about-meta' })
  meta.createSpan({ cls: 'bzs-about-ver', text: `v${plugin.manifest.version}` })
  meta.createSpan({ cls: 'bzs-about-badge', text: t('app.name') })

  const state = readUpdateState()
  const latest = state.latest.trim()
  if (latest !== '' && hasUpdate(plugin.manifest.version, latest)) {
    meta.createSpan({ cls: 'bzs-about-badge is-new', text: `v${latest}` })
  }

  bar.createDiv({ cls: 'sp' })

  const link = (label: string, onClick: () => void): void => {
    const button = bar.createEl('button', { cls: 'bzs-about-link' })
    button.type = 'button'
    button.createSpan({ text: label })
    button.addEventListener('click', onClick)
  }

  link(t('about.changelog.name'), () => new ChangelogModal(plugin.app).open())
  link(t('about.support.name'), () => new SupportModal(plugin.app).open())
  link(t('about.check'), () => {
    void (async () => {
      const found = await checkLatestVersionNow()
      if (found === null) {
        new Notice(t('about.checkFailed'))
        return
      }
      new Notice(
        hasUpdate(plugin.manifest.version, found)
          ? t('about.checkNew', { latest: found })
          : t('about.checkOk', { now: plugin.manifest.version }),
      )
      renderSettings(page.closest('.bz-settings') ?? page, plugin)
    })()
  })
}

export function renderSettings(container: HTMLElement, plugin: BzBillPlugin): void {
  container.empty()
  container.addClass('bz-settings')

  const page = container.createDiv({ cls: 'bzs-set-page' })
  page.createEl('h2', { cls: 'bzs-set-title', text: t('settings.title') })
  renderAboutBar(page, plugin)

  const grid = page.createDiv({ cls: 'bzs-set-grid' })

  const ai = settingsGroup(grid, t('settings.section.ai'), 'AI')
  ai.addClass('wide')
  renderAiSection(ai, plugin)

  const left = grid.createDiv({ cls: 'bzs-set-col' })
  const right = grid.createDiv({ cls: 'bzs-set-col' })

  // ── 通用 ──
  const general = settingsGroup(left, t('settings.section.general'), 'GENERAL')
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
      dropdown.addOption('markdown', t('settings.exportFormat.markdown'))
      dropdown.addOption('json', t('settings.exportFormat.json'))
      dropdown.addOption('csv', t('settings.exportFormat.csv'))
      dropdown.setValue(plugin.settings.defaultExportFormat)
      dropdown.onChange(async (value) => {
        plugin.settings.defaultExportFormat = value as BzBillSettings['defaultExportFormat']
        await plugin.saveSettings()
      })
    })

  new Setting(general)
    .setName(t('settings.keepRaw.name'))
    .setDesc(t('settings.keepRaw.desc'))
    .addText((text) => {
      text.inputEl.type = 'number'
      text.inputEl.min = '0'
      text
        .setPlaceholder('90')
        .setValue(String(plugin.settings.keepRawDays))
        .onChange(async (value) => {
          const days = Number(value)
          plugin.settings.keepRawDays = Number.isFinite(days) && days >= 0 ? Math.floor(days) : 90
          await plugin.saveSettings()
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
          plugin.settings.attachmentDir = value.trim()
          await plugin.saveSettings()
        })
    })

  // ── 账单信箱 ──
  const inbox = settingsGroup(left, t('settings.section.inbox'), 'INBOX')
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

  // ── 授权 ──
  const license = settingsGroup(right, t('settings.section.license'), 'LICENSE')
  renderLicense(license, plugin, container)

  // ── 数据 ──
  const data = settingsGroup(right, t('settings.section.data'), 'DATA')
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

  new Setting(data)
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

  // ── 分类规则 / 分类（通栏） ──
  const rules = settingsGroup(grid, t('settings.section.rules'), 'RULES')
  rules.addClass('wide')
  rules.createDiv({ cls: 'bz-set-note', text: t('settings.rules.note') })
  void renderRules(rules, container, plugin)

  const categories = settingsGroup(grid, t('settings.section.categories'), 'CATEGORIES')
  categories.addClass('wide')
  categories.createDiv({ cls: 'bz-set-note', text: t('settings.categories.note') })
  void renderCategories(categories, container, plugin)
}

/* ============================================================
 * AI 设置
 * ============================================================ */

function setProviderValue(
  plugin: BzBillPlugin,
  map: 'aiModelOverrides' | 'aiMaxTokensOverrides',
  providerId: string,
  raw: string,
): void {
  const target = plugin.settings[map] as Record<string, string | number>
  const value = raw.trim()
  if (value === '' || value === '0') delete target[providerId]
  else target[providerId] = map === 'aiMaxTokensOverrides' ? Number(value) : value
}

function secretRow(
  host: HTMLElement,
  name: string,
  desc: string,
  placeholder: string,
  initial: string,
  onCommit: (value: string) => Promise<void>,
  extra?: (setting: Setting) => void,
): void {
  const setting = new Setting(host).setName(name).setDesc(desc)
  setting.addText((text) => {
    text.inputEl.type = 'password'
    text.inputEl.autocomplete = 'off'
    text.setPlaceholder(placeholder).setValue(initial)
    text.onChange((value) => {
      void onCommit(value.trim())
    })
  })
  setting.addExtraButton((button) => {
    button.setIcon('eye').setTooltip(t('settings.ai.reveal'))
    button.onClick(() => {
      const input = setting.controlEl.querySelector('input')
      if (input !== null) input.type = input.type === 'password' ? 'text' : 'password'
    })
  })
  extra?.(setting)
}

function renderAiSection(host: HTMLElement, plugin: BzBillPlugin): void {
  const body = host.createDiv({ cls: 'bz-ai-settings' })

  const paint = (): void => {
    body.empty()
    const settings = plugin.settings as unknown as AiSettingsLike
    const providerId = resolveProviderId(plugin.settings.aiProvider)
    const descriptor = getProviderDescriptor(providerId)
    const ownReady = isAiConfigured(settings)
    const usable = plugin.aiConfigured()
    const shared = !ownReady && usable && plugin.settings.aiShareReader

    const summary = body.createDiv({ cls: 'bz-ai-summary' })
    summary.createSpan({ cls: 'bz-ai-summary-provider', text: providerLabelOf(descriptor) })
    summary.createSpan({ cls: 'bz-ai-summary-model', text: resolveModel(settings) || '—' })
    summary.createSpan({
      cls: `bz-ai-summary-status${ownReady ? ' is-ok' : shared ? ' is-shared' : ' is-warn'}`,
      text: ownReady
        ? t('settings.ai.summary.ok')
        : shared
          ? t('settings.ai.summary.shared')
          : t('settings.ai.summary.noKey'),
    })

    new Setting(body)
      .setName(t('settings.ai.provider.name'))
      .setDesc(t('settings.ai.provider.desc'))
      .addDropdown((dropdown) => {
        for (const provider of AI_PROVIDER_REGISTRY) {
          dropdown.addOption(provider.id, providerLabelOf(provider))
        }
        dropdown.setValue(providerId)
        dropdown.onChange(async (value) => {
          plugin.settings.aiProvider = value
          await plugin.saveSettings()
          resetReaderAiCache()
          paint()
        })
      })

    if (providerId === 'custom') {
      new Setting(body)
        .setName(t('settings.ai.customEndpoint.name'))
        .setDesc(t('settings.ai.customEndpoint.desc'))
        .addText((text) => {
          text.inputEl.type = 'url'
          text
            .setPlaceholder('https://api.example.com/v1')
            .setValue(plugin.settings.aiCustomEndpoint)
            .onChange(async (value) => {
              plugin.settings.aiCustomEndpoint = value.trim().replace(/\/+$/, '')
              await plugin.saveSettings()
            })
        })

      new Setting(body)
        .setName(t('settings.ai.customProtocol.name'))
        .setDesc(t('settings.ai.customProtocol.desc'))
        .addDropdown((dropdown) => {
          dropdown.addOption('openai', t('settings.ai.customProtocol.openai'))
          dropdown.addOption('anthropic', t('settings.ai.customProtocol.anthropic'))
          dropdown.setValue(plugin.settings.aiCustomProtocol)
          dropdown.onChange(async (value) => {
            plugin.settings.aiCustomProtocol = value === 'anthropic' ? 'anthropic' : 'openai'
            await plugin.saveSettings()
          })
        })

      new Setting(body)
        .setName(t('settings.ai.customHeaders.name'))
        .setDesc(t('settings.ai.customHeaders.desc'))
        .addTextArea((area) => {
          area
            .setPlaceholder(t('settings.ai.customHeaders.placeholder'))
            .setValue(plugin.settings.aiCustomHeaders)
            .onChange(async (value) => {
              plugin.settings.aiCustomHeaders = value
              await plugin.saveSettings()
            })
          area.inputEl.rows = 2
        })
    }

    const needsKey = providerId !== 'ollama' && providerId !== 'lmstudio'
    const keyName =
      providerId === 'custom' ? t('settings.ai.customKey.name') : providerKeyLabelOf(descriptor)
    const keyDesc =
      providerId === 'custom' ? t('settings.ai.customKey.desc') : providerKeyDescOf(descriptor) ?? ''

    if (needsKey) {
      secretRow(
        body,
        keyName,
        keyDesc,
        t('settings.ai.pasteKey'),
        providerId === 'custom'
          ? plugin.settings.aiCustomApiKey
          : String(plugin.settings.aiApiKeys[providerId] ?? ''),
        async (value) => {
          if (providerId === 'custom') {
            plugin.settings.aiCustomApiKey = value
          } else if (value === '') {
            delete plugin.settings.aiApiKeys[providerId]
          } else {
            plugin.settings.aiApiKeys[providerId] = value
          }
          await plugin.saveSettings()
          resetReaderAiCache()
        },
        (setting) => {
          setting.addButton((button) => {
            button.setButtonText(t('settings.ai.test.btn')).onClick(async () => {
              button.setDisabled(true)
              button.setButtonText(t('settings.ai.test.running'))
              try {
                const config = await plugin.aiRuntimeFor(providerId, true)
                await testAiConnection(config)
                button.setButtonText(t('settings.ai.test.okShort'))
                new Notice(t('settings.ai.test.ok'))
              } catch (error) {
                button.setButtonText(t('settings.ai.test.failShort'))
                new Notice(
                  t('settings.ai.test.fail', {
                    reason: error instanceof Error ? error.message : String(error),
                  }),
                )
              } finally {
                button.setDisabled(false)
              }
            })
          })
        },
      )
    } else {
      body.createDiv({ cls: 'bz-set-note', text: t('settings.ai.local.noKey') })
    }

    const model = resolveModel(settings)
    new Setting(body)
      .setName(t('settings.ai.model.name'))
      .setDesc(t('settings.ai.model.desc'))
      .addText((text) => {
        text
          .setPlaceholder(descriptor.model || t('settings.ai.modelPlaceholder'))
          .setValue(model)
          .onChange(async (value) => {
            setProviderValue(plugin, 'aiModelOverrides', providerId, value)
            await plugin.saveSettings()
          })
      })
      .addButton((button) => {
        button.setButtonText(t('settings.ai.fetchModels'))
        button.onClick(async () => {
          button.setDisabled(true)
          button.setButtonText(t('settings.ai.fetching'))
          try {
            const config = await plugin.aiRuntimeFor(providerId, true)
            const models = await fetchProviderModels(config)
            new ModelPickerModal(plugin.app, {
              title: t('settings.ai.models.title', { provider: providerLabelOf(descriptor) }),
              current: model,
              models,
              onPick: (id) => {
                setProviderValue(plugin, 'aiModelOverrides', providerId, id)
                void plugin.saveSettings()
                paint()
              },
            }).open()
          } catch (error) {
            new Notice(
              t('settings.ai.models.fail', {
                reason: error instanceof Error ? error.message : String(error),
              }),
            )
          } finally {
            button.setDisabled(false)
            button.setButtonText(t('settings.ai.fetchModels'))
          }
        })
      })

    const cap = maxOutputCapOf(providerId, model)
    const effectiveMax = resolveMaxTokens(settings, model)
    const overrideMax = plugin.settings.aiMaxTokensOverrides[providerId]
    new Setting(body)
      .setName(t('settings.ai.maxTokens.name'))
      .setDesc(t('settings.ai.maxTokens.desc'))
      .addText((text) => {
        text.inputEl.type = 'number'
        text.inputEl.min = '0'
        if (cap !== undefined) text.inputEl.max = String(cap)
        text
          .setPlaceholder(String(effectiveMax))
          .setValue(overrideMax === undefined || overrideMax === 0 ? '' : String(overrideMax))
          .onChange(async (value) => {
            setProviderValue(plugin, 'aiMaxTokensOverrides', providerId, value)
            await plugin.saveSettings()
          })
      })

    const levels = thinkingLevelsOf(providerId)
    if (levels.length > 0) {
      const current = plugin.settings.aiThinkingOverrides[providerId] ?? 'auto'
      new Setting(body)
        .setName(t('settings.ai.thinking.name'))
        .setDesc(t('settings.ai.thinking.desc'))
        .addDropdown((dropdown) => {
          for (const level of levels) {
            dropdown.addOption(level.value, locale() === 'zh' ? level.label : level.labelEn)
          }
          dropdown.setValue(levels.some((level) => level.value === current) ? current : 'auto')
          dropdown.onChange(async (value) => {
            if (value === 'auto') delete plugin.settings.aiThinkingOverrides[providerId]
            else plugin.settings.aiThinkingOverrides[providerId] = value
            await plugin.saveSettings()
          })
        })
    }

    new Setting(body)
      .setName(t('settings.ai.share.name'))
      .setDesc(t('settings.ai.share.desc'))
      .addToggle((toggle) => {
        toggle.setValue(plugin.settings.aiShareReader).onChange(async (value) => {
          plugin.settings.aiShareReader = value
          await plugin.saveSettings()
          resetReaderAiCache()
          paint()
        })
      })
  }

  paint()
}

export class SettingsPane extends Pane {
  constructor(plugin: BzBillPlugin, host: ShellHost, contentEl: HTMLElement) {
    super(plugin, host, contentEl)
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass('bz-settings-pane')
    // 先同步一次 Reader 的配置：用户可能刚在 Reader 里填完密钥
    await this.plugin.refreshAiShare(true)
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
function renderLicense(container: HTMLElement, plugin: BzBillPlugin, rerender: HTMLElement): void {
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
    renderSettings(rerender, plugin)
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
          renderSettings(rerender, plugin)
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
