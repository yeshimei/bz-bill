/**
 * 折叠 / 增删行重绘前后的滚动位置锚点。
 *
 * 反复出现的问题：点开某个折叠框，视图一重建，空掉的瞬间内容高度塌到 0，
 * 浏览器把 `scrollTop` 夹到 0；新内容画出来后页面就停在顶部，用户得重新滚回去。
 *
 * 这里只做两件事：重绘前记下容器 `scrollTop`，重绘后原样写回（夹到新内容的
 * 可滚动范围内）。纯计算在本文件，节点环境可单测；真正碰 DOM 的是调用方。
 *
 * 注意：需要让用户看到新内容时，另对被展开的那一项做
 * `scrollIntoView({ block: 'nearest' })`；禁止 `block: 'start'`，更禁止
 * `scrollTop = 0`。
 */

/** 重绘前拍下的锚点；目前只记滚动距离，留形状以后挂锚点元素 */
export interface ScrollAnchor {
  scrollTop: number
}

/**
 * 把一个待写回的 `scrollTop` 夹到可滚动范围。
 * 内容为空 / 视口异常 / 输入非有限时返回 0；目标超出底部时夹到最大可滚动距离。
 */
export function clampScrollTop(
  scrollTop: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  if (
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(contentHeight) ||
    !Number.isFinite(viewportHeight)
  ) {
    return 0
  }
  if (contentHeight <= 0 || viewportHeight <= 0) return 0
  const max = Math.max(0, contentHeight - viewportHeight)
  if (max <= 0) return 0
  return Math.min(max, Math.max(0, scrollTop))
}

/**
 * 重绘前调用：记下容器当前滚动距离。
 * 容器拿不到返回 `null`，调用方据此跳过恢复，别硬写回 0。
 */
export function captureScrollAnchor(
  container: HTMLElement | null | undefined,
): ScrollAnchor | null {
  if (container === null || container === undefined) return null
  return { scrollTop: container.scrollTop }
}

/**
 * 重绘后调用：把滚动距离写回，夹到新内容的可滚动范围内。
 * 锚点为 `null`（重绘前没拿到容器）时不动作，避免把页面顶到 0。
 */
export function restoreScrollAnchor(
  container: HTMLElement | null | undefined,
  anchor: ScrollAnchor | null,
): void {
  if (container === null || container === undefined || anchor === null) return
  container.scrollTop = clampScrollTop(
    anchor.scrollTop,
    container.scrollHeight,
    container.clientHeight,
  )
}
