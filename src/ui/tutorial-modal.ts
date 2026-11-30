/**
 * 视频教程占位票根。
 *
 * bill 的教程还没录，先按 Reader 的「B 站 · 即将上线」口径给一张票根：
 * 位置在、文案实话实说、不送一个 404 给用户。
 */

import { Modal, type App } from 'obsidian'

import { REPO_URL, openExternalUrl } from '../data/links'
import { button } from './kit'

export class TutorialModal extends Modal {
  constructor(app: App) {
    super(app)
  }

  override onOpen(): void {
    this.modalEl.addClass('bz-tutorial-modal')
    this.titleEl.setText('视频教程')

    const ticket = this.contentEl.createDiv({ cls: 'bz-ticket' })
    ticket.createDiv({ cls: 'bz-ticket-kicker', text: 'B 站 · 即将上线' })
    ticket.createDiv({ cls: 'bz-ticket-title', text: '视频还在路上' })
    ticket.createDiv({
      cls: 'bz-ticket-desc',
      text: '这一版的教程还没录好。想先看怎么用，可以去 GitHub 仓库读说明。',
    })
    button(ticket, {
      label: '打开 GitHub',
      variant: 'ink',
      onClick: () => openExternalUrl(REPO_URL),
    })
  }

  override onClose(): void {
    this.contentEl.empty()
  }
}
