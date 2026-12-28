/**
 * 设置的形状与归一化（纯模块，不 import obsidian）。
 *
 * data.json 是用户能手改的文件，也会被同步工具揉进半份旧值。读回来一律过
 * 这里：坏值夹回默认、未知字段丢掉、库内目录只收相对路径。
 */

import type { LanguagePref } from '../i18n/strings'
import { isCurrencyCode } from '../core/ledger/currency'
import type { CustomSourceProfile } from '../core/ingest/profile'
import {
  defaultPaymentMethods,
  normalizePaymentMethods,
  type PaymentMethod,
} from '../core/payment/methods'
import { normalizeHomeHidden, type HomeModuleId } from './home-modules'
import {
  DEFAULT_DATA_ROOT,
  normalizeDataRoot,
} from '../platform/data-paths'

export interface BzBillSettings {
  /** 界面语言：跟随 Obsidian，或手动指定中/英 */
  language: LanguagePref
  /** 账本本位币（ISO 4217；只收两位小数货币，见 core/ledger/currency） */
  currency: string
  /** 用户自建的导入来源（识别 + 解析规则），不进账本 */
  customSources: CustomSourceProfile[]
  /** 手动记账可选的付款方式（顺序即显示顺序；空数组 = 用户全删了） */
  paymentMethods: PaymentMethod[]
  /** 上一次在记账表单选过的付款方式（空串 = 没选过 / 已失效） */
  lastPaymentMethod: string
  defaultExportFormat: 'markdown' | 'json' | 'csv'
  keepRawDays: number
  /** 发薪日（1-31）；0 = 不设，让分析页自己从收入记录里猜 */
  payday: number
  /**
   * 审核页每批显示多少笔（50–200）。只是目标值：同商户不拆，
   * 实际每批会在这个数附近浮动。导入/提交仍按整批走。
   */
  reviewBatchSize: number
  /** 概括页上被手动关掉的模块（只认 home-modules 的 id；空 = 全部显示） */
  homeHidden: HomeModuleId[]
  /** 已经放行过规则配额的批次（空串 = 从没放行过）；见 core/classify/quota */
  ruleOverflowBatchId: string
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
  /**
   * 数据容器（库内相对路径，默认 `bz-bill`）。storage / backup / inbox /
   * attachments 都由插件在这个目录里分配，不再散在库根。
   */
  dataRoot: string
  /** 账单信箱：监听库内文件夹，落进去自动导入；空串 = 跟随数据容器 */
  inboxEnabled: boolean
  /** 信箱导入后自动跑一轮 AI 认商户（会花 token） */
  inboxAutoAi: boolean
  /** 已激活的码原文（data.json 是真相；localStorage 只是兜底） */
  licenseKey: string
  /** 激活时刻（毫秒，0 = 没激活过） */
  licenseActivatedAt: number
  /** 停用名单的本地标记（码 / 版本 / 核对时刻）；形状由 license/revoked 解释 */
  revokedMark: unknown
  /** 在线授权：设备安装标识（首次生成后落盘，服务端按它认设备名额） */
  licenseInstallId: string
  /** 在线授权：随机库标识（不是库名 / 路径，只用于按库定向公告） */
  licenseVaultId: string
  /** 在线授权：服务端下发并缓存的策略 */
  licensePolicy: unknown
  /** 在线授权：策略上次更新时间 */
  licensePolicyAt: number
  /** 在线授权：上次成功联网核对的时间（离线宽限按它算） */
  licenseLastCheckAt: number
  /** 在线授权：已生效的接口地址（默认地址不重复存） */
  licenseApiBase: string
  /** 在线授权：地址配置上次拉取时间 */
  licenseApiBaseAt: number
  /** 在线授权：待补发的设备名额释放 */
  licensePendingDeactivate: Array<{ code: string; installId: string }>
  /** 在线授权：服务端定向公告已读 id */
  licenseNoticeSeenIds: string[]
  /**
   * 这台机器看过哪一版更新日志（空串 = 没记过）。
   *
   * 存 data.json 而不是业务数据：这是「这台设备看过没有」，不随库同步——
   * 电脑上看过之后手机上不该就不弹了。
   */
  changelogSeenVersion: string
  /** 这台机器看过哪条公告（空串 = 没看过）；公告按 id 只弹一次 */
  announcementSeenId: string
}

