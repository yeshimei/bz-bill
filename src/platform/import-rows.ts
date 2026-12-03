/**
 * 多文件导入时给每个文件留出的行号区间。
 *
 * 交易 id 是 `batchId:rowNo`，如果两个文件都用同一个 rowNo，后一条会把
 * 前一条覆盖掉。固定留 10000 行对普通账单足够，但单份账单超过 10000 行时
 * 必须按实际最大行号继续往后排。
 */

export const ROW_BLOCK = 10_000

/**
 * 下一个文件的起始行号。
 *
 * @param base 当前文件分到的起始行号
 * @param records 当前文件成功归一化的原始行（只读 rowNo）
 * @param failedRows 当前文件解析阶段就失败的行号
 */
export function nextRowBase(
  base: number,
  records: readonly { rowNo: number }[],
  failedRows: readonly number[],
): number {
  let maxRow = 0
  for (const record of records) {
    if (Number.isFinite(record.rowNo) && record.rowNo > maxRow) maxRow = record.rowNo
  }
  for (const rowNo of failedRows) {
    if (Number.isFinite(rowNo) && rowNo > maxRow) maxRow = rowNo
  }
  return base + Math.max(ROW_BLOCK, maxRow + 1)
}
