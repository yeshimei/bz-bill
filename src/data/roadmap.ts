/**
 * bzr-data.json 在线数据（更新日志页的统计卡用）。
 *
 * 三视图（路线图 / 功能建议 / 问题反馈）已在 1.2.2 移除，现在只从这份数据里
 * 取统计卡人数；拉取与缓存逻辑保留，内存缓存，打开窗时刷一次。
 */

import { requestUrl } from 'obsidian'

import { fetchFirstValid, withBust } from '../license/remote-source'
import type { SourceId } from '../license/remote-source'

const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz/master/docs/bzr-data.json'
const GITEE_RAW = 'https://gitee.com/ntbl/bz/raw/master/docs/bzr-data.json'
const PROXY = 'https://ghproxy.net/' + GITHUB_RAW

const URLS: Record<SourceId, string> = {
  github: GITHUB_RAW,
  proxy: PROXY,
  gitee: GITEE_RAW,
}

type Status = 'idle' | 'loading' | 'ready' | 'failed'
let doc: unknown = null
let status: Status = 'idle'
let inflight: Promise<boolean> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function onRoadmapChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function currentRoadmapDoc(): unknown {
  return doc
}

export function roadmapStatus(): Status {
  return status
}

function acceptable(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return false
    const value = parsed as Record<string, unknown>
    // 三视图已移除，界面只剩统计卡；旧数据里的 roadmap / feedback 认，只带 stats 的也认。
    return Array.isArray(value.roadmap) || Array.isArray(value.feedback) || typeof value.stats === 'object'
  } catch {
    return false
  }
}

export async function refreshRoadmap(force = false): Promise<boolean> {
  if (inflight !== null) return inflight
  if (!force && doc !== null) return false

  status = 'loading'
  notify()
  inflight = (async () => {
    try {
      const got = await fetchFirstValid(
        async (source, timeoutMs) => {
          try {
            const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs))
            const req = requestUrl({ url: withBust(URLS[source]), method: 'GET', throw: false }).then(
              (response) =>
                response !== undefined && response.status >= 200 && response.status < 300
                  ? response.text
                  : null,
            )
            return await Promise.race([req, timeout])
          } catch {
            return null
          }
        },
        acceptable,
      )
      if (got === null) {
        status = doc === null ? 'failed' : status
        notify()
        return false
      }
      doc = JSON.parse(got.text) as unknown
      status = 'ready'
      notify()
      return true
    } finally {
      inflight = null
    }
  })()
  return inflight
}
