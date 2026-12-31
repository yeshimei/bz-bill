// @vitest-environment jsdom
import './helpers/dom-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
  Modal: class {
    app: unknown;
    modalEl = document.createElement('div');
    contentEl = document.createElement('div');
    constructor(app: unknown) {
      this.app = app;
    }
    open(): void {
      (this as unknown as { onOpen: () => void }).onOpen();
    }
    close(): void {
      (this as unknown as { onClose: () => void }).onClose();
    }
  },
  Platform: { isDesktop: true, isMobile: false, isMobileApp: false },
  Notice: class {}
}));

vi.mock('../src/data/links', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../src/ui/modal-registry', () => ({ trackModal: () => vi.fn() }));
vi.mock('../src/ui/native-close', () => ({ hideNativeClose: () => vi.fn() }));

import { AnnouncementModal } from '../src/ui/announcement-modal';
import { openExternalUrl } from '../src/data/links';
import type { Announcement } from '../src/data/changelog';

const announcement: Announcement = {
  id: 'a1',
  title: { zh: '十二月更新', en: 'December update' },
  summary: { zh: '三件事', en: 'Three things' },
  blocks: [
    { type: 'text', text: { zh: '第一段', en: 'First' } },
    { type: 'link', text: { zh: '看详情', en: 'Details' }, href: 'https://example.com/post' },
    { type: 'image', src: 'https://example.com/a.png' },
    { type: 'video', href: 'https://example.com/a.mp4' },
    { type: 'video', href: 'https://example.com/page' },
  ],
};

beforeEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('AnnouncementModal 公告', () => {
  it('渲染标题/摘要/四种内容块，骨架带皮肤类', () => {
    const modal = new AnnouncementModal({} as never, announcement);
    modal.open();

    expect(modal.modalEl.classList.contains('bz-announce-modal')).toBe(true);
    expect(modal.modalEl.classList.contains('bz-sp-skin')).toBe(true);
    expect(modal.contentEl.querySelector('.bz-announce-title')?.textContent).toBe('十二月更新');
    expect(modal.contentEl.querySelector('.bz-announce-summary')?.textContent).toBe('三件事');
    expect(modal.contentEl.querySelectorAll('.bz-announce-text')).toHaveLength(1);
    expect(modal.contentEl.querySelector('.bz-announce-link')).toBeTruthy();
    expect(modal.contentEl.querySelector<HTMLImageElement>('.bz-announce-img')?.src).toContain('a.png');
    expect(modal.contentEl.querySelector<HTMLVideoElement>('video')?.src).toContain('a.mp4');
    expect(modal.contentEl.querySelector('.bz-announce-video-card')).toBeTruthy();
  });

  it('链接与视频卡片外跳，图片加载失败整块收起', () => {
    const modal = new AnnouncementModal({} as never, announcement);
    modal.open();

    modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-link')!.click();
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/post');

    const card = modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-video-card')!;
    card.click();
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/page');

    const figure = modal.contentEl.querySelector<HTMLElement>('.bz-announce-figure')!;
    modal.contentEl.querySelector<HTMLImageElement>('.bz-announce-img')!
      .dispatchEvent(new Event('error'));
    expect(figure.style.display).toBe('none');
  });

  it('右上角关闭钮只在手机端显示（桌面由 CSS 隐藏），底部按钮能关，关闭后内容清空', () => {
    const modal = new AnnouncementModal({} as never, announcement);
    modal.open();
    // 2026-12-31 六插件统一：DOM 里保留关闭钮，桌面隐藏、手机 bottom sheet 显示
    const x = modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-x');
    expect(x).not.toBeNull();
    expect(x!.textContent).toContain('×');
    x!.click();
    expect(modal.contentEl.childElementCount).toBe(0);

    const modal2 = new AnnouncementModal({} as never, announcement);
    modal2.open();
    modal2.contentEl.querySelector<HTMLButtonElement>('.bz-announce-foot .bz-btn')!.click();
    expect(modal2.contentEl.childElementCount).toBe(0);
  });

  it('缺标题摘要时用通用标题，也不画空摘要', () => {
    const modal = new AnnouncementModal({} as never, { id: 'a2', blocks: [] });
    modal.open();
    expect(modal.contentEl.querySelector('.bz-announce-title')?.textContent).toBeTruthy();
    expect(modal.contentEl.querySelector('.bz-announce-summary')).toBeNull();
  });

  it('公告链接的 qq-group: 动作复制群号，不交给系统浏览器', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const modal = new AnnouncementModal({} as never, {
      id: 'a3',
      blocks: [{ type: 'link', text: { zh: '加群', en: 'Join' }, href: 'qq-group:123456' }],
    })
    modal.open()
    modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-link')!.click()
    expect(writeText).toHaveBeenCalledWith('123456')
    expect(openExternalUrl).not.toHaveBeenCalledWith('qq-group:123456')
  })

  it('不可关闭公告带级别类名，隐藏底栏，拦截普通关闭，点动作后才放行', () => {
    const modal = new AnnouncementModal({} as never, {
      id: 'a4',
      severity: 'warning',
      dismissible: false,
      blocks: [{ type: 'link', text: { zh: '去处理', en: 'Act' }, href: 'https://example.com/fix' }],
    })
    modal.open()
    expect(modal.modalEl.classList.contains('bz-announce-sev-warning')).toBe(true)
    expect(modal.modalEl.classList.contains('bz-announce-locked')).toBe(true)
    expect(modal.contentEl.querySelector('.bz-announce-foot')).toBeNull()

    modal.close()
    expect(modal.contentEl.childElementCount).toBeGreaterThan(0)

    modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-link')!.click()
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/fix')
    expect(modal.contentEl.childElementCount).toBe(0)
  })

  it('不可关闭但只有直链视频时不算锁，仍给底部关闭按钮', () => {
    const modal = new AnnouncementModal({} as never, {
      id: 'a5',
      severity: 'error',
      dismissible: false,
      blocks: [{ type: 'video', href: 'https://example.com/a.mp4' }],
    })
    modal.open()
    expect(modal.modalEl.classList.contains('bz-announce-sev-error')).toBe(true)
    expect(modal.modalEl.classList.contains('bz-announce-locked')).toBe(false)
    expect(modal.contentEl.querySelector('.bz-announce-foot')).toBeTruthy()
  })

  it('action 块渲染按钮，点击触发站内动作并关闭公告', () => {
    const onAction = vi.fn()
    const modal = new AnnouncementModal(
      {} as never,
      {
        id: 'a6',
        blocks: [
          { type: 'action', action: 'changelog', text: { zh: '看更新', en: 'View changelog' } },
        ],
      },
      { handlers: { onAction } },
    )
    modal.open()

    const btn = modal.contentEl.querySelector<HTMLButtonElement>('.bz-announce-action')!
    expect(btn).toBeTruthy()
    expect(btn.textContent).toBe('看更新')
    btn.click()
    expect(onAction).toHaveBeenCalledWith('changelog')
    expect(modal.contentEl.childElementCount).toBe(0)
  })

  it('传入 resolved 结果时按已选文的扁平块渲染', () => {
    const modal = new AnnouncementModal(
      {} as never,
      { id: 'a7', blocks: [] },
      {
        resolved: {
          id: 'a7',
          lang: 'en',
          title: 'Resolved title',
          summary: 'Resolved summary',
          blocks: [
            { type: 'text', text: 'Resolved body' },
            { type: 'action', action: 'settings', text: 'Open settings' },
          ],
        },
      },
    )
    modal.open()
    expect(modal.contentEl.querySelector('.bz-announce-title')?.textContent).toBe('Resolved title')
    expect(modal.contentEl.querySelector('.bz-announce-summary')?.textContent).toBe('Resolved summary')
    expect(modal.contentEl.querySelector('.bz-announce-text')?.textContent).toBe('Resolved body')
    expect(modal.contentEl.querySelector('.bz-announce-action')?.textContent).toBe('Open settings')
  })
})
