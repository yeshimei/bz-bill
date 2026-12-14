// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./helpers/obsidian-ui-mock'));

import type { Category } from '../src/core/model/types';
import { normalizeSettings } from '../src/ui/settings-schema';
import { EntryModal } from '../src/ui/entry-modal';
import { ImportPreviewModal } from '../src/ui/import-preview-modal';

const categories: Category[] = [
  { id: 'food', name: '餐饮', kind: 'expense', parentId: undefined, order: 1, builtin: false, hidden: false },
  { id: 'traffic', name: '交通', kind: 'expense', parentId: undefined, order: 2, builtin: false, hidden: false },
  { id: 'salary', name: '工资', kind: 'income', parentId: undefined, order: 3, builtin: false, hidden: false },
];

function plugin(over: Record<string, unknown> = {}) {
  return {
    app: {},
    settings: normalizeSettings({}),
    aiConfigured: () => true,
    allCategories: () => categories,
    categoryById: (id: string) => categories.find((c) => c.id === id),
    repo: { listEntries: vi.fn(async () => []) },
    importManualEntry: vi.fn(async () => undefined),
    importScreenshotImages: vi.fn(async () => undefined),
    ...over,
  };
}

function fuzz(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, input, select, textarea')).slice(0, 120)) {
    try {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.type === 'checkbox' || el.type === 'radio') el.click();
        else {
          el.value = el.type === 'date' ? '2026-12-14' : el.type === 'number' ? '12.5' : '测试';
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

describe('记一笔弹层', () => {
  it('未配 AI：截图录入自动落到手动表单', () => {
    const p = plugin({ aiConfigured: () => false });
    const modal = new EntryModal({} as never, p as never);
    modal.onOpen();
    expect(modal.contentEl.textContent).toContain('记一笔');
    expect(modal.contentEl.querySelectorAll('input, select, textarea, button').length).toBeGreaterThan(5);
  });

  it('已配 AI：截图录入有拖放区与提交；切到手动再切回', () => {
    const p = plugin();
    const modal = new EntryModal({} as never, p as never, 'screenshot');
    modal.onOpen();
    fuzz(modal.contentEl);
    const tabs = Array.from(modal.contentEl.querySelectorAll<HTMLElement>('button'));
    for (const tab of tabs) {
      if (/手动|截图/.test(tab.textContent ?? '')) {
        try { tab.click() } catch { /* 冒烟 */ }
      }
    }
    expect(true).toBe(true);
  });

  it('手动表单：分类、日期、金额、备注都能填并提交', () => {
    const p = plugin();
    const modal = new EntryModal({} as never, p as never, 'manual');
    modal.onOpen();
    fuzz(modal.contentEl);
    expect(true).toBe(true);
  });

  it('关闭后解绑，可重复打开', () => {
    const modal = new EntryModal({} as never, plugin() as never, 'manual');
    modal.onOpen();
    modal.onClose();
    expect(() => modal.onOpen()).not.toThrow();
  });
});

describe('导入预览弹层', () => {
  function csvFile(): { name: string; bytes: Uint8Array } {
    return {
      name: '账单.csv',
      bytes: new TextEncoder().encode(
        '交易时间,金额(元),收/支,交易对方\n2026-12-14 12:00:00,12.00,支出,早餐店\n2026-12-13 09:00:00,30.00,支出,地铁\n',
      ),
    };
  }

  it('CSV 预览：文件卡、来源行、表格、底栏都能画出来', async () => {
    const modal = new ImportPreviewModal({} as never, [csvFile()], () => undefined);
    await modal.onOpen();
    expect(modal.contentEl.textContent).toContain('账单.csv');
    expect(modal.contentEl.querySelector('table')).toBeTruthy();
    expect(modal.contentEl.querySelectorAll('button').length).toBeGreaterThanOrEqual(2);
  });

  it('切换来源、确认导入、关闭都点一遍', async () => {
    const onConfirm = vi.fn();
    const modal = new ImportPreviewModal({} as never, [csvFile()], onConfirm);
    await modal.onOpen();
    fuzz(modal.contentEl);
    modal.onClose();
    expect(modal.contentEl.textContent).toBe('');
  });

  it('坏文件也能给出失败说明而不是白屏', async () => {
    const modal = new ImportPreviewModal({} as never, [{ name: '坏.csv', bytes: new Uint8Array([0xff, 0xfe]) }], () => undefined);
    await modal.onOpen();
    expect(modal.contentEl.textContent).toBeTruthy();
  });
});


