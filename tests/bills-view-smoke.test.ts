// @vitest-environment jsdom
import './helpers/dom-setup';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => {
  class Modal {
    app: unknown;
    modalEl = document.createElement('div');
    contentEl = document.createElement('div');
    scope = { register: () => ({}) };
    constructor(app: unknown) {
      this.app = app;
    }
    open(): void {
      (this as unknown as { onOpen?: () => void }).onOpen?.();
    }
    close(): void {
      (this as unknown as { onClose?: () => void }).onClose?.();
    }
  }
  return {
    Modal,
    Component: class {},
    Notice: class {},
    Setting: class {
      settingEl = document.createElement('div');
      constructor(parent: HTMLElement) { parent.appendChild(this.settingEl); }
      setName() { return this; }
      setDesc() { return this; }
      setClass() { return this; }
      addButton() { return this; }
      addText() { return this; }
      addToggle() { return this; }
      addDropdown() { return this; }
      addTextArea() { return this; }
      addExtraButton() { return this; }
    },
    TFile: class { constructor(public path = '') {} },
    Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
    setIcon: vi.fn(),
    getIconIds: () => ['wallet', 'search', 'chevron-down', 'x', 'check', 'tag', 'calendar'],
    MarkdownRenderer: { render: vi.fn() },
    requestUrl: vi.fn(),
  };
});

import type { Category, Entry } from '../src/core/model/types';
import { BillsPane } from '../src/ui/bills-view';
import { normalizeSettings } from '../src/ui/settings-schema';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
  { id: 'salary', name: '工资', kind: 'income', parentId: undefined, order: 3, builtin: false, hidden: false },
];
const accounts = [
  { id: 'a1', name: '招行', kind: 'debit', currency: 'CNY', archived: false },
  { id: 'a2', name: '微信', kind: 'virtual', currency: 'CNY', archived: false },
];

function entry(over: Partial<Entry> & { date: string; amountCents: number }): Entry {
  return {
    id: `e-${over.date}-${over.amountCents}-${over.merchant ?? ''}`,
    batchId: 'b1',
    fromAccountId: 'a1',
    accountOrigin: 'rule',
    occurredAt: `${over.date}T12:00:00+08:00`,
    direction: 'out',
    flowType: 'expense',
    merchant: '便利店',
    merchantKey: '便利店',
    tags: [],
    sourceRef: { source: 'wechat', row: 1 },
    externalId: null,
    fingerprint: 'fp',
    dedupKey: `d-${over.date}-${over.amountCents}-${over.merchant ?? ''}`,
    createdAt: '2026-12-01T00:00:00+08:00',
    updatedAt: '2026-12-01T00:00:00+08:00',
    ...over,
  } as Entry;
}

function richEntries(): Entry[] {
  return [
    entry({ date: '2026-12-14', amountCents: 1200, merchant: '早餐店', categoryId: 'food' }),
    entry({ date: '2026-12-13', amountCents: 3000, merchant: '公司', flowType: 'income', direction: 'in', categoryId: 'salary' }),
    entry({ date: '2026-12-12', amountCents: 2200, merchant: '地铁', categoryId: 'traffic' }),
    entry({ date: '2026-12-11', amountCents: 5600, merchant: '超市', categoryId: 'food', tags: ['家庭'] }),
    entry({ date: '2026-12-10', amountCents: 800, merchant: '咖啡', categoryId: 'food', note: '加班' }),
    entry({ date: '2026-12-09', amountCents: 15000, merchant: '京东', flowType: 'refund', direction: 'in' }),
    entry({ date: '2026-11-20', amountCents: 9900, merchant: '上月店', categoryId: 'food' }),
    entry({ date: '2025-12-01', amountCents: 100, merchant: '去年店', categoryId: 'traffic' }),
  ];
}

function harness(entries: Entry[], dropped: unknown[] = []) {
  const plugin = {
    manifest: { version: '1.2.3' },
    settings: normalizeSettings({ defaultExportFormat: 'csv' }),
    app: { vault: { adapter: {} } },
    repo: {
      listEntries: vi.fn(async () => entries),
      listRules: vi.fn(async () => []),
      listDropped: vi.fn(async () => dropped),
      listAccounts: vi.fn(async () => accounts),
      updateEntries: vi.fn(async () => undefined),
      updateEntry: vi.fn(async () => undefined),
      putAccount: vi.fn(async () => undefined),
    },
    allCategories: vi.fn(() => categories),
    categoryById: vi.fn((id: string) => categories.find((c) => c.id === id)),
    pairRefundsNow: vi.fn(async () => undefined),
    refreshViews: vi.fn(async () => undefined),
    openEntryModal: vi.fn(),
    openSettings: vi.fn(),
    saveSettings: vi.fn(async () => undefined),
  };
  const host = { go: vi.fn(), refresh: vi.fn() };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pane = new BillsPane(plugin as never, host as never, root);
  return { plugin, host, root, pane };
}

