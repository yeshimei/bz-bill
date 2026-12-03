/**
 * 「记一笔」入口的付费分流（纯逻辑）。
 *
 * 没解锁截图的人仍从通用入口打开同一个录入弹窗，只是默认落在手动；
 * 截图页签保留在弹窗里，点它时由调用方转去对照表。把这条判断从 UI
 * 里抽出来，才能在没有 Obsidian 运行时的测试里钉住。
 */

export type EntryTab = 'manual' | 'screenshot'

/** 顺序即渲染顺序；截图在前，和「付完钱立刻截图」的主路径一致 */
const ENTRY_TABS: readonly EntryTab[] = ['screenshot', 'manual']

/** 通用「记一笔」：解锁了才默认截图，否则先给手动 */
export function quickEntryTab(canScreenshot: boolean): EntryTab {
  return canScreenshot ? 'screenshot' : 'manual'
}

/** 这个页签点下去要不要转去对照表；手动页签永远放行 */
export function entryTabNeedsUnlock(tab: EntryTab, canScreenshot: boolean): boolean {
  return tab === 'screenshot' && !canScreenshot
}

/** 录入弹窗两个页签的可见与锁定状态；截图始终可见，未解锁时点它去对照表 */
export function entryTabsView(
  tab: EntryTab,
  canScreenshot: boolean,
): { tabs: readonly EntryTab[]; active: EntryTab; locked: readonly EntryTab[] } {
  return {
    tabs: ENTRY_TABS,
    active: tab,
    locked: ENTRY_TABS.filter((item) => entryTabNeedsUnlock(item, canScreenshot)),
  }
}
