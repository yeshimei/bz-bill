/* ============================================================
 * bz-bill · 在线授权接口（license/license-api.ts）
 *
 * 默认地址：https://baizai.xyz/lic（已备案的 baizai.xyz 同一张 HTTPS
 * 证书；nginx 把 /lic/v1/ 前缀反代到授权服务的 /v1/*）。
 * 实际地址每次请求时从 license/license-config 取——那边支持在线更换
 * （docs/license.json），没配置 / 拉不到时就是上面这个默认值。
 *
 * 边界：
 *   · 本地签名仍由 license/entitlement 判定；这里把「谁在什么设备上激活/启动」
 *     记到服务端，并把服务端策略与公告带回来。请求体里的 code 用于服务端
 *     验签（服务端只落 code_id，不保存码原文）。
 *   · 网络失败返回 offline / timeout，不抛异常；是否阻断由 main.ts 决定。
 *     服务端 5xx / 坏响应返回 server_error，其它非 2xx 返回 http_<状态码>。
 *   · 只传 installId / vaultId / 平台 / 版本 / 语言 / 时区与库显示名，
 *     不传库路径、笔记内容。vaultLabel 是库显示名，已写进 README 的「网络与隐私」。
 * ============================================================ */

import { Platform, apiVersion, requestUrl } from 'obsidian';
import { currentLicenseApiBase } from './license-config';
import { withTimeout } from './remote-source';

export interface LicenseApiMeta {
  installId: string;
  /** 插件标识：服务端按插件统计激活与设备名额（review / bill） */
  plugin?: string;
  /** 随机库标识，不是库名/路径；用于按笔记库定向公告 */
  vaultId?: string;
  /** 可选库显示名；只用于管理台辨认，不参与授权判定 */
  vaultLabel?: string;
  platform: string;
  os: string;
  pluginVersion: string;
  obsidianVersion: string;
  locale: string;
  tz: string;
}

export interface LicensePolicy {
  version: number;
  /** 首次激活必须联网；false = 在线接口不可达时允许退回本地备用激活 */
  requireOnlineActivation: boolean;
  offlineGraceDays: number;
  enforceRevocation: boolean;
  announcementsEnabled: boolean;
  backfillEnabled: boolean;
  checkIntervalHours: number;
  minPluginVersion: string;
}

export interface LicenseNotice {
  id: string;
  severity: 'info' | 'warning' | 'error';
  title: string;
  body: string;
  actionLabel: string;
  actionUrl: string;
  dismissible: boolean;
  once: boolean;
  priority: number;
}

export interface LicenseApiResult {
  ok: boolean;
  /** 服务端错误码；网络失败时是本地归纳的 offline / timeout */
  error?: string;
  /** active / revoked / expired / unknown / device_limit */
  status?: string;
  /** 这枚码在服务端有没有记录 */
  known?: boolean;
  /** 这台设备在服务端有没有有效激活记录 */
  activated?: boolean;
  /** 当前授权码已激活的设备数 */
  used?: number;
  /** 允许的设备数 */
  maxAct?: number;
  /** 服务端记录的授权码号（BZR2 payload 里的 id） */
  codeId?: string;
  /** 服务端认为这枚码已被停用 */
  revoked?: boolean;
  plan?: string;
  exp?: number;
  legacy?: boolean;
  legacyOver?: boolean;
  policy?: LicensePolicy;
  notices?: LicenseNotice[];
  /** 403 revoked 时返回的单条公告 */
  notice?: LicenseNotice;
  serverTime?: string;
}

function platformName(): string {
  return Platform.isMobile ? 'mobile' : 'desktop';
}

function osName(): string {
  if (Platform.isMacOS) return 'macos';
  if (Platform.isWin) return 'windows';
  if (Platform.isLinux) return 'linux';
  if (Platform.isIosApp) return 'ios';
  if (Platform.isAndroidApp) return 'android';
  return 'unknown';
}

/** 组装请求里的环境信息。pluginVersion 由调用方传 manifest.version。 */
export function licenseApiMeta(
  installId: string,
  pluginVersion: string,
  vaultId = '',
  vaultLabel = '',
): LicenseApiMeta {
  let locale = '';
  let tz = '';
  try {
    locale = navigator.language || '';
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    /* 某些旧 WebView 没有 Intl；留空即可 */
  }
  return {
    installId,
    plugin: 'bill',
    vaultId: String(vaultId || '').slice(0, 120),
    vaultLabel: String(vaultLabel || '').slice(0, 80),
    platform: platformName(),
    os: osName(),
    pluginVersion: String(pluginVersion || ''),
    obsidianVersion: String(apiVersion || ''),
    locale,
    tz,
  };
}

