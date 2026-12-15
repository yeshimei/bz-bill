// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  Component: class {},
  Modal: class {},
  Notice: class {},
  TFile: class {},
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
  setIcon: vi.fn(),
  getIconIds: () => ['wallet', 'chart', 'file-down', 'scan-line', 'pencil-line', 'message-square', 'arrow-right'],
}));

import type { Entry } from '../src/core/model/types';
import { HomePane } from '../src/ui/home-view';

function entry(over: Partial<Entry> & { date: string; amountCents: number }): Entry {
  return {
    id: `e-${over.date}-${over.amountCents}`,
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
    dedupKey: `d-${over.date}-${over.amountCents}`,
    createdAt: '2026-12-01T00:00:00+08:00',
    updatedAt: '2026-12-01T00:00:00+08:00',
    ...over,
  } as Entry;
}

function harness(entries: Entry[], hidden: string[] = []) {
  const repo = { listEntries: vi.fn(async () => entries) };
  const plugin = {
    repo,
    settings: { homeHidden: hidden },
    categoryById: vi.fn(() => ({ name: '餐饮' })),
    pickFile: vi.fn(),
    openEntryModal: vi.fn(),
    app: {},
  };
  const host = { go: vi.fn() };
  const root = document.createElement('div');
  const pane = new HomePane(plugin as never, host as never, root);
  return { pane, plugin, host, root, repo };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('HomePane 首页', () => {
  it('空账本：四个动作入口、空态与页头跳转', async () => {
    const h = harness([]);
    await h.pane.onOpen();

    expect(h.root.querySelectorAll('.bz-home-actions .bz-home-act')).toHaveLength(4);
    expect(h.root.textContent).toContain('导入账单');
    expect(h.root.querySelector('.bz-empty, .bz-empty-state, .bz-home-empty')).toBeTruthy();

    const buttons = h.root.querySelectorAll<HTMLButtonElement>('.bz-home-act');
    buttons[0]!.click();
    expect(h.plugin.pickFile).toHaveBeenCalledOnce();
    buttons[1]!.click();
    expect(h.plugin.openEntryModal).toHaveBeenCalledWith('screenshot');
    buttons[2]!.click();
    expect(h.plugin.openEntryModal).toHaveBeenCalledWith('manual');
    buttons[3]!.click();
    expect(h.host.go).toHaveBeenCalledWith('chat');
  });

  it('当月有账：抬头/统计卡/最近六笔，更多跳账单页', async () => {
    const entries = [
      entry({ date: '2026-12-14', amountCents: 1200, merchant: '早餐店' }),
      entry({ date: '2026-12-13', amountCents: 3000, flowType: 'income', merchant: '工资' }),
      ...Array.from({ length: 6 }, (_, i) =>
        entry({ date: `2026-12-0${i + 1}`, amountCents: 100 + i, merchant: `店${i}` }),
      ),
    ];
    const h = harness(entries);
    await h.pane.onOpen();

    expect(h.root.textContent).toContain('本月');
    expect(h.root.querySelectorAll('.bz-kpi')).toHaveLength(4);
    expect(h.root.querySelectorAll('.bz-home-line')).toHaveLength(6);
    expect(h.root.textContent).toContain('早餐店');

    h.root.querySelector<HTMLButtonElement>('.bz-home-more')!.click();
    expect(h.host.go).toHaveBeenCalledWith('bills');
  });

  it('当月无账但历史有账：回退到最近记账月', async () => {
    const h = harness([
      entry({ date: '2025-03-02', amountCents: 500 }),
      entry({ date: '2025-04-06', amountCents: 700 }),
    ]);
    await h.pane.onOpen();

    expect(h.root.textContent).toContain('4 月');
    expect(h.root.textContent).toContain('04-06');
  });

  it('设置里全部隐藏：不建动作网格，统计卡只剩本月支出', async () => {
    const h = harness([entry({ date: '2026-12-01', amountCents: 100 })], [
      'import',
      'screenshot',
      'manual',
      'ask',
      'income',
      'balance',
      'avg',
    ]);
    await h.pane.onOpen();

    expect(h.root.querySelector('.bz-home-actions')).toBeNull();
    expect(h.root.querySelectorAll('.bz-kpi')).toHaveLength(1);
  });

  it('页头不再放账单 / 分析按钮，也不留空操作容器', async () => {
    const h = harness([entry({ date: '2026-12-01', amountCents: 100 })])
    await h.pane.onOpen()

    expect(h.root.querySelector('.bz-head-actions')).toBeNull()
    const labels = Array.from(h.root.querySelectorAll('button')).map((b) => b.textContent?.trim())
    expect(labels).not.toContain('账单')
    expect(labels).not.toContain('分析')
  });

  it('刷新会重读仓库，旧请求晚到不覆盖新结果', async () => {
    const h = harness([entry({ date: '2026-12-01', amountCents: 100 })]);
    await h.pane.onOpen();

    let resolveSlow: (v: Entry[]) => void = () => {};
    h.repo.listEntries.mockImplementationOnce(
      () => new Promise<Entry[]>((resolve) => { resolveSlow = resolve; }),
    );
    const slow = h.pane.refresh();
    h.repo.listEntries.mockResolvedValueOnce([entry({ date: '2026-12-02', amountCents: 999, merchant: '新店' })]);
    await h.pane.refresh();
    resolveSlow([]);
    await slow;

    expect(h.root.textContent).toContain('新店');
  });
});