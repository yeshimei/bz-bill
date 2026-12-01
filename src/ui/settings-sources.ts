/**
 * 设置页「我的来源」：列表、启停、编辑、删除。
 *
 * 自建来源存设置而不是账本：它是「怎么读文件」的规则，跟着账本同步到
 * 另一台设备只会让那边读到不认识的列映射。删除/停用都不动已导入的账。
 */

import { Setting } from 'obsidian'

import type { CustomSourceProfile } from '../core/ingest/profile'
import { SOURCE_PRESETS, profileFromPreset } from '../core/ingest/presets'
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

  renderPresets(container, plugin, save)

  new Setting(container).addButton((button) => {
    button.setButtonText(t('src.add'))
    button.setCta()
    button.onClick(() => openEditor(null))
  })
}

/**
 * 预设库：默认收在 `<details>` 里。
 *
 * 36 条预设平铺会把设置页拉得很长；用户真正要找的是自己那一家，
 * 分组 + 折叠比搜索框更快。已添加的显示成「已添加」且不可重复点。
 */
function renderPresets(
  container: HTMLElement,
  plugin: BzBillPlugin,
  save: (next: CustomSourceProfile[]) => Promise<void>,
): void {
  if (SOURCE_PRESETS.length === 0) return

  const details = container.createEl('details', { cls: 'bz-presets' })
  details.createEl('summary', {
    cls: 'bz-presets-summary',
    text: `${t('src.preset.title')} · ${SOURCE_PRESETS.length}`,
  })
  const note = details.createDiv({ cls: 'bz-preview-note' })
  note.createSpan({ cls: 'bz-preview-note-text', text: t('src.preset.desc') })

  const sampleCount = SOURCE_PRESETS.filter((preset) => preset.evidence === 'sample').length
  const verifiedNote = details.createDiv({ cls: 'bz-preset-verified-note' })
  verifiedNote.setText(t('src.preset.verifiedOnly', { n: sampleCount }))

  const addRegion = (region: 'cn' | 'intl'): void => {
    const presets = SOURCE_PRESETS.filter((preset) => preset.region === region)
    const group = details.createDiv({ cls: 'bz-preset-group' })

    const head = group.createDiv({ cls: 'bz-preset-head' })
    head.createSpan({
      cls: 'bz-preset-title',
      text: `${region === 'cn' ? t('src.preset.cn') : t('src.preset.intl')} · ${presets.length}`,
    })
    const addAll = head.createEl('button', { cls: 'bz-btn bz-btn-sm', text: t('src.preset.addAll') })
    addAll.addEventListener('click', () => {
      const have = new Set(plugin.settings.customSources.map((item) => item.id))
      // 只批量加「有真实样本核对」的：没核过的列名批量加进去只会互相抢文件
      const missing = presets.filter(
        (preset) => preset.evidence === 'sample' && !have.has(profileFromPreset(preset).id),
      )
      if (missing.length === 0) return
      void save([...plugin.settings.customSources, ...missing.map(profileFromPreset)])
    })

    for (const preset of presets) {
      const row = group.createDiv({ cls: 'bz-preset-row' })
      const label = row.createDiv({ cls: 'bz-preset-label' })
      label.createSpan({ cls: 'bz-preset-name', text: preset.name })
      label.createSpan({
        cls: `bz-preset-badge is-${preset.evidence}`,
        text:
          preset.evidence === 'sample'
            ? t('src.preset.evidence.sample')
            : t('src.preset.evidence.docs'),
      })

      const id = profileFromPreset(preset).id
      const added = plugin.settings.customSources.some((item) => item.id === id)
      const button = row.createEl('button', {
        cls: 'bz-btn bz-btn-sm',
        text: added ? t('src.preset.added') : t('src.preset.add'),
      })
      if (added) {
        button.disabled = true
        continue
      }
      button.addEventListener('click', () => {
        if (plugin.settings.customSources.some((item) => item.id === id)) return
        void save([...plugin.settings.customSources, profileFromPreset(preset)])
      })
    }
  }

  addRegion('cn')
  addRegion('intl')
}
