/**
 * 设置页品牌头（2026-12-02 与 bz Reader / bz Review 同款）。
 *
 * 一行交代：铜底收据图标 + 插件名 + 版本 + 授权徽章 + 五个出口
 * （GitHub / 视频教程 / QQ 群 / 支持作者 / 更新日志）。
 *
 * 图标与群号都从纯模块取（`brand-icons` / `data/links`），这样更新日志页脚
 * 能共用同一份，渲染测试也不必拉起宿主。
 *
 * B 站教程与 QQ 群是中文生态入口，只在简体中文界面渲染；英文界面只留
 * GitHub、支持作者、更新日志。
 */

import { Notice } from 'obsidian'

import { currentQqGroupNumber } from '../data/changelog'
import { REPO_URL, openExternalUrl, videoTutorialUrl } from '../data/links'
import { isChineseUI, t } from '../i18n/strings'
import { isPaid, licenseTierText } from '../license/entitlement'
import type BzBillPlugin from '../main'
import { BRAND_ICONS } from './brand-icons'
import { ChangelogModal } from './changelog-modal'
import { SupportModal } from './support-modal'
import { setHtml } from './dom'

async function copyQqNumber(): Promise<void> {
  const number = currentQqGroupNumber()
  try {
    await navigator.clipboard.writeText(number)
    new Notice(t('about.qqCopied', { num: number }))
  } catch {
    new Notice(t('about.qqNumber', { num: number }))
  }
}

/** 徽标只表示本插件自己的授权状态，不拿在线赞助名单冒充「已激活」 */
function badgeText(): string {
  return licenseTierText()
}

interface AboutLink {
  label: string
  icon: string
  onClick: () => void
  /** 额外往按钮里塞内容（QQ 群号） */
  extra?: (host: HTMLElement) => void
}

export function renderAboutBar(page: HTMLElement, plugin: BzBillPlugin): void {
  const bar = page.createDiv({ cls: 'bzs-setgrp wide bzs-about' })
  /* 「关于」两个字留给读屏：屏幕上的标题由品牌名承担 */
  bar.createEl('h3', { text: t('about.bar') })
  const logo = bar.createSpan({ cls: 'bzs-about-logo' })
  setHtml(logo, BRAND_ICONS.receipt)
  const brand = bar.createSpan({ cls: 'bzs-about-t' })
  /* 品牌名固定小写 bz：这是商标写法，不按句首大写规则改 */
  const brandName = brand.createEl('b')
  brandName.textContent = ['bz', 'Bill'].join(' ')
  brand.createSpan({ cls: 'bzs-about-ver', text: `v${plugin.manifest.version}` })
  const tier = badgeText()
  if (tier !== '') {
    /* 基础版退成中性线框、不画铜印；付费版一枚铜印 + 文字，长昵称用省略号收在胶囊里 */
    const paid = isPaid()
    const badge = bar.createSpan({ cls: `bzs-about-badge${paid ? '' : ' is-base'}` })
    if (paid) badge.createSpan({ cls: 'seal', text: '✦' })
    badge.createSpan({ cls: 'bzs-about-badgetx', text: tier })
  }
  bar.createSpan({ cls: 'sp' })

  const links: AboutLink[] = [
    { label: 'GitHub', icon: BRAND_ICONS.github, onClick: () => openExternalUrl(REPO_URL) },
    /* 视频教程是中文片子，QQ 群是中文生态。两者只在简体中文界面出现 */
    ...(isChineseUI()
      ? [
          {
            label: t('about.video'),
            icon: BRAND_ICONS.bili,
            onClick: () => openExternalUrl(videoTutorialUrl()),
          },
          {
            label: t('about.qq'),
            icon: BRAND_ICONS.qq,
            onClick: () => void copyQqNumber(),
            extra: (host: HTMLElement) => {
              host.createEl('i', { text: currentQqGroupNumber() })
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

  const list = bar.createSpan({ cls: 'bzs-about-links' })
  links.forEach((item, index) => {
    if (index > 0) list.createSpan({ cls: 'dot' })
    const button = list.createEl('button', { cls: 'bzs-about-link' })
    button.type = 'button'
    const iconSpan = button.createSpan({ cls: 'bzs-about-ic' })
    // BRAND_ICONS 已经是完整的 <svg>。以前在外面再套一层 svg，外层没有
    // 尺寸、内层又被 CSS 命中两次，图标和文字就错开了；直接插一层即可。
    setHtml(iconSpan, item.icon)
    button.createEl('b', { text: item.label })
    item.extra?.(button)
    button.addEventListener('click', item.onClick)
  })
}
