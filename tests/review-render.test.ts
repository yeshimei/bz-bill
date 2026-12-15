// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  setIcon: vi.fn(),
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

import { renderReview, type ReviewHandlers, type ReviewRenderContext } from '../src/ui/review-render';
import { lineModel } from '../src/ui/review-model';
import type { Decision, Rule, Txn } from '../src/core/model/types';

function context(over: Partial<ReviewRenderContext> = {}): ReviewRenderContext {
  return {
    sub: '微信 · 12 月 · 3 笔',
    counts: {
      yellow: 2,
      orange: 1,
      green: 0,
      red: 0,
      redTotal: 0,
      groups: { yellow: 2, orange: 1, green: 0, red: 0 } as never,
    },
    pane: 'yellow',
    query: '',
    groups: [],
    lineOf: () => null,
    conflictOf: () => null,
    candidatesOf: () => [],
    similarityOf: () => 0,
    shownOf: () => 0,
    transferPlanOf: () => ({}) as never,
    categories: [],
    hitIds: null,
    search: null,
    aiHint: null,
    aiRunning: null,
    total: 3,
    done: 1,
    ready: false,
    allClear: false,
    failedRows: 0,
    changes: 0,
    nothingToAdd: false,
    duplicateCount: 0,
    ...over,
  };
}

function handlerSpy() {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const handlers = new Proxy({}, {
    get: (_target, key: string) => (...args: unknown[]) => {
      calls.push({ name: key, args });
    },
  }) as unknown as ReviewHandlers;
  return { handlers, calls };
}

function render(over: Partial<ReviewRenderContext> = {}) {
  const root = document.createElement('div');
  const { handlers, calls } = handlerSpy();
  renderReview(root, context(over), handlers);
  return { root, calls };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('审核页渲染', () => {
  it('空档：页头、三档标签、空态、锁定提交按钮', () => {
    const { root } = render();
    expect(root.querySelector('.bz-rv')).toBeTruthy();
    expect(root.querySelectorAll('.bz-rv-tab')).toHaveLength(3);
    expect(root.querySelector('.bz-rv-empty')).toBeTruthy();
    expect(root.querySelector('.bz-rv-submit')?.classList.contains('is-locked')).toBe(true);
    expect(root.querySelector('.bz-rv-bottom-text')?.textContent).toBeTruthy();
    expect(root.querySelector('.bz-rv-pane-meta')?.textContent).toBe('微信 · 12 月 · 3 笔');
  });

  it('搜索输入回调 onQuery；拼字期间不回调', () => {
    const { root, calls } = render();
    const input = root.querySelector<HTMLInputElement>('.bz-rv-search input')!;
    input.value = '咖啡';
    input.dispatchEvent(new Event('input'));
    expect(calls.find((c) => c.name === 'onQuery')?.args).toEqual(['咖啡']);

    calls.length = 0;
    input.dispatchEvent(new Event('compositionstart'));
    input.dispatchEvent(new Event('input'));
    expect(calls.find((c) => c.name === 'onQuery')).toBeUndefined();
    input.dispatchEvent(new Event('compositionend'));
    expect(calls.find((c) => c.name === 'onQuery')).toBeTruthy();
  });

  it('有关键词显示清除按钮；标签、提交、菜单都能回调', () => {
    const { root, calls } = render({ query: '咖啡', search: { total: 2, inPane: 1 } });
    expect(root.querySelector('.bz-rv-result')?.textContent).toBeTruthy();

    root.querySelector<HTMLButtonElement>('.bz-rv-search-clear')!.click();
    expect(calls.find((c) => c.name === 'onClearSearch')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('.bz-rv-tab')!.click();
    expect(calls.find((c) => c.name === 'onPane')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('.bz-rv-submit')!.click();
    expect(calls.find((c) => c.name === 'onSubmit')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('.bz-rv-menu-btn')?.click();
    // 菜单按钮不是所有档都有；有就应回调 onMenu
    if (root.querySelector('.bz-rv-menu-btn')) {
      expect(calls.find((c) => c.name === 'onMenu')).toBeTruthy();
    }
  });

  it('ready 时提交不再锁；allClear 给标签高亮；red 档用红总数', () => {
    const { root } = render({ ready: true, allClear: true, pane: 'red', counts: {
      yellow: 0, orange: 0, green: 0, red: 1, redTotal: 2,
      groups: { yellow: 0, orange: 0, green: 0, red: 1 } as never,
    } });
    expect(root.querySelector('.bz-rv-submit')?.classList.contains('is-locked')).toBe(false);
    expect(root.querySelector('.bz-rv-tabs')?.classList.contains('is-all-clear')).toBe(true);
    expect(root.querySelector('.bz-rv-pane-head')?.textContent).toContain('1');
  });

  it('nothingToAdd 的空档文案不同；搜索无结果也有单独文案', () => {
    const a = render({ pane: 'green', nothingToAdd: true, total: 0 });
    expect(a.root.querySelector('.bz-rv-empty')?.textContent).toBeTruthy();

    const b = render({ query: '不存在', search: { total: 0, inPane: 0 } });
    expect(b.root.querySelector('.bz-rv-empty')?.textContent).toContain('不存在');
  });

  it('分类被手改的行在副标题旁显示紧凑提醒；一致的行不显示', () => {
    const rules: Rule[] = []
    const txnChanged: Txn = {
      id: 't1',
      batchId: 'b1',
      occurredAt: '2026-12-14T12:00:00+08:00',
      date: '2026-12-14',
      amountCents: 1200,
      direction: 'out',
      flowType: 'expense',
      merchant: '便利店',
      merchantKey: '便利店',
      categoryId: 'cat_shopping',
      tags: [],
      sourceRef: { source: 'wechat', batchId: 'b1', rowNo: 1 },
      externalId: null,
      fingerprint: 'fp-t1',
      dedupKey: 'dk-t1',
    }
    const txnKept: Txn = { ...txnChanged, id: 't2', categoryId: 'cat_food' }
    const decision: Decision = {
      txnId: 't1',
      action: 'accept',
      confidence: 0.95,
      origin: 'rule',
      locked: false,
      state: 'pending',
    }
    const changed = lineModel({ txn: txnChanged, decision, ownerName: '便利店', categoryLabel: '购物', rules })
    const kept = lineModel({ txn: txnKept, decision, ownerName: '便利店', categoryLabel: '餐饮', rules })
    const group = {
      key: 'g1',
      name: '组',
      txnIds: ['t1'],
      count: 1,
      sums: [],
      dropCount: 0,
      keepCount: 1,
      confirmed: false,
    } as never
    const { root } = render({
      groups: [group],
      shownOf: () => 1,
      lineOf: (id) => (id === 't1' ? changed : kept),
    })

    const tags = root.querySelectorAll('.bz-rv-line-tag')
    expect(tags).toHaveLength(1)
    expect(tags[0]?.textContent).toBe('已改分类')
  });
});