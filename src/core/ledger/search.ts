/**
 * 账单页关键词搜索（纯函数）。
 *
 * 搜索框承诺「商户、备注、金额、付款方式」，所以金额与日期文本、付款方式
 * 也算进去：用户搜「128」多半是想找那笔 128 元的账，搜「现金」是想找用
 * 现金记的账。
 */

import { formatCents } from '../export/format'
import type { Entry } from '../model/types'

export function entryMatchesKeyword(entry: Entry, rawKeyword: string): boolean {
  const keyword = rawKeyword.trim().toLowerCase()
  if (keyword === '') return true
  const haystack =
    `${entry.merchant} ${entry.description ?? ''} ${entry.note ?? ''} ${entry.categoryId ?? ''} ` +
    `${entry.payMethod ?? ''} ${entry.date} ${formatCents(entry.amountCents)} ${entry.amountCents / 100}`
  return haystack.toLowerCase().includes(keyword)
}
