import { describe, expect, it } from 'vitest'

import { matchesConfirmWord } from '../src/core/util/confirm'

describe('matchesConfirmWord', () => {
  it('去首尾空白后与目标词逐字相等就放行', () => {
    expect(matchesConfirmWord('bz-bill', 'bz-bill')).toBe(true)
    expect(matchesConfirmWord('  bz-bill  ', 'bz-bill')).toBe(true)
  })

  it('大小写不同、少字、多字、空串都不放行', () => {
    expect(matchesConfirmWord('BZ-BILL', 'bz-bill')).toBe(false)
    expect(matchesConfirmWord('bz-bil', 'bz-bill')).toBe(false)
    expect(matchesConfirmWord('bz-bill 插件', 'bz-bill')).toBe(false)
    expect(matchesConfirmWord('', 'bz-bill')).toBe(false)
  })
})
