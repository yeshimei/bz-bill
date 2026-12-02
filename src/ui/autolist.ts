/**
 * 自动加载更多（2026-12-02）
 *
 * 长列表只先渲染一小批；底部哨兵进入视口时再追加下一批，不整页重绘。
 * 一万行也不在打开页面时一次性变成 DOM。
 */
export interface AutoListOptions<T> {
  host: HTMLElement;
  sentinel: HTMLElement;
  items: readonly T[];
  start: number;
  batch?: number;
  root?: HTMLElement | null;
  render: (items: readonly T[], start: number) => void;
  onProgress?: (shown: number, total: number) => void;
  loadingText?: string;
  doneText?: string;
}

const DEFAULT_BATCH = 100;

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return null;
}

export class AutoList<T> {
  private readonly opts: AutoListOptions<T>;
  private readonly batch: number;
  private readonly root: HTMLElement | null;
  private observer: IntersectionObserver | null = null;
  private shown: number;
  private destroyed = false;
  private loading = false;
  private raf: number | null = null;

  constructor(opts: AutoListOptions<T>) {
    this.opts = opts;
    this.batch = Math.max(1, Math.floor(opts.batch ?? DEFAULT_BATCH));
    this.shown = Math.min(Math.max(0, opts.start), opts.items.length);
    this.root = opts.root === undefined ? scrollParentOf(opts.host) : opts.root;
    this.opts.sentinel.classList.add('bz-auto-sentinel');
    this.opts.sentinel.setAttribute('aria-hidden', 'true');
    if (this.shown >= opts.items.length) {
      this.finish();
      return;
    }
    this.attach();
    this.opts.sentinel.textContent = opts.loadingText ?? '';
    this.checkSoon();
  }

  get count(): number {
    return this.shown;
  }

  loadMore(): void {
    if (this.destroyed || this.loading) return;
    if (this.shown >= this.opts.items.length) {
      this.finish();
      return;
    }
    this.loading = true;
    const end = Math.min(this.shown + this.batch, this.opts.items.length);
    try {
      this.opts.render(this.opts.items.slice(this.shown, end), this.shown);
      this.shown = end;
      this.opts.onProgress?.(this.shown, this.opts.items.length);
    } catch (err) {
      console.error('[bz] auto list render failed', err);
      this.loading = false;
      this.finish();
      return;
    }
    this.loading = false;
    if (this.shown >= this.opts.items.length) this.finish();
    else this.checkSoon();
  }

  reset(items: readonly T[], start = 0): void {
    if (this.destroyed) return;
    (this.opts as { items: readonly T[] }).items = items;
    this.shown = Math.min(Math.max(0, start), items.length);
    this.opts.sentinel.classList.remove('is-done');
    this.opts.sentinel.style.removeProperty('display');
    this.opts.sentinel.textContent = this.opts.loadingText ?? '';
    if (this.shown >= items.length) {
      this.finish();
      return;
    }
    this.attach();
    this.checkSoon();
  }

  destroy(): void {
    this.destroyed = true;
    this.disconnect();
    if (this.raf !== null) {
      window.cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  private attach(): void {
    if (this.observer || typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) this.loadMore();
      },
      { root: this.root, rootMargin: '240px 0px' },
    );
    this.observer.observe(this.opts.sentinel);
  }

  private disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private checkSoon(): void {
    if (this.destroyed || this.raf !== null) return;
    this.raf = window.requestAnimationFrame(() => {
      this.raf = null;
      if (this.destroyed) return;
      if (this.shown >= this.opts.items.length) {
        this.finish();
        return;
      }
      const rect = this.opts.sentinel.getBoundingClientRect();
      /* 容器隐藏时 rect 全 0，不能当成已在视口内，否则看不见也会把列表追加完。 */
      if (!rect.width && !rect.height && !rect.top && !rect.bottom) return;
      const rootRect = this.root
        ? this.root.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight || 0 };
      if (rect.top <= rootRect.bottom + 240) this.loadMore();
    });
  }

  private finish(): void {
    this.disconnect();
    this.opts.sentinel.classList.add('is-done');
    this.opts.sentinel.textContent = this.opts.doneText ?? '';
    this.opts.onProgress?.(this.shown, this.opts.items.length);
  }
}
