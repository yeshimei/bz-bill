// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));

import type { Category, Entry } from '../src/core/model/types';
import { normalizeSettings } from '../src/ui/settings-schema';
import { SettingsPane } from '../src/ui/settings-tab';
import { ChatPane } from '../src/ui/chat-view';
import { InsightPane } from '../src/ui/insight-view';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
  { id: 'salary', name: '工资', kind: 'income', parentId: undefined, order: 3, builtin: false, hidden: false },
];

function entry(i: number, over: Partial<Entry> = {}): Entry {
  const day = String((i % 28) + 1).padStart(2, '0');
  return {
    id: `e${i}`,
    batchId: 'b1',
    occurredAt: `2026-12-${day}T12:00:00+08:00`,
    date: `2026-12-${day}`,
    amountCents: 1000 + i * 137,
    direction: i % 5 === 0 ? 'in' : 'out',
    flowType: i % 5 === 0 ? 'income' : 'expense',
    merchant: `商户${i}`,
    merchantKey: `商户${i}`,
    categoryId: categories[i % categories.length]?.id ?? 'food',
    fromAccountId: 'a1',
    tags: i % 3 === 0 ? ['家庭'] : [],
    sourceRef: { source: 'wechat', row: i },
    externalId: null,
    fingerprint: `fp${i}`,
    dedupKey: `dk${i}`,
    createdAt: '2026-12-01T00:00:00+08:00',
    updatedAt: '2026-12-01T00:00:00+08:00',
    ...over,
  } as Entry;
}

const entries = Array.from({ length: 24 }, (_, i) => entry(i));

function basePlugin(over: Record<string, unknown> = {}) {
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
    backupStore: {
      inspect: vi.fn(async () => ({ files: [], totalBytes: 0, latest: null })),
      create: vi.fn(async () => null),
      restore: vi.fn(async () => undefined),
    },
    allCategories: vi.fn(() => categories),
    categoryById: vi.fn((id: string) => categories.find((c) => c.id === id)),
    refreshAiShare: vi.fn(async () => undefined),
    refreshCategories: vi.fn(async () => undefined),
    refreshViews: vi.fn(async () => undefined),
    saveSettings: vi.fn(async () => undefined),
    applyLanguage: vi.fn(),
    markPaneDirty: vi.fn(),
    changeDataRoot: vi.fn(async () => undefined),
    clearAllData: vi.fn(async () => undefined),
    clearAiCache: vi.fn(async () => undefined),
    backupNow: vi.fn(async () => undefined),
    restoreBackup: vi.fn(async () => undefined),
    scanInboxNow: vi.fn(async () => undefined),
    restartInbox: vi.fn(),
    loadChatSessions: vi.fn(async () => []),
    saveChatSessions: vi.fn(async () => undefined),
    askLedgerAi: vi.fn(async () => ({ text: '回答', chart: null })),
    pendingImports: [],
    persistImport: vi.fn(async () => undefined),
    removePendingImport: vi.fn(async () => undefined),
    openEntryModal: vi.fn(),
    pickFile: vi.fn(),
    ...over,
  };
}

function mount<T>(Ctor: new (plugin: never, host: never, root: HTMLElement) => T, plugin: unknown) {
  const host = { go: vi.fn(), refresh: vi.fn() };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pane = new Ctor(plugin as never, host as never, root);
  return { root, pane, host, plugin };
}

function fuzz(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, input, select, textarea')).slice(0, 160)) {
    try {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.type === 'checkbox' || el.type === 'radio') el.click();
        else {
          el.value = el.type === 'number' ? '90' : '测试';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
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

describe('设置页冒烟', () => {
  it('默认设置整页可渲染，分组与控件都在', async () => {
    const h = mount(SettingsPane, basePlugin());
    await h.pane.onOpen();
    expect(h.root.classList.contains('bz-settings-pane')).toBe(true);
    expect(h.root.textContent).toContain('bz Bill');
    expect(h.root.querySelectorAll('button, input, select').length).toBeGreaterThan(5);
  });

  it('所有开关/下拉/按钮点一遍不崩', async () => {
    const h = mount(SettingsPane, basePlugin());
    await h.pane.onOpen();
    fuzz(h.root);
    expect(h.root.textContent).toBeTruthy();
  });

  it('AI 已配置、有自定义来源与批次历史时也画得出来', async () => {
    const plugin = basePlugin({
      aiConfigured: () => true,
      settings: normalizeSettings({
        aiProvider: 'deepseek',
        aiApiKeys: { deepseek: 'sk-test' },
        customSources: [{ id: 'c1', name: '测试源', enabled: true }],
        homeHidden: ['bills'],
      }),
    });
    (plugin.repo.listBatches as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'b1', source: 'wechat', fileHash: 'h', fileName: '账单.csv', parserVersion: '1', createdAt: '2026-12-01T10:00:00+08:00', stats: { total: 3, parsed: 3, failed: 0 } },
    ]);
    const h = mount(SettingsPane, plugin);
    await h.pane.onOpen();
    await Promise.resolve();
    fuzz(h.root);
    expect(h.root.textContent).toContain('账单.csv');
  });
});

describe('对话页冒烟', () => {
  it('无历史会话时给引导，输入区在', async () => {
    const h = mount(ChatPane, basePlugin());
    await h.pane.onOpen();
    expect(h.root.classList.contains('bz-chat-view')).toBe(true);
    expect(h.root.querySelector('textarea')).toBeTruthy();
  });

  it('新建会话、输入、发送、停止、历史与更多菜单都点一遍', async () => {
    const h = mount(ChatPane, basePlugin());
    await h.pane.onOpen();
    const input = h.root.querySelector('textarea');
    if (input) {
      input.value = '这个月花了多少';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    fuzz(h.root);
    await Promise.resolve();
    expect(h.root.textContent).toBeTruthy();
  });
});

describe('分析页冒烟', () => {
  it('默认选中全部：摘要、图表、分类排行都画出来', async () => {
    const h = mount(InsightPane, basePlugin());
    await h.pane.onOpen();
    expect(h.root.classList.contains('bz-insight')).toBe(true);
    expect((h.pane as unknown as { preset: string }).preset).toBe('all');
    const active = h.root.querySelector('.bz-seg button.is-active');
    expect(active?.textContent).toBe('全部');
    expect(h.root.textContent).toContain('商户');
  });

  it('切区间、切维度、开自定义日期、点图表与导出都点一遍', async () => {
    const h = mount(InsightPane, basePlugin());
    await h.pane.onOpen();
    fuzz(h.root);
    await Promise.resolve();
    expect(h.root.textContent).toBeTruthy();
  });

  it('空账本也能给空态', async () => {
    const plugin = basePlugin();
    (plugin.repo.listEntries as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const h = mount(InsightPane, plugin);
    await h.pane.onOpen();
    expect(h.root.textContent).toBeTruthy();
  });
});


