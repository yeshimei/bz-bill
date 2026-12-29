/* ============================================================
 * 授权服务地址的唯一真源（src/license/license-api-url.mjs）
 *
 * 插件（license-config.ts）与作者脚本（scripts/set-license-api.mjs）
 * 共用这一份：默认地址与 https 规整规则只改这里。
 * ============================================================ */

/** 默认授权服务地址：已备案域名 + HTTPS 证书（nginx 反代到 8787 的 /v1/*） */
export const DEFAULT_LICENSE_API_BASE = 'https://baizai.xyz/lic';

/**
 * 规整一个候选地址：只收 https，去掉末尾斜杠；不合法返回空串。
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeApiBase(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 200) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || !url.hostname) return '';
    if (url.search || url.hash) return '';
  } catch {
    return '';
  }
  return trimmed;
}
