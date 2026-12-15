/**
 * 付款方式列表（纯函数，不碰 IO）。
 *
 * 用户自己维护的「记账时可选的付款方式」：预置 6 条常用项，可改名、
 * 启用 / 停用、删除，也可从常用预设补回。记账时选中的字符串原样写进
 * `Entry.payMethod`；停用 / 删除只影响以后记账，不改已记的账。
 */

import { checkListName, MAX_LIST_NAME_LENGTH, type ListNameError } from '../util/list-name'

export interface PaymentMethod {
  /** 名称：写进 `Entry.payMethod` 的就是这个字符串 */
  name: string
  enabled: boolean
  /** 是否来自预置（仅用于列表里标「预设 / 自建」） */
  preset: boolean
}

/** 常用预设：顺序就是设置页里的排列顺序 */
export const PAYMENT_METHOD_PRESETS: readonly string[] = [
  '现金',
  '银行卡',
  '信用卡',
  '支付宝',
  '微信',
  '花呗',
]

export const MAX_PAYMENT_METHOD_NAME = MAX_LIST_NAME_LENGTH

export function defaultPaymentMethods(): PaymentMethod[] {
  return PAYMENT_METHOD_PRESETS.map((name) => ({ name, enabled: true, preset: true }))
}

/**
 * 归一化 data.json 里的付款方式列表。
 *
 * 只收「有非空名字」的项，重名保留第一条；`enabled` 非布尔默认启用，
 * `preset` 非布尔按名字是否属于预设判断。非数组回空数组——缺省用预设
 * 还是用空列表由调用方（设置层）决定：`[]` 是用户删光了，不能偷偷补回来。
 */
export function normalizePaymentMethods(raw: unknown): PaymentMethod[] {
  if (!Array.isArray(raw)) return []
  const out: PaymentMethod[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (name === '' || [...name].length > MAX_PAYMENT_METHOD_NAME || seen.has(name)) continue
    seen.add(name)
    out.push({
      name,
      enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
      preset:
        typeof record.preset === 'boolean' ? record.preset : PAYMENT_METHOD_PRESETS.includes(name),
    })
  }
  return out
}

export function validatePaymentMethodName(
  raw: string,
  existing: readonly PaymentMethod[],
  exceptIndex = -1,
): { ok: boolean; name: string; error?: ListNameError } {
  const names = existing.filter((_, index) => index !== exceptIndex).map((item) => item.name)
  return checkListName(raw, names, MAX_PAYMENT_METHOD_NAME)
}

export function addPaymentMethod(list: PaymentMethod[], name: string): PaymentMethod[] {
  const trimmed = name.trim()
  if (trimmed === '') return list
  return [...list, { name: trimmed, enabled: true, preset: false }]
}

export function renamePaymentMethod(list: PaymentMethod[], index: number, name: string): PaymentMethod[] {
  const target = list[index]
  const trimmed = name.trim()
  if (target === undefined || trimmed === '') return list
  return list.map((item, i) => (i === index ? { ...item, name: trimmed } : item))
}

export function setPaymentMethodEnabled(
  list: PaymentMethod[],
  index: number,
  enabled: boolean,
): PaymentMethod[] {
  if (list[index] === undefined) return list
  return list.map((item, i) => (i === index ? { ...item, enabled } : item))
}

export function removePaymentMethod(list: PaymentMethod[], index: number): PaymentMethod[] {
  if (list[index] === undefined) return list
  return list.filter((_, i) => i !== index)
}

/**
 * 恢复常用预设：按预设顺序把缺失的补回队尾（默认启用）。
 *
 * 「已有」按名称判断——改过名的预设仍在列表里，不再补一条原名；
 * 被自建项占用的名字也不重复添加。
 */
export function restorePresetPaymentMethods(list: PaymentMethod[]): {
  list: PaymentMethod[]
  added: number
} {
  const have = new Set(list.map((item) => item.name))
  const missing = PAYMENT_METHOD_PRESETS.filter((name) => !have.has(name)).map((name) => ({
    name,
    enabled: true,
    preset: true,
  }))
  return { list: [...list, ...missing], added: missing.length }
}

/** 记账下拉里列出的启用项（保持顺序）；脏数据（非数组）按空处理 */
export function enabledPaymentMethodNames(list: readonly PaymentMethod[] | undefined): string[] {
  if (!Array.isArray(list)) return []
  const items: readonly PaymentMethod[] = list
  return items.filter((item) => item.enabled).map((item) => item.name)
}
