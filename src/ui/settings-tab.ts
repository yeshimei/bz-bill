/**
 * 设置界面。
 *
 * 以前它挂在 Obsidian 原生的「设置 → 第三方插件 → bz bill」里：用户要在两个
 * 窗口之间来回跳，改完一个开关还得关掉设置窗才能看见效果。现在设置是主界面
 * 的第六个 pane，和账单、分析同一层，改完立刻能回去看。
 *
 * 控件仍然用 Obsidian 的 `Setting`：原生开关、原生下拉，配色跟着主题走。
 */

import { Notice, setIcon, Setting } from 'obsidian'

import { accountDisplayName } from '../i18n/labels'
import { LOCALE_NAMES, localeTag, t, type LanguagePref } from '../i18n/strings'
import { CURRENCIES, currencyUnit, isCurrencyCode } from '../core/ledger/currency'
import {
  AI_PROVIDER_REGISTRY,
  getProviderDescriptor,
  isAiConfigured,
  providerKeyDescOf,
  providerKeyLabelOf,
  providerLabelOf,
  resolveModel,
  resolveProviderId,
  type AiSettingsLike,
} from '../core/ai/providers'
import { fetchProviderModels, testAiConnection } from '../platform/ai-service'
import { resetReaderAiCache } from '../platform/reader-ai-share'
import { computeAccountBalance } from '../core/account/balance'
import { renderSourceList } from './settings-sources'
import { renderPaymentMethods } from './settings-payments'
import { NamePromptModal, listNameProblem } from './name-prompt-modal'
import { checkListName, MAX_LIST_NAME_LENGTH } from '../core/util/list-name'
import { orderedBatches } from './batch-history'
import {
  HOME_ACTION_MODULE_IDS,
  HOME_KPI_MODULE_IDS,
  HOME_MODULE_IDS,
  type HomeModuleId,
  isHomeModuleHidden,
  setHomeModuleHidden,
} from './home-modules'
import { setHtml } from './dom'
import { sha1Hex } from '../core/util/sha1'
import type { Category, Rule } from '../core/model/types'
import {
  activateLicense,
  clearLicense,
  getLicenseState,
  isPaid,
  licenseFacts,
  licenseTierText,
} from '../license/entitlement'
import { currentQqGroupNumber, refreshChangelog } from '../data/changelog'
import { openExternalUrl, purchaseUrl } from '../data/links'
import { refreshRevoked, revokedCheckedAt, revokedLastFailure } from '../license/revoked'
import { BACKUP_SCHEMA_VERSION } from '../platform/obsidian-backup'
import type BzBillPlugin from '../main'
import { AccountBalanceModal } from './account-balance-modal'
import { confirmAction } from './confirm-modal'
import { formatCents } from './format'
import { Pane, type ShellHost } from './pane'
import { ModelPickerModal } from './model-picker-modal'
import { folderLabel, pickFolder } from './folder-pick'
import { renderAboutBar as renderReaderAboutBar } from './about-strip'
import { openUnlock } from './unlock-modal'


/** 目录只给一个选择按钮：路径直接写在设置项的描述里，不给输入框。 */
function folderSetting(
  container: HTMLElement,
  plugin: BzBillPlugin,
  setting: Setting,
  current: string,
  apply: (dir: string) => Promise<void>,
): void {
  setting.addButton((btn) => {
    btn.setButtonText(t('settings.data.dir.btn'))
    btn.onClick(async () => {
      const picked = await pickFolder(plugin.app, current)
      if (picked === null) return
      await apply(picked)
      renderSettings(container, plugin)
    })
  })
}

/* 类型与默认值在 settings-schema（纯模块，不 import obsidian）：
   设置页与 loadSettings 共用同一份归一化，读坏 data.json 不会白屏。 */
import { DEFAULT_SETTINGS, MAX_KEEP_RAW_DAYS, normalizeSettings, resolveKeepRawDays, type BzBillSettings } from './settings-schema'

const API_ENDPOINT_PLACEHOLDER = 'https://api.example.com/v1'

export { DEFAULT_SETTINGS, normalizeSettings }
export type { BzBillSettings }

