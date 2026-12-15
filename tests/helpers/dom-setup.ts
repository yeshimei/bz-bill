/**
 * jsdom 下补齐 Obsidian 注入的 DOM 助手（createDiv / empty / setAttr 等）。
 *
 * 插件代码直接调用宿主扩展，node 环境没有这些方法；测试文件顶部
 * `import './helpers/dom-setup'` 即装好，不需要改产品代码。
 */

type ElOptions = string | {
  cls?: string
  text?: string
  attr?: Record<string, string>
  type?: string
  title?: string
  href?: string
  value?: string
}

function applyOptions(el: HTMLElement, options?: ElOptions): void {
  if (!options) return
  if (typeof options === 'string') {
    el.className = options
    return
  }
  if (options.cls) el.className = options.cls
  if (options.text !== undefined) el.textContent = options.text
  if (options.type) el.setAttribute('type', options.type)
  if (options.title) el.setAttribute('title', options.title)
  if (options.href) el.setAttribute('href', options.href)
  if (options.value !== undefined && 'value' in el) {
    (el as HTMLInputElement).value = options.value
  }
  for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value)
}

function createEl(tag: string, options?: ElOptions): HTMLElement {
  const el = document.createElement(tag)
  applyOptions(el, options)
  return el
}

const proto = HTMLElement.prototype as unknown as Record<string, unknown>

proto.createEl = function (this: HTMLElement, tag: string, options?: ElOptions) {
  const el = createEl(tag, options)
  this.appendChild(el)
  return el
}
proto.createDiv = function (this: HTMLElement, options?: ElOptions) {
  return (this as unknown as { createEl: (tag: string, o?: ElOptions) => HTMLElement }).createEl('div', options)
}
proto.createSpan = function (this: HTMLElement, options?: ElOptions) {
  return (this as unknown as { createEl: (tag: string, o?: ElOptions) => HTMLElement }).createEl('span', options)
}
proto.empty = function (this: HTMLElement) {
  while (this.firstChild) this.removeChild(this.firstChild)
}
proto.addClass = function (this: HTMLElement, ...classes: string[]) {
  this.classList.add(...classes.filter(Boolean))
}
proto.hasClass = function (this: HTMLElement, cls: string) {
  return this.classList.contains(cls)
}
proto.removeClass = function (this: HTMLElement, ...classes: string[]) {
  this.classList.remove(...classes.filter(Boolean))
}
proto.toggleClass = function (this: HTMLElement, cls: string, on: boolean) {
  this.classList.toggle(cls, on)
}
proto.setText = function (this: HTMLElement, text: string) {
  this.textContent = text
}
proto.hide = function (this: HTMLElement) {
  this.style.display = 'none'
}
proto.setAttr = function (this: HTMLElement, key: string, value: string) {
  this.setAttribute(key, value)
}
// Obsidian 注入的 findAll：jsdom 下补一个等价实现，供直接调用 findAll 的产品代码使用
proto.findAll = function (this: HTMLElement, selector: string) {
  return Array.from(this.querySelectorAll(selector))
}
proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) {
  for (const [key, value] of Object.entries(props)) this.style.setProperty(key, value)
}
proto.appendText = function (this: HTMLElement, text: string) {
  this.appendChild(document.createTextNode(text))
}
proto.findAll = function (this: HTMLElement, selector: string) {
  return Array.from(this.querySelectorAll(selector))
}
proto.find = function (this: HTMLElement, selector: string) {
  return this.querySelector(selector)
}
proto.detach = function (this: HTMLElement) {
  this.remove()
}

const g = globalThis as unknown as Record<string, unknown>
g.createEl = createEl
g.createDiv = (options?: ElOptions) => createEl('div', options)
g.createSpan = (options?: ElOptions) => createEl('span', options)
g.createFragment = () => document.createDocumentFragment()