import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SETTINGS,
  MAX_KEEP_RAW_DAYS,
  normalizeSettings,
  resolveKeepRawDays,
  type BzBillSettings,
} from '../src/ui/settings-schema'

/* ============================================================
 * 设置归一化（tests/settings-normalize.test.ts）
 *
 * data.json 是用户能手改的文件，也会被同步工具揉进半份旧值。
 * 以前 loadSettings 只做浅合并：少一个字段就是 undefined，设置页读到
 * `s.aiCustomProtocol.toUpperCase()` 直接白屏；目录写成 `C:\账单` 会让
 * 插件往库外写。这里钉住「坏值夹回默认、好值一个不动」。
 * ============================================================ */

const good: BzBillSettings = {
  ...DEFAULT_SETTINGS,
  language: 'en',
  defaultExportFormat: 'json',
  keepRawDays: 30,
  aiProvider: 'openai',
  aiApiKeys: { deepseek: 'sk-1' },
  aiCustomEndpoint: 'https://api.example.com/v1',
  aiCustomApiKey: 'sk-2',
  aiCustomProtocol: 'anthropic',
  inboxEnabled: false,
  homeHidden: ['import', 'avg'],
  licenseKey: 'BZB2.abc.def',
  licenseActivatedAt: 1700000000000,
}

describe('合法设置原样保留', () => {
  it('全字段合法时逐字段相等', () => {
    expect(normalizeSettings(good)).toEqual(good)
  })
})

