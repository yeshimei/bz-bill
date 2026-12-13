/**
 * 词典覆盖率基线（回归用）。
 *
 * 交接单基线：`samples` 两份真实账单 203 笔，接入前 22.7%（精确 15 + 包含 31），
 * 接入后 51.2%（精确 53 + 包含 51）。这里直接拿词典对 merchantKey 做匹配，
 * 口径与 `merchant-dict/build.py` 的体检一致（不看 flowType，只看商户名认不认得出）。
 *
 * 数据或匹配逻辑一改，这里的数字就会变。红了先复核覆盖率变化是否合理，
 * **别直接把断言数字改成和实际一样**。
 */

import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { MERCHANT_DICT } from '../src/core/classify'
import { createDefaultParsers } from '../src/core/ingest/index'
import { importBytes } from '../src/core/pipeline'
import { MemoryRepo } from '../src/core/store/index'

import type { Txn } from '../src/core/model/types'

const ALIPAY = 'samples/支付宝交易明细(20260827-20261127).csv'
const WECHAT = 'samples/wechat-2026-11.xlsx'
const HAS_SAMPLES = existsSync(ALIPAY) && existsSync(WECHAT)

/** 解析两份样本得到的交易；样本不在（CI）时整组跳过 */
async function loadTxns(): Promise<Txn[]> {
  const txns: Txn[] = []
  for (const [file, fileName] of [
    [ALIPAY, '支付宝交易明细(20260827-20261127).csv'],
    [WECHAT, 'wechat-2026-11.xlsx'],
  ] as const) {
    const result = await importBytes(
      { fileName, bytes: new Uint8Array(readFileSync(file)) },
      new MemoryRepo(),
      { parsers: createDefaultParsers() },
    )
    txns.push(...result.txns)
  }
  return txns
}

describe.skipIf(!HAS_SAMPLES)('词典覆盖率基线（203 笔真实样本）', () => {
  it('203 笔：精确 53 + 包含 51 = 104 笔命中（51.2%）', async () => {
    const txns = await loadTxns()
    const keys = new Set(MERCHANT_DICT.map((entry) => entry.key))
    const entries = MERCHANT_DICT.filter((entry) => entry.key !== '')

    let exact = 0
    let contained = 0
    for (const txn of txns) {
      const key = txn.merchantKey.toLowerCase()
      if (key === '') continue
      if (keys.has(key)) exact += 1
      else if (entries.some((entry) => key.includes(entry.key))) contained += 1
    }

    // 2026-12 审核自动化没有扩词典；Anomaly 由分类器的已知商户提示识别，
    // 因此这里仍维持接入时的 53 + 51 基线。
    expect(txns).toHaveLength(203)
    expect({ exact, contained }).toEqual({ exact: 53, contained: 51 })
  })
})
