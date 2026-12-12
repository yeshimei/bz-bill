import { describe, expect, it } from 'vitest'

import {
  HOME_ACTION_MODULE_IDS,
  HOME_KPI_MODULE_IDS,
  HOME_MODULE_IDS,
  isHomeModuleHidden,
  normalizeHomeHidden,
  setHomeModuleHidden,
} from '../src/ui/home-modules'
import { DEFAULT_SETTINGS } from '../src/ui/settings-schema'

/* ============================================================
 * 概括页模块清单（tests/home-modules.test.ts）
 *
 * 用户能把概括页上的四个快捷入口和三张月度数字卡单独关掉。
 * 这里钉住三件事：清单顺序固定、data.json 里的脏值只留认识的 id、
 * 开关返回新数组且不改调用方手里的旧值。
 * ============================================================ */

describe('概括页模块清单', () => {
  it('快捷入口与月度数字各按页面顺序排', () => {
    expect(HOME_ACTION_MODULE_IDS).toEqual(['import', 'screenshot', 'manual', 'ask'])
    expect(HOME_KPI_MODULE_IDS).toEqual(['income', 'balance', 'avg'])
    expect(HOME_MODULE_IDS).toEqual([
      'import',
      'screenshot',
      'manual',
      'ask',
      'income',
      'balance',
      'avg',
    ])
  })

  it('默认全部打开：新装或旧数据归一化后都不藏模块', () => {
    expect(DEFAULT_SETTINGS.homeHidden).toEqual([])
    for (const id of HOME_MODULE_IDS) {
      expect(isHomeModuleHidden(DEFAULT_SETTINGS.homeHidden, id)).toBe(false)
    }
  })
})

describe('隐藏项归一化', () => {
  it('非数组一律当没关', () => {
    for (const raw of [null, undefined, 'import', 42, {}, true]) {
      expect(normalizeHomeHidden(raw)).toEqual([])
    }
  })

  it('只留认识的 id，去重并按固定顺序', () => {
    expect(normalizeHomeHidden(['avg', 'nope', 'import', 'avg', true, 'income'])).toEqual([
      'import',
      'income',
      'avg',
    ])
  })

  it('空数组还是空数组', () => {
    expect(normalizeHomeHidden([])).toEqual([])
  })
})

describe('开关模块', () => {
  it('关掉一个返回新数组，不改原数组', () => {
    const before = ['income'] as const
    const next = setHomeModuleHidden(before, 'import', true)
    expect(next).toEqual(['import', 'income'])
    expect(before).toEqual(['income'])
  })

  it('重新打开就从隐藏项里移除', () => {
    expect(setHomeModuleHidden(['import', 'income'], 'import', false)).toEqual(['income'])
  })

  it('重复关不会出现两条，重复开也不报错', () => {
    expect(setHomeModuleHidden(['import'], 'import', true)).toEqual(['import'])
    expect(setHomeModuleHidden([], 'import', false)).toEqual([])
  })
})

describe('isHomeModuleHidden', () => {
  it('只看清单里有没有这一项', () => {
    expect(isHomeModuleHidden(['import', 'avg'], 'import')).toBe(true)
    expect(isHomeModuleHidden(['import', 'avg'], 'balance')).toBe(false)
    expect(isHomeModuleHidden([], 'avg')).toBe(false)
  })
})
