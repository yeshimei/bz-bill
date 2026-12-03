/**
 * 让目标行在滚动容器里居中。
 *
 * 入参都是「内容坐标」：`rowTop` 从滚动内容顶部量起，`viewportHeight`
 * 是容器可见高度，`contentHeight` 是滚动内容总高。返回值已夹在
 * 0 与最大可滚动距离之间，调用方直接赋给 scrollTop。
 */
export function centeredScrollTop(
  rowTop: number,
  rowHeight: number,
  viewportHeight: number,
  contentHeight: number,
): number {
  const max = Math.max(0, contentHeight - viewportHeight)
  const target = rowTop - (viewportHeight - rowHeight) / 2
  return Math.min(max, Math.max(0, target))
}
