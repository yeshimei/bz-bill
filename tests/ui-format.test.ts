/**
 * src/ui/format.ts：纯展示函数。
 *
 * 这些函数直接决定用户看到的金额、时间与文案，出错不会抛异常、
 * 只会让账本显示成错的，所以用精确断言锁住输出。
 */

import { afterEach, describe, expect, it } from 'vitest'

import {
  dropReasonText,
  entryAmountEditPatch,
  entryAmountPrefix,
  entryAmountText,
  entryCurrencyUnitText,
  entrySignedAmountText,
  formatCents,
  formatDay,
  formatNetExpense,
  formatShortTime,
  formatSigned,
  sourceName,
} from '../src/ui/format'
import { setCurrency } from '../src/core/ledger/currency'
import { setLocale } from '../src/i18n/strings'

import type { DropReason, SourceId } from '../src/core/model/types'
import type { AmountFields } from '../src/ui/format'

afterEach(() => {
  setCurrency('CNY')
  setLocale('zh')
})

function amount(overrides: Partial<AmountFields> = {}): AmountFields {
  return { amountCents: 1234, flowType: 'expense', ...overrides }
}

// ============================================================
// 金额
// ============================================================

describe('formatCents', () => {
  it('千分位 + 固定两位小数', () => {
    expect(formatCents(123456789)).toBe('1,234,567.89')
  })

  it('整数元也补两位小数', () => {
    expect(formatCents(12800)).toBe('128.00')
  })

  it('不足一元时整数位补 0', () => {
    expect(formatCents(5)).toBe('0.05')
  })

  it('0 显示为 0.00', () => {
    expect(formatCents(0)).toBe('0.00')
  })

  it('负数取绝对值，不重复显示负号', () => {
    expect(formatCents(-12800)).toBe('128.00')
  })

  it('negative 为 true 时在绝对值前加一个负号', () => {
    expect(formatCents(12800, true)).toBe('-128.00')
    expect(formatCents(-12800, true)).toBe('-128.00')
  })
})

describe('formatNetExpense', () => {
  it('正净额：说成「花了」，金额带千分位', () => {
    const net = formatNetExpense(166_000)

    expect(net.isRefundMonth).toBe(false)
    expect(net.text).toBe('花了 1,660.00')
  })

  it('净退款月：说成「退回来」，金额取绝对值但不冒充支出', () => {
    const net = formatNetExpense(-3_000)

    expect(net.isRefundMonth).toBe(true)
    expect(net.amount).toBe('30.00')
    expect(net.text).toBe('退回来 30.00')
    expect(net.text).not.toContain('-')
  })
})

describe('formatSigned', () => {
  it('expense 显示负号', () => {
    expect(formatSigned(12800, 'expense')).toBe('-128.00')
  })

  it('income 显示正号', () => {
    expect(formatSigned(10000, 'income')).toBe('+100.00')
  })

  it('refund 显示正号', () => {
    expect(formatSigned(2000, 'refund')).toBe('+20.00')
  })

  it('transfer 不带符号', () => {
    expect(formatSigned(5000, 'transfer')).toBe('50.00')
  })
})

describe('账目金额（多币种展示口径）', () => {
  it('本位币保持符号 + 金额：¥12.34', () => {
    expect(entryAmountPrefix(amount())).toBe('¥')
    expect(entryAmountText(amount())).toBe('¥12.34')
  })

  it('外币用币种代码 + 空格，不拿 ¥ 往美元金额上套', () => {
    const usd = amount({ amountCents: 5000, currency: 'USD', originalAmountCents: 5000 })
    expect(entryAmountPrefix(usd)).toBe('USD ')
    expect(entryAmountText(usd)).toBe('USD 50.00')
  })

  it('外币优先显示 originalAmountCents（就算 amountCents 已折算成本位币）', () => {
    const usd = amount({ amountCents: 36000, currency: 'USD', originalAmountCents: 5000 })
    expect(entryAmountText(usd)).toBe('USD 50.00')
  })

  it('账本本位币是美元时，没标币种的账仍然按本位币符号显示', () => {
    setCurrency('USD')
    expect(entryAmountText(amount())).toBe('$12.34')
  })

  it('账本本位币是美元、条目是人民币时算外币，写 CNY 而不是 $', () => {
    setCurrency('USD')
    const cny = amount({ currency: 'CNY', originalAmountCents: 1234 })
    expect(entryAmountText(cny)).toBe('CNY 12.34')
    // 中文界面下人民币的单位文案就是「元」，这里不能跟着账本币种写成 USD
    expect(entryCurrencyUnitText(cny)).toBe('元')
  })

  it('带方向符号：支出 -¥，收入/退款 +USD，转账不带符号', () => {
    expect(entrySignedAmountText(amount({ flowType: 'expense' }))).toBe('-¥12.34')
    expect(
      entrySignedAmountText(
        amount({ flowType: 'income', amountCents: 5000, currency: 'USD', originalAmountCents: 5000 }),
      ),
    ).toBe('+USD 50.00')
    expect(
      entrySignedAmountText(
        amount({ flowType: 'transfer', amountCents: 5000, currency: 'USD', originalAmountCents: 5000 }),
      ),
    ).toBe('USD 50.00')
  })

  it('金额字段单位：本位币写「元」，外币写币种代码', () => {
    expect(entryCurrencyUnitText(amount())).toBe('元')
    expect(
      entryCurrencyUnitText(amount({ currency: 'USD', originalAmountCents: 1234 })),
    ).toBe('USD')
  })

  it('编辑保存：外币同步 amountCents 与 originalAmountCents，本位币只写 amountCents', () => {
    const usd = amount({ currency: 'USD', originalAmountCents: 1234 })
    expect(entryAmountEditPatch(usd, 9900)).toEqual({
      amountCents: 9900,
      originalAmountCents: 9900,
    })
    expect(entryAmountEditPatch(amount(), 9900)).toEqual({ amountCents: 9900 })
  })
})

