// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  setIcon: vi.fn(),
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

import { combobox } from '../src/ui/kit';

const options = [
  { value: 'food', label: '餐饮', group: '支出', icon: 'utensils' },
  { value: 'coffee', label: '咖啡', group: '支出', depth: 1, avatar: '星巴克' },
  { value: 'salary', label: '工资', group: '收入', hint: '每月' },
];

function setup(over: Record<string, unknown> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const onChange = vi.fn();
  const c = combobox(host, { options, value: 'food', onChange, ...over } as never);
  return { host, c, onChange };
}

const items = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLButtonElement>('.bz-combo-item'));

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('combobox 输入联想下拉', () => {
  it('初始显示选中项；点开列全部，带分组/层级头像/提示', () => {
    const h = setup();
    expect(h.c.input.value).toBe('餐饮');
    h.c.input.click();
    expect(h.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(false);
    expect(h.host.querySelectorAll('.bz-combo-group')).toHaveLength(2);
    expect(items(h.host)).toHaveLength(3);
    expect(items(h.host)[1]!.classList.contains('is-sub')).toBe(true);
    expect(items(h.host)[1]!.querySelector('.bz-combo-av')?.textContent).toBeTruthy();
    expect(items(h.host)[2]!.querySelector('.bz-combo-hint')?.textContent).toBe('每月');
  });

  it('输入过滤；无结果给空态；自定义项可 mousedown 新建', () => {
    const h = setup({ allowCustom: true, value: '' });
    h.c.input.value = '咖';
    h.c.input.dispatchEvent(new Event('input'));
    expect(items(h.host).map((b) => b.textContent)).toEqual([expect.stringContaining('咖啡')]);

    h.c.input.value = '新分类';
    h.c.input.dispatchEvent(new Event('input'));
    expect(h.host.querySelector('.bz-combo-empty')).toBeTruthy();
    const custom = h.host.querySelector<HTMLButtonElement>('.bz-combo-custom')!;
    expect(custom.textContent).toContain('新分类');
    custom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(h.onChange).toHaveBeenCalledWith('新分类');
    expect(h.c.getValue()).toBe('新分类');
  });

  it('点选项回填并回调；自定义模式下 getValue 返回输入值', () => {
    const h = setup();
    h.c.input.click();
    items(h.host)[2]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(h.c.input.value).toBe('工资');
    expect(h.onChange).toHaveBeenCalledWith('salary');
    expect(h.c.getValue()).toBe('salary');

    const custom = setup({ allowCustom: true, value: '' });
    custom.c.input.value = ' 手写 ';
    expect(custom.c.getValue()).toBe('手写');
  });

  it('方向键移动高亮、Enter 选中；无高亮 Enter 在自定义模式提交输入', () => {
    const h = setup();
    h.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    // 第一次只负责展开，不挪高亮
    expect(h.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(false);
    h.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(items(h.host)[0]!.classList.contains('is-active')).toBe(true);
    h.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(items(h.host)[1]!.classList.contains('is-active')).toBe(true);
    h.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(items(h.host)[0]!.classList.contains('is-active')).toBe(true);
    h.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(h.c.input.value).toBe('餐饮');

    const custom = setup({ allowCustom: true, value: '' });
    custom.c.input.value = '新店';
    custom.c.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(custom.onChange).toHaveBeenCalledWith('新店');
  });

  it('Esc 只收下拉；失焦 120ms 后收；setOptions/setValue/focus 同步', async () => {
    const h = setup();
    h.c.input.click();
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const stop = vi.spyOn(esc, 'stopPropagation');
    h.c.input.dispatchEvent(esc);
    expect(stop).toHaveBeenCalled();
    expect(h.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(true);

    h.c.input.click();
    h.c.input.focus();
    h.c.input.blur();
    await new Promise((r) => setTimeout(r, 150));
    expect(h.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(true);

    h.c.setOptions([{ value: 'x', label: '新选项' }]);
    h.c.setValue('x');
    expect(h.c.input.value).toBe('新选项');
    h.c.focus();
    expect(document.activeElement).toBe(h.c.input);
  });

  it('全局只开一个：打开第二个会先关第一个', () => {
    const a = setup();
    const b = setup();
    a.c.input.click();
    expect(a.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(false);
    b.c.input.click();
    expect(a.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(true);
    expect(b.host.querySelector('.bz-combo-menu')?.classList.contains('bz-hidden')).toBe(false);
  });
});
