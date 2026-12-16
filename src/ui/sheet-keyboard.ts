/**
 * 底部抽屉弹窗 · 软键盘避让（共享挂载）。
 *
 * 手机软键盘弹出后，弹窗下半截被挡住：聚焦靠下的字段时，把它滚到内容区
 * 可视范围内。滚动增量由 `focus-scroll` 纯函数算，这里只负责挂 `focusin`
 * 与可视视口变化监听，弹窗 onClose 调一次解绑。
 */

import { bindViewportChange } from './viewport'
import { focusScrollDelta, visibleRect, type ViewportLike } from './focus-scroll'

export type Cleanup = () => void

export interface SheetKeyboardHost {
  /** 弹窗内容元素：focusin 挂在这里，判断聚焦元素是否在其内 */
  content: HTMLElement
  /** 滚动容器；多数弹窗即 content，审核编辑弹窗传内部滚动区 */
  container?: HTMLElement
  /** 字段与边界的呼吸位，默认 12px */
  margin?: number
}

function viewportLike(): ViewportLike | null {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport
  if (vv == null) return null
  return { offsetTop: vv.offsetTop, height: vv.height }
}

/** 把聚焦元素滚进可视区；返回滚动增量（0 = 已在区内） */
export function scrollFocusedIntoView(
  target: HTMLElement,
  container: HTMLElement,
  margin: number,
): number {
  const containerRect = container.getBoundingClientRect()
  const delta = focusScrollDelta(
    target.getBoundingClientRect(),
    visibleRect(containerRect, viewportLike()),
    margin,
  )
  if (delta !== 0) container.scrollTop += delta
  return delta
}

/**
 * 挂键盘避让：聚焦字段滚进可视区；键盘弹出 / 收起后再滚一次。
 * 返回解绑函数，弹窗 onClose 调用一次即可。
 */
export function bindSheetKeyboardAvoidance(host: SheetKeyboardHost): Cleanup {
  const content = host.content
  const container = host.container ?? content
  const margin = host.margin ?? 12

  const reflow = (): void => {
    const active = document.activeElement
    if (active instanceof HTMLElement && content.contains(active)) {
      scrollFocusedIntoView(active, container, margin)
    }
  }
  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target
    if (target instanceof HTMLElement) scrollFocusedIntoView(target, container, margin)
  }

  content.addEventListener('focusin', onFocusIn)
  const unbindViewport = bindViewportChange(reflow)

  return () => {
    content.removeEventListener('focusin', onFocusIn)
    unbindViewport()
  }
}
