/**
 * 下拉框对外返回什么。
 *
 * 非自定义下拉返回选项的 value（分类 id 这类稳定标识），不能返回屏幕上
 * 的中文 label；自定义下拉才返回输入框里的自由文本。旧实现把两者混成了
 * `labelOf(chosen)`，分类下拉选完「餐饮」后回传的是 label，调用方按 id
 * 查不到，分类就悄悄丢了。
 */
export function comboReturnedValue(
  allowCustom: boolean,
  chosen: string,
  inputValue: string,
): string {
  return allowCustom ? inputValue.trim() : chosen
}
