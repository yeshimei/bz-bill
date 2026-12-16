/**
 * 账单统计与对话。
 *
 * 两层：
 * - `summary.ts`：纯函数统计（不花钱、离线可用）
 * - `chat.ts`：基于摘要的 AI 问答（用户点按钮才发请求）
 */

export { monthShift, summarizeEntries } from './summary'
export { netExpenseOf } from './net-expense'
export type { NetExpense } from './net-expense'
export type {
  AnomalyItem,
  AnomalyKind,
  CategoryStat,
  InsightOptions,
  InsightRange,
  InsightSummary,
  LargestItem,
  MerchantStat,
  MonthStat,
} from './summary'
export {
  askLedger,
  buildAskMessages,
  buildLedgerDigest,
  buildRecapCandidates,
  suggestQuestions,
} from './chat'
export type { AskLedgerDeps, AskLedgerResult, DigestExtras, LedgerTurn, RecapCandidate } from './chat'
export { buildSpendPlan, parsePlanSpec } from './plan'
export type {
  PlanBlock,
  PlanCandidate,
  PlanCandidateKind,
  PlanReason,
  SpendPlan,
  SpendPlanOptions,
} from './plan'
