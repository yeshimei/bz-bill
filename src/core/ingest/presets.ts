/**
 * 预设来源库。
 *
 * 收录门槛：**必须有真实导出核对过**（公开仓库里的示例导出也算，但必须是文件，
 * 不能只凭文档列名）。列名错一个字，预设就永远认不出文件，或者只剩关键词
 * 命中把别的文件抢走——那比没有预设更糟。
 *
 * 所以这里只剩两条。曾按文档配过的 33 条（国内 19 条银行/电商 + 国外 14 条）
 * 已全部移除；要恢复，先拿到真实导出、跑通、再逐条加回来。
 */

import type { CanonicalField, CustomSourceProfile } from './profile'
import type { AmountShape, AmountSign } from './amount-shape'
import type { CustomSourceId, DayOrder } from '../model/types'

export type PresetRegion = 'cn' | 'intl'

/** 证据等级：当前只有「真实样本核对过」一种，留字段给未来 */
export type PresetEvidence = 'sample' | 'docs'

export interface SourcePreset {
  /** 稳定 key，用作 id 后缀，重复添加同一条不会产生两份 */
  key: string
  evidence: PresetEvidence
  name: string
  region: PresetRegion
  /** 识别：文件名或前 6 行 */
  keywords: string[]
  /** 识别：表头必须出现的列名 */
  headers: string[]
  amountShape: AmountShape
  amountSign: AmountSign
  dayOrder: DayOrder
  decimalComma: boolean
  delimiter: 'auto' | ',' | ';' | '\t'
  currency: string | null
  columns: Partial<Record<CanonicalField, string>>
}

/**
 * 两条预设的表头都与真实文件逐字对齐：
 * - Chase：`rlan/beancount-multitool` → `tests/data/chase_sp_card/test.csv`
 * - YNAB：`Pyronix/ynab-csv-ruby` → `test/fixtures/register.csv`
 */
export const SOURCE_PRESETS: readonly SourcePreset[] = [
  {
    key: 'intl-chase-card',
    evidence: 'sample',
    name: 'Chase 信用卡',
    region: 'intl',
    keywords: ['chase'],
    headers: ['Transaction Date', 'Post Date', 'Description', 'Amount'],
    amountShape: 'single',
    amountSign: 'negative-out',
    dayOrder: 'mdy',
    decimalComma: false,
    delimiter: 'auto',
    currency: null,
    columns: {
      occurredAt: 'Transaction Date',
      amount: 'Amount',
      merchant: 'Description',
      flow: 'Type',
      note: 'Memo',
    },
  },
  {
    key: 'intl-ynab',
    evidence: 'sample',
    name: 'YNAB',
    region: 'intl',
    keywords: ['ynab', 'register'],
    headers: ['Account', 'Date', 'Payee', 'Outflow', 'Inflow'],
    amountShape: 'outflow-inflow',
    amountSign: 'negative-out',
    dayOrder: 'mdy',
    decimalComma: false,
    delimiter: 'auto',
    currency: null,
    columns: {
      occurredAt: 'Date',
      outflow: 'Outflow',
      inflow: 'Inflow',
      merchant: 'Payee',
      note: 'Memo',
      payMethod: 'Account',
    },
  },
]

/** 预设 → 可直接落盘的自建来源；id 由 key 派生，重复添加不会产生两份 */
export function profileFromPreset(preset: SourcePreset): CustomSourceProfile {
  return {
    id: `custom:${preset.key}` as CustomSourceId,
    name: preset.name,
    enabled: true,
    keywords: [...preset.keywords],
    headers: [...preset.headers],
    amountShape: preset.amountShape,
    amountSign: preset.amountSign,
    dayOrder: preset.dayOrder,
    decimalComma: preset.decimalComma,
    delimiter: preset.delimiter,
    currency: preset.currency,
    columns: { ...preset.columns },
  }
}
