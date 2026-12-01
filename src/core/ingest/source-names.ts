/**
 * 自建来源的显示名注册表。
 *
 * 自建来源的名称是用户起的数据，不在语言包里，所以由插件启动时把
 * 设置里的 `{ id, name }` 灌进来；core / ui / export 三处共用这一份，
 * 避免各自持有副本导致改名后界面不一致。
 *
 * 纯内存、无 IO：测试直接调用 `registerSourceNames` / `clearSourceNames`。
 */

import type { SourceId } from '../model/types'

const names = new Map<string, string>()

/** 整表替换（插件启动、设置变更时调用） */
export function registerSourceNames(entries: readonly { id: string; name: string }[]): void {
  names.clear()
  for (const entry of entries) {
    if (entry.id === '' || entry.name === '') continue
    names.set(entry.id, entry.name)
  }
}

/** 自建来源的名字；不是自建来源返回 null */
export function customSourceName(id: SourceId | string): string | null {
  return names.get(id) ?? null
}

/** 清空（测试隔离用） */
export function clearSourceNames(): void {
  names.clear()
}
