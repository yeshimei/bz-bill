import { describe, expect, it } from 'vitest'

import { entriesForExport, fromJson, SCHEMA_VERSION, toJson } from '../src/core/export'
import type { Entry } from '../src/core/model/types'

function entry(id: string, date: string): Entry {
  return {
    id,
    batchId: 'batch_1',
    occurredAt: `${date}T12:30:00+08:00`,
    date,
    amountCents: 12800,
    direction: 'out',
    flowType: 'expense',
    merchant: '麦当劳',
    merchantKey: '麦当劳',
    fromAccountId: 'external',
    accountOrigin: 'rule',
    sourceRef: { source: 'alipay', batchId: 'batch_1', rowNo: 1 },
    externalId: id,
    fingerprint: `fp_${id}`,
    dedupKey: `alipay|${id}`,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

// 当前视图只覆盖 3 月；全库还包含 1 月那一笔
const view = [entry('march', '2026-03-01')]
const all = [entry('january', '2026-01-10'), entry('march', '2026-03-01')]

describe('导出范围 · entriesForExport', () => {
  it('全库导出包含所有期间的条目，不只当前区间', () => {
    const exported = entriesForExport(all, view, 'all')
    expect(exported.map((item) => item.id).sort()).toEqual(['january', 'march'])
  })

  it('当前视图导出只含当前视图那一批', () => {
    const exported = entriesForExport(all, view, 'view')
    expect(exported.map((item) => item.id)).toEqual(['march'])
  })
})

describe('JSON 元信息 · scope 往返', () => {
  it('全库备份的 scope 记为 all，可从文件读回', () => {
    const text = toJson(all, {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: '2026-12-08T00:00:00.000Z',
      appVersion: '1.0.0',
      scope: 'all',
    })
    expect(fromJson(text).meta.scope).toBe('all')
  })

  it('当前视图导出的 scope 记为 view', () => {
    const text = toJson(view, {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: '2026-12-08T00:00:00.000Z',
      appVersion: '1.0.0',
      scope: 'view',
    })
    expect(fromJson(text).meta.scope).toBe('view')
  })

  it('旧备份没有 scope 字段时读回 undefined，不报错', () => {
    const text = toJson(view, {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: '2026-12-08T00:00:00.000Z',
      appVersion: '1.0.0',
    })
    expect(fromJson(text).meta.scope).toBeUndefined()
  })
})
