/**
 * 内置商户词典：merchantKey 关键词 → 分类。
 *
 * 数据主体是 `dict-data.ts` 的 `MERCHANT_DICT_ROWS`（2865 条，公开榜单 +
 * 常识整理，由 merchant-dict/build.py 生成，2026-12 接入）。本文件只保留
 * 新数据没覆盖的老词条（人情 / 宠物两大类、通用词、平台词），合并时**只补缺**：
 * 同一个 key 以新数据为准，因为新数据按「业态更具体者优先」做过跨区块去重
 * （如「盒马」从餐饮/买菜改成购物/超市）。
 *
 * key 一律用归一化后的写法：小写、无空格（与 normalize/merchant.ts 的产物对齐）。
 * 匹配时先精确命中，再按「最长 key」做包含匹配，所以 `爱奇艺会员` 不会被 `爱奇艺` 抢走。
 */

import { MERCHANT_DICT_ROWS } from './dict-data'

export interface MerchantDictEntry {
  key: string
  categoryId: string
  subCategoryId?: string
}

function entry(key: string, categoryId: string, subCategoryId?: string): MerchantDictEntry {
  return subCategoryId === undefined ? { key, categoryId } : { key, categoryId, subCategoryId }
}

/**
 * 新数据未覆盖、但老词典里有的 60 个词条。
 *
 * 2865 条榜单数据没有人情 / 宠物两个大类，也漏掉了一批通用词（咖啡、学校、
 * 房租）和平台词（bilibili、王者荣耀）。这些词命中率高，丢了不如留着。
 * 下面如果出现新数据已有的 key，合并时会被过滤掉，不会产生重复 key。
 */
const LEGACY_ENTRIES: MerchantDictEntry[] = [
  // 餐饮
  entry('太二', 'cat_food', 'cat_food_dinein'),
  entry('星巴克咖啡', 'cat_food', 'cat_food_coffee'),
  entry('库迪', 'cat_food', 'cat_food_coffee'),
  entry('挪瓦', 'cat_food', 'cat_food_coffee'),
  entry('tims', 'cat_food', 'cat_food_coffee'),
  entry('咖啡', 'cat_food', 'cat_food_coffee'),
  entry('一点点', 'cat_food', 'cat_food_drink'),

  // 交通
  entry('火车', 'cat_transport', 'cat_transport_train_plane'),

  // 购物
  entry('名创优品', 'cat_shopping', 'cat_shopping_daily'),
  entry('日用品', 'cat_shopping', 'cat_shopping_daily'),
  entry('jd', 'cat_shopping'),

  // 居住
  entry('租金', 'cat_housing', 'cat_housing_rent'),
  entry('小区物业', 'cat_housing', 'cat_housing_property'),

  // 通讯
  entry('上网卡', 'cat_telecom', 'cat_telecom_data'),

  // 娱乐
  entry('bilibili', 'cat_entertainment', 'cat_entertainment_video'),
  entry('王者荣耀', 'cat_entertainment', 'cat_entertainment_game'),
  entry('和平精英', 'cat_entertainment', 'cat_entertainment_game'),
  entry('原神', 'cat_entertainment', 'cat_entertainment_game'),
  entry('羽毛球', 'cat_entertainment', 'cat_entertainment_sport'),

  // 医疗
  entry('挂号', 'cat_medical', 'cat_medical_clinic'),
  entry('药品', 'cat_medical', 'cat_medical_medicine'),

  // 教育
  entry('学校', 'cat_education', 'cat_education_tuition'),
  entry('学杂费', 'cat_education', 'cat_education_tuition'),
  entry('教材', 'cat_education', 'cat_education_book'),
  entry('文具', 'cat_education', 'cat_education_book'),

  // 人情
  entry('微信红包', 'cat_social', 'cat_social_redpacket'),
  entry('压岁钱', 'cat_social', 'cat_social_redpacket'),
  entry('礼金', 'cat_social', 'cat_social_gift'),
  entry('份子钱', 'cat_social', 'cat_social_gift'),
  entry('随礼', 'cat_social', 'cat_social_gift'),
  entry('礼物', 'cat_social', 'cat_social_gift'),
  entry('请客', 'cat_social', 'cat_social_treat'),
  entry('聚餐', 'cat_social', 'cat_social_treat'),
  entry('宴请', 'cat_social', 'cat_social_treat'),
  entry('酒席', 'cat_social', 'cat_social_treat'),
  entry('捐赠', 'cat_social', 'cat_social_donation'),
  entry('公益', 'cat_social', 'cat_social_donation'),
  entry('慈善', 'cat_social', 'cat_social_donation'),
  entry('捐款', 'cat_social', 'cat_social_donation'),
  entry('水滴筹', 'cat_social', 'cat_social_donation'),

  // 宠物
  entry('宠物医院', 'cat_pet', 'cat_pet_medical'),
  entry('宠物诊所', 'cat_pet', 'cat_pet_medical'),
  entry('兽医', 'cat_pet', 'cat_pet_medical'),
  entry('瑞鹏', 'cat_pet', 'cat_pet_medical'),
  entry('宠物用品', 'cat_pet', 'cat_pet_supplies'),
  entry('猫粮', 'cat_pet', 'cat_pet_supplies'),
  entry('狗粮', 'cat_pet', 'cat_pet_supplies'),
  entry('猫砂', 'cat_pet', 'cat_pet_supplies'),
  entry('宠物美容', 'cat_pet', 'cat_pet_grooming'),
  entry('宠物洗澡', 'cat_pet', 'cat_pet_grooming'),
  entry('宠物寄养', 'cat_pet', 'cat_pet_boarding'),
  entry('寄养', 'cat_pet', 'cat_pet_boarding'),
  entry('宠物酒店', 'cat_pet', 'cat_pet_boarding'),

  // 旅行
  entry('迪士尼', 'cat_travel', 'cat_travel_ticket'),
  entry('环球影城', 'cat_travel', 'cat_travel_ticket'),
  entry('签证费', 'cat_travel', 'cat_travel_visa'),
  entry('邮轮', 'cat_travel', 'cat_travel_tour'),
  entry('一日游', 'cat_travel', 'cat_travel_tour'),

  // 其他
  entry('其他支出', 'cat_other', 'cat_other_misc'),
  entry('杂项', 'cat_other', 'cat_other_misc'),
]

