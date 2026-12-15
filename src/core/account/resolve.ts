/**
 * 支付方式 → 账户（纯函数）。
 *
 * 「所有钱都在一个口袋」是 M0 的占位实现。真实账单里支付方式这一列已经
 * 写得很清楚：零钱、余额宝、花呗、招商银行(1234)。把它归档成账户，
 * 至少能回答「这个月花呗花了多少」「哪张卡花得最多」，也为以后的余额对账
 * 留好位置——但**不做复式记账**，一进一出仍然是单边流水。
 *
 * 认不出的支付方式一律落 `acct_external`：宁可显示「未识别」，
 * 也不要把「某某钱包」瞎猜成储蓄卡。
 */

import { sha1Hex } from '../util/sha1'

import { currentCurrency } from '../ledger/currency'

import type { Account, AccountKind, SourceId } from '../model/types'

export interface ResolvedAccount extends Account {
  /** 命中的规则来源，排查用 */
  origin: 'rule' | 'source' | 'fallback'
}

/**
 * 有固定名字的内置账户。展示名按界面语言现取（`i18n/labels.ts`），
 * 账本里只存 id——名字不是数据。
 */
export const BUILTIN_ACCOUNT_IDS = [
  'acct_external',
  'acct_wechat_wallet',
  'acct_alipay_wallet',
  'acct_credit_huabei',
  'acct_credit_baitiao',
  'acct_alipay_yuebao',
  'acct_wechat_lingqiantong',
  'acct_cash',
] as const

const EXTERNAL: ResolvedAccount = {
  id: 'acct_external',
  name: '未识别',
  kind: 'external',
  currency: currentCurrency(),
  archived: false,
  origin: 'fallback',
}

const SOURCE_DEFAULT: Partial<Record<SourceId, { id: string; name: string }>> = {
  wechat: { id: 'acct_wechat_wallet', name: '微信零钱' },
  alipay: { id: 'acct_alipay_wallet', name: '支付宝余额' },
}

function wallet(id: string, name: string, kind: AccountKind, origin: 'rule' | 'source'): ResolvedAccount {
  return { id, name, kind, currency: currentCurrency(), archived: false, origin }
}

/** 从 `招商银行(1234)` / `招商银行 1234` 里取尾号 */
function tail4Of(text: string): string | undefined {
  const match = /[(（\s](\d{4})[)）\s]?$/.exec(text.trim())
  return match?.[1]
}

/**
 * 组合支付：记账本用「|」拼多个渠道，交易明细用「&」拼立减 / 红包。
 * 至少两段非空才算是把一笔钱拆到了多个渠道 / 优惠上。
 */
export function isCombinedPayMethod(payMethod: string | undefined): boolean {
  const parts = (payMethod ?? '')
    .split(/[|&]/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  return parts.length >= 2
}

export function resolveAccount(payMethod: string | undefined, source: SourceId): ResolvedAccount {
  // 组合支付只按第一个（实际付款的那个）归档——`中国银行储蓄卡(2915)&中国银行立减金`
  // 不先拆的话尾号会被折扣后缀挡住，整张卡落进「未识别」。
  const primary = (payMethod ?? '').split(/[|&]/)[0]?.trim() ?? ''
  // 全角括号统一成半角：`招商银行（1234）` 和 `招商银行(1234)` 是同一张卡，
  // 不统一的话 sha1 算出两个 id，账户列表里会冒出两张一模一样的卡。
  const text = primary.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')

  if (text === '') {
    const fallback = SOURCE_DEFAULT[source]
    if (fallback !== undefined) return wallet(fallback.id, fallback.name, 'wallet', 'source')
    return { ...EXTERNAL }
  }

  if (/花呗|白条|信用卡/.test(text)) {
    if (text.includes('花呗')) return wallet('acct_credit_huabei', '花呗', 'credit', 'rule')
    if (text.includes('白条')) return wallet('acct_credit_baitiao', '京东白条', 'credit', 'rule')
    // 信用卡按「银行 + 尾号」区分：少了尾号会把所有卡并成一个，
    // 多了尾号在括号里又会让同一张卡因写法不同而分裂。
    const tail4 = tail4Of(text)
    const bank = text.replace(/\(.*$/, '')
    const id =
      tail4 === undefined
        ? `acct_credit_${slug(bank)}`
        : `acct_credit_${slug(bank)}_${tail4}`
    return wallet(id, primary, 'credit', 'rule')
  }

  if (text.includes('余额宝')) return wallet('acct_alipay_yuebao', '余额宝', 'invest', 'rule')
  if (text.includes('零钱通')) return wallet('acct_wechat_lingqiantong', '零钱通', 'invest', 'rule')
  if (text.includes('零钱')) return wallet('acct_wechat_wallet', '微信零钱', 'wallet', 'rule')
  if (text.includes('余额')) return wallet('acct_alipay_wallet', '支付宝余额', 'wallet', 'rule')
  if (text.includes('现金')) return wallet('acct_cash', '现金', 'cash', 'rule')
  // 付款方式下拉里的通用写法：支付宝 → 支付宝余额，微信 / 微信支付 → 微信零钱。
  // 必须放在「花呗 / 余额宝 / 零钱通 / 零钱 / 余额」之后，更具体的渠道名优先。
  if (text.includes('支付宝')) return wallet('acct_alipay_wallet', '支付宝余额', 'wallet', 'rule')
  if (text.includes('微信')) return wallet('acct_wechat_wallet', '微信零钱', 'wallet', 'rule')

  const tail4 = tail4Of(primary)
  if (tail4 !== undefined) {
    return {
      id: `acct_bank_${sha1Hex(text.slice(0, 12)).slice(0, 8)}_${tail4}`,
      name: primary,
      kind: 'debit',
      institution: primary.replace(/[(（].*$/, ''),
      tail4,
      currency: currentCurrency(),
      archived: false,
      origin: 'rule',
    }
  }

  // 只有银行名、没有卡号尾号的（记账本导出成 `中国农业银行`）：仍归储蓄卡，
  // 只是同一家银行的多张卡分不开，账户名就用原名，不落「未识别」。
  if (/银行|储蓄卡|借记卡/.test(text)) {
    return {
      id: `acct_bank_${sha1Hex(text.slice(0, 12)).slice(0, 8)}`,
      name: primary,
      kind: 'debit',
      institution: primary.replace(/[(（].*$/, ''),
      currency: currentCurrency(),
      archived: false,
      origin: 'rule',
    }
  }

  // 有支付方式但认不出：保留原名，进「未识别」账户，不猜类型
  return { ...EXTERNAL }
}

function slug(text: string): string {
  return sha1Hex(text).slice(0, 8)
}