describe('坏输入夹回默认', () => {
  it('null / 字符串 / 数组都当空设置', () => {
    for (const raw of [null, 'nope', 42, []]) {
      expect(normalizeSettings(raw)).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('缺字段时用默认值补齐，不产生 undefined', () => {
    const out = normalizeSettings({ language: 'zh' })
    expect(out.language).toBe('zh')
    expect(out.aiCustomProtocol).toBe(DEFAULT_SETTINGS.aiCustomProtocol)
  })

  it('枚举值不认识就回默认', () => {
    const out = normalizeSettings({ language: 'jp', defaultExportFormat: 'xlsx', aiCustomProtocol: 'grpc' })
    expect(out.language).toBe(DEFAULT_SETTINGS.language)
    expect(out.defaultExportFormat).toBe(DEFAULT_SETTINGS.defaultExportFormat)
    expect(out.aiCustomProtocol).toBe(DEFAULT_SETTINGS.aiCustomProtocol)
  })

  it('保留天数：非整数/字符串回默认，负数归 0，超上限夹到上限，0 = 永久保留', () => {
    expect(normalizeSettings({ keepRawDays: 1.5 }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: '30' }).keepRawDays).toBe(DEFAULT_SETTINGS.keepRawDays)
    expect(normalizeSettings({ keepRawDays: -1 }).keepRawDays).toBe(0)
    // 超上限夹到 3650，不静默回默认 90
    expect(normalizeSettings({ keepRawDays: 999999 }).keepRawDays).toBe(MAX_KEEP_RAW_DAYS)
    expect(normalizeSettings({ keepRawDays: 0 }).keepRawDays).toBe(0)
    expect(normalizeSettings({ keepRawDays: 30 }).keepRawDays).toBe(30)
  })

  it('数据容器：坏值回 bz-bill，合法值原样保留', () => {
    expect(normalizeSettings({}).dataRoot).toBe('bz-bill')
    expect(normalizeSettings({ dataRoot: '账单/数据' }).dataRoot).toBe('账单/数据')
    for (const bad of ['/', '../outside', '.hidden', 'C:\\账单', 'a//b']) {
      expect(normalizeSettings({ dataRoot: bad }).dataRoot).toBe('bz-bill')
    }
  })

  it('inboxDir / attachmentDir 死配置不再进结果：旧 data.json 里的值被丢掉', () => {
    const out = normalizeSettings({
      inboxDir: 'my-inbox',
      attachmentDir: 'my-attachments',
    }) as unknown as Record<string, unknown>
    expect('inboxDir' in out).toBe(false)
    expect('attachmentDir' in out).toBe(false)
  })

  it('布尔字段只认 true / false', () => {
    const out = normalizeSettings({ inboxEnabled: 'yes', aiShareReader: 0, inboxAutoAi: null })
    expect(out.inboxEnabled).toBe(DEFAULT_SETTINGS.inboxEnabled)
    expect(out.aiShareReader).toBe(DEFAULT_SETTINGS.aiShareReader)
    expect(out.inboxAutoAi).toBe(DEFAULT_SETTINGS.inboxAutoAi)
  })

  it('概括页隐藏项：缺字段默认全显示，只留认识的 id', () => {
    expect(normalizeSettings({}).homeHidden).toEqual([])
    expect(normalizeSettings({ homeHidden: 'import' }).homeHidden).toEqual([])
    expect(
      normalizeSettings({ homeHidden: ['avg', 'nope', 'import', 'avg', true] }).homeHidden,
    ).toEqual(['import', 'avg'])
  })

  it('键值表丢掉非字符串的项，不让脏值进请求头', () => {
    const out = normalizeSettings({
      aiApiKeys: { deepseek: 'sk-1', bad: 42, nil: null },
      aiModelOverrides: { deepseek: 'deepseek-chat', bad: {} },
      aiMaxTokensOverrides: { deepseek: 8192, bad: 'x', neg: -1, zero: 0 },
      aiThinkingOverrides: { deepseek: 'high', bad: 1 },
    })
    expect(out.aiApiKeys).toEqual({ deepseek: 'sk-1' })
    expect(out.aiModelOverrides).toEqual({ deepseek: 'deepseek-chat' })
    expect(out.aiMaxTokensOverrides).toEqual({ deepseek: 8192 })
    expect(out.aiThinkingOverrides).toEqual({ deepseek: 'high' })
  })

  it('激活码与时刻：只收字符串 / 有限数字', () => {
    const out = normalizeSettings({ licenseKey: 42, licenseActivatedAt: Number.NaN })
    expect(out.licenseKey).toBe('')
    expect(out.licenseActivatedAt).toBe(0)
    expect(normalizeSettings({ licenseKey: '  BZB2.x  ' }).licenseKey).toBe('BZB2.x')
  })

  it('停用标记只收对象，其余当没有', () => {
    expect(normalizeSettings({ revokedMark: 'x' }).revokedMark).toBeNull()
    expect(normalizeSettings({ revokedMark: { code: 'x' } }).revokedMark).toEqual({ code: 'x' })
  })

  it('日志已读版本：只收字符串，认不出的当没记过', () => {
    expect(normalizeSettings({ changelogSeenVersion: ' 0.0.3 ' }).changelogSeenVersion).toBe('0.0.3')
    expect(normalizeSettings({ changelogSeenVersion: 3 }).changelogSeenVersion).toBe('')
  })

  it('未知字段不进结果（不把远端脏字段带回来）', () => {
    const out = normalizeSettings({ ...good, evil: 'x' }) as unknown as Record<string, unknown>
    expect(out.evil).toBeUndefined()
  })
})

// ============================================================
// 版本划分新增的两个设置字段（rebase 后补）
// schema 是逐字段白名单：字段不在 normalizeSettings 里就会被静默丢掉，
// 规则配额的放行批次与发薪日都会永远回到默认值。
// ============================================================

describe('版本划分的字段不被归一化丢掉', () => {
  it('发薪日只收 1-31，坏值回 0', () => {
    expect(normalizeSettings({ payday: 10 }).payday).toBe(10)
    expect(normalizeSettings({ payday: 0 }).payday).toBe(0)
    for (const bad of [99, -1, 1.5, '10', null]) {
      expect(normalizeSettings({ payday: bad }).payday).toBe(0)
    }
  })

  it('规则放行批次只收字符串，不认识就回空串', () => {
    expect(normalizeSettings({ ruleOverflowBatchId: 'batch_b' }).ruleOverflowBatchId).toBe('batch_b')
    expect(normalizeSettings({ ruleOverflowBatchId: 42 }).ruleOverflowBatchId).toBe('')
  })

  it('两个字段都在 good 里，合法设置仍逐字段相等', () => {
    const full = { ...good, payday: 15, ruleOverflowBatchId: 'batch_x' }
    expect(normalizeSettings(full)).toEqual(full)
  })
})

// ============================================================
// 分批审核的每批条数（2026-12-01）
// 设置页给的是 50–200 的范围，但用户手改 data.json 能塞进任何数字；
// 夹边界而不是回默认，免得「我填了 30 怎么变回 100 了」。
// ============================================================

describe('每批审核条数', () => {
  it('默认 100', () => {
    expect(DEFAULT_SETTINGS.reviewBatchSize).toBe(100)
    expect(normalizeSettings({}).reviewBatchSize).toBe(100)
  })

  it('50–200 原样保留', () => {
    expect(normalizeSettings({ reviewBatchSize: 50 }).reviewBatchSize).toBe(50)
    expect(normalizeSettings({ reviewBatchSize: 137 }).reviewBatchSize).toBe(137)
    expect(normalizeSettings({ reviewBatchSize: 200 }).reviewBatchSize).toBe(200)
  })

  it('越界夹到边界，不静默回默认', () => {
    expect(normalizeSettings({ reviewBatchSize: 10 }).reviewBatchSize).toBe(50)
    expect(normalizeSettings({ reviewBatchSize: 300 }).reviewBatchSize).toBe(200)
  })

  it('非整数 / 字符串 / null 回默认', () => {
    for (const bad of [1.5, '120', null, Number.NaN]) {
      expect(normalizeSettings({ reviewBatchSize: bad }).reviewBatchSize).toBe(100)
    }
  })

  it('字段在 good 里，合法设置仍逐字段相等', () => {
    const full = { ...good, reviewBatchSize: 80 }
    expect(normalizeSettings(full)).toEqual(full)
  })
})

// ============================================================
// 保留天数输入校验（P2-43）
// 设置页输入框用：越界给提示并回退旧值，不静默改写成默认 90。
// ============================================================

describe('保留天数输入校验', () => {
  it('合法整数原样返回，0 表示永久保留', () => {
    expect(resolveKeepRawDays('30', 90)).toEqual({ ok: true, value: 30 })
    expect(resolveKeepRawDays('0', 90)).toEqual({ ok: true, value: 0 })
    expect(resolveKeepRawDays('3650', 90)).toEqual({ ok: true, value: 3650 })
  })

  it('越界 / 非整数 / 空串不通过，保留旧值，不静默改写成 90', () => {
    expect(resolveKeepRawDays('9999', 90)).toEqual({ ok: false, value: 90 })
    expect(resolveKeepRawDays('-1', 90)).toEqual({ ok: false, value: 90 })
    expect(resolveKeepRawDays('1.5', 90)).toEqual({ ok: false, value: 90 })
    expect(resolveKeepRawDays('', 30)).toEqual({ ok: false, value: 30 })
  })
})

// ============================================================
// 付款方式列表（2026-12-15）
// 老 data.json 没有这个字段 → 补 6 条常用预设；显式 `[]` 是删光了，
// 不能每次启动又偷偷把预设塞回来。
// ============================================================

describe('付款方式设置', () => {
  it('缺字段时补 6 条预置，全部启用', () => {
    const out = normalizeSettings({})
    expect(out.paymentMethods).toHaveLength(6)
    expect(out.paymentMethods.every((item) => item.enabled && item.preset)).toBe(true)
    expect(out.paymentMethods.map((item) => item.name)).toEqual([
      '现金',
      '银行卡',
      '信用卡',
      '支付宝',
      '微信',
      '花呗',
    ])
  })

  it('显式空数组保留为空，不补回预设', () => {
    expect(normalizeSettings({ paymentMethods: [] }).paymentMethods).toEqual([])
  })

  it('列表里的脏项被剔除，合法项原样保留', () => {
    const out = normalizeSettings({
      paymentMethods: [
        { name: '饭卡', enabled: false, preset: false },
        { name: '饭卡', enabled: true, preset: false },
        { name: '  ', enabled: true, preset: false },
      ],
    })
    expect(out.paymentMethods).toEqual([{ name: '饭卡', enabled: false, preset: false }])
  })

  it('lastPaymentMethod 只收字符串并去空白', () => {
    expect(normalizeSettings({}).lastPaymentMethod).toBe('')
    expect(normalizeSettings({ lastPaymentMethod: ' 现金 ' }).lastPaymentMethod).toBe('现金')
    expect(normalizeSettings({ lastPaymentMethod: 42 }).lastPaymentMethod).toBe('')
  })
})
