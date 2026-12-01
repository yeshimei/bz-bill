/**
 * 预设来源库：结构自检 + 三条真实形态的解析冒烟。
 *
 * 预设是给用户「点一下就加」的档案，一条写错会直接喂给解析器，
 * 所以这里把「形状与列映射是否自洽」也当成断言。
 */

import { describe, expect, it } from 'vitest'

import { ProfileParser } from '../src/core/ingest/profile'
import { SOURCE_PRESETS, profileFromPreset, type SourcePreset } from '../src/core/ingest/presets'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

function headerOf(preset: SourcePreset): string[] {
  const out: string[] = []
  for (const name of [...preset.headers, ...Object.values(preset.columns)]) {
    if (typeof name === 'string' && name !== '' && !out.includes(name)) out.push(name)
  }
  return out
}

async function parseRows(
  preset: SourcePreset,
  rows: Array<Record<string, string>>,
): Promise<string[]> {
  const header = headerOf(preset)
  // 按表头顺序拼行，避免「测试行顺序」与「预设表头顺序」不一致
  const lines = rows.map((row) => header.map((name) => row[name] ?? '').join(','))
  const csv = [header.join(','), ...lines].join('\n')
  const result = await new ProfileParser(profileFromPreset(preset)).parse(
    { fileName: `${preset.key}.csv`, bytes: bytes(csv) },
    'b1',
  )
  expect(result.failedRows, `${preset.key} 不应有坏行`).toEqual([])
  return result.records.map((record) => record.fields['收/支'] ?? '')
}

