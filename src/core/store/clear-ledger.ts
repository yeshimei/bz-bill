import type { Repo } from '../model/types'

export interface ClearLedgerResult {
  /** 清掉的入库账目条数 */
  entries: number
  /** 清掉的导入批次条数 */
  batches: number
}

/**
 * 清空整个账本。
 *
 * 「清空全部账单」不能只删 entries：批次记录、`raw/` 里的原始账单文本、
 * `pending/` 的待审数据、变更记录都会留下来，设置页的「最近导入」照样
 * 列着旧文件、审核页还能看到没人认领的待审项。这里按批次整批删，
 * 再补删不属于任何批次的手动/截图条目。
 */
export async function clearLedger(repo: Repo): Promise<ClearLedgerResult> {
  const entries = await repo.listEntries()
  const batches = await repo.listBatches()

  for (const batch of batches) {
    await repo.removeBatch(batch.id)
  }

  // 手动录入、截图识别这类没有批次的条目：整批删完还剩多少就删多少
  const rest = await repo.listEntries()
  if (rest.length > 0) {
    await repo.removeEntries(rest.map((entry) => entry.id))
  }

  // 批次早就不在、却还挂着的变更记录：没有删除接口，标成已忽略，
  // 否则下次导入时审核页会把它们当新的「待处理变更」再列出来
  for (const change of await repo.listChanges()) {
    if (change.state === 'detected') {
      await repo.updateChange(change.id, { state: 'ignored' })
    }
  }

  return { entries: entries.length, batches: batches.length }
}
