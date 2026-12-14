// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const notices: string[] = [];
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
      const fn = (this as unknown as { onClose?: () => void }).onClose;
      if (fn) fn.call(this);
    }
  },
  Notice: class {
    constructor(message: string) {
      notices.push(message);
    }
  },
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

import type { Account } from '../src/core/model/types';
import { AccountBalanceModal } from '../src/ui/account-balance-modal';

function account(over: Partial<Account> = {}): Account {
  return {
    id: 'a1',
    name: '招行储蓄卡',
    kind: 'debit',
    currency: 'CNY',
    archived: false,
    ...over,
  };
}

beforeEach(() => {
  document.body.innerHTML = '';
  notices.length = 0;
});

describe('AccountBalanceModal 账户对账', () => {
  it('金额非法与日期非法分别报错，不写仓库', async () => {
    const putAccount = vi.fn(async () => undefined);
    const modal = new AccountBalanceModal({} as never, { repo: { putAccount } } as never, account(), vi.fn());
    modal.open();

    const amount = modal.contentEl.querySelectorAll<HTMLInputElement>('input')[1]!;
    const date = modal.contentEl.querySelectorAll<HTMLInputElement>('input')[0]!;
    const save = () => modal.contentEl.querySelector<HTMLButtonElement>('.bz-entry-btns .bz-btn-accent')!;

    amount.value = 'abc';
    save().click();
    expect(modal.contentEl.querySelector('.bz-form-error')?.textContent).toContain('余额');
    expect(putAccount).not.toHaveBeenCalled();

    amount.value = '123.45';
    date.value = '2026/12/14';
    save().click();
    expect(modal.contentEl.querySelector('.bz-form-error')?.textContent).toContain('日期');
    expect(putAccount).not.toHaveBeenCalled();
  });

  it('合法输入写入期初余额并回调刷新', async () => {
    const putAccount = vi.fn(async () => undefined);
    const onSaved = vi.fn();
    const modal = new AccountBalanceModal(
      {} as never,
      { repo: { putAccount } } as never,
      account({ openingBalanceCents: 1000, balanceAsOf: '2026-12-01' }),
      onSaved,
    );
    modal.open();

    const amount = modal.contentEl.querySelectorAll<HTMLInputElement>('input')[1]!;
    const date = modal.contentEl.querySelectorAll<HTMLInputElement>('input')[0]!;
    amount.value = '2,345.67';
    date.value = '2026-12-14';
    modal.contentEl.querySelector<HTMLButtonElement>('.bz-entry-btns .bz-btn-accent')!.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(putAccount).toHaveBeenCalledWith(
      expect.objectContaining({ openingBalanceCents: 234567, balanceAsOf: '2026-12-14' }),
    );
    expect(onSaved).toHaveBeenCalledOnce();
    expect(notices.length).toBe(1);
  });

  it('写仓库失败时把错误显示在表单里，按钮恢复可点', async () => {
    const putAccount = vi.fn(async () => {
      throw new Error('磁盘已满');
    });
    const modal = new AccountBalanceModal({} as never, { repo: { putAccount } } as never, account(), vi.fn());
    modal.open();
    modal.contentEl.querySelectorAll<HTMLInputElement>('input')[1]!.value = '10';
    const save = modal.contentEl.querySelector<HTMLButtonElement>('.bz-entry-btns .bz-btn-accent')!;
    save.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(modal.contentEl.querySelector('.bz-form-error')?.textContent).toBe('磁盘已满');
    expect(save.disabled).toBe(false);
  });
});
