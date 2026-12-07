import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAiChatPort } from '../src/platform/ai-service'
import {
  TEST_AI_CONFIG,
  TEST_CHAT_REQUEST,
  mockSseFetch,
  openAiFrame,
  waitFor,
} from './helpers/sse-mock'

/**
 * 平台层流式通道的行为测试。
 *
 * 复现的两个现场都来自真实使用——服务端只推一半就停（界面永远「回答中」）、
 * 用户点「停止」但请求还在跑（继续烧 token）。
 */

beforeEach(() => {
  // ai-service 用 window.fetch / window.setTimeout（Obsidian 渲染进程里两者都是全局）
  vi.stubGlobal('window', globalThis)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createAiChatPort 流式读取', () => {
  it('服务端停流超过空闲时间：中断并报超时，不把半截回答当成功', async () => {
    const fetchMock = mockSseFetch([openAiFrame('一')], { closeAfterMs: 200 })
    vi.stubGlobal('fetch', fetchMock)

    const port = createAiChatPort(TEST_AI_CONFIG, { idleTimeoutMs: 30 })
    const deltas: string[] = []

    await expect(
      port.stream?.(TEST_CHAT_REQUEST, (delta) => deltas.push(delta)),
    ).rejects.toThrow(/超时/)
    expect(deltas.join('')).toBe('一')
  })

  it('外部 AbortSignal 触发后：立即中止请求，不再等下一帧', async () => {
    const controller = new AbortController()
    const fetchMock = mockSseFetch([openAiFrame('一')], { closeAfterMs: 200 })
    vi.stubGlobal('fetch', fetchMock)

    const port = createAiChatPort(TEST_AI_CONFIG, { signal: controller.signal })
    const deltas: string[] = []
    const pending = port.stream?.(TEST_CHAT_REQUEST, (delta) => deltas.push(delta))

    await waitFor(() => deltas.join('') === '一')
    controller.abort()

    await expect(pending).rejects.toThrow()
    // fetch 拿到的信号必须真的断了，否则连接会挂到服务端自己结束
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.signal?.aborted).toBe(true)
  })

  it('调用时临时传入的 signal 同样能中止读取', async () => {
    const controller = new AbortController()
    const fetchMock = mockSseFetch([openAiFrame('一')], { closeAfterMs: 200 })
    vi.stubGlobal('fetch', fetchMock)

    const port = createAiChatPort(TEST_AI_CONFIG)
    const deltas: string[] = []
    const pending = port.stream?.(TEST_CHAT_REQUEST, (delta) => deltas.push(delta), controller.signal)

    await waitFor(() => deltas.join('') === '一')
    controller.abort()

    await expect(pending).rejects.toThrow()
  })
})
