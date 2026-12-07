/**
 * 把用户规则应用到导入产出的一笔判定上。
 *
 * `learn.ts` 负责「记住」，这里负责「下次真的按记住的做」。
 * 两条规则落在同一笔上是常态（改过名、又选过分类），各改各的字段，互不覆盖。
 *
 * 纯函数，无 IO。
 */

import { matchRuleOf } from '../classify/rules'

import type { Decision, Rule, Txn } from '../model/types'

export interface AppliedRules {
  /** 改名后的交易；没改名时是同一个对象 */
  txn: Txn
  /** 改写后的判定；没命中时是同一个对象 */
  decision: Decision
  /** 命中的规则 id，UI 用它显示「按你的规则」 */
  matched: string[]
}

/**
 * 用户规则命中后置为「已确认」。
 *
 * 用户上一批已经亲手做过这个决定，这一批再拦一次就是让他重复劳动——
 * 那正是他要摆脱的事。留 `origin: 'user'` 是为了界面上还能看出
 * 「这条不是我判的，是你上次定的」，随时可以点回去改。
 */
function confirmedByUser(decision: Decision): Decision {
  return {
    ...decision,
    origin: 'user',
    confidence: 1,
    state: 'confirmed',
  }
}

export function applyUserRules(txn: Txn, decision: Decision, rules: Rule[]): AppliedRules {
  if (rules.length === 0) return { txn, decision, matched: [] }

  const matched: string[] = []
  let nextTxn = txn
  let next = decision

  // 改名先算：规则是按原来的商户名写下的，匹配必须用改之前的 txn
  const rename = matchRuleOf(txn, rules, 'rename_merchant')
  if (rename !== null && rename.renameTo !== undefined && rename.renameTo !== '') {
    matched.push(rename.id)
    nextTxn = { ...nextTxn, merchant: rename.renameTo }
  }

  const keep = matchRuleOf(txn, rules, 'keep')
  const drop = matchRuleOf(txn, rules, 'drop')

  if (keep !== null) {
    matched.push(keep.id)
    next = confirmedByUser({ ...next, action: 'accept' })
    // 上一轮的删除理由和候选必须清干净：留着的话分档仍会把这一笔算成
    // 「有候选 / 待处理」，用户看到的还是那个红色或黄色，等于没生效。
    delete next.dropReason
    delete next.issueGroup
    delete next.candidates
  } else if (drop !== null) {
    matched.push(drop.id)
    next = confirmedByUser({ ...next, action: 'drop' })
    if (drop.dropReason !== undefined) next.dropReason = drop.dropReason
    delete next.issueGroup
  }

  return { txn: nextTxn, decision: next, matched }
}
