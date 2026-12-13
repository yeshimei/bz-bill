/**
 * 交易分类。纯函数，无 IO。
 *
 * 优先级：用户已指定 > 用户规则（categorize）> 按 flowType 分流 > 兜底。
 *
 * 按 flowType 分流是必须的：内置词典全是**支出**分类，收入行也拿它去匹配，
 * 就会出现「拼多多返现 1.50 元 → 购物」这种反直觉结果（而且置信度 0.95，
 * 直接进绿色区，用户滑过去永远看不见）。
 */

import { MERCHANT_DICT, findExactEntry, findLongestEntry } from './dict'
import type { MerchantDictEntry } from './dict'
import { matchRuleOf } from './rules'
import { getCategoryById } from './builtin-categories'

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

/** 一级分类 ID：二级分类归到它的父级；一级分类返回自身。 */
function topCategoryIdOf(categoryId: string): string {
  return getCategoryById(categoryId)?.parentId ?? categoryId
}

/**
 * 两个分类是否属于同一个语义家族。
 *
 * 普通一级分类按父级比较；`cat_other` 下的税费/软件/金融服务彼此不是
 * 同一件事，必须连二级一起相同，不能因为都挂在「其他」下就当成一致。
 */
function sameCategoryFamily(
  aId: string,
  aSubId: string | undefined,
  bId: string,
  bSubId: string | undefined,
): boolean {
  const topA = topCategoryIdOf(aId)
  if (topA !== topCategoryIdOf(bId)) return false
  if (topA !== 'cat_other') return true
  return aId === bId && aSubId === bSubId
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

/**
 * 认不出收入类型时的兜底置信度。
 *
 * 收入方向本身是确定的（平台结算、工资、退款冲减都走这里），
 * 只是细分类型不明。兜底到「其他收入」后直接入库，比让用户
 * 对着一笔笔还款/结算点确认更省事——分类不对在账本里改即可。
 */
const INCOME_FALLBACK_CONFIDENCE = 0.9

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
// 平台分类（支付宝「交易分类」）：词典兜底 + 模糊命中交叉校验
// ============================================================

/**
 * 支付宝 2026 版导出多出来的「交易分类」→ 内置分类。
 *
 * 内置词典认的是商户名，对「米线」「绿尚鲜」「油酥烧饼」这种本地小店没辙：
 * 真实账单里 89 笔支出只有 27 笔分类得出来。平台自己标的一级分类能全覆盖，
 * 所以拿它做**最后兜底**：词典完全没命中时用它。
 *
 * 另外，词典包含命中（0.82）会再和平台分类比一次：两边同属一个一级分类时
 * 抬到 0.9，冲突时保留词典判断。平台分类会偶尔标错（烧饼店被标成
 * 「教育培训」），不能反过来覆盖已经认出的商户。
 *
 * 记账本（cashbook）的一级分类和交易明细叫法不同（餐饮 / 生活日用 / 穿搭美容
 * / 休闲玩乐 / 学习 / 交通 / 医疗保健 / 运动），这里一并收进来。记账本的商户
 * 从备注还原，还原不出的本地小店就靠平台分类兜底。
 *
 * 只收语义明确的类目。「充值缴费」把话费和水电燃气混在一起、
 * 「商业服务」太笼统，映射过去等于把错的分类写进账本，这些一律不映射，
 * 让它落回「其他」。「金融保险」「生活服务」本身就和内置的
 * 「金融服务」「生活服务」同名，直接对应。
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
  // 记账本的一级分类
  { category: '餐饮', categoryId: 'cat_food' },
  { category: '购物', categoryId: 'cat_shopping' },
  { category: '生活日用', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_daily' },
  { category: '穿搭美容', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_clothing' },
  { category: '休闲玩乐', categoryId: 'cat_entertainment' },
  { category: '学习', categoryId: 'cat_education' },
  { category: '交通', categoryId: 'cat_transport' },
  { category: '交通出行', categoryId: 'cat_transport' },
  { category: '住房物业', categoryId: 'cat_housing' },
  { category: '医疗保健', categoryId: 'cat_medical' },
  { category: '医疗健康', categoryId: 'cat_medical' },
  { category: '酒店旅游', categoryId: 'cat_travel' },
  { category: '美容美发', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_beauty' },
  { category: '数码电器', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_digital' },
  { category: '运动户外', categoryId: 'cat_shopping', subCategoryId: 'cat_shopping_sports' },
  { category: '运动', categoryId: 'cat_entertainment', subCategoryId: 'cat_entertainment_sport' },
  { category: '金融保险', categoryId: 'cat_other', subCategoryId: 'cat_other_finance' },
  { category: '生活服务', categoryId: 'cat_other', subCategoryId: 'cat_other_service' },
]

/**
 * 平台分类的置信度。
 *
 * 只映射语义明确的类目（餐饮 / 日用 / 服饰 / 宠物 / 文化 / 教育 / 交通 /
 * 住房 / 医疗 / 旅游 / 美容 / 数码 / 运动 / 金融保险 / 生活服务），命中即可
 * 直接入库：平台粒度粗、偶尔标错（烧饼店被标成「教育培训」），所以它只在
 * 词典没命中时兜底，或与词典模糊命中同父类时做交叉校验。含糊的「充值缴费」
 * 「商业服务」「家居家装」「爱车养车」「亲子」仍然不映射、落回其他。
 */
const PLATFORM_CATEGORY_CONFIDENCE = 0.9

/**
 * 明确的商户业态词：商户名里带这些词，分类通常已经足够确定。
 *
 * 只收「业态」不收「品牌」——小米生态链、盒马鲜生这类品牌词仍按 0.82
 * 留在黄档，避免品牌词把分类带偏。这里提升的是词典包含命中，
 * 精确命中仍然是 0.95，不受影响。
 */
const STRONG_INDUSTRY_KEYS: ReadonlySet<string> = new Set([
  '超市', '便利店', '百货', '百货店', '商场', '菜市场', '水果店', '粮油店',
  '餐厅', '饭店', '饭馆', '面馆', '米线', '烧饼', '饸饹', '胡辣汤', '砂锅居',
  '咖啡', '奶茶', '快餐', '小吃', '火锅', '烧烤', '粥铺', '饺子馆', '包子铺',
  '早餐店', '蛋糕店', '面包店',
  '卫生室', '诊所', '医院', '药房', '药店',
  '书店', '文具', '健身房', '汽配',
])

/** 其他类里也能确定到二级的完整词条：税费、软件服务 */
const STRONG_OTHER_KEYS: ReadonlySet<string> = new Set([
  '国家税务总局',
  'langbase',
  '智谱',
])

/** 词典里没有、但商户全名已足够确定的软件服务商 */
const STRONG_MERCHANT_HINTS: readonly {
  match: string
  categoryId: string
  subCategoryId: string
}[] = [
  {
    match: 'anomaly innovations',
    categoryId: 'cat_other',
    subCategoryId: 'cat_other_software',
  },
]

/** 平台聚合标签：名字本身已经说明是哪个平台，不需要再猜 */
const STRONG_PLATFORM_MERCHANTS: readonly string[] = [
  '拼多多平台商户',
  '美团平台商户',
]

function isStrongDictHit(entry: MerchantDictEntry, merchantKey: string): boolean {
  if (STRONG_INDUSTRY_KEYS.has(entry.key) && entry.categoryId !== 'cat_other') return true
  if (
    STRONG_OTHER_KEYS.has(entry.key) &&
    (entry.subCategoryId === 'cat_other_tax' || entry.subCategoryId === 'cat_other_software')
  ) {
    return true
  }
  return STRONG_PLATFORM_MERCHANTS.some((name) => merchantKey.includes(name))
}

function classifyStrongMerchant(txn: Txn): ClassifyResult | null {
  const haystack = `${txn.merchantKey} ${txn.merchant}`.toLowerCase()
  for (const hint of STRONG_MERCHANT_HINTS) {
    if (haystack.includes(hint.match)) {
      return {
        categoryId: hint.categoryId,
        subCategoryId: hint.subCategoryId,
        confidence: 0.9,
        origin: 'dict',
      }
    }
  }
  return null
}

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
  const merchantKey = txn.merchantKey.toLowerCase()
  if (merchantKey !== '') {
    const exact = findExactEntry(dict, merchantKey)
    if (exact !== undefined) return dictResult(exact, 0.95)

    const contained = findLongestEntry(dict, merchantKey)
    // 包含命中可能是品牌词或泛词，不能直接给 0.95；先压到 0.82
    // （低于 green 的 0.9）让它进黄区，按商户聚合后复核一次就够。
    if (contained !== undefined) {
      // 支付宝另有一列平台分类。两边同属一个一级分类时，说明词典的模糊命中
      // 没有被品牌词带偏，可以抬到自动档；冲突时仍保留词典判断和黄档。
      const byPlatform = classifyByPlatformCategory(txn)
      if (
        byPlatform !== null &&
        sameCategoryFamily(
          contained.categoryId,
          contained.subCategoryId,
          byPlatform.categoryId,
          byPlatform.subCategoryId,
        )
      ) {
        return dictResult(contained, 0.9)
      }
      if (isStrongDictHit(contained, merchantKey)) return dictResult(contained, 0.9)
      return dictResult(contained, 0.82)
    }
  }

  const strongMerchant = classifyStrongMerchant(txn)
  if (strongMerchant !== null) return strongMerchant

  // 关键词命中：merchantKey 不可用时，退回 merchant 原文
  const merchant = txn.merchant.toLowerCase()
  if (merchant !== '') {
    const keyword = findLongestEntry(dict, merchant)
    if (keyword !== undefined) return dictResult(keyword, 0.85)
  }

  // 平台自己标的一级分类（支付宝「交易分类」）：词典没收录的本地小店全靠它
  const byPlatformCategory = classifyByPlatformCategory(txn)
  if (byPlatformCategory !== null) return byPlatformCategory

  // 兜底
  return { categoryId: 'cat_other', confidence: 0.3, origin: 'fallback' }
}
