/**
 * 用户规则匹配。纯函数，无 IO。
 *
 * 命中顺序：enabled → priority 降序 → 同 priority 按 id 升序，返回第一条命中的规则。
 */

import type { Rule, RuleScope, Txn } from '../model/types'

/** keyword / regex 的匹配文本：merchant + description + note。 */
function searchableText(txn: Txn): string {
  return [txn.merchant, txn.description, txn.note]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' ')
}

function scopeMatches(scope: RuleScope, txn: Txn, text: string): boolean {
  switch (scope.type) {
    // merchantKey 已归一化为小写，规则值同样小写后比较
    case 'merchant':
      return txn.merchantKey.toLowerCase().includes(scope.value.toLowerCase())

    case 'keyword':
      return text.includes(scope.value)

    // 正则非法时跳过该规则，绝不抛错
    case 'regex':
      try {
        return new RegExp(scope.value).test(text)
      } catch {
        return false
      }

    // 金额区间为闭区间，边界值算命中
    case 'amount': {
      if (scope.minCents !== undefined && txn.amountCents < scope.minCents) return false
      if (scope.maxCents !== undefined && txn.amountCents > scope.maxCents) return false
      return true
    }

    default:
      return false
  }
}

export function matchRule(txn: Txn, rules: Rule[]): Rule | null {
  const ordered = rules
    .filter((rule) => rule.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  const text = searchableText(txn)
  for (const rule of ordered) {
    if (scopeMatches(rule.scope, txn, text)) return rule
  }
  return null
}
