import { describe, expect, it } from 'vitest'

import {
  FREE_MERCHANT_RULES,
  countUserMerchantRules,
  judgeRuleQuota,
  ruleQuotaStatus,
} from '../src/core/classify/quota'
import type { Rule } from '../src/core/model/types'

// ============================================================
// 测试数据工厂
// ============================================================

function merchantRule(id: string, overrides: Partial<Rule> = {}): Rule {
  return {
    id,
    scope: { type: 'merchant', value: '星巴克' },
    action: 'categorize',
    categoryId: 'cat_food',
    origin: 'user',
    hitCount: 0,
    priority: 100,
    enabled: true,
    ...overrides,
  }
}

/** 造 n 条用户记的商户规则 */
function rules(n: number): Rule[] {
  return Array.from({ length: n }, (_, index) => merchantRule(`rule_merchant_${index}`))
}

// ============================================================
// 计数
// ============================================================

describe('countUserMerchantRules', () => {
  it('只数用户记的商户规则', () => {
    const all: Rule[] = [
      merchantRule('a'),
      merchantRule('b', { origin: 'builtin' }),
      merchantRule('c', { origin: 'imported' }),
      merchantRule('d', { scope: { type: 'keyword', value: '咖啡' } }),
      merchantRule('e', { scope: { type: 'amount', minCents: 100 } }),
    ]
    expect(countUserMerchantRules(all)).toBe(1)
  })

  it('停用的规则照样占额度：它还在文件里，随时能重新启用', () => {
    expect(countUserMerchantRules([merchantRule('a', { enabled: false })])).toBe(1)
  })

  it('一行规则都没有时是 0', () => {
    expect(countUserMerchantRules([])).toBe(0)
  })
})

// ============================================================
// 判一次「记住这个商户」
// ============================================================

describe('judgeRuleQuota', () => {
  it('没满额就正常放行，不碰批次标记', () => {
    const res = judgeRuleQuota({
      rules: rules(49),
      ruleId: 'rule_merchant_new',
      batchId: 'batch_a',
      paid: false,
      overflowBatchId: null,
    })
    expect(res.verdict).toBe('ok')
    expect(res.overflowBatchId).toBeNull()
  })

  it('刚好 50 条时，下一条就已经算超额', () => {
    const res = judgeRuleQuota({
      rules: rules(FREE_MERCHANT_RULES),
      ruleId: 'rule_merchant_new',
      batchId: 'batch_a',
      paid: false,
      overflowBatchId: null,
    })
    expect(res.verdict).toBe('granted')
    expect(res.overflowBatchId).toBe('batch_a')
  })

  it('同一批里后面再勾的也全部放行，不再逐条拦', () => {
    const res = judgeRuleQuota({
      rules: rules(53),
      ruleId: 'rule_merchant_other',
      batchId: 'batch_a',
      paid: false,
      overflowBatchId: 'batch_a',
    })
    expect(res.verdict).toBe('granted')
    expect(res.overflowBatchId).toBe('batch_a')
  })

  it('换到下一批就拦下', () => {
    const res = judgeRuleQuota({
      rules: rules(53),
      ruleId: 'rule_merchant_other',
      batchId: 'batch_b',
      paid: false,
      overflowBatchId: 'batch_a',
    })
    expect(res.verdict).toBe('blocked')
    expect(res.overflowBatchId).toBe('batch_a')
  })

  it('高级版永远放行，不记批次', () => {
    const res = judgeRuleQuota({
      rules: rules(500),
      ruleId: 'rule_merchant_new',
      batchId: 'batch_b',
      paid: true,
      overflowBatchId: 'batch_a',
    })
    expect(res.verdict).toBe('ok')
    expect(res.overflowBatchId).toBe('batch_a')
  })

  it('改一个已经有规则的商户不算新增：满额也不拦', () => {
    const res = judgeRuleQuota({
      rules: rules(60),
      ruleId: 'rule_merchant_3',
      batchId: 'batch_b',
      paid: false,
      overflowBatchId: 'batch_a',
    })
    expect(res.verdict).toBe('reuse')
    expect(res.overflowBatchId).toBe('batch_a')
  })

  it('删到 49 条之后恢复正常，不再拦', () => {
    const res = judgeRuleQuota({
      rules: rules(49),
      ruleId: 'rule_merchant_new',
      batchId: 'batch_b',
      paid: false,
      overflowBatchId: 'batch_a',
    })
    expect(res.verdict).toBe('ok')
  })
})

// ============================================================
// 满额三态：UI 的横幅与勾选框靠它决定放行 / 拦截
// ============================================================

function status(n: number, batchId: string, overflow: string | null, paid = false) {
  return ruleQuotaStatus({ rules: rules(n), batchId, paid, overflowBatchId: overflow })
}

describe('ruleQuotaStatus', () => {
  it('没满额时四态全关', () => {
    expect(status(49, 'batch_b', 'batch_a')).toEqual({
      used: 49,
      full: false,
      granted: false,
      blocked: false,
    })
  })

  it('刚满额、从没放行过：本批第一次超额仍要放行，不能拦', () => {
    const s = status(50, 'batch_b', null)
    expect(s.full).toBe(true)
    expect(s.granted).toBe(false)
    // 这正是之前 UI 里两态判断写错的地方：!granted 被当成「该拦」
    expect(s.blocked).toBe(false)
  })

  it('本批已经放行过：继续放行', () => {
    const s = status(51, 'batch_b', 'batch_b')
    expect(s.granted).toBe(true)
    expect(s.blocked).toBe(false)
  })

  it('换了一批：拦', () => {
    const s = status(51, 'batch_c', 'batch_b')
    expect(s.granted).toBe(false)
    expect(s.blocked).toBe(true)
  })

  it('已付费：不看满额，也不拦', () => {
    const s = status(80, 'batch_c', 'batch_b', true)
    expect(s.full).toBe(false)
    expect(s.blocked).toBe(false)
  })
})
