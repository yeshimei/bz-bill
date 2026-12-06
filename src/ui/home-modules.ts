/**
 * 概括页可隐藏的模块清单（纯模块，不 import obsidian）。
 *
 * 四个快捷入口 + 三张月度数字卡；「本月支出」大卡和「最近记的」不在清单里，
 * 永远显示。id 同时写进 data.json 的 homeHidden 与设置页的开关。
 */

export const HOME_ACTION_MODULE_IDS = ['import', 'screenshot', 'manual', 'ask'] as const
export const HOME_KPI_MODULE_IDS = ['income', 'balance', 'avg'] as const
export const HOME_MODULE_IDS = [
  ...HOME_ACTION_MODULE_IDS,
  ...HOME_KPI_MODULE_IDS,
] as const

export type HomeModuleId = (typeof HOME_MODULE_IDS)[number]

const HOME_MODULE_SET: ReadonlySet<string> = new Set(HOME_MODULE_IDS)

function isHomeModuleId(value: unknown): value is HomeModuleId {
  return typeof value === 'string' && HOME_MODULE_SET.has(value)
}

/** data.json 里的隐藏项：只留认识的 id，去重后按固定顺序排。 */
export function normalizeHomeHidden(value: unknown): HomeModuleId[] {
  if (!Array.isArray(value)) return []
  const hidden = new Set<HomeModuleId>()
  for (const item of value) {
    if (isHomeModuleId(item)) hidden.add(item)
  }
  return HOME_MODULE_IDS.filter((id) => hidden.has(id))
}

export function isHomeModuleHidden(
  hidden: readonly HomeModuleId[],
  id: HomeModuleId,
): boolean {
  return hidden.includes(id)
}

/** 关掉 / 打开一个模块，返回新数组；顺序固定，方便落盘与比较。 */
export function setHomeModuleHidden(
  hidden: readonly HomeModuleId[],
  id: HomeModuleId,
  shouldHide: boolean,
): HomeModuleId[] {
  const next = new Set<HomeModuleId>(hidden)
  if (shouldHide) next.add(id)
  else next.delete(id)
  return HOME_MODULE_IDS.filter((item) => next.has(item))
}
