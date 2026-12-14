import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoList } from '../src/ui/autolist';

function fakeEl(rect = { top: 0, bottom: 0, width: 0, height: 0 }) {
  const classes = new Set<string>();
  return {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    style: { removeProperty: vi.fn() },
    textContent: '',
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    getBoundingClientRect: () => ({ ...rect, left: 0, right: 0 }),
  };
}

const g = globalThis as unknown as Record<string, unknown>;

let rafQueue: Array<() => void>;
let cancelled: number[];

beforeEach(() => {
  rafQueue = [];
  cancelled = [];
  g.window = {
    innerHeight: 800,
    requestAnimationFrame: (fn: () => void) => {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame: (id: number) => {
      cancelled.push(id);
    },
  };
});

afterEach(() => {
  delete g.window;
  delete g.IntersectionObserver;
});

function flushRaf(): void {
  const pending = rafQueue;
  rafQueue = [];
  for (const fn of pending) fn();
}

describe('AutoList', () => {
  it('按批追加、推进进度，到最后一批收尾', () => {
    const sentinel = fakeEl();
    const render = vi.fn();
    const progress = vi.fn();
    const list = new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: sentinel as unknown as HTMLElement,
      items: [1, 2, 3, 4, 5],
      start: 0,
      batch: 2,
      root: null,
      render,
      onProgress: progress,
      loadingText: '加载中',
      doneText: '到底了',
    });
    expect(list.count).toBe(0);
    expect(sentinel.classList.contains('bz-auto-sentinel')).toBe(true);
    expect(sentinel.attrs['aria-hidden']).toBe('true');
    expect(sentinel.textContent).toBe('加载中');

    list.loadMore();
    expect(render).toHaveBeenLastCalledWith([1, 2], 0);
    expect(progress).toHaveBeenLastCalledWith(2, 5);

    list.loadMore();
    expect(render).toHaveBeenLastCalledWith([3, 4], 2);
    expect(progress).toHaveBeenLastCalledWith(4, 5);

    list.loadMore();
    expect(render).toHaveBeenLastCalledWith([5], 4);
    expect(list.count).toBe(5);
    expect(sentinel.classList.contains('is-done')).toBe(true);
    expect(sentinel.textContent).toBe('到底了');
  });

  it('start 被夹取，已到末尾时构造即收尾', () => {
    const sentinel = fakeEl();
    const list = new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: sentinel as unknown as HTMLElement,
      items: [1, 2],
      start: 99,
      batch: 1,
      root: null,
      render: vi.fn(),
    });
    expect(list.count).toBe(2);
    expect(sentinel.classList.contains('is-done')).toBe(true);
  });

  it('render 抛错时打日志并收尾，不把异常抛给视图', () => {
    const sentinel = fakeEl();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const list = new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: sentinel as unknown as HTMLElement,
      items: [1, 2, 3],
      start: 0,
      batch: 1,
      root: null,
      render: () => {
        throw new Error('bad row');
      },
    });
    expect(() => list.loadMore()).not.toThrow();
    expect(error).toHaveBeenCalled();
    expect(sentinel.classList.contains('is-done')).toBe(true);
    error.mockRestore();
  });

  it('reset 换数据后重新开批，并清掉收尾态', () => {
    const sentinel = fakeEl();
    const render = vi.fn();
    const list = new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: sentinel as unknown as HTMLElement,
      items: [1, 2],
      start: 2,
      batch: 2,
      root: null,
      render,
      loadingText: '加载中',
      doneText: '到底了',
    });
    expect(sentinel.classList.contains('is-done')).toBe(true);

    list.reset([1, 2, 3, 4, 5], 1);
    expect(list.count).toBe(1);
    expect(sentinel.classList.contains('is-done')).toBe(false);
    expect(sentinel.style.removeProperty).toHaveBeenCalledWith('display');
    expect(sentinel.textContent).toBe('加载中');

    list.loadMore();
    expect(render).toHaveBeenLastCalledWith([2, 3], 1);
  });

  it('destroy 后不再加载，并取消待执行的帧', () => {
    const render = vi.fn();
    const list = new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: fakeEl() as unknown as HTMLElement,
      items: [1, 2, 3],
      start: 0,
      batch: 1,
      root: null,
      render,
    });
    expect(rafQueue.length).toBe(1);
    list.destroy();
    expect(cancelled.length).toBe(1);
    list.loadMore();
    expect(render).not.toHaveBeenCalled();
  });

  it('哨兵全零矩形时不自动加载（容器隐藏）', () => {
    const render = vi.fn();
    new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: fakeEl() as unknown as HTMLElement,
      items: [1, 2, 3],
      start: 0,
      batch: 1,
      root: null,
      render,
    });
    flushRaf();
    expect(render).not.toHaveBeenCalled();
  });

  it('哨兵进入视口时自动追加一批', () => {
    const render = vi.fn();
    new AutoList({
      host: fakeEl() as unknown as HTMLElement,
      sentinel: fakeEl({ top: 700, bottom: 710, width: 10, height: 10 }) as unknown as HTMLElement,
      items: [1, 2, 3, 4],
      start: 0,
      batch: 2,
      root: null,
      render,
    });
    flushRaf();
    expect(render).toHaveBeenCalledWith([1, 2], 0);
  });
});