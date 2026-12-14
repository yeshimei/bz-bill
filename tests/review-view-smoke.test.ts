// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));

import type { Decision, ImportBatch, Txn } from '../src/core/model/types';
import type { ImportResult } from '../src/core/pipeline/import';
import type { Category } from '../src/core/model/types';
import { ReviewPane } from '../src/ui/review-view';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
];

function txn(id: string, over: Partial<Txn> = {}): Txn {
  return {
    id,
    batchId: 'b1',
    occurredAt: '2026-12-14T12:00:00+08:00',
    date: '2026-12-14',
    amountCents: 1200,
    direction: 'out',
    flowType: 'expense',
    merchant: `商户${id}`,
    merchantKey: `商户${id}`,
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
    externalId: null,
    fingerprint: `fp-${id}`,
    dedupKey: `dk-${id}`,
    ...over,
  } as Txn;
}

function decision(txnId: string, over: Partial<Decision> = {}): Decision {
  return {
    txnId,
    action: 'accept',
    confidence: 0.95,
    origin: 'rule',
    locked: false,
    state: 'pending',
    ...over,
  } as Decision;
}

function batch(): ImportResult {
  const txns = [
    txn('1', { merchant: '黄档小店', amountCents: 1200 }),
    txn('2', { merchant: '橙档合并', amountCents: 2200 }),
    txn('3', { merchant: '红档冲突', amountCents: 3200 }),
    txn('4', { merchant: '绿档新增', amountCents: 4200 }),
    txn('5', { merchant: '未知档', amountCents: 5200 }),
    txn('6', { merchant: '转账卡', amountCents: 6200, flowType: 'transfer' }),
  ];
  const decisions = [
    decision('1', { confidence: 0.4, issueGroup: 'merchant_unknown' }),
    decision('2', { action: 'merge', confidence: 0.9, candidates: ['e1'] }),
    decision('3', { action: 'merge', confidence: 0.9, conflict: true, candidates: ['e2'] }),
    decision('4', { action: 'accept', confidence: 0.95 }),
    decision('5', { action: 'unknown', confidence: 0.2 }),
    decision('6', { action: 'accept', confidence: 0.8 }),
  ];
  const b: ImportBatch = {
    id: 'b1',
    source: 'wechat',
    sources: ['wechat'],
    fileHash: 'hash',
    fileName: '微信账单.csv',
    parserVersion: 'test',
    periodFrom: '2026-12-01',
    periodTo: '2026-12-14',
    createdAt: '2026-12-14T12:00:00+08:00',
    stats: { total: 6, parsed: 6, failed: 0 },
  };
  return {
    batch: b,
    txns,
    decisions,
    warnings: [],
    failedRows: [],
    stats: {
      total: 6, parsed: 6, failed: 0, accept: 4, merge: 2, drop: 0, unknown: 1,
      tier: { green: 1, orange: 2, yellow: 2, red: 1 },
    },
  } as ImportResult;
}

function harness(result: ImportResult | null = batch()) {
  const plugin = {
    app: {},
    settings: { ruleOverflowBatchId: '' },
    pendingImports: result ? [result] : [],
    isAiRunning: false,
    repo: {
      listEntries: vi.fn(async () => []),
      listRules: vi.fn(async () => []),
      listChanges: vi.fn(async () => []),
      getEntry: vi.fn(async () => null),
      putDropped: vi.fn(async () => undefined),
      putRule: vi.fn(async () => undefined),
      updateChange: vi.fn(async () => undefined),
      updateEntry: vi.fn(async () => undefined),
    },
    allCategories: vi.fn(() => categories),
    categoryById: vi.fn((id: string) => categories.find((c) => c.id === id)),
    restoreImports: vi.fn(async () => (result ? [result] : [])),
    persistImport: vi.fn(async () => true),
    removePendingImport: vi.fn(async () => undefined),
    pairRefundsNow: vi.fn(async () => 0),
    refreshViews: vi.fn(async () => undefined),
    openEntryModal: vi.fn(),
    pickFile: vi.fn(),
    runAiClassify: vi.fn(async () => undefined),
    saveSettings: vi.fn(async () => undefined),
    persistImportPending: vi.fn(),
  };
  const host = { go: vi.fn(), refresh: vi.fn() };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pane = new ReviewPane(plugin as never, host as never, root);
  return { plugin, host, root, pane };
}

function fuzz(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], input, select, textarea')).slice(0, 120)) {
    try {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.value = el.type === 'checkbox' ? 'true' : '测试';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (el instanceof HTMLInputElement && el.type === 'checkbox') el.click();
      } else if (el instanceof HTMLSelectElement) {
        el.selectedIndex = Math.min(1, el.options.length - 1);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.click();
      }
    } catch { /* 冒烟 */ }
  }
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('ReviewPane 渲染冒烟', () => {
  it('无待审批次：空态不崩', async () => {
    const h = harness(null);
    await h.pane.onOpen();
    expect(h.root.textContent).toBeTruthy();
    fuzz(h.root);
  });

  it('多档批次：页头、档位标签、卡片、底栏都画出来', async () => {
    const h = harness();
    await h.pane.onOpen();
    expect(h.root.querySelector('.bz-rv')).toBeTruthy();
    expect(h.root.textContent).toContain('黄档小店');
    expect(h.root.querySelectorAll('.bz-rv-tab').length).toBeGreaterThan(0);
    fuzz(h.root);
  });

  it('切档位、搜索、展开卡片、批量操作、菜单都点一遍', async () => {
    const h = harness();
    await h.pane.onOpen();
    for (const tab of Array.from(h.root.querySelectorAll<HTMLElement>('.bz-rv-tab'))) {
      try { tab.click() } catch { /* 冒烟 */ }
    }
    const search = h.root.querySelector<HTMLInputElement>('.bz-rv-search input');
    if (search) {
      search.value = '商户';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
    fuzz(h.root);
    expect(h.root.textContent).toBeTruthy();
  });

  it('刷新与切批不丢渲染', async () => {
    const h = harness();
    await h.pane.onOpen();
    await h.pane.refresh();
    expect(h.root.querySelector('.bz-rv')).toBeTruthy();
  });
});


