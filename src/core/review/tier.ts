import type { Decision, ReviewTier } from '../model/types'

/**
 * 审核分档。纯函数，无 IO。
 *
 * 判定顺序即优先级，不可调换：
 * 1. conflict 为真 → red（与已入库数据硬冲突，最高优先）
 * 2. auto 为真 → green（系统已按高可信规则判定，用户不必再审）
 * 3. unknown → yellow（AI 拿不准）
 * 4. confidence < 0.75 → yellow（置信不足）
 * 5. merge → orange（合并会动金额，无论置信多高都必须看见）
 * 6. drop → orange（删除会丢数据，无论置信多高都必须看见）
 * 7. confidence >= 0.9 且无候选 → green（新增录入且无需展开对比）
 * 8. 其余 → yellow
 *
 * 注意：merge / drop 的判定在 green 之前，因此 drop/merge 永远不会变成 green；
 * auto 是唯一的例外，它必须在 drop 之前——自动判定的账户划转本来就是删除，
 * 不能因为「删除必须看一眼」把三四成账单又塞回橙档。
 */
export function tierOf(d: Decision): ReviewTier {
  if (d.conflict) return 'red'
  if (d.auto === true) return 'green'
  if (d.action === 'unknown') return 'yellow'
  if (d.confidence < 0.75) return 'yellow'
  if (d.action === 'merge') return 'orange'
  if (d.action === 'drop') return 'orange'
  if (d.confidence >= 0.9 && !d.candidates?.length) return 'green'
  return 'yellow'
}
