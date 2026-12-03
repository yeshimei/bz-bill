/**
 * 本地日历日期（YYYY-MM-DD）。
 *
 * 账本里的 `date` 是用户本地时区的记账日；`new Date().toISOString()`
 * 是 UTC，东八区凌晨 0:00–8:00 会退回前一天，导致「本月」、默认核对日、
 * 截图附件目录都错一天。所有「只是日期」的默认值统一走这里。
 */
export function localDateString(date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
