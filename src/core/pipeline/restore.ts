import { commitDecisions } from './commit'
import { entryFromTxn } from '../entry/from-txn'
import type { Decision, DroppedRecord, Repo } from '../model/types'

export interface RestoreResult {
  added: number
  skipped: number
  /** 被去重拦下的记录 id；UI 用它问「仍要强制恢复吗」 */
  skippedIds: string[]
}

export interface RestoreOptions {
  /**
   * 强制恢复：跳过去重复核，直接把快照写进账本。
   * 只给用户明确确认过的场景用——库里已有同单号时正常路径必须拦。
   */
  force?: boolean
  now?: () => string
}

/** 入库条目的 id 规则（与 core/entry/from-txn.ts 的 `e_${txn.id}` 保持一致） */
function entryIdOf(txnId: string): string {
  return `e_${txnId}`
}

/**
 * 把已忽略的账恢复进账本。
 *
 * 从 `core/review/` 搬到 `core/pipeline/`：这里通过 repo 读写账本，是 IO 编排，
 * 而 AGENTS 硬约束 7 规定 review/ 不许有 IO。逻辑本身不变。
 *
 * 正常路径三步：预筛库里已有的 → 批量写库 → 按**实际入库的 entry id** 精确删
 * 已忽略。最后一步不能用「查得到 dedupKey 就算恢复」：批量恢复里两条同单号时，
 * 头一条进库后第二条的查重会命中它，按查重判断会把没入库的第二条也删掉，
 * 账就静默丢了。
 *
 * `force` 路径直接 `appendEntries`：同一笔在库里已有、但用户确认「这条不是重复」
 * 时，去重复核会一直拦，必须绕过去——写库仍是确定性代码，不碰 AI。
 */
export async function restoreDroppedRecords(
  records: readonly DroppedRecord[],
  repo: Repo,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  if (records.length === 0) return { added: 0, skipped: 0, skippedIds: [] }

  const now = options.now ?? (() => new Date().toISOString())

  if (options.force === true) {
    const entries = records.map((record) => entryFromTxn({ ...record.txn }, now()))
    await repo.appendEntries(entries)
    const fingerprints = entries.map((entry) => entry.fingerprint).filter((fp) => fp !== '')
    if (fingerprints.length > 0) await repo.addFingerprints(fingerprints)
    await repo.removeDropped(records.map((record) => record.id))
    return { added: entries.length, skipped: 0, skippedIds: [] }
  }

  const toRestore: DroppedRecord[] = []
  const skippedIds: string[] = []

  for (const record of records) {
    const dedupKey = typeof record.txn.dedupKey === 'string' ? record.txn.dedupKey.trim() : ''
    const fingerprint =
      typeof record.txn.fingerprint === 'string' ? record.txn.fingerprint.trim() : ''
    const exists =
      dedupKey !== ''
        ? (await repo.findByDedupKey(dedupKey)) !== null
        : fingerprint !== ''
          ? (await repo.findByFingerprint(fingerprint)) !== null
          : false
    if (exists) {
      skippedIds.push(record.id)
      continue
    }
    toRestore.push(record)
  }

  if (toRestore.length === 0) {
    return { added: 0, skipped: skippedIds.length, skippedIds }
  }

  const txns = toRestore.map((record) => ({ ...record.txn }))
  const decisions: Decision[] = toRestore.map((record) => ({
    txnId: record.txn.id,
    action: 'accept',
    confidence: 1,
    origin: 'user',
    locked: true,
    state: 'confirmed',
  }))
  await commitDecisions(txns, decisions, repo, now)

  const landedIds: string[] = []
  for (const record of toRestore) {
    if ((await repo.getEntry(entryIdOf(record.txn.id))) !== null) landedIds.push(record.id)
    else skippedIds.push(record.id)
  }

  // 一次传整组：JSONL 实现每次 removeDropped 都会重写整个批次文件，
  // 逐条调用会让 180 笔的恢复变成 180 次重写
  if (landedIds.length > 0) await repo.removeDropped(landedIds)

  return { added: landedIds.length, skipped: skippedIds.length, skippedIds }
}
