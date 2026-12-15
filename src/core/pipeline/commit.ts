import type { Decision, Entry, Repo, Txn } from '../model/types'
import { t } from '../../i18n/strings'
import { entryFromTxn } from '../entry/from-txn'

export interface CommitResult {
  added: number
  skipped: number
  /**
   * 非致命问题（例如指纹索引写入失败）。
   *
   * 账已经写进 entries 了，索引可以从 entries 重建，所以不能把整体判为失败；
   * 调用方可以提示用户，但不应该回滚。
   */
  warnings?: string[]
}

/** 指纹索引更新失败时的提示文案 */
function fingerprintWarning(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  return t('err.store.fingerprint', { detail })
}

/**
 * 把已确认的决策提交入库。
 *
 * 只有 `action === 'accept'` 且 `state === 'confirmed'` 的条目才会写入。
 * drop / merge / unknown 不产生新条目（M0 没有合并落库能力）。
 *
 * 写库前逐条复核 `dedupKey`：同一个强 ID 在库里已经存在时跳过，
 * 避免「同一批确认两次 / 双击提交」写出两条一模一样的账。
 *
 * 写入顺序：先 appendEntries，再 addFingerprints。
 * 索引更新失败只记 warning，不让调用方以为整批失败——账已经写了、索引可重建。
 */
/**
 * 同进程内串行化提交：复核（await findByDedupKey）与 appendEntries 之间有
 * 窗口，两次并发提交都能通过复核再各写一条，双击提交会双写。串行化后
 * 第二次提交看到第一次已落库，复核阶段就会跳过。
 */
/** 按 repo 分链：不同账本互不阻塞，同一账本内的双击提交才需要串行 */
const commitChains = new WeakMap<Repo, Promise<unknown>>()

/** 进度回调：done 为已处理笔数，total 为本批总数 */
export type CommitProgress = (done: number, total: number) => void

export function commitDecisions(
  txns: Txn[],
  decisions: Decision[],
  repo: Repo,
  now: () => string = () => new Date().toISOString(),
  onProgress?: CommitProgress,
): Promise<CommitResult> {
  const chain = commitChains.get(repo) ?? Promise.resolve()
  const run = chain.then(
    () => commitDecisionsImpl(txns, decisions, repo, now, onProgress),
    () => commitDecisionsImpl(txns, decisions, repo, now, onProgress),
  )
  commitChains.set(repo, run.then(
    () => undefined,
    () => undefined,
  ))
  return run
}

async function commitDecisionsImpl(
  txns: Txn[],
  decisions: Decision[],
  repo: Repo,
  now: () => string,
  onProgress?: CommitProgress,
): Promise<CommitResult> {
  const byId = new Map<string, Txn>()
  for (const txn of txns) byId.set(txn.id, txn)

  const entries: Entry[] = []
  const warnings: string[] = []
  /** 本次待写入集合里已占用的 dedupKey，防止批内重复写两条 */
  const pendingKeys = new Set<string>()
  /** 无单号条目占用的指纹，作用同上 */
  const pendingFingerprints = new Set<string>()
  let skipped = 0
  const total = decisions.length

  for (let index = 0; index < decisions.length; index += 1) {
    const decision = decisions[index]!
    const txn = byId.get(decision.txnId)
    if (!txn) {
      skipped += 1
      onProgress?.(index + 1, total)
      continue
    }
    if (decision.action !== 'accept' || decision.state !== 'confirmed') {
      skipped += 1
      onProgress?.(index + 1, total)
      continue
    }

    const dedupKey = typeof txn.dedupKey === 'string' ? txn.dedupKey.trim() : ''
    // 空 dedupKey（无单号）不能当唯一键——库里所有无单号条目会共用空串
    if (dedupKey !== '') {
      const existing = await repo.findByDedupKey(dedupKey)
      if (existing !== null || pendingKeys.has(dedupKey)) {
        skipped += 1
        onProgress?.(index + 1, total)
        continue
      }
      pendingKeys.add(dedupKey)
    } else {
      // 空 dedupKey 不等于「一定不重复」：无单号记录只剩指纹这一道校验。
      // 同一笔手记两次、审核页双击提交，都在这里拦住。
      const fingerprint = txn.fingerprint
      if (fingerprint !== '') {
        if (
          pendingFingerprints.has(fingerprint) ||
          (await repo.findByFingerprint(fingerprint)) !== null
        ) {
          skipped += 1
          onProgress?.(index + 1, total)
          continue
        }
        pendingFingerprints.add(fingerprint)
      }
    }

    const timestamp = now()
    const entry: Entry = entryFromTxn(txn, timestamp)

    entries.push(entry)
    onProgress?.(index + 1, total)
  }

  if (entries.length > 0) {
    await repo.appendEntries(entries)
    try {
      await repo.addFingerprints(entries.map((entry) => entry.fingerprint))
    } catch (error) {
      warnings.push(fingerprintWarning(error))
    }
  }
  onProgress?.(total, total)

  const result: CommitResult = { added: entries.length, skipped }
  if (warnings.length > 0) result.warnings = warnings
  return result
}

/**
 * 重复导入核对：本批 txns 里有多少笔在库里已经存在。
 * 命中口径与提交复核一致：dedupKey 相同，或无单号时指纹相同。
 * 只做纯集合判断，不碰 DOM、不联网。
 */
export function countAlreadyMatched(txns: Txn[], entries: Entry[]): number {
  const dedupKeys = new Set(entries.map((entry) => entry.dedupKey).filter((key) => key !== ''))
  const fingerprints = new Set(entries.map((entry) => entry.fingerprint).filter((fp) => fp !== ''))
  let matched = 0
  for (const txn of txns) {
    if (txn.dedupKey !== '' && dedupKeys.has(txn.dedupKey)) {
      matched += 1
      continue
    }
    if (txn.fingerprint !== '' && fingerprints.has(txn.fingerprint)) matched += 1
  }
  return matched
}
