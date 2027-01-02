// @vitest-environment jsdom
import './helpers/dom-setup';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));

import type { Category, Entry } from '../src/core/model/types';
import { normalizeSettings } from '../src/ui/settings-schema';
import { InsightPane } from '../src/ui/insight-view';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
  { id: 'salary', name: '工资', kind: 'income', parentId: undefined, order: 3, builtin: false, hidden: false },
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
  const list: Entry[] = [];
  for (let i = 0; i < 8; i += 1) {
    list.push(entry(`2026-11-${String(i + 2).padStart(2, '0')}`, 2_000 + i * 120, { merchant: `十一月店${i}`, merchantKey: `十一月店${i}` }));
  }
  for (let i = 0; i < 16; i += 1) {
    list.push(
      entry(`2026-12-${String(i + 1).padStart(2, '0')}`, 3_000 + i * 180, {
        merchant: `十二月店${i}`,
        merchantKey: `十二月店${i}`,
        categoryId: i % 3 === 0 ? 'traffic' : 'food',
      }),
    );
  }
  return list;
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
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T12:00:00+08:00'));
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('分析页 · 视频对齐后的基础版', () => {
  it('页头说明讲清基础版与高级版，不再写「没有配置 Key 也能看完整页」', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    expect(h.root.textContent).not.toContain('没有配置 Key 也能看完整页');
    expect(h.root.textContent).toContain('基础版');
    expect(h.root.textContent).toContain('高级版');
  });

  it('分类是环形：中心有净支出合计，标题右侧有笔数药丸', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    const donut = h.root.querySelector('.bz-chart[data-form="donut"]');
    expect(donut).toBeTruthy();
    expect(donut?.querySelector('.bz-chart-center')?.textContent).toContain('净支出');
    expect(donut?.querySelector('.bz-chart-pill')?.textContent).toMatch(/\d+ 笔/);
    // 环形图例每行有金额与占比
    const legendRow = donut?.querySelector('.bz-chart-legend-row');
    expect(legendRow?.querySelector('.bz-chart-legend-value')?.textContent).toMatch(/\d/);
    expect(legendRow?.querySelector('.bz-chart-legend-share')?.textContent).toMatch(/%/);
  });

  it('收支构成改回横条（不再是环形）', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    const charts = Array.from(h.root.querySelectorAll<HTMLElement>('.bz-chart'));
    const flow = charts.find((el) => el.querySelector('.bz-chart-title')?.textContent?.includes('收支构成'));
    expect(flow).toBeTruthy();
    expect(flow?.dataset.form).toBe('bar-horizontal');
  });

  it('商户排行每行带一条占比横条', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    const rows = Array.from(h.root.querySelectorAll('.bz-merchant'));
    expect(rows.length).toBeGreaterThan(0);
    const fill = rows[0]?.querySelector<HTMLElement>('.bz-merchant-bar .bz-bar-fill');
    expect(fill).toBeTruthy();
    expect(fill?.style.width).toBe('100%');
  });

  it('切到「全部」后月度走势是柱状，并把本月高亮和脚注带上', async () => {
    const h = mount(basePlugin(sampleEntries()));
    await h.pane.onOpen();
    await settle();

    const allTab = Array.from(h.root.querySelectorAll('button')).find((b) => b.textContent === '全部');
    expect(allTab).toBeTruthy();
    allTab?.click();
    await settle();

    const bar = h.root.querySelector<HTMLElement>('.bz-chart[data-form="bar-vertical"]');
    expect(bar).toBeTruthy();
    expect(bar?.dataset.highlight).toBe('last');
    expect(bar?.querySelector('.bz-chart-footnote')?.textContent).toContain('较上月');
    expect(bar?.querySelector('.bz-chart-footnote')?.textContent).toContain('较月均');
  });

  it('值得注意每条带金额与日期标注', async () => {
    const data = [
      entry('2026-12-02', 1_000, { merchant: '早餐', merchantKey: '早餐' }),
      entry('2026-12-03', 1_200, { merchant: '早餐', merchantKey: '早餐' }),
      entry('2026-12-04', 100_000, { merchant: '电器城', merchantKey: '电器城', categoryId: 'traffic' }),
      entry('2026-12-05', 1_100, { merchant: '早餐', merchantKey: '早餐' }),
    ];
    const h = mount(basePlugin(data));
    await h.pane.onOpen();
    await settle();

    const tags = Array.from(h.root.querySelectorAll('.bz-anomaly-tag')).map((el) => el.textContent ?? '');
    expect(tags.some((text) => text.includes('1,000.00'))).toBe(true);
    expect(tags.some((text) => text.includes('2026-12-04'))).toBe(true);
  });

  it('空账本仍只给空状态，不画任何图表', async () => {
    const h = mount(basePlugin([]));
    await h.pane.onOpen();
    await settle();

    expect(h.root.querySelectorAll('.bz-chart').length).toBe(0);
    expect(h.root.textContent).toContain('还没有可以分析的账目');
  });
});
