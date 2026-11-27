/**
 * Obsidian 侧的对话通道实现。
 *
 * 为什么默认不用 `fetch`：Obsidian 的渲染进程有 CORS 限制，直连第三方 API
 * 会被浏览器拦掉；`requestUrl` 走的是主进程，没有这个限制，
 * 桌面端与移动端行为一致。
 *
 * 唯一的例外是流式：`requestUrl` 要等整个响应体才返回，没法吐出增量。
 * 所以 `stream()` 先试 `fetch`（服务端给了 CORS 头就能真流式），
 * 打不通就退回 `requestUrl`，把整段答案一次性吐出来——宁可没有打字效果，
 * 也不能让用户看不到回答。
 */

import { requestUrl } from 'obsidian'

import type { ChatPort, ChatRequest, ChatResponse } from '../core/ai/index'
import { t } from '../i18n/strings'

/** 默认超时：60 秒。分类请求实测 200~2000ms，留足余量但不至于让 UI 卡死 */
const DEFAULT_TIMEOUT_MS = 60_000

/** 流式回答可能很长，给一个比分类宽松得多的上限 */
const STREAM_TIMEOUT_MS = 180_000

export interface ObsidianChatPortOptions {
  /** 服务根地址，例如 https://api.deepseek.com */
  endpoint: string
  apiKey: string
  timeoutMs?: number
}

/** 去掉尾部斜杠，避免拼出 `//chat/completions` */
function normalizeEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

/** 状态码 → 人话。用户看不懂 `HTTP 401`，但看得懂「密钥无效」 */
function describeFailure(status: number, body: string): string {
  if (status === 401 || status === 403) return t('err.api.badKey', { status })
  if (status === 402) return t('err.api.noBalance', { status })
  if (status === 429) return t('err.api.rateLimit', { status })
  if (status >= 500) return t('err.api.server', { status })

  // 其余状态码尽量带上模型返回的原始错误信息
  const detail = body.trim().slice(0, 200)
  return detail === '' ? t('err.api.http', { status }) : t('err.api.httpDetail', { status, detail })
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(t('err.api.timeout', { seconds: Math.round(timeoutMs / 1000) })))
    }, timeoutMs)

    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

function buildBody(request: ChatRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages,
    stream,
  }
  if (request.temperature !== undefined) body.temperature = request.temperature
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens
  if (request.json === true) body.response_format = { type: 'json_object' }
  // 让最后一帧带上 token 用量；不支持这个参数的服务会忽略它
  if (stream) body.stream_options = { include_usage: true }
  return body
}

interface StreamChunk {
  choices?: Array<{ delta?: { content?: unknown } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

export function createObsidianChatPort(options: ObsidianChatPortOptions): ChatPort {
  const endpoint = normalizeEndpoint(options.endpoint)
  const apiKey = options.apiKey.trim()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const ensureConfigured = (): void => {
    if (endpoint === '') throw new Error(t('err.api.noEndpoint'))
    if (apiKey === '') throw new Error(t('err.api.noKey'))
  }

  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  })

  async function chat(request: ChatRequest): Promise<ChatResponse> {
    ensureConfigured()

    const response = await withTimeout(
      requestUrl({
        url: `${endpoint}/chat/completions`,
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(buildBody(request, false)),
        throw: false,
      }),
      timeoutMs,
    )

    if (response.status < 200 || response.status >= 300) {
      throw new Error(describeFailure(response.status, response.text))
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(response.text)
    } catch {
      throw new Error(t('err.api.notJson'))
    }

    const choice = (parsed as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]
    const content = choice?.message?.content
    if (typeof content !== 'string' || content.trim() === '') {
      throw new Error(t('err.api.empty'))
    }

    const usage = (parsed as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage
    const result: ChatResponse = { content }
    if (usage !== undefined) {
      result.usage = {
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
      }
    }
    return result
  }

  async function stream(
    request: ChatRequest,
    onDelta: (delta: string) => void,
  ): Promise<ChatResponse> {
    ensureConfigured()

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, STREAM_TIMEOUT_MS))

    let response: Response
    try {
      response = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(buildBody(request, true)),
        signal: controller.signal,
      })
    } catch {
      // CORS / 离线 / 自定义协议不支持 fetch：退回非流式，一次性给全文
      clearTimeout(timer)
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }
    clearTimeout(timer)

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(describeFailure(response.status, text))
    }
    if (response.body === null) {
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let usage: ChatResponse['usage']

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        // SSE 以空行分隔事件；这里只按行拆，data: 行就是全部有效负载
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '').trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')

          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '' || payload === '[DONE]') continue

          let chunk: StreamChunk
          try {
            chunk = JSON.parse(payload) as StreamChunk
          } catch {
            continue
          }

          const delta = chunk.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta !== '') {
            content += delta
            onDelta(delta)
          }

          if (chunk.usage !== undefined) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens ?? 0,
              completionTokens: chunk.usage.completion_tokens ?? 0,
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }

    if (content.trim() === '') {
      // 服务把 SSE 当普通 JSON 回了（或代理改写了响应）：再走一次非流式
      const fallback = await chat(request)
      onDelta(fallback.content)
      return fallback
    }

    const result: ChatResponse = { content }
    if (usage !== undefined) result.usage = usage
    return result
  }

  return { chat, stream }
}
