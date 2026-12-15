/**
 * 付款方式列表：预设、归一化、名称校验与增删改启停（纯函数）。
 */

import { describe, expect, it } from 'vitest'

import {
  PAYMENT_METHOD_PRESETS,
  addPaymentMethod,
  defaultPaymentMethods,
  enabledPaymentMethodNames,
  normalizePaymentMethods,
  removePaymentMethod,
  renamePaymentMethod,
  restorePresetPaymentMethods,
  setPaymentMethodEnabled,
  validatePaymentMethodName,
} from '../src/core/payment/methods'
import { checkListName, MAX_LIST_NAME_LENGTH } from '../src/core/util/list-name'

describe('checkListName', () => {
  it('空名 / 纯空白 / 超长 / 重名各自报错', () => {
    expect(checkListName('', []).error).toBe('empty')
    expect(checkListName('   ', []).error).toBe('empty')
    expect(checkListName('a'.repeat(MAX_LIST_NAME_LENGTH), []).ok).toBe(true)
    expect(checkListName('a'.repeat(MAX_LIST_NAME_LENGTH + 1), []).error).toBe('tooLong')
    expect(checkListName('现金', ['现金']).error).toBe('duplicate')
  })

  it('名称去掉首尾空白后返回', () => {
    const check = checkListName('  饭卡  ', [])
    expect(check.ok).toBe(true)
    expect(check.name).toBe('饭卡')
  })

  it('长度按字符数算，不按 UTF-16 码元', () => {
    expect(checkListName('😀'.repeat(20), []).ok).toBe(true)
    expect(checkListName('😀'.repeat(21), []).error).toBe('tooLong')
  })
})

describe('预设付款方式', () => {
  it('预置 6 条常用项，全部默认启用', () => {
    expect([...PAYMENT_METHOD_PRESETS]).toEqual(['现金', '银行卡', '信用卡', '支付宝', '微信', '花呗'])
    const list = defaultPaymentMethods()
    expect(list).toHaveLength(6)
    expect(list.every((item) => item.enabled && item.preset)).toBe(true)
    expect(list.map((item) => item.name)).toEqual([...PAYMENT_METHOD_PRESETS])
  })

  it('enabledPaymentMethodNames 只取启用项且保持顺序', () => {
    const list = defaultPaymentMethods()
    list[1]!.enabled = false
    expect(enabledPaymentMethodNames(list)).toEqual(['现金', '信用卡', '支付宝', '微信', '花呗'])
  })
})

describe('normalizePaymentMethods', () => {
  it('去掉脏项、去重、修剪空白', () => {
    const list = normalizePaymentMethods([
      { name: ' 现金 ', enabled: true, preset: true },
      { name: '现金', enabled: false, preset: false },
      { name: '', enabled: true },
      null,
      { name: 42 },
      { name: '饭卡', enabled: 'yes' },
    ])
    expect(list).toEqual([
      { name: '现金', enabled: true, preset: true },
      { name: '饭卡', enabled: true, preset: false },
    ])
  })

  it('非数组回空数组（由设置层决定缺省用预设）', () => {
    expect(normalizePaymentMethods(undefined)).toEqual([])
    expect(normalizePaymentMethods('x')).toEqual([])
  })
})

describe('名称校验', () => {
  it('改名时可以用自己的原名，但不能与别的项重名', () => {
    const list = defaultPaymentMethods()
    expect(validatePaymentMethodName('现金', list, 0).ok).toBe(true)
    expect(validatePaymentMethodName('现金', list, 1).error).toBe('duplicate')
    expect(validatePaymentMethodName('  ', list).error).toBe('empty')
    expect(validatePaymentMethodName('啊'.repeat(21), list).error).toBe('tooLong')
  })
})

describe('增删改启停', () => {
  it('新增项默认启用且不是预设', () => {
    const next = addPaymentMethod(defaultPaymentMethods(), ' 饭卡 ')
    expect(next).toHaveLength(7)
    expect(next[6]).toEqual({ name: '饭卡', enabled: true, preset: false })
  })

  it('改名保持启用状态与预设标记', () => {
    const next = renamePaymentMethod(defaultPaymentMethods(), 0, '现钞')
    expect(next[0]).toEqual({ name: '现钞', enabled: true, preset: true })
  })

  it('停用 / 启用', () => {
    const next = setPaymentMethodEnabled(defaultPaymentMethods(), 2, false)
    expect(next[2]?.enabled).toBe(false)
    expect(next[0]?.enabled).toBe(true)
  })

  it('删除指定项', () => {
    const next = removePaymentMethod(defaultPaymentMethods(), 1)
    expect(next).toHaveLength(5)
    expect(next.some((item) => item.name === '银行卡')).toBe(false)
  })

  it('越界索引不抛错、原样返回', () => {
    const list = defaultPaymentMethods()
    expect(renamePaymentMethod(list, 99, 'x')).toEqual(list)
    expect(removePaymentMethod(list, -1)).toEqual(list)
    expect(setPaymentMethodEnabled(list, 99, false)).toEqual(list)
  })
})

describe('restorePresetPaymentMethods', () => {
  it('补回缺少的预设（按名称判断），已有项不动，全部默认启用', () => {
    const list = defaultPaymentMethods()
    list.splice(1, 1) // 删掉 银行卡
    list[0] = { ...list[0]!, name: '现钞' } // 现金改名后原名就缺了，恢复会把「现金」补回
    list.push({ name: '饭卡', enabled: false, preset: false })
    const result = restorePresetPaymentMethods(list)
    expect(result.added).toBe(2)
    expect(result.list.map((item) => item.name)).toEqual([
      '现钞',
      '信用卡',
      '支付宝',
      '微信',
      '花呗',
      '饭卡',
      '现金',
      '银行卡',
    ])
    expect(result.list[result.list.length - 1]).toEqual({ name: '银行卡', enabled: true, preset: true })
  })

  it('名称被自建项占用的预设不再重复添加', () => {
    const list = [{ name: '现金', enabled: false, preset: false }]
    const result = restorePresetPaymentMethods(list)
    expect(result.added).toBe(5)
    expect(result.list.filter((item) => item.name === '现金')).toHaveLength(1)
  })

  it('全部都在时 added 为 0', () => {
    const result = restorePresetPaymentMethods(defaultPaymentMethods())
    expect(result.added).toBe(0)
  })
})
