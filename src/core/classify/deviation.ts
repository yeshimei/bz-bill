/**
 * 分类偏离判定（纯函数，无 IO）。
 *
 * 「默认分类」指系统 / 规则 / 词典在落库时给出的那份。这里不另存快照，
 * 而是拿当前条目去掉预设分类后，按同一套规则重算一遍，再和当前分类比：
 * 一致就还是默认分类，不一致就是被人手动改过。
 *
 * 已知边界：AI 当时给出的分类不参与重算——AI 结果不落确定性规则，
 * 这类条目若与重算结果不同，会被记成偏离；规则库后续调整后，历史条目
 * 的偏离状态也会跟着重算结果变。
 */
import type { Entry, Rule, Txn } from '../model/types'
import { classifyTransaction } from './classify'

function leafOf(categoryId: string | undefined, subCategoryId: string | undefined): string {
  return (subCategoryId?.trim() ?? categoryId?.trim() ?? '')
}

/** 当前分类是否与系统重算的默认分类不同。未分类的条目不算偏离。 */
export function categoryDeviated(entry: Entry, rules: Rule[]): boolean {
  const current = leafOf(entry.categoryId, entry.subCategoryId)
  if (current === '') return false

  // 剥掉当前预设分类再喂给分类器，否则它会原样回显当前值，永远比不出偏离
  const probe = { ...entry, categoryId: undefined, subCategoryId: undefined } as Txn
  const rebuilt = classifyTransaction(probe, rules)
  return current !== leafOf(rebuilt.categoryId, rebuilt.subCategoryId)
}
