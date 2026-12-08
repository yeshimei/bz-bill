/**
 * 移动端可视视口高度同步（键盘避让）。
 *
 * 手机软键盘弹出时 `100vh` 不收缩——它等于布局视口高度，含被键盘占去的区域，
 * 对话页 / 弹窗底部的输入区会落到键盘底下。这里监听 `visualViewport` 的
 * `resize` / `scroll`（iOS 键盘弹出只发 `scroll` 不发 `resize`），把可视高度
 * 写进 CSS 变量 `--bz-vvh`；同时在键盘占位时给 `documentElement` 挂
 * `bz-keyboard-open` 类，CSS 据此收起给浮动工具栏留的底部留白。
 *
 * 没有 `visualViewport` 的内核（桌面 / 老 WebView）是安全 no-op：
 * CSS 侧有 `100dvh` 兜底，变量缺省时不影响旧布局。
 */

/** 可视视口高度变量名（px），与 styles.css 的消费处对应 */
export const VVH_VAR = '--bz-vvh'
/** 键盘占位时挂在 documentElement 上的类名 */
export const KEYBOARD_CLASS = 'bz-keyboard-open'

/** 可视高度低于「窗口高度 − 该阈值」才认定键盘弹出：避开地址栏收放的小抖动 */
const KEYBOARD_GUARD = 12
/** 视口高度夹取下限：低于此值视为内核报出的异常帧，忽略该帧 */
const MIN_VVH = 120

/**
 * 判断可视高度是否被键盘压掉一截（纯函数，节点环境可单测）。
 * 高度非有限 / 非正时不认定键盘，避免空帧把布局误判成键盘态。
 */
export function isKeyboardUp(visualHeight: number, windowHeight: number): boolean {
  if (!Number.isFinite(visualHeight) || !Number.isFinite(windowHeight)) return false
  if (visualHeight <= 0 || windowHeight <= 0) return false
  return windowHeight - visualHeight > KEYBOARD_GUARD
}

/**
 * 取可视视口高度：优先 `visualViewport.height`，缺退回 `innerHeight`；
 * 异常帧（低于下限）返回 0，调用方沿用旧值，不把布局压塌。
 */
export function resolveViewportHeight(
  vv: { height: number } | null | undefined,
  innerHeight: number,
): number {
  const candidate = vv && Number.isFinite(vv.height) ? vv.height : innerHeight
  if (!Number.isFinite(candidate) || candidate < MIN_VVH) return 0
  return candidate
}

type Cleanup = () => void

/**
 * 挂可视视口 / 窗口尺寸变化监听，尺寸变化时回调一次。
 * 抽成共享形状：外壳用来同步全局变量与键盘态类名，弹窗用来把聚焦字段
 * 重新滚进可视区。返回解绑函数；卸载时调用一次即可。
 */
export function bindViewportChange(onChange: () => void): Cleanup {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined

  const vv = window.visualViewport
  vv?.addEventListener('resize', onChange)
  vv?.addEventListener('scroll', onChange)
  // 兜底：个别内核 visualViewport 事件不全，窗口 resize / 旋屏也同步一次
  window.addEventListener('resize', onChange)
  window.addEventListener('orientationchange', onChange)

  return () => {
    vv?.removeEventListener('resize', onChange)
    vv?.removeEventListener('scroll', onChange)
    window.removeEventListener('resize', onChange)
    window.removeEventListener('orientationchange', onChange)
  }
}

/**
 * 同步一次可视视口高度到 `--bz-vvh` 与键盘态类名。
 * 未挂载 / 无 visualViewport 时是安全 no-op（CSS 侧 `100dvh` 兜底）。
 */
export function syncBillViewport(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const height = resolveViewportHeight(window.visualViewport, window.innerHeight)
  if (height === 0) return
  document.documentElement.style.setProperty(VVH_VAR, `${Math.round(height)}px`)
  document.documentElement.classList.toggle(KEYBOARD_CLASS, isKeyboardUp(height, window.innerHeight))
}

/**
 * 挂载全局视口同步：外壳 onOpen 调一次，onClose 解绑。
 * 重复调用由调用方保证只挂一次（外壳单例）。
 */
export function bindBillViewport(): Cleanup {
  syncBillViewport()
  const unbind = bindViewportChange(syncBillViewport)
  return () => {
    unbind()
    document.documentElement.classList.remove(KEYBOARD_CLASS)
    document.documentElement.style.removeProperty(VVH_VAR)
  }
}
