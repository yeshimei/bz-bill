/**
 * 本轮反馈修复：AI 分类把备注、商品说明、对方信息等原始字段一并送模；
 * 缓存键能区分字段上下文，老缓存不能把新字段的结论串掉。
 *
 * 假通道只回固定文本，不发任何网络请求。
 */

import { describe, expect, it } from 'vitest'

import {
  aiClassifyTxns,
  buildClassifyPrompt,
  categoryTreeFingerprint,
  CACHE_VERSION,
  contextFingerprint,
  suggestionKey,
} from '../src/core/ai'
import type {
  AiPromptItem,
  AiSuggestion,
  ChatPort,
  ChatRequest,
  ChatResponse,
} from '../src/core/ai'
import { BUILTIN_CATEGORIES } from '../src/core/classify'
import type { Txn } from '../src/core/model/types'

const NOW = '2026-12-08T10:00:00.000Z'
const CATS = BUILTIN_CATEGORIES

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 'txn_1',
    batchId: 'batch_1',
    occurredAt: '2026-12-08T10:00:00+08:00',
    date: '2026-12-08',
    amountCents: 1996,
    direction: 'out',
    flowType: 'expense',
    merchant: '中国联通',
    merchantKey: '中国联通',
    tags: [],
    sourceRef: { source: 'alipay', batchId: 'batch_1', rowNo: 2 },
    externalId: null,
    fingerprint: 'fp_1',
    dedupKey: 'alipay|txn_1',
    ...overrides,
  }
}

function suggestion(overrides: Partial<AiSuggestion> = {}): AiSuggestion {
  return {
    merchantKey: '中国联通',
    flowType: 'expense',
    categoryId: 'cat_other',
    confidence: 0.8,
    model: 'test-model',
    createdAt: NOW,
    ...overrides,
  }
}

function fakePort(reply: (req: ChatRequest, callIndex: number) => string | Error) {
  const calls: ChatRequest[] = []
  return {
    calls,
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const index = calls.length
      calls.push(req)
      const out = reply(req, index)
      if (out instanceof Error) throw out
      return { content: out }
    },
  }
}

// ============================================================
// prompt 构造
// ============================================================

describe('buildClassifyPrompt：送模字段', () => {
  const item: AiPromptItem = {
    merchantKey: '中国联通',
    merchant: '中国联通',
    description: '为176****4080交费100.00元',
    note: '营业厅代缴',
    tradeType: '充值缴费',
    extra: { 对方账号: 'nx-***@chinaunicom.cn', 商家订单号: 'CP0828351790922431384586' },
    flowType: 'expense',
  }

  it('备注、商品说明、交易类型、对方账号、商户单号都进 prompt', () => {
    const built = buildClassifyPrompt([item], CATS)

    expect(built.prompt).toContain('为176****4080交费100.00元')
    expect(built.prompt).toContain('营业厅代缴')
    expect(built.prompt).toContain('充值缴费')
    expect(built.prompt).toContain('nx-***@chinaunicom.cn')
    expect(built.prompt).toContain('CP0828351790922431384586')
  })

  it('空字段不占多余分隔符，竖线换行照旧清洗', () => {
    const built = buildClassifyPrompt(
      [{ merchantKey: 'a|b', merchant: 'a|b\nc', flowType: 'expense' }],
      CATS,
    )
    expect(built.prompt).toContain('1|a b c|')
    expect(built.prompt).not.toContain('|a|b|')
  })
})

// ============================================================
// 缓存口径
// ============================================================

describe('缓存键与上下文指纹', () => {
  it('缓存格式版本升级到 4（prompt 字段集合变了，v3 旧记录整体作废）', () => {
    expect(CACHE_VERSION).toBe(4)
  })

  it('同一商户、不同备注 → 缓存键不同，不互相顶替', () => {
    const a = suggestionKey('expense', '中国联通', contextFingerprint({ note: '话费' }))
    const b = suggestionKey('expense', '中国联通', contextFingerprint({ note: '奶茶' }))
    expect(a).not.toBe(b)
    expect(a.startsWith('v4')).toBe(true)
  })

  it('上下文指纹与键顺序无关，相同内容稳定', () => {
    const h1 = contextFingerprint({ description: 'x', extra: { b: '2', a: '1' } })
    const h2 = contextFingerprint({ extra: { a: '1', b: '2' }, description: 'x' })
    expect(h1).toBe(h2)
  })

  it('备注或自由字段变了，指纹跟着变', () => {
    const base = contextFingerprint({ description: 'x', note: 'n' })
    expect(contextFingerprint({ description: 'x', note: 'n2' })).not.toBe(base)
    expect(contextFingerprint({ description: 'x', note: 'n', extra: { k: 'v' } })).not.toBe(base)
  })
})

// ============================================================
// 编排：从 txn 收集送模字段
// ============================================================

describe('aiClassifyTxns：字段收集', () => {
  it('txn 的备注与 extraFields 送进请求 prompt', async () => {
    const port = fakePort(() => '{"r":[{"i":1,"c":0}]}')

    await aiClassifyTxns(
      [
        txn({
          note: '为176****4080交费20.00元',
          extraFields: { 对方账号: '176****4080' },
        }),
      ],
      { port, model: 'test-model', categories: CATS, now: () => NOW },
    )

    const text = port.calls[0]!.messages[0]!.content as string
    expect(text).toContain('为176****4080交费20.00元')
    expect(text).toContain('176****4080')
  })

  it('同商户名、不同上下文拆成两条，prompt 里都在', async () => {
    const port = fakePort(() => '{"r":[]}')

    await aiClassifyTxns(
      [
        txn({ id: 't1', note: '话费', extraFields: { 对方账号: 'A' } }),
        txn({ id: 't2', note: '奶茶', extraFields: { 对方账号: 'B' } }),
      ],
      { port, model: 'test-model', categories: CATS, now: () => NOW },
    )

    expect(port.calls).toHaveLength(1)
    const text = port.calls[0]!.messages[0]!.content as string
    expect(text).toContain('话费')
    expect(text).toContain('奶茶')
  })

  it('上下文一致才命中缓存；备注不同的旧缓存不再顶替', async () => {
    const meta = { model: 'test-model', tree: categoryTreeFingerprint(CATS) }
    const cached = suggestion({ ctx: contextFingerprint({ note: '旧备注' }), ...meta })
    const port = fakePort(() => '{"r":[{"i":1,"c":2}]}')

    const result = await aiClassifyTxns(
      [txn({ note: '新备注，内容不一样' })],
      { port, model: 'test-model', categories: CATS, cache: [cached], now: () => NOW },
    )

    expect(port.calls).toHaveLength(1)
    expect(result.fromCache).toBe(0)
  })

  it('上下文与模型、分类树都一致时命中缓存，不发请求', async () => {
    const ctx = contextFingerprint({ note: '一样的备注' })
    const cached = suggestion({ ctx, tree: categoryTreeFingerprint(CATS) })
    const port = fakePort(() => '{"r":[]}')

    const result = await aiClassifyTxns(
      [txn({ note: '一样的备注' })],
      { port, model: 'test-model', categories: CATS, cache: [cached], now: () => NOW },
    )

    expect(port.calls).toHaveLength(0)
    expect(result.fromCache).toBe(1)
  })
})
