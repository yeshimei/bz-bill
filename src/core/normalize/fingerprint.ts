/**
 * 去重标识：强 ID（dedupKey）与兜底指纹（fingerprint）。
 *
 * 公式见 `docs/design.md` 第 6 节，实现必须与之逐字一致，
 * 否则老数据的指纹会失配、增量导入会重复。
 */

import { sha1Hex } from '../util/sha1'

import type { SourceId } from '../model/types'
import type { FingerprintInput } from './types'

/** 指纹截断到前 16 位十六进制 */
const FINGERPRINT_LENGTH = 16

/**
 * 账单导出里用来占位的「单号」。
 *
 * 这些值不是唯一 ID：两笔完全不同的交易可能共用 `-` 或 `/`，
 * 当成强 ID 会让第二笔被 L1 判重复直接丢掉。
 * 比较前会做 NFKC（全角转半角）+ 去首尾空白 + 小写。
 */
const PLACEHOLDER_EXTERNAL_IDS: ReadonlySet<string> = new Set([
  '-',
  '--',
  '—',
  '——',
  '/',
  '0',
  '00',
  '000',
  '0.00',
  '无',
  'none',
  'n/a',
  'null',
])

/** 占位判断用的规范化：全角转半角 → 去首尾空白 → 小写 */
function normalizeExternalId(externalId: string): string {
  return externalId.normalize('NFKC').trim().toLowerCase()
}

/**
 * 强 ID：`${source}|${externalId}`。
 *
 * 没有平台单号时返回 `null`：
 * - `null` / 空串 / 纯空白
 * - 占位单号：`-`、`/`、`0`、`N/A`、`null`（忽略大小写与首尾空白，全角同样生效）
 *
 * 返回值保留原始大小写，只去掉首尾空白并做 NFKC（全角→半角）。
 * 宽度归一是必要的：同一平台单号一次导出成半角、一次成全角时，若 key
 * 保留宽度差异，L1 强 ID 去重会失效、同一笔重复入账。大小写不折叠，避免
 * 与历史 dedupKey 失配——那会让老账对新导入完全失去去重能力。
 */
export function buildDedupKey(source: SourceId, externalId: string | null): string | null {
  if (externalId === null || externalId === undefined) return null

  const id = externalId.normalize('NFKC').trim()
  if (id === '') return null
  if (PLACEHOLDER_EXTERNAL_IDS.has(normalizeExternalId(externalId))) return null

  return `${source}|${id}`
}

/**
 * 兜底指纹：sha1 取前 16 位十六进制。
 *
 * 归一化规则：
 * - `occurredAt` 截到分钟（同分钟内的秒差视为同一笔）
 * - `amountCents` 取绝对值整数（符号由 flowType / direction 表达）
 * - `merchantKey` 去掉所有空白
 * - `payMethod` 不参与
 *
 * 注意：分钟粒度注定会碰撞（12:31:05 与 12:31:40 同额同商户）。
 * 所以指纹只能作为「疑似重复」的候选依据，不能硬判 duplicate——
 * 见 `src/core/match/match.ts` 的 L2。
 */
export function buildFingerprint(input: FingerprintInput): string {
  const occurredAt = input.occurredAt.slice(0, 16)
  const amountCents = Math.abs(Math.trunc(input.amountCents))
  const merchantKey = input.merchantKey.replace(/\s+/g, '')

  const payload = [
    input.source,
    input.accountId,
    occurredAt,
    String(amountCents),
    input.direction,
    merchantKey,
  ].join('|')

  return sha1Hex(payload).slice(0, FINGERPRINT_LENGTH)
}
