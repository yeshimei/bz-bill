// @vitest-environment jsdom
import './helpers/dom-setup'

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'))

import { defaultPaymentMethods } from '../src/core/payment/methods'
import type { Entry } from '../src/core/model/types'
import { normalizeSettings } from '../src/ui/settings-schema'
import { EntryModal } from '../src/ui/entry-modal'
import { BillDetailModal } from '../src/ui/bill-detail-modal'

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: 'e_1',
    batchId: 'b1',
    date: '2026-12-15',
    occurredAt: '2026-12-15T12:31:00+08:00',
    amountCents: 1800,
    direction: 'out',
    flowType: 'expense',
    merchant: '瑞幸咖啡',
    merchantKey: '瑞幸咖啡',
    fromAccountId: 'acct_wechat_wallet',
    accountOrigin: 'rule',
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: '',
    tags: [],
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    ...over,
  }
}

function paySelectIn(root: HTMLElement): HTMLSelectElement | undefined {
  return Array.from(root.querySelectorAll<HTMLSelectElement>('select')).find((select) =>
    Array.from(select.options).some((option) => option.value === '' && option.textContent === '不填'),
  )
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (btn) => btn.textContent?.trim() === text,
  )
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('记一笔 · 付款方式下拉', () => {
  function plugin(over: Record<string, unknown> = {}) {
    return {
      app: {},
      settings: normalizeSettings({ lastPaymentMethod: '微信' }),
      aiConfigured: () => false,
      allCategories: () => [],
      categoryById: () => undefined,
      repo: { listEntries: vi.fn(async () => []) },
      importManualEntry: vi.fn(async () => ({ added: 1, skipped: 0, duplicate: false })),
      saveSettings: vi.fn(async () => undefined),
      ...over,
    }
  }

  it('列出已启用的付款方式 + 不填，默认选中上次用过的', () => {
    const modal = new EntryModal({} as never, plugin() as never, 'manual')
    modal.onOpen()
    const select = paySelectIn(modal.contentEl)!
    expect(select).toBeTruthy()
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      '不填',
      '现金',
      '银行卡',
      '信用卡',
      '支付宝',
      '微信',
      '花呗',
    ])
    expect(select.value).toBe('微信')
  })

  it('上次用的已停用时退回「不填」', () => {
    const settings = normalizeSettings({ lastPaymentMethod: '微信' })
    settings.paymentMethods = settings.paymentMethods.map((m) =>
      m.name === '微信' ? { ...m, enabled: false } : m,
    )
    const modal = new EntryModal({} as never, plugin({ settings }) as never, 'manual')
    modal.onOpen()
    const select = paySelectIn(modal.contentEl)!
    expect(Array.from(select.options).map((o) => o.textContent)).not.toContain('微信')
    expect(select.value).toBe('')
  })

  it('一个启用的付款方式都没有时整栏隐藏', () => {
    const settings = normalizeSettings({
      paymentMethods: defaultPaymentMethods().map((m) => ({ ...m, enabled: false })),
    })
    const modal = new EntryModal({} as never, plugin({ settings }) as never, 'manual')
    modal.onOpen()
    expect(paySelectIn(modal.contentEl)).toBeUndefined()
  })

  it('保存时把选中的付款方式写进输入，并记住为上次使用', async () => {
    const p = plugin()
    const modal = new EntryModal({} as never, p as never, 'manual')
    modal.onOpen()
    const merchant = modal.contentEl.querySelector<HTMLInputElement>('.bz-combo-input')!
    merchant.value = '瑞幸咖啡'
    const amount = modal.contentEl.querySelector<HTMLInputElement>('.bz-amount')!
    amount.value = '18'
    const select = paySelectIn(modal.contentEl)!
    select.value = '支付宝'
    buttonByText(modal.contentEl, '记下来')!.click()
    await flush()
    expect(p.importManualEntry).toHaveBeenCalledWith(
      expect.objectContaining({ merchant: '瑞幸咖啡', payMethod: '支付宝' }),
    )
    expect(p.settings.lastPaymentMethod).toBe('支付宝')
    expect(p.saveSettings).toHaveBeenCalled()
  })
})

describe('账单详情 · 付款方式', () => {
  function plugin() {
    return {
      app: {},
      settings: normalizeSettings({
        paymentMethods: [
          { name: '现金', enabled: true, preset: true },
          { name: '微信', enabled: false, preset: true },
        ],
      }),
      repo: {
        listAccounts: vi.fn(async () => []),
        updateEntry: vi.fn(async () => undefined),
        putAccount: vi.fn(async () => undefined),
      },
      refreshViews: vi.fn(async () => undefined),
      allCategories: () => [],
      categoryById: () => undefined,
    }
  }

  it('当前值已停用时仍保留为可选项；改动时折叠区账户即时重算；保存落库并补建账户', async () => {
    const p = plugin()
    const target = entry({ payMethod: '零钱' })
    const onSaved = vi.fn()
    const modal = new BillDetailModal({} as never, p as never, target, onSaved)
    await modal.onOpen()

    const select = paySelectIn(modal.contentEl)!
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      '不填',
      '现金',
      '零钱（未启用）',
    ])
    expect(select.value).toBe('零钱')

    select.value = '现金'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const dl = modal.contentEl.querySelector('dl.bz-detail-meta-grid')!
    const cells = Array.from(dl.children)
    const accountIndex = cells.findIndex((cell) => cell.textContent === '账户')
    expect(cells[accountIndex + 1]?.textContent).toBe('现金')

    buttonByText(modal.contentEl, '保存修改')!.click()
    await flush()
    expect(p.repo.putAccount).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'acct_cash', kind: 'cash' }),
    )
    expect(p.repo.updateEntry).toHaveBeenCalledWith(
      target.id,
      expect.objectContaining({
        payMethod: '现金',
        fromAccountId: 'acct_cash',
        accountOrigin: 'rule',
      }),
    )
    expect(onSaved).toHaveBeenCalled()
  })

  it('不改付款方式时保存不碰账户归类（只改别的字段）', async () => {
    const p = plugin()
    const target = entry({ payMethod: '零钱' })
    const modal = new BillDetailModal({} as never, p as never, target, () => undefined)
    await modal.onOpen()
    buttonByText(modal.contentEl, '保存修改')!.click()
    await flush()
    expect(p.repo.putAccount).not.toHaveBeenCalled()
    const patch = (p.repo.updateEntry as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as Record<string, unknown>
    expect('payMethod' in patch).toBe(false)
    expect('fromAccountId' in patch).toBe(false)
  })

  it('组合支付的元信息里标「金额未拆」，单渠道不标', async () => {
    const p = plugin()
    const combo = entry({ payMethod: '花呗&红包' })
    const comboModal = new BillDetailModal({} as never, p as never, combo, () => undefined)
    await comboModal.onOpen()
    const comboDl = comboModal.contentEl.querySelector('dl.bz-detail-meta-grid')!
    const comboPay = Array.from(comboDl.children)
      .find((cell) => cell.textContent === '支付方式')
      ?.nextElementSibling?.textContent
    expect(comboPay).toBe('花呗&红包 · 金额未拆')

    const single = entry({ payMethod: '花呗' })
    const singleModal = new BillDetailModal({} as never, p as never, single, () => undefined)
    await singleModal.onOpen()
    const singlePay = Array.from(
      singleModal.contentEl.querySelector('dl.bz-detail-meta-grid')!.children,
    )
      .find((cell) => cell.textContent === '支付方式')
      ?.nextElementSibling?.textContent
    expect(singlePay).toBe('花呗')
  })
})
