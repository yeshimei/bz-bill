/**
 * 多文件导入的行号分块。
 *
 * 以前每个文件固定占 10000 行；单份账单超过 10000 行时，下一份文件会从
 * 同一个行号开始，交易 id（batchId:rowNo）相撞，后一条覆盖前一条。
 */

import { describe, expect, it } from 'vitest'

import { nextRowBase, ROW_BLOCK } from '../src/platform/import-rows'

function records(maxRow: number): { rowNo: number }[] {
  return Array.from({ length: maxRow }, (_, index) => ({ rowNo: index + 1 }))
}

describe('nextRowBase', () => {
  it('普通文件仍按 10000 行一块留空', () => {
    expect(nextRowBase(0, records(42), [])).toBe(ROW_BLOCK)
    expect(nextRowBase(ROW_BLOCK, records(1), [])).toBe(ROW_BLOCK * 2)
  })

  it('文件超过一个块时按实际行数推进', () => {
    expect(nextRowBase(0, records(ROW_BLOCK + 1), [])).toBe(ROW_BLOCK + 2)
  })

  it('解析失败的行也算进最大行号', () => {
    expect(nextRowBase(0, records(3), [ROW_BLOCK + 12])).toBe(ROW_BLOCK + 13)
  })

  it('空文件不会让下一份文件从头开始', () => {
    expect(nextRowBase(0, [], [])).toBe(ROW_BLOCK)
  })
})
