/**
 * 失败行查看：解析不了的行不能只给一个数字。
 *
 * 「第 3、7、9 行没看懂」对用户毫无帮助——他需要看到那几行原文，
 * 才知道是金额格式、编码、还是合并单元格的问题，也才能手动补一笔。
 */

import { Modal, Notice } from 'obsidian'

import type { ImportBatch, RawRecord } from '../core/model/types'
import type BzBillPlugin from '../main'
import { button } from './kit'

export class FailureListModal extends Modal {
  private readonly plugin: BzBillPlugin
  private readonly batch: ImportBatch
  private readonly failedRows: number[]

  constructor(app: BzBillPlugin['app'], plugin: BzBillPlugin, batch: ImportBatch, failedRows: number[]) {
    super(app)
    this.plugin = plugin
    this.batch = batch
    this.failedRows = failedRows
  }

  override async onOpen(): Promise<void> {
    this.modalEl.addClass('bz-detail-modal')
    this.contentEl.addClass('bz-entry', 'bz-detail')
    await this.render()
  }

  private async render(): Promise<void> {
    const root = this.contentEl
    root.empty()

    root.createDiv({ cls: 'bz-entry-title', text: `没看懂的 ${this.failedRows.length} 行` })
    root.createDiv({
      cls: 'bz-set-note',
      text: '这些行没有进入账本，不影响其它行入库。可以照着原文手动补一笔，或者修好源文件后重导。',
    })

    const records = await this.plugin.repo.getRawRecords(this.batch.id)
    const byRow = new Map<number, RawRecord>()
    for (const record of records) byRow.set(record.rowNo, record)

    if (records.length === 0) {
      root.createDiv({
        cls: 'bz-set-note',
        text: '原始行已经被清理（受「原始账单保留天数」控制），只能回到源文件看。',
      })
    }

    const list = root.createDiv({ cls: 'bz-fail-list' })
    const rows = this.failedRows.slice(0, 200)
    for (const rowNo of rows) {
      const record = byRow.get(rowNo)
      const item = list.createDiv({ cls: 'bz-fail-row' })
      item.createSpan({ cls: 'bz-fail-no', text: `第 ${rowNo} 行` })
      item.createSpan({
        cls: 'bz-fail-text',
        text: record?.rawText ?? '（没有保存原始行）',
      })
      if (record !== undefined) {
        const copy = item.createEl('button', { cls: 'bz-btn bz-btn-sm bz-btn-quiet', text: '复制' })
        copy.type = 'button'
        copy.addEventListener('click', () => {
          void navigator.clipboard.writeText(record.rawText).then(
            () => new Notice('已复制这一行'),
            () => new Notice('复制失败'),
          )
        })
      }
    }

    if (this.failedRows.length > rows.length) {
      root.createDiv({ cls: 'bz-muted', text: `只列出前 ${rows.length} 行（共 ${this.failedRows.length} 行）` })
    }

    const foot = root.createDiv({ cls: 'bz-entry-foot' })
    const btns = foot.createDiv({ cls: 'bz-entry-btns' })
    button(btns, {
      label: '手动补一笔',
      variant: 'ink',
      onClick: () => {
        this.close()
        this.plugin.openEntryModal('manual')
      },
    })
    button(btns, { label: '关闭', onClick: () => this.close() })
  }
}
