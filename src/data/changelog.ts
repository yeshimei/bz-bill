/* ============================================================
 * bz bill · 在线更新日志（src/data/changelog.ts）
 *
 * 日志不内置在包里：它和 bz / bz Reader 共用 bz 主仓 `docs/bzr-data.json`
 * 这一份公开数据，各取各的字段（bz 读 `changelog`、Reader 读
 * `reviewChangelog`、本插件读 `billChangelog`）。改文案只改那个文件、推一次。
 *
 * 三条源按优先级 GitHub → 反代 → 码云，与另外两个插件同一套。
 * 单请求 15 秒封顶；URL 带 `?t=` 绕 CDN 缓存。
 *
 * 缓存口径（作者 2026-11-29 定）：**只有拿到合法内容才写 24 小时时间戳**。
 * 没拉到（断网 / 三条源都不通 / 主仓还没有 billChangelog 这个字段）就什么都
 * 不写，下次启动接着试——否则一次断网会让日志空一整天。
 *
 * 解析端对远端内容一律不信任：整份不是对象、`billChangelog` 不是数组 →
 * 这份内容不可用；单条版本坏 → 丢那一条。
 * ============================================================ */
import { requestUrl } from 'obsidian'

import { QQ_GROUP_NUMBER } from './links'
import {
  TIMEOUT_JSON_MS,
  fetchFirstValid,
  proxyUrl,
  withBust,
} from '../license/remote-source'

/* ── 类型 ─────────────────────────────────────────────────── */

export interface L10nText {
  zh: string
  en: string
}

/** 一条日志：domain 是左侧那枚域名小标签，text 是一句话 */
export interface ChangelogEntry {
  domain: L10nText
  text: L10nText
  /** 对应的 GitHub issue；有值时正文尾部挂一个 #N 链接 */
  issue?: number
  /** 对应的 QQ 频道帖子；有值时挂「QQ 频道 ↗」 */
  qq?: string
}

/** 一个版本的日志块 */
export interface ChangelogRelease {
  version: string
  /** YYYY-MM-DD；弹窗里格式化成 2026.11.04 */
  date?: string
  added?: ChangelogEntry[]
  improved?: ChangelogEntry[]
  fixed?: ChangelogEntry[]
}

/** 公告档位 / 语言 / 站内动作白名单（spec 第 1 节） */
export type AnnouncementTier = 'basic' | 'pro' | 'sponsor'
export type AnnouncementLang = 'zh' | 'non-zh'
export type AnnouncementActionKind = 'settings' | 'changelog'

/** 公告里的一块内容：文字 / 图片 / 带链接的文字 / 视频 / 站内动作 */
export type AnnouncementBlock =
  | { type: 'text'; text: L10nText }
  | { type: 'image'; src: string }
  | { type: 'link'; text: L10nText; href: string }
  | { type: 'video'; href: string }
  | { type: 'action'; action: AnnouncementActionKind; text: L10nText }

/** resolveAnnouncement 输出里已选文、拍平后的块（spec 8.1） */
export type ResolvedAnnouncementBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; src: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'video'; href: string }
  | { type: 'action'; action: AnnouncementActionKind; text: string }

/** resolveAnnouncement 的展示结果；null = 当前条件下不展示 */
export interface ResolvedAnnouncement {
  id: string
  lang: 'zh' | 'en'
  title: string | null
  summary: string | null
  blocks: ResolvedAnnouncementBlock[]
}

