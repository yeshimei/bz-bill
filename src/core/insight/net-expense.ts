/**
 * 净支出口径（纯函数，无 IO）。
 *
 * 退款大于支出的月份，净额是负的：必须如实说成「退回来」，不能取绝对值
 * 写成「花了」。分析页、月报、AI 摘要、首页四处共用这一处判定与措辞，
 * 避免同一个净退款月在不同页面被讲成两个故事。
 */

import { t } from '../../i18n/strings'
import { centsToYuan } from '../normalize/money'

export interface NetExpense {
  /** true：净退款月（退款 > 支出），`amount` 是退回金额的绝对值 */
  isRefundMonth: boolean
  /** 净额原数（分），负数表示净退款；不参与展示拼接，留给需要判号的调用方 */
  netCents: number
  /** 渲染好的金额文本（绝对值，两位小数），不含单位 */
  amount: string
  /** 完整措辞：正「花了 {amount}」，负「退回来 {amount}」 */
  text: string
}

/**
 * 净额 → 展示口径。
 *
 * `formatAmount` 默认走纯两位小数（月报 / AI 摘要用）；UI 可注入带千分位的
 * 格式化。判定（是不是退款月）与措辞模板永远在这里，调用方不许自己再判号。
 */
export function netExpenseOf(
  cents: number,
  formatAmount: (absCents: number) => string = centsToYuan,
): NetExpense {
  const abs = Math.abs(Math.trunc(cents))
  const amount = formatAmount(abs)
  if (cents < 0) {
    return {
      isRefundMonth: true,
      netCents: cents,
      amount,
      text: t('netExpense.refund', { amount }),
    }
  }
  return {
    isRefundMonth: false,
    netCents: cents,
    amount,
    text: t('netExpense.spent', { amount }),
  }
}
