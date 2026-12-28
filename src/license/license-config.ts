/* ============================================================
 * bz-bill · 在线授权服务地址配置（license/license-config.ts）
 *
 * 授权接口的地址不写死：默认 `https://baizai.xyz/lic`，但作者可以在线换。
 * 换法就是改仓库里的 `docs/license.json`（`apiBase` 字段），推到 GitHub
 * 与码云；插件启动时三源（GitHub / 反代 / 码云）各拉一次，谁先给合法
 * 内容用谁，拉到后落进插件 data.json 缓存 24 小时。
 *
 * 几条边界：
 *   · 只认 https 地址；格式不对 / 拉不到就继续用上次缓存或默认值。
 *   · 这是纯公开配置（不含密钥），不改域名解析、不发版就能生效。
 *   · 网络失败不抛异常：返回 ok=false，由 plugin.ts 决定何时重试。
 * ============================================================ */

import { requestUrl } from 'obsidian';
import { TIMEOUT_JSON_MS, fetchFirstValid, proxyUrl, withBust, withTimeout } from './remote-source';
import type { SourceId } from './remote-source';
import { DEFAULT_LICENSE_API_BASE, normalizeApiBase } from './license-api-url.mjs';

export { DEFAULT_LICENSE_API_BASE, normalizeApiBase };

const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz-bill/main/docs/license.json';
const GITEE_RAW = 'https://gitee.com/ntbl/bz-bill/raw/main/docs/license.json';

/** 三条源，顺序即优先级 */
export const LICENSE_CONFIG_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW];

/** 按源取地址（fetchFirstValid 用） */
const URL_BY_SOURCE: Record<SourceId, string> = {
  github: GITHUB_RAW,
  proxy: proxyUrl(GITHUB_RAW),
  gitee: GITEE_RAW,
};

/** 在线配置成功拉到后的缓存时长：24 小时 */
export const LICENSE_CONFIG_TTL_MS = 24 * 60 * 60 * 1000;

/** 同一会话里失败后的重试间隔：别让反复操作把三条源当接口刷 */
export const LICENSE_CONFIG_REFRESH_GAP_MS = 60 * 1000;

/** 在线配置 HTTP 通道（测试注入用）：返回正文；null = 这次没拿到 */
export type LicenseConfigHttp = (url: string, timeoutMs: number) => Promise<string | null>;

let apiBase = DEFAULT_LICENSE_API_BASE;
let lastAttemptAt = 0;
let inflight: Promise<LicenseConfigRefresh> | null = null;

/** 取 `docs/license.json` 里的 apiBase；JSON 坏了 / 字段不合法返回空串 */
export function parseLicenseConfig(text: string | null): string {
  if (!text) return '';
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object') return '';
    return normalizeApiBase((raw as Record<string, unknown>).apiBase);
  } catch {
    return '';
  }
}

/** 当前生效的授权服务地址（默认值 / 在线配置 / 上次缓存） */
export function currentLicenseApiBase(): string {
  return apiBase;
}

/**
 * 写一个生效地址：空串 / 不合法 → 退回默认。
 * 返回最终生效的值。
 */
export function setLicenseApiBase(base: unknown): string {
  apiBase = normalizeApiBase(base) || DEFAULT_LICENSE_API_BASE;
  return apiBase;
}

async function defaultHttpGet(url: string, timeoutMs: number): Promise<string | null> {
  try {
    return await withTimeout(
      requestUrl({ url, method: 'GET', throw: false })
        .then((resp) => {
          if (!resp || resp.status < 200 || resp.status >= 300) return null;
          return resp.text;
        })
        .catch(() => null),
      timeoutMs,
    );
  } catch {
    return null;
  }
}

let http: LicenseConfigHttp = defaultHttpGet;

export interface LicenseConfigRefresh {
  /** 这次有没有真的拿到一份合法配置 */
  ok: boolean;
  /** 拉完以后生效的地址（没拉到就是原来的值） */
  apiBase: string;
}

export interface RefreshConfigOpts {
  /** 距上次尝试不足该间隔（毫秒）就跳过；0 = 每次都拉。缺省 60 秒 */
  gapMs?: number;
  /** 单源超时，缺省 15 秒 */
  timeoutMs?: number;
  /** 整个功能的总预算，缺省 45 秒 */
  budgetMs?: number;
  /** 当前时刻（测试注入），缺省 Date.now() */
  now?: number;
}

/**
 * 拉一次在线配置：三源并发/顺次（走 fetchFirstValid），第一份合法内容生效。
 * 失败什么都不改，调用方继续用当前地址。并发调用共用同一个 Promise。
 */
export async function refreshLicenseApiConfig(
  opts: RefreshConfigOpts = {},
): Promise<LicenseConfigRefresh> {
  const now = opts.now ?? Date.now();
  const gap = opts.gapMs ?? LICENSE_CONFIG_REFRESH_GAP_MS;
  if (gap > 0 && lastAttemptAt > 0 && now - lastAttemptAt < gap) {
    return { ok: false, apiBase };
  }
  if (inflight) {
    if (gap > 0) return inflight;
    /* 强制刷新但上一次还在路上：最多等一小会儿就先回去（激活不能一直卡在
       配置请求上）；它迟到拿到的新地址仍会在模块里生效。 */
    const current = inflight;
    const wait = opts.budgetMs ?? 6000;
    return await new Promise<LicenseConfigRefresh>((resolve) => {
      const timer = window.setTimeout(() => resolve({ ok: false, apiBase }), wait);
      current.then(
        (r) => {
          window.clearTimeout(timer);
          resolve(r);
        },
        () => {
          window.clearTimeout(timer);
          resolve({ ok: false, apiBase });
        },
      );
    });
  }
  lastAttemptAt = now;
  inflight = (async (): Promise<LicenseConfigRefresh> => {
    const got = await fetchFirstValid(
      (source, timeoutMs) => http(withBust(URL_BY_SOURCE[source]), timeoutMs),
      (text) => !!parseLicenseConfig(text),
      { timeoutMs: opts.timeoutMs ?? TIMEOUT_JSON_MS, budgetMs: opts.budgetMs },
    );
    if (!got) return { ok: false, apiBase };
    const next = parseLicenseConfig(got.text);
    if (!next) return { ok: false, apiBase };
    apiBase = next;
    return { ok: true, apiBase: next };
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 清空状态（不动任何业务数据） */
export function _resetLicenseConfigForTests(): void {
  apiBase = DEFAULT_LICENSE_API_BASE;
  lastAttemptAt = 0;
  inflight = null;
  http = defaultHttpGet;
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setLicenseConfigHttpForTests(fn: LicenseConfigHttp | null): void {
  http = fn || defaultHttpGet;
}