/** 一条公告；`until` 那天过后不再显示，按 id 只弹一次 */
export interface Announcement {
  id: string
  /** 定向起始日 YYYY-MM-DD（北京时间当天 00:00 起） */
  from?: string
  /** 定向截止日 YYYY-MM-DD（北京时间当天 23:59:59.999 止） */
  until?: string
  /** 定向插件 id；缺省/空 = 全部插件都显示 */
  plugins?: string[]
  /** 定向档位；缺省/空 = 全部档位都显示 */
  tiers?: AnnouncementTier[]
  /** 定向界面语言；缺省/空 = 全部语言都显示 */
  langs?: AnnouncementLang[]
  /** 大标题；缺省时用通用「公告」 */
  title?: L10nText
  /** 标题下的一句摘要 */
  summary?: L10nText
  /** 公告级别：info 默认、warning 橙、error 红（来自在线授权服务的定向公告） */
  severity?: 'info' | 'warning' | 'error'
  /** 是否允许关闭；false = 必须点动作按钮（无动作时仍给关闭出口） */
  dismissible?: boolean
  blocks: AnnouncementBlock[]
}

/** 与日志同一份在线数据里的其它字段：群号与公告 */
export interface RemoteExtras {
  qqGroup: string
  announcement: Announcement | null
}

/* ── 地址 ─────────────────────────────────────────────────── */

/** 数据文件放 bz 主仓，和 patrons.json 同一个仓、同三条源 */
const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz/master/docs/bzr-data.json'
const GITEE_RAW = 'https://gitee.com/ntbl/bz/raw/master/docs/bzr-data.json'

/** 三条源，顺序即优先级 */
export const CHANGELOG_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW]

const URL_BY_SOURCE = {
  github: GITHUB_RAW,
  proxy: proxyUrl(GITHUB_RAW),
  gitee: GITEE_RAW,
} as const

/** 本机缓存键。带版本号：将来换结构时老缓存自动作废 */
export const CHANGELOG_CACHE_KEY = 'bz-bill:changelog:v1'

/** 拉到合法内容的缓存时长：24 小时 */
export const CHANGELOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000

/** 同一会话里失败后的重试间隔：别让反复开弹窗把三条源当接口刷 */
export const CHANGELOG_REFRESH_GAP_MS = 60 * 1000

/* 2026-12-02 升到 2：缓存里多了群号与公告；老缓存没有这两块，
   不升版本会让公告等满 24 小时才可能出现。 */
const CACHE_VERSION = 2
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS
const MAX_RELEASES = 200
const MAX_ENTRIES = 200
const MAX_TEXT = 400

/** 允许渲染成链接的域名（精确匹配 host，防 github.com.evil.com 这种） */
const SAFE_HOSTS = new Set(['github.com', 'www.github.com', 'qm.qq.com', 'pd.qq.com'])

/** 合法地址原样返回；不合法（协议 / host 不在白名单）返回 null */
export function safeLinkUrl(raw: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return SAFE_HOSTS.has(u.hostname.toLowerCase()) ? u.toString() : null
  } catch {
    return null
  }
}

/* ── 解析 ─────────────────────────────────────────────────── */

/* 控制字符 \u0000-\u001f 与 \u007f：正则字面量里写控制字符会触发 no-control-regex，
   这里用 String.fromCharCode 拼出等价字符类。 */
const CONTROL_CHARS_RE = new RegExp(
  `[${Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join('')}${String.fromCharCode(0x7f)}]`,
  'g',
)

function clean(s: string, max = MAX_TEXT): string {
  return s.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
}

function l10n(raw: unknown): L10nText | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.zh !== 'string' || typeof o.en !== 'string') return null
  const zh = clean(o.zh)
  const en = clean(o.en)
  return zh && en ? { zh, en } : null
}

function entry(raw: unknown): ChangelogEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const domain = l10n(o.domain)
  const text = l10n(o.text)
  if (!domain || !text) return null
  const out: ChangelogEntry = { domain, text }
  if (
    typeof o.issue === 'number' &&
    Number.isInteger(o.issue) &&
    o.issue > 0 &&
    o.issue < 1_000_000
  ) {
    out.issue = o.issue
  }
  /* QQ 频道帖子：过白名单才留（渲染层还会再过一次，这里先挡住乱填的域名） */
  const qq = typeof o.qq === 'string' ? safeLinkUrl(o.qq) : null
  if (qq) out.qq = qq
  return out
}

