/**
 * 百分比展示文本（纯函数）。
 *
 * 带正负号、固定一位小数：+12.4% / -3.0%。图表脚注、分类漂移、摘要里
 * 说的是同一个数，就用同一份格式化，别各自 toFixed。
 */

/** 小数比例 → 带符号百分比：0.124 → "+12.4%" */
export function signedPercent(ratio: number, digits = 1): string {
  const pct = ratio * 100
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(digits)}%`
}
