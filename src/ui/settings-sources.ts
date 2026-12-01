/**
 * 设置页「我的来源」：列表、启停、编辑、删除。
 *
 * 自建来源存设置而不是账本：它是「怎么读文件」的规则，跟着账本同步到
 * 另一台设备只会让那边读到不认识的列映射。删除/停用都不动已导入的账。
 */

import { Setting } from 'obsidian'

import type { CustomSourceProfile } from '../core/ingest/profile'
import type { MsgKey } from '../i18n/strings'
import type BzBillPlugin from '../main'
import { confirmAction } from './confirm-modal'
import { SourceEditorModal } from './source-editor-modal'
import { t } from '../i18n/strings'

const SHAPE_KEYS: Record<CustomSourceProfile['amountShape'], MsgKey> = {
  single: 'src.shape.single',
  'debit-credit': 'src.shape.debit-credit',
  'outflow-inflow': 'src.shape.outflow-inflow',
}

function describe(profile: CustomSourceProfile): string {
  const state = profile.enabled ? t('src.enabled') : t('src.disabled')
  return `${state} · ${t(SHAPE_KEYS[profile.amountShape])} · ${t(`src.sign.${profile.amountSign}`)}`
}

export function renderSourceList(
  container: HTMLElement,
  plugin: BzBillPlugin,
  rerender: () => void,
): void {
  const hint = container.createDiv({ cls: 'bz-preview-note' })
  hint.createSpan({ cls: 'bz-preview-note-text', text: t('src.listHint') })

  const list = plugin.settings.customSources
  if (list.length === 0) {
    const empty = container.createDiv({ cls: 'bz-preview-note' })
    empty.createSpan({ cls: 'bz-preview-note-text', text: t('src.listEmpty') })
  }

  const save = async (next: CustomSourceProfile[]): Promise<void> => {
    plugin.settings.customSources = next
    await plugin.saveSettings()
    rerender()
  }

  const openEditor = (existing: CustomSourceProfile | null): void => {
    new SourceEditorModal(plugin.app, existing, null, (profile) => {
      const rest = plugin.settings.customSources.filter((item) => item.id !== profile.id)
      void save([...rest, profile])
    }).open()
  }

  for (const profile of list) {
    new Setting(container)
      .setName(profile.name)
      .setDesc(describe(profile))
      .addButton((button) => {
        button.setButtonText(t('src.edit')).onClick(() => openEditor(profile))
      })
      .addButton((button) => {
        button.setButtonText(profile.enabled ? t('src.disable') : t('src.enable'))
        button.onClick(() => {
          const next = list.map((item) =>
            item.id === profile.id ? { ...item, enabled: !item.enabled } : item,
          )
          void save(next)
        })
      })
      .addButton((button) => {
        button.setButtonText(t('common.delete'))
        button.setWarning()
        button.onClick(async () => {
          const ok = await confirmAction(plugin.app, {
            title: t('common.delete'),
            body: t('src.confirmDelete', { name: profile.name }),
            confirmLabel: t('common.delete'),
            danger: true,
          })
          if (!ok) return
          await save(list.filter((item) => item.id !== profile.id))
        })
      })
  }

  new Setting(container).addButton((button) => {
    button.setButtonText(t('src.add'))
    button.setCta()
    button.onClick(() => openEditor(null))
  })
}
