/**
 * bill UI 冒烟测试用的 obsidian 运行时替身。
 *
 * 只补视图构造/渲染会碰到的表面：Modal、ItemView、Setting、Notice 等。
 * 具体业务断言不放这里，测试文件自行决定。
 */

export class Component {
  register(): void {}
  registerDomEvent(): void {}
  registerInterval(): number { return 0; }
  addChild<T>(child: T): T { return child; }
  onunload(): void {}
}

export class Modal extends Component {
  app: unknown;
  modalEl = document.createElement('div');
  contentEl = document.createElement('div');
  scope = { register: () => ({}) };
  constructor(app: unknown) {
    super();
    this.app = app;
    document.body.appendChild(this.modalEl);
    this.modalEl.appendChild(this.contentEl);
  }
  open(): void {
    (this as unknown as { onOpen?: () => void }).onOpen?.();
  }
  close(): void {
    (this as unknown as { onClose?: () => void }).onClose?.();
    this.modalEl.remove();
  }
}

export class Notice {
  constructor(public message?: string) {}
  hide(): void {}
}

export class Setting {
  settingEl = document.createElement('div');
  nameEl = document.createElement('div');
  descEl = document.createElement('div');
  controlEl = document.createElement('div');
  components: unknown[] = [];
  constructor(parent: HTMLElement) {
    this.settingEl.append(this.nameEl, this.descEl, this.controlEl);
    parent.appendChild(this.settingEl);
  }
  setName(name: string): this { this.nameEl.textContent = name; return this; }
  setDesc(desc: string): this { this.descEl.textContent = desc; return this; }
  setClass(cls: string): this { this.settingEl.className = cls; return this; }
  setHeading(): this { return this; }
  setDisabled(disabled: boolean): this { this.settingEl.toggleAttribute('disabled', disabled); return this; }
  addButton(cb: (b: ButtonComponent) => void): this {
    const b = new ButtonComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(b);
    cb(b);
    return this;
  }
  addExtraButton(cb: (b: ExtraButtonComponent) => void): this {
    const b = new ExtraButtonComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(b);
    cb(b);
    return this;
  }
  addText(cb: (t: TextComponent) => void): this {
    const t = new TextComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(t);
    cb(t);
    return this;
  }
  addTextArea(cb: (t: TextAreaComponent) => void): this {
    const t = new TextAreaComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(t);
    cb(t);
    return this;
  }
  addToggle(cb: (t: ToggleComponent) => void): this {
    const t = new ToggleComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(t);
    cb(t);
    return this;
  }
  addDropdown(cb: (d: DropdownComponent) => void): this {
    const d = new DropdownComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(d);
    cb(d);
    return this;
  }
  addSlider(cb: (s: SliderComponent) => void): this {
    const s = new SliderComponent(this.controlEl.parentElement ?? this.controlEl);
    this.components.push(s);
    cb(s);
    return this;
  }
}

class BaseComponent {
  el: HTMLElement;
  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    parent?.appendChild(this.el);
  }
  setDisabled(): this { return this; }
  setClass(): this { return this; }
  setTooltip(): this { return this; }
}

export class ButtonComponent extends BaseComponent {
  text = '';
  buttonEl: HTMLElement;
  click = (): void => undefined;
  constructor(parent: HTMLElement) {
    super(parent);
    this.buttonEl = this.el;
  }
  setButtonText(t: string): this { this.text = t; this.el.textContent = t; return this; }
  setCta(): this { return this; }
  setWarning(): this { return this; }
  setIcon(): this { return this; }
  onClick(fn: () => void): this { this.click = fn; return this; }
}

export class ExtraButtonComponent extends BaseComponent {
  click = (): void => undefined;
  setIcon(): this { return this; }
  onClick(fn: () => void): this { this.click = fn; return this; }
}

export class TextComponent extends BaseComponent {
  inputEl = document.createElement('input');
  value = '';
  changed: (value: string) => void = () => undefined;
  constructor(parent: HTMLElement) {
    super(parent);
    this.el.appendChild(this.inputEl);
    this.inputEl.addEventListener('input', () => { this.value = this.inputEl.value; this.changed(this.value); });
  }
  setValue(v: string): this { this.value = v; this.inputEl.value = v; return this; }
  setPlaceholder(): this { return this; }
  onChange(fn: (value: string) => void): this { this.changed = fn; return this; }
  onChanged(): void { this.changed(this.value); }
}

export class TextAreaComponent extends TextComponent {}

export class ToggleComponent extends BaseComponent {
  value = false;
  changed: (value: boolean) => void = () => undefined;
  setValue(v: boolean): this { this.value = v; return this; }
  onChange(fn: (value: boolean) => void): this { this.changed = fn; return this; }
}

