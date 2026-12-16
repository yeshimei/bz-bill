// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));

import type { Entry } from '../src/core/model/types';
import { buildSpendPlan, summarizeEntries } from '../src/core/insight';
import { normalizeSettings } from '../src/ui/settings-schema';
import { ChatPane } from '../src/ui/chat-view';

const categories = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
];

let seq = 0;
function entry(): Entry {
  seq += 1;
  return {
    id: `e${seq}`,
    batchId: 'b1',
    occurredAt: '2026-12-02T12:00:00+08:00',
    date: '2026-12-02',
    amountCents: 1_500,
    direction: 'out',
    flowType: 'expense',
    merchant: `商户${seq}`,
    merchantKey: `商户${seq}`,
    categoryId: 'food',
    fromAccountId: 'a1',
    accountOrigin: 'fallback',
    tags: [],
    sourceRef: { source: 'wechat', batchId: 'b1', rowNo: seq },
    externalId: null,
    fingerprint: `fp${seq}`,
    dedupKey: `dk${seq}`,
    createdAt: '2026-12-01T19:00:00+08:00',
    updatedAt: '2026-12-01T19:00:00+08:00',
  };
}

const entries = Array.from({ length: 24 }, () => entry());

function basePlugin(over: Record<string, unknown> = {}) {
  return {
    app: {
      vault: { adapter: { exists: async () => false, read: async () => '', write: async () => {}, mkdir: async () => {} } },
      workspace: { getLeavesOfType: () => [], getRightLeaf: () => null, revealLeaf: async () => {} },
      fileManager: {},
    },
    manifest: { id: 'bz-bill', version: '1.2.3' },
    settings: normalizeSettings({}),
    aiConfigured: () => true,
    aiModelLabel: () => 'deepseek-flash',
    repo: {
      listEntries: vi.fn(async () => entries),
      listRules: vi.fn(async () => []),
      listAccounts: vi.fn(async () => []),
      listBatches: vi.fn(async () => []),
      listDropped: vi.fn(async () => []),
    },
    allCategories: vi.fn(() => categories),
    categoryById: vi.fn((id: string) => categories.find((c) => c.id === id)),
    refreshAiShare: vi.fn(async () => undefined),
    loadChatSessions: vi.fn(async () => []),
    saveChatSessions: vi.fn(async () => undefined),
    askLedgerAi: vi.fn(async () => ({
      answer: '回答',
      summary: summarizeEntries(entries, { now: '2026-12-15' }),
    })),
    ...over,
  };
}

function mount(plugin: unknown) {
  const host = { go: vi.fn(), refresh: vi.fn() };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const pane = new ChatPane(plugin as never, host as never, root);
  return { root, pane, host, plugin };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('AI 对话 · 复盘入口与思考态', () => {
  it('欢迎页有「帮我复盘这个月」，点它带复盘模式发请求，首字前显示在读取 N 笔账', async () => {
    const deferred: { resolve?: (value: unknown) => void } = {};
    const askLedgerAi = vi.fn(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    const plugin = basePlugin({ askLedgerAi });
    const h = mount(plugin);
    await h.pane.onOpen();
    await settle();

    const chips = Array.from(h.root.querySelectorAll('.bz-chip'));
    const recapChip = chips.find((chip) => chip.textContent === '帮我复盘这个月');
    expect(recapChip).toBeTruthy();

    (recapChip as HTMLElement).click();
    await settle();

    expect(askLedgerAi).toHaveBeenCalledTimes(1);
    const call = askLedgerAi.mock.calls[0] as unknown[];
    expect(call[0]).toBe('帮我复盘这个月');
    expect(call[4]).toEqual({ recap: true });
    expect(h.root.textContent).toContain('正在读取 24 笔账');

    deferred.resolve?.({
      answer: '## 结构\n测试回答',
      summary: summarizeEntries(entries, { now: '2026-12-15' }),
    });
    await settle();
  });

  it('手动输入普通问题不带复盘模式，同样先显示在读取 N 笔账', async () => {
    const deferred: { resolve?: (value: unknown) => void } = {};
    const askLedgerAi = vi.fn(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    const plugin = basePlugin({ askLedgerAi });
    const h = mount(plugin);
    await h.pane.onOpen();
    await settle();

    const input = h.root.querySelector('textarea');
    expect(input).toBeTruthy();
    if (input) {
      input.value = '这个月花了多少';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const sendBtn = Array.from(h.root.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('发送'),
    );
    sendBtn?.click();
    await settle();

    expect(askLedgerAi).toHaveBeenCalledTimes(1);
    const call = askLedgerAi.mock.calls[0] as unknown[];
    expect(call[0]).toBe('这个月花了多少');
    expect(call[4]).toBeUndefined();
    expect(h.root.textContent).toContain('正在读取 24 笔账');

    deferred.resolve?.({
      answer: '这个月花了 360 元。',
      summary: summarizeEntries(entries, { now: '2026-12-15' }),
    });
    await settle();
  });

  it('头部显示「N 笔 · 净支出 · 本地计算完成」；回答里的 plan 块画成本地卡片', async () => {
    const repeated = entries.map((item, index) => ({
      ...item,
      date: `2026-12-${String((index % 14) + 1).padStart(2, '0')}`,
      merchant: '美团外卖',
      merchantKey: '美团外卖',
    }));
    const plan = buildSpendPlan(repeated, { now: '2026-12-16' });
    const answer = [
      '## 可做的事',
      '先看外卖。',
      '```plan',
      '{"kind":"total"}',
      '```',
      '```plan',
      '{"kind":"priority","id":"merchant:美团外卖"}',
      '```',
    ].join('\n');
    const plugin = basePlugin({
      repo: { listEntries: vi.fn(async () => repeated) },
      askLedgerAi: vi.fn(async () => ({
        answer,
        summary: summarizeEntries(repeated, { now: '2026-12-16' }),
        plan,
      })),
    });
    const h = mount(plugin);
    await h.pane.onOpen();
    await settle();

    const meta = h.root.querySelector('.bz-chat-meta');
    expect(meta?.textContent).toContain('24 笔');
    expect(meta?.textContent).toContain('本地计算完成');

    const recapChip = Array.from(h.root.querySelectorAll('.bz-chip')).find(
      (chip) => chip.textContent === '帮我复盘这个月',
    );
    (recapChip as HTMLElement | undefined)?.click();
    await settle();

    expect(h.root.querySelector('.bz-plan-card.is-total')).toBeTruthy();
    expect(h.root.querySelector('.bz-plan-card.is-priority')).toBeTruthy();
    expect(h.root.textContent).toContain('可优化空间');
    expect(h.root.textContent).toContain('优先级 01');
  });
});
