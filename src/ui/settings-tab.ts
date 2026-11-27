import { Notice, PluginSettingTab, Setting, type App } from 'obsidian'

import { BUILTIN_CATEGORIES } from '../core/classify/index'
import { buildClassifyPrompt } from '../core/ai/index'
import type BzBillPlugin from '../main'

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
}

export class BzBillSettingTab extends PluginSettingTab {
  private plugin: BzBillPlugin

  constructor(app: App, plugin: BzBillPlugin) {
    super(app, plugin)
    this.plugin = plugin
  }

  override display(): void {
    const { containerEl } = this
    containerEl.empty()
    containerEl.addClass('bz-settings')

    containerEl.createEl('h2', { text: 'bz bill 设置' })
    containerEl.createEl('p', {
      cls: 'bz-set-intro',
      text: '所有设置都落在本库里。AI 是可选项，关掉之后审核、账单、统计仍然完整可用。',
    })

    containerEl.createEl('h3', { text: '通用' })
    const general = containerEl.createDiv({ cls: 'bz-set-card' })

    new Setting(general)
      .setName('导出格式')
      .setDesc('在账单页点「导出」时生成的文件格式')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('markdown', 'Markdown（按月分文件）')
          .addOption('json', 'JSON（完整备份）')
          .addOption('csv', 'CSV（Excel 可打开）')
          .setValue(this.plugin.settings.defaultExportFormat)
          .onChange(async (value) => {
            this.plugin.settings.defaultExportFormat = value as BzBillSettings['defaultExportFormat']
            await this.plugin.saveSettings()
          })
      })

    new Setting(general)
      .setName('原始账单保留天数')
      .setDesc('导入时保存的原始行数据，超过这个天数可清理；已入库的账不受影响')
      .addText((text) => {
        text.inputEl.type = 'number'
        text.setValue(String(this.plugin.settings.keepRawDays)).onChange(async (value) => {
          const parsed = Number.parseInt(value, 10)
          if (Number.isFinite(parsed) && parsed >= 0) {
            this.plugin.settings.keepRawDays = parsed
            await this.plugin.saveSettings()
          }
        })
      })

    containerEl.createEl('h3', { text: 'AI 分类' })
    const ai = containerEl.createDiv({ cls: 'bz-set-card' })

    new Setting(ai)
      .setName('API 地址')
      .setDesc('OpenAI 兼容接口的服务根地址，不要带 /chat/completions。DeepSeek 填 https://api.deepseek.com')
      .addText((text) => {
        text
          .setPlaceholder('https://api.deepseek.com')
          .setValue(this.plugin.settings.aiEndpoint)
          .onChange(async (value) => {
            this.plugin.settings.aiEndpoint = value.trim()
            await this.plugin.saveSettings()
          })
      })

    new Setting(ai)
      .setName('API Key')
      .setDesc('只存在本插件的 data.json 里，不会上传到别处')
      .addText((text) => {
        text
          .setPlaceholder('sk-...')
          .setValue(this.plugin.settings.aiApiKey)
          .onChange(async (value) => {
            this.plugin.settings.aiApiKey = value.trim()
            await this.plugin.saveSettings()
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
          .setValue(this.plugin.settings.aiModel)
          .onChange(async (value) => {
            this.plugin.settings.aiModel = value.trim()
            await this.plugin.saveSettings()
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
            const port = this.plugin.chatPort()
            if (port === null) throw new Error('还没填 API Key')
            const { prompt } = buildClassifyPrompt(
              [{ merchantKey: '星巴克', merchant: '星巴克', flowType: 'expense' }],
              BUILTIN_CATEGORIES,
            )
            await port.chat({
              model: this.plugin.settings.aiModel,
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

    containerEl.createEl('h3', { text: '账单信箱' })
    const inbox = containerEl.createDiv({ cls: 'bz-set-card' })

    new Setting(inbox)
      .setName('启用自动导入')
      .setDesc('把支付宝/微信导出的 zip、App 导出的 csv、银行流水丢进下面的文件夹，写完后自动解析并移到「已导入」')
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.inboxEnabled).onChange(async (value) => {
          this.plugin.settings.inboxEnabled = value
          await this.plugin.saveSettings()
          this.plugin.restartInbox()
        })
      })

    new Setting(inbox)
      .setName('收件箱路径')
      .setDesc('库内相对路径，桌面与手机一致。留空使用 bz-bill-inbox')
      .addText((text) => {
        text
          .setPlaceholder('bz-bill-inbox')
          .setValue(this.plugin.settings.inboxDir)
          .onChange(async (value) => {
            this.plugin.settings.inboxDir = value.trim()
            await this.plugin.saveSettings()
            this.plugin.restartInbox()
          })
      })

    new Setting(inbox)
      .setName('导入后自动跑 AI 认商户')
      .setDesc('会消耗 token。不开的话，审核页仍可手动点「AI 认商户」')
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.inboxAutoAi).onChange(async (value) => {
          this.plugin.settings.inboxAutoAi = value
          await this.plugin.saveSettings()
        })
      })

    new Setting(inbox)
      .setName('立即扫描一次')
      .setDesc('处理收件箱里已经存在的文件（插件启动时也会自动扫）')
      .addButton((button) => {
        button.setButtonText('扫描').onClick(async () => {
          button.setDisabled(true)
          try {
            const count = await this.plugin.scanInboxNow()
            new Notice(count === 0 ? '收件箱里没有待导入的文件' : `已处理 ${count} 个文件`)
          } catch (error) {
            new Notice(`扫描失败：${error instanceof Error ? error.message : String(error)}`)
          } finally {
            button.setDisabled(false)
          }
        })
      })

    containerEl.createEl('h3', { text: '数据' })
    const data = containerEl.createDiv({ cls: 'bz-set-card' })

    new Setting(data).setName('数据目录').setDesc(this.plugin.storeDir())

    const danger = new Setting(data)
      .setName('清空全部账单')
      .setDesc('删除本插件保存的所有账目与索引，不可撤销')
      .addButton((button) => {
        button
          .setButtonText('清空')
          .setWarning()
          .onClick(async () => {
            const entries = await this.plugin.repo.listEntries()
            if (entries.length === 0) return
            const ok = window.confirm(
              `确定清空全部 ${entries.length} 笔账单？\n\n账目和去重索引都会被删除，之后重新导入同一份账单可以正常写回。此操作不可撤销。`,
            )
            if (!ok) return
            await this.plugin.repo.removeEntries(entries.map((entry) => entry.id))
            if (this.plugin.lastImport) {
              this.plugin.lastImport = null
              await this.plugin.persistImport()
            }
            new Notice(`已清空 ${entries.length} 笔`)
            this.display()
          })
      })
    danger.setClass('bz-set-danger')
  }
}
