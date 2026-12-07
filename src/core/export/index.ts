/**
 * 导出层公共出口。
 *
 * 全部为纯函数，无 IO、无 obsidian 依赖：
 * 只产出字符串或「相对路径 → 内容」的 Map，写文件由宿主负责。
 */

import type { Entry } from '../model/types'
import type { ExportScope } from './json'

export { toMarkdown } from './markdown'
export type { MarkdownExportOptions } from './markdown'

export { toJson, fromJson, SCHEMA_VERSION } from './json'
export type { JsonExportMeta } from './json'
export type { ExportScope } from './json'

export { toCsv } from './csv'
export type { CsvExportOptions } from './csv'

/** 按导出范围挑条目：`view` 当前视图，`all` 全库（所有期间） */
export function entriesForExport(all: Entry[], view: Entry[], scope: ExportScope): Entry[] {
  return scope === 'all' ? all : view
}