/**
 * 新数据只到一级、老词典有更细二级的词条：补回二级，**不改一级**。
 *
 * 例如新数据里「房租」只挂了 `cat_housing`，但账本统计需要房租二级；
 * 「airbnb / 签证 / 旅行社」同理。这类补全不改变任何一级分类，
 * 符合「只加不改」，也不会覆盖新数据已有的二级。
 */
const LEGACY_SUB_ONLY: ReadonlyArray<readonly [key: string, subCategoryId: string]> = [
  ['房租', 'cat_housing_rent'],
  ['租房', 'cat_housing_rent'],
  ['自如', 'cat_housing_rent'],
  ['泊寓', 'cat_housing_rent'],
  ['冠寓', 'cat_housing_rent'],
  ['签证', 'cat_travel_visa'],
  ['airbnb', 'cat_travel_hotel'],
  ['爱彼迎', 'cat_travel_hotel'],
  ['旅行社', 'cat_travel_tour'],
  ['跟团游', 'cat_travel_tour'],
  ['旅游', 'cat_travel_tour'],
]

function mergeDict(): MerchantDictEntry[] {
  const entries = MERCHANT_DICT_ROWS.map((row) => entry(row[0], row[1], row[2]))
  const seen = new Set(entries.map((item) => item.key))

  for (const legacy of LEGACY_ENTRIES) {
    if (seen.has(legacy.key)) continue
    seen.add(legacy.key)
    entries.push(legacy)
  }

  // 只补二级：新数据已经有二级的 key 一律不动
  const subOnly = new Map(LEGACY_SUB_ONLY)
  for (const item of entries) {
    if (item.subCategoryId !== undefined) continue
    const sub = subOnly.get(item.key)
    if (sub !== undefined) item.subCategoryId = sub
  }

  return entries
}

export const MERCHANT_DICT: MerchantDictEntry[] = mergeDict()

// ============================================================
// 匹配索引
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
 *
 * 索引放在本文件而不是 classify.ts：它只依赖词典数据，是数据层的事。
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

function indexFor(dict: MerchantDictEntry[]): DictIndex {
  let index = INDEX_CACHE.get(dict)
  if (index === undefined) {
    index = buildIndex(dict)
    INDEX_CACHE.set(dict, index)
  }
  return index
}

/** 精确命中：key 与 merchantKey 完全相等。 */
export function findExactEntry(
  dict: MerchantDictEntry[],
  merchantKey: string,
): MerchantDictEntry | undefined {
  return indexFor(dict).exact.get(merchantKey)
}

/**
 * 包含命中：在 haystack 中找出现过的 key。
 * 多个 key 同时命中时取最长者，保证 `爱奇艺会员` 优先于 `爱奇艺`、`宠物医院` 优先于 `医院`。
 */
export function findLongestEntry(
  dict: MerchantDictEntry[],
  haystack: string,
): MerchantDictEntry | undefined {
  const index = indexFor(dict)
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
