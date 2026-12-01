/**
 * 危险操作「手打名字才放行」的判定。
 *
 * 放 core 而不是弹窗里：这是纯逻辑，测试不需要 DOM，也不必为一句比较
 * 把整个 Obsidian Modal 拖进测试环境。
 */
export function matchesConfirmWord(value: string, word: string): boolean {
  // 去首尾空白（手机输入法常带尾空格），但不做大小写折叠：
  // 要用户原样打出插件名，大小写错了就是没打对
  return value.trim() === word
}
