/**
 * 金额形态折叠：把各平台导出的「金额写法」收敛成 `{ 分, 收支 }`。
 *
 * 三种形态：
 * - `single`         单列有符号（Chase / BoA / Monarch / Revolut）
 * - `debit-credit`   借方 / 贷方两列（Citi / Capital One / Xero）
 * - `outflow-inflow` 出 / 入两列（YNAB；另一列写 0.00）
 *
 * 两种符号约定：`negative-out`（负数=支出，Chase）与 `positive-out`
 * （正数=支出，Amex / Discover）。约定必须由档案或用户给定——
 * 同一份文件按错约定读，整批方向会反，且不会报错。
 *
 * 借贷两列的「负数」是冲销（钱退回来），方向翻转，金额取绝对值。
 * 下游 `to-txn` 只接受正金额，负号绝不能漏下去。
 */

import { normalizeFlowWord } from './direction-words'
import { parseAmountToCents, type AmountOptions } from '../normalize/money'

export type AmountShape = 'single' | 'debit-credit' | 'outflow-inflow'
export type AmountSign = 'negative-out' | 'positive-out'

export interface FoldInput {
  shape: AmountShape
  sign: AmountSign
  /** 单列形态的金额列 */
  amount?: string
  /** 借方（钱出去） */
  debit?: string
  /** 贷方（钱进来） */
  credit?: string
  /** 出（钱出去） */
  outflow?: string
  /** 入（钱进来） */
  inflow?: string
  /** 单列形态的借贷标志列，如 `借` / `Debit` */
  flag?: string
  options?: AmountOptions
}

export interface FoldResult {
  /** 绝对值（分）；0、空、解析失败都是 null */
  cents: number | null
  flow: '' | '收入' | '支出'
}

/** 取金额：空串、0、解析失败都算「没有」 */
function amountOf(text: string | undefined, options?: AmountOptions): number | null {
  if (text === undefined) return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const cents = parseAmountToCents(trimmed, options)
  if (cents === null || cents === 0) return null
  return cents
}

/** 分列形态：哪列有值，方向就由哪列决定；负数代表冲销，方向翻转 */
function foldColumns(
  outCents: number | null,
  inCents: number | null,
): FoldResult {
  if (outCents !== null) {
    return outCents < 0
      ? { cents: Math.abs(outCents), flow: '收入' }
      : { cents: outCents, flow: '支出' }
  }
  if (inCents !== null) {
    return inCents < 0
      ? { cents: Math.abs(inCents), flow: '支出' }
      : { cents: inCents, flow: '收入' }
  }
  return { cents: null, flow: '' }
}

export function foldAmount(input: FoldInput): FoldResult {
  const { shape, sign, options } = input

  if (shape === 'debit-credit') {
    return foldColumns(amountOf(input.debit, options), amountOf(input.credit, options))
  }
  if (shape === 'outflow-inflow') {
    return foldColumns(amountOf(input.outflow, options), amountOf(input.inflow, options))
  }

  const cents = amountOf(input.amount, options)
  if (cents === null) return { cents: null, flow: '' }

  if (cents < 0) {
    // 负号优先于标志：带负号的冲销不能因为标志写「贷」而被记成正常收入
    return { cents: Math.abs(cents), flow: sign === 'negative-out' ? '支出' : '收入' }
  }

  if (input.flag !== undefined && input.flag.trim() !== '') {
    const flagged = normalizeFlowWord(input.flag)
    if (flagged === '收入' || flagged === '支出') return { cents, flow: flagged }
    // 写了标志但词表不认识（如 Chase 的 `Payment`）：不要拿符号去猜方向，
    // 交回上游按「方向未知 → 转账」处理，避免把卡还款记成收入
    return { cents, flow: '' }
  }

  return { cents, flow: sign === 'negative-out' ? '收入' : '支出' }
}
