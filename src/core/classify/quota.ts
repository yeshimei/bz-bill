/**
 * 商户规则配额（纯核心）。
 *
 * 基础版最多记 50 条用户自己写的商户规则；满了之后**本批仍全部放行**，
 * 下一批再点「记住这个商户」才拦。
 *
 * 为什么本批放行、不逐条拦：一批导入里往往有好几个新商户，记到一半停下，
 * 这批规则就是残的——同样的商户下次还是不识别，比不给记更糟。
 *
 * 纯函数，无 IO：数几条规则、这条是不是新增，都由调用点把 `Rule[]` 递进来。
 */

import type { Rule } from '../model/types'

/** 基础版最多能记多少条商户规则 */
export const FREE_MERCHANT_RULES = 50

/** 现在算不算满额 */
export function countUserMerchantRules(rules: Rule[]): number {
  let count = 0
  for (const rule of rules) {
    // 内置与导入的规则不占用户额度：它们是插件自己带的，不是用户记的
    if (rule.origin !== 'user') continue
    if (rule.scope.type !== 'merchant') continue
    count += 1
  }
  return count
}

export type RuleQuotaVerdict = 'ok' | 'reuse' | 'granted' | 'blocked'

export interface RuleQuotaInput {
  rules: Rule[]
  /** 这次要写的规则 id */
  ruleId: string
  /** 当前待审批次 */
  batchId: string
  /** 是否已激活高级版 */
  paid: boolean
  /** 已经放行过的批次（null = 从没放行过） */
  overflowBatchId: string | null
}

export interface RuleQuotaResult {
  verdict: RuleQuotaVerdict
  overflowBatchId: string | null
}

/**
 * 判一次「记住这个商户」。
 *
 * 四种结论：
 *   reuse   —— 这条规则已经存在，改分类而已，不涨额度、永不拦
 *   ok      —— 没满额，或者已激活高级版
 *   granted —— 满额，但这一批是（或已经是）放行批，照记，并记住这一批
 *   blocked —— 满额，且换批了：转高级版对照表
 */
export function judgeRuleQuota(input: RuleQuotaInput): RuleQuotaResult {
  const { rules, ruleId, batchId, paid, overflowBatchId } = input

  // 先判覆盖：同一商户反复确认只会改同一条，不算新增
  if (rules.some((rule) => rule.id === ruleId)) {
    return { verdict: 'reuse', overflowBatchId }
  }

  if (paid) return { verdict: 'ok', overflowBatchId }

  if (countUserMerchantRules(rules) < FREE_MERCHANT_RULES) {
    return { verdict: 'ok', overflowBatchId }
  }

  // 满额：本批第一次遇到就放行并落下批号，此后本批都算数
  if (overflowBatchId === null || overflowBatchId === batchId) {
    return { verdict: 'granted', overflowBatchId: batchId }
  }

  return { verdict: 'blocked', overflowBatchId }
}
