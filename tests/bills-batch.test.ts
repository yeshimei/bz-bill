import { describe, expect, it } from 'vitest'

import { autolistStart, BILLS_BATCH } from '../src/ui/list-window'

describe('autolistStart · 单日分批加载判据', () => {
  it('不超过一批时不挂自动加载', () => {
    expect(autolistStart(BILLS_BATCH, BILLS_BATCH)).toBeNull()
    expect(autolistStart(0, BILLS_BATCH)).toBeNull()
  })

  it('超过一批时从第一批末尾开始追加，单日 >60 笔触发分批加载', () => {
    expect(autolistStart(BILLS_BATCH + 1, BILLS_BATCH)).toBe(BILLS_BATCH)
    expect(autolistStart(120, BILLS_BATCH)).toBe(BILLS_BATCH)
  })
})
