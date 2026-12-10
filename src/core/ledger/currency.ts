/**
 * 账本本位币。
 *
 * 金额仍然一律存整数「分」：这里的 `minorUnit` 固定 2，只收两位小数的货币。
 * 日元、韩元这类零位小数货币暂时不进列表——收进来会让 100 日元显示成 1 日元，
 * 属于「静默算错」，等真正支持最小单位再谈。
 *
 * 当前币种是模块级状态（与 `i18n/strings` 的语言同一套做法）：文案散在几十个
 * 渲染器里，逐个传参会把每个签名都改一遍。插件启动与设置变更时调 `setCurrency`。
 */

import { locale } from '../../i18n/strings'

export interface CurrencyInfo {
  /** ISO 4217 */
  code: string
  /** 显示用符号 */
  symbol: string
  /** 中文名，设置页下拉用 */
  nameZh: string
}

/** 只收两位小数货币（见文件头） */
export const CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'CNY', symbol: '¥', nameZh: '人民币' },
  { code: 'USD', symbol: '$', nameZh: '美元' },
  { code: 'EUR', symbol: '€', nameZh: '欧元' },
  { code: 'GBP', symbol: '£', nameZh: '英镑' },
  { code: 'HKD', symbol: 'HK$', nameZh: '港币' },
  { code: 'TWD', symbol: 'NT$', nameZh: '新台币' },
  { code: 'SGD', symbol: 'S$', nameZh: '新加坡元' },
  { code: 'AUD', symbol: 'A$', nameZh: '澳元' },
  { code: 'CAD', symbol: 'C$', nameZh: '加元' },
  { code: 'NZD', symbol: 'NZ$', nameZh: '新西兰元' },
  { code: 'CHF', symbol: 'CHF', nameZh: '瑞士法郎' },
  { code: 'THB', symbol: '฿', nameZh: '泰铢' },
  { code: 'MYR', symbol: 'RM', nameZh: '马来西亚林吉特' },
]

const BY_CODE = new Map(CURRENCIES.map((item) => [item.code, item]))

const FALLBACK: CurrencyInfo = { code: 'CNY', symbol: '¥', nameZh: '人民币' }

export function isCurrencyCode(value: unknown): value is string {
  return typeof value === 'string' && BY_CODE.has(value)
}

export function currencyInfo(code: unknown): CurrencyInfo {
  return (typeof code === 'string' ? BY_CODE.get(code) : undefined) ?? FALLBACK
}

/** 当前账本本位币（默认 CNY） */
let current = FALLBACK.code

export function setCurrency(code: unknown): void {
  current = currencyInfo(code).code
}

export function currentCurrency(): string {
  return current
}

/** 金额前面的符号（人民币、美元、欧元…） */
export function currencySymbol(code?: string): string {
  return currencyInfo(code ?? current).symbol
}

/**
 * 文案里的货币单位：中文 + 人民币写作「元」，其余一律写代码。
 *
 * 英文界面写 `CNY` / `USD` 是惯例；中文界面写「元」更顺，但账本是美元时
 * 必须写 USD，否则用户会以为统计错了。
 */
export function currencyUnit(code?: string): string {
  const info = currencyInfo(code ?? current)
  if (info.code === 'CNY' && locale() === 'zh') return '元'
  return info.code
}

/**
 * 参与本位币汇总的金额。
 *
 * - 本位币 / 没标币种 → 原金额；
 * - 外币且填了汇率 → 按 `amountCents × fxRate` 折算，四舍五入到分；
 * - 外币且没有可用汇率 → null，调用方跳过它，而不是按 1:1 混进总额。
 *
 * 这条口径让「导入了一笔美元」不会悄悄把人民币总额拉高 7 倍。
 */
export function baseCentsOf(entry: {
  amountCents: number
  currency?: string
  fxRate?: number
}): number | null {
  if (entry.currency === undefined || entry.currency === '') return entry.amountCents
  if (entry.currency === current) return entry.amountCents
  const ppm = rateToPpm(entry.fxRate)
  if (ppm === null) return null
  // 金额一律整数分（硬约束 3）：汇率先转成 ppm 整数，再做整数乘除与 half-up。
  // 直接 `amountCents * rate` 会踩浮点误差，100 分 × 1.005 会被算成 100.4999…
  // 而不是 100.5。真实账单的金额远小于 2^53 / 1e6，整数乘积不会丢精度。
  return divHalfUp(entry.amountCents * ppm, RATE_PPM)
}

/** 汇率换算精度：1 ppm = 百万分之一。把汇率转成整数后，折算全程整数乘除 */
const RATE_PPM = 1_000_000

/** 汇率 → 正整数 ppm；0 / 负数 / 非有限值返回 null（调用方按「没汇率」处理） */
function rateToPpm(rate: number | undefined): number | null {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null
  const ppm = Math.round(rate * RATE_PPM)
  return ppm > 0 ? ppm : null
}

/**
 * 这笔账是不是「原币」账：标了币种且与当前本位币不同。
 *
 * 逐条展示（详情、账单列表、导出明细）要按原币写，不能拿本位币符号
 * 往原币金额上套；汇总才走 `baseCentsOf`。
 */
export function isForeignEntry(entry: { currency?: string }): boolean {
  return entry.currency !== undefined && entry.currency !== '' && entry.currency !== current
}

/** 外币且没有可用汇率：汇总会跳过它，明细里必须标「未折算」，否则明细相加对不上合计 */
export function isUnconvertedEntry(entry: { currency?: string; fxRate?: number }): boolean {
  return isForeignEntry(entry) && rateToPpm(entry.fxRate) === null
}

/**
 * 单条账目「按原币展示 / 编辑」时该用的金额（分）。
 *
 * 外币取 `originalAmountCents`；老数据或没存原币的取 `amountCents`
 * （导入时外币就是原样写在 amountCents 里的，见 `to-txn`）。
 * 只用于逐条展示与编辑回写，聚合一律走 `baseCentsOf`。
 */
export function displayCentsOf(entry: {
  amountCents: number
  currency?: string
  originalAmountCents?: number
}): number {
  if (!isForeignEntry(entry)) return entry.amountCents
  return entry.originalAmountCents ?? entry.amountCents
}

/** 整数除法，余数过半就进位（half-up）；负数按绝对值进位后补符号 */
function divHalfUp(numerator: number, denominator: number): number {
  const negative = numerator < 0
  const abs = negative ? -numerator : numerator
  let quotient = Math.floor(abs / denominator)
  if ((abs % denominator) * 2 >= denominator) quotient += 1
  return negative ? -quotient : quotient
}
