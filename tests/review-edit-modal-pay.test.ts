// @vitest-environment jsdom
import './helpers/dom-setup'

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'))

import type { Decision, Txn } from '../src/core/model/types'
import { ReviewEditModal } from '../src/ui/review-edit-modal'

function txn(overrides: Partial<Txn> = {}): Txn {
  return {
    id: 't_1',
    batchId: 'b1',
    occurredAt: '2026-11-26T17:54:25+08:00',
    date: '2026-11-26',
    amountCents: 5099,
    direction: 'out',
    flowType: 'expense',
    merchant: '神垕砂锅居总店',
    merchantKey: '神垕砂锅居总店',
    tags: [],
    sourceRef: { source: 'alipay', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    ...overrides,
  }
}

function decision(): Decision {
  return {
    txnId: 't_1',
    action: 'accept',
    confidence: 0.9,
    origin: 'rule',
    locked: false,
    state: 'pending',
  }
}

function payMetaText(root: HTMLElement): string | undefined {
  const row = Array.from(root.querySelectorAll('.bz-rv-meta-row')).find(
    (item) => item.querySelector('.bz-rv-meta-key')?.textContent === '支付',
  )
  return row?.querySelector('.bz-rv-meta-val')?.textContent ?? undefined
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('审核编辑弹窗 · 组合支付标记', () => {
  it('组合支付显示「金额未拆」，单渠道原样显示', () => {
    const combo = new ReviewEditModal({} as never, {
      txn: txn({ payMethod: '花呗&红包' }),
      decision: decision(),
      categories: [],
      reasonText: '',
      onSave: () => undefined,
    })
    combo.onOpen()
    expect(payMetaText(combo.contentEl)).toBe('花呗&红包 · 金额未拆')

    const single = new ReviewEditModal({} as never, {
      txn: txn({ payMethod: '花呗' }),
      decision: decision(),
      categories: [],
      reasonText: '',
      onSave: () => undefined,
    })
    single.onOpen()
    expect(payMetaText(single.contentEl)).toBe('花呗')
  })
})