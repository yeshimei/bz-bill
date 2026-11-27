/**
 * AI 对话视图：和专业模型客户端一样用，而不是嵌在统计页底部的一个输入框。
 *
 * 四件事决定它「像不像一个真对话框」：
 * 1. 流式输出——第一个字 1 秒内出现，用户知道模型在干活；
 * 2. Markdown 渲染——模型爱用列表和加粗，纯文本读起来是灾难；
 * 3. 会话管理——新建、切换、清空，且自动落盘，关掉 Obsidian 也不丢；
 * 4. 出错有话说——密钥错、余额不足、超时，都要原样告诉用户。
 *
 * 统计数字仍然由 `core/insight` 先算好再喂给模型（见 main.askLedgerAi），
 * 这里只负责把过程和结果画出来。
 */

import { ItemView, MarkdownRenderer, Notice, type WorkspaceLeaf } from 'obsidian'

import { buildChartPayload, guessChartKind, parseChartSpec } from '../core/chart'
import {
  createChatSession,
  sessionTitle,
  upsertChatSession,
  type ChatMessageRecord,
  type ChatSession,
} from '../core/chat/session'
import { BUILTIN_CATEGORIES } from '../core/classify/index'
import { summarizeEntries } from '../core/insight'
import type { InsightSummary } from '../core/insight'
import type BzBillPlugin from '../main'
import { renderChart } from './chart'
import { button, icon } from './kit'

export const CHAT_VIEW_TYPE = 'bz-bill-chat'

const SUGGESTIONS = [
  '这个月钱主要花在哪了？',
  '有哪些固定支出或订阅可以砍掉？',
  '和上个月比，哪一类涨得最多？',
  '哪几笔最值得回头看一眼？',
]

function nowIso(): string {
  return new Date().toISOString()
}

function newId(): string {
  return `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function clockText(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dateText(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clockText(iso)}`
}

export class ChatView extends ItemView {
  private readonly plugin: BzBillPlugin

  private sessions: ChatSession[] = []
  private current: ChatSession | null = null

  private busy = false
  private stopped = false
  private streamText = ''

  /** 当前账本摘要：回答里的 `chart` 块要用它填数字 */
  private summary: InsightSummary | null = null
  /** 画过的图表清理函数。视图重绘前必须跑完，否则尺寸监听会漏在已拆的 DOM 上 */
  private chartDisposers: (() => void)[] = []

  private logEl: HTMLElement | null = null
  private streamEl: HTMLElement | null = null
  private inputEl: HTMLTextAreaElement | null = null
  private sendBtn: HTMLButtonElement | null = null
  private stopBtn: HTMLButtonElement | null = null
  private headTitle: HTMLElement | null = null
  private headMeta: HTMLElement | null = null

  constructor(leaf: WorkspaceLeaf, plugin: BzBillPlugin) {
    super(leaf)
    this.plugin = plugin
  }

  override getViewType(): string {
    return CHAT_VIEW_TYPE
  }

  override getDisplayText(): string {
    return 'AI 对话'
  }

  override getIcon(): string {
    return 'message-square'
  }

  override async onOpen(): Promise<void> {
    // 视图容器自己铺底色，滚动交给内部的 log，不要出现两层滚动条。
    // 同时挂 bz-page：设计 token（--bz-*）都定义在它上面，缺了这层
    // 用户气泡会变成「白字 + 透明底」，等于看不见。
    this.contentEl.addClass('bz-chat-view')
    this.contentEl.addClass('bz-page')
    await this.reload()
  }

  async refresh(): Promise<void> {
    await this.reload()
  }

  private async reload(): Promise<void> {
    const stored = await this.plugin.loadChatSessions()

    // 历史消息里的图每次重绘都要重画，所以摘要也得有。
    // 995 笔约 1ms，比缓存一份会过期的摘要更省心。
    this.summary = await this.computeSummary()

    if (this.current === null) {
      this.current = stored[0] ?? createChatSession(newId(), nowIso())
    }

    // 当前会话可能还没落盘（刚打开面板就 refresh 一次），必须补回列表：
    // 否则第二次 reload 会把 sessions 覆盖成空，历史下拉变成一个空白方块。
    const known = stored.some((session) => session.id === this.current?.id)
    this.sessions = known ? stored : upsertChatSession(stored, this.current)

    this.render()
  }