function release(raw: unknown): ChangelogRelease | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.version !== 'string' || !clean(o.version, 20)) return null
  const out: ChangelogRelease = { version: clean(o.version, 20) }
  if (typeof o.date === 'string' && isIsoDate(o.date)) out.date = o.date
  for (const key of ['added', 'improved', 'fixed'] as const) {
    const list = o[key]
    if (!Array.isArray(list)) continue
    const items: ChangelogEntry[] = []
    for (const it of list) {
      if (items.length >= MAX_ENTRIES) break
      const v = entry(it)
      if (v) items.push(v)
    }
    if (items.length) out[key] = items
  }
  if (!out.added && !out.improved && !out.fixed) return null
  return out
}

/**
 * 整份 bzr-data.json → 本插件的日志；`null` = 这份内容不可用。
 *
 * **没有 `billChangelog` 字段就是不可用**，不是「空日志」：主仓还没加这个
 * 字段时，宁可一条都不缓存、下次启动再试，也不要写一条「空日志」进缓存
 * 让用户干等 24 小时。显式写成 `"billChangelog": []` 才算「真的还没有内容」。
 */
export function parseBillChangelog(raw: unknown): ChangelogRelease[] | null {
  let doc: unknown = raw
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const list = (doc as { billChangelog?: unknown }).billChangelog
  if (!Array.isArray(list)) return null

  const out: ChangelogRelease[] = []
  for (const it of list) {
    if (out.length >= MAX_RELEASES) break
    const v = release(it)
    if (v) out.push(v)
  }
  /* 有条目却全坏 = 格式不对，不是空日志 */
  if (list.length > 0 && out.length === 0) return null
  return out
}

/* ── 群号与公告（同一份在线数据的附加字段）────────────────── */

/** 公告文案 / URL 的长度封顶（spec 8.2.1） */
const ANNOUNCE_MAX_TEXT = 2000
const ANNOUNCE_MAX_URL = 2048
const ANNOUNCE_MAX_BLOCKS = 8

/** 公告定向插件白名单（spec 第 1 节） */
const ANNOUNCE_PLUGINS = new Set<string>([
  'bz',
  'bz-reader',
  'bz-review',
  'bz-bill',
  'bz-home',
  'bz-sync',
])
const ANNOUNCE_TIERS = new Set<AnnouncementTier>(['basic', 'pro', 'sponsor'])
const ANNOUNCE_LANGS = new Set<AnnouncementLang>(['zh', 'non-zh'])
const ANNOUNCE_ACTIONS = new Set(['settings', 'changelog'])

/** 算 zh 的界面语言码（spec 8.2.9）：其余 zh-TW / zh-HK / en / ja / 空串一律算 non-zh */
const ZH_LOCALES = new Set(['zh', 'zh-cn', 'zh-hans', 'zh-hans-cn', 'zh-sg', 'zh-hans-sg'])

/** 公告专用文本清洗：控制字符换空格、连续空白压成一个、首尾 trim；截 2000 字 */
function announceText(raw: unknown, max = ANNOUNCE_MAX_TEXT): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/** 公告专用 L10n（与更新日志用的 `l10n()` 分开，不动后者）。
 *  `requiredZh`：text/link/action 块要求 zh 非空；title/summary 两侧至少一侧有内容。 */
function announceL10n(raw: unknown, opts: { requiredZh: boolean }): L10nText | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const zh = announceText(o.zh)
  const en = announceText(o.en)
  if (opts.requiredZh) {
    return zh ? { zh, en } : null
  }
  return zh || en ? { zh, en } : null
}

/** https 地址：`new URL(s).protocol === 'https:'`，返回规范化串；先截 2048 字再校验 */
function announceHttps(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().slice(0, ANNOUNCE_MAX_URL)
  if (!s) return null
  try {
    const u = new URL(s)
    return u.protocol === 'https:' ? u.toString() : null
  } catch {
    return null
  }
}

