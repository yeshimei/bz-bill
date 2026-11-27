/**
 * 停用名单的下载通道（IO 层）。
 *
 * core 的 `license/revoked` 不 import obsidian，所以真正的 `requestUrl`
 * 在这里注入。为什么不用 `fetch`：Obsidian 渲染进程有 CORS 限制，GitHub raw
 * 与码云 raw 都不带 CORS 头，`fetch` 会被浏览器拦掉；`requestUrl` 走主进程。
 */

import { requestUrl } from 'obsidian'

import type { RevokedHttp } from '../license/revoked'

/** 拉一条 URL 的文本；超时、非 2xx、抛错一律返回 null（= 这次没结论） */
export function createRevokedHttp(): RevokedHttp {
  return async (url: string, timeoutMs: number): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      })
      const req = requestUrl({ url, method: 'GET', throw: false })
        .then((resp) => {
          if (!resp || resp.status < 200 || resp.status >= 300) return null
          return resp.text
        })
        .catch(() => null)
      return await Promise.race([req, timeout])
    } catch {
      return null
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }
}
