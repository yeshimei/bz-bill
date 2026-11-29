/**
 * 支持作者弹窗（含支持者名单）。
 *
 * 与 bz Reader 的同一窗保持同一套内容与动线：
 *   · 抬头一句实话（插件与教程都是一个人在做）；
 *   · 一张微信赞赏码 + 一行「成为赞助人 · 给个 Star」的出口——两条并列的
 *     支持路径，中点只作分隔、不可点；
 *   · 支持者名单（时间倒序、序号倒排）。
 *
 * 名单是在线数据（bz 主仓 docs/patrons.json，取法见 data/patrons），所以
 * 这一窗有四种名单状态：缓存秒开 / 加载中 / 没拉到（重试）/ 真的没人。
 * 先按缓存画出来，拉到新名单就**只换名单区**，不重开弹窗、不动焦点；
 * 关窗时退订，否则每开一次就多挂一个订阅者。
 *
 * 配色走 bz bill 自己的墨绿 token（styles.css 里的 --bz-accent），不照搬
 * Reader 的紫；版式与信息层级与它一致。
 */

import { Modal } from 'obsidian'

import type { App } from 'obsidian'

import {
  currentPatrons,
  onPatronsChange,
  patronsStatus,
  refreshPatrons,
  type Patron,
  type PatronsStatus,
} from '../data/patrons'
import { REPO_URL, SPONSOR_URL, formatRewardDate, openExternalUrl } from '../data/links'
import { locale, t } from '../i18n/strings'
import { button } from './kit'
import rewardCodeUrl from './assets/reward-code.png'

/** 金额位：数字补 ¥；「赞助人」走语言包，不在这里写死中文 */
function amountText(amount: number | 'patron'): string {
  return amount === 'patron' ? t('support.amountPatron') : `¥${amount}`
}

export class SupportModal extends Modal {
  private off: () => void = () => undefined
  private listEl: HTMLElement | null = null
  private countEl: HTMLElement | null = null

  constructor(app: App) {
    super(app)
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-sup-modal')
    this.contentEl.addClass('bz-sup')
    this.render()
    this.off = onPatronsChange(() => this.renderList())
    /* 先起请求：它会把状态同步置为 loading，首帧就画「加载中」，
       不会先闪一下「还没有人打赏」。打开这一窗就是想看最新的，所以 force。 */
    const first = refreshPatrons({ force: true })
    if (currentPatrons().length === 0) this.renderList()
    void first.then(() => this.renderList())
  }

  override onClose(): void {
    this.off()
    this.off = () => undefined
    this.contentEl.empty()
  }

  private render(): void {
    const root = this.contentEl
    root.empty()

    const head = root.createDiv({ cls: 'bz-sup-hd' })
    head.createDiv({ cls: 'bz-sup-kicker', text: t('support.title') })
    head.createDiv({ cls: 'bz-sup-lead', text: t('support.lead') })

    const code = root.createDiv({ cls: 'bz-sup-code' })
    /* 赞赏码只在中文界面露出来：海外用户扫码付不了微信，摆一张扫不动的图只会让人困惑 */
    if (locale() === 'zh') {
      const box = code.createDiv({ cls: 'bz-sup-code-box' })
      const img = box.createEl('img', { cls: 'bz-sup-qr' })
      img.src = rewardCodeUrl
      img.alt = t('support.codeAlt')
      code.createDiv({ cls: 'bz-sup-ways', text: t('support.ways') })
    }

    const exits = code.createDiv({ cls: 'bz-sup-exits' })
    button(exits, {
      label: locale() === 'zh' ? t('support.sponsor') : t('support.title'),
      onClick: () => openExternalUrl(SPONSOR_URL),
    })
    exits.createSpan({ cls: 'bz-sup-exit-sep', text: '·' })
    button(exits, {
      label: t('support.star'),
      onClick: () => openExternalUrl(REPO_URL),
    })

    const box = root.createDiv({ cls: 'bz-sup-list' })
    const listHead = box.createDiv({ cls: 'bz-sup-list-hd' })
    listHead.createSpan({ cls: 'bz-sup-list-label', text: t('support.list') })
    this.countEl = listHead.createSpan({ cls: 'bz-sup-count', text: '0' })
    this.listEl = box.createDiv({ cls: 'bz-sup-list-body' })
    this.renderList()

    const foot = root.createDiv({ cls: 'bz-sup-foot' })
    foot.createSpan({ cls: 'bz-sup-note', text: t('support.note') })
    button(foot, { label: t('support.done'), variant: 'accent', onClick: () => this.close() })
  }

  /** 只换名单区：码、出口、页脚都不动，焦点也不会被抢走 */
  private renderList(): void {
    const host = this.listEl
    if (!host) return
    host.empty()

    const list = currentPatrons()
    const status: PatronsStatus = patronsStatus()
    if (this.countEl) this.countEl.textContent = String(list.length)

    if (list.length === 0) {
      if (status === 'loading') {
        host.createDiv({ cls: 'bz-sup-empty', text: t('support.loading') })
        return
      }
      if (status === 'failed') {
        const empty = host.createDiv({ cls: 'bz-sup-empty bz-sup-empty-failed' })
        empty.createSpan({ text: t('support.loadFailed') })
        button(empty, {
          label: t('support.retry'),
          size: 'sm',
          onClick: () => {
            host.empty()
            host.createDiv({ cls: 'bz-sup-empty', text: t('support.loading') })
            void refreshPatrons({ force: true }).then(() => this.renderList())
          },
        })
        return
      }
      host.createDiv({ cls: 'bz-sup-empty', text: t('support.empty') })
      return
    }

    /* 序号倒着排：名单按时间倒序存，最新一位是最大号——读起来像
       「第几位来过」，而不是「第几行」。 */
    const total = list.length
    const ol = host.createEl('ol', { cls: 'bz-sup-names' })
    list.forEach((it: Patron, i: number) => {
      this.renderItem(ol, it, total - i)
    })
  }

  private renderItem(host: HTMLElement, it: Patron, no: number): void {
    const item = host.createEl('li', { cls: 'bz-sup-item' })
    item.createSpan({ cls: 'bz-sup-no', text: String(no).padStart(2, '0') })

    const col = item.createDiv({ cls: 'bz-sup-who-col' })
    const row = col.createDiv({ cls: 'bz-sup-who-row' })
    row.createSpan({ cls: 'bz-sup-who', text: it.name })
    const meta = row.createSpan({ cls: 'bz-sup-meta' })
    meta.createSpan({ cls: 'bz-sup-amt', text: amountText(it.amount) })
    meta.createEl('time', { cls: 'bz-sup-when', text: formatRewardDate(it.date) })
    if (it.message !== undefined) col.createDiv({ cls: 'bz-sup-msg', text: it.message })
  }
}