  // ============================================================
  // 结构
  // ============================================================

  private render(): void {
    // 上一轮的图表要先拆掉：Chartist 挂着尺寸监听，DOM 被清空后
    // 不 destroy 就等于每刷新一次漏一个观察器
    for (const dispose of this.chartDisposers) dispose()
    this.chartDisposers = []

    const root = this.contentEl
    root.empty()

    const page = root.createDiv({ cls: 'bz-chat-page' })
    this.renderTop(page)

    this.logEl = page.createDiv({ cls: 'bz-chat-log' })
    this.renderMessages(this.logEl)

    this.renderCompose(page)
  }

  private renderTop(page: HTMLElement): void {
    const header = page.createDiv({ cls: 'bz-chat-top' })

    const left = header.createDiv({ cls: 'bz-chat-top-left' })
    left.createDiv({ cls: 'bz-eyebrow', text: 'AI 对话' })
    this.headTitle = left.createDiv({ cls: 'bz-chat-title', text: this.current?.title ?? '新对话' })
    this.headMeta = left.createDiv({ cls: 'bz-chat-meta' })

    const actions = header.createDiv({ cls: 'bz-chat-top-actions' })

    const select = actions.createEl('select', { cls: 'bz-chat-sessions' })
    select.setAttribute('aria-label', '历史对话')
    for (const session of this.sessions) {
      const option = select.createEl('option', {
        text: `${session.title} · ${dateText(session.updatedAt)}`,
      })
      option.value = session.id
      if (session.id === this.current?.id) option.selected = true
    }
    select.addEventListener('change', () => {
      if (this.busy) {
        new Notice('正在回答，先等这一段说完')
        select.value = this.current?.id ?? ''
        return
      }
      const picked = this.sessions.find((session) => session.id === select.value)
      if (picked === undefined) return
      this.current = picked
      this.render()
    })

    button(actions, {
      label: '新建',
      icon: 'plus',
      onClick: () => void this.newSession(),
    })

    button(actions, {
      label: '清空',
      icon: 'trash',
      variant: 'quiet',
      onClick: () => void this.clearSession(),
    })

    this.updateHeader()
  }

  private updateHeader(): void {
    if (this.current === null) return
    if (this.headTitle !== null) this.headTitle.setText(this.current.title)

    if (this.headMeta !== null) {
      const count = this.current.messages.filter((message) => message.content !== '').length
      const model = this.plugin.settings.aiModel.trim() || 'deepseek-chat'
      const keyed = this.plugin.settings.aiApiKey.trim() !== ''
      this.headMeta.setText(
        keyed
          ? `${model} · ${count} 条消息 · 自动保存`
          : '未配置 API Key，去 设置 → bz bill → AI 里填一个',
      )
      this.headMeta.toggleClass('is-warn', !keyed)
    }
  }

  private renderMessages(log: HTMLElement): void {
    if (this.current === null) return

    if (this.current.messages.length === 0) {
      this.renderWelcome(log)
      return
    }

    for (const message of this.current.messages) {
      this.appendMessage(log, message)
    }
    this.scrollToEnd()
  }

  private renderWelcome(log: HTMLElement): void {
    const box = log.createDiv({ cls: 'bz-chat-hello' })
    const badge = box.createDiv({ cls: 'bz-chat-hello-icon' })
    icon(badge, 'message')

    box.createDiv({ cls: 'bz-chat-hello-title', text: '问账本' })
    box.createDiv({
      cls: 'bz-chat-hello-desc',
      text: '数字由本地代码先算好再交给模型，回答只解释、不改账。会话会自动保存，随时可以翻回来。',
    })

    const chips = box.createDiv({ cls: 'bz-chat-hello-chips' })
    for (const question of SUGGESTIONS) {
      const chip = chips.createEl('button', { cls: 'bz-chip', text: question })
      chip.type = 'button'
      chip.addEventListener('click', () => {
        if (this.inputEl === null) return
        this.inputEl.value = question
        void this.send(question)
      })
    }

    box.createDiv({
      cls: 'bz-chat-hello-foot',
      text: 'Enter 发送 · Shift + Enter 换行 · 回答基于当前账本的汇总数字',
    })
  }