function clickAll(root: HTMLElement, selector = 'button'): void {
  for (const btn of Array.from(root.querySelectorAll<HTMLElement>(selector)).slice(0, 80)) {
    try { btn.click() } catch { /* 冒烟：单个控件依赖未注入时不阻断其余覆盖 */ }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T12:00:00+08:00'));
  document.body.innerHTML = '';
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('BillsPane 渲染冒烟', () => {
  it('空账本给空态与去导入入口', async () => {
    const h = harness([]);
    await h.pane.onOpen();
    expect(h.root.classList.contains('bz-bills')).toBe(true);
    expect(h.root.querySelector('.bz-empty, .bz-empty-state, .bz-home-empty')).toBeTruthy();
    clickAll(h.root);
  });

  it('有账：页头/期间条/工具栏/分类条/列表都能画出来', async () => {
    const h = harness(richEntries());
    await h.pane.onOpen();
    expect(h.root.querySelectorAll('button').length).toBeGreaterThan(5);
    expect(h.root.textContent).toContain('早餐店');
    expect(h.root.textContent).toContain('12 月');
    clickAll(h.root);
  });

  it('列表不挂「已改分类」徽章', async () => {
    const h = harness([
      entry({ date: '2026-12-12', amountCents: 1200, merchant: '某小众商户', categoryId: 'cat_food' }),
    ])
    await h.pane.onOpen()
    expect(h.root.textContent).not.toContain('已改分类')
  });

  it('筛选、搜索、切维度、切年、批量选择等控件都点一遍', async () => {
    const h = harness(richEntries());
    await h.pane.onOpen();

    const inputs = Array.from(h.root.querySelectorAll<HTMLInputElement>('input'));
    for (const input of inputs) {
      try {
        input.value = input.type === 'search' ? '早餐' : '12';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } catch { /* 冒烟 */ }
    }
    const selects = Array.from(h.root.querySelectorAll<HTMLSelectElement>('select'));
    for (const select of selects) {
      try {
        select.selectedIndex = Math.min(1, select.options.length - 1);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      } catch { /* 冒烟 */ }
    }
    clickAll(h.root);
  });

  it('已忽略栏：分行渲染并可恢复', async () => {
    const dropped = [
      { txn: { occurredAt: '2026-12-01T10:00:00+08:00', date: '2026-12-01', amountCents: 1200, direction: 'out', flowType: 'transfer', merchant: '转账', merchantKey: '转账', tags: [] }, decision: { action: 'drop', reason: 'transfer' } },
      { txn: { occurredAt: '2026-12-02T10:00:00+08:00', date: '2026-12-02', amountCents: 800, direction: 'out', flowType: 'expense', merchant: '重复', merchantKey: '重复', tags: [] }, decision: { action: 'drop', reason: 'duplicate' } },
    ];
    const h = harness([entry({ date: '2026-12-01', amountCents: 100 })], dropped);
    (h.pane as unknown as { filter: string }).filter = 'ignored';
    await h.pane.onOpen();
    expect(h.root.textContent).toContain('已忽略');
    expect(h.root.querySelectorAll('.bz-ignored-card').length).toBeGreaterThan(0);
    clickAll(h.root);
  });

  it('跨月与年视图：折叠/展开、切换期间不炸', async () => {
    const h = harness(richEntries());
    await h.pane.onOpen();
    const view = h.pane as unknown as {
      dim: string;
      anchor: { year: number; month: number; day: number };
      render: () => Promise<void>;
    };
    view.dim = 'year';
    await view.render();
    expect(h.root.textContent).toContain('2026');
    clickAll(h.root);

    view.dim = 'day';
    await view.render();
    clickAll(h.root);
  });

  it('批量修改：换成「批量修改」入口，可批量改付款方式并按来源重算账户', async () => {
    const h = harness(richEntries());
    await h.pane.onOpen();
    const enter = Array.from(h.root.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === '批量修改',
    );
    expect(enter).toBeTruthy();
    enter!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const checkbox = h.root.querySelector<HTMLInputElement>('.bz-batch-check');
    expect(checkbox).toBeTruthy();
    checkbox!.checked = true;
    checkbox!.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const select = h.root.querySelector<HTMLSelectElement>('.bz-batch-pm');
    expect(select).toBeTruthy();
    expect(Array.from(select!.options).map((option) => option.textContent)).toContain('支付宝');
    select!.value = '支付宝';

    const apply = Array.from(h.root.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === '应用到选中',
    );
    expect(apply).toBeTruthy();
    apply!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const calls = (h.plugin.repo.updateEntries as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const patches = calls[0]?.[0] as { id: string; patch: Record<string, unknown> }[];
    expect(patches[0]?.patch.payMethod).toBe('支付宝');
    expect(patches[0]?.patch.fromAccountId).toBe('acct_alipay_wallet');
    expect(patches[0]?.patch.accountOrigin).toBe('rule');
    expect(h.plugin.repo.putAccount).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'acct_alipay_wallet' }),
    );
  });
});