/** QQ 群复制动作：`qq-group:<5~12 位数字>`，trim 后原样保留 */
function announceQqGroup(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  return /^qq-group:\d{5,12}$/.test(s) ? s : null
}

/** YYYY-MM-DD 且是真实日历日；坏日期（2027-02-30 / 2027-13-01）返回 null */
function announceDate(raw: unknown): { y: number; m: number; d: number } | null {
  if (typeof raw !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (!Number.isFinite(y) || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null
  }
  return { y, m: mo, d }
}

/** 枚举字段：只留白名单内的值并去重；过滤后为空 → 返回 undefined（等于不限） */
function whitelist<T extends string>(raw: unknown, allowed: ReadonlySet<T>): T[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<T>()
  for (const x of raw) {
    if (typeof x === 'string' && allowed.has(x as T)) seen.add(x as T)
  }
  return seen.size ? [...seen] : undefined
}

function announcementBlock(raw: unknown): AnnouncementBlock | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.type === 'text') {
    const text = announceL10n(o.text, { requiredZh: true })
    return text ? { type: 'text', text } : null
  }
  if (o.type === 'image') {
    const src = announceHttps(o.src)
    return src ? { type: 'image', src } : null
  }
  if (o.type === 'link') {
    const text = announceL10n(o.text, { requiredZh: true })
    const href = announceQqGroup(o.href) ?? announceHttps(o.href)
    return text && href ? { type: 'link', text, href } : null
  }
  if (o.type === 'video') {
    const href = announceHttps(o.href)
    return href ? { type: 'video', href } : null
  }
  if (o.type === 'action') {
    const action = typeof o.action === 'string' ? o.action : ''
    if (!ANNOUNCE_ACTIONS.has(action as AnnouncementActionKind)) return null
    const text = announceL10n(o.text, { requiredZh: true })
    return text ? { type: 'action', action: action as AnnouncementActionKind, text } : null
  }
  return null
}

/** 一条公告：id 必填且合规，内容块坏一块丢一块；合法块不足 1 条就当没有 */
export function parseAnnouncement(raw: unknown): Announcement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!/^[a-z0-9._-]{1,60}$/.test(id)) return null
  const out: Announcement = { id, blocks: [] }

  const from = announceDate(o.from)
  if (from) out.from = `${o.from as string}`
  const until = announceDate(o.until)
  if (until) out.until = `${o.until as string}`

  const title = announceL10n(o.title, { requiredZh: false })
  if (title) out.title = title
  const summary = announceL10n(o.summary, { requiredZh: false })
  if (summary) out.summary = summary

  if (o.severity === 'info' || o.severity === 'warning' || o.severity === 'error') out.severity = o.severity
  if (typeof o.dismissible === 'boolean') out.dismissible = o.dismissible

  out.plugins = whitelist(o.plugins, ANNOUNCE_PLUGINS)
  out.tiers = whitelist(o.tiers, ANNOUNCE_TIERS)
  out.langs = whitelist(o.langs, ANNOUNCE_LANGS)

  const list = Array.isArray(o.blocks) ? o.blocks : []
  for (const it of list) {
    if (out.blocks.length >= ANNOUNCE_MAX_BLOCKS) break
    const v = announcementBlock(it)
    if (v) out.blocks.push(v)
  }
  return out.blocks.length ? out : null
}

/* ── 解析后过滤 / 选文（spec 8.1 / 8.2）────────────────────── */

/** 北京时间当天 00:00:00.000（UTC） */
function dayStart(d: { y: number; m: number; d: number }): number {
  return Date.UTC(d.y, d.m - 1, d.d) - 8 * 3600_000
}

/** 北京时间当天 23:59:59.999（UTC） */
function dayEnd(d: { y: number; m: number; d: number }): number {
  return Date.UTC(d.y, d.m - 1, d.d, 23, 59, 59, 999) - 8 * 3600_000
}

