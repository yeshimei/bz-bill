/**
 * 金额归一化：任意写法的「元」→ 整数「分」。
 *
 * 硬约束：金额一律存整数分。实现全程走字符串，不先 parseFloat 再乘 100，
 * 避免 `1.005 * 100 = 100.49999999999999` 这类浮点误差。
 *
 * 两种小数习惯必须由调用方声明（`decimalComma`）：
 * - 默认（美式）：`1,234.56`，逗号千分位、点号小数
 * - 德式：`1.234,56`，点号千分位、逗号小数
 * `1.234` 在两种习惯里差 1000 倍，所以不猜——写法与选项不符时返回 null。
 */

import { toHalfWidth } from './text'

export interface AmountOptions {
  /** true：逗号是小数点（1.234,56）；false/不传：点号是小数点（1,234.56） */
  decimalComma?: boolean
}

/**
 * 整数分 → 「12.34」文本（不带货币符号）。
 *
 * 只用于回写 `RawRecord` / prompt，不参与任何金额计算。
 * 全程字符串拼接，避免 `1234 / 100 = 12.34` 的浮点表示问题。
 */
export function centsToYuan(cents: number): string {
  const abs = Math.abs(Math.trunc(cents))
  const fen = abs % 100
  const yuan = (abs - fen) / 100
  return `${yuan}.${String(fen).padStart(2, '0')}`
}

/** 货币符号（全角 ￥ 已由 toHalfWidth 转成 ¥） */
const CURRENCY_SYMBOLS = /[¥$€£₹₩₽₪₺₫₴₦₱฿¢]/g

/** 三位 ISO 货币码：`USD 1,234.56` / `1,234.56 USD` */
const CURRENCY_CODES =
  /\b(?:USD|EUR|GBP|CNY|RMB|JPY|HKD|AUD|CAD|CHF|SGD|NZD|SEK|NOK|DKK|PLN|INR|KRW|TWD|THB|MYR|IDR|PHP|VND|BRL|MXN|ZAR|TRY|AED|SAR|RUB|UAH|CZK|HUF|RON|ILS)\b/gi

/** 带前缀的美元（R$ / HK$ / C$）与本地缩写（kr / zł / Kč / RM / Rp） */
const CURRENCY_AFFIXES = /[A-Z]{1,3}\$|\bkr\b\.?|zł|Kč|\bRM\b|\bRp\b/gi

/** 美式：整数部分允许 `, ' 空格` 做千分位，点号小数 */
const US_AMOUNT = /^(\d{1,3}(?:[, ']\d{3})+|\d+)(?:\.(\d+))?$/

/** 德式：整数部分允许 `. ' 空格` 做千分位，逗号小数 */
const EU_AMOUNT = /^(\d{1,3}(?:[. ']\d{3})+|\d+)(?:,(\d+))?$/

/**
 * 把账单里的金额字符串解析成整数分。
 *
 * 支持：
 * - `¥128.00`、`￥ 1,280.50`、`128`、`128.5 `（尾随空格）
 * - `1,280.50`、`1 234.56`、`1'234.56`（千分位：逗号 / 空格 / 撇号）
 * - `1.234,56`（`decimalComma: true`）
 * - `(128.00)`（会计式负数）、`-128.00`、`128.00-`（尾部负号）
 * - `42.50 CR` / `42.50 DR`（银行借贷标记，DR 记负）
 * - `USD 1,234.56`、`1,234.56 USD`、`₹1,299.00`、`−42.50`（Unicode 减号）
 *
 * 小数超过两位时按第三位四舍五入（half-up）。
 * 解析不出返回 `null`，绝不抛错。
 */
export function parseAmountToCents(s: string, options: AmountOptions = {}): number | null {
  if (typeof s !== 'string') return null

  let text = toHalfWidth(s).trim()
  if (text === '') return null

  // Unicode 减号 / 破折号统一成 ASCII 减号
  text = text.replace(/[−–—]/g, '-').trim()

  let negative = false

  // 银行对账单的 CR / DR 后缀：DR = 借方（钱出去）
  const marker = /\s*(CR|DR)$/i.exec(text)
  if (marker !== null) {
    if ((marker[1] ?? '').toUpperCase() === 'DR') negative = true
    text = text.slice(0, marker.index).trim()
  }

  // 会计式负数：(128.00)
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = !negative
    text = text.slice(1, -1).trim()
  }

  // 去货币码、带前缀的美元、本地缩写、货币符号
  text = text
    .replace(CURRENCY_CODES, ' ')
    .replace(CURRENCY_AFFIXES, ' ')
    .replace(CURRENCY_SYMBOLS, ' ')
    .trim()
  if (text === '') return null

  // 尾部负号：42.50-
  if (text.endsWith('-')) {
    negative = !negative
    text = text.slice(0, -1).trim()
  }

  // 正负号（允许符号与数字之间有空格）
  if (text.startsWith('-')) {
    negative = !negative
    text = text.slice(1).trim()
  } else if (text.startsWith('+')) {
    text = text.slice(1).trim()
  }
  if (text === '') return null

  const decimalComma = options.decimalComma === true
  const match = (decimalComma ? EU_AMOUNT : US_AMOUNT).exec(text)
  if (!match) return null

  // 千分位分隔符一律去掉；小数位保留成纯数字串
  const intDigits = (match[1] ?? '').replace(/[^\d]/g, '')
  const fracDigits = match[2] ?? ''
  if (intDigits === '') return null

  // 拼接而不是乘 100：整数部分 + 两位小数，纯字符串 → 整数
  const frac2 = fracDigits.padEnd(2, '0').slice(0, 2)
  const cents = Number(intDigits + frac2)
  if (!Number.isSafeInteger(cents)) return null

  // 第三位小数 half-up
  const extra = fracDigits.slice(2)
  const carry = extra.length > 0 && extra.charCodeAt(0) - 48 >= 5 ? 1 : 0
  const total = cents + carry

  if (!negative) return total
  return total === 0 ? 0 : -total
}
