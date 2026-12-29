// @vitest-environment jsdom
import './helpers/dom-setup';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
  { id: 'medical', name: '医疗', kind: 'expense', parentId: undefined, order: 3, builtin: false, hidden: false },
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
  /* 夹具固定在 2026-12，只冻结 Date（保留真定时器），免得随真实日历漂移 */
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T12:00:00+08:00'));
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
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

describe('分析页 · 视频里剩余的几块', () => {
  it('固定支出画成气泡并给出月化合计；过期项进虚线泡', async () => {
    const entries: Entry[] = [
      // 两个未过期的月订阅：25 + 12 = 37 元/月
      ...['2026-09-18', '2026-10-18', '2026-11-18'].map((d) =>
        entry(d, 2_500, { merchant: '视频会员', merchantKey: '视频会员' }),
      ),
      ...['2026-09-20', '2026-10-20', '2026-11-20'].map((d) =>
        entry(d, 1_200, { merchant: '云盘', merchantKey: '云盘' }),
      ),
      // 过期订阅不计入月化
      ...['2026-08-01', '2026-09-01', '2026-10-01'].map((d) =>
        entry(d, 1_500, { merchant: '旧会员', merchantKey: '旧会员' }),
      ),
    ];
    const h = mount(basePlugin(entries));
    await h.pane.onOpen();
    await settle();

    const total = h.root.querySelector('.bz-sub-total');
    expect(total?.textContent).toContain('37.00');
    expect(h.root.querySelectorAll('.bz-sub-orb').length).toBe(3);
    const expiredOrb = h.root.querySelector('.bz-sub-orb.is-expired');
    expect(expiredOrb).toBeTruthy();
    expect(expiredOrb?.textContent).toContain('已过期');
    expect(expiredOrb?.textContent).toContain('10-01');
  });

  it('集中度改为商户点阵：前 10% 染色、最大一家加光晕', async () => {
    const entries: Entry[] = [
      entry('2026-12-02', 60_000, { merchant: '甲', merchantKey: '甲' }),
      entry('2026-12-03', 10_000, { merchant: '乙', merchantKey: '乙' }),
      entry('2026-12-04', 10_000, { merchant: '丙', merchantKey: '丙' }),
      entry('2026-12-05', 10_000, { merchant: '丁', merchantKey: '丁' }),
      entry('2026-12-06', 10_000, { merchant: '戊', merchantKey: '戊' }),
    ];
    const h = mount(basePlugin(entries));
    await h.pane.onOpen();
    await settle();

    const dots = h.root.querySelectorAll('.bz-conc-dots .bz-conc-dot');
    expect(dots.length).toBe(5);
    expect(h.root.querySelectorAll('.bz-conc-dot.is-top').length).toBe(1);
    expect(h.root.querySelectorAll('.bz-conc-dot.is-big').length).toBe(1);
    expect(h.root.textContent).toContain('60%');
  });

  it('商户深度有单商户聚焦卡，点表格里另一家会切换', async () => {
    const entries: Entry[] = [
      ...[2, 3, 4, 5, 6].map((day) =>
        entry(`2026-12-${String(day).padStart(2, '0')}`, 20_000, {
          merchant: '盒马',
          merchantKey: '盒马',
        }),
      ),
      ...[2, 4, 6].map((day) =>
        entry(`2026-12-${String(day).padStart(2, '0')}`, 3_000, {
          merchant: '星巴克',
          merchantKey: '星巴克',
        }),
      ),
    ];
    const h = mount(basePlugin(entries));
    await h.pane.onOpen();
    await settle();

    const focus = h.root.querySelector('.bz-mdeep-focus');
    expect(focus?.textContent).toContain('盒马');
    expect(focus?.textContent).toContain('5');
    expect(focus?.textContent).toContain('200.00');

    const pick = Array.from(h.root.querySelectorAll('button.bz-pro-mrow')).find((b) =>
      b.textContent?.includes('星巴克'),
    );
    (pick as HTMLElement | undefined)?.click();
    await settle();
    const after = h.root.querySelector('.bz-mdeep-focus');
    expect(after?.textContent).toContain('星巴克');
    expect(after?.textContent).toContain('3');
  });

  it('分类漂移画出多线折线：今年三条线，新类用虚线', async () => {
    const entries: Entry[] = [
      entry('2026-11-02', 60_000, { categoryId: 'food', merchant: '甲', merchantKey: '甲' }),
      entry('2025-11-02', 40_000, { categoryId: 'food', merchant: '甲', merchantKey: '甲' }),
      entry('2026-11-03', 10_000, { categoryId: 'traffic', merchant: '乙', merchantKey: '乙' }),
      entry('2025-11-03', 20_000, { categoryId: 'traffic', merchant: '乙', merchantKey: '乙' }),
      entry('2026-11-05', 5_000, { categoryId: 'medical', merchant: '丙', merchantKey: '丙' }),
    ];
    const h = mount(basePlugin(entries));
    await h.pane.onOpen();
    await settle();

    const card = Array.from(h.root.querySelectorAll('.bz-pro-card')).find((c) =>
      c.textContent?.includes('分类漂移'),
    );
    expect(card?.querySelector('svg.bz-drift-svg')).toBeTruthy();
    expect(card?.querySelectorAll('.bz-drift-series').length).toBe(3);
    expect(card?.querySelectorAll('.bz-drift-series.is-new').length).toBe(1);
    expect(card?.querySelectorAll('text.bz-drift-axis').length).toBeGreaterThan(0);
    expect(card?.textContent).toContain('+50%');
    expect(card?.textContent).toContain('-50%');
    expect(card?.textContent).toContain('新增');
  });

  it('值得注意加刻度条与「N 类 · M 条重点」归纳', async () => {
    const entries: Entry[] = [
      entry('2026-12-02', 60_000, { merchant: '甲', merchantKey: '甲' }),
      entry('2026-12-03', 10_000, { merchant: '乙', merchantKey: '乙' }),
      entry('2026-12-04', 10_000, { merchant: '丙', merchantKey: '丙' }),
      entry('2026-12-05', 10_000, { merchant: '丁', merchantKey: '丁' }),
      entry('2026-12-06', 10_000, { merchant: '戊', merchantKey: '戊' }),
    ];
    const h = mount(basePlugin(entries));
    await h.pane.onOpen();
    await settle();

    const items = h.root.querySelectorAll('.bz-anomaly');
    const ticks = h.root.querySelectorAll('.bz-anomaly-ticks .bz-anomaly-tick');
    expect(items.length).toBeGreaterThan(0);
    expect(ticks.length).toBe(items.length);
    expect(h.root.querySelectorAll('.bz-anomaly-tick.is-hot').length).toBeGreaterThan(0);
    expect(h.root.querySelector('.bz-anomaly-summary')?.textContent).toContain('重点');
  });
});