/** 界面语言码是否算中文界面（spec 8.2.9） */
export function isZhAnnouncementLocale(locale: string): boolean {
  const raw = String(locale ?? '').trim().toLowerCase().replace(/_/g, '-')
  return ZH_LOCALES.has(raw)
}

export interface ResolveAnnouncementInput {
  now: Date
  /** 当前插件 id（bz / bz-reader / …） */
  plugin: string
  /** 当前用户档位 */
  tier: AnnouncementTier
  /** 界面语言码 */
  locale: string
}

/**
 * 解析后的公告 → 当前条件下是否展示以及渲染用的扁平结果。
 * 过滤顺序：时间窗（UTC+8）→ plugins → tiers → langs；已读由调用方在弹窗前判。
 * 不展示返回 null。
 */
export function resolveAnnouncement(
  a: Announcement,
  opts: ResolveAnnouncementInput,
): ResolvedAnnouncement | null {
  const t = opts.now.getTime()
  if (a.from) {
    const f = announceDate(a.from)
    if (f && t < dayStart(f)) return null
  }
  if (a.until) {
    const u = announceDate(a.until)
    if (u && t > dayEnd(u)) return null
  }
  if (a.plugins && a.plugins.length && !a.plugins.includes(opts.plugin)) return null
  if (a.tiers && a.tiers.length && !a.tiers.includes(opts.tier)) return null

  const zh = isZhAnnouncementLocale(opts.locale)
  const wantLang: AnnouncementLang = zh ? 'zh' : 'non-zh'
  if (a.langs && a.langs.length && !a.langs.includes(wantLang)) return null

  const pick = (l: L10nText): string => (zh ? l.zh || l.en : l.en || l.zh)
  const blocks: ResolvedAnnouncementBlock[] = a.blocks.map((b) => {
    switch (b.type) {
      case 'text':
        return { type: 'text', text: pick(b.text) }
      case 'image':
        return { type: 'image', src: b.src }
      case 'link':
        return { type: 'link', text: pick(b.text), href: b.href }
      case 'video':
        return { type: 'video', href: b.href }
      case 'action':
        return { type: 'action', action: b.action, text: pick(b.text) }
    }
  })

  return {
    id: a.id,
    lang: zh ? 'zh' : 'en',
    title: a.title ? pick(a.title) : null,
    summary: a.summary ? pick(a.summary) : null,
    blocks,
  }
}

/** 公告是否已过截止日（`until` 当天仍显示，按北京时间当天 23:59:59.999 止） */
export function announcementExpired(a: Announcement, now: Date = new Date()): boolean {
  if (!a.until) return false
  const d = announceDate(a.until)
  if (!d) return false
  return now.getTime() > dayEnd(d)
}

/** QQ 群号：只认 5–12 位数字，别的一律当没给 */
export function parseQqGroup(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const s = raw.trim()
  return /^\d{5,12}$/.test(s) ? s : ''
}

/** 从整份数据里取附加字段；缺字段就用空值，不算整份数据无效 */
export function parseRemoteExtras(raw: unknown): RemoteExtras {
  let doc: unknown = raw
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc)
    } catch {
      return { qqGroup: '', announcement: null }
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { qqGroup: '', announcement: null }
  }
  const o = doc as Record<string, unknown>
  const links =
    o.links && typeof o.links === 'object' && !Array.isArray(o.links)
      ? (o.links as Record<string, unknown>)
      : {}
  return {
    qqGroup: parseQqGroup(links.qqGroup),
    announcement: parseAnnouncement(o.announcement),
  }
}

/** 整份数据 → 日志 + 附加字段；日志字段不可用 → null（其余字段跟着不用） */
export function parseRemoteDoc(
  raw: unknown,
): { list: ChangelogRelease[]; extras: RemoteExtras } | null {
  const list = parseBillChangelog(raw)
  if (!list) return null
  return { list, extras: parseRemoteExtras(raw) }
}

