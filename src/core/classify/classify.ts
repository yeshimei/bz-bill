/**
 * 交易分类。纯函数，无 IO。
 *
 * 优先级：用户已指定 > 用户规则（categorize）> 按 flowType 分流 > 兜底。
 *
 * 按 flowType 分流是必须的：内置词典全是**支出**分类，收入行也拿它去匹配，
 * 就会出现「拼多多返现 1.50 元 → 购物」这种反直觉结果（而且置信度 0.95，
 * 直接进绿色区，用户滑过去永远看不见）。
 */

import { MERCHANT_DICT } from './dict'
import type { MerchantDictEntry } from './dict'
import { matchRuleOf } from './rules'

import type { Rule, Txn } from '../model/types'

export interface ClassifyResult {
  categoryId: string
  subCategoryId?: string
  confidence: number
  origin: 'rule' | 'dict' | 'fallback'
}

function dictResult(entry: MerchantDictEntry, confidence: number): ClassifyResult {
  return entry.subCategoryId === undefined
    ? { categoryId: entry.categoryId, confidence, origin: 'dict' }
    : {
        categoryId: entry.categoryId,
        subCategoryId: entry.subCategoryId,
        confidence,
        origin: 'dict',
      }
}

// ============================================================
// 词典索引
// ============================================================

/**
 * 2865 条词典不能每次分类都全表遍历：一次导入几千笔就是千万级 `includes`。
 *
 * - 精确命中：按 key 建 `Map`，O(1)。
 * - 包含命中：按 key 的首字建桶，只在 haystack 里出现过的首字桶内找最长匹配。
 *   代价从「全表」降到「haystack 里各首字桶大小之和」。
 *
 * 语义必须与改造前的全表遍历一致：多个 key 同时命中时取最长；
 * **同长度取数组靠前者**。桶内条目保留原始下标，跨桶比较时用
 * `长度 >，或长度相等且下标更小` 复现这个 tie-break。
 */
interface IndexedEntry {
  entry: MerchantDictEntry
  /** 在词典数组里的原始下标，用于「同长度取靠前」 */
  index: number
  keyLength: number
}

interface DictIndex {
  exact: Map<string, MerchantDictEntry>
  buckets: Map<string, IndexedEntry[]>
}

/** 按词典数组引用缓存索引；默认词典只建一次，测试注入的临时词典也各建一次 */
const INDEX_CACHE = new WeakMap<MerchantDictEntry[], DictIndex>()

function buildIndex(dict: MerchantDictEntry[]): DictIndex {
  const exact = new Map<string, MerchantDictEntry>()
  const buckets = new Map<string, IndexedEntry[]>()

  dict.forEach((entry, index) => {
    if (entry.key === '') return
    // 与旧实现 `dict.find(...)` 一致：重复 key 只认第一个
    if (!exact.has(entry.key)) exact.set(entry.key, entry)

    const first = entry.key[0]
    if (first === undefined) return
    const item: IndexedEntry = { entry, index, keyLength: entry.key.length }
    const bucket = buckets.get(first)
    if (bucket === undefined) buckets.set(first, [item])
    else bucket.push(item)
  })

  return { exact, buckets }
}

function indexOf(dict: MerchantDictEntry[]): DictIndex {
  let index = INDEX_CACHE.get(dict)
  if (index === undefined) {
    index = buildIndex(dict)
    INDEX_CACHE.set(dict, index)
  }
  return index
}

/** 精确命中：key 与 merchantKey 完全相等。 */
function findExactEntry(
  index: DictIndex,
  merchantKey: string,
): MerchantDictEntry | undefined {
  return index.exact.get(merchantKey)
}

/**
 * 包含命中：在 haystack 中找出现过的 key。
 * 多个 key 同时命中时取最长者，保证 `爱奇艺会员` 优先于 `爱奇艺`、`宠物医院` 优先于 `医院`。
 */
function findLongestEntry(index: DictIndex, haystack: string): MerchantDictEntry | undefined {
  let best: IndexedEntry | undefined
  const checkedFirst = new Set<string>()

  for (const first of haystack) {
    if (checkedFirst.has(first)) continue
    checkedFirst.add(first)

    const bucket = index.buckets.get(first)
    if (bucket === undefined) continue

    for (const item of bucket) {
      if (best !== undefined) {
        if (item.keyLength < best.keyLength) continue
        // 同长度：下标更靠后的条目不可能赢过已选中的更靠前者
        if (item.keyLength === best.keyLength && item.index > best.index) continue
      }
      if (!haystack.includes(item.entry.key)) continue
      best = item
    }
  }

  return best?.entry
}

// ============================================================
// 收入分类
// ============================================================

/**
 * 收入关键词 → 收入分类，按顺序命中即停。
 *
 * 顺序有讲究：先「工资」再「红包」，否则「工资红包」会被当成红包收入。
 * 收入分类**没有二级分类**：只定到 `cat_income_*`，不设 subCategoryId。
 */
