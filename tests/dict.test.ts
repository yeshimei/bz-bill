/**
 * 内置商户词典：数据完整性 + 命中行为。
 *
 * 词典由 `dict-data.ts`（2865 条公开榜单整理）与 `dict.ts` 里保留的老词条
 * （新数据未覆盖的人情 / 宠物 / 通用词）合并而成。这里既校验数据本身，
 * 也校验「精确 > 包含、包含取最长、同长度取靠前」的匹配语义没被改坏。
 */

import { describe, expect, it } from 'vitest'

import {
  BUILTIN_CATEGORIES,
  MERCHANT_DICT,
  classifyTransaction,
  getCategoryById,
} from '../src/core/classify'
import type { Txn } from '../src/core/model/types'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'batch_1',
    occurredAt: '2026-03-02T12:00:00+08:00',
    date: '2026-03-02',
    amountCents: 3200,
    direction: 'out',
    flowType: 'expense',
    merchant: '星巴克',
    merchantKey: '星巴克',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'wechat|txn_1',
    ...overrides,
  }
}

const KEYS = new Set(MERCHANT_DICT.map((entry) => entry.key))

/** 需求点名的词典关键词，接入前老词典就有的那批，必须一条不丢。 */
const REQUIRED_DICT_KEYS = [
  // 外卖
  '美团外卖',
  '饿了么',
  // 咖啡
  '星巴克',
  '瑞幸',
  'manner',
  '库迪',
  // 快餐
  '麦当劳',
  '肯德基',
  '汉堡王',
  '必胜客',
  // 便利店
  '7-11',
  '全家',
  '罗森',
  '美宜佳',
  // 商超
  '盒马',
  '永辉',
  '沃尔玛',
  '山姆',
  '大润发',
  // 电商
  '淘宝',
  '天猫',
  '京东',
  '拼多多',
  '抖音商城',
  // 出行
  '滴滴',
  '高德打车',
  '地铁',
  '公交',
  '12306',
  '携程',
  '飞猪',
  // 加油
  '中石化',
  '中石油',
  // 视频音乐
  '爱奇艺',
  '腾讯视频',
  '优酷',
  'b站',
  '网易云音乐',
  'qq音乐',
  // 通讯
  '中国移动',
  '中国联通',
  '中国电信',
  // 医疗
  '医院',
  '药房',
  '大药房',
  '口腔',
  // 宠物
  '宠物医院',
  '宠物店',
  // 房租物业
  '房租',
  '物业费',
  '水费',
  '电费',
  '燃气费',
]

/** 词典里的 key → 分类，断言时只关心目标分类 */
function categoryOf(merchant: string): { categoryId: string; subCategoryId?: string } {
  const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
  return { categoryId: result.categoryId, subCategoryId: result.subCategoryId }
}

// ============================================================
// 数据完整性
// ============================================================

describe('MERCHANT_DICT 数据完整性', () => {
  it('规模 ≥ 2500 条（防止有人手滑截断数据文件）', () => {
    expect(MERCHANT_DICT.length).toBeGreaterThanOrEqual(2500)
  })

  it('key 唯一、非空、小写、无空白、至少两个字符', () => {
    const keys = MERCHANT_DICT.map((entry) => entry.key)
    expect(new Set(keys).size).toBe(keys.length)

    for (const entry of MERCHANT_DICT) {
      expect(entry.key.length, `${entry.key} 太短`).toBeGreaterThanOrEqual(2)
      expect(entry.key, `${entry.key} 未归一化`).toBe(entry.key.toLowerCase())
      expect(entry.key, `${entry.key} 含空白`).not.toMatch(/\s/)
    }
  })

  it('build.py 拦截的危险 key 不在词典里（单字 / 缩写会被包含匹配到处误伤）', () => {
    for (const dangerous of ['on', 'dr', 'vs', 'hr', 'ea', '后', '薪', '遇·见小面']) {
      expect(KEYS.has(dangerous), `${dangerous} 不该进词典`).toBe(false)
    }
  })

  it('分类 ID 全部合法：一级存在，二级挂在对应父级下', () => {
    const tops = new Set(BUILTIN_CATEGORIES.filter((c) => c.parentId === undefined).map((c) => c.id))

    for (const entry of MERCHANT_DICT) {
      expect(tops.has(entry.categoryId), `${entry.key} 的一级分类 ${entry.categoryId} 不存在`).toBe(
        true,
      )
      if (entry.subCategoryId === undefined) continue
      const sub = getCategoryById(entry.subCategoryId)
      expect(sub, `${entry.key} 的二级分类 ${entry.subCategoryId} 不存在`).toBeDefined()
      expect(sub?.parentId, `${entry.key} 的二级分类挂错父级`).toBe(entry.categoryId)
    }
  })

  it('带单引号的品牌名完整保留（数据文件引号转义回归）', () => {
    for (const key of ["kiehl's", "l'occitane", "l'oreal", "arc'teryx"]) {
      expect(KEYS.has(key), `${key} 丢了`).toBe(true)
    }
  })

  it('覆盖需求点名的常见商户 / 关键词', () => {
    const missing = REQUIRED_DICT_KEYS.filter((key) => !KEYS.has(key))
    expect(missing).toEqual([])
  })

  it('12 个支出大类都有词典条目（人情 / 宠物靠老词条补齐）', () => {
    const covered = new Set(MERCHANT_DICT.map((entry) => entry.categoryId))
    for (const top of BUILTIN_CATEGORIES) {
      if (top.parentId !== undefined || top.kind !== 'expense') continue
      expect(covered.has(top.id), `${top.id} 没有词条`).toBe(true)
    }
    expect(covered.has('cat_income')).toBe(false)
  })
})

