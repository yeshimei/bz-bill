/**
 * 分类性质规则（纯函数，无 IO）。
 *
 * 方案引擎与分析页/对话图表共用这一份：刚性分类不碰（居住 / 医疗 / 教育 / 通讯），
 * 商户图三分色再分出「日常」（买菜、超市、便利店、日用、公交），其余算弹性。
 */

export type MerchantClassKey = 'rigid' | 'elastic' | 'daily'

const RIGID_CATEGORY_ROOTS: readonly string[] = [
  'cat_housing',
  'cat_medical',
  'cat_education',
  'cat_telecom',
]

const DAILY_CATEGORY_ROOTS: readonly string[] = [
  'cat_food_grocery',
  'cat_shopping_daily',
  'cat_shopping_convenience',
  'cat_shopping_supermarket',
  'cat_transport_public',
]

function matchesRoot(categoryId: string, roots: readonly string[]): boolean {
  return roots.some((root) => categoryId === root || categoryId.startsWith(`${root}_`))
}

export function isRigidCategory(categoryId: string | undefined): boolean {
  if (categoryId === undefined || categoryId === '') return false
  return matchesRoot(categoryId, RIGID_CATEGORY_ROOTS)
}

export function merchantClassOf(categoryId: string | undefined): MerchantClassKey {
  if (categoryId === undefined || categoryId === '') return 'elastic'
  if (isRigidCategory(categoryId)) return 'rigid'
  if (matchesRoot(categoryId, DAILY_CATEGORY_ROOTS)) return 'daily'
  return 'elastic'
}
