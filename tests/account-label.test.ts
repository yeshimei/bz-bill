import { describe, expect, it } from 'vitest'

import { accountLabelOf } from '../src/i18n/labels'

const accounts = [
  { id: 'acct_wechat_wallet', name: '微信零钱' },
  { id: 'acct_bank_cmb_1234', name: '招商银行(1234)' },
]

describe('accountLabelOf · 账户显示名解析', () => {
  it('有账户记录时走记录名（内置账户仍按当前语言取）', () => {
    expect(accountLabelOf(accounts, 'acct_bank_cmb_1234')).toBe('招商银行(1234)')
    expect(accountLabelOf(accounts, 'acct_wechat_wallet')).toBe('微信零钱')
  })

  it('缺内置账户记录时按语言取内置名，不亮内部 ID', () => {
    expect(accountLabelOf([], 'acct_wechat_wallet')).toBe('微信零钱')
    expect(accountLabelOf([], 'acct_external')).toBe('未识别')
  })

  it('旧版遗留的 external 同样回落「未识别」', () => {
    expect(accountLabelOf([], 'external')).toBe('未识别')
  })

  it('缺记录且不是内置账户时退回「未识别」，绝不显示 acct_xxx', () => {
    const label = accountLabelOf([], 'acct_bank_cmb_1234')
    expect(label).toBe('未识别')
    expect(label).not.toContain('acct_')
  })
})
