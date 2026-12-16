/**
 * 把每条账折成本位币分，未折算的外币整条剔除（纯函数）。
 *
 * 深度分析、方案引擎与统计必须用同一口径，否则上方排除外币、下方按 1:1
 * 加进来，两套数字对不上。
 */

import { baseCentsOf } from '../ledger/currency'

import type { Entry } from '../model/types'

export function toBaseEntries(entries: Entry[]): Entry[] {
  const result: Entry[] = []
  for (const entry of entries) {
    const cents = baseCentsOf(entry)
    if (cents === null) continue
    result.push(
      cents === entry.amountCents
        ? entry
        : {
            ...entry,
            amountCents: cents,
            currency: undefined,
            originalAmountCents: undefined,
            fxRate: undefined,
          },
    )
  }
  return result
}
