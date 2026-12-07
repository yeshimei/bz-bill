import type {
  ChangeKind,
  ChangeRecord,
  Decision,
  Direction,
  Entry,
  FlowType,
  Txn,
} from '../model/types'

/**
 * 红档（冲突）的纯逻辑。
 *
 * 冲突是「同一个单号，金额或方向跟库里那条对不上」。两种处理：
 * - 以库里为准：这笔新 txn 按「删除」处理（与现有 dropped 同一条路径），不写库；
 * - 以这次为准：用已有的变更记录把新值写回库里那一条。
 *   不能直接让 commit 再写一条：commit 按 dedupKey 复核会把重复跳过，
 *   硬写就会同单号两条账、统计翻倍。
 */

/** 冲突两边的关键字段，红档卡片并排显示 */
export interface ConflictSide {
  externalId: string | null
  date: string
  amountCents: number
  direction: Direction
  flowType: FlowType
  merchant: string
}

export interface ConflictPair {
  txnId: string
  entryId: string
  kind: ChangeKind
  /** 库里已入库的那条 */
  library: ConflictSide
  /** 这次导入的这一条 */
  incoming: ConflictSide
}

export type ConflictChoice = 'library' | 'incoming'

export function sideOfEntry(entry: Entry): ConflictSide {
  return {
    externalId: entry.externalId,
    date: entry.date,
    amountCents: entry.amountCents,
    direction: entry.direction,
    flowType: entry.flowType,
    merchant: entry.merchant,
  }
}

export function sideOfTxn(txn: Txn): ConflictSide {
  return {
    externalId: txn.externalId,
    date: txn.date,
    amountCents: txn.amountCents,
    direction: txn.direction,
    flowType: txn.flowType,
    merchant: txn.merchant,
  }
}

/**
 * 用户在红档做的选择。
 *
 * 两种都置 confirmed：红档是「必须展开确认」的档，`canSubmit` 只认这个状态。
 */
export function applyConflictChoice(decision: Decision, choice: ConflictChoice): void {
  decision.state = 'confirmed'
  if (choice === 'library') {
    decision.action = 'drop'
    decision.dropReason = 'duplicate'
    return
  }
  decision.action = 'accept'
  delete decision.dropReason
}

export interface ConflictPairsInput {
  changes: readonly ChangeRecord[]
  txns: readonly Txn[]
  entries: ReadonlyMap<string, Entry>
}

/** 每笔冲突的两边快照；库里条目读不到的不硬编 */
export function conflictPairsOf(input: ConflictPairsInput): Map<string, ConflictPair> {
  const txnById = new Map<string, Txn>()
  for (const txn of input.txns) txnById.set(txn.id, txn)

  const pairs = new Map<string, ConflictPair>()
  for (const change of input.changes) {
    if (change.kind === 'status_changed') continue

    const txnId = change.after.txnId
    if (typeof txnId !== 'string' || txnId === '') continue

    const txn = txnById.get(txnId)
    if (txn === undefined) continue

    const entry = input.entries.get(change.entryId)
    if (entry === undefined) continue

    pairs.set(txnId, {
      txnId,
      entryId: entry.id,
      kind: change.kind,
      library: sideOfEntry(entry),
      incoming: sideOfTxn(txn),
    })
  }

  return pairs
}

/**
 * 提交时该应用哪些变更记录。
 *
 * 只有用户明确选了「以这次为准」的冲突行才有；「以库里为准」等于让这条变更作废。
 */
export function conflictChangesToApply(
  changes: readonly ChangeRecord[],
  decisions: readonly Decision[],
): ChangeRecord[] {
  const accepted = new Set<string>()
  for (const decision of decisions) {
    if (decision.conflict === true && decision.action === 'accept') {
      accepted.add(decision.txnId)
    }
  }
  if (accepted.size === 0) return []

  return changes.filter((change) => {
    if (change.kind === 'status_changed') return false
    const txnId = change.after.txnId
    return typeof txnId === 'string' && accepted.has(txnId)
  })
}
