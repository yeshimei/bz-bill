/**
 * 详情页保存 / 删除成功后的统一回调。
 *
 * 除了调用方自己的局部刷新，还要刷新所有已挂载面板：审核、账单、分析
 * 这些视图的数字/列表都依赖同一批条目，只刷当前面板会留下旧数据。
 */

export interface RefreshableViews {
  refreshViews(): Promise<void>
}

/** 返回成功后要跑的回调：先 refreshViews 刷新全局，再执行调用方局部刷新 */
export function notifySaved(plugin: RefreshableViews, onSaved: () => void): () => void {
  return () => {
    void plugin.refreshViews()
    onSaved()
  }
}
