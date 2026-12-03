import { describe, expect, it } from 'vitest'

import { entryTabsView, quickEntryTab } from '../src/ui/entry-gate'

describe('记一笔入口的付费分流', () => {
  it('没解锁时，通用「记一笔」默认打开手动输入', () => {
    expect(quickEntryTab(false)).toBe('manual')
  })

  it('解锁后，通用「记一笔」仍默认打开截图识别', () => {
    expect(quickEntryTab(true)).toBe('screenshot')
  })

  it('未解锁时截图页签仍然显示，只是标为锁定', () => {
    const view = entryTabsView('manual', false)
    expect(view.tabs).toEqual(['screenshot', 'manual'])
    expect(view.active).toBe('manual')
    expect(view.locked).toEqual(['screenshot'])
  })

  it('解锁后两个页签都可点，手动页签任何时候都不锁', () => {
    expect(entryTabsView('manual', true).locked).toEqual([])
    expect(entryTabsView('manual', false).locked).not.toContain('manual')
    expect(entryTabsView('screenshot', false).locked).not.toContain('manual')
  })
})
