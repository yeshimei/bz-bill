/**
 * 聚焦字段滚进弹窗可视区（键盘避让）。
 *
 * 手机上软键盘弹出后，弹窗下半截被挡住：聚焦靠下的字段（金额 / 分类 / 备注）
 * 时，要把它滚到弹窗内容区的可视范围内。这里只算滚动增量，不碰 DOM，
 * 节点环境也能单测；真正改 `scrollTop` 的是调用方。
 *
 * 入参都是 `getBoundingClientRect()` 风格的视口坐标：
 * - 目标被上边界挡住 → 负增量（向上滚）；
 * - 被下边界挡住 → 正增量（向下滚）；
 * - 已在可视区内 → 0。
 * `margin` 是字段与边界之间留的呼吸位，避免贴着键盘沿 / 弹窗沿。
 */

export interface RectLike {
  top: number
  bottom: number
}

/** 可视视口（visualViewport）形状：偏移与高度，节点环境可替身 */
export interface ViewportLike {
  offsetTop: number
  height: number
}

/**
 * 容器与可视视口的交集：键盘占位时被键盘盖住的下半截不算可视区。
 * 上沿取两者较大值，下沿取两者较小值；没有可视视口（桌面 / 老 WebView）
 * 退回容器本身。
 */
export function visibleRect(container: RectLike, vv: ViewportLike | null): RectLike {
  if (vv == null) return container
  return {
    top: Math.max(container.top, vv.offsetTop),
    bottom: Math.min(container.bottom, vv.offsetTop + vv.height),
  }
}

export function focusScrollDelta(
  target: RectLike,
  container: RectLike,
  margin = 12,
): number {
  if (target.top < container.top + margin) {
    return target.top - (container.top + margin)
  }
  if (target.bottom > container.bottom - margin) {
    return target.bottom - (container.bottom - margin)
  }
  return 0
}
