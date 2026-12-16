import { describe, expect, it } from 'vitest'

import { focusScrollDelta, visibleRect } from '../src/ui/focus-scroll'

/* ============================================================
 * 聚焦字段滚进弹窗可视区（键盘避让）。
 *
 * 入参都是 getBoundingClientRect() 风格的视口坐标；返回 scrollTop 增量：
 * 负 = 向上滚，正 = 向下滚，0 = 已经在可视区内。调用方自己夹到可滚动范围。
 * ============================================================ */

const CONTAINER = { top: 100, bottom: 500 }

describe('focusScrollDelta', () => {
  it('被上边界挡住时向上滚，留出呼吸位', () => {
    // 90 - (100 + 12) = -22
    expect(focusScrollDelta({ top: 90, bottom: 130 }, CONTAINER)).toBe(-22)
  })

  it('被下边界挡住时向下滚，留出呼吸位', () => {
    // 520 - (500 - 12) = 32
    expect(focusScrollDelta({ top: 480, bottom: 520 }, CONTAINER)).toBe(32)
  })

  it('已经在可视区内不滚动', () => {
    expect(focusScrollDelta({ top: 150, bottom: 200 }, CONTAINER)).toBe(0)
  })

  it('呼吸位可配置：贴边也算可见', () => {
    expect(focusScrollDelta({ top: 100, bottom: 140 }, CONTAINER, 0)).toBe(0)
  })

  it('目标比容器还高时只按上边界对齐', () => {
    const tall = { top: 60, bottom: 620 }
    expect(focusScrollDelta(tall, CONTAINER)).toBe(-52)
  })
})

describe('visibleRect 容器与可视视口交集', () => {
  it('键盘占位时取容器与可视视口的重叠段，被键盘盖住的下半截不算可视区', () => {
    // 容器 0..800，可视视口 100..500 → 交集 100..500
    expect(visibleRect({ top: 0, bottom: 800 }, { offsetTop: 100, height: 400 })).toEqual({
      top: 100,
      bottom: 500,
    })
  })

  it('可视视口上沿高于容器上沿时，上沿取容器上沿', () => {
    expect(visibleRect({ top: 80, bottom: 700 }, { offsetTop: 0, height: 600 })).toEqual({
      top: 80,
      bottom: 600,
    })
  })

  it('没有可视视口时退回容器本身', () => {
    expect(visibleRect({ top: 20, bottom: 640 }, null)).toEqual({ top: 20, bottom: 640 })
  })
})
