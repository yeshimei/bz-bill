/**
 * 商户首字色块 + 内置品牌图标。
 *
 * 颜色只由名字决定，同一个商户每次都是同一个颜色，不用随机色：
 * 列表重建一次颜色就跳一次，用户会以为换了一批商户。
 * 这里不碰 DOM，Node 下能直接测；品牌图标离线取自 data/icons.json，不联网。
 *
 * 图标来源与许可：Simple Icons（CC0 1.0）；Arcticons（CC BY-SA 4.0）；
 * 其余来自 Iconify 快照的 Font Awesome Brands / logos / thesvg-color 等集合。
 * 品牌图形商标归各公司所有，仅用于识别商户。
 */

import iconsData from './data/icons.json'

const PALETTE = [
  '#1d5b4b',
  '#a6600f',
  '#35507b',
  '#7a4a8a',
  '#8a5a2b',
  '#4f7a68',
  '#9a4b3b',
  '#5d6b3a',
] as const

/** 取首字：中文取第一个字，英文转大写，空名给一个占位点 */
export function initialOf(text: string): string {
  const trimmed = text.trim()
  // 用展开而不是 charAt：生僻字可能落在代理对里，按 code unit 取会切半个字
  const first = [...trimmed][0]
  return first === undefined ? '·' : first.toUpperCase()
}

/** 同名同色；空名字也要给一个合法颜色 */
export function avatarColor(text: string): string {
  const key = text.trim()
  let hash = 0
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) >>> 0
  }
  return PALETTE[hash % PALETTE.length] ?? PALETTE[0]
}

interface IconRecord {
  svg?: string
  viewBox?: string
  img?: string
  color: string
  aliases: string[]
}

const ICONS = iconsData.icons as Record<string, IconRecord>

/** 命中的内置品牌图标：底色 + 内联 SVG 内层标记或 PNG data URL */
export interface BrandIcon {
  key: string
  svg?: string
  viewBox?: string
  img?: string
  color: string
  ink: string
}

interface AliasEntry {
  alias: string
  key: string
  record: IconRecord
}

const WHITE = '#ffffff'

/** 别名 → 图标；收带矢量或位图的条目，都没有的回落首字色块 */
const ALIAS_INDEX: AliasEntry[] = []
for (const [key, record] of Object.entries(ICONS)) {
  if (!record.svg && !record.img) continue
  for (const alias of record.aliases) {
    ALIAS_INDEX.push({ alias: alias.trim().toLowerCase(), key, record })
  }
}

/**
 * 按商户名 / 渠道取内置品牌图标。认不出返回 null，调用方回落首字色块。
 * 匹配是确定性规则：先精确相等，再按「最长别名包含」命中；
 * 通用短词不进别名索引（单字符一律剔除）。不联网、不加运行时依赖。
 */
export function brandIconFor(merchant: string): BrandIcon | null {
  const name = merchant.trim().toLowerCase()
  if (name === '') return null

  const exact = ALIAS_INDEX.find((entry) => entry.alias === name)
  if (exact) return toBrand(exact)

  const hits = ALIAS_INDEX.filter((entry) => entry.alias.length > 1 && name.includes(entry.alias))
  if (hits.length === 0) return null
  // 最长别名优先：避免「饿了么外卖」被通用短词「外卖」先抢走
  hits.sort((a, b) => b.alias.length - a.alias.length)
  const first = hits[0]
  if (!first) return null
  return toBrand(first)
}

function toBrand(entry: AliasEntry): BrandIcon {
  const { record } = entry
  return {
    key: entry.key,
    svg: record.svg,
    viewBox: record.viewBox,
    img: record.img,
    color: record.color,
    ink: WHITE,
  }
}
