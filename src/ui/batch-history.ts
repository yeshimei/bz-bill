import type { ImportBatch } from '../core/model/types'

/**
 * 批次历史展示顺序：按创建时间倒序（最新在前），全部列出，不截断最近 8 批。
 * 更早的批次同样可以在设置页撤销。
 */
export function orderedBatches(batches: ImportBatch[]): ImportBatch[] {
  return [...batches].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