export const DEFAULT_SETTINGS: BzBillSettings = {
  language: 'auto',
  currency: 'CNY',
  customSources: [],
  paymentMethods: defaultPaymentMethods(),
  lastPaymentMethod: '',
  defaultExportFormat: 'markdown',
  keepRawDays: 90,
  payday: 0,
  reviewBatchSize: 100,
  homeHidden: [],
  ruleOverflowBatchId: '',
  aiProvider: 'deepseek',
  aiApiKeys: {},
  aiCustomEndpoint: '',
  aiCustomApiKey: '',
  aiCustomProtocol: 'openai',
  aiCustomHeaders: '',
  aiModelOverrides: {},
  aiMaxTokensOverrides: {},
  aiThinkingOverrides: {},
  aiShareReader: false,
  dataRoot: DEFAULT_DATA_ROOT,
  inboxEnabled: true,
  inboxAutoAi: true,
  licenseKey: '',
  licenseActivatedAt: 0,
  revokedMark: null,
  licenseInstallId: '',
  licenseVaultId: '',
  licensePolicy: null,
  licensePolicyAt: 0,
  licenseLastCheckAt: 0,
  licenseApiBase: '',
  licenseApiBaseAt: 0,
  licensePendingDeactivate: [],
  licenseNoticeSeenIds: [],
  changelogSeenVersion: '',
  announcementSeenId: '',
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

/** 保留的原始天数上限：10 年 */
export const MAX_KEEP_RAW_DAYS = 3650

function keepDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || !Number.isFinite(value)) {
    return DEFAULT_SETTINGS.keepRawDays
  }
  if (value < 0) return 0
  if (value > MAX_KEEP_RAW_DAYS) return MAX_KEEP_RAW_DAYS
  return value
}

/**
 * 设置页「保留原始天数」输入校验。
 * 合法返回 { ok: true, value }；越界 / 非整数 / 空串返回 { ok: false, value: 旧值 }，
 * 调用方据此提示并把输入框回退到旧值，不把坏值静默改写成默认 90。
 * 0 = 永久保留（启动清理时 raw / dropped 都不删）。
 */
export function resolveKeepRawDays(input: string, current: number): { ok: boolean; value: number } {
  const trimmed = input.trim()
  if (trimmed === '') return { ok: false, value: current }
  const n = Number(trimmed)
  if (!Number.isInteger(n) || n < 0 || n > MAX_KEEP_RAW_DAYS) return { ok: false, value: current }
  return { ok: true, value: n }
}

/** 发薪日：1-31，0 = 自动推测；坏值回 0，别让分析页拿 99 去猜 */
function paydayOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return 0
  return value >= 1 && value <= 31 ? value : 0
}

/** 每批审核条数：只收整数，越界夹到 50 / 200；非整数（含字符串）回默认。 */
const MIN_REVIEW_BATCH = 50
const MAX_REVIEW_BATCH = 200

function reviewBatchSizeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return DEFAULT_SETTINGS.reviewBatchSize
  }
  if (value < MIN_REVIEW_BATCH) return MIN_REVIEW_BATCH
  if (value > MAX_REVIEW_BATCH) return MAX_REVIEW_BATCH
  return value
}

/** 键值表：只留字符串值，空键丢掉 */
function stringMap(value: unknown): Record<string, string> {
  if (!isObject(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key.trim() === '' || typeof item !== 'string') continue
    out[key] = item
  }
  return out
}

/** token 上限表：只留正整数值 */
function countMap(value: unknown): Record<string, number> {
  if (!isObject(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key.trim() === '' || typeof item !== 'number') continue
    if (!Number.isInteger(item) || item <= 0) continue
    out[key] = item
  }
  return out
}

/**
 * 把 data.json 读回来的东西夹成一份可用设置。
 *
 * 逐字段校验而不是浅合并：少一个字段就是 undefined，设置页读到
 * `s.aiCustomProtocol.toUpperCase()` 会整页白屏；类型错了（数字存成字符串）
 * 不会白屏，但会让「保留 90 天」变成 NaN 天，静默删数据。
 */
/** 字符串数组：去空、去重、保序；非数组回空 */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text === '' || out.includes(text)) continue
    out.push(text)
  }
  return out
}

/** 统一字段名白名单：手改 data.json 塞进来的怪键直接丢掉 */
const PROFILE_FIELDS = [
  'occurredAt',
  'amount',
  'debit',
  'credit',
  'outflow',
  'inflow',
  'merchant',
  'description',
  'flow',
  'status',
  'externalId',
  'note',
  'account',
  'payMethod',
  'tradeType',
] as const

/**
 * 自建来源：整条坏掉就跳过这一条，不让一条脏数据把设置页打白。
 *
 * id 必须是 `custom:` 开头且唯一——它参与 `dedupKey`，重复会让两套规则
 * 抢同一批账。
 */
