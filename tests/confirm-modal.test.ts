// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  Modal: class {
    app: unknown;
    modalEl = document.createElement('div');
    contentEl = document.createElement('div');
    handlers: Array<(e: KeyboardEvent) => unknown> = [];
    scope = {
      register: (_mods: unknown, key: string, fn: (e: KeyboardEvent) => unknown) => {
        if (key === 'Enter') this.handlers.push(fn);
        return {};
      },
    };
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

import { ConfirmModal } from '../src/ui/confirm-modal';

const base = {
  title: '删除这条账？',
  body: '删除后无法恢复',
  confirmLabel: '删除',
};

function keyEvent(): KeyboardEvent {
  return { preventDefault: vi.fn() } as unknown as KeyboardEvent;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('ConfirmModal 二次确认', () => {
  it('取消返回 false，确认返回 true，关闭后清空内容', async () => {
    const cancel = new ConfirmModal({} as never, base);
    cancel.open();
    cancel.contentEl.querySelector<HTMLButtonElement>('.bz-confirm-cancel')!.click();
    await expect(cancel.result).resolves.toBe(false);
    expect(cancel.contentEl.childElementCount).toBe(0);

    const ok = new ConfirmModal({} as never, base);
    ok.open();
    ok.contentEl.querySelector<HTMLButtonElement>('.bz-confirm-ok')!.click();
    await expect(ok.result).resolves.toBe(true);
  });

  it('危险操作带警示样式；点遮罩直接关按取消处理', async () => {
    const modal = new ConfirmModal({} as never, { ...base, danger: true });
    modal.open();
    expect(modal.modalEl.classList.contains('bz-confirm-modal')).toBe(true);
    expect(modal.contentEl.querySelector('.bz-confirm-icon.is-danger')).toBeTruthy();
    modal.close();
    await expect(modal.result).resolves.toBe(false);
  });

  it('requireText 必须逐字输入，输入正确才点亮确认', async () => {
    const modal = new ConfirmModal({} as never, { ...base, requireText: 'bz bill' });
    modal.open();
    const input = modal.contentEl.querySelector<HTMLInputElement>('.bz-confirm-input')!;
    const ok = modal.contentEl.querySelector<HTMLButtonElement>('.bz-confirm-ok')!;

    expect(ok.disabled).toBe(true);
    input.value = 'bz';
    input.dispatchEvent(new Event('input'));
    expect(ok.disabled).toBe(true);

    input.value = ' bz bill ';
    input.dispatchEvent(new Event('input'));
    expect(ok.disabled).toBe(false);

    ok.click();
    await expect(modal.result).resolves.toBe(true);
  });

  it('Enter 在无 requireText 时等于取消；有 requireText 时输对才确认', async () => {
    const plain = new ConfirmModal({} as never, base);
    plain.open();
    const handler = (plain as unknown as { handlers: Array<(e: KeyboardEvent) => unknown> }).handlers[0]!;
    handler(keyEvent());
    await expect(plain.result).resolves.toBe(false);

    const typed = new ConfirmModal({} as never, { ...base, requireText: 'bz bill' });
    typed.open();
    const input = typed.contentEl.querySelector<HTMLInputElement>('.bz-confirm-input')!;
    const handlers = (typed as unknown as { handlers: Array<(e: KeyboardEvent) => unknown> }).handlers;
    handlers[0]!(keyEvent());
    await expect(typed.result).resolves.toBe(false);

    const again = new ConfirmModal({} as never, { ...base, requireText: 'bz bill' });
    again.open();
    const againInput = again.contentEl.querySelector<HTMLInputElement>('.bz-confirm-input')!;
    againInput.value = 'bz bill';
    againInput.dispatchEvent(new Event('input'));
    (again as unknown as { handlers: Array<(e: KeyboardEvent) => unknown> }).handlers[0]!(keyEvent());
    await expect(again.result).resolves.toBe(true);
    expect(input.value).toBe('');
  });
});