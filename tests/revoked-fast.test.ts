import { createSign, generateKeyPairSync } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  REVOKED_URLS,
  _resetRevokedForTests,
  _setRevokedHttpForTests,
  _setStorageForTests,
  checkRevoked,
  markRevoked,
  revokedCheckedAt,
} from '../src/license/revoked'
import { BUILTIN_REVOKED_IDS, BUILTIN_REVOKED_UPDATED_AT } from '../src/license/revoked-builtin'
import { setVerifyPublicKeysForTest } from '../src/license/verify'

/* 2026-12-13：内置快照只做离线兜底，不再当线上名单的准入门槛。
 * 线上名单只要验签通过、且不比本地见过的最大版本旧，就收；
 * 比内置旧时，把内置码号并进来继续生效，不能再误报「下载源不可达」。 */

const b64url = (buf: Buffer): string =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const PUB_B64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
setVerifyPublicKeysForTest(PUB_B64, null)

function signedList(updatedAt = BUILTIN_REVOKED_UPDATED_AT + 10_000, ids: string[] = []): string {
  const text = ['bzr-revoked', '1', String(updatedAt), ids.join(','), ''].join('\n')
  const sig = createSign('sha256').update(text).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' })
  return JSON.stringify({ v: 1, updatedAt, ids, hashes: [], sig: b64url(sig) })
}

/** 只为解析码号，签名段不必可验 */
function codeWithId(id: string): string {
  const payload = b64url(Buffer.from(JSON.stringify({ v: 2, id, name: '测试' })))
  return `BZB2.${payload}.${b64url(Buffer.from('sig'))}`
}

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v))
  }
}

beforeEach(() => {
  _resetRevokedForTests()
  _setStorageForTests(new MemoryStorage())
})

describe('停用名单：先回者胜', () => {
  it('一份有效名单先回就立即判定，不等其余源', async () => {
    let slowResolved = false
    _setRevokedHttpForTests(async (url) => {
      if (url.includes('raw.githubusercontent.com')) {
        /* 永不自行 resolve：模拟拖满超时的 GitHub 源 */
        await new Promise<void>(() => {})
        slowResolved = true
        return { error: 'source' }
      }
      return signedList()
    })

    const verdict = await checkRevoked('BZB2.e30.c2ln', 300)
    expect(verdict).toBe('clear')
    expect(revokedCheckedAt()).toBeGreaterThan(0)
    expect(slowResolved).toBe(false)
  })

  it('先回到比本地见过的更旧的名单不采信，继续等有效名单', async () => {
    markRevoked('BZB2.e30.c2ln', BUILTIN_REVOKED_UPDATED_AT + 5_000)
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5))
      return url.includes('gitee')
        ? signedList(BUILTIN_REVOKED_UPDATED_AT + 4_000)
        : signedList(BUILTIN_REVOKED_UPDATED_AT + 6_000)
    })

    const verdict = await checkRevoked('BZB2.e30.c2ln', 300)
    expect(verdict).toBe('clear')
    expect(revokedCheckedAt()).toBeGreaterThan(0)
  })

  it('先回的假签名不采信，继续等有效名单', async () => {
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5))
      return url.includes('gitee') ? '{"v":1,"updatedAt":9999999999999,"ids":[],"hashes":[],"sig":"bogus"}' : signedList()
    })

    expect(await checkRevoked('BZB2.e30.c2ln', 300)).toBe('clear')
    expect(revokedCheckedAt()).toBeGreaterThan(0)
  })

  it('三条都比内置旧也照收，内置码号继续兜底，不再误报源不可达', async () => {
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5))
      return signedList(BUILTIN_REVOKED_UPDATED_AT - 1000)
    })
    expect(await checkRevoked(codeWithId(BUILTIN_REVOKED_IDS[0] ?? 'BZB-2026-0001'), 300)).toBe('hit')
    expect(revokedCheckedAt()).toBeGreaterThan(0)
  })

  it('三条源仍全部发出', async () => {
    const calls: string[] = []
    _setRevokedHttpForTests(async (url) => {
      calls.push(url)
      await new Promise((r) => setTimeout(r, 5))
      return signedList()
    })
    await checkRevoked('BZB2.e30.c2ln', 300)
    expect(calls.map((u) => u.split('?')[0]).sort()).toEqual([...REVOKED_URLS].sort())
  })
})
