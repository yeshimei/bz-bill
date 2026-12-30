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
});