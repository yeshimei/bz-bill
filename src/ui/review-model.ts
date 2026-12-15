/**
 * 审核页明细行的「两行文字」怎么拼。
 *
 * 用户原话是「这种不能显示更有意义的信息吗」——原来那一行只有
 * `XP22251222161003467270280…` 这样的订单号。现在按这个优先级取：
 *
 *   1. 平台状态里有「退款」→ 直接把状态写出来（这类账最容易看漏）
 *   2. 自己写的备注 → 「房租」「押金」比任何字段都准
 *   3. 商户名跟卡头不一样 → 写商户名（一张卡里混了别家，得让人看见）
 *   4. 状态里有「到账」→ 写状态
 *   5. 有分类 → 写分类名（支付宝那一列分类，比订单尾号有用）
 *   6. 有订单号 → 只取末四位（够定位，又不占满一行）
 *   7. 都不行 → 破折号
 *
 * 纯函数，只依赖传入的 txn / decision / 卡名 / 分类名。
 */

import { categoryDeviated } from '../core/classify/deviation'
import type { Decision, Entry, ReviewAction, ReviewState, Rule, Txn } from '../core/model/types'
import { t } from '../i18n/strings'

import { entrySignedAmountText, formatShortTime, payMethodDisplayText } from './format'

export interface ReviewLineModel {
  txnId: string
  /** `12-31 09:03` */
  dateText: string
  title: string
  sub: string
  amountText: string
  isIncome: boolean
  /** 退款行：标题上色，扫一眼能挑出来 */
  isWarn: boolean
  action: ReviewAction
  /** 确认状态：红档据此显示「已选：以哪边为准」 */
  state: ReviewState
  /** 退款行手动挂接的按钮文案；不传表示这一行没有挂接入口 */
  refundLink?: string
  /** 分类被手改成与系统判定不同：审核页给一条紧凑提醒 */
  categoryChanged: boolean
}

export interface LineModelInput {
  txn: Txn
  decision: Decision
  /** 卡头显示的名字；行里的商户名跟它一样就不再重复 */
  ownerName: string
  /** categoryId 解析出来的中文名，解析不出来传空串 */
  categoryLabel: string
  rules: Rule[]
}

/** 平台状态里带「退款」的都算退款行，包括「部分退款(¥37.52)」 */
export function isRefundLine(txn: Txn): boolean {
  return /退款/.test(txn.sourceStatus ?? '')
}

function titleOf(input: LineModelInput): string {
  const { txn, ownerName, categoryLabel } = input
  const state = txn.sourceStatus ?? ''

  if (isRefundLine(txn)) return state

  // 自己写的备注比任何字段都准：转账卡里「房租」「押金」全靠它区分
  const note = (txn.note ?? '').trim()
  if (note !== '') return note

  const who = txn.merchant.trim()
  if (who !== '' && who !== ownerName) return who

  if (/到账/.test(state)) return state

  // 分类名先于订单尾号：支付宝的「餐饮美食」一眼能懂，「订单 9102」谁也认不出
  if (categoryLabel !== '') return categoryLabel

  // 往来行不带分类，「订单 0003」比不写还难认：写明是转账加日期，至少能对上人
  if (txn.flowType === 'transfer') {
    return `${t('flow.transfer')} · ${txn.occurredAt.slice(5, 10)}`
  }

  const order = typeof txn.externalId === 'string' ? txn.externalId.trim() : ''
  if (order !== '') return t('revi.line.orderTail', { tail: order.slice(-4) })

  return '—'
}

function subOf(txn: Txn): string {
  const pay = payMethodDisplayText(txn.payMethod)
  if (pay !== '') return pay

  const type = (txn.tradeType ?? '').trim()
  // 「其他」等于没说，不占这一行
  return type !== '' && type !== '其他' ? type : ''
}

export function lineModel(input: LineModelInput): ReviewLineModel {
  const { txn, decision, rules } = input
  const income = txn.flowType === 'income' || txn.flowType === 'refund'

  return {
    txnId: txn.id,
    dateText: formatShortTime(txn.occurredAt),
    title: titleOf(input),
    sub: subOf(txn),
    // 金额带币种：这一行没有表头，光一个「1.21」看不出是钱；
    // 外币行必须写 USD 而不是 ¥，否则审核时会把美元当人民币确认。
    amountText: entrySignedAmountText(txn),
    isIncome: income,
    isWarn: isRefundLine(txn),
    action: decision.action,
    state: decision.state,
    categoryChanged: categoryDeviated(txn as Entry, rules),
  }
}