const INCOME_KEYWORD_RULES: readonly { categoryId: string; keywords: readonly string[] }[] = [
  { categoryId: 'cat_income_salary', keywords: ['工资', '薪资', '薪'] },
  { categoryId: 'cat_income_bonus', keywords: ['奖金'] },
  { categoryId: 'cat_income_redpacket', keywords: ['红包', '返现', '返利', '奖励'] },
  { categoryId: 'cat_income_invest', keywords: ['收益', '利息', '分红'] },
]

/** 命中收入关键词的置信度 */
const INCOME_KEYWORD_CONFIDENCE = 0.9

/** 认不出收入类型时的兜底置信度 */
const INCOME_FALLBACK_CONFIDENCE = 0.8

/** 收入分类的匹配文本：商户 + 商品 + 备注，口径与用户规则的 keyword 一致 */
function incomeText(txn: Txn): string {
  return [txn.merchant, txn.description, txn.note]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' ')
}

/** 收入只认收入关键词，绝不去支出词典里匹配 */
function classifyIncome(txn: Txn): ClassifyResult {
  const text = incomeText(txn)
  for (const rule of INCOME_KEYWORD_RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) {
      return {
        categoryId: rule.categoryId,
        confidence: INCOME_KEYWORD_CONFIDENCE,
        origin: 'dict',
      }
    }
  }
  return {
    categoryId: 'cat_income_other',
    confidence: INCOME_FALLBACK_CONFIDENCE,
    origin: 'dict',
  }
}

// ============================================================
// 交易类型直出分类
// ============================================================

/**
 * 交易类型前缀 → 分类。
 *
 * 微信红包的商户名是「发给某某」，光看名字只会落进「商户未识别」，
 * 真正说明它是什么的是「交易类型」这一列。列里写了「微信红包」，
 * 那它就一定是人情往来，不需要再猜。
 *
 * 只认前缀：`微信红包（单发）` / `微信红包（群红包）` / `微信红包-退款`
 * 三种真实取值都要命中。`微信红包` 本身在 transfer 方向，走不到这里。
 */
const TRADE_TYPE_RULES: readonly {
  prefix: string
  categoryId: string
  subCategoryId?: string
}[] = [{ prefix: '微信红包', categoryId: 'cat_social', subCategoryId: 'cat_social_redpacket' }]

/** 交易类型直出的置信度：平台自己写的类型，不是推测 */
const TRADE_TYPE_CONFIDENCE = 0.9

function classifyByTradeType(txn: Txn): ClassifyResult | null {
  const type = typeof txn.tradeType === 'string' ? txn.tradeType.trim() : ''
  if (type === '') return null

  for (const rule of TRADE_TYPE_RULES) {
    if (!type.startsWith(rule.prefix)) continue
    return rule.subCategoryId === undefined
      ? { categoryId: rule.categoryId, confidence: TRADE_TYPE_CONFIDENCE, origin: 'rule' }
      : {
          categoryId: rule.categoryId,
          subCategoryId: rule.subCategoryId,
          confidence: TRADE_TYPE_CONFIDENCE,
          origin: 'rule',
        }
  }
  return null
}

// ============================================================
// 平台分类兜底（支付宝「交易分类」）
// ============================================================

/**
 * 支付宝 2026 版导出多出来的「交易分类」→ 内置分类。
 *
 * 内置词典认的是商户名，对「米线」「绿尚鲜」「油酥烧饼」这种本地小店没辙：
 * 真实账单里 89 笔支出只有 27 笔分类得出来。平台自己标的一级分类能全覆盖，
 * 所以拿它做**最后兜底**——词典命中过就轮不到它。
 *
 * 只收语义明确的几个。「充值缴费」把话费和水电燃气混在一起、
 * 「商业服务」「生活服务」太笼统，映射过去等于把错的分类写进账本，
 * 这些一律不映射，让它落回「其他」。
 */
