/**
 * 从用户在审核页做的一次改动里学出一条规则。
 *
 * 用户的原话是「改过的别再问一遍」：这次把某个商户选成购物，下一批同商户
 * 的账就该直接落在购物上，而不是让他在几百笔里再找一次。
 *
 * 纯函数，无 IO：产出的规则由调用方交给 `repo.putRule`。
 *
 * 只学「对下一批也成立」的东西：
 * - 分类、删 / 留、商户改名 —— 这三件事换个批次还是同一个答案，学。
 * - 金额、日期、时间、备注 —— 只对当前这一笔成立，学了下批就是错的，不学。
 * - 合并 —— 依赖另一笔的具体金额和日期，换个批次配不上，不学。
 */

import { sha1Hex } from '../util/sha1'

import type { Decision, DropReason, ReviewAction, Rule, Txn } from '../model/types'

/** 用户在编辑弹窗里改过的字段。没出现的键表示这次没动它 */
export interface EditPatch {
  action?: ReviewAction
  categoryId?: string
  subCategoryId?: string
  merchant?: string
}

export interface LearnInput {
  txn: Txn
  /** 改动前的判定，用来判断「变了没有」 */
  before: Decision
  after: EditPatch
}

/** 没记规则的原因，由 UI 映射成人话 */
export type LearnSkip = 'no-change' | 'not-a-rule-field' | 'no-stable-scope'

export interface LearnResult {
  rules: Rule[]
  skipped?: LearnSkip
}

/**
 * 用户亲手定的规则优先于内置规则（内置是 0，导入的是 50）。
 *
 * 同一优先级里 `matchRule` 按 id 升序取第一条，所以同一个商户的
 * 「分类」和「删除」两条规则不会互相抢——它们动作不同，按动作分别匹配。
 */
const RULE_PRIORITY = 100

function ruleId(action: Rule['action'], scopeValue: string): string {
  return `rule_learn_${action}_${sha1Hex(scopeValue).slice(0, 12)}`
}

/** 能当规则身份的 scope：金额区间没有字符串可哈希，规则不会挂它 */
type ValueScope = { type: 'merchant' | 'keyword'; value: string }

/**
 * 规则挂在谁身上。
 *
 * 优先商户名：同一个商户的下一批账要能命中。
 * 商户名是空的时候退到订单号——这种账往往是银行流水，商户名一栏只有
 * 一串号码，按商户聚不起来，但订单号是稳定的。
 */
function scopeOf(txn: Txn): ValueScope | null {
  const merchantKey = txn.merchantKey.trim()
  if (merchantKey !== '') return { type: 'merchant', value: merchantKey }

  const externalId = typeof txn.externalId === 'string' ? txn.externalId.trim() : ''
  if (externalId !== '') return { type: 'keyword', value: externalId }

  return null
}

/**
 * 用户手动删一笔时记什么理由。
 *
 * 优先沿用系统原来的理由：用户只是不同意「删」这个结论，理由往往还是对的。
 * 手上没有理由时按钱的流向猜：转账类记 transfer，其余记 invalid
 * （「这笔不该记」是用户点删除时最接近的心声）。
 */
function dropReasonOf(txn: Txn, before: Decision): DropReason {
  if (before.dropReason !== undefined) return before.dropReason
  if (txn.flowType === 'transfer') return 'transfer'
  return 'invalid'
}

/** 一条规则的骨架，省掉每个分支都写一遍的字段 */
function baseRule(action: Rule['action'], scope: ValueScope): Rule {
  return {
    id: ruleId(action, scope.value),
    scope,
    action,
    categoryId: undefined,
    origin: 'user',
    hitCount: 0,
    priority: RULE_PRIORITY,
    enabled: true,
  }
}

