import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

describe('billApi 通用门面 · 接线', () => {
  it('挂在插件实例上，暴露数据读写、命令与通用 invoke', () => {
    expect(main).toContain('readonly billApi = {');
    expect(main).toContain('snapshot: async () => ({');
    expect(main).toContain('listEntries: async (filter?: EntryFilter)');
    expect(main).toContain('confirmPending: (txnId?: unknown)');
    expect(main).toContain('ignorePending: (txnId?: unknown)');
    expect(main).toContain('commands: (): Array<{ id: string; name: string }>');
    expect(main).toContain('invoke: async (action: string, payload: Record<string, unknown> = {})');
    expect(main).toContain("case 'importManualEntry':");
    expect(main).toContain("case 'call':");
    expect(main).toContain('manifest: (): string[] => [');
  });

  it('布尔查询 aiConfigured 的 false 映射为成功；openBills 支持下钻条件', () => {
    expect(main).toContain("return method === 'aiConfigured' ? { ok: true, data: value } : { ok: value, data: value }");
    expect(main).toContain('openBills: (opts?: { categoryId?: string; merchant?: string; id?: string })');
    expect(main).toContain('async openBills(opts: { categoryId?: string; merchant?: string; id?: string } = {})');
    expect(main).toContain('deepLink');
    const bills = readFileSync(new URL('../src/ui/bills-view.ts', import.meta.url), 'utf8');
    expect(bills).toContain('async applyDeepLink(link: BillsDeepLink)');
    const shell = readFileSync(new URL('../src/ui/shell-view.ts', import.meta.url), 'utf8');
    expect(shell).toContain('instance instanceof BillsPane) await instance.applyDeepLink(opts.deepLink)');
  });
});