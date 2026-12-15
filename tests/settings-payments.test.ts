// @vitest-environment jsdom
import './helpers/dom-setup'

import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeBtn = {
  text: string
  click: () => void
}

type FakeToggle = {
  value: boolean
  change: (value: boolean) => void
}

type Row = {
  name?: string
  desc?: string
  toggle?: FakeToggle
  buttons: FakeBtn[]
}

const rows: Row[] = []
const notices: string[] = []
const prompts: Array<{
  title: string
  validate: (value: string) => string | null
  onSave: (value: string) => void
}> = []

vi.mock('obsidian', () => ({
  Setting: class {
    settingEl = document.createElement('div')
    row: Row
    constructor(parent: HTMLElement) {
      parent.appendChild(this.settingEl)
      this.row = { buttons: [] }
      rows.push(this.row)
    }
    setName(name: string): this {
      this.row.name = name
      return this
    }
    setDesc(desc: string): this {
      this.row.desc = desc
      return this
    }
    addToggle(cb: (t: FakeToggle) => void): this {
      const toggle: FakeToggle = {
        value: false,
        change(value: boolean) {
          this.value = value
          handler?.(value)
        },
      }
      let handler: ((value: boolean) => void) | undefined
      const handle = {
        value: false,
        setValue(v: boolean) {
          toggle.value = v
          handle.value = v
          return handle
        },
        onChange(fn: (v: boolean) => void) {
          handler = fn
          return handle
        },
      }
      this.row.toggle = toggle
      cb(handle as never)
      return this
    }
    addButton(cb: (b: unknown) => void): this {
      const btn = {
        text: '',
        setButtonText(text: string) {
          this.text = text
          btn.text = text
          return this
        },
        setClass: () => btn,
        setCta: () => btn,
        onClick(fn: () => void) {
          btn.click = fn
          return this
        },
        click: (() => {}) as () => void,
      }
      this.row.buttons.push(btn as FakeBtn)
      cb(btn)
      return this
    }
  },
  Notice: class {
    constructor(message: string) {
      notices.push(message)
    }
  },
  Modal: class {
    app: unknown
    modalEl = document.createElement('div')
    contentEl = document.createElement('div')
    constructor(app: unknown) {
      this.app = app
    }
    open(): void {}
    close(): void {}
  },
}))

vi.mock('../src/ui/name-prompt-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/name-prompt-modal')>()
  return {
    ...actual,
    NamePromptModal: class {
      constructor(_app: unknown, spec: (typeof prompts)[number]) {
        prompts.push(spec)
      }
      open(): void {}
    },
  }
})

const { confirmAction } = vi.hoisted(() => ({ confirmAction: vi.fn(async () => true) }))
vi.mock('../src/ui/confirm-modal', () => ({ confirmAction }))

import { normalizeSettings } from '../src/ui/settings-schema'
import { renderPaymentMethods } from '../src/ui/settings-payments'

function harness() {
  const plugin = {
    app: {},
    settings: normalizeSettings({}),
    saveSettings: vi.fn(async () => undefined),
  }
  const container = document.createElement('div')
  const rerender = vi.fn()
  renderPaymentMethods(container, plugin as never, rerender)
  return { plugin, container, rerender }
}

beforeEach(() => {
  document.body.innerHTML = ''
  rows.length = 0
  notices.length = 0
  prompts.length = 0
  confirmAction.mockReset()
  confirmAction.mockResolvedValue(true)
})

describe('设置 · 付款方式列表', () => {
  it('预置 6 条常用项，全部默认启用，行结构为 开关 → 改名 → 删除', () => {
    const { plugin, container } = harness()
    const methodRows = rows.filter((row) => row.desc !== undefined)
    expect(methodRows.map((row) => row.name)).toEqual(['现金', '银行卡', '信用卡', '支付宝', '微信', '花呗'])
    expect(methodRows.every((row) => row.desc === '预设' && row.toggle?.value === true)).toBe(true)
    expect(methodRows[0]?.buttons.map((b) => b.text)).toEqual(['改名', '删除'])
    expect(container.querySelector('.bz-set-note')?.textContent).toContain('付款方式')
    expect(plugin.settings.paymentMethods).toHaveLength(6)
  })

  it('添加：重名 / 空名 / 超长都行内拦住，合法名称加入列表并默认启用', async () => {
    const { plugin, rerender } = harness()
    rows[rows.length - 1]?.buttons[1]?.click()
    const prompt = prompts[0]!
    expect(prompt.validate('现金')).toContain('已经有')
    expect(prompt.validate('   ')).toContain('先写')
    expect(prompt.validate('啊'.repeat(21))).toContain('最多 20')
    expect(prompt.validate('饭卡')).toBeNull()

    prompt.onSave('饭卡')
    await Promise.resolve()
    await Promise.resolve()
    const added = plugin.settings.paymentMethods[6]
    expect(added).toEqual({ name: '饭卡', enabled: true, preset: false })
    expect(plugin.saveSettings).toHaveBeenCalled()
    expect(rerender).toHaveBeenCalled()
  })

  it('改名：自己的原名允许，改名后记住的「上次用的」跟着改', async () => {
    const { plugin } = harness()
    plugin.settings.lastPaymentMethod = '现金'
    rows[0]?.buttons[0]?.click()
    const prompt = prompts[0]!
    expect(prompt.validate('现金')).toBeNull()
    prompt.onSave('现钞')
    await Promise.resolve()
    await Promise.resolve()
    expect(plugin.settings.paymentMethods[0]?.name).toBe('现钞')
    expect(plugin.settings.lastPaymentMethod).toBe('现钞')
  })

  it('停用与删除：停用保留条目，删除要确认并清掉对应的记忆', async () => {
    const { plugin } = harness()
    plugin.settings.lastPaymentMethod = '现金'
    rows[0]?.toggle?.change(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(plugin.settings.paymentMethods[0]?.enabled).toBe(false)
    expect(plugin.settings.paymentMethods).toHaveLength(6)

    rows[0]?.buttons[1]?.click()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(confirmAction).toHaveBeenCalled()
    expect(plugin.settings.paymentMethods.some((m) => m.name === '现金')).toBe(false)
    expect(plugin.settings.lastPaymentMethod).toBe('')
  })

  it('恢复常用预设：补回被删掉的项，都在时只给提示不写配置', async () => {
    const { plugin } = harness()
    const restoreBtn = () => rows[rows.length - 1]?.buttons[0]
    // 先删一条再恢复
    plugin.settings.paymentMethods = plugin.settings.paymentMethods.filter((m) => m.name !== '微信')
    restoreBtn()?.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(plugin.settings.paymentMethods.map((m) => m.name)).toContain('微信')

    plugin.saveSettings.mockClear()
    restoreBtn()?.click()
    expect(plugin.saveSettings).not.toHaveBeenCalled()
    expect(notices.some((text) => text.includes('不用恢复'))).toBe(true)
  })
})