export class DropdownComponent extends BaseComponent {
  selectEl = document.createElement('select');
  value = '';
  changed: (value: string) => void = () => undefined;
  constructor(parent: HTMLElement) {
    super(parent);
    this.el.appendChild(this.selectEl);
    this.selectEl.addEventListener('change', () => { this.value = this.selectEl.value; this.changed(this.value); });
  }
  addOption(value: string, label: string): this {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    this.selectEl.appendChild(o);
    return this;
  }
  addOptions(options: Record<string, string>): this {
    for (const [k, v] of Object.entries(options)) this.addOption(k, v);
    return this;
  }
  setValue(v: string): this { this.value = v; this.selectEl.value = v; return this; }
  onChange(fn: (value: string) => void): this { this.changed = fn; return this; }
}

export class SliderComponent extends BaseComponent {
  value = 0;
  changed = (): void => undefined;
  setLimits(): this { return this; }
  setValue(v: number): this { this.value = v; return this; }
  onChange(fn: () => void): this { this.changed = fn; return this; }
}

export class WorkspaceLeaf {
  view: unknown = null;
  app: unknown = {};
  constructor(app?: unknown) { this.app = app ?? {}; }
  detach(): void {}
  getViewState(): { type: string } { return { type: 'bz-bill-shell' }; }
}

export class ItemView extends Component {
  leaf: WorkspaceLeaf;
  app: unknown;
  contentEl = document.createElement('div');
  containerEl = document.createElement('div');
  constructor(leaf: WorkspaceLeaf) {
    super();
    this.leaf = leaf;
    this.app = (leaf as unknown as { app?: unknown }).app ?? {};
  }
  getViewType(): string { return 'bz-bill-shell'; }
  getDisplayText(): string { return 'bz bill'; }
  async onOpen(): Promise<void> {}
  async onClose(): Promise<void> {}
  addAction(): HTMLElement { return document.createElement('div'); }
}

export const Platform = { isDesktop: true, isMobile: false, isMobileApp: false };
export const setIcon = (): void => {};
export const getIconIds = (): string[] => ['wallet', 'search', 'chevron-down', 'x', 'check', 'tag', 'calendar'];
export const MarkdownRenderer = {
  // 测试用极简渲染：把围栏代码块还原成 pre > code.language-*，其余文字直接落进容器，
  // 让对话里的 chart / plan 块替换逻辑能在 jsdom 下跑通。
  render: async (_app: unknown, markdown: string, el: HTMLElement): Promise<void> => {
    el.empty()
    const fence = /```([a-zA-Z-]+)?\n([\s\S]*?)```/g
    let cursor = 0
    const pushText = (text: string): void => {
      if (text.trim() === '') return
      el.createDiv({ text })
    }
    for (let match = fence.exec(markdown); match !== null; match = fence.exec(markdown)) {
      pushText(markdown.slice(cursor, match.index))
      const lang = match[1] ?? ''
      const pre = el.createEl('pre')
      pre.createEl('code', {
        cls: lang === '' ? undefined : `language-${lang}`,
        text: match[2] ?? '',
      })
      cursor = match.index + match[0].length
    }
    pushText(markdown.slice(cursor))
  },
  renderMarkdown: async (): Promise<void> => {},
};
export const requestUrl = async (): Promise<unknown> => ({ status: 200, text: '', arrayBuffer: new ArrayBuffer(0), json: {} });
export const TFile = class { constructor(public path = '') {} };
export const TFolder = class { constructor(public path = '') {} };
export const normalizePath = (p: string): string => p.replace(/\\/g, '/');
export const debounce = <T extends (...args: never[]) => void>(fn: T): T => fn;
export const moment = () => ({ format: () => '' });

export class SuggestModal<T> extends Modal {
  inputEl = document.createElement('input');
  resultContainerEl = document.createElement('div');
  limit = 50;
  emptyStateText = '';
  setPlaceholder(): this { return this; }
  setInstructions(): this { return this; }
  getSuggestions(): T[] { return []; }
  renderSuggestion(): void {}
  onChooseSuggestion(): void {}
  getItems(): T[] { return []; }
  getItemText(): string { return ''; }
  onChooseItem(): void {}
}

export class FuzzySuggestModal<T> extends SuggestModal<T> {}

export class AbstractInputSuggest<T> {
  inputEl = document.createElement('input');
  constructor(public app: unknown, public inputEl2?: HTMLInputElement) {}
  getSuggestions(): T[] { return []; }
  renderSuggestion(): void {}
  selectSuggestion(): void {}
  close(): void {}
  setValue(): void {}
  onSelect(): this { return this; }
}

export class MenuItem {
  setTitle(): this { return this; }
  setIcon(): this { return this; }
  setSection(): this { return this; }
  onClick(): this { return this; }
  setChecked(): this { return this; }
  setDisabled(): this { return this; }
  setWarning(): this { return this; }
}

export class Menu {
  addItem(cb: (item: MenuItem) => void): this { cb(new MenuItem()); return this; }
  addSeparator(): this { return this; }
  showAtMouseEvent(): void {}
  showAtPosition(): void {}
  hide(): void {}
  onHide(): this { return this; }
}

const g = globalThis as unknown as Record<string, unknown>;
g.createSvg ??= (tag: string): SVGElement => document.createElementNS('http://www.w3.org/2000/svg', tag) as SVGElement;