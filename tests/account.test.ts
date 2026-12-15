import { describe, expect, it } from 'vitest'

import { isCombinedPayMethod, resolveAccount } from '../src/core/account/resolve'

describe('resolveAccount', () => {
  it('花呗、白条、信用卡都归到信用账户', () => {
    expect(resolveAccount('花呗', 'alipay').kind).toBe('credit')
    expect(resolveAccount('京东白条', 'jd').kind).toBe('credit')
    expect(resolveAccount('招商银行信用卡(1234)', 'wechat').kind).toBe('credit')
  })

  it('零钱、余额宝、零钱通各归各的', () => {
    expect(resolveAccount('零钱', 'wechat').id).toBe('acct_wechat_wallet')
    expect(resolveAccount('余额宝', 'alipay').id).toBe('acct_alipay_yuebao')
    expect(resolveAccount('零钱通', 'wechat').kind).toBe('invest')
  })

  it('储蓄卡保留尾号，方便区分多张卡', () => {
    const account = resolveAccount('招商银行(1234)', 'wechat')
    expect(account.kind).toBe('debit')
    expect(account.name).toBe('招商银行(1234)')
    expect(account.tail4).toBe('1234')
  })

  it('支付宝 / 微信 / 微信支付归到对应的钱包账户', () => {
    const alipay = resolveAccount('支付宝', 'manual')
    expect(alipay.id).toBe('acct_alipay_wallet')
    expect(alipay.kind).toBe('wallet')
    expect(alipay.name).toBe('支付宝余额')

    expect(resolveAccount('微信', 'manual').id).toBe('acct_wechat_wallet')
    expect(resolveAccount('微信支付', 'manual').id).toBe('acct_wechat_wallet')
    expect(resolveAccount('微信支付', 'manual').kind).toBe('wallet')
  })

  it('更具体的规则优先：「支付宝花呗」仍归花呗，「微信零钱通」仍归零钱通', () => {
    expect(resolveAccount('支付宝花呗', 'manual').id).toBe('acct_credit_huabei')
    expect(resolveAccount('微信零钱通', 'manual').id).toBe('acct_wechat_lingqiantong')
    expect(resolveAccount('支付宝余额宝', 'manual').id).toBe('acct_alipay_yuebao')
  })

  it('现金单独一类', () => {
    expect(resolveAccount('现金', 'manual').kind).toBe('cash')
  })

  it('认不出的支付方式落到 external，不瞎猜', () => {
    expect(resolveAccount('', 'generic').id).toBe('acct_external')
    expect(resolveAccount('某某钱包', 'generic').id).toBe('acct_external')
  })

  it('没有支付方式时按来源给默认钱包', () => {
    expect(resolveAccount(undefined, 'wechat').id).toBe('acct_wechat_wallet')
    expect(resolveAccount(undefined, 'alipay').id).toBe('acct_alipay_wallet')
  })

  it('没有尾号的银行名仍归储蓄卡，不落未识别账户', () => {
    const account = resolveAccount('中国农业银行', 'alipay')
    expect(account.kind).toBe('debit')
    expect(account.id).not.toBe('acct_external')
    expect(account.name).toBe('中国农业银行')
    expect(account.institution).toBe('中国农业银行')

    expect(resolveAccount('网商银行', 'alipay').kind).toBe('debit')
  })

  it('组合支付取第一个渠道：记账本用「|」，交易明细用「&」', () => {
    const bank = resolveAccount('中国农业银行', 'alipay')
    expect(resolveAccount('中国农业银行|花呗', 'alipay').id).toBe(bank.id)
    expect(resolveAccount('中国农业银行|余额|花呗', 'alipay').id).toBe(bank.id)

    // 折扣后缀不能让尾号丢失：`中国银行储蓄卡(2915)&中国银行立减金`
    const debit = resolveAccount('中国银行储蓄卡(2915)&中国银行立减金', 'alipay')
    expect(debit.kind).toBe('debit')
    expect(debit.tail4).toBe('2915')

    expect(resolveAccount('花呗&红包', 'alipay').id).toBe('acct_credit_huabei')
  })

  it('组合里认不出主渠道时仍然落未识别，不瞎猜', () => {
    expect(resolveAccount('某某钱包|红包', 'generic').id).toBe('acct_external')
  })

  it('isCombinedPayMethod 只认多段非空渠道串', () => {
    expect(isCombinedPayMethod(undefined)).toBe(false)
    expect(isCombinedPayMethod('')).toBe(false)
    expect(isCombinedPayMethod('花呗')).toBe(false)
    expect(isCombinedPayMethod('花呗&')).toBe(false)
    expect(isCombinedPayMethod('花呗&红包')).toBe(true)
    expect(isCombinedPayMethod('中国农业银行|余额|花呗')).toBe(true)
    expect(isCombinedPayMethod('花呗分期(3期)&优惠')).toBe(true)
    expect(isCombinedPayMethod(' 花呗 & 红包 ')).toBe(true)
  })
})