function customSourcesOf(value: unknown): CustomSourceProfile[] {
  if (!Array.isArray(value)) return []
  const out: CustomSourceProfile[] = []
  const seen = new Set<string>()

  for (const item of value) {
    if (!isObject(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id.startsWith('custom:') || seen.has(id)) continue

    const columns: CustomSourceProfile['columns'] = {}
    if (isObject(item.columns)) {
      for (const field of PROFILE_FIELDS) {
        const name = item.columns[field]
        if (typeof name === 'string' && name.trim() !== '') columns[field] = name.trim()
      }
    }

    const currency = typeof item.currency === 'string' && isCurrencyCode(item.currency) ? item.currency : null

    out.push({
      id: id as CustomSourceProfile['id'],
      name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : id,
      enabled: bool(item.enabled, true),
      keywords: stringList(item.keywords),
      headers: stringList(item.headers),
      amountShape: oneOf(item.amountShape, ['single', 'debit-credit', 'outflow-inflow'] as const, 'single'),
      amountSign: oneOf(item.amountSign, ['negative-out', 'positive-out'] as const, 'negative-out'),
      dayOrder: oneOf(item.dayOrder, ['auto', 'mdy', 'dmy', 'ymd'] as const, 'auto'),
      decimalComma: bool(item.decimalComma, false),
      delimiter: oneOf(item.delimiter, ['auto', ',', ';', '\t'] as const, 'auto'),
      currency,
      columns,
    })
    seen.add(id)
  }
  return out
}

export function normalizeSettings(raw: unknown): BzBillSettings {
  const d = isObject(raw) ? raw : {}
  return {
    language: oneOf(d.language, ['auto', 'zh', 'en'] as const, DEFAULT_SETTINGS.language),
    currency: isCurrencyCode(d.currency) ? d.currency : DEFAULT_SETTINGS.currency,
    customSources: customSourcesOf(d.customSources),
    // 缺字段（老 data.json）才补默认预设；显式写成 `[]` 表示用户删光了，尊重它
    paymentMethods: Array.isArray(d.paymentMethods)
      ? normalizePaymentMethods(d.paymentMethods)
      : defaultPaymentMethods(),
    lastPaymentMethod: str(d.lastPaymentMethod, ''),
    defaultExportFormat: oneOf(
      d.defaultExportFormat,
      ['markdown', 'json', 'csv'] as const,
      DEFAULT_SETTINGS.defaultExportFormat,
    ),
    keepRawDays: keepDays(d.keepRawDays),
    payday: paydayOf(d.payday),
    reviewBatchSize: reviewBatchSizeOf(d.reviewBatchSize),
    homeHidden: normalizeHomeHidden(d.homeHidden),
    ruleOverflowBatchId: str(d.ruleOverflowBatchId, ''),
    /* provider 允许空串（用户主动关掉 AI），非字符串才回默认 */
    aiProvider: typeof d.aiProvider === 'string' ? d.aiProvider.trim() : DEFAULT_SETTINGS.aiProvider,
    aiApiKeys: stringMap(d.aiApiKeys),
    aiCustomEndpoint: str(d.aiCustomEndpoint, DEFAULT_SETTINGS.aiCustomEndpoint),
    aiCustomApiKey: str(d.aiCustomApiKey, DEFAULT_SETTINGS.aiCustomApiKey),
    aiCustomProtocol: oneOf(
      d.aiCustomProtocol,
      ['openai', 'anthropic'] as const,
      DEFAULT_SETTINGS.aiCustomProtocol,
    ),
    aiCustomHeaders: str(d.aiCustomHeaders, DEFAULT_SETTINGS.aiCustomHeaders),
    aiModelOverrides: stringMap(d.aiModelOverrides),
    aiMaxTokensOverrides: countMap(d.aiMaxTokensOverrides),
    aiThinkingOverrides: stringMap(d.aiThinkingOverrides),
    aiShareReader: bool(d.aiShareReader, DEFAULT_SETTINGS.aiShareReader),
    dataRoot: normalizeDataRoot(typeof d.dataRoot === 'string' ? d.dataRoot : ''),
    inboxEnabled: bool(d.inboxEnabled, DEFAULT_SETTINGS.inboxEnabled),
    inboxAutoAi: bool(d.inboxAutoAi, DEFAULT_SETTINGS.inboxAutoAi),
    licenseKey: str(d.licenseKey, ''),
    licenseActivatedAt:
      typeof d.licenseActivatedAt === 'number' && Number.isFinite(d.licenseActivatedAt)
        ? d.licenseActivatedAt
        : 0,
    revokedMark: isObject(d.revokedMark) ? d.revokedMark : null,
    licenseInstallId: str(d.licenseInstallId, ''),
    licenseVaultId: str(d.licenseVaultId, ''),
    licensePolicy: isObject(d.licensePolicy) ? d.licensePolicy : null,
    licensePolicyAt: num(d.licensePolicyAt),
    licenseLastCheckAt: num(d.licenseLastCheckAt),
    licenseApiBase: str(d.licenseApiBase, ''),
    licenseApiBaseAt: num(d.licenseApiBaseAt),
    licensePendingDeactivate: Array.isArray(d.licensePendingDeactivate)
      ? d.licensePendingDeactivate
          .filter((x): x is Record<string, unknown> => isObject(x))
          .map((x) => ({ code: str(x.code, ''), installId: str(x.installId, '') }))
          .filter((x) => !!x.code)
          .slice(-5)
      : [],
    licenseNoticeSeenIds: Array.isArray(d.licenseNoticeSeenIds)
      ? d.licenseNoticeSeenIds.filter((x): x is string => typeof x === 'string').slice(-80)
      : [],
    changelogSeenVersion: str(d.changelogSeenVersion, ''),
    announcementSeenId: str(d.announcementSeenId, ''),
  }
}
