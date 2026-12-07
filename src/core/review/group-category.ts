import type { Decision, Rule, Txn } from '../model/types'
import { learnFromEdit } from './learn'

/** 用户亲手选分类后的置信度：卡在绿区门槛 0.9 以下，卡片留在黄区 */
export const USER_PICKED_CONFIDENCE = 0.85

export interface GroupCategoryRow {
  txn: Txn
  decision: Decision
}

export function applyGroupCategory(
  rows: readonly GroupCategoryRow[],
  categoryId: string,
  subCategoryId?: string,
): Rule[] {
  let learnedFrom: GroupCategoryRow | null = null

  for (const row of rows) {
    if (row.txn.categoryId === categoryId) continue

    // 快照必须在改之前拍：learnFromEdit 拿「改之后」的 txn 跟 after 比
    // 永远相等，那样整组选分类一条规则都学不到（P1-10）
    if (learnedFrom === null) {
      learnedFrom = { txn: { ...row.txn }, decision: { ...row.decision } }
    }

    row.txn.categoryId = categoryId
    if (subCategoryId !== undefined) row.txn.subCategoryId = subCategoryId
    else delete row.txn.subCategoryId

    row.decision.confidence = USER_PICKED_CONFIDENCE
    delete row.decision.issueGroup
  }

  if (learnedFrom === null) return []

  return learnFromEdit({
    txn: learnedFrom.txn,
    before: learnedFrom.decision,
    after: { categoryId },
  }).rules
}
