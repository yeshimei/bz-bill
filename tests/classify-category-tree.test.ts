/**
 * 分类选择器的数据层：树怎么搭、搜索怎么滤、选中一项怎么回填一级/二级。
 *
 * 纯函数，不碰 DOM 也不碰 obsidian；选择器界面另在 ui 层。
 */

import { describe, expect, it } from 'vitest'

import type { Category } from '../src/core/model/types'
import {
  buildCategoryTree,
  categoryLabelOf,
  categoryPatch,
  filterCategoryTree,
  resolveCategoryPick,
} from '../src/core/classify/category-tree'

function category(overrides: Partial<Category> & Pick<Category, 'id' | 'name'>): Category {
  return {
    kind: 'expense',
    builtin: true,
    hidden: false,
    order: 1,
    ...overrides,
  }
}

const CATS: Category[] = [
  category({ id: 'cat_food', name: '餐饮', order: 1 }),
  category({ id: 'cat_food_takeout', name: '外卖', parentId: 'cat_food', order: 1 }),
  category({ id: 'cat_food_coffee', name: '咖啡', parentId: 'cat_food', order: 3 }),
  category({ id: 'cat_transport', name: '交通', order: 2 }),
  category({ id: 'cat_transport_taxi', name: '打车', parentId: 'cat_transport', order: 2 }),
]

describe('buildCategoryTree', () => {
  it('一级分类为根，二级挂在各自父级下，同级按 order 排', () => {
    const roots = buildCategoryTree(CATS)

    expect(roots.map((node) => node.category.id)).toEqual(['cat_food', 'cat_transport'])
    const food = roots.find((node) => node.category.id === 'cat_food')!
    expect(food.children.map((child) => child.category.id)).toEqual([
      'cat_food_takeout',
      'cat_food_coffee',
    ])
  })

  it('父级不在列表里的二级分类挂到根上，不丢', () => {
    const orphan = category({ id: 'cat_orphan_child', name: '孤儿', parentId: 'cat_missing' })
    const roots = buildCategoryTree([orphan])

    expect(roots.map((node) => node.category.id)).toEqual(['cat_orphan_child'])
  })
})

describe('filterCategoryTree', () => {
  it('命中二级 → 只留该二级，父级跟着保留', () => {
    const roots = filterCategoryTree(buildCategoryTree(CATS), '咖啡')

    expect(roots.map((node) => node.category.id)).toEqual(['cat_food'])
    expect(roots[0]!.children.map((child) => child.category.id)).toEqual(['cat_food_coffee'])
  })

  it('命中一级 → 该一级连同全部二级保留', () => {
    const roots = filterCategoryTree(buildCategoryTree(CATS), '餐')

    expect(roots.map((node) => node.category.id)).toEqual(['cat_food'])
    expect(roots[0]!.children).toHaveLength(2)
  })

  it('搜不到 → 空树', () => {
    expect(filterCategoryTree(buildCategoryTree(CATS), '不存在的分类')).toEqual([])
  })

  it('匹配忽略首尾空格', () => {
    const roots = filterCategoryTree(buildCategoryTree(CATS), '  打车  ')

    expect(roots.map((node) => node.category.id)).toEqual(['cat_transport'])
  })
})

describe('resolveCategoryPick', () => {
  it('选中二级 → 回填父级为一级、自身为二级', () => {
    expect(resolveCategoryPick(CATS, 'cat_food_coffee')).toEqual({
      categoryId: 'cat_food',
      subCategoryId: 'cat_food_coffee',
    })
  })

  it('选中一级 → 只回填一级', () => {
    expect(resolveCategoryPick(CATS, 'cat_transport')).toEqual({
      categoryId: 'cat_transport',
    })
  })

  it('id 找不到 → undefined', () => {
    expect(resolveCategoryPick(CATS, 'cat_nope')).toBeUndefined()
  })

  it('父级不在列表里的二级 → 回填自身，不指向找不到的父级', () => {
    const orphan = category({ id: 'cat_orphan_child', name: '孤儿', parentId: 'cat_missing' })
    expect(resolveCategoryPick([orphan], 'cat_orphan_child')).toEqual({
      categoryId: 'cat_orphan_child',
    })
  })
})

describe('categoryPatch · 选中值写成入库 patch', () => {
  it('取消（null）或清空分类 → null，不带 categoryId', () => {
    expect(categoryPatch(null)).toBeNull()
    expect(categoryPatch({ categoryId: '' })).toBeNull()
  })

  it('只选一级 → patch 只带一级，不带 subCategoryId', () => {
    expect(categoryPatch({ categoryId: 'cat_transport' })).toEqual({
      categoryId: 'cat_transport',
    })
  })

  it('选二级 → 一级 + 二级一起写入', () => {
    expect(
      categoryPatch({ categoryId: 'cat_transport', subCategoryId: 'cat_transport_taxi' }),
    ).toEqual({ categoryId: 'cat_transport', subCategoryId: 'cat_transport_taxi' })
  })
})

describe('categoryLabelOf · 触发器上显示的分类名', () => {
  it('有二级优先显示二级名', () => {
    expect(categoryLabelOf(CATS, 'cat_transport', 'cat_transport_taxi')).toBe('打车')
  })

  it('没有二级回退一级名', () => {
    expect(categoryLabelOf(CATS, 'cat_transport')).toBe('交通')
  })

  it('空分类或找不到 → undefined', () => {
    expect(categoryLabelOf(CATS, '')).toBeUndefined()
    expect(categoryLabelOf(CATS, 'cat_nope')).toBeUndefined()
  })
})
