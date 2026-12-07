/**
 * 批量改分类的已选集合在哪些界面变化下作废。
 *
 * 方向筛选、搜索关键词、分类、期间、维度切换都等于「换了一批可见行」：
 * 旧勾的行可能已经不在视野里，继续带着会把分类改到看不见的账上。
 * 只有勾选/取消勾选本身不该动其它已选。
 */

export type SelectionResetReason =
  | 'filter'
  | 'keyword'
  | 'category'
  | 'period'
  | 'dim'
  | 'toggle'

const RESET_REASONS: ReadonlySet<SelectionResetReason> = new Set([
  'filter',
  'keyword',
  'category',
  'period',
  'dim',
])

/** 该原因属于「换了一批可见行」时清空已选；否则原样保留 */
export function clearOnReset(selected: Set<string>, reason: SelectionResetReason): void {
  if (RESET_REASONS.has(reason)) selected.clear()
}
