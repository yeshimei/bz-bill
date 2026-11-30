/**
 * src/ui/import-preview-data.ts：预览前的数据准备。
 *
 * 用户在确认导入前要能翻完整份账单；只留前五行会让后面几百行变成盲区。
 */

import { describe, expect, it } from 'vitest'

import { previewOf, formatBytes } from '../src/ui/import-preview-data'

const CSV = [
  '支付宝交易记录明细查询',
  '账号:[test@example.com]',
  '交易号,交易创建时间,交易对方,商品名称,金额（元）,收/支,交易状态',
  ...Array.from({ length: 8 }, (_, index) => {
    const n = index + 1
    const day = String(20 + n).padStart(2, '0')
    return `T${n},2026-11-${day} 10:0${index}:00,商户${n},商品${n},${n * 10}.00,支出,交易成功`
  }),
].join('\n')

describe('previewOf', () => {
  it('保留整份账单的行，不只前五行', async () => {
    const info = await previewOf({
      name: '支付宝账单.csv',
      bytes: new TextEncoder().encode(CSV),
    })

    expect(info.guessed).toBe('alipay')
    expect(info.rows).toHaveLength(8)
    expect(info.rows[7]?.fields['交易对方']).toBe('商户8')
    expect(info.rows[7]?.fields['金额（元）']).toBe('80.00')
  })
})

describe('formatBytes', () => {
  it('按 B / KB / MB 取短格式', () => {
    expect(formatBytes(900)).toBe('900 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1_500_000)).toBe('1.43 MB')
  })
})
