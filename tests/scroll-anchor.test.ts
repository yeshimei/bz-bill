import { describe, expect, it } from 'vitest'

import {
  captureScrollAnchor,
  clampScrollTop,
  restoreScrollAnchor,
} from '../src/ui/scroll-anchor'

/* ============================================================
 * 折叠 / 增删行重绘前后的滚动位置锚点。
 *
 * 展开折叠框时整段重建：空掉的瞬间内容高度塌到 0，浏览器把 scrollTop
 * 夹到 0，新内容画出来后页面就停在顶部。这里测「记下来 / 写回去 / 夹范围」
 * 三段纯逻辑；真正碰 DOM 的是调用方。
 * ============================================================ */

describe('clampScrollTop', () => {
  it('目标在可视区内原样返回', () => {
    // 300 - 200 = 100，80 在 [0, 100] 内
    expect(clampScrollTop(80, 300, 200)).toBe(80)
  })

  it('超出底部时夹到最大可滚动距离', () => {
    // 300 - 200 = 100
    expect(clampScrollTop(500, 300, 200)).toBe(100)
  })

  it('负值夹回 0', () => {
    expect(clampScrollTop(-30, 300, 200)).toBe(0)
  })

  it('容器为空返回 0：没有内容可滚', () => {
    expect(clampScrollTop(120, 0, 200)).toBe(0)
    expect(clampScrollTop(120, 300, 0)).toBe(0)
  })

  it('非有限输入返回 0', () => {
    expect(clampScrollTop(Number.NaN, 300, 200)).toBe(0)
    expect(clampScrollTop(Number.POSITIVE_INFINITY, 300, 200)).toBe(0)
  })
})

describe('captureScrollAnchor', () => {
  it('重绘前记下容器 scrollTop', () => {
    const el = { scrollTop: 188 }
    expect(captureScrollAnchor(el as HTMLElement)).toEqual({ scrollTop: 188 })
  })

  it('容器拿不到时返回 null，调用方跳过恢复', () => {
    expect(captureScrollAnchor(null)).toBeNull()
    expect(captureScrollAnchor(undefined)).toBeNull()
  })
})

describe('restoreScrollAnchor', () => {
  it('重绘后把 scrollTop 原样写回', () => {
    const el = { scrollTop: 0, scrollHeight: 400, clientHeight: 200 }
    restoreScrollAnchor(el as HTMLElement, { scrollTop: 188 })
    expect(el.scrollTop).toBe(188)
  })

  it('锚点为空时不动容器：不把页面顶到 0', () => {
    const el = { scrollTop: 188, scrollHeight: 400, clientHeight: 200 }
    restoreScrollAnchor(el as HTMLElement, null)
    expect(el.scrollTop).toBe(188)
  })

  it('容器拿不到时不动作', () => {
    restoreScrollAnchor(null, { scrollTop: 188 })
    restoreScrollAnchor(undefined, { scrollTop: 188 })
  })
})
