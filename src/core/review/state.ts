import type { Decision, ReviewTier, Txn } from '../model/types'
import { tierOf } from './tier'

/**
 * 审核页「什么时候必须按 result 重新同步」的纯逻辑。
 *
 * 只看 result 引用是不够的：AI 认商户 / 复核不会新建 ImportResult，
 * 而是在同一个 result 上把 txns / decisions 整体换成新数组
 * （`applySuggestions` 对被改过的行返回新对象）。只比 result 的话页面
 * 会停在 AI 之前——用户随后改的分类写进旧对象，提交却拿 `result.txns`，
 * 改动静默丢失（P0-2）；复核标出的冲突行也还按旧档位留在绿区被自动确认（P1-9）。
 */

/** 渲染用的最小批次形状：只要两个数组，不依赖 pipeline 的具体类型 */
export interface ReviewSource {
  txns: readonly Txn[]
  decisions: readonly Decision[]
}

/** 页面当前是按哪一份 result、哪两个数组画出来的 */
export interface ReviewRendered<R extends ReviewSource> extends ReviewSource {
  result: R
}

/**
 * 数组换了就得重建。
 *
 * 用户改字段不会换数组（改的是对象里的属性），所以比较引用不会让页面
 * 每敲一个键就重排；只有切批次和 AI 整体替换会命中。
 */
export function needsRebuild<R extends ReviewSource>(
  rendered: ReviewRendered<R> | null,
  result: R,
): boolean {
  if (rendered === null) return true
  return (
    rendered.result !== result ||
    rendered.txns !== result.txns ||
    rendered.decisions !== result.decisions
  )
}

/** 记下这一屏是按哪份 result / 哪两个数组画的 */
export function markRendered<R extends ReviewSource>(result: R): ReviewRendered<R> {
  return { result, txns: result.txns, decisions: result.decisions }
}

/** 重建后页面要用的整份状态 */
export interface ReviewSnapshot {
  /** decision 对象与 result.decisions 共用：改完能写回提交的那份 */
  decisions: Decision[]
  decisionByTxnId: Map<string, Decision>
  /** txn 对象与 result.txns 共用 */
  txns: Map<string, Txn>
  /** 重建这一刻的档位，之后用户改动作也不跳档 */
  tiers: Map<string, ReviewTier>
}

export function buildReviewSnapshot(result: ReviewSource): ReviewSnapshot {
  const decisions = [...result.decisions]
  const decisionByTxnId = new Map<string, Decision>()
  const tiers = new Map<string, ReviewTier>()

  for (const decision of decisions) {
    decisionByTxnId.set(decision.txnId, decision)
    tiers.set(decision.txnId, tierOf(decision))
  }

  const txns = new Map<string, Txn>()
  for (const txn of result.txns) txns.set(txn.id, txn)

  return { decisions, decisionByTxnId, txns, tiers }
}
