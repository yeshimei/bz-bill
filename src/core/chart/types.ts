/**
 * 图表的类型契约。
 *
 * 分两层：
 * - `ChartSpec`：模型能说的全部内容。只有「要哪张图、几条、什么标题」，
 *   **没有数字**。模型改不了账本，也就画不错图。
 * - `ChartPayload`：本地算好、交给渲染层的结果。金额已经换成「元」，
 *   仅用于显示；账本里存的仍然是整数分。
 */

/** 语义化的图种。模型只认这四个词，不认图形类型 */
export type ChartKind = 'categories' | 'months' | 'merchants' | 'flow'

/** 画成什么形状。由本地决定，模型不能选 */
export type ChartForm = 'bar-horizontal' | 'bar-vertical' | 'line' | 'donut'

export interface ChartSpec {
  kind: ChartKind
  /** 取前几条；缺省按图种给默认值 */
  limit?: number
  /** 图上方的一句话标题 */
  title?: string
}

/** 环形中心的合计（数字同样只来自摘要） */
export interface ChartCenter {
  /** 元 */
  value: number
  label: string
  unit?: string
}

/** 折线图的水平参考线（如月均） */
export interface ChartReference {
  /** 元 */
  value: number
  label: string
}

import type { MerchantClassKey } from '../util/category-rule'

export type { MerchantClassKey }

export interface ChartClassLegendItem {
  key: MerchantClassKey
  label: string
  /** 元 */
  value: number
}

export interface ChartPayload {
  kind: ChartKind
  form: ChartForm
  title: string
  labels: string[]
  /** 一条或多条序列，数值单位是「元」 */
  series: number[][]
  unit: string
  /** 标题右侧的小药丸（如「123 笔」「前 2 家占 34.3%」） */
  pill?: string
  /** 环形中心：合计 + 标签 + 单位 */
  center?: ChartCenter
  /** 折线的水平参考线 */
  reference?: ChartReference
  /** 高亮最后一个点 / 当前这一根柱（月度走势） */
  highlightLast?: boolean
  /** 图下的一行脚注（如「较上月 +12.4% · 较月均 +23%」） */
  footnote?: string
  /** 横向条逐条上色（商户图用） */
  barClasses?: MerchantClassKey[]
  /** 分色图例：三列的名称与合计 */
  classLegend?: ChartClassLegendItem[]
}
