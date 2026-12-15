/**
 * 列表类名称校验（分类、付款方式等只有名字一项的列表共用）。
 *
 * 纯模块，不 import obsidian。
 */

export const MAX_LIST_NAME_LENGTH = 20

export type ListNameError = 'empty' | 'tooLong' | 'duplicate'

export interface ListNameCheck {
  ok: boolean
  /** 去掉首尾空白后的名称 */
  name: string
  error?: ListNameError
}

export function checkListName(
  raw: string,
  existing: readonly string[],
  max = MAX_LIST_NAME_LENGTH,
): ListNameCheck {
  const name = (raw ?? '').trim()
  if (name === '') return { ok: false, name, error: 'empty' }
  if ([...name].length > max) return { ok: false, name, error: 'tooLong' }
  if (existing.includes(name)) return { ok: false, name, error: 'duplicate' }
  return { ok: true, name }
}
