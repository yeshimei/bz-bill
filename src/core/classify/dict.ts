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

function mergeDict(): MerchantDictEntry[] {
  const entries = MERCHANT_DICT_ROWS.map((row) => entry(row[0], row[1], row[2]))
  const seen = new Set(entries.map((item) => item.key))

  for (const legacy of LEGACY_ENTRIES) {
    if (seen.has(legacy.key)) continue
    seen.add(legacy.key)
    entries.push(legacy)
  }
  return entries
}

export const MERCHANT_DICT: MerchantDictEntry[] = mergeDict()
