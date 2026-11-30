/**
 * bzr-data.json 里的路线图/反馈是三插件共用的。
 * 这里只挑出 bill 自己的条目：路线图写 `plugin: "bill"`，反馈写 `plugin: "bz-bill"`。
 * 不认的是别人的内容——不把 reader / bz 的条目混进账单的路线图。
 */

export interface RoadmapItem {
  plugin?: string
  title: string
  state: string
  src?: string
  fb?: { kind: string; label: string; href: string }
}

export interface RoadmapTheme {
  theme: string
  color: string
  order: number
  items: RoadmapItem[]
}

export interface FeedbackItem {
  plugin?: string
  title: string
  [key: string]: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isBill = (plugin: unknown): boolean =>
  plugin === 'bill' || plugin === 'bz-bill'

function item(value: unknown): RoadmapItem | null {
  if (!isObject(value) || typeof value.title !== 'string' || typeof value.state !== 'string') {
    return null
  }
  return value as unknown as RoadmapItem
}

export function billRoadmap(doc: unknown): RoadmapTheme[] {
  if (!isObject(doc) || !Array.isArray(doc.roadmap)) return []
  const themes: RoadmapTheme[] = []
  for (const raw of doc.roadmap) {
    if (!isObject(raw) || typeof raw.theme !== 'string' || !Array.isArray(raw.items)) continue
    const items = raw.items.map(item).filter((it): it is RoadmapItem => it !== null && isBill(it.plugin))
    if (items.length === 0) continue
    themes.push({
      theme: raw.theme,
      color: typeof raw.color === 'string' ? raw.color : '#2f7dde',
      order: typeof raw.order === 'number' ? raw.order : 99,
      items,
    })
  }
  return themes.sort((a, b) => a.order - b.order)
}

export function billFeedback(doc: unknown, key: 'bug' | 'feature'): FeedbackItem[] {
  if (!isObject(doc) || !Array.isArray(doc.feedback)) return []
  const group = doc.feedback.find(
    (entry): entry is Record<string, unknown> => isObject(entry) && entry.key === key,
  )
  if (group === undefined || !Array.isArray(group.items)) return []
  return group.items.filter(
    (value): value is FeedbackItem => isObject(value) && isBill(value.plugin) && typeof value.title === 'string',
  )
}

/**
 * 统计卡的人数：在线数据里给了就用，没给就别冒充一个假数字。
 * 共用文件里的 `pro` 是 Reader 的高级用户数；账单没有分档，高级用户就是赞助人。
 */
export function billStats(doc: unknown): { reward: number; pro: number; patrons: number } | null {
  if (!isObject(doc) || !isObject(doc.stats)) return null
  const stats = doc.stats
  const number = (key: string): number =>
    typeof stats[key] === 'number' && Number.isFinite(stats[key]) ? (stats[key] as number) : 0
  const patrons = number('patrons')
  return { reward: number('reward'), pro: patrons, patrons }
}
