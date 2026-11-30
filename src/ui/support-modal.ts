/**
 * 支持作者弹窗 —— 与 bz Reader 的赞赏窗同一张「纸」。
 *
 * 版式（米白纸、金色、题赠、赞赏码、成为赞助人 / 给个 Star、倒排留名名单、
 * 底部金弧）逐项照 Reader 的 core/reward-dialog.ts + reward-dialog.css；
 * 只有仓库链接按本插件换成 bz-bill。
 */

import { Modal, type App } from 'obsidian'

import {
  currentPatrons,
  onPatronsChange,
  patronsStatus,
  refreshPatrons,
  type Patron,
  type PatronsStatus,
} from '../data/patrons'
import { REPO_URL, SPONSOR_URL, formatRewardDate, openExternalUrl } from '../data/links'
import rewardCodeUrl from './assets/reward-code.png'

const FOOT_ARC =
  '<svg viewBox="0 0 520 64" preserveAspectRatio="none" aria-hidden="true">' +
  '<path d="M0,27 C140,0 380,0 520,27 L520,64 L0,64 Z" fill="#f3e8cf"/>' +
  '<path d="M0,27 C140,0 380,0 520,27" fill="none" stroke="rgba(189,148,64,.3)" stroke-width="0.7"/>' +
  '</svg>'

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderList(names: readonly Patron[], status: PatronsStatus): HTMLElement {
  if (names.length > 0) {
    const ol = document.createElement('ol')
    ol.className = 'bz-rw-names'
    ol.innerHTML = names
      .map((it, i) => {
        const no = String(names.length - i).padStart(2, '0')
        const msg = it.message ? `<p class="bz-rw-msg">${escapeHtml(it.message)}</p>` : ''
        const amt =
          typeof it.amount === 'number'
            ? `<span class="bz-rw-amt"><i>¥</i>${it.amount}</span>`
            : '<span class="bz-rw-amt bz-rw-amt-text">赞助人</span>'
        return `<li>
          <div class="bz-rw-no">${no}</div>
          <div>
            <div class="bz-rw-who-row">
              <div class="bz-rw-who">${escapeHtml(it.name)}</div>
              <div class="bz-rw-meta">${amt}<span class="bz-rw-when">${escapeHtml(formatRewardDate(it.date))}</span></div>
            </div>
            ${msg}
          </div>
        </li>`
      })
      .join('')
    return ol
  }

  const note = document.createElement('div')
  note.className = 'bz-rw-empty'
  note.innerHTML = '<div class="bz-rw-mark"></div>'
  const p = document.createElement('p')
  p.textContent =
    status === 'loading'
      ? '名单加载中…'
      : status === 'failed'
        ? '名单没加载出来'
        : '还没有人打赏。'
  note.appendChild(p)
  if (status === 'failed') {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'bz-rw-retry'
    retry.dataset.role = 'rwretry'
    retry.textContent = '重试'
    note.appendChild(retry)
  }
  return note
}

export class SupportModal extends Modal {
  private off: () => void = () => undefined
  private listEl: HTMLElement | null = null
  private countEl: HTMLElement | null = null

  constructor(app: App) {
    super(app)
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-rw-modal')
    this.modalEl.addClass('bz-overlay-popup')

    const root = document.createElement('div')
    root.className = 'bz-rw'

    const close = document.createElement('button')
    close.className = 'bz-rw-close'
    close.type = 'button'
    close.setAttribute('aria-label', '关闭')
    close.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" ' +
      'stroke-width="1.3" stroke-linecap="round"><path d="M1 1l11 11M12 1L1 12"/></svg>'
    close.addEventListener('click', () => this.close())
    root.appendChild(close)

    const head = document.createElement('div')
    head.className = 'bz-rw-head'
    head.innerHTML =
      '<div class="bz-rw-kicker">支持作者</div>' +
      '<p class="bz-rw-lead">这个插件和这些教程都是一个人在做。</p>'
    root.appendChild(head)

    const code = document.createElement('div')
    code.className = 'bz-rw-code'
    const box = document.createElement('div')
    box.className = 'bz-rw-code-box'
    const img = document.createElement('img')
    img.src = rewardCodeUrl
    img.alt = '微信赞赏码'
    box.appendChild(img)
    code.appendChild(box)
    const ways = document.createElement('p')
    ways.className = 'bz-rw-ways'
    ways.textContent = '微信扫码'
    code.appendChild(ways)

    const exits = document.createElement('p')
    exits.className = 'bz-rw-exits'
    const sponsor = document.createElement('button')
    sponsor.type = 'button'
    sponsor.className = 'bz-rw-sponsor-link'
    sponsor.textContent = '成为赞助人'
    sponsor.addEventListener('click', () => openExternalUrl(SPONSOR_URL))
    const sep = document.createElement('span')
    sep.className = 'bz-rw-exit-sep'
    sep.textContent = '·'
    const star = document.createElement('button')
    star.type = 'button'
    star.className = 'bz-rw-sponsor-link'
    star.textContent = '给个 Star'
    star.addEventListener('click', () => openExternalUrl(REPO_URL))
    exits.append(sponsor, sep, star)
    code.appendChild(exits)
    root.appendChild(code)

    const list = document.createElement('div')
    list.className = 'bz-rw-list'
    list.dataset.role = 'rwlist'
    const listHead = document.createElement('div')
    listHead.className = 'bz-rw-list-hd'
    listHead.createSpan({ text: '支持者' })
    this.countEl = listHead.createSpan({ cls: 'bz-rw-list-count', text: String(currentPatrons().length) })
    list.appendChild(listHead)
    this.listEl = document.createElement('div')
    list.appendChild(this.listEl)
    this.listEl.appendChild(renderList(currentPatrons(), patronsStatus()))
    root.appendChild(list)

    const foot = document.createElement('div')
    foot.className = 'bz-rw-foot'
    foot.createSpan({ cls: 'bz-rw-foot-note', text: '打赏后会出现在这份名单里。' })
    const done = document.createElement('button')
    done.type = 'button'
    done.className = 'bz-rw-done'
    done.textContent = '知道了'
    done.addEventListener('click', () => this.close())
    foot.appendChild(done)
    root.appendChild(foot)

    this.contentEl.appendChild(root)

    const paint = (): void => {
      if (this.countEl !== null) this.countEl.textContent = String(currentPatrons().length)
      if (this.listEl === null) return
      this.listEl.replaceChildren(renderList(currentPatrons(), patronsStatus()))
    }
    root.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-role="rwretry"]')) {
        void refreshPatrons({ force: true }).then(paint)
      }
    })
    this.off = onPatronsChange(paint)
    void refreshPatrons().then(paint)
  }

  override onClose(): void {
    this.off()
    this.off = () => undefined
    this.listEl = null
    this.contentEl.empty()
  }
}