// ============================================================
// 时间
// ============================================================

describe('formatShortTime', () => {
  it('正常 ISO 时间显示为 MM-DD HH:mm', () => {
    expect(formatShortTime('2026-11-12T23:38:21+08:00')).toBe('11-12 23:38')
  })

  it('带非零时区偏移时按原文本截取，不做本地时区换算', () => {
    expect(formatShortTime('2026-03-02T00:05:00+08:00')).toBe('03-02 00:05')
    expect(formatShortTime('2026-03-02T00:05:00-05:00')).toBe('03-02 00:05')
  })

  it('长度恰好 16 的字符串也能正常截取', () => {
    expect(formatShortTime('2026-11-12T23:38')).toBe('11-12 23:38')
  })

  it('短字符串原样返回，不抛错', () => {
    expect(formatShortTime('')).toBe('')
    expect(formatShortTime('2026-11-12')).toBe('2026-11-12')
    expect(formatShortTime('abc')).toBe('abc')
  })
})

describe('formatDay', () => {
  it('正常 ISO 时间显示为 YYYY-MM-DD', () => {
    expect(formatDay('2026-11-12T23:38:21+08:00')).toBe('2026-11-12')
  })

  it('已经是日期格式时原样返回', () => {
    expect(formatDay('2026-11-12')).toBe('2026-11-12')
  })

  it('短字符串原样返回，不抛错', () => {
    expect(formatDay('')).toBe('')
    expect(formatDay('abc')).toBe('abc')
  })
})

// ============================================================
// 删除理由文案
// ============================================================

/**
 * 用 Record<DropReason, string> 写期望值：types.ts 里新增枚举值时，
 * 这里会先编译失败，提醒补文案与用例。
 */
const EXPECTED_DROP_TEXTS: Record<DropReason, string> = {
  refunded: '已退款并抵消',
  closed: '交易关闭',
  transfer: '转账不计收支',
  card_repay: '信用卡还款',
  wealth: '理财申赎',
  coupon: '优惠券抵扣',
  duplicate: '重复导入',
  invalid: '交易失败',
  reversal: '冲正记录',
  self_transfer: '本人账户互转',
}

describe('dropReasonText', () => {
  it('10 个 DropReason 都有对应的用户文案', () => {
    for (const reason of Object.keys(EXPECTED_DROP_TEXTS) as DropReason[]) {
      expect(dropReasonText(reason)).toBe(EXPECTED_DROP_TEXTS[reason])
    }
  })

  it('文案不超过 8 个字：审核页那一列放不下更长的，会被截成「已退款，与原…」', () => {
    for (const text of Object.values(EXPECTED_DROP_TEXTS)) {
      expect(text.length).toBeLessThanOrEqual(8)
    }
  })

  it('undefined 返回空串', () => {
    expect(dropReasonText(undefined)).toBe('')
  })

  it('未知值时原样返回，不吞成空串', () => {
    expect(dropReasonText('brand_new_reason' as DropReason)).toBe('brand_new_reason')
  })
})

// ============================================================
// 来源名称
// ============================================================

const EXPECTED_SOURCE_NAMES: Record<SourceId, string> = {
  alipay: '支付宝',
  wechat: '微信',
  meituan: '美团',
  douyin: '抖音',
  jd: '京东',
  taobao: '淘宝',
  pdd: '拼多多',
  cmb: '招商银行',
  bank: '银行流水',
  manual: '手动',
  screenshot: '截图',
  generic: '未知',
}

describe('sourceName', () => {
  it('11 个来源都有对应的中文名', () => {
    for (const source of Object.keys(EXPECTED_SOURCE_NAMES) as SourceId[]) {
      expect(sourceName(source)).toBe(EXPECTED_SOURCE_NAMES[source])
    }
  })

  it('未知来源原样返回，不吞成空串', () => {
    expect(sourceName('unknown_source' as SourceId)).toBe('unknown_source')
  })
})
