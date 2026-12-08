/**
 * 本轮反馈修复：固定槽位之外的原始字段自由透传（不写死到类型里），
 * 支付宝 / 微信 / 截图把能拿到的字段都带上；自由字段原样落库。
 *
 * 假通道不发任何网络请求。
 */

import { strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'

import { entryFromTxn } from '../src/core/entry/from-txn'
import { fromJson, toJson } from '../src/core/export'
import { AlipayParser } from '../src/core/ingest/alipay'
import { rawToTxn } from '../src/core/pipeline/to-txn'
import { draftsToRecords, parseVisionResponse } from '../src/core/ai/vision'

import type { RawRecord, Txn } from '../src/core/model/types'

const BATCH_ID = 'batch-fields-001'

function record(fields: Record<string, string>, rowNo = 2): RawRecord {
  return { batchId: BATCH_ID, rowNo, fields, rawText: '{}' }
}

function txnOf(raw: RawRecord, source: 'alipay' | 'wechat' | 'screenshot' = 'alipay'): Txn {
  const txn = rawToTxn(raw, source, { batchId: BATCH_ID })
  if (txn === null) throw new Error('归一化失败')
  return txn
}

// ============================================================
// to-txn：未映射列进 extraFields，固定槽位不重复
// ============================================================

describe('rawToTxn：自由字段透传', () => {
  const alipayRow = (): RawRecord =>
    record({
      '交易时间': '2026-08-28 14:30:42',
      '交易分类': '通讯充值',
      '交易对方': '中国联通',
      '对方账号': '176****4080',
      '商品说明': '为176****4080交费100.00元',
      '收/支': '支出',
      '金额': '19.96',
      '收/付款方式': '余额宝',
      '交易状态': '交易成功',
      '交易订单号': '202608282200140366002431384586',
      '商家订单号': 'CP0828351790922431384586',
      '服务费（元）': '0.00',
      '备注': '/',
    })

  it('商户单号、对方账号、手续费等未映射列进 extraFields', () => {
    const txn = txnOf(alipayRow())

    expect(txn.extraFields?.['商家订单号']).toBe('CP0828351790922431384586')
    expect(txn.extraFields?.['对方账号']).toBe('176****4080')
    expect(txn.extraFields?.['服务费（元）']).toBe('0.00')
  })

  it('已落固定槽位的列不重复进自由字段，`/` 占位与空值剔除', () => {
    const txn = txnOf(alipayRow())

    expect(txn.extraFields).not.toHaveProperty('交易订单号')
    expect(txn.extraFields).not.toHaveProperty('交易时间')
    expect(txn.extraFields).not.toHaveProperty('商品说明')
    expect(txn.extraFields).not.toHaveProperty('收/付款方式')
    expect(txn.extraFields).not.toHaveProperty('备注')
    // 固定槽位仍按既有口径带上
    expect(txn.externalId).toBe('202608282200140366002431384586')
    expect(txn.description).toBe('为176****4080交费100.00元')
    expect(txn.payMethod).toBe('余额宝')
  })

  it('微信商户单号进自由字段', () => {
    const txn = txnOf(
      record({
        '交易时间': '2026-11-02 09:12:33',
        '交易类型': '商户消费',
        '交易对方': '滴滴出行',
        '商品': '快车',
        '收/支': '支出',
        '金额(元)': '12.30',
        '支付方式': '零钱',
        '当前状态': '支付成功',
        '交易单号': '4200001234202611021234567890',
        '商户单号': 'DL20261102091233',
        '备注': '',
      }),
      'wechat',
    )

    expect(txn.extraFields?.['商户单号']).toBe('DL20261102091233')
    expect(txn.externalId).toBe('4200001234202611021234567890')
  })

  it('商品说明为 `/` 占位时不写进 description 槽位（全角 ／ 同口径）', () => {
    const txn = txnOf(
      record({
        '交易时间': '2026-11-12 18:03:17',
        '交易类型': '转入零钱通-来自零钱',
        '交易对方': '',
        '商品': '/',
        '收/支': '收入',
        '金额(元)': '214.03',
        '支付方式': '零钱',
        '当前状态': '支付成功',
        '交易单号': '4500000581202611124031772826',
      }),
      'wechat',
    )

    expect(txn.description).toBeUndefined()
  })
})

// ============================================================
// 入库：自由字段原样拷贝
// ============================================================

describe('entryFromTxn：自由字段落库', () => {
  it('txn.extraFields 原样带到 Entry', () => {
    const txn = txnOf(alipayRowForEntry())
    txn.extraFields = { 商家订单号: 'CP001', 对方账号: '176****4080' }

    const entry = entryFromTxn(txn, '2026-12-08T10:00:00.000Z')

    expect(entry.extraFields).toEqual({ 商家订单号: 'CP001', 对方账号: '176****4080' })
  })
})

function alipayRowForEntry(): RawRecord {
  return record({
    '交易时间': '2026-08-28 14:30:42',
    '交易对方': '中国联通',
    '商品说明': '交费',
    '收/支': '支出',
    '金额': '19.96',
    '交易订单号': 'O1',
  })
}

// ============================================================
// JSON 备份往返：自由字段不丢
// ============================================================

describe('JSON 导出 / 导入：自由字段往返', () => {
  const meta = { schemaVersion: 1, exportedAt: '2026-12-08T10:00:00.000Z', appVersion: 'test' }

  it('extraFields 随备份往返保留', () => {
    const txn = txnOf(alipayRowForEntry())
    txn.extraFields = { 商家订单号: 'CP001', 对方账号: '176****4080' }
    const entry = entryFromTxn(txn, meta.exportedAt)

    const roundTrip = fromJson(toJson([entry], meta))

    expect(roundTrip.entries[0]?.extraFields).toEqual({
      商家订单号: 'CP001',
      对方账号: '176****4080',
    })
  })

  it('自由字段里混了非字符串值 → 导入报错，不静默吞掉', () => {
    const entry = entryFromTxn(txnOf(alipayRowForEntry()), meta.exportedAt)
    const parsed: Record<string, unknown> = JSON.parse(toJson([entry], meta))
    const first = (parsed.entries as Record<string, unknown>[])[0]!
    first.extraFields = { 商家订单号: 123 }

    expect(() => fromJson(JSON.stringify(parsed))).toThrow(/商家订单号/)
  })
})

// ============================================================
// 支付宝解析：原始列全量保留在 fields
// ============================================================

describe('AlipayParser：2026 版列全量保留', () => {
  it('对方账号、商家订单号、服务费进原始字段', async () => {
    const csv = [
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,服务费（元）,备注',
      '2026-08-28 14:30:42,通讯充值,中国联通,nx-***@chinaunicom.cn,为176****4080交费100.00元,支出,19.96,余额宝,交易成功,202608282200140366002431384586,CP0828351790922431384586,0.00,/',
    ].join('\r\n')

    const res = await new AlipayParser().parse(
      { fileName: 'alipay.csv', bytes: strToU8(csv) },
      BATCH_ID,
    )

    expect(res.records).toHaveLength(1)
    const fields = res.records[0]!.fields
    expect(fields['对方账号']).toBe('nx-***@chinaunicom.cn')
    expect(fields['商家订单号']).toBe('CP0828351790922431384586')
    expect(fields['服务费（元）']).toBe('0.00')
  })
})

// ============================================================
// 截图识别：支付方式、状态、未识别键进草稿与原始行
// ============================================================

describe('parseVisionResponse：截图字段补全', () => {
  it('支付方式、状态进草稿；未识别键收进 extraFields', () => {
    const result = parseVisionResponse(
      JSON.stringify({
        t: [
          {
            t: '2026-03-02 12:31',
            m: '中国联通',
            a: '19.96',
            d: '支出',
            p: '余额宝',
            s: '交易成功',
            o: 'CP123456',
            x: '176****4080',
          },
        ],
      }),
      { today: '2026-03-02' },
    )

    expect(result.drafts).toHaveLength(1)
    const draft = result.drafts[0]!
    expect(draft.payMethod).toBe('余额宝')
    expect(draft.status).toBe('交易成功')
    expect(draft.externalId).toBe('CP123456')
    expect(draft.extraFields?.['x']).toBe('176****4080')
  })

  it('draftsToRecords 把支付方式、状态与自由字段写进原始行', () => {
    const draft = {
      occurredAt: '2026-03-02T12:31:00',
      date: '2026-03-02',
      merchant: '中国联通',
      merchantKey: '中国联通',
      amountCents: 1996,
      flowType: 'expense' as const,
      payMethod: '余额宝',
      status: '交易成功',
      extraFields: { 对方账号: '176****4080' },
      rawText: '{}',
    }

    const [record] = draftsToRecords([draft], 1)

    expect(record!.fields['支付方式']).toBe('余额宝')
    expect(record!.fields['交易状态']).toBe('交易成功')
    expect(record!.fields['对方账号']).toBe('176****4080')
  })
})
