/**
 * AI 分类结果的本地缓存。
 *
 * 存在的理由很简单：同一个「天豪」在一年账单里出现 11 次，在第二年账单里还会出现。
 * 每次都花钱重新问一遍是纯浪费。缓存键是 `flowType + merchantKey`——
 * 同一商户名在「支出」和「退款」下是两回事，不能互相顶替。
 *
 * 格式是 JSONL，一行一条：坏一行只损失一条缓存，不会整份读不出来。
 *
 * 每条记录带三样命中口径（P2-16）：版本号 `v`、模型名、分类树指纹。
 * 换模型、分类树增删改、缓存格式升级，旧记录都不再命中；缺版本号的
 * 老文件整体作废，不会把旧错答案顶到新账本上。
 */

import { sha1Hex } from '../util/sha1'
import type { Category, FlowType } from '../model/types'
import type { AiSuggestion } from './types'

const FLOW_TYPES: readonly FlowType[] = ['expense', 'income', 'refund', 'transfer']

/**
 * 缓存格式版本：记录结构 / 模型口径 / 分类树口径 / prompt 字段集合变了就 +1，
 * 旧缓存自动失效。
 *
 * v1 没有版本号，弃权（categoryId === null）也被写进去，结果是「新增分类对
 * 老商户永不生效」。v2 键里带版本、弃权不落缓存；v3 记录内带版本号、模型与
 * 分类树指纹，换模型 / 改树后旧记录不再命中。v4 prompt 补送备注与自由字段，
 * 缓存键再带上下文指纹。
 */
export const CACHE_VERSION = 4

/** 缓存键：版本 + 流类型 + 商户名 + 上下文指纹，用 NUL 分隔避免拼接歧义 */
export function suggestionKey(flowType: string, merchantKey: string, ctx = ''): string {
  return `v${CACHE_VERSION}\u0000${flowType}\u0000${merchantKey}\u0000${ctx}`
}

/**
 * 送模上下文指纹：商品说明 / 备注 / 交易类型 / 自由字段排序后哈希。
 *
 * 同一商户名但上下文不同（例如同名商户一笔话费一笔奶茶），缓存不能互相顶替；
 * 键顺序无关，相同内容稳定。
 */
export function contextFingerprint(item: {
  description?: string
  note?: string
  tradeType?: string
  extra?: Record<string, string>
}): string {
  const parts: string[] = [item.description ?? '', item.note ?? '', item.tradeType ?? '']
  if (item.extra !== undefined) {
    for (const key of Object.keys(item.extra).sort()) {
      parts.push(`${key}=${item.extra[key] ?? ''}`)
    }
  }
  return sha1Hex(parts.join('␟')).slice(0, 16)
}

/** 命中缓存需要对齐的元信息：模型 + 分类树指纹 */
export interface CacheMatchMeta {
  model: string
  tree: string
}

/**
 * 分类树指纹：id / 名称 / 父级 / 顺序排序后哈希。
 *
 * 树增删改（尤其是用户自定义分类）之后，按旧树问出来的「放进哪个分类」
 * 不再成立，指纹变了旧缓存自然失效。
 */
export function categoryTreeFingerprint(categories: readonly Category[]): string {
  const rows = categories
    .map((category) => [category.id, category.name, category.parentId ?? '', String(category.order)].join('|'))
    .sort()
  return sha1Hex(rows.join('\n')).slice(0, 12)
}

/** 这条缓存能不能用在当前模型与分类树上；弃权记录不参与命中 */
export function cacheEntryMatches(record: AiSuggestion, meta: CacheMatchMeta): boolean {
  return (
    record.categoryId !== null &&
    record.model === meta.model &&
    (record.tree ?? '') === meta.tree
  )
}

export function serializeSuggestions(
  suggestions: readonly AiSuggestion[],
  meta?: CacheMatchMeta,
): string {
  // 弃权不落缓存：模型说「不知道」不是结论，下次有分类树更新时应该重新问
  return suggestions
    .filter((item) => item.categoryId !== null)
    .map((item) => {
      // 记录自己的模型与分类树指纹优先，meta 只给「还没有值」的记录补。
      // 合并旧缓存落盘时（main.ts 的 saveAiCache）如果拿当前 meta 给每条重新
      // 盖章，旧模型 / 旧树下的结论就会被读成新结果，换模型和改树形同虚设。
      const model = item.model !== '' ? item.model : (meta?.model ?? item.model)
      const tree = item.tree !== undefined && item.tree !== '' ? item.tree : (meta?.tree ?? '')
      const payload: Record<string, unknown> = {
        ...item,
        v: CACHE_VERSION,
        model,
      }
      if (tree !== '') payload.tree = tree
      return JSON.stringify(payload)
    })
    .join('\n')
}

/** 校验一条记录是否具备渲染所需的全部字段 */
function isSuggestion(value: unknown): value is AiSuggestion {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>

  // 版本对齐：无版本号 / 版本不符的老记录整体作废，不顶替新结果
  if (record.v !== CACHE_VERSION) return false

  if (typeof record.merchantKey !== 'string' || record.merchantKey === '') return false
  if (typeof record.flowType !== 'string') return false
  if (!FLOW_TYPES.includes(record.flowType as FlowType)) return false
  if (typeof record.confidence !== 'number' || !Number.isFinite(record.confidence)) return false
  if (typeof record.model !== 'string') return false
  if (typeof record.createdAt !== 'string') return false

  // categoryId 必须显式存在：string 或 null，缺字段是旧版记录，不能当弃权用
  const categoryId = record.categoryId
  if (categoryId !== null && typeof categoryId !== 'string') return false
  if (typeof categoryId === 'string' && categoryId === '') return false

  if (record.subCategoryId !== undefined && typeof record.subCategoryId !== 'string') return false
  if (record.ctx !== undefined && typeof record.ctx !== 'string') return false

  return true
}

/** JSONL 文本 → 建议列表；坏行跳过，不抛错 */
export function parseSuggestionCache(text: string): AiSuggestion[] {
  if (typeof text !== 'string' || text.trim() === '') return []

  const out: AiSuggestion[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue

    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (isSuggestion(value)) out.push(value)
  }
  return out
}
