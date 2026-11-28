import { beforeEach, describe, expect, it } from 'vitest'
import {
  LICENSE_STATE_KEY,
  _resetEntitlementForTests,
  _setEntitlementStorageForTests,
  currentLicenseCode,
  isPaid,
  licenseFacts,
  revalidateLicense,
} from '../src/license/entitlement'

/* 2026-11-28：以前启动直接信 localStorage 里那份 payload，手改一个
   `{exp:0}` 就能永久激活。现在只认码原文、启动必须重新验签——这条
   用例钉住那个绕过。 */

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string): string | null {
    return this.m.has(k) ? (this.m.get(k) as string) : null
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v))
  }
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  _resetEntitlementForTests()
  _setEntitlementStorageForTests(storage)
})

describe('启动重验 · 不信任落盘结论', () => {
  it('手改落盘 payload 不能凭空变成付费版', async () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({
        code: 'BZB2.bm90LWEtY29kZQ.c2ln',
        payload: { v: 2, id: 'BZB-2026-0001', plan: 'lifetime', exp: 0 },
        activatedAt: 1,
      }),
    )
    _setEntitlementStorageForTests(storage)
    expect(isPaid()).toBe(false)
    await revalidateLicense()
    expect(isPaid()).toBe(false)
    expect(licenseFacts().reason).not.toBe('ok')
  })

  it('启动验签清掉解不开的码', async () => {
    storage.setItem(
      LICENSE_STATE_KEY,
      JSON.stringify({ code: 'BZB2.bm90LWEtY29kZQ.c2ln', activatedAt: 1 }),
    )
    _setEntitlementStorageForTests(storage)
    await revalidateLicense()
    expect(currentLicenseCode()).toBe('')
    expect(isPaid()).toBe(false)
  })

  it('没码时启动重验不报错，也不解锁', async () => {
    await revalidateLicense()
    expect(isPaid()).toBe(false)
    expect(licenseFacts().reason).toBe('none')
  })
})
