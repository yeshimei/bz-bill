import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { AttachmentStore } from '../src/platform/obsidian-attachments';
import { sha1Bytes } from '../src/core/util/sha1';

function fakeApp(adapter: Record<string, unknown>): App {
  return { vault: { adapter } } as unknown as App;
}

function adapter(overrides: Record<string, unknown> = {}) {
  return {
    exists: vi.fn(async () => false),
    mkdir: vi.fn(async () => undefined),
    writeBinary: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    getResourcePath: vi.fn((p: string) => `app://${p}`),
    ...overrides,
  };
}

const png = new Uint8Array([1, 2, 3, 4]);

describe('AttachmentStore.save', () => {
  it('按内容哈希命名、按月分目录，缺目录时先建', async () => {
    const a = adapter();
    const store = new AttachmentStore(fakeApp(a));
    const path = await store.save({
      dir: 'attachments',
      date: '2026-12-14',
      fileName: '票据.png',
      mime: 'image/png',
      bytes: png,
    });
    const hash = sha1Bytes(png).slice(0, 12);
    expect(path).toBe(`attachments/2026-12/bz-${hash}.png`);
    expect(a.exists).toHaveBeenCalledWith(`attachments/2026-12`);
    expect(a.mkdir).toHaveBeenCalledWith(`attachments/2026-12`);
    expect(a.writeBinary).toHaveBeenCalledWith(path, expect.any(ArrayBuffer));
  });

  it('文件已存在时不重复写', async () => {
    const exists = vi.fn(async (p: string) => p.endsWith('.png'));
    const a = adapter({ exists });
    const store = new AttachmentStore(fakeApp(a));
    const path = await store.save({
      dir: 'attachments',
      date: '2026-12-14',
      fileName: 'a.png',
      mime: 'image/png',
      bytes: png,
    });
    expect(path).toMatch(/\.png$/);
    expect(a.writeBinary).not.toHaveBeenCalled();
    expect(a.mkdir).not.toHaveBeenCalled();
  });

  it('目录已存在时不 mkdir', async () => {
    const exists = vi.fn(async (p: string) => !p.endsWith('.png'));
    const a = adapter({ exists });
    const store = new AttachmentStore(fakeApp(a));
    await store.save({
      dir: 'attachments',
      date: '2026-12-14',
      fileName: 'a.webp',
      mime: 'image/webp',
      bytes: png,
    });
    expect(a.mkdir).not.toHaveBeenCalled();
  });

  it('MIME 缺失时按文件名扩展名，jpeg 归一为 jpg，未知回落 png', async () => {
    const store = new AttachmentStore(fakeApp(adapter()));
    const base = { dir: 'attachments', date: '2026-12-14', bytes: png };
    await expect(store.save({ ...base, fileName: 'a.jpeg', mime: '' })).resolves.toMatch(/\.jpg$/);
    await expect(store.save({ ...base, fileName: 'a.webp', mime: '' })).resolves.toMatch(/\.webp$/);
    await expect(store.save({ ...base, fileName: 'a.txt', mime: '' })).resolves.toMatch(/\.png$/);
  });
});

describe('AttachmentStore 其它', () => {
  it('resourcePath 走 adapter.getResourcePath', () => {
    const a = adapter();
    const store = new AttachmentStore(fakeApp(a));
    expect(store.resourcePath('attachments/a.png')).toBe('app://attachments/a.png');
  });

  it('remove 存在才删，异常吞掉', async () => {
    const remove = vi.fn(async () => undefined);
    const a = adapter({ exists: vi.fn(async () => true), remove });
    const store = new AttachmentStore(fakeApp(a));
    await store.remove('attachments/a.png');
    expect(remove).toHaveBeenCalledWith('attachments/a.png');

    const bad = adapter({
      exists: vi.fn(async () => true),
      remove: async () => {
        throw new Error('boom');
      },
    });
    await expect(new AttachmentStore(fakeApp(bad)).remove('x')).resolves.toBeUndefined();
  });

  it('文件不存在时 remove 不调用', async () => {
    const a = adapter({ exists: vi.fn(async () => false) });
    await new AttachmentStore(fakeApp(a)).remove('x');
    expect(a.remove).not.toHaveBeenCalled();
  });
});