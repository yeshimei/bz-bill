/**
 * 几个固定去处 + 打开外链的唯一入口。
 *
 * 为什么不让各处直接 `window.open`：桌面端 Obsidian 里 `window.open` 走的是
 * Electron 的窗口，经常开出一个空白页；只有拿到 `electron.shell.openExternal`
 * 才会交给系统浏览器。移动端没有 electron，退回 `window.open` 就对了。
 */

/** 赞助店（链动小铺）：简中界面「支持作者」的去处 */
export const SPONSOR_URL = 'https://wzyp.cn/shop/IFCEI5I3'

/** 仓库地址：「给个 Star」与「去 GitHub 下载」共用 */
export const REPO_URL = 'https://github.com/yeshimei/bz-bill'

/** Release 页：更新提示里「去下载」的去处（latest 随发版自动指向最新一版） */
export const RELEASE_URL = 'https://github.com/yeshimei/bz-bill/releases/latest'

/** 插件在社区插件市场的搜索词（点「去市场」时填进搜索框） */
export const MARKET_QUERY = 'bz bill'

/** 交给系统浏览器打开；拿不到 electron 就退回 window.open */
export function openExternalUrl(url: string): void {
  if (!url) return
  try {
    const req = (window as unknown as { require?: (m: string) => unknown }).require
    const electron = req?.('electron') as
      | { shell?: { openExternal?: (u: string) => Promise<void> | void } }
      | undefined
    if (electron?.shell?.openExternal) {
      void electron.shell.openExternal(url)
      return
    }
  } catch {
    /* 移动端 / 拿不到 electron：走下面的兜底 */
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * `2026-11-10` → `2026.11.10`。
 *
 * 不按语言写「11 月 10 日 / Nov 10」：名单是同一份数据、两种界面语言，
 * 点分写法在哪一版里都读得通，也不会出现「英文界面里夹中文日期」。
 * 解析不了就原样返回，不猜。
 */
export function formatRewardDate(iso: string): string {
  const raw = String(iso ?? '').trim()
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw)
  if (!m) return raw
  const [, y, mo, d] = m
  if (y === undefined || mo === undefined || d === undefined) return raw
  return `${y}.${mo.padStart(2, '0')}.${d.padStart(2, '0')}`
}
