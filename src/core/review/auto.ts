/**
 * 自动判定层：把「口径写在平台字段里、没有二义」的往来直接定下来。
 *
 * 审核页的橙档原本是「转账一律要人看一眼」。真实账单里这类行占四成，
 * 而其中绝大多数是零钱提现、余额宝申赎、几块钱的收款码——每笔都问，
 * 用户只会一路点「全部确认」，等于没审。
 *
 * 这里只自动判**有把握**的：
 * - 账户划转（提现 / 充值 / 理财 / 还款）→ 不计收支
 * - 长尾散人（单笔 < ¥100、凑不出一张卡）→ 不计收支
 * - 平台结算噪音（< ¥20）→ 不计收支
 * - 收款码 / 群收款只有进账 → 收入
 * - 红包只有一边 → 按那一边
 * - 个人单边、总额 ≤ ¥1,000、不涉及押金与房租 → 按方向
 *
 * 仍然留给人判的：双向转账（要不要按净额）、房东与居住开销、
 * 押金 / 借款这类本金、单边大额（可能是借款或代付）。
 *
 * 纯函数，无 IO。
 */

import type { Decision, FlowType, Txn } from '../model/types'
import { buildTransferCards, type TransferCard } from './counterparty'

/** 与 pane-groups 的橙档归属保持同一口径 */
const TRANSFER_REASONS: readonly string[] = ['transfer', 'wealth', 'card_repay', 'self_transfer']

/** 单边个人往来自动判的上限：超过它可能是借款 / 代付，必须问 */
const PERSON_AUTO_MAX_CENTS = 100_000
/** 与 counterparty 的平台噪音阈值一致 */
const PLATFORM_NOISE_CENTS = 2_000
/** 与 counterparty 的小额组阈值一致 */
const SMALL_GROUP_CENTS = 2_000

export interface AutoOutcome {
  /** 判成什么流向；null 表示维持「不计收支」 */
  flow: FlowType | null
  action: 'accept' | 'drop'
}

function totalOf(card: TransferCard): number {
  let cents = 0
  for (const row of card.rows) cents += row.amountCents
  return cents
}

/** 一张卡能不能直接定；不能就返回 null，留给用户 */
function verdictOf(card: TransferCard): AutoOutcome | null {
  const drop: AutoOutcome = { flow: null, action: 'drop' }

  if (card.kind === 'account') return drop
  if (card.kind === 'longtail') return drop

  if (card.kind === 'platform') {
    if (totalOf(card) < PLATFORM_NOISE_CENTS) return drop
    if (card.advice === 'income' && card.inCents > 0 && card.outCents === 0) {
      return { flow: 'income', action: 'accept' }
    }
    return null
  }

  if (card.kind === 'collect') {
    return card.advice === 'income' ? { flow: 'income', action: 'accept' } : null
  }

  if (card.kind === 'redpacket') {
    if (card.advice === 'expense' || card.advice === 'income') {
      return { flow: card.advice, action: 'accept' }
    }
    return null
  }

  // 个人：本金与居住开销是「钱要不要还回来」的问题，不能按方向一刀切
  if (card.principalCents > 0) return null
  if (card.rows.some((row) => row.principal || row.living)) return null
  if (card.reason === 'landlord') return null

  const bothWays = card.outCents > 0 && card.inCents > 0
  if (bothWays) return null
  if (totalOf(card) >= PERSON_AUTO_MAX_CENTS) return null

  if (card.advice === 'expense') return { flow: 'expense', action: 'accept' }
  if (card.advice === 'income') return { flow: 'income', action: 'accept' }
  // 单边且整组不到 ¥20：按往来处理，记了也只是噪音
  if (card.advice === 'transfer' && totalOf(card) < SMALL_GROUP_CENTS) return drop
  return null
}

/**
 * 给「已判为不计收支」的行补一层自动结论。
 *
 * 只处理 state === 'pending'、无冲突、dropReason 属于往来四类的行；
 * 用户已经动过的（confirmed / reverted）一律不碰。
 */
export function autoTransferOutcomes(
  txns: readonly Txn[],
  decisions: readonly Decision[],
): Map<string, AutoOutcome> {
  const byId = new Map<string, Txn>()
  for (const txn of txns) byId.set(txn.id, txn)

  const candidates: Txn[] = []
  const seen = new Set<string>()
  for (const decision of decisions) {
    if (decision.action !== 'drop') continue
    if (decision.state !== 'pending') continue
    if (decision.conflict === true || decision.locked) continue
    if (!TRANSFER_REASONS.includes(decision.dropReason ?? '')) continue
    const txn = byId.get(decision.txnId)
    if (txn === undefined || seen.has(txn.id)) continue
    seen.add(txn.id)
    candidates.push(txn)
  }

  const outcomes = new Map<string, AutoOutcome>()
  if (candidates.length === 0) return outcomes

  for (const card of buildTransferCards(candidates)) {
    const verdict = verdictOf(card)
    if (verdict === null) continue
    for (const row of card.rows) outcomes.set(row.txnId, verdict)
  }
  return outcomes
}
