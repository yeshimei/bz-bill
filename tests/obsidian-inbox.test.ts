import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  TFile: class {
    path: string;
    constructor(path: string) {
      this.path = path;
    }
  },
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

import { TFile } from 'obsidian';
import { ObsidianInbox } from '../src/platform/obsidian-inbox';

type Handler = (file: unknown) => void;

function harness(opts: { files?: string[]; doneFiles?: string[] } = {}) {
  const listeners = new Map<string, Set<Handler>>();
  const stat = vi.fn(async () => ({ size: 10, mtime: 8000 }));
  const readBinary = vi.fn(async () => new Uint8Array([1, 2, 3]).buffer);
  const mkdir = vi.fn(async () => undefined);
  const rename = vi.fn(async (_from: string, _to: string) => undefined);
  const remove = vi.fn(async () => undefined);
  const exists = vi.fn(async (p: string) => p === 'inbox');
  const list = vi.fn(async (p: string) => ({
    files: p === 'inbox' ? (opts.files ?? ['inbox/a.csv', 'inbox/note.md']) : (opts.doneFiles ?? []),
    folders: [],
  }));
  const vault = {
    on: (event: string, handler: Handler) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)?.add(handler);
    },
    off: (event: string, handler: Handler) => {
      listeners.get(event)?.delete(handler);
    },
    adapter: { exists, list, stat, readBinary, mkdir, rename, remove },
  };
  const app = { vault };
  return { app, listeners, stat, readBinary, mkdir, rename, exists, list };
}

const base = {
  getInboxDir: () => 'inbox',
};

/** 运行时替身接受 path，但 obsidian 的类型声明里 TFile 构造是 0 参 */
const file = (path: string): TFile => new (TFile as unknown as new (p: string) => TFile)(path);

beforeEach(() => {
  // 插件运行在 Obsidian 的浏览器环境里，node 测试补一个 window 壳
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ObsidianInbox 生命周期', () => {
  it('start 只注册一次，stop 注销监听并清定时器', async () => {
    vi.useFakeTimers();
    const h = harness();
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile: vi.fn() });
    inbox.start();
    inbox.start();
    expect(h.listeners.get('create')?.size).toBe(1);
    expect(h.listeners.get('modify')?.size).toBe(1);
    expect(h.listeners.get('delete')?.size).toBe(1);

    inbox.stop();
    expect(h.listeners.get('create')?.size).toBe(0);
    expect(h.listeners.get('modify')?.size).toBe(0);
    expect(h.listeners.get('delete')?.size).toBe(0);

    inbox.stop();
    await vi.runOnlyPendingTimersAsync();
  });

  it('scan：目录不存在返回 0，只给候选文件排队', async () => {
    vi.useFakeTimers();
    const h = harness();
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile: vi.fn() });
    await expect(inbox.scan()).resolves.toBe(1);

    h.exists.mockResolvedValueOnce(false);
    await expect(inbox.scan()).resolves.toBe(0);

    h.list.mockRejectedValueOnce(new Error('boom'));
    await expect(inbox.scan()).resolves.toBe(0);
  });
});

describe('ObsidianInbox 事件与导入', () => {
  it('非 TFile 与非候选文件直接忽略', async () => {
    vi.useFakeTimers();
    const h = harness();
    const onFile = vi.fn();
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile });
    inbox.start();

    h.listeners.get('create')?.forEach((fn) => fn({ path: 'inbox/a.csv' }));
    h.listeners.get('create')?.forEach((fn) => fn(file('inbox/a.csv')));
    h.listeners.get('create')?.forEach((fn) => fn(file('inbox/note.md')));

    await vi.advanceTimersByTimeAsync(1000);
    expect(onFile).toHaveBeenCalledOnce();
  });

  it('文件稳定后读取、导入并移入已导入（同名加序号）', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const h = harness({ doneFiles: ['inbox/已导入/a.csv'] });
    const onFile = vi.fn(async () => undefined);
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile });
    inbox.start();

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(700);

    expect(onFile).toHaveBeenCalledWith('inbox/a.csv', 'a.csv', new Uint8Array([1, 2, 3]));
    expect(h.mkdir).toHaveBeenCalledWith('inbox/已导入');
    expect(h.rename).toHaveBeenCalled();
    const target = h.rename.mock.calls[0]?.[1] as string;
    expect(target).toContain('inbox/已导入/');
    expect(target).not.toBe('inbox/已导入/a.csv');
  });

  it('读取失败与导入失败都走 onError', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const h1 = harness();
    const onError1 = vi.fn();
    h1.readBinary.mockRejectedValueOnce(new Error('read fail'));
    const i1 = new ObsidianInbox({ ...base, app: h1.app as never, onFile: vi.fn(), onError: onError1 });
    i1.start();
    await vi.advanceTimersByTimeAsync(700);
    expect(onError1).toHaveBeenCalled();

    const h2 = harness();
    const onError2 = vi.fn();
    const i2 = new ObsidianInbox({
      ...base,
      app: h2.app as never,
      onFile: async () => {
        throw new Error('bad csv');
      },
      onError: onError2,
    });
    i2.start();
    await vi.advanceTimersByTimeAsync(700);
    expect(onError2).toHaveBeenCalled();
  });

  it('长时间不稳定达到上限后放弃并提示', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const h = harness();
    let n = 0;
    h.stat.mockImplementation(async () => ({ size: 10, mtime: 8000 + n++ }));
    const onError = vi.fn();
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile: vi.fn(), onError });
    inbox.start();
    await vi.advanceTimersByTimeAsync(700 * 30);
    expect(onError).toHaveBeenCalled();
    expect(h.readBinary).not.toHaveBeenCalled();
  });

  it('delete 事件取消已排队文件，不再导入', async () => {
    vi.useFakeTimers();
    const h = harness({ files: [] });
    const onFile = vi.fn();
    const inbox = new ObsidianInbox({ ...base, app: h.app as never, onFile });
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);

    h.listeners.get('create')?.forEach((fn) => fn(file('inbox/a.csv')));
    h.listeners.get('delete')?.forEach((fn) => fn(file('inbox/a.csv')));
    await vi.advanceTimersByTimeAsync(2000);
    expect(onFile).not.toHaveBeenCalled();
  });
});
