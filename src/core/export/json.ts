/**
 * JSON 导出 / 导入。
 *
 * 纯函数，无 IO。导出格式固定为 `{ meta, entries }`，
 * `meta.schemaVersion` 是不兼容变更的唯一判据：不认识的版本一律拒绝导入。
 */

import type { Direction, Entry, FlowType, SourceId } from '../model/types'
import { t } from '../../i18n/strings'

/** 当前导出格式版本。字段结构不兼容变更时 +1。 */
export const SCHEMA_VERSION = 1

/** 导出范围：`view` 当前视图（期间/筛选/搜索生效），`all` 全库备份 */
export type ExportScope = 'view' | 'all'

export interface JsonExportMeta {
  schemaVersion: number
  exportedAt: string
  appVersion: string
  /** 这份 JSON 是当前视图还是全库备份；旧备份没有此字段 */
  scope?: ExportScope
}

export function toJson(entries: Entry[], meta: JsonExportMeta): string {
  return JSON.stringify({ meta, entries }, null, 2)
}

export function fromJson(text: string): { meta: JsonExportMeta; entries: Entry[] } {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error(t('err.json.empty'))
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(t('err.json.parse', { reason }))
  }

  if (!isRecord(parsed)) {
    throw new Error(t('err.json.root'))
  }

  const meta = parseMeta(parsed.meta)

  if (!Array.isArray(parsed.entries)) {
    throw new Error(t('err.json.entries'))
  }

  const entries = parsed.entries.map((item, index) => parseEntry(item, index))

  return { meta, entries }
}

// ============================================================
// meta
// ============================================================

function parseMeta(value: unknown): JsonExportMeta {
  if (!isRecord(value)) {
    throw new Error(t('err.json.noMeta'))
  }

  const version = value.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new Error(t('err.json.schemaInt'))
  }
  if (version !== SCHEMA_VERSION) {
    throw new Error(t('err.json.schemaUnsupported', { version, current: SCHEMA_VERSION }))
  }

  if (typeof value.exportedAt !== 'string') {
    throw new Error(t('err.json.exportedAt'))
  }
  if (typeof value.appVersion !== 'string') {
    throw new Error(t('err.json.appVersion'))
  }

  const scope = readOptionalEnum<ExportScope>(
    value,
    'scope',
    'meta',
    new Set(['view', 'all']),
  )

  return {
    schemaVersion: version,
    exportedAt: value.exportedAt,
    appVersion: value.appVersion,
    ...(scope === undefined ? {} : { scope }),
  }
}

// ============================================================
// entries
// ============================================================

const FLOW_TYPES: ReadonlySet<string> = new Set<FlowType>([
  'expense',
  'income',
  'refund',
  'transfer',
])

const DIRECTIONS: ReadonlySet<string> = new Set<Direction>(['out', 'in'])

const ACCOUNT_ORIGINS: ReadonlySet<string> = new Set(['rule', 'user', 'fallback'])

const SOURCE_IDS: ReadonlySet<string> = new Set<string>([
  'alipay',
  'wechat',
  'meituan',
  'douyin',
  'jd',
  'taobao',
  'pdd',
  'cmb',
  'bank',
  'manual',
  'screenshot',
  'generic',
])

