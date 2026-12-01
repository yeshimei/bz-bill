/**
 * 收支方向词（中英）。
 *
 * 输出只允许 `收入` / `支出` / 空串：下游 `resolveFlowType` 与 `to-txn`
 * 只认这两个中文词，所有平台的写法都必须在这里收敛。
 *
 * 英文不做「包含」匹配：`Dining`、`Printing`、`Winsome` 都含 `in`，
 * 按包含匹配会把商户名读成方向。英文只认整串精确与少量短语。
 */

import { toHalfWidth } from '../normalize/text'

export type FlowWord = '' | '收入' | '支出'

const CJK_FLOW: readonly { flow: FlowWord; words: readonly string[] }[] = [
  {
    flow: '收入',
    words: ['收入', '收', '入', '收款', '转入', '贷', '贷方', '存入', '退款'],
  },
  {
    flow: '支出',
    words: ['支出', '支', '出', '付款', '消费', '转出', '借', '借方', '支取', '扣款', '入账支出'],
  },
]

/** 英文整串精确匹配（大小写不敏感，去尾点） */
const EN_EXACT: ReadonlyMap<string, FlowWord> = new Map<string, FlowWord>([
  ['credit', '收入'],
  ['cr', '收入'],
  ['deposit', '收入'],
  ['income', '收入'],
  ['received', '收入'],
  ['refund', '收入'],
  ['in', '收入'],
  ['inflow', '收入'],
  ['debit', '支出'],
  ['dr', '支出'],
  ['withdrawal', '支出'],
  ['expense', '支出'],
  ['purchase', '支出'],
  ['sale', '支出'],
  ['charge', '支出'],
  ['out', '支出'],
  ['outflow', '支出'],
  ['fee', '支出'],
])

/**
 * 英文短语，按顺序命中即停。
 *
 * 顺序有讲究：`Credit Card Payment` 是还卡（支出），而 `Payment Received`
 * 是收款（收入），两者都同时出现 `payment` / `credit`，只能靠更具体的规则先接住。
 *
 * 单独一个 `Payment` **不判方向**：在卡账单里它是还款（内部转移），
 * 在支票账户里它可能是收款，猜成支出会把还款算成消费。
 */
const EN_PHRASES: readonly { flow: FlowWord; pattern: RegExp }[] = [
  { flow: '支出', pattern: /\b(?:credit\s+card|debit\s+card|card)\s+payment\b/ },
  { flow: '收入', pattern: /\brefund(?:s|ed)?\b|\breturn(?:s|ed)?\b|\brevers(?:al|ed)\b|\brevert(?:ed)?\b/ },
  { flow: '收入', pattern: /\bdeposit(?:s|ed)?\b|\bincoming\b|\breceived\b|\bcredit\b/ },
  {
    flow: '支出',
    pattern: /\bwithdrawal(?:s)?\b|\bpurchase(?:s)?\b|\bsale(?:s)?\b|\bcharge(?:s|d)?\b|\bdebit(?:s|ed)?\b/,
  },
]

/** 按词表归一化收支；认不出返回空串 */
export function normalizeFlowWord(raw: string): string {
  if (typeof raw !== 'string') return ''
  const text = toHalfWidth(raw).trim()
  if (text === '') return ''

  for (const rule of CJK_FLOW) {
    if (rule.words.includes(text)) return rule.flow
  }
  // 「收入/支出」这类带斜杠的组合串：取第一个命中的
  for (const rule of CJK_FLOW) {
    if (rule.words.some((word) => word.length >= 2 && text.includes(word))) return rule.flow
  }

  const lower = text.toLowerCase().replace(/[_-]+/g, ' ').replace(/[\s.]+$/g, '')
  if (lower === '') return ''

  const exact = EN_EXACT.get(lower)
  if (exact !== undefined) return exact

  for (const rule of EN_PHRASES) {
    if (rule.pattern.test(lower)) return rule.flow
  }
  return ''
}
