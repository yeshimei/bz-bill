/**
 * 原始行（raw / dropped）启动清理的截止时刻计算（P2-43）。
 *
 * keepRawDays = 0 语义是永久保留：返回 null，调用方不删任何 raw / dropped。
 * 负数 / 非有限数同样按永久保留处理，避免坏配置误清历史。
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** 返回清理截止时刻（毫秒）；永久保留时返回 null。 */
export function rawPruneCutoff(days: number, now: number): number | null {
  if (!Number.isFinite(days) || days <= 0) return null
  return now - days * DAY_MS
}