function parseEntry(value: unknown, index: number): Entry {
  const path = `entries[${index}]`
  if (!isRecord(value)) {
    throw new Error(t('err.json.object', { path }))
  }

  const id = requireString(value, 'id', path)
  const batchId = requireString(value, 'batchId', path)
  const occurredAt = requireString(value, 'occurredAt', path)
  const date = requireString(value, 'date', path)
  const merchant = requireString(value, 'merchant', path)
  const merchantKey = requireString(value, 'merchantKey', path)
  const fromAccountId = requireString(value, 'fromAccountId', path)
  const fingerprint = requireString(value, 'fingerprint', path)
  const dedupKey = requireString(value, 'dedupKey', path)
  const createdAt = requireString(value, 'createdAt', path)
  const updatedAt = requireString(value, 'updatedAt', path)

  const amountCents = requireInteger(value, 'amountCents', path)
  if (amountCents < 0) {
    throw new Error(t('err.json.negative', { path }))
  }

  const direction = requireEnum<Direction>(
    value,
    'direction',
    path,
    DIRECTIONS,
    'out|in',
  )
  const flowType = requireEnum<FlowType>(
    value,
    'flowType',
    path,
    FLOW_TYPES,
    'expense|income|refund|transfer',
  )
  const accountOrigin = requireEnum<'rule' | 'user' | 'fallback'>(
    value,
    'accountOrigin',
    path,
    ACCOUNT_ORIGINS,
    'rule|user|fallback',
  )

  const rawTags = value.tags
  if (!Array.isArray(rawTags) || rawTags.some((tag) => typeof tag !== 'string')) {
    throw new Error(t('err.json.stringArray', { path }))
  }
  const tags = rawTags as string[]

  const sourceRef = value.sourceRef
  if (!isRecord(sourceRef)) {
    throw new Error(t('err.json.sourceRef', { path }))
  }
  const source = requireSource(sourceRef, 'source', `${path}.sourceRef`)
  const sourceBatchId = requireString(sourceRef, 'batchId', `${path}.sourceRef`)
  const rowNo = requireInteger(sourceRef, 'rowNo', `${path}.sourceRef`)
  if (rowNo < 0) {
    throw new Error(t('err.json.rowNo', { path }))
  }

  const externalId = value.externalId
  if (externalId !== null && typeof externalId !== 'string') {
    throw new Error(t('err.json.externalId', { path }))
  }

  const entry: Entry = {
    id,
    batchId,
    occurredAt,
    date,
    amountCents,
    direction,
    flowType,
    merchant,
    merchantKey,
    tags,
    fromAccountId,
    accountOrigin,
    sourceRef: { source, batchId: sourceBatchId, rowNo },
    externalId,
    fingerprint,
    dedupKey,
    createdAt,
    updatedAt,
  }

  assignOptionalString(entry, 'txnId', value, path)
  assignOptionalString(entry, 'toAccountId', value, path)
  assignOptionalString(entry, 'description', value, path)
  assignOptionalString(entry, 'categoryId', value, path)
  assignOptionalString(entry, 'subCategoryId', value, path)
  assignOptionalString(entry, 'payMethod', value, path)
  assignOptionalString(entry, 'note', value, path)
  assignOptionalString(entry, 'refundOf', value, path)
  // 下面四个以前没恢复：测试夹具里恰好没有这些字段，所以往返测试一直是绿的
  assignOptionalString(entry, 'sourceStatus', value, path)
  assignOptionalString(entry, 'tradeType', value, path)

  const extraFields = readOptionalStringMap(value, 'extraFields', path)
  if (extraFields !== undefined) entry.extraFields = extraFields

  const reimbursement = readOptionalEnum<'pending' | 'done'>(
    value,
    'reimbursement',
    path,
    new Set(['pending', 'done']),
  )
  if (reimbursement !== undefined) entry.reimbursement = reimbursement

  const attachments = value.attachments
  if (attachments !== undefined) {
    if (!Array.isArray(attachments) || attachments.some((item) => typeof item !== 'string')) {
      throw new Error(t('err.json.attachments', { path }))
    }
    if (attachments.length > 0) entry.attachments = attachments as string[]
  }

  const isStatement = readOptionalBoolean(value, 'isStatement', path)
  if (isStatement !== undefined) entry.isStatement = isStatement

  return entry
}

function assignOptionalString(
  entry: Entry,
  field:
    | 'txnId'
    | 'toAccountId'
    | 'description'
    | 'categoryId'
    | 'subCategoryId'
    | 'payMethod'
    | 'note'
    | 'refundOf'
    | 'sourceStatus'
    | 'tradeType',
  record: Record<string, unknown>,
  path: string,
): void {
  const value = record[field]
  if (value === undefined) return
  if (typeof value !== 'string') {
    throw new Error(t('err.json.string', { path, field }))
  }
  entry[field] = value
}

function readOptionalBoolean(
  record: Record<string, unknown>,
  field: string,
  path: string,
): boolean | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new Error(t('err.json.boolean', { path, field }))
  }
  return value
}

/** 自由字段：字符串 → 字符串的可选字典；值不是字符串就报错，不静默吞 */
function readOptionalStringMap(
  record: Record<string, unknown>,
  field: string,
  path: string,
): Record<string, string> | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new Error(t('err.json.object', { path: `${path}.${field}` }))
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      throw new Error(t('err.json.string', { path: `${path}.${field}`, field: key }))
    }
    out[key] = item
  }
  return out
}

function readOptionalEnum<T extends string>(
  record: Record<string, unknown>,
  field: string,
  path: string,
  allowed: ReadonlySet<string>,
): T | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new Error(t('err.json.badValue', { path, field }))
  }
  return value as T
}

// ============================================================
// 基础校验
// ============================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(
  record: Record<string, unknown>,
  field: string,
  path: string,
): string {
  const value = record[field]
  if (typeof value !== 'string') {
    throw new Error(t('err.json.string', { path, field }))
  }
  return value
}

function requireInteger(
  record: Record<string, unknown>,
  field: string,
  path: string,
): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(t('err.json.integer', { path, field }))
  }
  return value
}

/**
 * 来源校验：内置枚举，或用户自建来源的 `custom:<id>`。
 *
 * 备份是在另一台设备上恢复的，那台机器不一定还留着同一条来源配置；
 * 这里只校验形状，不要求 `custom:` 在设置里存在，否则备份直接导不回来。
 */
function requireSource(record: Record<string, unknown>, field: string, path: string): SourceId {
  const value = record[field]
  if (typeof value !== 'string' || (!SOURCE_IDS.has(value) && !value.startsWith('custom:'))) {
    throw new Error(
      t('err.json.oneOf', { path, field, list: t('err.json.validSource') }),
    )
  }
  return value as SourceId
}

function requireEnum<T extends string>(
  record: Record<string, unknown>,
  field: string,
  path: string,
  allowed: ReadonlySet<string>,
  description: string,
): T {
  const value = record[field]
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new Error(t('err.json.oneOf', { path, field, list: description }))
  }
  return value as T
}
