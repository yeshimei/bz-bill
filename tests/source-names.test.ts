/**
 * 自建来源的显示名：账本里只存 `custom:<id>`，名字按设置现取。
 * 改一次名字，账单页、导出、预览三处要同时变。
 */

import { afterEach, describe, expect, it } from 'vitest'

import { clearSourceNames, customSourceName, registerSourceNames } from '../src/core/ingest/source-names'
import { sourceLabel } from '../src/core/export/format'
import { sourceName } from '../src/ui/format'

afterEach(() => {
  clearSourceNames()
})

describe('sourceNames', () => {
  it('注册后能取到用户起的名字', () => {
    registerSourceNames([{ id: 'custom:amex0001', name: 'Amex 白金卡' }])
    expect(customSourceName('custom:amex0001')).toBe('Amex 白金卡')
    expect(sourceName('custom:amex0001')).toBe('Amex 白金卡')
    expect(sourceLabel('custom:amex0001')).toBe('Amex 白金卡')
  })

  it('整表替换：改名或删除后旧名字不残留', () => {
    registerSourceNames([{ id: 'custom:a', name: '旧名字' }])
    registerSourceNames([{ id: 'custom:a', name: '新名字' }])
    expect(sourceName('custom:a')).toBe('新名字')

    registerSourceNames([])
    expect(customSourceName('custom:a')).toBeNull()
  })

  it('内置来源仍走语言包', () => {
    expect(sourceName('alipay')).toBe('支付宝')
    expect(sourceLabel('bank')).toBe('银行流水')
  })

  it('认不出的来源原样返回，不抛错', () => {
    expect(sourceName('custom:unknown')).toBe('custom:unknown')
  })
})
