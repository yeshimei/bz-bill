// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
  setIcon: vi.fn(),
  getIconIds: () => [],
}));

import type { DroppedGroup } from '../src/core/review/ignored';
import type { DroppedRecord } from '../src/core/model/types';
import { renderIgnoredList } from '../src/ui/ignored-list';

function record(over: { merchant?: string; key?: string; amount?: number; at?: string } = {}): DroppedRecord {
  return {
    txn: {
      occurredAt: over.at ?? '2026-12-01T10:30:00+08:00',
      date: '2026-12-01',
      amountCents: over.amount ?? 1200,
      direction: 'out',
      flowType: 'expense',
      merchant: over.merchant ?? '拼多多',
      merchantKey: over.key ?? over.merchant ?? '拼多多',
      tags: [],
    },
    decision: { action: 'drop', reason: 'transfer' },
  } as unknown as DroppedRecord;
}

function group(kind: DroppedGroup['kind'], records: DroppedRecord[]): DroppedGroup {
  return { kind, records } as DroppedGroup;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('已忽略列表', () => {
  it('按原因分组渲染数量与合计，整组恢复', () => {
    const restore = vi.fn();
    const box = document.createElement('div');
    renderIgnoredList(
      box,
      [group('transfer', [record({ amount: 100 }), record({ amount: 250, key: '美团' })])],
      { restore },
    );

    expect(box.querySelector('.bz-ignored-reason')?.textContent).toContain('转账');
    expect(box.querySelector('.bz-ignored-count')?.textContent).toBe('2');
    expect(box.querySelector('.bz-ignored-total')?.textContent).toBe('3.50');

    box.querySelector<HTMLButtonElement>('.bz-ignored-head .bz-btn')!.click();
    expect(restore).toHaveBeenCalledOnce();
    expect(restore.mock.calls[0]![0]).toHaveLength(2);
  });

  it('同商户多笔：可整商户恢复；点行展开明细', () => {
    const restore = vi.fn();
    const box = document.createElement('div');
    renderIgnoredList(
      box,
      [group('transfer', [
        record({ key: '拼多多', at: '2026-12-01T10:00:00+08:00' }),
        record({ key: '拼多多', at: '2026-12-02T10:00:00+08:00' }),
      ])],
      { restore },
    );

    expect(box.querySelectorAll('.bz-ignored-card')).toHaveLength(1);
    const merchantRestore = Array.from(box.querySelectorAll<HTMLButtonElement>('.bz-ignored-card-ops .bz-btn'))[0]!;
    expect(merchantRestore.textContent).toContain('2');
    merchantRestore.click();
    expect(restore).toHaveBeenCalledOnce();

    const head = box.querySelector<HTMLElement>('.bz-ignored-card-head')!;
    head.click();
    const detail = box.querySelector<HTMLElement>('.bz-ignored-detail')!;
    expect(detail.classList.contains('bz-hidden')).toBe(false);
    expect(detail.querySelectorAll('.bz-ignored-row')).toHaveLength(2);
    // 新到旧
    expect(detail.querySelectorAll('.bz-ignored-row-when')[0]?.textContent).toContain('12-02');

    detail.querySelector<HTMLButtonElement>('.bz-ignored-row .bz-btn')!.click();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(restore.mock.calls[1]![0]).toHaveLength(1);

    head.click();
    expect(detail.classList.contains('bz-hidden')).toBe(true);
  });

  it('单笔卡片直接恢复，不会因为展开逻辑吞掉点击', () => {
    const restore = vi.fn();
    const box = document.createElement('div');
    renderIgnoredList(box, [group('duplicate', [record()])], { restore });

    box.querySelector<HTMLElement>('.bz-ignored-card')!.click();
    expect(restore).toHaveBeenCalledOnce();
    expect(box.querySelectorAll('.bz-ignored-row')).toHaveLength(0);
  });

  it('超过一批的商户挂自动加载，并登记销毁函数', () => {
    const box = document.createElement('div');
    const register = vi.fn();
    const many = Array.from({ length: 51 }, (_, i) =>
      group('transfer', [record({ key: `商户${i}` })]),
    );
    // 每组只有一个商户时不会分批；把 51 个商户放进同一组
    const records = Array.from({ length: 51 }, (_, i) => record({ key: `商户${i}` }));
    renderIgnoredList(box, [group('transfer', records)], { restore: vi.fn() }, register);

    expect(box.querySelectorAll('.bz-ignored-card')).toHaveLength(50);
    expect(register).toHaveBeenCalled();
    expect(box.querySelector('.bz-auto-sentinel')).toBeTruthy();
  });
});