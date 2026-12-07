import type { Decision, Direction, Entry, FlowType, SourceId } from '../model/types'

/**
 * 「疑似重复」候选的纯逻辑。
 *
 * `Decision.candidates` 只存 entryId（types.ts 契约，不改）；商户、日期、金额、
 * 来源要按 id 从已入库条目里读。相似分只有整条 decision 的 confidence
 * （导入时取的是候选里的最高分），没有逐条分数，UI 不编造。
 */

/** 候选卡要显示的字段 */
export interface CandidateView {
  entryId: string
  date: string
  merchant: string
  amountCents: number
  direction: Direction
  flowType: FlowType
  source: SourceId
}

export type CandidateChoice = 'different' | 'duplicate'

/** 按 candidates 顺序摊平；读不到条目的跳过，不显示空卡 */
export function candidateViewsOf(
  decision: Decision,
  entries: ReadonlyMap<string, Entry>,
): CandidateView[] {
  const views: CandidateView[] = []
  for (const entryId of decision.candidates ?? []) {
    const entry = entries.get(entryId)
    if (entry === undefined) continue
    views.push({
      entryId: entry.id,
      date: entry.date,
      merchant: entry.merchant,
      amountCents: entry.amountCents,
      direction: entry.direction,
      flowType: entry.flowType,
      source: entry.sourceRef.source,
    })
  }
  return views
}

/**
 * 用户在候选卡上做的决定。
 *
 * 「不是同一笔」：改回录入并确认，清掉候选与疑似重复分组——它不再需要人看；
 * 「删除这条」：按重复删除并确认。候选留着，写进「已忽略」记录时用户还能回查。
 */
export function applyCandidateChoice(decision: Decision, choice: CandidateChoice): void {
  decision.state = 'confirmed'
  if (choice === 'different') {
    decision.action = 'accept'
    delete decision.issueGroup
    delete decision.candidates
    return
  }
  decision.action = 'drop'
  decision.dropReason = 'duplicate'
}
