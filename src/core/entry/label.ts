/**
 * 账单行展示文案（纯函数，不碰 IO / Obsidian）。
 */
import type { Entry } from '../model/types'

function clean(value: string | undefined): string {
  return (value ?? '').trim()
}

/**
 * 行主标题：商户 + 商品说明。
 *
 * 降级链：商户 → 商品说明 → 交易类型 → 备注；商户为空时说明直接顶上来，
 * 订单号这类只留在详情，不进标题。
 */
export function rowTitle(entry: Entry): string {
  const merchant = clean(entry.merchant)
  const description =
    clean(entry.description) || clean(entry.tradeType) || clean(entry.note)

  if (merchant === '') return description
  return description === '' ? merchant : `${merchant} · ${description}`
}
