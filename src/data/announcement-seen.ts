/**
 * 六插件共用的公告已读记录（spec 8.3）。
 *
 * 文件：`<vault.configDir>/bz-announcement-seen.json`，结构 `{ "ids": ["…"] }`，
 * 最多保留最近 50 条（先进先出裁剪）。读写统一走 vault.adapter，不拼绝对路径。
 *
 * 口径：文件不存在 / 读失败 / JSON 坏 / `ids` 不是数组 → 当空数组；
 * 写共享文件失败不拦弹窗（本插件自己的兜底已读由调用方照旧写）。
 */

export const ANNOUNCEMENT_SEEN_FILE = 'bz-announcement-seen.json'
export const ANNOUNCEMENT_SEEN_LIMIT = 50

/** 最小读写接口：生产用 app.vault.adapter，测试用内存假 adapter */
export interface AnnouncementSeenAdapter {
  exists(path: string): Promise<boolean>
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
}

/** configDir（如 `.obsidian`）拼上文件名；configDir 为空时只给文件名 */
export function announcementSeenPath(configDir: string): string {
  const base = String(configDir ?? '').replace(/\/+$/, '')
  return base ? `${base}/${ANNOUNCEMENT_SEEN_FILE}` : ANNOUNCEMENT_SEEN_FILE
}

/** 读已读 id 列表；任何异常都退回空数组 */
export async function loadAnnouncementSeenIds(
  adapter: AnnouncementSeenAdapter,
  configDir: string,
): Promise<string[]> {
  const path = announcementSeenPath(configDir)
  let raw: string
  try {
    if (!(await adapter.exists(path))) return []
    raw = await adapter.read(path)
  } catch {
    return []
  }
  let doc: Record<string, unknown> | null
  try {
    doc = JSON.parse(raw) as Record<string, unknown> | null
  } catch {
    return []
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.ids)) return []
  const ids = (doc.ids as unknown[]).filter(
    (x): x is string => typeof x === 'string' && x.trim().length > 0,
  )
  return [...new Set(ids)]
}

/** 判已读：共享列表含该 id，或本插件自己的兜底已读 id 等于该 id */
export async function hasAnnouncementBeenSeen(
  adapter: AnnouncementSeenAdapter,
  configDir: string,
  id: string,
  fallbackId: string,
): Promise<boolean> {
  if (fallbackId && fallbackId === id) return true
  const ids = await loadAnnouncementSeenIds(adapter, configDir)
  return ids.includes(id)
}

/** 记已读：去重后追加，裁剪到 50 条；写失败静默（不拦弹窗） */
export async function markAnnouncementSeen(
  adapter: AnnouncementSeenAdapter,
  configDir: string,
  id: string,
): Promise<void> {
  try {
    const ids = await loadAnnouncementSeenIds(adapter, configDir)
    const next = [...ids.filter((x) => x !== id), id]
    const trimmed =
      next.length > ANNOUNCEMENT_SEEN_LIMIT
        ? next.slice(next.length - ANNOUNCEMENT_SEEN_LIMIT)
        : next
    await adapter.write(
      announcementSeenPath(configDir),
      JSON.stringify({ ids: trimmed }),
    )
  } catch {
    /* 共享文件写失败：本插件兜底已读由调用方照旧写，这里不抛 */
  }
}
