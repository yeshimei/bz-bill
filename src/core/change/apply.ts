import { isRefundedStatus } from '../normalize/flow'

import type { ChangeRecord, Entry, Repo } from '../model/types'

export interface ApplyChangesResult {
  applied: number
  skipped: number
}

/**
 * 变更记录里的金额字段。金额一律是正整数分（types.ts 契约），
 * changes.jsonl 是磁盘上的明文、可被手改或写坏，不能无条件信它：
 * 12.5 或 -100 一旦写进 Entry 就破了「整数分」这条硬约束。
 */
function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 应用变更。
 *
 * - 状态变成退款：**新增**一条 `flowType='refund'` 的冲销条目，原条目一字不动。
 *   直接把原支出改成退款会让「当时确实花过这笔」的历史消失，统计也对不上。
 * - 金额/方向变了：更新原条目（这是平台改单，不是新交易）。
 * - 已忽略 / 已应用的变更不重复执行。
 */
export async function applyChanges(
  repo: Repo,
  changes: ChangeRecord[],
): Promise<ApplyChangesResult> {
  let applied = 0
  let skipped = 0
  const now = new Date().toISOString()

  for (const change of changes) {
    if (change.state !== 'detected') {
      skipped += 1
      continue
    }

    const entry = await repo.getEntry(change.entryId)
    if (entry === null) {
      skipped += 1
      continue
    }

    const afterAmount = numberField(change.after.amountCents)
    const afterFlow = stringField(change.after.flowType)
    const afterStatus = stringField(change.after.sourceStatus)
    const afterFingerprint = stringField(change.after.fingerprint)
    const afterDate = stringField(change.after.date)
    const afterOccurredAt = stringField(change.after.occurredAt)

    // 状态变成退款：微信的支出行标「已全额退款」时 flowType 仍是 expense
    // （normalize 给的是 expense + dropReason），只看 afterFlow 会漏掉这种，
    // 原支出永远不改、退款也永远不冲销。所以状态文本也要看。
    const becameRefund = isRefundedStatus(afterStatus ?? '')

    if (change.kind === 'status_changed' && (afterFlow === 'refund' || becameRefund)) {
      // 幂等与累计口径：全库按 refundOf 查已有的冲销（不能按 entry.batchId 过滤——
      // 重新导入后原条目的 batchId 会变，按批查就找不到之前那条冲销，净额被双重冲减）。
      // 部分退款先冲了一部分，后来平台改成全额退款时，不能因为「已有冲销」就整条跳过：
      // 只按退款金额累计，补还没冲销的差额；已冲够就幂等跳过。退款额下调时也不回删
      // 已有冲销（历史账不动，design §8.5）。
      const siblings = await repo.listEntries()
      const existingRefunds = siblings.filter((item) => item.refundOf === entry.id)
      const reversedCents = existingRefunds.reduce((sum, item) => sum + item.amountCents, 0)
      const targetCents = afterAmount ?? entry.amountCents
      const gapCents = targetCents - reversedCents

      if (gapCents <= 0) {
        await repo.updateChange(change.id, { state: 'applied' })
        applied += 1
        continue
      }

      const refund: Entry = {
        ...entry,
        id: `e_refund_${change.id}_${existingRefunds.length + 1}`,
        date: afterDate ?? entry.date,
        occurredAt: afterOccurredAt ?? entry.occurredAt,
        amountCents: gapCents,
        direction: 'in',
        flowType: 'refund',
        refundOf: entry.id,
        externalId: null,
        // 空 dedupKey：原单号属于原支出，冲销条目不能把索引抢走
        dedupKey: '',
        fingerprint: afterFingerprint ?? entry.fingerprint,
        sourceStatus: afterStatus,
        createdAt: now,
        updatedAt: now,
      }
      await repo.appendEntries([refund])
    } else {
      const patch: Partial<Entry> = { updatedAt: now }
      if (afterAmount !== null) patch.amountCents = afterAmount
      if (stringField(change.after.direction) !== undefined) {
        patch.direction = stringField(change.after.direction) as Entry['direction']
      }
      if (afterFlow !== undefined) patch.flowType = afterFlow as Entry['flowType']
      if (afterStatus !== undefined) patch.sourceStatus = afterStatus
      if (afterFingerprint !== undefined) patch.fingerprint = afterFingerprint
      if (afterDate !== undefined) patch.date = afterDate
      if (afterOccurredAt !== undefined) patch.occurredAt = afterOccurredAt
      await repo.updateEntry(entry.id, patch)
    }

    await repo.updateChange(change.id, { state: 'applied' })
    applied += 1
  }

  return { applied, skipped }
}
