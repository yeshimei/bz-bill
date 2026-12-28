/* ============================================================
 * bz-bill · 激活码停用名单（src/data/revoked.ts）
 *
 * 激活码是**离线签名**的：签名只证明「这枚码是作者发的」，证明不了
 * 「它现在还有效」。退款、公开分享、倒卖出去的码，签名全都合法。
 * 停用名单补的就是这一段——作者把码号写进公开的 docs/revoked.json，
 * 插件联网取回来，命中就降级。
 *
 * 三条硬约束：
 *   1. **只存码号，不存码原文**：名单是公开文件，贴原文等于把码公开。
 *      老码（BZR1，payload 里没有 id）退回存码的摘要。
 *   2. **必须验签**：否则代理 / 机场 / 公共 WiFi 能塞一份假名单，把所有
 *      付费用户打回基础版——那是比盗版更糟的事故。验签不过一律当「没拉到」。
 *   3. **拉不到就放行**：离线用户本来就不该被这道门卡住。代价是「屏蔽
 *      三条源」就能绕过，这是离线授权的天花板，不假装能补。
 *
 * 本地只存两样东西：
 *   · `code`——当前已被判死的那枚码原文。断网重启也能立刻降级，并且
 *     它让这枚码「贴不回来」（激活入口先查这里，不必等网络）。
 *   · `at`——见过的最大名单版本。防重放：拿一份几天前的旧名单回来，
 *     被封的码会复活，所以旧名单直接丢掉。
 * 名单内容本身不落盘：每次启动重拉。
 * ============================================================ */
import { requestUrl } from 'obsidian';
import { b64urlToBytes, parseLicense, verifySignedBytes } from './verify';
import { TIMEOUT_JSON_MS, proxyUrl, withBust } from './remote-source';
import { BUILTIN_REVOKED_IDS, BUILTIN_REVOKED_UPDATED_AT } from './revoked-builtin';
import { noteServerDateHeader } from './trusted-clock';

const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz-bill/master/docs/revoked.json';
const GITEE_RAW = 'https://gitee.com/ntbl/bz-bill/raw/master/docs/revoked.json';

/**
 * 三条源：GitHub、反代、码云（2026-11-29）。
 *
 * 顺序固定，不再按语言分支——名单是三源**并发**取、取回后比 `updatedAt`，
 * 谁先发不影响结果，也不影响总耗时。
 */
export const REVOKED_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW];

/** 三条下载通道，顺序固定；实际拉取就是并发全发 */
export function revokedOrder(): readonly string[] {
  return REVOKED_URLS;
}

/** 本地状态键。带版本号：将来换结构时老状态自动作废 */
export const REVOKED_STATE_KEY = 'bz-bill:revoked:v1';

/**
 * 自动核对的间隔（2026-11-22 定）：只在启动时查一次，**24 小时内不重复**。
 *
 * 反复启停 Obsidian、切库、插件重载都不该把两个 CDN 当接口刷。用户想立刻
 * 生效就点设置页那枚「核对」——那条路 force，不走这个间隔。
 */
export const REVOKED_CHECK_GAP_MS = 24 * 60 * 60 * 1000;

/** 激活与后台共用同一个上限（2026-11-29）：小 JSON 统一 15 秒 */
export const REVOKED_ACTIVATE_TIMEOUT_MS = TIMEOUT_JSON_MS;

/** 后台拉取沿用同一个值；拉不到不打扰任何人 */
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS;

/** 老码摘要长度（sha256 十六进制前 16 位 = 64 bit，够防撞） */
const HASH_LEN = 16;

/** 名单结构。`sig` 覆盖固定拼接串，不签 JSON 原文（换行与键序都会漂） */
export interface RevokedDoc {
  v: 1;
  updatedAt: number;
  ids: string[];
  hashes: string[];
  sig: string;
  /**
   * 签名覆盖的**原始**数组（2026-11-28）。
   *
   * `ids` / `hashes` 是过滤后的匹配集；签名必须按原文数组算——生产端
   * 签名脚本不过滤，运行时若先丢坏条目再验签，一条写错的码号就会让
   * 整份名单验签失败，所有人激活被拒。缺省时退回 `ids` / `hashes`
   * （测试与老调用方仍按旧形状构造）。
   */
  signIds?: string[];
  signHashes?: string[];
}

