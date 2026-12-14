import { describe, expect, it } from 'vitest'

import { sharedStats } from '../src/data/roadmap-filter'

describe('统计卡人数', () => {
  it('高级用户没有自己的数据，跟赞助人数对齐', () => {
    const shared = { stats: { reward: 6, pro: 78, patrons: 24 } }
    expect(sharedStats(shared)).toEqual({ reward: 6, pro: 24, patrons: 24 })
  })

  it('没有在线统计时给 null，界面自己兜底', () => {
    expect(sharedStats({ stats: undefined })).toBeNull()
  })

  it('数据形状不对时不抛错', () => {
    expect(sharedStats(null)).toBeNull()
    expect(sharedStats('nope')).toBeNull()
  })
})