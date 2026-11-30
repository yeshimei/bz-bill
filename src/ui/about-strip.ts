/**
 * 设置页「关于」横条。
 *
 * 与 bz Reader 同一排信息：版本、版本徽标、GitHub / 视频教程 / QQ 群 /
 * 支持作者 / 更新日志。图标与群号都从纯模块取（`brand-icons` / `data/links`），
 * 这样更新日志页脚能共用同一份，渲染测试也不必拉起宿主。
 *
 * 2026-11-30 与 Reader 对齐：B 站教程与 QQ 群是中文生态入口，只在简体中文
 * 界面渲染；英文界面只留 GitHub、支持作者、更新日志。
 */

import { Notice } from 'obsidian'

import { QQ_GROUP_NUMBER, REPO_URL, openExternalUrl } from '../data/links'
import { isChineseUI, t } from '../i18n/strings'
import { isPaid, licenseTierText } from '../license/entitlement'
import type BzBillPlugin from '../main'
import { BRAND_ICONS } from './brand-icons'
import { ChangelogModal } from './changelog-modal'
import { SupportModal } from './support-modal'
import { setSvg } from './dom'

export { QQ_GROUP_NUMBER }

async function copyQqNumber(): Promise<void> {
  try {
    await navigator.clipboard.writeText(QQ_GROUP_NUMBER)
    new Notice(t('about.qqCopied', { num: QQ_GROUP_NUMBER }))
  } catch {
    new Notice(t('about.qqNumber', { num: QQ_GROUP_NUMBER }))
  }
}

/** 徽标只表示本插件自己的授权状态，不拿在线赞助名单冒充「已激活」 */
function badgeText(): string {
  return isPaid() ? licenseTierText() : ''
}

interface AboutLink {
  label: string
  icon: string
  onClick: () => void
  /** 额外往按钮里塞内容（QQ 群号） */
  extra?: (host: HTMLElement) => void
}

export function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  const bar = page.createDiv({ cls: 'bz-about-strip' })
  bar.createSpan({ cls: 'bz-about-title', text: t('about.bar') })
  bar.createSpan({ cls: 'bz-about-ver', text: `v${plugin.manifest.version}` })
  const tier = badgeText()
  if (tier !== '') {
    const badge = bar.createSpan({ cls: 'bz-about-badge', text: tier })
    badge.setAttribute('title', t('about.license'))
  }
  bar.createDiv({ cls: 'bz-about-sp' })

  const links: AboutLink[] = [
    { label: 'GitHub', icon: BRAND_ICONS.github, onClick: () => openExternalUrl(REPO_URL) },
    /* 视频教程还没录；QQ 群是中文生态。两者只在简体中文界面出现 */
    ...(isChineseUI()
      ? [
          {
            label: t('about.video'),
            icon: BRAND_ICONS.bili,
            onClick: () => new Notice(t('tutorial.soon'), 6000),
          },
          {
            label: t('about.qq'),
            icon: BRAND_ICONS.qq,
            onClick: () => void copyQqNumber(),
            extra: (host: HTMLElement) => {
              host.createSpan({ cls: 'bz-about-num', text: QQ_GROUP_NUMBER })
            },
          },
        ]
      : []),
    {
      label: t('about.support'),
      icon: BRAND_ICONS.heart,
      onClick: () => new SupportModal(plugin.app).open(),
    },
    {
      label: t('about.changelog.name'),
      icon: BRAND_ICONS.clock,
      onClick: () => new ChangelogModal(plugin.app).open(),
    },
  ]

  links.forEach((item, index) => {
    if (index > 0) bar.createSpan({ cls: 'bz-about-dot', text: '·' })
    const button = bar.createEl('button', { cls: 'bz-about-link' })
    button.type = 'button'
    const iconSpan = button.createSpan({ cls: 'bz-about-icon' })
    const svg = createSvg('svg') as SVGElement
    svg.setAttribute('viewBox', '0 0 24 24')
    setSvg(svg, item.icon)
    iconSpan.appendChild(svg)
    button.createSpan({ text: item.label })
    item.extra?.(button)
    button.addEventListener('click', item.onClick)
  })
}