// ============================================================
// 老词条补充（新数据没覆盖的部分，只补缺、不覆盖）
// ============================================================

describe('老词条补充', () => {
  // 注意：这里只断言 key 没丢，不断言分类。同 key 冲突时以新数据为准
  // （新数据按业态更具体去重），72 个与老词典分类不同的 key 逐条列在真机报告里，
  // 其中明显错位的（诊所→药品、学费→培训、红包→金融服务等）等用户拍板。
  it('人情类的 key 没有丢（分类以新数据为准）', () => {
    for (const key of ['红包', '礼金', '份子钱', '随礼', '请客', '聚餐', '宴请', '酒席', '捐赠', '捐款', '水滴筹']) {
      expect(KEYS.has(key), `${key} 丢了`).toBe(true)
    }
  })

  it('宠物类的 key 没有丢（分类以新数据为准）', () => {
    for (const key of ['宠物医院', '宠物诊所', '兽医', '宠物用品', '猫粮', '狗粮', '猫砂', '宠物美容', '宠物寄养', '寄养']) {
      expect(KEYS.has(key), `${key} 丢了`).toBe(true)
    }
  })

  it('通用词与平台词的 key 没有丢（分类以新数据为准）', () => {
    for (const key of [
      '咖啡',
      '星巴克咖啡',
      '火车',
      '学校',
      '学杂费',
      '教材',
      '文具',
      '挂号',
      '上网卡',
      'bilibili',
      '王者荣耀',
      '迪士尼',
      '签证费',
      '其他支出',
      '杂项',
    ]) {
      expect(KEYS.has(key), `${key} 丢了`).toBe(true)
    }
  })

  it('同 key 冲突时以新数据为准：盒马归购物 / 超市，不再归餐饮 / 买菜', () => {
    expect(categoryOf('盒马')).toEqual({
      categoryId: 'cat_shopping',
      subCategoryId: 'cat_shopping_supermarket',
    })
    expect(categoryOf('永辉超市')).toEqual({
      categoryId: 'cat_shopping',
      subCategoryId: 'cat_shopping_supermarket',
    })
  })

  it('新数据只到一级时补回老词典的更细二级，不改一级', () => {
    expect(categoryOf('房租')).toEqual({
      categoryId: 'cat_housing',
      subCategoryId: 'cat_housing_rent',
    })
    expect(categoryOf('签证')).toEqual({
      categoryId: 'cat_travel',
      subCategoryId: 'cat_travel_visa',
    })
    expect(categoryOf('airbnb')).toEqual({
      categoryId: 'cat_travel',
      subCategoryId: 'cat_travel_hotel',
    })
  })
})

// ============================================================
// 真实数据抽样：品牌 → 分类
// ============================================================