describe('SOURCE_PRESETS · 结构', () => {
  it('key 唯一、id 唯一', () => {
    const keys = SOURCE_PRESETS.map((preset) => preset.key)
    expect(new Set(keys).size).toBe(keys.length)
    const ids = SOURCE_PRESETS.map((preset) => profileFromPreset(preset).id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('每条都有名字、关键词、至少两个表头指纹', () => {
    for (const preset of SOURCE_PRESETS) {
      expect(preset.name.trim(), preset.key).not.toBe('')
      expect(preset.keywords.length, preset.key).toBeGreaterThan(0)
      expect(preset.headers.length, preset.key).toBeGreaterThanOrEqual(2)
    }
  })

  it('列映射与金额形态自洽', () => {
    for (const preset of SOURCE_PRESETS) {
      const columns = preset.columns
      expect(columns.occurredAt, preset.key).toBeTruthy()
      if (preset.amountShape === 'single') {
        expect(columns.amount, preset.key).toBeTruthy()
      } else if (preset.amountShape === 'debit-credit') {
        expect(columns.debit, preset.key).toBeTruthy()
        expect(columns.credit, preset.key).toBeTruthy()
      } else {
        expect(columns.outflow, preset.key).toBeTruthy()
        expect(columns.inflow, preset.key).toBeTruthy()
      }
    }
  })

  it('国内与国外都要有足够数量', () => {
    const cn = SOURCE_PRESETS.filter((preset) => preset.region === 'cn')
    const intl = SOURCE_PRESETS.filter((preset) => preset.region === 'intl')
    expect(cn.length).toBeGreaterThanOrEqual(15)
    expect(intl.length).toBeGreaterThanOrEqual(15)
  })

  it('预设转成档案后 id 稳定（重复添加不产生两份）', () => {
    const preset = SOURCE_PRESETS[0]!
    expect(profileFromPreset(preset).id).toBe(profileFromPreset(preset).id)
    expect(profileFromPreset(preset).id.startsWith('custom:')).toBe(true)
  })
})

describe('预设解析冒烟', () => {
  it('招商银行：收入 / 支出两列', async () => {
    const preset = SOURCE_PRESETS.find((item) => item.key === 'cn-cmb')!
    const flows = await parseRows(preset, [
      { 交易日期: '2026-03-04', 收入: '100.00', 支出: '', 余额: '1000.00' },
      { 交易日期: '2026-03-05', 收入: '', 支出: '42.50', 余额: '957.50' },
    ])
    expect(flows).toEqual(['收入', '支出'])
  })

  it('Amex：正数为支出，还款为收入', async () => {
    const preset = SOURCE_PRESETS.find((item) => item.key === 'intl-amex')!
    const flows = await parseRows(preset, [
      { Date: '03/04/2026', Description: 'BLUE BOTTLE', Amount: '6.50' },
      { Date: '03/06/2026', Description: 'PAYMENT RECEIVED', Amount: '-1200.00' },
    ])
    expect(flows).toEqual(['支出', '收入'])
  })

  it('YNAB：出 / 入两列，另一列 0.00', async () => {
    const preset = SOURCE_PRESETS.find((item) => item.key === 'intl-ynab')!
    const flows = await parseRows(preset, [
      { Account: 'Checking', Date: '03/04/2026', Payee: 'Blue Bottle', Outflow: '$6.50', Inflow: '$0.00' },
      { Account: 'Checking', Date: '03/06/2026', Payee: 'Salary', Outflow: '$0.00', Inflow: '$1,200.00' },
    ])
    expect(flows).toEqual(['支出', '收入'])
  })
})

// ============================================================
// 真实导出回归：内容来自公开仓库的测试样本，逐字照抄
// - Chase: rlan/beancount-multitool → tests/data/chase_sp_card/test.csv
// - YNAB:  Pyronix/ynab-csv-ruby   → test/fixtures/register.csv
// ============================================================

const REAL_CHASE = [
  'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
  '04/26/2024,04/26/2024,AUTOMATIC PAYMENT - THANK,,Payment,0.99,',
  '04/17/2024,04/17/2024,APPLE.COM/BILL,Shopping,Sale,-0.99,',
].join('\n')

const REAL_YNAB = [
  '"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"',
  '"Checking","","08/01/2017","Groceries, Inc.","Mandatory Expenses: Groceries","Mandatory Expenses","Groceries","Chicken a la king ingredients",$21.05,$0.00,"Cleared"',
  '"Savings","","08/01/2017","Uncle Herb","Inflow: To be Budgeted","Inflow","To be Budgeted","Birthday Present from Uncle Herb",$0.00,$75.00,"Cleared"',
].join('\n')

describe('预设 · 真实导出回归', () => {
  it('Chase 卡：Payment 方向未知（不猜成收入），Sale 记支出', async () => {
    const preset = SOURCE_PRESETS.find((item) => item.key === 'intl-chase-card')!
    const result = await new ProfileParser(profileFromPreset(preset)).parse(
      { fileName: 'chase_sp_card.csv', bytes: bytes(REAL_CHASE) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records.map((record) => record.fields['收/支'] ?? '')).toEqual(['', '支出'])
    expect(result.records.map((record) => record.fields['金额(元)'])).toEqual(['0.99', '0.99'])
    expect(result.records[1]?.fields['交易时间']).toBe('2024-04-17 00:00:00')
  })

  it('YNAB：真实 Register.csv 的出/入两列', async () => {
    const preset = SOURCE_PRESETS.find((item) => item.key === 'intl-ynab')!
    const result = await new ProfileParser(profileFromPreset(preset)).parse(
      { fileName: 'register.csv', bytes: bytes(REAL_YNAB) },
      'b1',
    )
    expect(result.failedRows).toEqual([])
    expect(result.records.map((record) => record.fields['收/支'])).toEqual(['支出', '收入'])
    expect(result.records.map((record) => record.fields['金额(元)'])).toEqual(['21.05', '75.00'])
  })

  it('有真实样本的三条预设，证据等级必须是 sample', () => {
    const keys = SOURCE_PRESETS.filter((preset) => preset.evidence === 'sample').map(
      (preset) => preset.key,
    )
    expect(keys.sort()).toEqual(['intl-amex', 'intl-chase-card', 'intl-ynab'])
  })
})