  /**
   * 追加一条消息，返回可以继续写内容的容器。
   *
   * 用户消息是气泡，助手消息是「头像 + Markdown 正文」，和主流客户端一致。
   */
  private appendMessage(
    container: HTMLElement,
    message: ChatMessageRecord,
    streaming = false,
  ): HTMLElement {
    const row = container.createDiv({
      cls: `bz-msg ${message.role === 'user' ? 'is-user' : 'is-ai'}${streaming ? ' is-streaming' : ''}`,
    })

    if (message.role === 'assistant') row.createDiv({ cls: 'bz-msg-avatar', text: 'bz' })

    const content = row.createDiv({ cls: 'bz-msg-content' })
    const bubble = content.createDiv({ cls: 'bz-msg-bubble' })

    if (message.role === 'user') {
      bubble.addClass('bz-msg-plain')
      bubble.setText(message.content)
      content.createDiv({ cls: 'bz-msg-time', text: clockText(message.at) })
      return bubble
    }

    const md = bubble.createDiv({ cls: 'bz-msg-md markdown-rendered' })

    if (streaming) {
      // 流式时不渲染 Markdown：每来一个字都重排一遍会把页面抖散
      md.addClass('is-streaming')
      md.setText(message.content)
      md.createSpan({ cls: 'bz-cursor' })
    } else if (message.content !== '') {
      void this.renderMarkdown(md, message.content)
    }

    const foot = content.createDiv({ cls: 'bz-msg-foot' })
    foot.createSpan({ cls: 'bz-msg-time', text: clockText(message.at) })
    if (message.content !== '') {
      const copy = foot.createEl('button', { cls: 'bz-msg-tool', text: '复制' })
      copy.type = 'button'
      copy.addEventListener('click', () => {
        void navigator.clipboard.writeText(message.content).then(
          () => new Notice('已复制'),
          () => new Notice('复制失败，请手动选择文本'),
        )
      })
    }

    return md
  }

  /**
   * 渲染 Markdown，顺手把 ```chart 代码块换成图。
   *
   * 返回 true 表示这段文本里出现过 chart 块——无论最终画没画成。
   * 调用方据此决定要不要再补一张兜底图：模型已经点过图却画不出来时，
   * 再自动塞一张，等于替模型改主意。
   */
  private async renderMarkdown(el: HTMLElement, markdown: string): Promise<boolean> {
    el.empty()
    try {
      await MarkdownRenderer.render(this.app, markdown, el, '', this)
      return this.hydrateCharts(el)
    } catch {
      // 渲染器出问题也不能让回答消失：退回纯文本
      el.empty()
      el.addClass('bz-msg-plain')
      el.setText(markdown)
      return false
    }
  }

