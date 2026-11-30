import type { Decision, Entry, Repo, Txn } from '../model/types'
import { t } from '../../i18n/strings'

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

export function commitDecisions(
  txns: Txn[],
  decisions: Decision[],
  repo: Repo,
  now: () => string = () => new Date().toISOString(),
): Promise<CommitResult> {
  const chain = commitChains.get(repo) ?? Promise.resolve()
  const run = chain.then(
    () => commitDecisionsImpl(txns, decisions, repo, now),
    () => commitDecisionsImpl(txns, decisions, repo, now),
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

  for (const decision of decisions) {
    const txn = byId.get(decision.txnId)
    if (!txn) {
      skipped += 1
      continue
    }
    if (decision.action !== 'accept' || decision.state !== 'confirmed') {
      skipped += 1
      continue
    }

    const dedupKey = typeof txn.dedupKey === 'string' ? txn.dedupKey.trim() : ''
    // 空 dedupKey（无单号）不能当唯一键——库里所有无单号条目会共用空串
    if (dedupKey !== '') {
      const existing = await repo.findByDedupKey(dedupKey)
      if (existing !== null || pendingKeys.has(dedupKey)) {
        skipped += 1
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
          continue
        }
        pendingFingerprints.add(fingerprint)
      }
    }

    const timestamp = now()
    // to-txn 永远会给 accountId 赋值，没识别出来时是 'acct_external'
    // （resolve.ts 的兜底 id），不是 'external'。按 undefined/'external' 判断
    // 会让未识别账户全被标成 rule，账户来源不可信。
    const accountFallback =
      txn.accountId === undefined || txn.accountId === '' || txn.accountId === 'acct_external'
    const entry: Entry = {
      id: `e_${txn.id}`,
      txnId: txn.id,
      batchId: txn.batchId,
      date: txn.date,
      occurredAt: txn.occurredAt,
      amountCents: txn.amountCents,
      direction: txn.direction,
      flowType: txn.flowType,
      merchant: txn.merchant,
      merchantKey: txn.merchantKey,
      tags: txn.tags ?? [],
      fromAccountId: txn.accountId ?? 'external',
      accountOrigin: accountFallback ? 'fallback' : 'rule',
      sourceRef: txn.sourceRef,
      externalId: txn.externalId,
      fingerprint: txn.fingerprint,
      dedupKey: txn.dedupKey,
      createdAt: timestamp,
      updatedAt: timestamp,
    }

    if (txn.categoryId) entry.categoryId = txn.categoryId
    if (txn.subCategoryId) entry.subCategoryId = txn.subCategoryId
    if (txn.description) entry.description = txn.description
    if (txn.payMethod) entry.payMethod = txn.payMethod
    if (txn.note) entry.note = txn.note
    if (txn.attachments !== undefined && txn.attachments.length > 0) {
      entry.attachments = [...txn.attachments]
    }
    if (txn.sourceStatus) entry.sourceStatus = txn.sourceStatus
    if (txn.tradeType) entry.tradeType = txn.tradeType

    entries.push(entry)
  }

  if (entries.length > 0) {
    await repo.appendEntries(entries)
    try {
      await repo.addFingerprints(entries.map((entry) => entry.fingerprint))
    } catch (error) {
      warnings.push(fingerprintWarning(error))
    }
  }

  const result: CommitResult = { added: entries.length, skipped }
  if (warnings.length > 0) result.warnings = warnings
  return result
}
