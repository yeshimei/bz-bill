import { describe, expect, it } from 'vitest'

import { isKeyboardUp, resolveViewportHeight } from '../src/ui/viewport'

/* ============================================================
 * 移动端可视视口（键盘避让）纯函数。
 *
 * 真实 visualViewport 只在真机 WebView 里有；这里把取值与「是否被键盘
 * 占位」的判断抽成纯函数，节点环境也能钉死口径。
 * ============================================================ */

describe('resolveViewportHeight', () => {
  it('优先取 visualViewport 高度', () => {
    expect(resolveViewportHeight({ height: 700 }, 844)).toBe(700)
  })

  it('没有 visualViewport 时退回窗口高度', () => {
    expect(resolveViewportHeight(null, 800)).toBe(800)
    expect(resolveViewportHeight(undefined, 800)).toBe(800)
  })

  it('低于下限的异常帧忽略，返回 0 让调用方沿用旧值', () => {
    expect(resolveViewportHeight({ height: 100 }, 844)).toBe(0)
  })

  it('视口高度非有限值时退回窗口高度', () => {
    expect(resolveViewportHeight({ height: Number.NaN }, 800)).toBe(800)
  })
})

describe('isKeyboardUp', () => {
  it('可视高度被压掉一截才算键盘弹出', () => {
    expect(isKeyboardUp(700, 844)).toBe(true)
  })

  it('只差一点（地址栏收放级别）不算键盘', () => {
    expect(isKeyboardUp(840, 844)).toBe(false)
  })

  it('可视高度为 0 或负值时不认定键盘', () => {
    expect(isKeyboardUp(0, 844)).toBe(false)
    expect(isKeyboardUp(-5, 844)).toBe(false)
  })
})
