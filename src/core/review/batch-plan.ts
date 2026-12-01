import type { Decision, Txn } from '../model/types'
import { tierOf } from './tier'

/**
 * 审核页分批（纯函数，无 IO）。
 *
 * 只解决「一次铺 682 笔手机卡死」：把决策按商户归组后装箱，一次只画一批。
 * 导入、查重、提交、撤销仍是整批——这里不产 batchId，不改任何数据。
 *
 * 规则（与 design §26.1 一致）：
 * - 按 `Txn.merchantKey` 归组，空商户归同一个「未识别」组；同组不拆。
 * - 目标条数夹到 50–200；达到目标就封批，允许按商户凑整略多/略少。
 * - 单个商户本身超过 200 时，按目标条数切成连续块，不与其他商户混批。
 * - 含红区（冲突）的商户组排最前，用户先处理必须看的账。
 */

export interface ReviewBatchPlan {
  /** 每批包含的决策下标，升序、保持 decisions 原顺序 */
  batches: number[][]
}

const MIN_SIZE = 50
const MAX_SIZE = 200

function clampTarget(size: number): number {
  if (!Number.isFinite(size)) return 100
  const rounded = Math.round(size)
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, rounded))
}

export function planReviewBatches(
  decisions: readonly Decision[],
  txns: ReadonlyMap<string, Txn>,
  targetSize: number,
): ReviewBatchPlan {
  if (decisions.length === 0) return { batches: [] }
  const target = clampTarget(targetSize)

  const groups = new Map<string, { key: string; indexes: number[]; red: number }>()
  decisions.forEach((decision, index) => {
    const txn = txns.get(decision.txnId)
    const key =
      txn !== undefined && txn.merchantKey !== '' ? txn.merchantKey : '\u0000unrecognized'
    let group = groups.get(key)
    if (group === undefined) {
      group = { key, indexes: [], red: 0 }
      groups.set(key, group)
    }
    group.indexes.push(index)
    if (tierOf(decision) === 'red') group.red += 1
  })

  const ordered = [...groups.values()].sort((a, b) => {
    if ((a.red > 0) !== (b.red > 0)) return a.red > 0 ? -1 : 1
    if (a.indexes.length !== b.indexes.length) return b.indexes.length - a.indexes.length
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })

  const batches: number[][] = []
  let current: number[] = []

  const flush = (): void => {
    if (current.length === 0) return
    batches.push([...current].sort((a, b) => a - b))
    current = []
  }

  for (const group of ordered) {
    // 单商户超上限：先封掉手里的批，再按目标条数切成连续块，保持相邻
    if (group.indexes.length > MAX_SIZE) {
      flush()
      for (let start = 0; start < group.indexes.length; start += target) {
        const block = group.indexes.slice(start, start + target)
        batches.push([...block].sort((a, b) => a - b))
      }
      continue
    }

    // 再放会撑爆单批上限：先封批（当前批此时一定已达目标）
    if (current.length > 0 && current.length + group.indexes.length > MAX_SIZE) {
      flush()
    }

    current.push(...group.indexes)
    if (current.length >= target) flush()
  }
  flush()

  return { batches }
}