function text(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

/** 归一化服务端下发的策略（网络响应与本地缓存读法共用一套默认值）。 */
export function normalizePolicy(raw: unknown): LicensePolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  return {
    version: Number(p.version) || 1,
    requireOnlineActivation: p.requireOnlineActivation !== false,
    offlineGraceDays: Number(p.offlineGraceDays) || 0,
    enforceRevocation: p.enforceRevocation !== false,
    announcementsEnabled: p.announcementsEnabled !== false,
    backfillEnabled: p.backfillEnabled !== false,
    checkIntervalHours: Math.max(1, Number(p.checkIntervalHours) || 6),
    minPluginVersion: text(p.minPluginVersion),
  };
}

function asPolicy(raw: unknown): LicensePolicy | undefined {
  return normalizePolicy(raw);
}

/** 公告动作地址：只收 https 与 QQ 群复制动作（与 changelog.safeLinkHref 同口径）。 */
function safeActionUrl(raw: unknown): string {
  const s = text(raw).trim();
  if (!s || s.length > 500) return '';
  if (/^qq-group:\d{0,12}$/.test(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function asNotice(raw: unknown): LicenseNotice | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const n = raw as Record<string, unknown>;
  const severity = n.severity === 'error' ? 'error' : n.severity === 'warning' ? 'warning' : 'info';
  const id = text(n.id).trim();
  const title = text(n.title).trim();
  const body = text(n.body).trim();
  if (!id || (!title && !body)) return undefined;
  return {
    id: id.slice(0, 100),
    severity,
    title: title.slice(0, 120),
    body: body.slice(0, 4000),
    actionLabel: text(n.actionLabel).slice(0, 60),
    actionUrl: safeActionUrl(n.actionUrl),
    dismissible: n.dismissible !== false,
    once: n.once !== false,
    priority: Number(n.priority) || 0,
  };
}

function asNotices(raw: unknown): LicenseNotice[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(asNotice).filter((n): n is LicenseNotice => !!n);
}

async function post(path: string, body: unknown): Promise<LicenseApiResult> {
  try {
    const res = await withTimeout(
      requestUrl({
        url: `${currentLicenseApiBase()}${path}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        throw: false,
      }),
      8000,
    );
    let raw: unknown = null;
    try {
      raw = res.json;
    } catch {
      /* 2xx 但不是 JSON（反代错误页等）：按坏响应处理，不算成功 */
      raw = null;
    }
    const data: Record<string, unknown> =
      raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const ok2xx = res.status >= 200 && res.status < 300;
    let error = text(data.error).trim();
    if (!error && !ok2xx) error = res.status >= 500 ? 'server_error' : `http_${res.status}`;
    /* 只有明确 ok:true 才是成功；200 的 {} / 无关 JSON 不能冒充服务端结论 */
    if (!error && data.ok !== true) error = 'server_error';
    const status = text(data.status);
    const codeId = text(data.codeId);
    const plan = text(data.plan);
    const serverTime = text(data.serverTime);
    return {
      ok: ok2xx && data.ok === true && !error,
      error: error || undefined,
      status: status || undefined,
      known: typeof data.known === 'boolean' ? data.known : undefined,
      activated: typeof data.activated === 'boolean' ? data.activated : undefined,
      used: typeof data.used === 'number' ? data.used : undefined,
      maxAct: typeof data.maxAct === 'number' ? data.maxAct : undefined,
      codeId: codeId || undefined,
      revoked: data.revoked === true ? true : undefined,
      plan: plan || undefined,
      exp: typeof data.exp === 'number' ? data.exp : undefined,
      legacy: data.legacy === true ? true : undefined,
      legacyOver: data.legacyOver === true ? true : undefined,
      policy: asPolicy(data.policy),
      notices: asNotices(data.notices),
      notice: asNotice(data.notice),
      serverTime: serverTime || undefined,
    };
  } catch (e) {
    const msg = (e as Error)?.message || 'offline';
    return { ok: false, error: msg === 'timeout' ? 'timeout' : 'offline' };
  }
}

/** 首次激活时上报；服务端按 installId 判断是不是同一台设备。 */
export function activateOnline(code: string, meta: LicenseApiMeta): Promise<LicenseApiResult> {
  return post('/v1/activate', { code, ...meta });
}

/** 存量码首次上报：服务端已知码只登记设备，不占新名额。 */
export function backfillOnline(code: string, meta: LicenseApiMeta): Promise<LicenseApiResult> {
  return post('/v1/backfill', { code, ...meta });
}

/** 已激活用户每次启动时上报一次，用于统计活跃用户与版本分布。 */
export function checkOnline(code: string, meta: LicenseApiMeta): Promise<LicenseApiResult> {
  return post('/v1/check', { code, ...meta });
}

/** 用户主动清除本机授权时调用，释放一个设备名额；失败由调用方挂起下次补发。 */
export function deactivateOnline(code: string, meta: LicenseApiMeta): Promise<LicenseApiResult> {
  return post('/v1/deactivate', { code, installId: meta.installId });
}

