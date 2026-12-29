/** @vitest-environment jsdom */
import { createSign, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const requestUrlMock = vi.hoisted(() => vi.fn())
const latestVersionMock = vi.hoisted(() => vi.fn(async () => '1.0.1'))
vi.mock('../src/license/plugin-update', () => ({ ensureLatestVersion: latestVersionMock }))
vi.mock('obsidian', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, requestUrl: requestUrlMock, apiVersion: '1.8.7' }
})

import {
  _resetLicenseConfigForTests,
  _setLicenseConfigHttpForTests,
  currentLicenseApiBase,
  parseLicenseConfig,
  refreshLicenseApiConfig,
} from '../src/license/license-config'
import {
  activateOnline,
  backfillOnline,
  checkOnline,
  licenseApiMeta,
  normalizePolicy,
  type LicenseApiMeta,
} from '../src/license/license-api'
import {
  _resetEntitlementForTests,
  _setEntitlementStorageForTests,
  applyOnlineActivation,
  getLicenseState,
  isPaid,
  setEntitlementVersions,
  setMinVersionBlock,
  setOfflinePolicyBlock,
} from '../src/license/entitlement'
import { _resetRevokedForTests } from '../src/license/revoked'
import { setVerifyPublicKeysForTest } from '../src/license/verify'

