// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const patronsState = {
  list: [] as Array<{ name: string; date: string; amount?: number; message?: string }>,
  status: 'ready' as 'loading' | 'ready' | 'failed',
};
let onChange: (() => void) | null = null;

vi.mock('obsidian', () => ({
  Modal: class {
    app: unknown;
    modalEl = document.createElement('div');
    contentEl = document.createElement('div');
    constructor(app: unknown) {
      this.app = app;
    }
    open(): void {
      (this as unknown as { onOpen: () => void }).onOpen();
    }
    close(): void {
      (this as unknown as { onClose: () => void }).onClose();
    }
  },
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

vi.mock('../src/data/patrons', () => ({
  currentPatrons: () => patronsState.list,
  patronsStatus: () => patronsState.status,
  onPatronsChange: (fn: () => void) => {
    onChange = fn;
    return () => { onChange = null; };
  },
  refreshPatrons: vi.fn(async (opts?: { force?: boolean }) => {
    if (!opts?.force) return;
    patronsState.status = 'ready';
    patronsState.list = [{ name: '张三', date: '2026-12-01', amount: 20 }];
    onChange?.();
  }),
}));

vi.mock('../src/data/links', () => ({
  REPO_URL: 'https://github.com/bz',
  purchaseUrl: () => 'https://buy.example',
  formatRewardDate: (d: string) => d.slice(0, 7),
  openExternalUrl: vi.fn(),
}));

vi.mock('../src/ui/modal-registry', () => ({
  trackModal: () => vi.fn(),
}));

vi.mock('../src/ui/native-close', () => ({
  hideNativeClose: () => vi.fn(),
}));

import { SupportModal } from '../src/ui/support-modal';
import { openExternalUrl } from '../src/data/links';
import { refreshPatrons } from '../src/data/patrons';

beforeEach(() => {
  document.body.innerHTML = '';
  patronsState.list = [];
  patronsState.status = 'ready';
  onChange = null;
  vi.clearAllMocks();
});

describe('SupportModal 支持作者', () => {
  it('打开后渲染页头/出口/名单，右上角不再有关闭钮，完成按钮能关', () => {
    const modal = new SupportModal({} as never);
    modal.open();

    expect(modal.modalEl.classList.contains('bz-rw-modal')).toBe(true);
    expect(modal.modalEl.classList.contains('bz-sp-skin')).toBe(true);
    expect(modal.contentEl.querySelector('.bz-rw-head')).toBeTruthy();
    expect(modal.contentEl.querySelector('.bz-rw-foot')).toBeTruthy();
    expect(modal.contentEl.querySelector('.bz-rw-close')).toBeNull();

    const links = modal.contentEl.querySelectorAll<HTMLButtonElement>('.bz-rw-sponsor-link');
    links[0]!.click();
    expect(openExternalUrl).toHaveBeenCalled();
    links[1]!.click();
    expect(openExternalUrl).toHaveBeenCalledTimes(2);

    modal.contentEl.querySelector<HTMLButtonElement>('.bz-rw-done')!.click();
    expect(modal.contentEl.childElementCount).toBe(0);
  });

  it('加载中与失败态给出对应文案，失败可重试', async () => {
    patronFailOnce();
    const modal = new SupportModal({} as never);
    modal.open();

    const retry = modal.contentEl.querySelector<HTMLButtonElement>('[data-role="rwretry"]');
    expect(retry).toBeTruthy();
    retry!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshPatrons).toHaveBeenCalledWith({ force: true });
    expect(modal.contentEl.querySelector('.bz-rw-list-scroll')?.textContent).toContain('张三');
  });

  it('订阅回调刷新名单与人数，关闭时退订', () => {
    const modal = new SupportModal({} as never);
    modal.open();
    expect(onChange).toBeTypeOf('function');

    patronsState.list = [
      { name: '李四', date: '2026-11-01' },
      { name: '王五', date: '2026-11-02', message: '加油' },
    ];
    onChange!();
    expect(modal.contentEl.querySelector('.bz-rw-list-count')?.textContent).toBe('2');
    expect(modal.contentEl.querySelector('.bz-rw-names')?.textContent).toContain('李四');
    expect(modal.contentEl.querySelector('.bz-rw-msg')?.textContent).toBe('加油');

    modal.close();
    expect(onChange).toBeNull();
  });
});

function patronFailOnce(): void {
  patronsState.status = 'failed';
  patronsState.list = [];
}