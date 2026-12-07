/**
 * 附属数据清理（IO 层）。
 *
 * 账本主数据走 repo；散在容器里的 AI 缓存、对话记录、附件原图由这里收。
 * 删除失败不抛：清账本不能因为一张图删不掉就整体中断，失败项用返回值报上来，
 * 上层据此决定要不要提示用户再清一次。
 */

import type { DataAdapter } from 'obsidian'

import type { AuxiliaryCleaner, AuxReport } from '../core/store/clear-ledger'

/** 附属数据路径：AI 缓存文件、对话记录文件、附件原图目录 */
export interface AuxPaths {
  aiCache: string
  chatSessions: string
  attachments: string
}

async function pathExists(adapter: DataAdapter, path: string): Promise<boolean> {
  try {
    return await adapter.exists(path)
  } catch {
    return false
  }
}

/**
 * 删一个附属文件。目标本来就不存在算已清掉；删不掉返回 false，不抛错。
 */
export async function removeAuxFile(adapter: DataAdapter, path: string): Promise<boolean> {
  if (!(await pathExists(adapter, path))) return true
  try {
    await adapter.remove(path)
    return true
  } catch {
    return false
  }
}

/**
 * 递归删一个附属目录（附件原图按月分目录，整棵树收掉）。
 * 目录不存在算已清掉；删不掉返回 false，不抛错。
 */
export async function removeAuxDir(adapter: DataAdapter, dir: string): Promise<boolean> {
  if (!(await pathExists(adapter, dir))) return true
  try {
    await adapter.rmdir(dir, true)
    return true
  } catch {
    return false
  }
}

/**
 * 清空账本时连带清理附属数据的平台实现。
 *
 * 三项并行收：AI 缓存文件、对话记录文件、附件原图目录；单项失败只在
 * 报告里标 false，不影响其余两项，也不抛错打断清账本。
 */
export class AuxCleaner implements AuxiliaryCleaner {
  constructor(
    private readonly adapter: DataAdapter,
    private readonly paths: AuxPaths,
  ) {}

  async clearAuxiliary(): Promise<AuxReport> {
    const [aiCache, chat, attachments] = await Promise.all([
      removeAuxFile(this.adapter, this.paths.aiCache),
      removeAuxFile(this.adapter, this.paths.chatSessions),
      removeAuxDir(this.adapter, this.paths.attachments),
    ])
    return { aiCache, chat, attachments }
  }
}
