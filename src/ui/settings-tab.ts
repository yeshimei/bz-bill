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

import { BUILTIN_CATEGORIES } from '../core/classify/index'
import { buildClassifyPrompt } from '../core/ai/index'
import { computeAccountBalance } from '../core/account/balance'
import { sha1Hex } from '../core/util/sha1'
import type { Category, Rule } from '../core/model/types'
import type BzBillPlugin from '../main'
import { AccountBalanceModal } from './account-balance-modal'
import { formatCents } from './format'
import { Pane, type ShellHost } from './pane'

export interface BzBillSettings {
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
}

export const DEFAULT_SETTINGS: BzBillSettings = {
  defaultExportFormat: 'markdown',
  keepRawDays: 90,
  aiEndpoint: 'https://api.deepseek.com',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  inboxEnabled: true,
  inboxDir: 'bz-bill-inbox',
  inboxAutoAi: false,
  attachmentDir: 'bz-bill-attachments',
}

export function renderSettings(container: HTMLElement, plugin: BzBillPlugin): void {
  container.empty()
  container.addClass('bz-settings')

  container.createEl('h2', { text: '设置' })
  container.createEl('p', {
    cls: 'bz-set-intro',
    text: '所有设置都落在本库里。AI 是可选项，关掉之后审核、账单、统计仍然完整可用。',
  })

  container.createEl('h3', { text: '通用' })
  const general = container.createDiv({ cls: 'bz-set-card' })

  new Setting(general)
    .setName('导出格式')
    .setDesc('在账单页点「导出」时生成的文件格式')
    .addDropdown((dropdown) => {
      dropdown
        .addOption('markdown', 'Markdown（按月分文件）')
        .addOption('json', 'JSON（完整备份）')
        .addOption('csv', 'CSV（Excel 可打开）')
        .setValue(plugin.settings.defaultExportFormat)
        .onChange(async (value) => {
          plugin.settings.defaultExportFormat = value as BzBillSettings['defaultExportFormat']
          await plugin.saveSettings()
        })
    })

  new Setting(general)
    .setName('原始账单保留天数')
    .setDesc('超过这个天数的原始行会在启动时自动清理；已入库的账不受影响，待审批次不清理')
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
    .setName('票据附件目录')
    .setDesc('截图 / 收据原图保存在库内这个文件夹；账单详情页直接显示。留空用 bz-bill-attachments')
    .addText((text) => {
      text
        .setPlaceholder('bz-bill-attachments')
        .setValue(plugin.settings.attachmentDir)
        .onChange(async (value) => {
          plugin.settings.attachmentDir = value.trim() || 'bz-bill-attachments'
          await plugin.saveSettings()
        })
    })

  container.createEl('h3', { text: 'AI 分类' })
  const ai = container.createDiv({ cls: 'bz-set-card' })

  container.createEl('p', {
    cls: 'bz-set-note',
    text:
      'AI 全程可选。开启后：截图识别会把整张图片发给所填的服务商；AI 分类只发商户名、金额和收支方向；' +
      'AI 对话只发统计摘要（含商户名、分类、合计数），不发逐笔原文、备注和标签。API Key 只存在本插件的 data.json。',
  })

  new Setting(ai)
    .setName('API 地址')
    .setDesc('OpenAI 兼容接口的服务根地址，不要带 /chat/completions。DeepSeek 填 https://api.deepseek.com')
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
    .setName('API Key')
    .setDesc('只存在本插件的 data.json 里，不会上传到别处')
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
    .setName('模型')
    .setDesc(
      '认商户、读截图、回答账本问题都用这一个模型。DeepSeek 填 deepseek-chat（需要该模型支持图片输入）。',
    )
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
    .setName('测试连接')
    .setDesc('发一个最小的分类请求，确认地址与密钥都通')
    .addButton((button) => {
      button.setButtonText('测试').onClick(async () => {
        button.setDisabled(true)
        button.setButtonText('测试中…')
        try {
          const port = plugin.chatPort()
          if (port === null) throw new Error('还没填 API Key')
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
          new Notice('连接正常')
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          new Notice(`连接失败：${message}`)
        } finally {
          button.setDisabled(false)
          button.setButtonText('测试')
        }
      })
    })

  container.createEl('h3', { text: '账单信箱' })
  const inbox = container.createDiv({ cls: 'bz-set-card' })

  new Setting(inbox)
    .setName('启用自动导入')
    .setDesc('把支付宝/微信导出的 zip、App 导出的 csv、银行流水丢进下面的文件夹，写完后自动解析并移到「已导入」')
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxEnabled).onChange(async (value) => {
        plugin.settings.inboxEnabled = value
        await plugin.saveSettings()
        plugin.restartInbox()
      })
    })

  new Setting(inbox)
    .setName('收件箱路径')
    .setDesc('库内相对路径，桌面与手机一致。留空使用 bz-bill-inbox')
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
    .setName('导入后自动跑 AI 认商户')
    .setDesc('会消耗 token。不开的话，审核页仍可手动点「AI 认商户」')
    .addToggle((toggle) => {
      toggle.setValue(plugin.settings.inboxAutoAi).onChange(async (value) => {
        plugin.settings.inboxAutoAi = value
        await plugin.saveSettings()
      })
    })

  new Setting(inbox)
    .setName('立即扫描一次')
    .setDesc('处理收件箱里已经存在的文件（插件启动时也会自动扫）')
    .addButton((button) => {
      button.setButtonText('扫描').onClick(async () => {
        button.setDisabled(true)
        try {
          const count = await plugin.scanInboxNow()
          new Notice(count === 0 ? '收件箱里没有待导入的文件' : `已处理 ${count} 个文件`)
        } catch (error) {
          new Notice(`扫描失败：${error instanceof Error ? error.message : String(error)}`)
        } finally {
          button.setDisabled(false)
        }
      })
    })

  container.createEl('h3', { text: '分类规则' })
  const rulesBox = container.createDiv({ cls: 'bz-set-card' })
  container.createEl('p', {
    cls: 'bz-set-note',
    text: '审核时勾「记住这个商户」会写一条规则。这里能改分类、停用或删掉——记错一次不该永久错下去。',
  })
  void renderRules(rulesBox, container, plugin)

  container.createEl('h3', { text: '分类' })
  const catsBox = container.createDiv({ cls: 'bz-set-card' })
  container.createEl('p', {
    cls: 'bz-set-note',
    text: '内置分类不能删；自定义分类会出现在审核页和详情页的下拉里。删掉的分类只是隐藏，历史账目不受影响。',
  })
  void renderCategories(catsBox, container, plugin)

  container.createEl('h3', { text: '数据' })
  const data = container.createDiv({ cls: 'bz-set-card' })

  new Setting(data).setName('数据目录').setDesc(plugin.storeDir())

  new Setting(data)
    .setName('备份账本')
    .setDesc('把账本打包成 zip 放进库内 bz-bill-backup/，可随 vault 同步或自己留存')
    .addButton((btn) => {
      btn.setButtonText('立即备份').onClick(async () => {
        btn.setDisabled(true)
        try {
          const result = await plugin.backupNow()
          new Notice(`已备份到 ${result.path}（${(result.bytes / 1024).toFixed(1)} KB）`)
        } catch (error) {
          new Notice(`备份失败：${error instanceof Error ? error.message : String(error)}`)
        } finally {
          btn.setDisabled(false)
        }
      })
    })

  new Setting(data)
    .setName('从备份恢复')
    .setDesc('会覆盖当前账本；建议先点上面的「立即备份」')
    .addButton((btn) => {
      btn.setButtonText('选择备份').onClick(() => {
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
              if (
                !window.confirm(
                  `恢复 ${createdAt ?? '未知时间'} 的备份？\n\n当前账本会被覆盖，建议先备份一次。`,
                )
              ) {
                return
              }
              const result = await plugin.restoreBackup(bytes)
              const cleared =
                result.removed > 0 ? `，清掉 ${result.removed} 个备份里没有的旧文件` : ''
              new Notice(`已恢复 ${result.files} 个文件${cleared}`)
              renderSettings(container, plugin)
            } catch (error) {
              new Notice(`恢复失败：${error instanceof Error ? error.message : String(error)}`)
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
    .setName('清空全部账单')
    .setDesc('删除本插件保存的所有账目与索引，不可撤销。想留底稿就先在账单页导出一次')
    .addButton((button) => {
      button
        .setButtonText('清空')
        .setWarning()
        .onClick(async () => {
          const entries = await plugin.repo.listEntries()
          if (entries.length === 0) return
          const ok = window.confirm(
            `确定清空全部 ${entries.length} 笔账单？\n\n账目和去重索引都会被删除，之后重新导入同一份账单可以正常写回。此操作不可撤销。`,
          )
          if (!ok) return
          await plugin.repo.removeEntries(entries.map((entry) => entry.id))
          if (plugin.lastImport) {
            plugin.lastImport = null
            await plugin.persistImport()
          }
          new Notice(`已清空 ${entries.length} 笔`)
          renderSettings(container, plugin)
        })
    })
  danger.setClass('bz-set-danger')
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
    host.createDiv({ cls: 'bz-set-note', text: '还没有导入记录。导入过的每一批都会出现在这里。' })
    return
  }

  host.createDiv({ cls: 'bz-set-note', text: '最近 8 次导入。撤销只删这一批写入的账目，不影响其它批次。' })

  for (const batch of batches) {
    if (!host.isConnected) return
    const entries = await plugin.repo.listEntries({ batchId: batch.id })
    const row = new Setting(host)
    row.setName(batch.fileName)
    row.setDesc(
      `${batch.createdAt.slice(0, 16).replace('T', ' ')} · 解析 ${batch.stats.parsed} 笔 · 已入库 ${entries.length} 笔`,
    )

    if (entries.length > 0) {
      row.addButton((btn) => {
        btn
          .setButtonText('撤销本批')
          .setWarning()
          .onClick(async () => {
            const ok = window.confirm(
              `撤销「${batch.fileName}」写入的 ${entries.length} 笔？\n\n` +
                '只删这一批，其它批次不动。之后重新导入同一份账单可以正常写回。',
            )
            if (!ok) return
            // 撤销整批：entries、原始行、待审 txn、批次记录、变更记录一起清掉。
            // 只删 entries 会把整份账单原文留在插件目录里，审核页也会留一批
            // 没有来源的待审数据。
            await plugin.repo.removeBatch(batch.id)
            await plugin.removePendingImport(batch.id)
            new Notice(`已撤销 ${entries.length} 笔，原始账单与变更记录一并清掉`)
            await plugin.refreshViews()
            renderSettings(page, plugin)
          })
      })
    }
  }
}

const ACCOUNT_KIND_LABEL: Record<string, string> = {
  wallet: '钱包',
  credit: '信用',
  debit: '储蓄卡',
  invest: '理财',
  cash: '现金',
  external: '未识别',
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
    host.createDiv({ cls: 'bz-set-note', text: '导入带「支付方式」列的账单后，这里会列出自动归档的账户。' })
    return
  }

  const entries = await plugin.repo.listEntries()
  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.fromAccountId, (counts.get(entry.fromAccountId) ?? 0) + 1)
  }

  host.createDiv({
    cls: 'bz-set-note',
    text: '按支付方式自动归档。填一次某个日期的实际余额，之后按流水推算；对不上说明中间漏了账。',
  })

  for (const account of accounts) {
    if (!host.isConnected) return
    const row = host.createDiv({ cls: 'bz-account-row' })
    const main = row.createDiv({ cls: 'bz-account-main' })
    main.createSpan({ cls: 'bz-account-name', text: account.name })

    const balance = computeAccountBalance(entries, account)
    const meta = `${ACCOUNT_KIND_LABEL[account.kind] ?? account.kind} · ${counts.get(account.id) ?? 0} 笔`
    main.createSpan({
      cls: 'bz-account-meta',
      text:
        balance === null
          ? meta
          : `${meta} · 推算 ${formatCents(balance.currentCents)} 元（自 ${account.balanceAsOf ?? ''}）`,
    })

    const buttonEl = row.createEl('button', {
      cls: 'bz-btn bz-btn-sm bz-btn-quiet',
      text: account.balanceAsOf === undefined ? '对账' : '重新对账',
    })
    buttonEl.type = 'button'
    buttonEl.addEventListener('click', () => {
      new AccountBalanceModal(plugin.app, plugin, account, () => renderSettings(page, plugin)).open()
    })
  }
}

