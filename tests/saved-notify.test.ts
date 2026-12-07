import { describe, expect, it } from 'vitest'

import { notifySaved } from '../src/ui/saved-notify'

describe('notifySaved · 详情页保存/删除后的回调', () => {
  it('成功后既刷新所有面板，又执行调用方的局部回调', () => {
    let refreshed = 0
    let saved = 0
    const plugin = {
      refreshViews: async () => {
        refreshed += 1
      },
    }

    notifySaved(plugin, () => {
      saved += 1
    })()

    expect(refreshed).toBe(1)
    expect(saved).toBe(1)
  })

  it('先刷新全局面板，再跑局部回调', () => {
    const order: string[] = []
    const plugin = {
      refreshViews: async () => {
        order.push('refresh')
      },
    }

    notifySaved(plugin, () => order.push('local'))()

    expect(order).toEqual(['refresh', 'local'])
  })
})