const PLATFORM_CATEGORY_RULES: readonly {
  category: string
  categoryId: string
  subCategoryId?: string
}[] = [
  { category: '餐饮美食', categoryId: 'cat_food' },
  { category: '日用百货', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_daily' },
  { category: '服饰装扮', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_clothing' },
  { category: '宠物', categoryId: 'cat_pet' },
  { category: '文化休闲', categoryId: 'cat_entertainment' },
  { category: '教育培训', categoryId: 'cat_education' },
]

/**
 * 平台分类的置信度。
 *
 * 必须明显低于词典的 0.95：平台粒度粗、偶尔标错（烧饼店被标成「教育培训」）。
 * 取 0.55 是让它落在审核页的橙色区——用户扫一眼能看到，但不至于像 0.95
 * 那样直接沉进绿色区永远没人复核。
 */
const PLATFORM_CATEGORY_CONFIDENCE = 0.55

function classifyByPlatformCategory(txn: Txn): ClassifyResult | null {
  // 只有支付宝把这列当分类用。微信的 tradeType 是「转账」这种交易类型，
  // 通用来源的「交易类型」也是平台自己的说法，都不能拿来当分类。
  if (txn.sourceRef.source !== 'alipay') return null

  const category = typeof txn.tradeType === 'string' ? txn.tradeType.trim() : ''
  if (category === '') return null

  const rule = PLATFORM_CATEGORY_RULES.find((item) => item.category === category)
  if (rule === undefined) return null

  return rule.subCategoryId === undefined
    ? { categoryId: rule.categoryId, confidence: PLATFORM_CATEGORY_CONFIDENCE, origin: 'dict' }
    : {
        categoryId: rule.categoryId,
        subCategoryId: rule.subCategoryId,
        confidence: PLATFORM_CATEGORY_CONFIDENCE,
        origin: 'dict',
      }
}

export function classifyTransaction(
  txn: Txn,
  rules: Rule[],
  dict: MerchantDictEntry[] = MERCHANT_DICT,
): ClassifyResult {
  // 用户已经指定过分类：原样保留，不被规则或词典覆盖
  const presetCategoryId = typeof txn.categoryId === 'string' ? txn.categoryId.trim() : ''
  if (presetCategoryId !== '') {
    const result: ClassifyResult = {
      categoryId: presetCategoryId,
      confidence: 1,
      origin: 'rule',
    }
    if (txn.subCategoryId !== undefined && txn.subCategoryId !== '') {
      result.subCategoryId = txn.subCategoryId
    }
    return result
  }

  // 用户规则：只有 categorize 动作才产出分类。这里必须按动作取规则，
  // 同一个商户身上可能还挂着「删除」「改名」规则，一把抓会拿到不相关的那个。
  const rule = matchRuleOf(txn, rules, 'categorize')
  if (rule !== null) {
    const ruleCategoryId = rule.categoryId?.trim()
    if (ruleCategoryId !== undefined && ruleCategoryId !== '') {
      const result: ClassifyResult = { categoryId: ruleCategoryId, confidence: 0.98, origin: 'rule' }
      const ruleSubCategoryId = rule.subCategoryId?.trim()
      if (ruleSubCategoryId !== undefined && ruleSubCategoryId !== '') {
        result.subCategoryId = ruleSubCategoryId
      }
      return result
    }
  }

  // 转账（还款 / 理财申赎 / 个人之间转账）：不参与收支统计，不需要分类。
  // 返回空 categoryId 表示「未分类」，而不是随便安一个「其他」——
  // 安了就成了真的「其他支出」，统计里会混进不该有的东西。
  if (txn.flowType === 'transfer') {
    return { categoryId: '', confidence: 0, origin: 'fallback' }
  }

  // 收入：只在收入分类里找（下面的词典全是支出分类，绝不能拿来匹配收入）
  if (txn.flowType === 'income') return classifyIncome(txn)

  // 交易类型能直出分类时（微信红包），不必再猜商户名
  const byTradeType = classifyByTradeType(txn)
  if (byTradeType !== null) return byTradeType

  // 以下是支出（含 refund）的原有逻辑，一个字都没改：merchantKey 精确命中 → 包含命中 → 原文关键词

  // 词典：merchantKey 精确命中 / 包含命中
  const dictIndex = indexOf(dict)
  const merchantKey = txn.merchantKey.toLowerCase()
  if (merchantKey !== '') {
    const exact = findExactEntry(dictIndex, merchantKey)
    if (exact !== undefined) return dictResult(exact, 0.95)

    const contained = findLongestEntry(dictIndex, merchantKey)
    // 包含命中不可靠：小米粥铺含「小米」→ 数码、苹果园水果店含「苹果」→ 数码、
    // 全家福饺子馆含「全家」→ 日用。给 0.95 会直接沉进绿区，用户永远看不到；
    // 压到 0.82（低于 green 的 0.9）让它进黄区，按商户聚合后复核一次就够。
    if (contained !== undefined) return dictResult(contained, 0.82)
  }

  // 关键词命中：merchantKey 不可用时，退回 merchant 原文
  const merchant = txn.merchant.toLowerCase()
  if (merchant !== '') {
    const keyword = findLongestEntry(dictIndex, merchant)
    if (keyword !== undefined) return dictResult(keyword, 0.85)
  }

  // 平台自己标的一级分类（支付宝「交易分类」）：词典没收录的本地小店全靠它
  const byPlatformCategory = classifyByPlatformCategory(txn)
  if (byPlatformCategory !== null) return byPlatformCategory

  // 兜底
  return { categoryId: 'cat_other', confidence: 0.3, origin: 'fallback' }
}
