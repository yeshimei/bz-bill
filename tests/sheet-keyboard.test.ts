// @vitest-environment jsdom
import './helpers/dom-setup';

import { describe, expect, it, vi } from 'vitest';

import { bindSheetKeyboardAvoidance, type Cleanup } from '../src/ui/sheet-keyboard';

/* ============================================================
 * 底部抽屉弹窗键盘避让共享挂载。
 *
 * jsdom 没有真实布局：getBoundingClientRect 按用例钉死，只验证挂载 /
 * 重排 / 解绑这套行为，不测真实渲染。
 * ============================================================ */

function stubRect(el: HTMLElement, rect: { top: number; bottom: number }): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
}

function harness(): {
  content: HTMLElement;
  container: HTMLElement;
  input: HTMLInputElement;
  cleanup: Cleanup;
} {
  const content = document.createElement('div');
  const container = document.createElement('div');
  const input = document.createElement('input');
  container.appendChild(input);
  content.appendChild(container);
  document.body.appendChild(content);

  stubRect(container, { top: 100, bottom: 500 });
  // 输入框下沿 520，超出可视下沿 488（500 - 12）→ 增量 32
  stubRect(input, { top: 480, bottom: 520 });

  const cleanup = bindSheetKeyboardAvoidance({ content, container });
  return { content, container, input, cleanup };
}

describe('bindSheetKeyboardAvoidance 键盘避让挂载', () => {
  it('聚焦被下边界挡住的输入框时，滚动容器把它滚进可视区', () => {
    const { container, input, cleanup } = harness();
    input.focus();
    input.dispatchEvent(new FocusEvent('focusin'));

    expect(container.scrollTop).toBe(32);
    cleanup();
  });

  it('键盘弹出 / 收起触发视口变化后，再把当前聚焦元素滚进可视区', () => {
    const { container, input, cleanup } = harness();
    input.focus();
    container.scrollTop = 0;

    window.dispatchEvent(new Event('resize'));

    expect(container.scrollTop).toBe(32);
    cleanup();
  });

  it('解绑后 focusin 不再改动滚动位置', () => {
    const { container, input, cleanup } = harness();
    cleanup();
    container.scrollTop = 0;

    input.dispatchEvent(new FocusEvent('focusin'));

    expect(container.scrollTop).toBe(0);
  });

  it('聚焦元素不在弹窗内容内时不滚动容器', () => {
    const { container, cleanup } = harness();
    document.body.focus();
    container.scrollTop = 0;

    window.dispatchEvent(new Event('resize'));

    expect(container.scrollTop).toBe(0);
    cleanup();
  });
});
