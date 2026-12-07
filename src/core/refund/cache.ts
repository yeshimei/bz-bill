/**
 * 退款配对结果缓存（纯函数封装，无 IO）。
 *
 * 列表每次重绘都会带上全账本；配对是全表扫描，搜索/翻页/重绘不该把它
 * 重复跑一遍。这里按账本条目的内容签名缓存上一次的配对结果，
 * 条目没变就沿用，变了才重算。
 */

import type { Entry } from '../model/types'
import type { RefundPair } from './pair'

function signature(entries: readonly Entry[]): string {
  return entries
    .map(
      (entry) =>
        `${entry.id}|${entry.updatedAt}|${entry.flowType}|${entry.merchantKey}|` +
        `${entry.date}|${entry.amountCents}|${entry.refundOf ?? ''}`,
    )
    .join('\n')
}

export class RefundPairCache {
  private key = ''
  private pairs: RefundPair[] | null = null

  /** 账本条目没变就沿用上一次的配对结果；变了才重跑全表配对 */
  pairsFor(
    allEntries: Entry[],
    compute: (entries: Entry[]) => RefundPair[],
  ): RefundPair[] {
    const nextKey = signature(allEntries)
    if (this.pairs !== null && nextKey === this.key) return this.pairs

    this.pairs = compute(allEntries)
    this.key = nextKey
    return this.pairs
  }

  /** 数据写库后调用：丢掉缓存，下次取数重新配对 */
  invalidate(): void {
    this.key = ''
    this.pairs = null
  }
}
