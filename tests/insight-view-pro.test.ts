// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));
vi.mock('../src/license/entitlement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/license/entitlement')>();
  return { ...actual, can: () => true };
});

import type { Category, Entry } from '../src/core/model/types';
import { normalizeSettings } from '../src/ui/settings-schema';
import { InsightPane } from '../src/ui/insight-view';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
];

let seq = 0;
function entry(date: string, amountCents: number, over: Partial<Entry> = {}): Entry {
  seq += 1;
  return {
    id: `e${seq}`,
    batchId: 'b1',
    occurredAt: `${date}T12:00:00+08:00`,
    date,
    amountCents,
    direction: 'out',
    flowType: 'expense',
    merchant: `商户${seq}`,
    merchantKey: `商户${seq}`,
    categoryId: 'food',
    fromAccountId: 'a1',
    tags: [],
    sourceRef: { source: 'wechat', row: seq },
    externalId: null,
    fingerprint: `fp${seq}`,
    dedupKey: `dk${seq}`,
    createdAt: '2026-12-01T19:00:00+08:00',
    updatedAt: '2026-12-01T19:00:00+08:00',
    ...over,
  } as Entry;
}

function sampleEntries(): Entry[] {
  return [
    // 本月：1 号到 14 号分批花，给预测折线足够的点
    entry('2026-12-01', 10_000, { reimbursement: 'pending' }),
    entry('2026-12-03', 20_000),
    entry('2026-12-06', 15_000),
    entry('2026-12-10', 25_000),
    entry('2026-12-14', 2_000, { reimbursement: 'pending' }),
    // 上月：让「上个月 / 环比」有数
    entry('2026-11-08', 40_000),
    // 更早的待报销：落进 30 天以上那一档
    entry('2026-10-20', 3_000, { reimbursement: 'pending' }),
  ];
}

function basePlugin(entries: Entry[]) {
  return {
    app: {
      vault: { adapter: { exists: async () => false, read: async () => '', write: async () => {}, mkdir: async () => {} } },
      workspace: { getLeavesOfType: () => [], getRightLeaf: () => null, revealLeaf: async () => {} },
      fileManager: {},
    },
    manifest: { id: 'bz-bill', version: '1.2.3' },
    settings: normalizeSettings({}),
    aiConfigured: () => false,
    aiModelLabel: () => '未配置',
    repo: {
      listEntries: vi.fn(async () => entries),
      listRules: vi.fn(async () => []),
      listAccounts: vi.fn(async () => []),
      listBatches: vi.fn(async () => []),
      listDropped: vi.fn(async () => []),
      deleteRule: vi.fn(async () => undefined),
      putCategories: vi.fn(async () => undefined),
      putRule: vi.fn(async () => undefined),
      removeBatch: vi.fn(async () => undefined),
      updateEntries: vi.fn(async () => undefined),
      updateEntry: vi.fn(async () => undefined),
    },
    allCategories: vi.fn(() => categories),
    categoryById: vi.fn((id: string) => categories.find((c) => c.id === id)),
    refreshViews: vi.fn(async () => undefined),
    saveSettings: vi.fn(async () => undefined),
  };
}

function mount(plugin: unknown) {
  const host = { go: vi.fn(), refresh: vi.fn() };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pane = new InsightPane(plugin as never, host as never, root);
  return { root, pane, host };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('分析页 · 视频对齐后的高级版', () => {
  it('月底预测多一张折线：已走实线 + 外推虚线', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    const card = h.root.querySelector('.bz-pro-forecast');
    expect(card).toBeTruthy();
    const chart = card?.querySelector('.bz-pro-forecast-chart');
    expect(chart).toBeTruthy();
    expect(chart?.querySelector('polyline.is-actual')).toBeTruthy();
    expect(chart?.querySelector('line.is-projected')).toBeTruthy();
  });

  it('报销账龄每档带笔数', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    expect(h.root.textContent).toContain('1 笔 · 20.00');
    expect(h.root.textContent).toContain('1 笔 · 100.00');

    const allTab = Array.from(h.root.querySelectorAll('button')).find((b) => b.textContent === '全部');
    allTab?.click();
    await settle();
    expect(h.root.textContent).toContain('1 笔 · 30.00');
  });
});
