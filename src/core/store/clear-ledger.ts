import type { Repo } from '../model/types'

/** 附属数据清理结果：true 表示已清掉（或本来就没有），false 表示没删掉 */
export interface AuxReport {
  /** AI 分类建议缓存文件 */
  aiCache: boolean
  /** 对话记录文件 */
  chat: boolean
  /** 附件原图目录 */
  attachments: boolean
}

/**
 * 附属数据清理端口。
 *
 * 账本主数据走 Repo；附件原图、AI 缓存、对话记录散在容器目录里，由 platform
 * 层实现。单项删不掉返回 false，不能抛错打断清账本。
 */
export interface AuxiliaryCleaner {
  clearAuxiliary(): Promise<AuxReport>
}

export interface ClearLedgerResult {
  /** 清掉的入库账目条数 */
  entries: number
  /** 清掉的导入批次条数 */
  batches: number
  /**
   * 删除失败、仍留在盘上的附属文件（raw / pending / dropped）；全清干净时不给这个字段。
   *
   * 有值时说明「账本条数清零了，但账单原文 / 待审数据还有残留」，
   * 上层不能只报「已清空」，要如实提示再清一次。
   */
  failedFiles?: string[]
  /** 附属数据逐项清理结果；未接清理端口时为 undefined */
  aux?: AuxReport
}

/** 仓库可选实现：取走并清零「删除失败」清单 */
interface RemovalFailureSource {
  takeRemovalFailures(): string[]
}

function takeRemovalFailures(repo: Repo): string[] {
  const source = repo as Repo & Partial<RemovalFailureSource>
  return typeof source.takeRemovalFailures === 'function' ? source.takeRemovalFailures() : []
}

/**
 * 清空整个账本。
 *
 * 「清空全部账单」不能只删 entries：批次记录、`raw/` 里的原始账单文本、
 * `pending/` 的待审数据、变更记录都会留下来，设置页的「最近导入」照样
 * 列着旧文件、审核页还能看到没人认领的待审项。这里按批次整批删，
 * 再补删不属于任何批次的手动/截图条目。
 *
 * 附属数据（附件原图、AI 缓存、对话记录）由 `AuxiliaryCleaner` 一并收掉：
 * 只清账本会把付款截图与旧问答留在库里跟随云同步。清理失败只在结果里
 * 报 false，不回滚账本清理。
 *
 * 已知残留：Repo 没有删除 change 的接口，批次早就不存在的孤儿变更只能
 * 把 state 标成 ignored（审核页不再列出），`changes.jsonl` 里 before/after
 * 的金额与商户仍留在磁盘上。等 Repo 补删除接口再一并清掉。
 *
 * 代价：逐批 `removeBatch` 会让每批都全量扫一遍 entries，批次数很多时是
 * O(批次 × 账目)。正常用户一次就 8 批以内，清空本身又是低频操作，可接受；
 * Repo 若将来加一等 `clearAll()`，这个函数直接换实现。
 */
export async function clearLedger(
  repo: Repo,
  aux?: AuxiliaryCleaner,
): Promise<ClearLedgerResult> {
  const entries = await repo.listEntries()
  const batches = await repo.listBatches()
  // 删不掉的文件路径汇总：批次撤销、已忽略清理各收一次
  const failedFiles: string[] = []

  for (const batch of batches) {
    await repo.removeBatch(batch.id)
    failedFiles.push(...takeRemovalFailures(repo))
  }

  // 手动录入、截图识别这类没有批次的条目：整批删完还剩多少就删多少
  const rest = await repo.listEntries()
  if (rest.length > 0) {
    await repo.removeEntries(rest.map((entry) => entry.id))
  }

  // 已忽略记录虽然没进账本，也是「这份账本的一部分」：清空时不能只留它
  const dropped = await repo.listDropped()
  if (dropped.length > 0) {
    await repo.removeDropped(dropped.map((record) => record.id))
  }
  failedFiles.push(...takeRemovalFailures(repo))

  // 批次早就不在、却还挂着的变更记录：没有删除接口，标成已忽略，
  // 否则下次导入时审核页会把它们当新的「待处理变更」再列出来
  for (const change of await repo.listChanges()) {
    if (change.state === 'detected') {
      await repo.updateChange(change.id, { state: 'ignored' })
    }
  }

  let auxReport: AuxReport | undefined
  if (aux !== undefined) {
    try {
      auxReport = await aux.clearAuxiliary()
    } catch {
      // 清理端口自身炸了也不能挡账本清空；三项都按失败上报，提示用户再清一次
      auxReport = { aiCache: false, chat: false, attachments: false }
    }
  }

  return {
    entries: entries.length,
    batches: batches.length,
    ...(failedFiles.length === 0 ? {} : { failedFiles }),
    ...(auxReport === undefined ? {} : { aux: auxReport }),
  }
}
