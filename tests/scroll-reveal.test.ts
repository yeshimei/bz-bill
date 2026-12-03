import { describe, expect, it } from 'vitest'

import { centeredScrollTop } from '../src/ui/scroll-reveal'

describe('对照表定位到被拦下的那一行', () => {
  it('目标行在视口下方时，滚到它位于容器中间', () => {
    // 1200 - (600 - 40) / 2 = 920
    expect(centeredScrollTop(1200, 40, 600, 1600)).toBe(920)
  })

  it('靠近顶部或底部时不会滚出边界', () => {
    // 120 - 280 = -160，夹到 0
    expect(centeredScrollTop(120, 40, 600, 1600)).toBe(0)
    // 1560 - 280 = 1280，最多滚到 1600 - 600 = 1000
    expect(centeredScrollTop(1560, 40, 600, 1600)).toBe(1000)
  })

  it('内容比视口还短时保持不动', () => {
    expect(centeredScrollTop(200, 40, 600, 500)).toBe(0)
  })
})
