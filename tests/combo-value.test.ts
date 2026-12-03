import { describe, expect, it } from 'vitest'

import { comboReturnedValue } from '../src/ui/combo-value'

describe('comboReturnedValue', () => {
  it('非自定义下拉返回选项值，而不是显示文字', () => {
    expect(comboReturnedValue(false, 'cat_food', '餐饮')).toBe('cat_food')
  })

  it('框里是过滤词时仍返回已选值', () => {
    expect(comboReturnedValue(false, 'cat_food', '餐')).toBe('cat_food')
  })

  it('自定义下拉返回输入框里的自由文本', () => {
    expect(comboReturnedValue(true, 'old', ' 新商户 ')).toBe('新商户')
  })

  it('没有选中项时返回空串，不把过滤词当成值', () => {
    expect(comboReturnedValue(false, '', '餐')).toBe('')
  })
})