/** 备份包里的 createdAt（UTC ISO）→ 本地时间文案；坏值退回原文 */
function backupTimeText(iso: string | null): string {
  if (iso === null) return t('settings.data.restore.unknownTime')
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(localeTag(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/* ============================================================
 * 设置页主体：关于条 + 双栏分组卡片
 *
 * 版式照 bz Reader / bz Review 的内页设置：顶部一条「关于」，
 * 下面两列分组卡片，每张卡一个主题。控件仍用 Obsidian 原生 Setting，
 * 由下面的 CSS 把它映射成同一套行样式，不再另造一套交互。
 * ============================================================ */

/**
 * 展开着的组（2026-12-02，与 reader / review 同一套折叠口径）。
 *
 * 折叠状态放模块级 Set，不放设置：它只是「这次浏览看到哪」的临时状态，
 * 不该落盘。放模块级的理由：改设置会整页重绘（renderSettings 重新跑），
 * 状态若挂在 DOM 上会被冲掉——用户刚点开一组、改个开关，整页又全收起来。
 * 默认全收起：一屏先看组名比先看一堵墙好。
 */
const FOLD_OPEN = new Set<string>()

/** 折叠事件只绑一次（容器会被反复 renderSettings） */
const foldBound = new WeakSet<HTMLElement>()

/** 折叠箭头：与 reader / review 同形（15px 描边箭头，展开时 CSS 转 180°） */
const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m6 9 6 6 6-6"/></svg>'

/** 展开 / 收起一组；状态同步进 FOLD_OPEN，重绘后还在 */
function toggleFoldHead(head: HTMLElement): void {
  const grp = head.closest<HTMLElement>('.bzs-setgrp')
  if (!grp) return
  const open = !grp.classList.contains('is-open')
  grp.classList.toggle('is-open', open)
  head.setAttribute('aria-expanded', String(open))
  const id = head.getAttribute('data-k') || ''
  if (open) FOLD_OPEN.add(id)
  else FOLD_OPEN.delete(id)
}

/** 组内可数的设置行 */
function countGroupRows(pad: HTMLElement): number {
  return pad.findAll('.setting-item').length
}

/** 组头摘要（收起时也看得见的当前值） */
function setGroupSummary(page: HTMLElement, id: string, text: string): void {
  const grp = page.querySelector<HTMLElement>(`#bz-set-${id}`)
  const sum = grp?.querySelector<HTMLElement>('.bzs-foldsum')
  if (!sum) return
  sum.textContent = text
  sum.hidden = text === ''
}

/** 回填每组项数（异步渲染完的组也能数准；固定计数的组跳过） */
function refreshGroupCounts(page: HTMLElement): void {
  page.findAll('.bzs-setgrp[data-group-id]').forEach((grp) => {
    if (grp.hasAttribute('data-fixed-count')) return
    const pad = grp.querySelector<HTMLElement>('.bzs-foldpad')
    const num = grp.querySelector<HTMLElement>('.bzs-foldnum')
    if (pad && num) num.textContent = String(countGroupRows(pad))
  })
}

/** 开 / 关 的短名 */
function onOff(value: boolean): string {
  return value ? t('settings.fold.sum.on') : t('settings.fold.sum.off')
}

/** 列表组的统一组头摘要：启用 x / 共 y */
function enabledOfText(on: number, total: number): string {
  return t('settings.fold.sum.enabledOf', { on: String(on), total: String(total) })
}

/** 概括页组头摘要：全部显示 / 已隐藏 N 个 */
function homeGroupSummary(plugin: BzBillPlugin): string {
  const n = plugin.settings.homeHidden.length
  return n === 0 ? t('settings.home.summary.all') : t('settings.home.summary.hidden', { n })
}

/**
 * 改完任一设置后刷新组头摘要。
 *
 * 只改文字，不重绘整页：折叠状态、输入框焦点与滚动位置都保住。账单信箱
 * 开关这类「不触发整页重绘」的设置，也靠这里把摘要跟上。
 */
function refreshSummaries(container: HTMLElement, plugin: BzBillPlugin): void {
  const page = container.querySelector<HTMLElement>('.bzs-set-page')
  if (!page) return
  const providerId = resolveProviderId(plugin.settings.aiProvider)
  const provider = getProviderDescriptor(providerId)
  setGroupSummary(page, 'ai', `${providerLabelOf(provider)} · ${resolveModel(plugin.settings) || '—'}`)
  const languageLabel =
    plugin.settings.language === 'auto' ? t('language.auto') : LOCALE_NAMES[plugin.settings.language]
  setGroupSummary(page, 'general', `${languageLabel} · ${plugin.settings.currency}`)
  setGroupSummary(page, 'home', homeGroupSummary(plugin))
  setGroupSummary(page, 'inbox', onOff(plugin.settings.inboxEnabled))
  setGroupSummary(page, 'lic', licenseTierText())
  setGroupSummary(page, 'data', plugin.settings.dataRoot || 'bz-bill')
  const sources = plugin.settings.customSources
  setGroupSummary(
    page,
    'sources',
    enabledOfText(sources.filter((item) => item.enabled).length, sources.length),
  )
  const methods = plugin.settings.paymentMethods
  setGroupSummary(
    page,
    'payment',
    enabledOfText(methods.filter((item) => item.enabled).length, methods.length),
  )
}

/**
 * 一张折叠设置卡（组头 + 0fr 组体）。
 *
 * 返回的是组体内容容器（.bzs-foldpad）：调用方照旧往里加 Setting 或自定义
 * 内容，不必关心折叠结构。`id` 是折叠落点（`bz-set-<id>`）与状态键。
 * `count` 给了就固定显示它（自定义列表组用它，否则数不到 Setting 行）。
 */
function settingsGroup(
  parent: HTMLElement,
  id: string,
  title: string,
  opts: { icon: string; summary?: string; count?: number },
): HTMLElement {
  const open = FOLD_OPEN.has(id)
  const card = parent.createEl('section', {
    cls: `bzs-setgrp bzs-fold${open ? ' is-open' : ''}`,
  })
  card.id = `bz-set-${id}`
  card.setAttr('data-group', title)
  card.setAttr('data-group-id', id)
  if (opts.count !== undefined) card.setAttr('data-fixed-count', '1')
  const head = card.createDiv({ cls: 'bzs-foldhead' })
  head.setAttr('role', 'button')
  head.setAttr('tabindex', '0')
  head.setAttr('data-k', id)
  head.setAttr('aria-expanded', String(open))
  const ico = head.createSpan({ cls: 'bzs-foldico' })
  setIcon(ico, opts.icon)
  const tx = head.createDiv({ cls: 'bzs-foldtx' })
  tx.createEl('h3', { text: title })
  const sum = tx.createSpan({ cls: 'bzs-foldsum', text: opts.summary || '' })
  if (!opts.summary) sum.hidden = true
  head.createSpan({ cls: 'bzs-foldnum', text: opts.count === undefined ? '0' : String(opts.count) })
  const chev = head.createSpan({ cls: 'bzs-foldchev' })
  setHtml(chev, CHEVRON_SVG)
  const body = card.createDiv({ cls: 'bzs-foldbody' })
  const inner = body.createDiv({ cls: 'bzs-foldinner' })
  return inner.createDiv({ cls: 'bzs-foldpad' })
}

function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  renderReaderAboutBar(page, plugin)
}

export function renderSettings(container: HTMLElement, plugin: BzBillPlugin): void {
  container.empty()
  container.addClass('bz-settings')

  const page = container.createDiv({ cls: 'bzs-set-page' })
  renderAboutBar(page, plugin)

  const folds = page.createDiv({ cls: 'bzs-set-folds' })

  const providerId = resolveProviderId(plugin.settings.aiProvider)
  const provider = getProviderDescriptor(providerId)
  const ai = settingsGroup(folds, 'ai', t('settings.section.ai'), {
    icon: 'sparkles',
    summary: `${providerLabelOf(provider)} · ${resolveModel(plugin.settings) || '—'}`,
  })
  renderAiSection(ai, plugin)

  // ── 通用 ──
  const languageLabel =
    plugin.settings.language === 'auto' ? t('language.auto') : LOCALE_NAMES[plugin.settings.language]
  const general = settingsGroup(folds, 'general', t('settings.section.general'), {
    icon: 'sliders-horizontal',
    summary: `${languageLabel} · ${plugin.settings.currency}`,
  })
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
    .setName(t('settings.currency.name'))
    .setDesc(t('settings.currency.desc'))
    .addDropdown((dropdown) => {
      for (const item of CURRENCIES) dropdown.addOption(item.code, `${item.code} · ${item.symbol}`)
      dropdown.setValue(plugin.settings.currency)
      dropdown.onChange(async (value) => {
        plugin.settings.currency = isCurrencyCode(value) ? value : 'CNY'
        await plugin.saveSettings()
        renderSettings(container, plugin)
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

  const paydaySetting = new Setting(general)
    .setName(t('settings.payday.name'))
    .setDesc(t('settings.payday.desc'))
  const paydayNote = paydaySetting.settingEl.createDiv({ cls: 'bz-set-note is-error bz-hidden' })
  paydaySetting.addText((text) => {
    text.inputEl.type = 'number'
    text.inputEl.min = '1'
    text.inputEl.max = '31'
    text
      .setPlaceholder(t('settings.payday.placeholder'))
      .setValue(plugin.settings.payday > 0 ? String(plugin.settings.payday) : '')
      .onChange(async (value) => {
        const raw = value.trim()
        const previous = plugin.settings.payday
        if (raw === '') {
          // 留空 = 让分析页自己猜
          paydayNote.addClass('bz-hidden')
          plugin.settings.payday = 0
          await plugin.saveSettings()
          return
        }
        const day = Number(raw)
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          // 填错行内提示并退回原值，不静默改成 0
          paydayNote.setText(t('settings.payday.invalid'))
          paydayNote.removeClass('bz-hidden')
          text.setValue(previous > 0 ? String(previous) : '')
          return
        }
        paydayNote.addClass('bz-hidden')
        plugin.settings.payday = day
        await plugin.saveSettings()
      })
  })

  const keepRawSetting = new Setting(general)
    .setName(t('settings.keepRaw.name'))
    .setDesc(t('settings.keepRaw.desc'))
  const keepRawNote = keepRawSetting.settingEl.createDiv({ cls: 'bz-set-note is-error bz-hidden' })
  keepRawSetting.addText((text) => {
    text.inputEl.type = 'number'
    text.inputEl.min = '0'
    text.inputEl.max = String(MAX_KEEP_RAW_DAYS)
    text
      .setPlaceholder('90')
      .setValue(String(plugin.settings.keepRawDays))
      .onChange(async (value) => {
        const parsed = resolveKeepRawDays(value, plugin.settings.keepRawDays)
        if (!parsed.ok) {
          keepRawNote.setText(t('settings.keepRaw.invalid'))
          keepRawNote.removeClass('bz-hidden')
          // 非法输入回退到当前已存值，不把坏值静默改写成默认 90
          text.inputEl.value = String(plugin.settings.keepRawDays)
          return
        }
        keepRawNote.setText('')
        keepRawNote.addClass('bz-hidden')
        plugin.settings.keepRawDays = parsed.value
        await plugin.saveSettings()
      })
  })

  const reviewBatchSetting = new Setting(general)
    .setName(t('settings.reviewBatch.name'))
    .setDesc(t('settings.reviewBatch.desc'))
  const reviewBatchNote = reviewBatchSetting.settingEl.createDiv({
    cls: 'bz-set-note is-error bz-hidden',
  })
  reviewBatchSetting.addText((text) => {
    text.inputEl.type = 'number'
    text.inputEl.min = '50'
    text.inputEl.max = '200'
    text.inputEl.step = '10'
    text
      .setPlaceholder('100')
      .setValue(String(plugin.settings.reviewBatchSize))
      .onChange(async (value) => {
        const raw = value.trim()
        const size = Number(raw)
        // 填错行内提示并退回原值；不静默夹到边界，也不改成默认 100
        if (raw === '' || !Number.isInteger(size) || size < 50 || size > 200) {
          reviewBatchNote.setText(t('settings.reviewBatch.invalid'))
          reviewBatchNote.removeClass('bz-hidden')
          text.setValue(String(plugin.settings.reviewBatchSize))
          return
        }
        reviewBatchNote.addClass('bz-hidden')
        plugin.settings.reviewBatchSize = size
        await plugin.saveSettings()
      })
  })

  // ── 概括页 ──
  const home = settingsGroup(folds, 'home', t('settings.section.home'), {
    icon: 'layout-dashboard',
    summary: homeGroupSummary(plugin),
    count: HOME_MODULE_IDS.length,
  })
  const addModuleToggle = (id: HomeModuleId, label: string): void => {
    new Setting(home)
      .setName(label)
      .addToggle((toggle) => {
        toggle
          .setValue(!isHomeModuleHidden(plugin.settings.homeHidden, id))
          .onChange(async (value) => {
            plugin.settings.homeHidden = setHomeModuleHidden(
              plugin.settings.homeHidden,
              id,
              !value,
            )
            await plugin.saveSettings()
            // 只标脏，不重绘设置页：折叠状态、滚动位置都保住；
            // 切回概括页时 go() 见到 dirty 会重绘
            plugin.markPaneDirty('home')
            refreshSummaries(container, plugin)
          })
      })
  }
  const actionLabels: Record<(typeof HOME_ACTION_MODULE_IDS)[number], string> = {
    import: t('home.action.import'),
    screenshot: t('home.action.screenshot'),
    manual: t('home.action.manual'),
    ask: t('home.action.ask'),
  }
  home.createDiv({ cls: 'bz-set-cap', text: t('settings.home.cap.actions') })
  for (const id of HOME_ACTION_MODULE_IDS) addModuleToggle(id, actionLabels[id])

  const kpiLabels: Record<(typeof HOME_KPI_MODULE_IDS)[number], string> = {
    income: t('settings.home.module.income'),
    balance: t('settings.home.module.balance'),
    avg: t('settings.home.module.avg'),
  }
  home.createDiv({ cls: 'bz-set-cap', text: t('settings.home.cap.kpis') })
  for (const id of HOME_KPI_MODULE_IDS) addModuleToggle(id, kpiLabels[id])

  // ── 账单信箱 ──
  const inbox = settingsGroup(folds, 'inbox', t('settings.section.inbox'), {
    icon: 'inbox',
    summary: onOff(plugin.settings.inboxEnabled),
  })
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
  const license = settingsGroup(folds, 'lic', t('settings.section.license'), {
    icon: 'key-round',
    summary: licenseTierText(),
  })
  renderLicense(license, plugin, container)

  // ── 数据 ──
  const data = settingsGroup(folds, 'data', t('settings.section.data'), {
    icon: 'database',
    summary: plugin.settings.dataRoot || 'bz-bill',
  })
  folderSetting(
    container,
    plugin,
    new Setting(data).setName(t('settings.data.dir.name')).setDesc(folderLabel(plugin.settings.dataRoot || 'bz-bill')),
    plugin.settings.dataRoot,
    async (dir) => {
      const to = dir || 'bz-bill'
      const ok = await confirmAction(plugin.app, {
        title: t('settings.data.dir.confirmTitle'),
        body: t('settings.data.dir.confirmBody', { from: plugin.settings.dataRoot, to }),
        confirmLabel: t('settings.data.dir.btn'),
        danger: true,
        icon: 'folder',
      })
      if (!ok) return
      const moved = await plugin.changeDataRoot(to)
      new Notice(moved.message)
    },
  )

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
        const input = createEl('input')
        input.type = 'file'
        input.accept = '.zip'
        input.addEventListener('change', () => {
          const file = input.files?.[0]
          if (file === undefined) return
          void (async () => {
            try {
              const bytes = new Uint8Array(await file.arrayBuffer())
              const info = await plugin.backupStore.inspect(bytes)
              if (info === null) {
                new Notice(t('settings.data.restore.fail', { reason: t('err.io.notBackup') }))
                return
              }
              if (info.version !== BACKUP_SCHEMA_VERSION) {
                new Notice(
                  t('settings.data.restore.fail', {
                    reason: t('err.io.backupVersion', {
                      version: info.version,
                      current: BACKUP_SCHEMA_VERSION,
                    }),
                  }),
                )
                return
              }
              const ok = await confirmAction(plugin.app, {
                title: t('confirm.restore.title'),
                body: t('settings.data.restore.confirm', {
                  summary: t('settings.data.restore.summary', {
                    at: backupTimeText(info.createdAt),
                    files: info.files,
                  }),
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
      button.buttonEl.addClass('mod-warning')
      button
        .setButtonText(t('settings.data.clear.btn'))
        .onClick(async () => {
          const entries = await plugin.repo.listEntries()
          const batches = await plugin.repo.listBatches()
          // 批次还在、账目为 0（整批解析失败或导入后没提交审核）也要允许清，
          // 否则「最近导入」里那几条永远删不掉
          if (entries.length === 0 && batches.length === 0) return
          const ok = await confirmAction(plugin.app, {
            title: t('confirm.clear.title'),
            body: t('settings.data.clear.confirm', { n: entries.length, b: batches.length }),
            confirmLabel: t('confirm.clear.ok'),
            danger: true,
            icon: 'trash',
            requireText: plugin.manifest.id,
            requireHint: t('settings.data.clear.inputHint', { word: plugin.manifest.id }),
          })
          if (!ok) return
          // 整批清：只删 entries 会留下导入历史、原始账单与待审数据；
          // 附件原图、AI 缓存、对话记录由连带清理一并收掉
          const cleared = await plugin.clearAllData()
          plugin.pendingImports = []
          const cached = await plugin.persistImport()
          if (!cached) new Notice(t('settings.data.clear.pendingWarn'))
          const auxFailed =
            cleared.aux !== undefined && !Object.values(cleared.aux).every(Boolean)
          if (auxFailed) new Notice(t('settings.data.clear.auxWarn'))
          new Notice(t('settings.data.clear.done', { n: cleared.entries }))
          renderSettings(container, plugin)
        })
    })

  // ── 分类规则 / 分类 / 付款方式 ──
  // 这三组与「我的来源」统一：组头都是「启用 x / 共 y」，行控件顺序都是
  // 开关 → 改名 / 编辑 → 删除，空态都用 .bz-set-note。
  const rules = settingsGroup(folds, 'rules', t('settings.section.rules'), {
    icon: 'filter',
    count: 0,
  })
  void renderRules(rules, container, plugin).then(({ enabled, total }) => {
    setGroupSummary(page, 'rules', enabledOfText(enabled, total))
    const num = page.querySelector<HTMLElement>('#bz-set-rules .bzs-foldnum')
    if (num) num.textContent = String(total)
  })

  const categories = settingsGroup(folds, 'categories', t('settings.section.categories'), {
    icon: 'tags',
    count: 0,
  })
  void renderCategories(categories, container, plugin).then(({ enabled, total }) => {
    setGroupSummary(page, 'categories', enabledOfText(enabled, total))
    const num = page.querySelector<HTMLElement>('#bz-set-categories .bzs-foldnum')
    if (num) num.textContent = String(total)
  })

  const payment = settingsGroup(folds, 'payment', t('settings.section.paymentMethods'), {
    icon: 'credit-card',
    summary: enabledOfText(
      plugin.settings.paymentMethods.filter((method) => method.enabled).length,
      plugin.settings.paymentMethods.length,
    ),
    count: plugin.settings.paymentMethods.length,
  })
  renderPaymentMethods(payment, plugin, () => renderSettings(container, plugin))

  // ── 我的来源 ──
  const sources = settingsGroup(folds, 'sources', t('src.listTitle'), {
    icon: 'rss',
    summary: enabledOfText(
      plugin.settings.customSources.filter((source) => source.enabled).length,
      plugin.settings.customSources.length,
    ),
    count: plugin.settings.customSources.length,
  })
  renderSourceList(sources, plugin, () => renderSettings(container, plugin))

  refreshGroupCounts(page)

  /* 折叠只绑一次：容器会被反复 renderSettings，重复绑会让一次点击走两遍 */
  if (!foldBound.has(container)) {
    foldBound.add(container)
    container.addEventListener('click', (event) => {
      const head = (event.target as HTMLElement | null)?.closest<HTMLElement>('.bzs-foldhead')
      if (!head || !container.contains(head)) return
      toggleFoldHead(head)
    })
    container.addEventListener('keydown', (event) => {
      const head = (event.target as HTMLElement | null)?.closest<HTMLElement>('.bzs-foldhead')
      if (!head || !container.contains(head)) return
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      toggleFoldHead(head)
    })
    /* 不触发整页重绘的设置（账单信箱开关等）也要让组头摘要跟上 */
    container.addEventListener('change', () => {
      window.setTimeout(() => refreshSummaries(container, plugin), 0)
    })
  }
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
            .setPlaceholder(API_ENDPOINT_PLACEHOLDER)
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
      .setClass('bz-set-model')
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

    /* 最大输出 token 不再给用户调：按服务商 / 模型取官方最大档即可。
       旧的 aiMaxTokensOverrides 兼容读取仍留在 resolveMaxTokens 里，不删数据。 */

    new Setting(body)
      .setName(t('settings.ai.cache.clear.name'))
      .setDesc(t('settings.ai.cache.clear.desc'))
      .addButton((button) => {
        button.setButtonText(t('settings.ai.cache.clear.btn'))
        button.onClick(async () => {
          button.setDisabled(true)
          try {
            const ok = await plugin.clearAiCache()
            new Notice(ok ? t('settings.ai.cache.clear.done') : t('settings.ai.cache.clear.fail'))
          } finally {
            button.setDisabled(false)
          }
        })
      })

    /* 思考档位也不给用户调：各服务商的默认值已够用。
       旧的 aiThinkingOverrides 兼容读取仍留在 providers 里，不删数据。 */

    // 「共享 bz Reader」开关只从界面隐藏：默认关闭，借用逻辑保留，
    // 老配置里已经打开的人不受影响；以后要放回来就在这一处补一行 Setting。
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
    /* 在线数据可能比面板晚一步到：群号变了就只改那一处数字，不整页重绘 */
    const before = currentQqGroupNumber()
    void refreshChangelog().then((updated) => {
      if (!updated) return
      const after = currentQqGroupNumber()
      if (after === before) return
      for (const el of this.contentEl.findAll('.bz-about-num')) el.setText(after)
    })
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
  const batches = orderedBatches(await plugin.repo.listBatches())
  if (!host.isConnected) return
  if (batches.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.empty') })
    return
  }

  host.createDiv({ cls: 'bz-set-note', text: t('settings.batches.hint') })

  // 各批次的入库条数：只读一遍账本再按 batchId 分组。
  // 旧实现每批都 listEntries({ batchId })，多批就是多次全库扫描。
  const entries = await plugin.repo.listEntries()
  if (!host.isConnected) return
  const countByBatch = new Map<string, number>()
  for (const entry of entries) {
    countByBatch.set(entry.batchId, (countByBatch.get(entry.batchId) ?? 0) + 1)
  }

  for (const batch of batches) {
    if (!host.isConnected) return
    const stored = countByBatch.get(batch.id) ?? 0
    const row = new Setting(host)
    row.setName(batch.fileName)
    row.setDesc(
      t('settings.batches.meta', {
        time: batch.createdAt.slice(0, 16).replace('T', ' '),
        parsed: batch.stats.parsed,
        stored,
      }),
    )

    if (stored > 0) {
      row.addButton((btn) => {
        btn.buttonEl.addClass('mod-warning')
        btn
          .setButtonText(t('settings.batches.undo'))
          .onClick(async () => {
            const ok = await confirmAction(plugin.app, {
              title: t('confirm.undoBatch.title'),
              body: t('settings.batches.undoConfirm', { file: batch.fileName, n: stored }),
              confirmLabel: t('confirm.undoBatch.ok'),
              danger: true,
              icon: 'refresh',
            })
            if (!ok) return
            // 撤销整批：entries、原始行、待审 txn、批次记录、变更记录一起清掉。
            // 只删 entries 会把整份账单原文留在数据目录里，审核页也会留一批
            // 没有来源的待审数据。
            await plugin.repo.removeBatch(batch.id)
            await plugin.removePendingImport(batch.id)
            new Notice(t('settings.batches.undone', { n: stored }))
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
  const entriesByAccount = new Map<string, typeof entries>()
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.fromAccountId, (counts.get(entry.fromAccountId) ?? 0) + 1)
    const group = entriesByAccount.get(entry.fromAccountId)
    if (group === undefined) entriesByAccount.set(entry.fromAccountId, [entry])
    else group.push(entry)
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

    const balance = computeAccountBalance(entriesByAccount.get(account.id) ?? [], account)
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
              cur: currencyUnit(),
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
  if (action === 'keep') return t('settings.rules.action.keep')
  if (action === 'rename_merchant') return t('settings.rules.action.rename')
  return t('settings.rules.action.categorize')
}

/** 分类下拉的平铺选项：一级 + 缩进的二级 */
function flatCategoryOptions(plugin: BzBillPlugin): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  const visible = plugin.allCategories().filter((category) => !category.hidden)
  for (const top of visible.filter((category) => category.parentId === undefined)) {
    out.push({ value: top.id, label: top.name })
    for (const child of visible.filter((category) => category.parentId === top.id)) {
      out.push({ value: child.id, label: `  ${child.name}` })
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
  const codeSetting = new Setting(card)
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

  /* 注销（2026-11-30 与 Reader 对齐）：换码 / 退货 / 转手都要先把旧码清掉，
     否则用户只能去手改 data.json。危险动作，先问一次；焦点落在取消上。 */
  if (state.code) {
    codeSetting.addButton((btn) => {
      btn.setButtonText(t('settings.license.clear'))
      btn.onClick(async () => {
        const ok = await confirmAction(plugin.app, {
          icon: 'alert',
          danger: true,
          title: t('settings.license.clearTitle'),
          body: t('settings.license.clearBody'),
          confirmLabel: t('settings.license.clear'),
        })
        if (!ok) return
        clearLicense()
        new Notice(t('notice.license.cleared'))
        renderSettings(rerender, plugin)
      })
    })
  }

  /* 与 Reader 的授权组对齐：没激活的人在这张卡里就能看见「高级版」值多少、
     去哪买。没有这一行时，用户只看得到激活码输入框，不知道自己缺什么、
     也不知道去哪买——功能弹窗与商店入口都藏在被拦下的操作里。 */
  if (!isPaid()) {
    new Setting(card)
      .setName(t('settings.license.pro.name'))
      .setDesc(t('settings.license.pro.desc'))
      .addButton((btn) => {
        btn.setButtonText(t('settings.license.compare'))
        btn.onClick(() => openUnlock(plugin.app))
      })
      .addButton((btn) => {
        btn.setButtonText(t('plan.buy'))
        btn.setCta()
        btn.onClick(() => openExternalUrl(purchaseUrl()))
      })
  }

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
 *
 * 行列与分类 / 付款方式 / 我的来源统一：开关 → 编辑（改分类下拉）→ 删除。
 */
async function renderRules(
  host: HTMLElement,
  container: HTMLElement,
  plugin: BzBillPlugin,
): Promise<{ enabled: number; total: number }> {
  const rules = (await plugin.repo.listRules()).sort((a, b) => b.priority - a.priority)
  const stats = { enabled: rules.filter((rule) => rule.enabled).length, total: rules.length }
  if (!host.isConnected) return stats

  if (rules.length === 0) {
    host.createDiv({
      cls: 'bz-set-note',
      text: t('settings.rules.empty'),
    })
    return stats
  }

  const options = flatCategoryOptions(plugin)
  for (const rule of rules) {
    if (!host.isConnected) return stats
    const row = new Setting(host)
    row.setName(ruleScopeText(rule))

    const categoryName = plugin.categoryById(rule.categoryId)?.name
    row.setDesc(
      `${ruleActionLabel(rule.action)}${categoryName === undefined ? '' : ` → ${categoryName}`}` +
        (rule.enabled ? '' : ` · ${t('settings.list.disabled')}`),
    )

    row.addToggle((toggle) => {
      toggle.setValue(rule.enabled).onChange(async (value) => {
        await plugin.repo.putRule({ ...rule, enabled: value })
        renderSettings(container, plugin)
      })
    })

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
          renderSettings(container, plugin)
        })
      })
    }

    row.addButton((btn) => {
      btn.setButtonText(t('common.delete'))
      btn.setClass('mod-warning')
      btn.onClick(async () => {
        const ok = await confirmAction(plugin.app, {
          title: t('confirm.ruleDelete.title'),
          body: t('settings.rules.deleteConfirm', { scope: ruleScopeText(rule) }),
          confirmLabel: t('common.delete'),
          danger: true,
          icon: 'trash',
        })
        if (!ok) return
        await plugin.repo.deleteRule(rule.id)
        renderSettings(container, plugin)
      })
    })
  }
  return stats
}

/** 设置页要列出全部自定义分类（含已停用的 hidden 项），失败时退回内存里的可见项 */
async function loadCustomCategories(plugin: BzBillPlugin): Promise<Category[]> {
  try {
    const stored = await plugin.repo.listCategories()
    return stored.filter((category) => !category.builtin)
  } catch {
    return plugin.allCategories().filter((category) => !category.builtin)
  }
}

function categoryKindText(category: Category): string {
  return t(
    category.kind === 'expense'
      ? 'settings.categories.kind.expense'
      : category.kind === 'income'
        ? 'settings.categories.kind.income'
        : 'settings.categories.kind.transfer',
  )
}

/**
 * 分类管理：内置只读，自建分类可新增、改名、停用 / 启用、删除。
 *
 * 停用写 `hidden: true`（可在本列表重新启用，选择器 / 记账表单不再出现）；
 * 删除是真删（连同它的二级分类），历史账目里的 categoryId 仍在，只是名字
 * 取不到了——与确认文案一致。
 */
async function renderCategories(
  host: HTMLElement,
  container: HTMLElement,
  plugin: BzBillPlugin,
): Promise<{ enabled: number; total: number }> {
  const custom = await loadCustomCategories(plugin)
  const stats = { enabled: custom.filter((category) => !category.hidden).length, total: custom.length }
  if (!host.isConnected) return stats

  if (custom.length === 0) {
    host.createDiv({ cls: 'bz-set-note', text: t('settings.categories.emptyCustom') })
  }

  // 重名检查覆盖内置分类、全部自建分类（含已停用）；改名时可保留自己的原名
  const allNames = [
    ...new Set([...plugin.allCategories().map((category) => category.name), ...custom.map((category) => category.name)]),
  ]

  for (const category of custom) {
    if (!host.isConnected) return stats
    const row = new Setting(host)
    row.setName(category.name)
    row.setDesc(
      `${t(
        category.parentId === undefined
          ? 'settings.categories.level.top'
          : 'settings.categories.level.sub',
      )} · ${categoryKindText(category)}${category.hidden ? ` · ${t('settings.list.disabled')}` : ''}`,
    )

    row.addToggle((toggle) => {
      toggle.setValue(!category.hidden).onChange((value) => {
        void (async () => {
          await plugin.repo.putCategories([{ ...category, hidden: !value }])
          await plugin.refreshCategories()
          renderSettings(container, plugin)
        })()
      })
    })

    row.addButton((btn) => {
      btn.setButtonText(t('settings.list.rename')).onClick(() => {
        new NamePromptModal(plugin.app, {
          title: t('settings.categories.renameTitle'),
          label: t('settings.categories.nameLabel'),
          hint: t('settings.categories.nameHint'),
          initial: category.name,
          placeholder: t('settings.categories.namePlaceholder'),
          saveLabel: t('common.save'),
          validate: (value) =>
            listNameProblem(
              checkListName(
                value,
                allNames.filter((name) => name !== category.name),
                MAX_LIST_NAME_LENGTH,
              ),
              t('settings.categories.subject'),
            ),
          onSave: (value) => {
            void (async () => {
              await plugin.repo.putCategories([{ ...category, name: value }])
              await plugin.refreshCategories()
              new Notice(t('settings.list.renamed', { name: value }))
              renderSettings(container, plugin)
            })()
          },
        }).open()
      })
    })

    row.addButton((btn) => {
      btn.setButtonText(t('common.delete'))
      btn.setClass('mod-warning')
      btn.onClick(async () => {
        const ok = await confirmAction(plugin.app, {
          title: t('settings.categories.deleteTitle'),
          body: t('settings.categories.deleteConfirm', { name: category.name }),
          confirmLabel: t('common.delete'),
          danger: true,
          icon: 'trash',
        })
        if (!ok) return
        const stored = await loadCustomCategories(plugin)
        // 连同它下面的二级分类一起删，避免留下没有父级的孤儿分类
        const ids = new Set<string>([category.id])
        let grew = true
        while (grew) {
          grew = false
          for (const item of stored) {
            if (item.parentId !== undefined && ids.has(item.parentId) && !ids.has(item.id)) {
              ids.add(item.id)
              grew = true
            }
          }
        }
        await plugin.repo.deleteCategories([...ids])
        await plugin.refreshCategories()
        new Notice(t('settings.list.deleted', { name: category.name }))
        renderSettings(container, plugin)
      })
    })
  }

  // 添加：组底按钮 + 小弹窗（与付款方式、来源一致）
  new Setting(host).addButton((btn) => {
    btn.setButtonText(t('settings.categories.addTitle'))
    btn.setCta()
    btn.onClick(() => {
      let parentId = ''
      new NamePromptModal(plugin.app, {
        title: t('settings.categories.addTitle'),
        label: t('settings.categories.nameLabel'),
        hint: t('settings.categories.nameHint'),
        placeholder: t('settings.categories.namePlaceholder'),
        saveLabel: t('common.add'),
        validate: (value) =>
          listNameProblem(
            checkListName(value, allNames, MAX_LIST_NAME_LENGTH),
            t('settings.categories.subject'),
          ),
        extra: (extraHost) => {
          const head = extraHost.createDiv({ cls: 'bz-field-head' })
          head.createSpan({ cls: 'bz-field-label', text: t('settings.categories.parentLabel') })
          const select = extraHost.createEl('select', { cls: 'bz-input' })
          const top = select.createEl('option', { text: t('settings.categories.asTop') })
          top.value = ''
          for (const topCategory of plugin
            .allCategories()
            .filter((item) => item.parentId === undefined && item.kind !== 'transfer')) {
            const option = select.createEl('option', { text: topCategory.name })
            option.value = topCategory.id
          }
          select.addEventListener('change', () => {
            parentId = select.value
          })
        },
        onSave: (value) => {
          void (async () => {
            const parent = plugin.categoryById(parentId)
            const category: Category = {
              id: `cat_user_${sha1Hex(`${value}\u0000${parentId}`).slice(0, 8)}`,
              name: value,
              kind: parent?.kind ?? 'expense',
              builtin: false,
              hidden: false,
              order: 100,
            }
            if (parentId !== '') category.parentId = parentId
            await plugin.repo.putCategories([category])
            await plugin.refreshCategories()
            new Notice(t('settings.list.added', { name: value }))
            renderSettings(container, plugin)
          })()
        },
      }).open()
    })
  })

  return stats
}

/** 规则作用域的可读文本；金额规则没有 value 字段 */
function ruleScopeText(rule: Rule): string {
  const scope = rule.scope
  if (scope.type === 'amount') {
    const min =
      scope.minCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.minCents / 100).toFixed(2), cur: currencyUnit() })
    const max =
      scope.maxCents === undefined
        ? ''
        : t('common.amountYuan', { amount: (scope.maxCents / 100).toFixed(2), cur: currencyUnit() })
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