  private renderCompose(page: HTMLElement): void {
    const compose = page.createDiv({ cls: 'bz-chat-compose' })
    const box = compose.createDiv({ cls: 'bz-chat-box' })

    const input = box.createEl('textarea', { cls: 'bz-chat-input' })
    input.rows = 1
    input.placeholder = '问点什么，比如「这个月哪几笔最该省」'
    this.inputEl = input

    const autosize = (): void => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(180, input.scrollHeight)}px`
    }
    input.addEventListener('input', autosize)

    const tools = box.createDiv({ cls: 'bz-chat-tools' })
    tools.createDiv({ cls: 'bz-chat-compose-hint', text: '统计由本地算，回答不联网写库' })

    this.stopBtn = button(tools, {
      label: '停止',
      icon: 'stop',
      variant: 'quiet',
      cls: 'bz-chat-stop bz-hidden',
      onClick: () => this.stop(),
    })

    this.sendBtn = button(tools, {
      label: '发送',
      icon: 'send',
      variant: 'accent',
      onClick: () => this.submit(),
    })

    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      if (event.shiftKey) return
      event.preventDefault()
      this.submit()
    })

    if (this.busy) this.setBusy(true)
    window.setTimeout(() => input.focus(), 0)
  }

  private submit(): void {
    const input = this.inputEl
    if (input === null) return
    const question = input.value.trim()
    if (question === '' || this.busy) return
    input.value = ''
    input.style.height = 'auto'
    void this.send(question)
  }

  // ============================================================
  // 发送 / 流式
  // ============================================================

  private async send(question: string): Promise<void> {
    const log = this.logEl
    if (log === null || this.current === null || this.busy) return

    this.busy = true
    this.stopped = false
    this.streamText = ''

    log.querySelector('.bz-chat-hello')?.remove()

    const userMessage: ChatMessageRecord = { role: 'user', content: question, at: nowIso() }
    this.current.messages.push(userMessage)
    this.appendMessage(log, userMessage)

    const placeholder: ChatMessageRecord = { role: 'assistant', content: '', at: nowIso() }
    this.current.messages.push(placeholder)
    this.streamEl = this.appendMessage(log, placeholder, true)
    this.streamEl.setText('')

    this.current.title = sessionTitle(this.current.messages)
    this.current.updatedAt = nowIso()
    this.sessions = upsertChatSession(this.sessions, this.current)
    this.updateHeader()
    this.setBusy(true)
    this.scrollToEnd()

    try {
      // 历史不含刚插入的这条提问与占位回答
      const history = this.current.messages
        .slice(0, -2)
        .map((message) => ({ role: message.role, content: message.content }))

      const result = await this.plugin.askLedgerAi(question, history, (delta) => {
        if (this.stopped) return
        this.streamText += delta
        this.paintStream()
      })

      // 摘要跟着回答一起回来：图上的数字用它，不必再扫一遍账本
      this.summary = result.summary
      placeholder.content = this.stopped ? this.streamText : result.answer
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      placeholder.content = `没能回答：${message}`
      this.streamEl?.addClass('is-error')
      new Notice(`AI 回答失败：${message}`)
    } finally {
      this.busy = false
      this.stopped = false
      this.setBusy(false)
      await this.finishStream(placeholder, question)
      this.current.updatedAt = nowIso()
      this.sessions = upsertChatSession(this.sessions, this.current)
      await this.plugin.saveChatSessions(this.sessions)
      this.updateHeader()
    }
  }

  /** 流式阶段只写纯文本，保留换行由 CSS 负责 */
  private paintStream(): void {
    const el = this.streamEl
    if (el === null) return
    el.setText(this.streamText)
    this.scrollToEnd()
  }

  /** 结束后换成渲染后的 Markdown，并补上复制按钮 */
  private async finishStream(record: ChatMessageRecord, question: string): Promise<void> {
    const el = this.streamEl
    this.streamEl = null
    if (el === null) return

    el.removeClass('is-streaming')
    el.parentElement?.parentElement?.removeClass('is-streaming')

    if (record.content.trim() !== '') {
      const hadChart = await this.renderMarkdown(el, record.content)
      // 模型没点图就替它点一张：问「钱花哪了」只回一段文字，是最常见的失望
      if (!hadChart) this.appendFallbackChart(el, question)
    } else {
      el.setText('（没有内容）')
    }

    const contentEl = el.parentElement?.parentElement
    if (contentEl !== null && contentEl !== undefined) {
      const foot = contentEl.querySelector('.bz-msg-foot')
      if (foot !== null) {
        const copy = foot.createEl('button', { cls: 'bz-msg-tool', text: '复制' })
        copy.type = 'button'
        copy.addEventListener('click', () => {
          void navigator.clipboard.writeText(record.content).then(
            () => new Notice('已复制'),
            () => new Notice('复制失败，请手动选择文本'),
          )
        })
      }
    }

    this.scrollToEnd()
  }

  private stop(): void {
    if (!this.busy) return
    this.stopped = true
    this.stopBtn?.addClass('bz-hidden')
    this.sendBtn?.removeClass('bz-hidden')
    new Notice('已停止，已收到的部分会保留')
  }

  private setBusy(busy: boolean): void {
    this.sendBtn?.toggleClass('bz-hidden', busy)
    this.stopBtn?.toggleClass('bz-hidden', !busy)
    if (this.sendBtn !== null) this.sendBtn.disabled = busy
  }

  private scrollToEnd(): void {
    const log = this.logEl
    if (log === null) return
    log.scrollTop = log.scrollHeight
  }

  // ============================================================
  // 图表
  // ============================================================

  private categoryNames(): Record<string, string> {
    const names: Record<string, string> = {}
    for (const category of BUILTIN_CATEGORIES) names[category.id] = category.name
    return names
  }

  /** 重绘历史消息时要重算：图上的数字必须反映当前账本，不是三天前那份 */
  private async computeSummary(): Promise<InsightSummary | null> {
    try {
      const entries = await this.plugin.repo.listEntries()
      if (entries.length === 0) return null
      return summarizeEntries(entries, { now: nowIso(), categoryNames: this.categoryNames() })
    } catch {
      // 摘要算不出来只是没有图，不该让对话打不开
      return null
    }
  }

  /**
   * 把回答里的 ```chart 代码块换成真图。
   *
   * 返回 true 表示见过 chart 块（画没画成另说）。
   *
   * 无论成败都先把代码块撤掉：留着半截 JSON 或一句「数据不足」在对话里，
   * 比什么都不显示更难看。数据不够时，那段文字本来就是模型要说的话。
   */
  private hydrateCharts(el: HTMLElement): boolean {
    const blocks = Array.from(el.querySelectorAll('pre > code.language-chart'))
    if (blocks.length === 0) return false

    const summary = this.summary
    const names = this.categoryNames()

    for (const code of blocks) {
      const holder = code.closest('pre')
      if (holder === null) continue

      const host = document.createElement('div')
      holder.replaceWith(host)

      if (summary === null) continue
      const spec = parseChartSpec(code.textContent ?? '')
      if (spec === null) continue

      const payload = buildChartPayload(spec, summary, { categoryNames: names })
      if (payload === null) continue

      this.chartDisposers.push(renderChart(host, payload))
    }

    return true
  }

