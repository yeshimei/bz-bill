/**
 * 一次问答的执行单元：管取消信号、管已收文本、管「停止」后的收尾。
 *
 * 为什么单独拎出来：对话面板里「停止生成」要同时做四件事——abort 请求、
 * 复位忙碌状态、保住已经画出来的半截回答、不再接收后续 delta。这四件事
 * 和 DOM 无关，放在 core 里就能用假通道测；界面只负责画。
 */

export interface ChatRunDeps {
  /**
   * 发一次请求。实现方必须把 `signal` 接到网络上（`createAiChatPort` 的
   * `signal` 选项），否则 abort 只是让界面不再等，token 照烧。
   */
  request: (signal: AbortSignal, onDelta: (delta: string) => void) => Promise<{ answer: string }>
  /** 每收到一段增量就回调一次，参数是累计文本 */
  onText?: (text: string) => void
}

export class ChatRun {
  private readonly deps: ChatRunDeps
  private readonly controller = new AbortController()
  private streamText = ''
  private stopped = false
  private running = false

  constructor(deps: ChatRunDeps) {
    this.deps = deps
  }

  /** 交给网络层的取消信号 */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** 请求在途 */
  get busy(): boolean {
    return this.running
  }

  /** 用户点过「停止」 */
  get aborted(): boolean {
    return this.stopped
  }

  /** 已经收到的文本（停止后就是最终内容） */
  get text(): string {
    return this.streamText
  }

  /**
   * 跑完一次问答。停止过就返回已收文本（不抛错）；
   * 其他错误原样抛给调用方，由界面提示。
   */
  async start(): Promise<string> {
    this.running = true
    try {
      const result = await this.deps.request(this.signal, (delta) => {
        if (this.stopped) return
        this.streamText += delta
        this.deps.onText?.(this.streamText)
      })
      return this.stopped ? this.streamText : result.answer
    } catch (error) {
      // 停止引发的 abort 不是错误：把已经收到的部分当成结果交给界面
      if (this.stopped) return this.streamText
      throw error
    } finally {
      this.running = false
    }
  }

  /** 用户点「停止」：立即 abort，不再接收后续 delta，保留已收文本 */
  stop(): void {
    if (!this.running || this.stopped) return
    this.stopped = true
    this.running = false
    this.controller.abort()
  }
}
