import { describe, expect, it } from 'vitest'

import { billFeedback, billRoadmap, billStats } from '../src/data/roadmap-filter'

const doc = {
  roadmap: [
    {
      theme: '账单',
      color: '#2f7dde',
      order: 1,
      items: [
        { plugin: 'reader', title: '阅读器的条目', state: 'done', src: 'builtin', fb: { kind: 'qq', label: '1.5.3', href: '' } },
        { plugin: 'bill', title: '账单的条目', state: 'doing', src: 'builtin', fb: { kind: 'issue', label: '账单 issue', href: '' } },
      ],
    },
    { theme: '阅读器', color: '#000', order: 2, items: [{ plugin: 'reader', title: '只有阅读器', state: 'plan', src: 'builtin' }] },
  ],
  feedback: [
    {
      key: 'bug',
      items: [
        { plugin: 'bz-reader', title: '阅读器 bug' },
        { plugin: 'bz-bill', title: '账单 bug' },
      ],
    },
    {
      key: 'feature',
      items: [{ plugin: 'bz', title: 'bz 建议' }],
    },
  ],
}

describe('路线图与反馈只取 bill 自己的内容', () => {
  it('路线图只留 bill 条目，空主题不留壳', () => {
    const themes = billRoadmap(doc)
    expect(themes).toHaveLength(1)
    expect(themes[0]?.theme).toBe('账单')
    expect(themes[0]?.items.map((item) => item.title)).toEqual(['账单的条目'])
  })

  it('反馈按 bug / feature 分桶，只留 bill 的条目', () => {
    expect(billFeedback(doc, 'bug').map((item) => item.title)).toEqual(['账单 bug'])
    expect(billFeedback(doc, 'feature')).toEqual([])
  })

  it('数据形状不对时给空列表，不抛错', () => {
    expect(billRoadmap(null)).toEqual([])
    expect(billFeedback({}, 'bug')).toEqual([])
  })
})

describe('统计卡人数', () => {
  it('高级用户没有自己的数据，跟赞助人数对齐', () => {
    const shared = { stats: { reward: 6, pro: 78, patrons: 24 } }
    expect(billStats(shared)).toEqual({ reward: 6, pro: 24, patrons: 24 })
  })

  it('没有在线统计时给 null，界面自己兜底', () => {
    expect(billStats({ stats: undefined })).toBeNull()
  })
})