/** 取与 version 完全相等的那个日志块；找不到 → null */export function pickReleaseFor(
  releases: readonly ChangelogRelease[],
  version: string,
): ChangelogRelease | null {
  const target = String(version || '')
    .replace(/^v/i, '')
    .trim()
  if (!target) return null
  return (
    releases.find(
      (r) =>
        String(r?.version || '')
          .replace(/^v/i, '')
          .trim() === target,
    ) || null
  )
}

/** 这一版有多少条改动（三段求和） */
export function releaseEntryCount(r: ChangelogRelease): number {
  return (r.added?.length || 0) + (r.improved?.length || 0) + (r.fixed?.length || 0)
}

/* ── 存储 ─────────────────────────────────────────────────── */

export interface ChangelogStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: ChangelogStorage | null = null

function store(): ChangelogStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/* ── 内存 / 缓存 / 拉取 ──────────────────────────────────── */

export type ChangelogStatus = 'idle' | 'loading' | 'ready' | 'failed'

const EMPTY: readonly ChangelogRelease[] = Object.freeze([])
const EMPTY_EXTRAS: RemoteExtras = Object.freeze({ qqGroup: '', announcement: null })

let memory: { list: ChangelogRelease[]; at: number; extras: RemoteExtras } | null = null
let cacheRead = false
let status: ChangelogStatus = 'idle'
let lastAttempt = 0
let inflight: Promise<boolean> | null = null
const listeners = new Set<(list: readonly ChangelogRelease[]) => void>()

export type ChangelogHttp = (url: string, timeoutMs: number) => Promise<string | null>

async function requestText(url: string, timeoutMs: number): Promise<string | null> {
  let timer: number | null = null
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), timeoutMs)
    })
    const req = requestUrl({ url, method: 'GET', throw: false }).then((resp) =>
      resp && resp.status >= 200 && resp.status < 300 ? resp.text : null,
    )
    return await Promise.race([req, timeout])
  } catch {
    return null
  } finally {
    if (timer !== null) window.clearTimeout(timer)
  }
}

let http: ChangelogHttp = requestText

interface CacheDoc {
  v: number
  at: number
  list: ChangelogRelease[]
  extras?: RemoteExtras
}

function readCache(): { list: ChangelogRelease[]; at: number; extras: RemoteExtras } | null {
  try {
    const raw = store()?.getItem(CHANGELOG_CACHE_KEY)
    if (!raw) return null
    const doc = JSON.parse(raw) as Partial<CacheDoc> | null
    if (!doc || doc.v !== CACHE_VERSION || !Array.isArray(doc.list)) return null
    const at = typeof doc.at === 'number' && Number.isFinite(doc.at) ? doc.at : 0
    const list: ChangelogRelease[] = []
    for (const it of doc.list) {
      const v = release(it)
      if (v) list.push(v)
    }
    if (doc.list.length > 0 && list.length === 0) return null
    return { list, at, extras: doc.extras ?? EMPTY_EXTRAS }
  } catch {
    return null
  }
}

function writeCache(v: { list: ChangelogRelease[]; at: number; extras: RemoteExtras }): void {
  try {
    store()?.setItem(
      CHANGELOG_CACHE_KEY,
      JSON.stringify({
        v: CACHE_VERSION,
        at: v.at,
        list: v.list,
        extras: v.extras,
      } satisfies CacheDoc),
    )
  } catch {
    /* 隐私模式 / 配额满：内存里还有，写不进去不算错 */
  }
}

function ensureLoaded(): void {
  if (cacheRead) return
  cacheRead = true
  const c = readCache()
  if (c) {
    memory = c
    status = 'ready'
  }
}

function notify(): void {
  const list = memory ? memory.list : EMPTY
  for (const fn of [...listeners]) {
    try {
      fn(list)
    } catch {
      /* 一个订阅者抛错不挡其余 */
    }
  }
}

