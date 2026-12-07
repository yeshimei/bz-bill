import { vi } from 'vitest'

import type { AiRuntimeConfig } from '../../src/core/ai/providers'
import type { ChatRequest } from '../../src/core/ai/types'

/**
 * 平台层流式通道的测试替身：Node 全局当 `window`，`fetch` 换成可控的
 * ReadableStream。真实网络在单测里既慢又不可复现，这里只复现「帧怎么来、
 * 什么时候停」这两件会影响界面状态的事。
 */

export const TEST_AI_CONFIG: AiRuntimeConfig = {
  providerId: 'deepseek',
  label: 'DeepSeek',
  protocol: 'openai',
  endpoint: 'https://api.deepseek.com',
  apiKey: 'sk-test',
  model: 'deepseek-flash',
  maxTokens: 1000,
  thinking: null,
  customHeaders: '',
}

export const TEST_CHAT_REQUEST: ChatRequest = {
  model: 'deepseek-flash',
  messages: [{ role: 'user', content: '这个月花了多少' }],
}

export function openAiFrame(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`
}

export interface MockStreamOptions {
  /** 推完首帧后隔多久正常关闭；不给就一直挂着 */
  closeAfterMs?: number
}

/** 造一个可控的 SSE 响应，并把 fetch 的 abort 信号接到流上（真 fetch 也是这么断的） */
export function mockSseFetch(chunks: string[], options: MockStreamOptions = {}) {
  return vi.fn((_url: string, init?: RequestInit) => {
    const encoder = new TextEncoder()
    let open = true
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))

        init?.signal?.addEventListener('abort', () => {
          if (!open) return
          open = false
          controller.error(new DOMException('Aborted', 'AbortError'))
        })

        if (options.closeAfterMs !== undefined) {
          setTimeout(() => {
            if (!open) return
            open = false
            controller.close()
          }, options.closeAfterMs)
        }
      },
    })
    return Promise.resolve(new Response(stream, { status: 200 }))
  })
}

export async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
