/**
 * bzr-data.json 的在线统计（更新日志页的统计卡用）。
 *
 * 路线图 / 功能建议 / 问题反馈三视图已在 1.2.2 移除，这里不再解析 `roadmap` /
 * `feedback` 两块；远端数据里留着也只读、不进界面。
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * 统计卡的人数：在线数据里给了就用，没给就别冒充一个假数字。
 * 共用文件里的 `pro` 是 Reader 的高级用户数；账单没有分档，高级用户就是赞助人。
 */
export function sharedStats(doc: unknown): { reward: number; pro: number; patrons: number } | null {
  if (!isObject(doc) || !isObject(doc.stats)) return null
  const stats = doc.stats
  const number = (key: string): number =>
    typeof stats[key] === 'number' && Number.isFinite(stats[key]) ? stats[key] : 0
  const patrons = number('patrons')
  return { reward: number('reward'), pro: patrons, patrons }
}