/**
 * 授权状态（纯核心）。
 *
 * 分两层，别混：
 *   · **验签**在 `verify.ts`，离线，回答「这枚码是真的吗」；
 *   · **授权**在这里，回答「现在算不算付费版」——要看过期、停用名单、
 *     试用版本门，其中停用名单必须联网核对一次。
 *
 * 首次激活强制联网：离线能验签只说明码没被改，不能说明没被封。拉不到名单
 * 一律拒（fail: offline），宁可让用户重试，也不放一个可能已被封的码进来。
 *
 * 功能限制用能力位 `can(cap)`：现在**全放行**，等确定了哪些功能进高级版，
 * 改 `CAPABILITIES` 那张表就行——调用点已经全部走 `can()`，不用再翻一遍代码。
 */

import { locale, t } from '../i18n/strings'
import { checkRevoked, markRevoked, revokedCode } from './revoked'
import { isTrialCode, verifyLicense, type LicensePayload } from './verify'

/** 插件版本（试用码要求最新版）；未设置时不做版本门 */
let pluginVersion = ''
let latestVersion = ''

/** 宿主启动时注入；`latestVersion` 来自更新检查，没有就留空 */
export function setEntitlementVersions(current: string, latest = ''): void {
  pluginVersion = current.trim()
  latestVersion = latest.trim()
}

/** 已授权的状态 */
export interface LicenseState {
  /** 已验签的码原文；空串 = 没激活 */
  code: string
  payload: LicensePayload | null
  /** 激活成功的时刻（0 = 没激活过） */
  activatedAt: number
}

const EMPTY: LicenseState = { code: '', payload: null, activatedAt: 0 }

/** 激活失败的原因：给界面挑话术，不给用户看「invalid」这种词 */
export type ActivateFail = 'format' | 'invalid' | 'offline' | 'revoked' | 'expired'

export type ActivateResult =
  | { ok: true; state: LicenseState; message: string }
  | { ok: false; fail: ActivateFail; message: string }

/** 给 bz 探针读的「现在为什么不是付费版」 */
export type TierReason = 'ok' | 'none' | 'expired' | 'revoked' | 'invalid' | 'unknown'

export interface LicenseFacts {
  paid: boolean
  reason: TierReason
  /** 收藏 / 激活的时刻，0 = 没有 */
  activatedAt: number
}

/** 本地存储键。带版本号：将来换结构时老状态自动作废 */
export const LICENSE_STATE_KEY = 'bz-bill:license:v1'

export interface LicenseStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: LicenseStorage | null = null

function store(): LicenseStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

let cached: LicenseState | null = null

function readState(): LicenseState {
  try {
    const raw = store()?.getItem(LICENSE_STATE_KEY)
    if (!raw) return EMPTY
    const o = JSON.parse(raw) as Partial<LicenseState> | null
    const payload = o?.payload
    if (typeof o?.code !== 'string' || !payload || typeof payload !== 'object') return EMPTY
    return {
      code: o.code,
      payload,
      activatedAt:
        typeof o.activatedAt === 'number' && Number.isFinite(o.activatedAt) ? o.activatedAt : 0,
    }
  } catch {
    return EMPTY
  }
}

function commit(next: LicenseState): LicenseState {
  cached = next
  try {
    store()?.setItem(LICENSE_STATE_KEY, JSON.stringify(next))
  } catch {
    /* 写不进去：本次会话内存里还有 */
  }
  return next
}

/** 当前状态（同步；给界面每帧判断用） */
export function getLicenseState(): LicenseState {
  if (!cached) cached = readState()
  return cached
}

/** 当前激活的码原文（没激活是空串） */
export function currentLicenseCode(): string {
  return getLicenseState().code
}

/** 码是否已过期 */
function expired(payload: LicensePayload | null, now = Date.now()): boolean {
  const exp = payload?.exp ?? 0
  return exp > 0 && now > exp
}

/**
 * 试用码的版本门。
 *
 * 只有试用码受约束：它本来就只发给「愿意帮忙试新版」的人，版本对不上就
 * 说明用户还停在旧版。买断 / 赞助人码永远不受影响。
 *
 * 没拿到最新版本号时返回 'unknown'——不能因为自己没查过更新就判人家过期。
 */
function trialGate(): 'none' | 'outdated' | 'unknown' {
  if (!latestVersion || !pluginVersion) return 'unknown'
  if (latestVersion === pluginVersion) return 'none'
  return 'outdated'
}

/** 这枚码现在算不算付费版 */
export function isPaid(now = Date.now()): boolean {
  const state = getLicenseState()
  if (!state.payload) return false
  if (expired(state.payload, now)) return false
  /* 名单命中的码只降级不清码：用户还能在设置页看到自己的码与申诉入口 */
  if (revokedCode() === state.code) return false
  if (isTrialCode(state.payload) && trialGate() === 'outdated') return false
  return true
}