/** 分类有没有真的变：清空分类不算改（那是「我还没想好」），不学 */
function categoryChanged(txn: Txn, after: EditPatch): boolean {
  const next = after.categoryId === undefined ? undefined : after.categoryId.trim()
  if (next !== undefined && next !== '' && next !== (txn.categoryId ?? '')) return true

  const nextSub = after.subCategoryId === undefined ? undefined : after.subCategoryId.trim()
  if (nextSub !== undefined && nextSub !== '' && nextSub !== (txn.subCategoryId ?? '')) return true

  return false
}

/**
 * 改动里有没有「值得学」的内容。
 *
 * 和 `learnFromEdit` 分开是为了让 `skipped` 说得准：改了但学不了（合并、
 * 待定、清空分类）和根本没改，是两件事，UI 上提示不一样。
 */
function hasLearnableContent(txn: Txn, before: Decision, after: EditPatch): boolean {
  if (categoryChanged(txn, after)) return true

  const nextAction = after.action
  if (nextAction !== undefined && nextAction !== before.action) {
    if (nextAction === 'drop') return true
    if (nextAction === 'accept' && (before.action === 'drop' || before.action === 'unknown')) return true
  }

  const nextMerchant = after.merchant === undefined ? undefined : after.merchant.trim()
  if (nextMerchant !== undefined && nextMerchant !== '' && nextMerchant !== txn.merchant) return true

  return false
}

/**
 * 用户到底动没动东西。
 *
 * 必须逐字段跟现值比：弹窗保存时会把所有字段一起递进来，
 * 只按「字段出现过」判断，点开看一眼再保存也会被当成改动。
 */
function touchedAnything(txn: Txn, before: Decision, after: EditPatch): boolean {
  if (after.action !== undefined && after.action !== before.action) return true

  if (after.categoryId !== undefined && after.categoryId.trim() !== (txn.categoryId ?? '')) {
    return true
  }
  if (after.subCategoryId !== undefined && after.subCategoryId.trim() !== (txn.subCategoryId ?? '')) {
    return true
  }

  const nextMerchant = after.merchant === undefined ? undefined : after.merchant.trim()
  if (nextMerchant !== undefined && nextMerchant !== txn.merchant) return true

  return false
}

export function learnFromEdit(input: LearnInput): LearnResult {
  const { txn, before, after } = input

  if (!hasLearnableContent(txn, before, after)) {
    return { rules: [], skipped: touchedAnything(txn, before, after) ? 'not-a-rule-field' : 'no-change' }
  }

  const scope = scopeOf(txn)
  if (scope === null) return { rules: [], skipped: 'no-stable-scope' }

  const rules: Rule[] = []

  // 1. 分类：用户选了哪个就记哪个，下次同商户直接落这个分类
  if (categoryChanged(txn, after)) {
    const categoryId = (after.categoryId ?? txn.categoryId ?? '').trim()
    if (categoryId !== '') {
      const rule = baseRule('categorize', scope)
      rule.categoryId = categoryId
      const subCategoryId = (after.subCategoryId ?? txn.subCategoryId ?? '').trim()
      if (subCategoryId !== '') rule.subCategoryId = subCategoryId
      rules.push(rule)
    }
  }

  // 2. 动作：删 / 留
  const nextAction = after.action
  if (nextAction !== undefined && nextAction !== before.action) {
    if (nextAction === 'drop') {
      const rule = baseRule('drop', scope)
      rule.dropReason = dropReasonOf(txn, before)
      rules.push(rule)
    } else if (
      nextAction === 'accept' &&
      (before.action === 'drop' || before.action === 'unknown')
    ) {
      // 反向规则：下批同样的账别再替我删 / 别再当疑似重复
      rules.push(baseRule('keep', scope))
    }
  }

  // 3. 商户改名：账单原文名不可读时，用户改一次，以后都按新名显示
  const nextMerchant = after.merchant === undefined ? undefined : after.merchant.trim()
  if (nextMerchant !== undefined && nextMerchant !== '' && nextMerchant !== txn.merchant) {
    const rule = baseRule('rename_merchant', scope)
    rule.renameTo = nextMerchant
    rules.push(rule)
  }

  return { rules }
}
