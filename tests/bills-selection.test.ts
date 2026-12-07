import { describe, expect, it } from 'vitest'

import { clearOnReset, type SelectionResetReason } from '../src/ui/bills-selection'

describe('批量勾选 · 筛选变化作废已选', () => {
  it('切方向筛选后已选集合清空', () => {
    const selected = new Set(['e1', 'e2'])
    clearOnReset(selected, 'filter')
    expect(selected.size).toBe(0)
  })

  it('改搜索关键词后已选集合清空', () => {
    const selected = new Set(['e1'])
    clearOnReset(selected, 'keyword')
    expect(selected.size).toBe(0)
  })

  it('分类 / 期间 / 维度切换同样清空', () => {
    for (const reason of ['category', 'period', 'dim'] as SelectionResetReason[]) {
      const selected = new Set(['e1'])
      clearOnReset(selected, reason)
      expect(selected.size, reason).toBe(0)
    }
  })

  it('单纯勾选/取消勾选不清空其它已选', () => {
    const selected = new Set(['e1', 'e2'])
    clearOnReset(selected, 'toggle')
    expect([...selected]).toEqual(['e1', 'e2'])
  })
})
