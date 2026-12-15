import { isCombinedPayMethod } from '../core/account/resolve'
import { customSourceName } from '../core/ingest/source-names'
import { netExpenseOf, type NetExpense } from '../core/insight'
import { currencySymbol, currencyUnit, displayCentsOf, isForeignEntry } from '../core/ledger/currency'
import type { BuiltinSourceId, DropReason, FlowType, SourceId } from '../core/model/types'
import { localeTag, t, type MsgKey } from '../i18n/strings'

/** 支付方式展示文本：组合支付标「金额未拆」，不假装各渠道金额已知 */
export function payMethodDisplayText(payMethod: string | undefined): string {
  const text = (payMethod ?? '').trim()
  if (text === '') return ''
  return isCombinedPayMethod(text) ? `${text} · ${t('payMethod.unsplit')}` : text
}

/** 分 → "1,234.56"；negative 为 true 时加负号 */
export function formatCents(cents: number, negative = false): string {
  const value = Math.abs(cents) / 100
  const text = value.toLocaleString(localeTag(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return negative ? `-${text}` : text
}

/** 逐条账目展示 / 编辑金额只需要这几个字段：Entry 与 Txn 都能传 */
export interface AmountFields {
  amountCents: number
  flowType: FlowType
  currency?: string
  originalAmountCents?: number
}

/**
 * 单条账目的金额前缀。
 *
 * 本位币沿用符号（`¥`、`$`…）；外币用「币种代码 + 空格」（`USD `），
 * 因为 `$` 同时对应好几种货币，只写符号会让人以为账本是美元。
 * 展示与「删除确认」这类拼字符串的地方共用，保证同一口径。
 */
export function entryAmountPrefix(entry: AmountFields): string {
  return isForeignEntry(entry) ? `${entry.currency} ` : currencySymbol()
}

/** 单条账目金额文本（不带方向符号）：`¥12.34` / `USD 12.34` */
export function entryAmountText(entry: AmountFields): string {
  return `${entryAmountPrefix(entry)}${formatCents(displayCentsOf(entry))}`
}

/** 单条账目金额文本（收支方向符号 + 币种）：`-¥12.34` / `+USD 12.34` */
export function entrySignedAmountText(entry: AmountFields): string {
  const sign =
    entry.flowType === 'expense'
      ? '-'
      : entry.flowType === 'income' || entry.flowType === 'refund'
        ? '+'
        : ''
  return `${sign}${entryAmountText(entry)}`
}

/** 金额输入框旁边那行「金额（{单位}）」的单位：外币写它的币种，本位币走账本币种 */
export function entryCurrencyUnitText(entry: AmountFields): string {
  return isForeignEntry(entry) ? currencyUnit(entry.currency) : currencyUnit()
}

/**
 * 编辑金额保存时的补丁。
 *
 * 外币条目的输入框按原币单位显示，保存时 `amountCents` 与 `originalAmountCents`
 * 必须同步成同一个原币分，否则显示按 originalAmountCents 走、汇总按 amountCents
 * 走，改一次金额账就漂了。本位币条目只写 amountCents。
 */
export function entryAmountEditPatch(
  entry: AmountFields,
  amountCents: number,
): { amountCents: number; originalAmountCents?: number } {
  return isForeignEntry(entry)
    ? { amountCents, originalAmountCents: amountCents }
    : { amountCents }
}

/** 带符号的金额，用于列表展示 */
export function formatSigned(cents: number, flowType: FlowType): string {
  if (flowType === 'income') return `+${formatCents(cents)}`
  if (flowType === 'refund') return `+${formatCents(cents)}`
  if (flowType === 'transfer') return formatCents(cents)
  return `-${formatCents(cents)}`
}

/** 净支出措辞（UI 口径，金额带千分位）；判定与措辞委托 core 同一函数 */
export function formatNetExpense(cents: number): NetExpense {
  return netExpenseOf(cents, (abs) => formatCents(abs))
}

/** 2026-11-12T23:38:21+08:00 → 11-12 23:38 */
export function formatShortTime(iso: string): string {
  const text = iso.slice(0, 16).replace('T', ' ')
  return text.length >= 16 ? text.slice(5) : text
}

/** 2026-11-12T23:38:21+08:00 → 2026-11-12 */
export function formatDay(iso: string): string {
  return iso.slice(0, 10)
}

const SOURCE_KEYS: Record<BuiltinSourceId, MsgKey> = {
  alipay: 'source.alipay',
  wechat: 'source.wechat',
  meituan: 'source.meituan',
  douyin: 'source.douyin',
  jd: 'source.jd',
  taobao: 'source.taobao',
  pdd: 'source.pdd',
  cmb: 'source.cmb',
  bank: 'source.bank',
  manual: 'source.manual',
  screenshot: 'source.screenshot',
  generic: 'source.generic',
}

/** 来源显示名：自建来源用用户起的名字，内置走语言包，认不出原样返回 */
export function sourceName(id: SourceId): string {
  const custom = customSourceName(id)
  if (custom !== null) return custom
  const key = (SOURCE_KEYS as Record<string, MsgKey | undefined>)[id]
  return key === undefined ? id : t(key)
}

/**
 * 一批账单的来源抬头。
 *
 * 微信 + 支付宝一起拖进来会合成一个批次（跨文件去重需要），
 * 抬头必须把两边的名字都列出来：只写第一个来源，用户会以为支付宝那半没导进来。
 */
export function batchSources(
  sources: readonly SourceId[] | undefined,
  fallback: SourceId,
): string {
  const list = sources !== undefined && sources.length > 0 ? sources : [fallback]
  const names: string[] = []
  for (const id of list) {
    const name = sourceName(id)
    if (!names.includes(name)) names.push(name)
  }
  return names.join(' + ')
}

/**
 * 删除理由的一句话文案，必须短。
 *
 * 中文上限 8 个字：审核页橙色区那一列只有 130px，再长就被截成
 * 「已退款，与原…」，用户看不到结论。`tests/ui-format.test.ts` 有断言盯着长度。
 */
const DROP_KEYS: Record<DropReason, MsgKey> = {
  refunded: 'drop.refunded',
  closed: 'drop.closed',
  transfer: 'drop.transfer',
  card_repay: 'drop.card_repay',
  wealth: 'drop.wealth',
  coupon: 'drop.coupon',
  duplicate: 'drop.duplicate',
  invalid: 'drop.invalid',
  reversal: 'drop.reversal',
  self_transfer: 'drop.self_transfer',
}

export function dropReasonText(reason: DropReason | undefined): string {
  if (!reason) return ''
  const key = DROP_KEYS[reason]
  return key ? t(key) : reason
}

const FLOW_KEYS: Record<FlowType, MsgKey> = {
  expense: 'flow.expense',
  income: 'flow.income',
  refund: 'flow.refund',
  transfer: 'flow.transfer',
}

export function flowName(flowType: FlowType): string {
  const key = FLOW_KEYS[flowType]
  return key ? t(key) : flowType
}
