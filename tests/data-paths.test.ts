/**
 * 数据容器：默认库根 bz-bill，插件自己在里面分 storage / backup / inbox / attachments。
 * 这一层是纯字符串计算，不碰 Obsidian。
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DATA_ROOT,
  attachmentDirOf,
  backupDirOf,
  inboxDirOf,
  isScatteredLegacyDir,
  normalizeDataRoot,
  storeDirOf,
} from '../src/platform/data-paths'

describe('数据容器路径', () => {
  it('默认把所有东西收进库根 bz-bill 一个目录', () => {
    const root = normalizeDataRoot('')
    expect(root).toBe('bz-bill')
    expect(DEFAULT_DATA_ROOT).toBe('bz-bill')
    expect(storeDirOf(root)).toBe('bz-bill/storage')
    expect(backupDirOf(root)).toBe('bz-bill/backup')
    expect(inboxDirOf(root, '')).toBe('bz-bill/inbox')
    expect(attachmentDirOf(root, '')).toBe('bz-bill/attachments')
  })

  it('换数据目录后四个子目录跟着走', () => {
    const root = normalizeDataRoot('  My\\Bills  ')
    expect(root).toBe('My/Bills')
    expect(storeDirOf(root)).toBe('My/Bills/storage')
    expect(backupDirOf(root)).toBe('My/Bills/backup')
    expect(inboxDirOf(root, '')).toBe('My/Bills/inbox')
    expect(attachmentDirOf(root, '')).toBe('My/Bills/attachments')
  })

  it('用户显式指定的收件箱/附件路径照用，空串才跟随数据目录', () => {
    expect(inboxDirOf('bz-bill', '收件箱')).toBe('收件箱')
    expect(attachmentDirOf('bz-bill', '票据')).toBe('票据')
  })

  it('拒绝库根、绝对路径、上跳与点目录', () => {
    for (const bad of ['/', '', '..', '../x', 'a/../b', '/abs', '.obsidian/x', 'a//b']) {
      expect(normalizeDataRoot(bad)).toBe(DEFAULT_DATA_ROOT)
    }
  })

  it('认得出旧版散在库根的两个目录', () => {
    expect(isScatteredLegacyDir('bz-bill-inbox')).toBe(true)
    expect(isScatteredLegacyDir('bz-bill-attachments')).toBe(true)
    expect(isScatteredLegacyDir('收件箱')).toBe(false)
  })
})