describe('品牌抽样命中（真实数据）', () => {
  const CASES: Array<[string, string, string]> = [
    // 餐饮细分
    ['瑞幸咖啡', 'cat_food', 'cat_food_coffee'],
    ['蜜雪冰城', 'cat_food', 'cat_food_drink'],
    ['海底捞', 'cat_food', 'cat_food_hotpot'],
    ['肯德基', 'cat_food', 'cat_food_fastfood'],
    ['必胜客', 'cat_food', 'cat_food_west'],
    ['好利来', 'cat_food', 'cat_food_bakery'],
    // 购物细分
    ['山姆', 'cat_shopping', 'cat_shopping_supermarket'],
    ['全家', 'cat_shopping', 'cat_shopping_convenience'],
    ['屈臣氏', 'cat_shopping', 'cat_shopping_beauty'],
    ['孩子王', 'cat_shopping', 'cat_shopping_mom'],
    ['始祖鸟', 'cat_shopping', 'cat_shopping_sports'],
    ['周大福', 'cat_shopping', 'cat_shopping_jewelry'],
    ['汽配', 'cat_shopping', 'cat_shopping_auto'],
    ['宜家', 'cat_shopping', 'cat_shopping_home'],
    ['万象城', 'cat_shopping', 'cat_shopping_department'],
    // 交通细分
    ['中石化', 'cat_transport', 'cat_transport_fuel'],
    ['特来电', 'cat_transport', 'cat_transport_charge'],
    ['高速', 'cat_transport', 'cat_transport_toll'],
    ['神州租车', 'cat_transport', 'cat_transport_rental'],
    // 其他新增二级
    ['58到家', 'cat_housing', 'cat_housing_service'],
    ['温莎ktv', 'cat_entertainment', 'cat_entertainment_ktv'],
    ['剧院', 'cat_entertainment', 'cat_entertainment_show'],
    ['爱尔眼科', 'cat_medical', 'cat_medical_eye'],
    ['中医院', 'cat_medical', 'cat_medical_tcm'],
    ['考试费', 'cat_education', 'cat_education_exam'],
    ['招商银行', 'cat_other', 'cat_other_finance'],
    ['顺丰', 'cat_other', 'cat_other_service'],
    // 通讯
    ['中国移动', 'cat_telecom', 'cat_telecom_phone'],
  ]

  it.each(CASES)('%s → %s / %s，精确命中置信 0.95', (merchant, categoryId, subCategoryId) => {
    const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
    expect(result.categoryId).toBe(categoryId)
    expect(result.subCategoryId).toBe(subCategoryId)
    expect(result.confidence).toBe(0.95)
    expect(result.origin).toBe('dict')
  })
})

// ============================================================
// 包含命中与匹配语义
// ============================================================

describe('包含命中：业态词提升，品牌词保持复核', () => {
  it('「张三米线」→ 餐饮 / 堂食，明确业态词置信 0.9', () => {
    const merchant = '张三米线'
    const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
    expect(result.categoryId).toBe('cat_food')
    expect(result.subCategoryId).toBe('cat_food_dinein')
    expect(result.confidence).toBe(0.9)
  })

  it('「清岗涧卫生室」→ 医疗 / 药品，明确业态词置信 0.9', () => {
    const merchant = '清岗涧卫生室'
    const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
    expect(result.categoryId).toBe('cat_medical')
    expect(result.subCategoryId).toBe('cat_medical_medicine')
    expect(result.confidence).toBe(0.9)
  })

  it('「XX 大药房」→ 医疗 / 药品', () => {
    const merchant = '益丰大药房杭州店'
    const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
    expect(result.categoryId).toBe('cat_medical')
    expect(result.subCategoryId).toBe('cat_medical_medicine')
  })

  it('最长 key 优先：爱奇艺会员年卡 → 会员订阅，而不是影视', () => {
    const merchant = '爱奇艺会员年卡'
    const result = classifyTransaction(txn({ merchant, merchantKey: merchant }), [])
    expect(result.categoryId).toBe('cat_entertainment')
    expect(result.subCategoryId).toBe('cat_entertainment_subscription')
  })
})

describe('匹配语义（tie-break 与改造前一致）', () => {
  it('精确命中优先于包含命中', () => {
    const custom = [
      { key: '巴克', categoryId: 'cat_shopping' },
      { key: '星巴克', categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' },
    ]
    const result = classifyTransaction(txn({ merchant: '星巴克', merchantKey: '星巴克' }), [], custom)
    expect(result.categoryId).toBe('cat_food')
    expect(result.subCategoryId).toBe('cat_food_coffee')
  })

  it('包含命中取最长 key', () => {
    const custom = [
      { key: '星巴克', categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' },
      { key: '星巴克咖啡', categoryId: 'cat_shopping' },
    ]
    const result = classifyTransaction(
      txn({ merchant: '星巴克咖啡星巴克咖啡', merchantKey: '星巴克咖啡星巴克咖啡' }),
      [],
      custom,
    )
    expect(result.categoryId).toBe('cat_shopping')
  })

  it('同长度包含命中取数组靠前者', () => {
    const first = { key: '星巴克', categoryId: 'cat_food', subCategoryId: 'cat_food_coffee' }
    const second = { key: '巴克咖', categoryId: 'cat_shopping' }

    expect(
      classifyTransaction(txn({ merchant: '星巴克咖啡', merchantKey: '星巴克咖啡' }), [], [
        first,
        second,
      ]).categoryId,
    ).toBe('cat_food')

    expect(
      classifyTransaction(txn({ merchant: '星巴克咖啡', merchantKey: '星巴克咖啡' }), [], [
        second,
        first,
      ]).categoryId,
    ).toBe('cat_shopping')
  })
})