export type RevokedHttp = (
  url: string,
  timeoutMs: number,
) => Promise<string | RevokedHttpError | null>;

/** clear = 名单拉到了且没有这枚码；hit = 命中；unknown = 没拉到 / 验签不过 / 旧名单；skipped = 24 小时内已经查过 */
export type RevokedVerdict = 'clear' | 'hit' | 'unknown' | 'skipped';

/** 拉取失败的结构化原因：offline = 本机没网；source = 源回了但不可用 / 超时 */
export type RevokedFail = 'offline' | 'source';

export interface RevokedHttpError {
  error: RevokedFail;
}

/** 上次核对失败的原因（内存态，设置页用）；核对成功即清零 */
let lastFailure: RevokedFail | null = null;

export function revokedLastFailure(): RevokedFail | null {
  return lastFailure;
}


/** 停用标记的来源：旧版静态名单 / 在线授权服务。服务端标记只能由在线核对清除。 */
/** 拉取失败的结构化原因：offline = 本机没网；source = 源回了但不可用 / 超时 */
export function revokedFailureOf(error: unknown): RevokedFail {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  if (
    /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED/i.test(
      msg,
    )
  ) {
    return 'offline'
  }
  return offlineNow() ? 'offline' : 'source'
}

/** 本地存储的最小接口；浏览器里就是 localStorage，测试注入内存实现 */
export interface LicenseStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

let storageOverride: LicenseStorage | null = null

