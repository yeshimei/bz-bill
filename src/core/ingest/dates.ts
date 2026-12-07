/**
 * 解析器共用的日期归一：把各平台的日期列写成 `YYYY-MM-DD HH:mm:ss`。
 *
 * 为什么在解析器里就归一：下游 `to-txn` 只调 `parseDateTime(text)`，
 * 没有「这份文件是月在前还是日在前」的上下文。年在外的写法（03/04/2026）
 * 必须在这里按整列判定一次，判完给下游一个无歧义的字符串。
 */

import { detectDayOrder, parseDateTime, type DayOrder } from '../normalize/datetime'
import { locale } from '../../i18n/strings'

/**
 * 决定这份文件的日期顺序。
 *
 * 优先级：调用方指定（`options.dayOrder`）→ 整列可唯一判定 →
 * 表头语言兜底 → 界面语言默认（英文 mdy，中文不猜）。
 *
 * `looksLatin` 只能当**兜底**，不能塞进 `requested`：它一旦被当成显式指定，
 * `detectDayOrder` 就永远不执行，英式 `03/04/2026` 会被读成 3 April，
 * 同一列里的 `25/12/2026` 还会直接被判非法。
 *
 * 中文环境回到 `auto`：中文账单几乎都是年在前，年在外且全 ≤12 的文件
 * 强行套一个顺序只会把账记错，宁可让那几行失败并在预览里提示。
 */
export function resolveDayOrder(
  values: readonly string[],
  requested?: DayOrder,
  fallback?: DayOrder,
): DayOrder {
  if (requested !== undefined && requested !== 'auto') return requested

  const detected = detectDayOrder(values)
  if (detected !== null) return detected

  if (fallback !== undefined && fallback !== 'auto') return fallback
  return locale() === 'en' ? 'mdy' : 'auto'
}

/**
 * 表头是不是纯英文（不含中日韩文字）。
 *
 * 英文导出（Chase / Amex / YNAB）几乎都是月在前；中文账单几乎都是年在前。
 * 表头语言是文件自带的信号，比界面语言可靠——中文用户导入一份英文账单时
 * 不该因为界面是中文就把 03/04 读成 4 月 3 日。
 */
export function looksLatin(headers: readonly string[]): boolean {
  const text = headers.join(' ')
  return /[A-Za-z]/.test(text) && !/[\u4e00-\u9fff]/.test(text)
}

/** 归一成 `YYYY-MM-DD HH:mm:ss`；解析不出返回 null（调用方保留原文让下游报坏行） */
export function normalizeDateText(value: string, dayOrder: DayOrder): string | null {
  const iso = parseDateTime(value, { dayOrder })
  if (iso === null) return null
  return iso.slice(0, 19).replace('T', ' ')
}
