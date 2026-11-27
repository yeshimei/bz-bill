import type { DropReason, FlowType, SourceId } from '../core/model/types'

/** 分 → "1,234.56"；negative 为 true 时加负号 */
export function formatCents(cents: number, negative = false): string {
  const value = Math.abs(cents) / 100
  const text = value.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return negative ? `-${text}` : text
}

/** 带符号的金额，用于列表展示 */
export function formatSigned(cents: number, flowType: FlowType): string {
  if (flowType === 'income') return `+${formatCents(cents)}`
  if (flowType === 'refund') return `+${formatCents(cents)}`
  if (flowType === 'transfer') return formatCents(cents)
  return `-${formatCents(cents)}`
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

export const SOURCE_NAMES: Record<SourceId, string> = {
  alipay: '支付宝',
  wechat: '微信',
  meituan: '美团',
  douyin: '抖音',
  jd: '京东',
  taobao: '淘宝',
  pdd: '拼多多',
  cmb: '招商银行',
  bank: '银行流水',
  manual: '手动',
  screenshot: '截图',
  generic: '未知',
}

export function sourceName(id: SourceId): string {
  return SOURCE_NAMES[id] ?? id
}

/**
 * 删除理由的一句话文案，必须短。
 *
 * 上限 8 个字：审核页橙色区那一列只有 130px，再长就被截成「已退款，与原…」，
 * 用户看不到结论。`tests/ui-format.test.ts` 有断言盯着长度。
 */
export const DROP_REASON_TEXT: Record<DropReason, string> = {
  refunded: '已退款并抵消',
  closed: '交易关闭',
  transfer: '转账不计收支',
  card_repay: '信用卡还款',
  wealth: '理财申赎',
  coupon: '优惠券抵扣',
  duplicate: '重复导入',
  invalid: '交易失败',
  reversal: '冲正记录',
  self_transfer: '本人账户互转',
}

export function dropReasonText(reason: DropReason | undefined): string {
  if (!reason) return ''
  return DROP_REASON_TEXT[reason] ?? reason
}

export const FLOW_NAMES: Record<FlowType, string> = {
  expense: '支出',
  income: '收入',
  refund: '退款',
  transfer: '转账',
}