/** 规则动作的中文名 */
function ruleActionLabel(action: Rule['action']): string {
  if (action === 'drop') return '删除'
  if (action === 'mark_transfer') return '记为转账'
  return '分类'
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
      text: '还没有规则。审核页给商户选分类时，勾上「记住这个商户」就会生成一条。',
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
        (rule.enabled ? '' : ' · 已停用'),
    )

    if (rule.action === 'categorize') {
      row.addDropdown((dropdown) => {
        dropdown.addOption('', '（不改分类）')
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
        .setButtonText('删除')
        .setWarning()
        .onClick(async () => {
          if (!window.confirm(`删除规则「${ruleScopeText(rule)}」？之后这个商户会重新按词典/AI 分类。`)) {
            return
          }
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
    text: `内置 ${all.length - custom.length} 个，自定义 ${custom.length} 个。`,
  })

  for (const category of custom) {
    if (!host.isConnected) return
    const row = new Setting(host)
    row.setName(category.name)
    row.setDesc(
      `${category.parentId === undefined ? '一级' : '二级'} · ${
        category.kind === 'expense' ? '支出' : category.kind === 'income' ? '收入' : '转账'
      }`,
    )
    row.addButton((btn) => {
      btn
        .setButtonText('删除')
        .setWarning()
        .onClick(async () => {
          if (!window.confirm(`隐藏分类「${category.name}」？历史账目仍保留这个分类。`)) return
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
    placeholder: '新分类名称，例如 育儿',
  })

  const parentSelect = form.createEl('select', { cls: 'bz-input' })
  const topOption = parentSelect.createEl('option', { text: '作为一级分类' })
  topOption.value = ''
  for (const top of all.filter(
    (category) => category.parentId === undefined && category.kind !== 'transfer',
  )) {
    const option = parentSelect.createEl('option', { text: top.name })
    option.value = top.id
  }

  const add = form.createEl('button', { cls: 'bz-btn bz-btn-ink', text: '添加' })
  add.type = 'button'
  add.addEventListener('click', () => {
    const name = nameInput.value.trim()
    if (name === '') {
      new Notice('先写一个分类名')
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
    const min = scope.minCents === undefined ? '' : `${(scope.minCents / 100).toFixed(2)} 元`
    const max = scope.maxCents === undefined ? '' : `${(scope.maxCents / 100).toFixed(2)} 元`
    return `金额 ${min} ~ ${max}`
  }
  const type = scope.type === 'merchant' ? '商户' : scope.type === 'keyword' ? '关键词' : '正则'
  return `${type}：${scope.value}`
}
