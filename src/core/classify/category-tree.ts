/**
 * 分类选择器的数据层。纯函数，不碰 DOM、不 import obsidian。
 *
 * 选择器界面在 `src/ui/category-picker.ts`；这里只负责把分类列表搭成树、
 * 按关键词过滤、把选中项解析成「一级 + 二级」回填值。
 */

import type { Category } from '../model/types'

/** 树节点：一个一级分类（或孤儿二级）挂着它的二级 */
export interface CategoryNode {
  category: Category
  children: CategoryNode[]
}

/** 选中一项后的回填值：一级 categoryId；选了二级再带 subCategoryId */
export interface PickedCategory {
  categoryId: string
  subCategoryId?: string
}

function byOrder(a: Category, b: Category): number {
  return a.order - b.order || a.id.localeCompare(b.id)
}

/** 把摊平的分类列表搭成树；同级按 `order` 升序 */
export function buildCategoryTree(categories: readonly Category[]): CategoryNode[] {
  const byId = new Map(categories.map((category) => [category.id, category]))
  const childrenByParent = new Map<string, Category[]>()
  const roots: Category[] = []

  for (const category of categories) {
    if (category.parentId === undefined || category.parentId === '' || !byId.has(category.parentId)) {
      roots.push(category)
      continue
    }
    const list = childrenByParent.get(category.parentId) ?? []
    list.push(category)
    childrenByParent.set(category.parentId, list)
  }

  return roots.sort(byOrder).map((category) => ({
    category,
    children: (childrenByParent.get(category.id) ?? [])
      .sort(byOrder)
      .map((child) => ({ category: child, children: [] })),
  }))
}

/** 按关键词过滤树：命中一级保留整支；只命中二级保留父级与命中的二级 */
export function filterCategoryTree(
  nodes: readonly CategoryNode[],
  needle: string,
): CategoryNode[] {
  const keyword = needle.trim().toLowerCase()
  if (keyword === '') return nodes.map((node) => ({ category: node.category, children: [...node.children] }))

  const out: CategoryNode[] = []
  for (const node of nodes) {
    if (node.category.name.toLowerCase().includes(keyword)) {
      out.push({ category: node.category, children: [...node.children] })
      continue
    }
    const matchedChildren = node.children.filter((child) =>
      child.category.name.toLowerCase().includes(keyword),
    )
    if (matchedChildren.length > 0) {
      out.push({ category: node.category, children: matchedChildren })
    }
  }
  return out
}

/** 按 id 解析选中项：二级 → { 父级, 自身 }；一级 → { 自身 }；找不到返回 undefined */
export function resolveCategoryPick(
  categories: readonly Category[],
  id: string,
): PickedCategory | undefined {
  const picked = categories.find((category) => category.id === id)
  if (picked === undefined) return undefined
  const parentId = picked.parentId
  const hasParent =
    parentId !== undefined &&
    parentId !== '' &&
    categories.some((category) => category.id === parentId)
  if (hasParent) {
    return { categoryId: parentId, subCategoryId: picked.id }
  }
  return { categoryId: picked.id }
}

/** 选中值写成入库 patch：二级时一级 + 二级一起带；清空 / 取消返回 null */
export function categoryPatch(
  pick: PickedCategory | null,
): { categoryId: string; subCategoryId?: string } | null {
  if (pick === null || pick.categoryId === '') return null
  return pick.subCategoryId === undefined
    ? { categoryId: pick.categoryId }
    : { categoryId: pick.categoryId, subCategoryId: pick.subCategoryId }
}

/** 触发器上显示的分类名：有二级优先二级，取不到回一级；空 / 找不到返回 undefined */
export function categoryLabelOf(
  categories: readonly Category[],
  categoryId: string | undefined,
  subCategoryId?: string,
): string | undefined {
  if (categoryId === undefined || categoryId === '') return undefined
  const sub =
    subCategoryId === undefined
      ? undefined
      : categories.find((category) => category.id === subCategoryId)
  if (sub !== undefined) return sub.name
  return categories.find((category) => category.id === categoryId)?.name
}