  /** 模型没点图时按问题补一张；猜不准就什么都不加 */
  private appendFallbackChart(el: HTMLElement, question: string): void {
    const summary = this.summary
    if (summary === null) return

    const kind = guessChartKind(question)
    if (kind === null) return

    const payload = buildChartPayload({ kind }, summary, {
      categoryNames: this.categoryNames(),
    })
    if (payload === null) return

    this.chartDisposers.push(renderChart(el, payload))
  }

  // ============================================================
  // 会话
  // ============================================================

  private async newSession(): Promise<void> {
    if (this.busy) {
      new Notice('正在回答，先等这一段说完')
      return
    }
    // 当前会话还是空的就别再开一个，否则点两下会堆出一串空会话
    if (this.current !== null && this.current.messages.length === 0) return

    const session = createChatSession(newId(), nowIso())
    this.sessions = upsertChatSession(this.sessions, session)
    this.current = session
    await this.plugin.saveChatSessions(this.sessions)
    this.render()
  }

  private async clearSession(): Promise<void> {
    if (this.busy) {
      new Notice('正在回答，先等这一段说完')
      return
    }
    if (this.current === null || this.current.messages.length === 0) return

    this.current.messages = []
    this.current.title = '新对话'
    this.current.updatedAt = nowIso()
    this.sessions = upsertChatSession(this.sessions, this.current)
    await this.plugin.saveChatSessions(this.sessions)
    this.render()
    new Notice('已清空当前对话')
  }
}
