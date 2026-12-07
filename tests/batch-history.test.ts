/**
 * 批次历史展示顺序（P2-1）。
 *
 * 旧实现只列最近 8 批，更早的批次在设置页无法撤销；这里要求全部列出，
 * 按创建时间倒序（最新在前）。
 */

import { describe, expect, it } from 'vitest'

import { orderedBatches } from '../src/ui/batch-history'
import type { ImportBatch } from '../src/core/model/types'

function makeBatch(i: number, createdAt: string): ImportBatch {
  return {
    id: `b${i}`,
    source: 'wechat',
    fileHash: `hash-${i}`,
    fileName: `bill-${i}.csv`,
    parserVersion: '1',
    createdAt,
    stats: { total: 1, parsed: 1, failed: 0 },
  }
}

describe('orderedBatches', () => {
  it('列出全部批次（超过 8 批也不截断），按创建时间倒序', () => {
    const batches = Array.from({ length: 12 }, (_, i) =>
      makeBatch(i, `2026-01-${String(i + 1).padStart(2, '0')}T10:00:00`),
    )

    const ordered = orderedBatches(batches)

    expect(ordered).toHaveLength(12)
    expect(ordered.map((b) => b.id)).toEqual([...batches].reverse().map((b) => b.id))
  })
})
