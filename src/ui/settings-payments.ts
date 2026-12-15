/**
 * 设置页「付款方式」列表：预置 6 条常用项，可新增、改名、停用 / 启用、
 * 删除，也可一键补回常用预设。
 *
 * 列表存设置（data.json）而不是账本：它是「记账时能选哪些付款方式」的
 * 选项表；已记的账里存的是当时选中的名字，停用 / 删除 / 改名都不回溯。
 */

import { Notice, Setting } from 'obsidian'

import {
  addPaymentMethod,
  removePaymentMethod,
  renamePaymentMethod,
  restorePresetPaymentMethods,
  setPaymentMethodEnabled,
  validatePaymentMethodName,
  type PaymentMethod,
} from '../core/payment/methods'
import type BzBillPlugin from '../main'
import { t } from '../i18n/strings'
import { confirmAction } from './confirm-modal'
import { NamePromptModal, listNameProblem } from './name-prompt-modal'

export function renderPaymentMethods(
  container: HTMLElement,
  plugin: BzBillPlugin,
  rerender: () => void,
): void {
  const list = plugin.settings.paymentMethods
  container.createDiv({
    cls: 'bz-set-note',
    text: list.length === 0 ? t('settings.payment.empty') : t('settings.payment.hint'),
  })

  const save = async (next: PaymentMethod[], notice?: string): Promise<void> => {
    plugin.settings.paymentMethods = next
    // 记住的「上次用的付款方式」已经不在列表里就清掉；停用不算删除，留着
    if (!next.some((item) => item.name === plugin.settings.lastPaymentMethod)) {
      plugin.settings.lastPaymentMethod = ''
    }
    await plugin.saveSettings()
    if (notice !== undefined) new Notice(notice)
    rerender()
  }

  const openEditor = (index: number | null): void => {
    const existing = index === null ? null : (list[index] ?? null)
    new NamePromptModal(plugin.app, {
      title: t(existing === null ? 'settings.payment.addTitle' : 'settings.payment.renameTitle'),
      label: t('settings.payment.nameLabel'),
      hint: t('settings.payment.nameHint'),
      initial: existing?.name ?? '',
      placeholder: t('settings.payment.placeholder'),
      saveLabel: t(existing === null ? 'common.add' : 'common.save'),
      validate: (value) =>
        listNameProblem(
          validatePaymentMethodName(value, plugin.settings.paymentMethods, index ?? -1),
          t('settings.payment.subject'),
        ),
      onSave: (value) => {
        void (async () => {
          if (existing === null) {
            await save(
              addPaymentMethod(plugin.settings.paymentMethods, value),
              t('settings.list.added', { name: value }),
            )
            return
          }
          // 改名的正好是「上次用的」：记忆跟着改成新名字，下次记账仍默认选中
          const memories = plugin.settings.lastPaymentMethod === existing.name
          plugin.settings.paymentMethods = renamePaymentMethod(
            plugin.settings.paymentMethods,
            index ?? -1,
            value,
          )
          if (memories) plugin.settings.lastPaymentMethod = value
          await save(plugin.settings.paymentMethods, t('settings.list.renamed', { name: value }))
        })()
      },
    }).open()
  }

  const remove = async (index: number): Promise<void> => {
    const method = list[index]
    if (method === undefined) return
    const ok = await confirmAction(plugin.app, {
      title: t('settings.payment.deleteTitle'),
      body: t('settings.payment.deleteBody', { name: method.name }),
      confirmLabel: t('common.delete'),
      danger: true,
      icon: 'trash',
    })
    if (!ok) return
    await save(
      removePaymentMethod(plugin.settings.paymentMethods, index),
      t('settings.list.deleted', { name: method.name }),
    )
  }

  list.forEach((method, index) => {
    new Setting(container)
      .setName(method.name)
      .setDesc(
        `${t(method.preset ? 'settings.payment.tag.preset' : 'settings.payment.tag.custom')}${
          method.enabled ? '' : ` · ${t('settings.list.disabled')}`
        }`,
      )
      .addToggle((toggle) => {
        toggle.setValue(method.enabled).onChange((value) => {
          void save(setPaymentMethodEnabled(plugin.settings.paymentMethods, index, value))
        })
      })
      .addButton((btn) => {
        btn.setButtonText(t('settings.list.rename')).onClick(() => openEditor(index))
      })
      .addButton((btn) => {
        btn.setButtonText(t('common.delete'))
        btn.setClass('mod-warning')
        btn.onClick(() => void remove(index))
      })
  })

  // 组底操作：恢复常用预设（补回缺失项）+ 添加付款方式
  new Setting(container)
    .addButton((btn) => {
      btn.setButtonText(t('settings.payment.restore')).onClick(() => {
        const result = restorePresetPaymentMethods(plugin.settings.paymentMethods)
        if (result.added === 0) {
          new Notice(t('settings.payment.restoreNone'))
          return
        }
        void save(result.list, t('settings.payment.restored', { n: result.added }))
      })
    })
    .addButton((btn) => {
      btn.setButtonText(t('settings.payment.add'))
      btn.setCta()
      btn.onClick(() => openEditor(null))
    })
}
