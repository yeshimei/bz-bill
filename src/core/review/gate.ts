import type { SubmitItem } from '../model/types'

/**
 * 提交闸门。纯函数，无 IO。
 *
 * 只看数据状态，不看 UI 状态：
 * - red    → 必须 state === 'confirmed'；skipped 无效（红色是硬冲突，跳过等于带着错误入库）
 * - yellow → state === 'confirmed' 或 skipped === true
 * - orange → 必须 state === 'confirmed'
 * - green  → 必须 state === 'confirmed'
 *
 * 「橙色区必须展开过」「绿色区必须滚到底」属于 UI 约束，是「把 state 改成 confirmed」
 * 那一次操作的前置条件，不进入核心判定。否则刷新页面丢 UI 状态，会导致数据都确认了却提交不了。
 */
export function canSubmit(items: SubmitItem[]): boolean {
  for (const item of items) {
    if (item.tier === 'yellow') {
      // yellow 允许显式跳过，其余状态一律要求 confirmed
      if (item.state !== 'confirmed' && item.skipped !== true) return false
      continue
    }

    // red / orange / green：必须 confirmed
    // red 的 skipped 不构成豁免：「跳过」等于带着硬冲突入库
    if (item.state !== 'confirmed') return false
  }

  return true
}