/** 当前日志（同步）；没拿到过就是空数组 */
export function currentChangelog(): readonly ChangelogRelease[] {
  ensureLoaded()
  return memory ? memory.list : EMPTY
}

/** 这份日志的拉取时间（0 = 从没成功过） */
export function changelogFetchedAt(): number {
  ensureLoaded()
  return memory ? memory.at : 0
}

/** 给 UI 判断「空态该写什么」：加载中 / 没拉到 / 真的还没有 */
export function changelogStatus(): ChangelogStatus {
  ensureLoaded()
  return status
}

/** 当前 QQ 群号：线上优先；没拉到 / 没配就用内置号 */
export function currentQqGroupNumber(): string {
  ensureLoaded()
  return memory?.extras.qqGroup || QQ_GROUP_NUMBER
}

/** 当前没截止的公告；没有或已过期 → null。插件 / 档位 / 语言等过滤由 resolveAnnouncement 做 */
export function currentAnnouncement(now: Date = new Date()): Announcement | null {
  ensureLoaded()
  const a = memory?.extras.announcement ?? null
  if (!a || announcementExpired(a, now)) return null
  return a
}

/** 订阅日志变化；返回退订函数。弹窗关掉时要退，否则一直挂着 */
export function onChangelogChange(fn: (list: readonly ChangelogRelease[]) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 按优先级取第一份能解析的数据；三条都不行 → null */
async function fetchChangelog(): Promise<{
  list: ChangelogRelease[]
  extras: RemoteExtras
} | null> {
  const got = await fetchFirstValid(
    (source, ms) => http(withBust(URL_BY_SOURCE[source]), ms),
    (text) => parseRemoteDoc(text) !== null,
    { timeoutMs: FETCH_TIMEOUT_MS },
  )
  return got ? parseRemoteDoc(got.text) : null
}

/**
 * 拉一次。`force` 给「手动重试」与「打开弹窗时刷一下」用。
 *
 * 返回值 = 这次有没有拿到**新内容**；false 不代表日志不可用（可能是节流，
 * 也可能旧数据还在）。UI 只该用它决定「要不要换成失败文案」，不该清列表。
 */
export async function refreshChangelog(opts: { force?: boolean } = {}): Promise<boolean> {
  ensureLoaded()
  if (inflight) return inflight

  const now = Date.now()
  if (!opts.force) {
    const at = memory?.at ?? 0
    /* 24 小时内拿到过合法内容：直接用，不发请求（`now - at < 0` = 时间戳
       在未来，当成过期重拉） */
    if (at > 0 && now - at >= 0 && now - at < CHANGELOG_CACHE_TTL_MS) return false
    if (now - lastAttempt < CHANGELOG_REFRESH_GAP_MS) return false
  }
  lastAttempt = now
  if (!memory) status = 'loading'

  inflight = (async () => {
    try {
      const remote = await fetchChangelog()
      if (!remote) {
        if (!memory) {
          status = 'failed'
          notify()
        }
        return false
      }
      memory = { list: remote.list, at: Date.now(), extras: remote.extras }
      status = 'ready'
      writeCache(memory)
      notify()
      return true
    } catch {
      if (!memory) {
        status = 'failed'
        notify()
      }
      return false
    } finally {
      inflight = null
    }
  })()

  return inflight
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空会话状态（**不动**存储：缓存恢复的用例要用它） */
export function _resetChangelogForTests(): void {
  memory = null
  cacheRead = false
  status = 'idle'
  lastAttempt = 0
  inflight = null
  listeners.clear()
  http = requestText
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setChangelogHttpForTests(fn: ChangelogHttp | null): void {
  http = fn || requestText
}

/** 换存储（传 null 用 localStorage） */
export function _setChangelogStorageForTests(s: ChangelogStorage | null): void {
  storageOverride = s
}
