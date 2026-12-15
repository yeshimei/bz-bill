// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeButton = {
  text: string;
  disabled: boolean;
  setButtonText: (t: string) => FakeButton;
  setClass: () => FakeButton;
  setCta: () => FakeButton;
  onClick: (fn: () => void) => FakeButton;
  click: () => void;
};

type FakeToggle = {
  value: boolean;
  setValue: (v: boolean) => FakeToggle;
  onChange: (fn: (v: boolean) => void) => FakeToggle;
  flip: (v: boolean) => void;
};

const buttons: FakeButton[] = [];
const toggles: FakeToggle[] = [];

vi.mock('obsidian', () => ({
  Setting: class {
    settingEl = document.createElement('div');
    constructor(parent: HTMLElement) {
      parent.appendChild(this.settingEl);
    }
    setName(name: string): this {
      this.settingEl.dataset.name = name;
      return this;
    }
    setDesc(desc: string): this {
      this.settingEl.dataset.desc = desc;
      return this;
    }
    addToggle(cb: (t: FakeToggle) => void): this {
      const toggle: FakeToggle = {
        value: false,
        setValue(v: boolean) { this.value = v; return this; },
        onChange(fn: (v: boolean) => void) { this.flip = fn; return this; },
        flip: () => undefined,
      };
      toggles.push(toggle);
      cb(toggle);
      return this;
    }
    addButton(cb: (b: FakeButton) => void): this {
      const button = {
        text: '',
        disabled: false,
        setButtonText(t: string) { this.text = t; return this; },
        setClass() { return this; },
        setCta() { return this; },
        onClick(fn: () => void) { this.click = fn; return this; },
        click: () => undefined,
      } as FakeButton;
      buttons.push(button);
      cb(button);
      return this;
    }
  },
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
}));

const editorOpen = vi.fn();
vi.mock('../src/ui/source-editor-modal', () => ({
  SourceEditorModal: class {
    constructor(
      public app: unknown,
      public existing: unknown,
      public preset: unknown,
      public onSave: (p: unknown) => void,
    ) {}
    open(): void {
      editorOpen(this.existing, this.preset, this.onSave);
    }
  },
}));

const { confirmAction } = vi.hoisted(() => ({ confirmAction: vi.fn(async () => true) }));
vi.mock('../src/ui/confirm-modal', () => ({ confirmAction }));

import { t } from '../src/i18n/strings';
import type { CustomSourceProfile } from '../src/core/ingest/profile';
import { renderSourceList } from '../src/ui/settings-sources';

function profile(id: string, name = id, enabled = true): CustomSourceProfile {
  return {
    id,
    name,
    enabled,
    amountShape: 'single',
    amountSign: 'expense-positive',
    columns: {},
    dateFormat: 'YYYY-MM-DD',
    hasHeader: true,
    encoding: 'utf-8',
    region: 'cn',
  } as unknown as CustomSourceProfile;
}

function harness(list: ReturnType<typeof profile>[] = []) {
  const plugin = {
    settings: { customSources: list },
    saveSettings: vi.fn(async () => undefined),
    app: {},
  };
  const container = document.createElement('div');
  const rerender = vi.fn();
  renderSourceList(container, plugin as never, rerender);
  return { plugin, container, rerender };
}

beforeEach(() => {
  document.body.innerHTML = '';
  buttons.length = 0;
  toggles.length = 0;
  editorOpen.mockReset();
  confirmAction.mockReset();
  confirmAction.mockResolvedValue(true);
});

describe('设置 · 我的来源', () => {
  it('空列表提示 + 预设库 + 新增入口', () => {
    const h = harness([]);
    expect(h.container.querySelector('.bz-set-note')).toBeTruthy();
    expect(h.container.querySelector('details.bz-presets')).toBeTruthy();

    const add = buttons.find((b) => b.text === t('src.add'))!;
    add.click();
    expect(editorOpen).toHaveBeenCalledOnce();
  });

  it('编辑、启停与删除都落到 settings（启停是开关，不是文字按钮）', async () => {
    const p = profile('p1', '我的银行');
    const h = harness([p]);
    const edit = buttons.find((b) => b.text === t('src.edit'))!;
    edit.click();
    expect(editorOpen).toHaveBeenCalledOnce();

    expect(buttons.some((b) => b.text === t('src.disable') || b.text === t('src.enable'))).toBe(false);
    const toggle = toggles[0]!;
    expect(toggle.value).toBe(true);
    toggle.flip(false);
    await Promise.resolve();
    expect(h.plugin.settings.customSources[0]!.enabled).toBe(false);
    expect(h.plugin.saveSettings).toHaveBeenCalled();

    const remove = buttons.find((b) => b.text === t('common.delete'))!;
    remove.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmAction).toHaveBeenCalled();
    expect(h.plugin.settings.customSources).toHaveLength(0);
    expect(h.rerender).toHaveBeenCalled();
  });

  it('取消删除时不动配置', async () => {
    confirmAction.mockResolvedValueOnce(false);
    const h = harness([profile('p1')]);
    const remove = buttons.find((b) => b.text === t('common.delete'))!;
    remove.click();
    await Promise.resolve();
    expect(h.plugin.settings.customSources).toHaveLength(1);
    expect(h.plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('预设可单条添加，全部添加跳过已有项', async () => {
    const h = harness([]);
    const addButtons = Array.from(h.container.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => b.textContent === t('src.preset.add'),
    );
    expect(addButtons.length).toBeGreaterThan(0);
    addButtons[0]!.click();
    await Promise.resolve();
    expect(h.plugin.settings.customSources.length).toBe(1);

    const addAll = Array.from(h.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === t('src.preset.addAll'),
    )!;
    addAll.click();
    await Promise.resolve();
    expect(h.plugin.settings.customSources.length).toBeGreaterThan(1);
  });
});