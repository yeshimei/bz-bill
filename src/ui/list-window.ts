/** 长列表每批条数（2026-12-02）：只控制一次画多少，不限制数据总量。 */
export const PREVIEW_BATCH = 100;
export const BILLS_BATCH = 60;
export const CHANGES_BATCH = 50;
export const IGNORED_BATCH = 50;

/** 超过一批时返回自动加载的起始下标；没超过返回 null（不挂 AutoList） */
export function autolistStart(count: number, batch: number): number | null {
  return count > batch ? batch : null
}