/** 榜单行上的一行字：基础版 / 高级版 / 赞助人 / 到期日 */
export function licenseTierText(now = Date.now()): string {
  const state = getLicenseState()
  if (!state.payload || !isPaid(now)) return t('lic.tier.free')

  const name = typeof state.payload.name === 'string' ? state.payload.name.trim() : ''
  const suffix =
    name === '' ? '' : locale() === 'zh' ? t('lic.who', { name }) : ` ${t('lic.who', { name })}`
  if (state.payload.patron === true) return `${t('lic.tier.patron')}${suffix}`

  const exp = state.payload.exp ?? 0
  const tier = exp > 0 ? t('lic.tier.until', { date: dateText(exp) }) : t('lic.tier.paid')
  return `${tier}${suffix}`
}

function dateText(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 给探针看的事实：为什么现在不是付费版，要分得出来 */
export function licenseFacts(now = Date.now()): LicenseFacts {
  const state = getLicenseState()
  const activatedAt = state.activatedAt
  if (!state.payload) return { paid: false, reason: 'none', activatedAt }

  if (expired(state.payload, now)) return { paid: false, reason: 'expired', activatedAt }
  if (revokedCode() === state.code) return { paid: false, reason: 'revoked', activatedAt }
  if (isTrialCode(state.payload)) {
    const gate = trialGate()
    if (gate === 'outdated') return { paid: false, reason: 'invalid', activatedAt }
    if (gate === 'unknown') return { paid: false, reason: 'unknown', activatedAt }
  }
  return { paid: true, reason: 'ok', activatedAt }
}

// ============================================================
// 能力位
// ============================================================

/**
 * 高级版才有的功能。
 *
 * **现在全放行**：功能划分还没定下来，先把调用点统一到 `can()`，
 * 等名单定了一行就能改——不用再翻遍每个用到的按钮。
 */
export type Capability =
  | 'ai'
  | 'screenshot'
  | 'export'
  | 'report'
  | 'chat'
  | 'batchRecategorise'
  | 'invoice'

/** 需要高级版的能力集合（空 = 全放行） */
const PRO_ONLY: ReadonlySet<Capability> = new Set<Capability>([])

/** 这个功能现在能不能用。基础版也放行的那部分不看授权状态 */
export function can(cap: Capability): boolean {
  if (!PRO_ONLY.has(cap)) return true
  return isPaid()
}

// ============================================================
// 激活
// ============================================================

/**
 * 激活一枚码。
 *
 * 顺序不能换：先验签（离线、便宜、能分辨格式错），再核名单（联网、慢、
 * 拉不到就拒），最后才落状态。任何一步失败都不写存储——半吊子的状态比
 * 没状态更难排查。
 */
export async function activateLicense(code: string): Promise<ActivateResult> {
  const clean = code.trim()
  if (!clean) return { ok: false, fail: 'format', message: t('lic.noCode') }

  const checked = await verifyLicense(clean)
  if (!checked.ok) {
    const fail: ActivateFail =
      checked.reason === 'expired'
        ? 'expired'
        : checked.reason === 'format' || checked.reason === 'empty'
          ? 'format'
          : 'invalid'
    return { ok: false, fail, message: checked.message }
  }

  const verdict = await checkRevoked(clean)
  if (verdict === 'unknown') {
    return { ok: false, fail: 'offline', message: t('lic.err.offline') }
  }
  if (verdict === 'hit') {
    return { ok: false, fail: 'revoked', message: t('lic.err.revoked') }
  }

  const state = commit({
    code: clean,
    payload: checked.payload ?? null,
    activatedAt: Date.now(),
  })
  return { ok: true, state, message: checked.message }
}

/**
 * 重新核对已激活的码（启动时调一次）。
 *
 * 名单命中 → `revoked` 模块会记下来，`isPaid()` 立刻变 false；解封后
 * 名单里没了也会跟着清。拉不到不动任何状态：没结论不等于已被封。
 */
export async function refreshLicense(): Promise<void> {
  const code = currentLicenseCode()
  if (!code) return
  await checkRevoked(code)
}

/* ── 测试 ─────────────────────────────────────────────────── */

export function _resetEntitlementForTests(): void {
  cached = null
  pluginVersion = ''
  latestVersion = ''
}

export function _setEntitlementStorageForTests(s: LicenseStorage | null): void {
  storageOverride = s
  cached = null
}

/** 把当前码直接标成已封（模拟名单命中，不联网） */
export function revokeCurrentLicenseForTest(): void {
  const code = currentLicenseCode()
  if (!code) return
  markRevoked(code, Date.now())
}