function store(): LicenseStorage | null {
  if (storageOverride) return storageOverride
  try {
    return typeof window.localStorage === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export type RevokedSource = 'list' | 'server';

interface State {
  /** 已被判死的码原文；空 = 没有 */
  code: string;
  /** 见过的最大名单版本（updatedAt） */
  at: number;
  /** 上次成功核对（旧名单或在线服务）的时刻（0 = 从没成功过）：24 小时节流与设置页都用它 */
  checkedAt: number;
  /** 这枚码的停用结论来自哪里；缺省按旧版静态名单处理 */
  source: RevokedSource;
}

const EMPTY: State = { code: '', at: 0, checkedAt: 0, source: 'list' };

let cached: State | null = null;
let inflight: Promise<RevokedVerdict> | null = null;

/**
 * 正式存储后端（2026-11-28）：指向 data.json，与授权状态同口径。
 *
 * 只清 localStorage 不该让「已判死」这件事消失：换机、清缓存、同步时
 * 至少还有一份正式数据。宿主启动时注入；纯函数测试传 null 退回 localStorage。
 */
export interface RevokedBackend {
  read(): unknown;
  write(raw: { code: string; at: number; checkedAt: number; source: RevokedSource }): void;
}

let backend: RevokedBackend | null = null;

export function setRevokedBackend(b: RevokedBackend | null): void {
  backend = b;
  cached = null;
}

/* ── 本地状态 ─────────────────────────────────────────────── */

function stateOf(o: Partial<State> | null | undefined): State {
  return {
    code: typeof o?.code === 'string' ? o.code : '',
    at: typeof o?.at === 'number' && Number.isFinite(o.at) && o.at > 0 ? o.at : 0,
    checkedAt:
      typeof o?.checkedAt === 'number' && Number.isFinite(o.checkedAt) && o.checkedAt > 0
        ? o.checkedAt
        : 0,
    /* 老 data.json 没有 source：按旧版静态名单处理（在线核对成功后仍能清掉） */
    source: o?.source === 'server' ? 'server' : 'list',
  };
}

function readState(): State {
  /* 先读 data.json：它是真相，localStorage 只是换机 / 清缓存后的兜底 */
  try {
    const raw = backend?.read();
    /* 对象即真相（哪怕是全零：那表示已清空，不能让旧 localStorage 复活） */
    if (raw && typeof raw === 'object') return stateOf(raw);
  } catch {
    /* 读文件失败：退回 localStorage */
  }
  try {
    const raw = store()?.getItem(REVOKED_STATE_KEY);
    if (!raw) return EMPTY;
    return stateOf(JSON.parse(raw) as Partial<State> | null);
  } catch {
    return EMPTY;
  }
}

function writeState(s: State): void {
  try {
    backend?.write({ code: s.code, at: s.at, checkedAt: s.checkedAt, source: s.source });
  } catch {
    /* 宿主写内存失败不该拦住判定 */
  }
  try {
    store()?.setItem(REVOKED_STATE_KEY, JSON.stringify(s));
  } catch {
    /* 隐私模式 / 无 localStorage：本次会话内存里还有，写不进去不算错误 */
  }
}

function st(): State {
  if (!cached) cached = readState();
  return cached;
}

/** 当前已被判死的码（同步，给 entitlement 的每帧判定用） */
export function revokedCode(): string {
  return st().code;
}

/** 见过的最大名单版本（0 = 从没拉到过） */
export function revokedSeenAt(): number {
  return st().at;
}

/** 上次成功核对名单的时刻（0 = 从没成功过） */
export function revokedCheckedAt(): number {
  return st().checkedAt;
}

/** 当前停用标记来自旧名单还是在线服务（没有标记时是 list） */
export function revokedSource(): RevokedSource {
  return st().source;
}

/** 记下这枚码已停用。`at` 只往大里走，别被旧名单顶回去 */
export function markRevoked(code: string, at: number, source: RevokedSource = 'list'): void {
  const cur = st();
  const clean = code.trim();
  /* 同一枚码已经是服务端权威封禁：旧名单命中不能把来源降级 */
  const nextSource: RevokedSource = cur.code === clean && cur.source === 'server' ? 'server' : source;
  const next: State = {
    code: clean,
    at: Math.max(at, cur.at),
    checkedAt: cur.checkedAt,
    source: clean ? nextSource : 'list',
  };
  cached = next;
  writeState(next);
}

/** 在线核对成功：记核对时刻并清掉上次失败原因（设置页「上次核对」读这个） */
export function markRevokedChecked(now = Date.now()): void {
  const cur = st();
  const at = Number.isFinite(now) && now > 0 ? now : Date.now();
  lastFailure = null;
  const next: State = { ...cur, checkedAt: at };
  cached = next;
  writeState(next);
}

/**
 * 在线授权服务明确确认「这枚码有效」：清掉停用标记，同时把内置快照的
 * 版本闸门顶过去（服务端确认比随包快照更新），并记下核对时刻。
 *
 * 只有服务端给出的有效结论能走这里；旧名单的 checkRevoked 仍无权清除
 * 来源为 server 的停用标记。
 */
export function clearRevokedByServer(now = Date.now()): void {
  const cur = st();
  const checkedAt = Number.isFinite(now) && now > 0 ? now : Date.now();
  const next: State = {
    code: '',
    at: Math.max(cur.at, BUILTIN_REVOKED_UPDATED_AT),
    checkedAt,
    source: 'list',
  };
  lastFailure = null;
  cached = next;
  writeState(next);
}

/** 解封（名单里已经没有这枚码了）：清掉码，但版本号留着防重放 */
export function clearRevoked(): void {
  const cur = st();
  if (!cur.code) return;
  const next: State = { code: '', at: cur.at, checkedAt: cur.checkedAt, source: 'list' };
  cached = next;
  writeState(next);
}

/* ── 解析与验签 ───────────────────────────────────────────── */

/**
 * 签名覆盖的固定串。两端必须一字不差，所以**不用 JSON 原文**——
 * 键序、缩进、换行只要有一处不同，验签就会永远过不去。
 * 两份数组各排一次序：作者手改名单时顺序无关。
 */
export function revokedSignText(
  doc: Pick<RevokedDoc, 'v' | 'updatedAt' | 'ids' | 'hashes' | 'signIds' | 'signHashes'>,
): string {
  /* 大小写也在这里抹平：作者手写名单时可能写小写，解析端会转成大写，
     两端各转一次才是同一个串——否则「名单写小写、签名照小写签」，
     验签时用大写重算就永远过不去。 */
  /* 验签用**原文数组**：过滤只用于匹配，不能先把坏条目丢掉再算签名串，
     否则一条写错的码号会让整份名单验不过（2026-11-28）。 */
  const ids = (doc.signIds ?? doc.ids).map((x) => x.trim().toUpperCase()).sort();
  const hashes = (doc.signHashes ?? doc.hashes).map((x) => x.trim().toLowerCase()).sort();
  return ['bzr-revoked', String(doc.v), String(doc.updatedAt), ids.join(','), hashes.join(',')].join(
    '\n',
  );
}

const ID_RE = /^(BZB|BZR|REV)-[A-Z0-9][A-Z0-9-]{2,39}$/;
const HASH_RE = /^[0-9a-f]{16,64}$/;

/**
 * 远端文本 → 名单。`null` = 整份不可用。
 *
 * 单条坏（码号格式不对 / 摘要不是十六进制）只丢那一条，不整份作废；
 * 空数组合法（真的没人被封）。`sig` 缺了整份不可用——没签名的名单
 * 一分钱都不值。
 */
export function parseRevoked(raw: unknown): RevokedDoc | null {
  let doc: unknown = raw;
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const o = doc as Record<string, unknown>;
  if (o.v !== 1) return null;
  if (typeof o.updatedAt !== 'number' || !Number.isFinite(o.updatedAt) || o.updatedAt <= 0) return null;
  if (!Array.isArray(o.ids) || !Array.isArray(o.hashes)) return null;
  if (typeof o.sig !== 'string' || !o.sig) return null;

  /*
   * 两份数组分开做：
   *   · signIds / signHashes —— 只归一化、不过滤、不去重，签名串用它们算；
   *   · ids / hashes         —— 过滤后的匹配集，坏条目只影响自己。
   * 生产端签名脚本不过滤，两端必须按同一份原文算签名串。
   */
  const signIds: string[] = [];
  for (const x of o.ids) {
    if (typeof x === 'string') signIds.push(x.trim().toUpperCase());
  }
  const ids: string[] = [];
  for (const id of signIds) {
    if (!ID_RE.test(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  const signHashes: string[] = [];
  for (const x of o.hashes) {
    if (typeof x === 'string') signHashes.push(x.trim().toLowerCase());
  }
  const hashes: string[] = [];
  for (const h of signHashes) {
    if (!HASH_RE.test(h) || hashes.includes(h)) continue;
    hashes.push(h);
  }
  return { v: 1, updatedAt: o.updatedAt, ids, hashes, sig: o.sig, signIds, signHashes };
}


/** 验签。任何异常都算「不过」，不能把「验不了」当成「验过了」 */
export async function verifyRevoked(doc: RevokedDoc): Promise<boolean> {
  try {
    const bytes = new TextEncoder().encode(revokedSignText(doc));
    return await verifySignedBytes(bytes, b64urlToBytes(doc.sig));
  } catch {
    return false;
  }
}

/** 码原文的 sha256 前 16 位：老码没有码号，只能按摘要封 */
export async function codeHash(code: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.trim()));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HASH_LEN);
}

/**
 * 这枚码在不在名单里。
 *
 * 新码按码号比（大小写不敏感）；BZR1 老码没有 id，退回摘要。
 * 名单里两条都没写时直接 false，连摘要都不用算。
 */
export async function revokedHit(code: string, doc: RevokedDoc): Promise<boolean> {
  const payload = parseLicense(code)?.payload;
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : '';
  if (id) return doc.ids.includes(id);
  if (doc.hashes.length === 0) return false;
  return doc.hashes.includes(await codeHash(code));
}

/**
 * 内置名单（随包发布的那份快照）是否命中。**同步**，给每帧判定用。
 *
 * 闸门：设备已经拿到过不早于内置版本的线上名单（`revokedSeenAt() >=
 * BUILTIN_REVOKED_UPDATED_AT`）时直接返回 false，以联网结果为准。
 * 这是解封的唯一出口——内置名单只能加不能减，没有这道闸门，被解封的
 * 用户会被旧版本永久锁死。
 *
 * 只认码号：老码（BZR1）没有 id，摘要要异步算，交给联网名单那条路。
 * 2026-11-22 之后签发的码都带 id，这一层覆盖的是绝大多数情况。
 */
export function builtinRevokedHit(code: string): boolean {
  const clean = code.trim();
  if (!clean) return false;
  if (!BUILTIN_REVOKED_UPDATED_AT) return false;
  if (revokedSeenAt() >= BUILTIN_REVOKED_UPDATED_AT) return false;
  const payload = parseLicense(clean)?.payload;
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : '';
  if (!id) return false;
  return BUILTIN_REVOKED_IDS.includes(id);
}

/* ── 拉取 ─────────────────────────────────────────────────── */

/** `?t=` 破缓存：三条源各自会缓存一份，旧名单会把已封的码救活 */
function bust(url: string): string {
  return withBust(url);
}

/** 本机是否明确处于断网状态（拿不到浏览器 API 就当没断） */
function offlineNow(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

/**
 * 把请求异常归成「本机没网」或「源不可达」。
 *
 * 只认明确的断网错误码；其余一律算源的问题——宁可让用户看「源不可达」，
 * 也不要在有网时冤枉他的网络。
 */
function failureOf(error: unknown): RevokedFail {
  return revokedFailureOf(error);
}

async function requestText(
  url: string,
  timeoutMs: number,
): Promise<string | RevokedHttpError | null> {
  let timer: number | null = null;
  try {
    /* 超时算源不可达：本机没网时通常直接报错，不会拖满超时 */
    const timeout = new Promise<RevokedHttpError>((resolve) => {
      timer = window.setTimeout(() => resolve({ error: 'source' }), timeoutMs);
    });
    const req = requestUrl({ url, method: 'GET', throw: false })
      .then((resp) => {
        if (!resp || resp.status < 200 || resp.status >= 300) {
          return { error: offlineNow() ? ('offline' as const) : ('source' as const) };
        }
        /* 顺手校时：停用名单是激活时必经的联网请求，响应头的 Date 是
           不受本地系统时钟影响的真实时间。拿它把高水位顶正，
           「激活前先把时间调早」就绕不过去了。拿不到也不影响名单判定。 */
        noteServerDateHeader(resp.headers);
        return resp.text;
      })
      .catch((error: unknown) => ({ error: failureOf(error) }));
    return await Promise.race([req, timeout]);
  } catch (error) {
    return { error: failureOf(error) };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

let http: RevokedHttp = requestText;

/** 生产环境注入平台层 requestUrl 适配器（core 不直接碰 obsidian 通道时用；传 null 回退回直接请求） */
export function setRevokedHttp(fn: RevokedHttp | null): void {
  http = fn || requestText;
}

/**
 * 三条源并发，**第一份可信的名单到了就用**（2026-12-01 改）。
 *
 * 原来等三条全齐再取 `updatedAt` 最大，正确性优先；真机上 GitHub raw 连不上
 * 会把 requestUrl 拖满 15s，码云 0.7s 就回，于是每次激活都卡十几秒。现在改为
 * 先回者胜，但「可信」仍卡三道，速度换来的不是放行尺度：
 *   · 验签不过 → 当没拉到（防代理 / 公共 WiFi 塞假名单）；
 *   · `updatedAt` 早于内置名单版本 → 当没拉到（防旧名单把已封的码救活）；
 *   · 其余源的失败照常归类，供设置页区分「没网」和「源不可达」。
 * 本地已封码时的旧名单闸门仍在 `checkRevoked`，双保险。
 */
async function pull(timeoutMs: number): Promise<RevokedDoc | null> {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = revokedOrder().length;
    let sawOffline = false;
    let sawSource = false;

    const finish = (doc: RevokedDoc | null): void => {
      if (settled) return;
      settled = true;
      lastFailure = doc ? null : sawOffline && !sawSource ? 'offline' : 'source';
      resolve(doc);
    };

    for (const url of revokedOrder()) {
      void http(bust(url), timeoutMs)
        .catch((error: unknown) => ({ error: failureOf(error) }))
        .then(async (result) => {
          if (settled) return;
          if (typeof result === 'string') {
            const doc = parseRevoked(result);
            if (
              doc &&
              (await verifyRevoked(doc)) &&
              doc.updatedAt >= BUILTIN_REVOKED_UPDATED_AT &&
              (doc.updatedAt >= revokedSeenAt() || !revokedCode())
            ) {
              finish(doc);
              return;
            }
            sawSource = true;
          } else if (result?.error === 'offline') {
            sawOffline = true;
          } else {
            sawSource = true;
          }
          remaining -= 1;
          if (remaining === 0) finish(null);
        });
    }
  });
}

/* ── 对外 ─────────────────────────────────────────────────── */

/**
 * 拉一次名单并判定这枚码。**激活入口用它，不节流**。
 *
 * unknown 的语义是「这次没结论」，不是「这枚码有问题」：网络挂了、两个源
 * 都没回、验签不过、拿到的比本地见过的还旧——全都归这里。调用方按「必须
 * 联网」处理，但不要在界面上说「码无效」。
 */
export async function checkRevoked(
  code: string,
  timeoutMs = REVOKED_ACTIVATE_TIMEOUT_MS,
): Promise<RevokedVerdict> {
  const clean = code.trim();
  if (!clean) return 'unknown';

  const doc = await pull(timeoutMs);
  if (!doc) return 'unknown';

  const seen = revokedSeenAt();
  /* 旧名单：拿一份几天前的合法名单回来就能让已封的码复活，直接丢掉。
     本地没命中时没这层风险，照收——否则作者一回滚名单就永久卡死。 */
  if (doc.updatedAt < seen && revokedCode()) {
    lastFailure = 'source';
    return 'unknown';
  }

  /* 拉到可用的名单 = 这次核对成功：版本号与「上次核对时间」一起更新。
     24 小时节流只看 checkedAt，所以失败（网络/验签/旧名单）不会把下一次
     自动核对推迟一天。 */
  const next: State = {
    code: st().code,
    at: Math.max(seen, doc.updatedAt),
    checkedAt: Date.now(),
    source: st().code ? st().source : 'list',
  };
  cached = next;
  writeState(next);

  if (await revokedHit(clean, doc)) {
    markRevoked(clean, doc.updatedAt, 'list');
    return 'hit';
  }
  /* 名单里已经没有它了（作者解封）：本地标记要跟着清，否则解封也回不来。
     但服务端封禁标记旧名单无权清除，只能由在线核对确认后清。 */
  if (revokedCode() === clean) {
    if (revokedSource() === 'server') return 'unknown';
    clearRevoked();
  }
  return 'clear';
}

/**
 * 自动核对（启动时调一次）。**24 小时内不重复**：成功拉到过名单就把
 * checkedAt 写下来，插件反复加载、切库、重载都不会再打 CDN。
 *
 * `force` 给设置页那枚「核对」按钮用：用户主动要最新结果，跳过 24 小时。
 * 返回值里的 `skipped` = 这 24 小时内已经查过，不是失败。
 */
export async function refreshRevoked(
  code: string,
  opts: { force?: boolean } = {},
): Promise<RevokedVerdict> {
  if (inflight) return inflight;
  const clean = code.trim();
  if (!clean) return 'unknown';

  const now = Date.now();
  /* 已命中时缩短到 10 分钟：作者解封后用户不必等满 24 小时（重启即恢复） */
  const gap = revokedCode() ? Math.min(REVOKED_CHECK_GAP_MS, 10 * 60_000) : REVOKED_CHECK_GAP_MS;
  /* `since < 0` = 本地记的核对时刻比现在还晚（用户把系统时间调到过未来、
     或手改了 checkedAt）。这时**不能**当成「刚查过」——否则一次未来时间就把
     撤销名单永久冻住，被封的码永远不会再核对。负数一律重查。 */
  const since = now - revokedCheckedAt();
  if (!opts.force && since >= 0 && since < gap) return 'skipped';

  inflight = (async () => {
    try {
      return await checkRevoked(clean, FETCH_TIMEOUT_MS);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空会话状态（**不动** localStorage：持久化用例要用它） */
export function _resetRevokedForTests(): void {
  cached = null;
  inflight = null;
  http = requestText;
  lastFailure = null;
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setStorageForTests(s: LicenseStorage | null): void {
  storageOverride = s;
  cached = null;
}

export function _setRevokedHttpForTests(fn: RevokedHttp | null): void {
  http = fn || requestText;
}
