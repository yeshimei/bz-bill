import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChatRun } from '../src/core/ai/chat-run'
import { createAiChatPort } from '../src/platform/ai-service'
import {
  TEST_AI_CONFIG,
  TEST_CHAT_REQUEST,
  mockSseFetch,
  openAiFrame,
  waitFor,
} from './helpers/sse-mock'

/**
 * 「停止生成」的语义测试。
 *
 * 评审现场：点完停止，按钮变回发送但仍 disabled，后台请求继续跑。
 * 这里断言的是用户可感知的结果：信号真的断了、忙碌状态复位、半截回答还在。
 */

beforeEach(() => {
  // 真实实现里 window.fetch 就是全局 fetch；测试里让二者指向同一套替身
  vi.stubGlobal('window', globalThis)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ChatRun 停止生成', () => {
  it('stop() 立即 abort 请求、复位 busy，并保留已收文本', async () => {
    const fetchMock = mockSseFetch([openAiFrame('已经')], { closeAfterMs: 500 })
    vi.stubGlobal('fetch', fetchMock)

    const run = new ChatRun({
      // 生产路径同形：信号在创建通道时绑定，askLedger 不需要多传一个参数
      request: (signal, onDelta) => {
        const stream = createAiChatPort(TEST_AI_CONFIG, { signal }).stream
        if (stream === undefined) return Promise.reject(new Error('通道没有流式实现'))
        return stream(TEST_CHAT_REQUEST, onDelta).then((response) => ({ answer: response.content }))
      },
    })
    const pending = run.start()

    await waitFor(() => run.text === '已经')
    expect(run.busy).toBe(true)
    expect(run.signal.aborted).toBe(false)

    run.stop()

    expect(run.signal.aborted).toBe(true)
    expect(run.busy).toBe(false)
    await expect(pending).resolves.toBe('已经')
    expect(run.text).toBe('已经')
    // 底层 fetch 也必须收到 abort，不然连接挂到服务端自己结束
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('停止后到达的 delta 被丢弃，start 返回已收文本', async () => {
    let push: ((delta: string) => void) | undefined
    let finish: ((result: { answer: string }) => void) | undefined

    const run = new ChatRun({
      request: (_signal, onDelta) => {
        push = onDelta
        return new Promise<{ answer: string }>((resolve) => {
          finish = resolve
        })
      },
    })
    const pending = run.start()

    push?.('前半段')
    expect(run.text).toBe('前半段')

    run.stop()
    push?.('停止之后到达的')

    expect(run.text).toBe('前半段')
    finish?.({ answer: '前半段，完整回答' })
    await expect(pending).resolves.toBe('前半段')
    expect(run.busy).toBe(false)
  })

  it('没点停止时照常返回完整回答', async () => {
    const run = new ChatRun({
      request: async (_signal, onDelta) => {
        onDelta('完整')
        return { answer: '完整回答' }
      },
    })

    await expect(run.start()).resolves.toBe('完整回答')
    expect(run.busy).toBe(false)
    expect(run.aborted).toBe(false)
  })
})