describe('在线授权配置与请求 meta', () => {
  beforeEach(() => _resetLicenseConfigForTests())
  afterEach(() => _resetLicenseConfigForTests())

  it('parseLicenseConfig 只收 https 并去掉末尾斜杠', () => {
    expect(parseLicenseConfig('{"apiBase":"https://lic.example.com/api/"}')).toBe(
      'https://lic.example.com/api',
    )
    expect(parseLicenseConfig('{"apiBase":"http://lic.example.com"}')).toBe('')
    expect(parseLicenseConfig('not json')).toBe('')
  })

  it('refreshLicenseApiConfig 拉到合法配置后切换生效地址', async () => {
    _setLicenseConfigHttpForTests(async () => '{"apiBase":"https://lic.example.com/lic"}')
    const res = await refreshLicenseApiConfig({ gapMs: 0, timeoutMs: 1000, budgetMs: 2000 })
    expect(res).toEqual({ ok: true, apiBase: 'https://lic.example.com/lic' })
    expect(currentLicenseApiBase()).toBe('https://lic.example.com/lic')
  })

  it('请求 meta 带上 plugin=bill', () => {
    expect(licenseApiMeta('install-1', '1.0.1', 'vault-1', '测试库').plugin).toBe('bill')
  })

  it('normalizePolicy 统一缺省值，非对象返回 undefined', () => {
    expect(normalizePolicy(null)).toBeUndefined()
    expect(normalizePolicy({ version: 2, offlineGraceDays: -1 })).toEqual({
      version: 2,
      requireOnlineActivation: true,
      offlineGraceDays: -1,
      enforceRevocation: true,
      announcementsEnabled: true,
      backfillEnabled: true,
      checkIntervalHours: 6,
      minPluginVersion: '',
    })
    expect(normalizePolicy({ checkIntervalHours: 0 })?.checkIntervalHours).toBe(6)
  })
})
describe('在线授权接口：激活 / 补录 / 停用 / 公告分支', () => {
  const meta: LicenseApiMeta = {
    installId: 'install-1',
    plugin: 'bill',
    platform: 'desktop',
    os: 'windows',
    pluginVersion: '1.0.1',
    obsidianVersion: '1.8.7',
    locale: 'zh-CN',
    tz: 'Asia/Shanghai',
  }

  beforeEach(() => {
    requestUrlMock.mockReset()
    _resetLicenseConfigForTests()
  })
  afterEach(() => _resetLicenseConfigForTests())

  it('activate 发送插件 meta 并解析策略与公告字段', async () => {
    requestUrlMock.mockResolvedValue({
      status: 200,
      json: {
        ok: true,
        status: 'active',
        codeId: 'BZB-2026-0001',
        policy: { requireOnlineActivation: false, offlineGraceDays: -1, minPluginVersion: '1.0.1' },
        notices: [
          {
            id: 'n1',
            severity: 'warning',
            title: '升级提示',
            body: '请升级',
            actionLabel: '加入群',
            actionUrl: 'qq-group:123456',
            dismissible: false,
            once: false,
            priority: 5,
          },
          { id: '', title: '无 id 丢弃' },
        ],
      },
    })
    const res = await activateOnline('BZB2.abc.def', meta)
    expect(requestUrlMock).toHaveBeenCalledTimes(1)
    const req = requestUrlMock.mock.calls[0]![0]!
    expect(req.url).toContain('/v1/activate')
    expect(JSON.parse(req.body ?? '')).toMatchObject({ code: 'BZB2.abc.def', plugin: 'bill' })
    expect(res.ok).toBe(true)
    expect(res.policy).toMatchObject({
      requireOnlineActivation: false,
      offlineGraceDays: -1,
      enforceRevocation: true,
      announcementsEnabled: true,
      backfillEnabled: true,
      checkIntervalHours: 6,
      minPluginVersion: '1.0.1',
    })
    expect(res.notices).toEqual([
      {
        id: 'n1',
        severity: 'warning',
        title: '升级提示',
        body: '请升级',
        actionLabel: '加入群',
        actionUrl: 'qq-group:123456',
        dismissible: false,
        once: false,
        priority: 5,
      },
    ])
  })

  it('公告动作地址只收 https 与 qq-group，危险协议丢弃', async () => {
    requestUrlMock.mockResolvedValue({
      status: 200,
      json: {
        ok: true,
        notices: [
          { id: 'js', title: '脚本', actionUrl: 'javascript:alert(1)' },
          { id: 'http', title: '明文', actionUrl: 'http://example.com/x' },
          { id: 'ok', title: '升级', actionUrl: 'https://example.com/up' },
          { id: 'qq', title: '加群', actionUrl: 'qq-group:123456' },
        ],
      },
    })
    const res = await activateOnline('BZB2.abc.def', meta)
    const urls = Object.fromEntries((res.notices ?? []).map((n) => [n.id, n.actionUrl]))
    expect(urls).toEqual({
      js: '',
      http: '',
      ok: 'https://example.com/up',
      qq: 'qq-group:123456',
    })
  })

  it('backfill 使用 /v1/backfill 并保留服务端错误码', async () => {
    requestUrlMock.mockResolvedValue({
      status: 200,
      json: { ok: false, error: 'code_not_found' },
    })
    const res = await backfillOnline('BZB2.abc.def', meta)
    expect(requestUrlMock.mock.calls[0]?.[0]?.url).toContain('/v1/backfill')
    expect(res.ok).toBe(false)
    expect(res.error).toBe('code_not_found')
  })

  it('check 被停用时返回 revoked 与单条公告', async () => {
    requestUrlMock.mockResolvedValue({
      status: 403,
      json: {
        ok: false,
        error: 'revoked',
        status: 'revoked',
        revoked: true,
        serverTime: '2026-12-28T00:00:00Z',
        notice: {
          id: 'ban-1',
          severity: 'error',
          title: '已停用',
          body: '此授权码已停用',
          dismissible: false,
        },
      },
    })
    const res = await checkOnline('BZB2.abc.def', meta)
    expect(res.ok).toBe(false)
    expect(res.revoked).toBe(true)
    expect(res.error).toBe('revoked')
    expect(res.serverTime).toBe('2026-12-28T00:00:00Z')
    expect(res.notice).toMatchObject({
      id: 'ban-1',
      severity: 'error',
      title: '已停用',
      dismissible: false,
    })
  })

  it('网络失败折算为 offline，不抛异常', async () => {
    requestUrlMock.mockRejectedValue(new Error('network down'))
    const res = await checkOnline('BZB2.abc.def', meta)
    expect(res).toEqual({ ok: false, error: 'offline' })
  })
})
describe('在线激活本地落盘与策略临时锁', () => {
  const b64url = (buf: Buffer): string =>
    Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const PUB_B64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const issue = (payload: object): string => {
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
    const signer = createSign('sha256')
    signer.update(bytes)
    const sig = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' })
    return `BZB2.${b64url(bytes)}.${b64url(sig)}`
  }
  class MemoryStorage {
    private m = new Map<string, string>()
    getItem(k: string): string | null { return this.m.has(k) ? (this.m.get(k) as string) : null }
    setItem(k: string, v: string): void { this.m.set(k, String(v)) }
  }
  beforeEach(() => {
    _resetEntitlementForTests()
    _resetRevokedForTests()
    _setEntitlementStorageForTests(new MemoryStorage())
    setVerifyPublicKeysForTest(PUB_B64, null)
    setEntitlementVersions('1.0.1', '1.0.1')
    latestVersionMock.mockReset()
    latestVersionMock.mockResolvedValue('1.0.1')
  })
  afterEach(() => {
    _resetEntitlementForTests()
    _resetRevokedForTests()
    setOfflinePolicyBlock(false)
    setMinVersionBlock(false)
    setVerifyPublicKeysForTest(null, null)
  })

  it('有效终身码通过在线落盘并解锁付费态', async () => {
    const code = issue({ v: 2, id: 'BZB-2026-9999', plan: 'lifetime', exp: 0 })
    const res = await applyOnlineActivation(code)
    expect(res.ok).toBe(true)
    expect(isPaid()).toBe(true)
  })

  it('过期码落盘失败且不改变付费态', async () => {
    const code = issue({ v: 2, id: 'BZB-2026-0002', plan: 'year', exp: Date.now() - 1000 })
    const res = await applyOnlineActivation(code)
    expect(res.ok).toBe(false)
    expect(isPaid()).toBe(false)
  })

  it('试用码先拉最新版号：落后拒绝，最新版放行', async () => {
    const code = issue({ v: 2, id: 'BZB-TR-2026-9999', plan: 'trial', exp: 0 })
    latestVersionMock.mockResolvedValueOnce('2.0.0')
    expect((await applyOnlineActivation(code)).ok).toBe(false)
    expect(latestVersionMock).toHaveBeenCalled()
    expect((await applyOnlineActivation(code)).ok).toBe(true)
  })

  it('离线宽限与最低版本锁可独立开关', () => {
    setOfflinePolicyBlock(true)
    expect(getLicenseState().offlineBlocked).toBe(true)
    setOfflinePolicyBlock(false)
    expect(getLicenseState().offlineBlocked).toBe(false)
    setMinVersionBlock(true)
    expect(getLicenseState().minVersionBlocked).toBe(true)
    setMinVersionBlock(false)
    expect(getLicenseState().minVersionBlocked).toBe(false)
  })
})
