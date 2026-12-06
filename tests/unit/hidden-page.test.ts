import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A hidden window as far as main/hidden-page uses one: its page, its DevTools session, its size. */
class FakeWindow {
  static made: FakeWindow[] = [];
  /** Set to hold up the next page leaving for about:blank after a job; its `go` lets it leave. */
  static stall: { go: () => void } | null = null;
  destroyed = false;
  size: [number, number];
  readonly webContents: EventEmitter & Record<string, unknown>;
  readonly loads: string[] = [];
  readonly dbg: EventEmitter & { attached: boolean; attaches: number; sent: string[] };
  crashed = false;
  historyCleared = 0;
  constructor(opts: { width: number; height: number }) {
    this.size = [opts.width, opts.height];
    const dbg = Object.assign(new EventEmitter(), { attached: false, attaches: 0, sent: [] as string[] });
    this.dbg = dbg;
    const wc = new EventEmitter() as EventEmitter & Record<string, unknown>;
    Object.assign(wc, {
      setAudioMuted: () => undefined,
      setWindowOpenHandler: () => undefined,
      loadURL: async (url: string) => {
        this.loads.push(url);
        // A page held up going (FakeWindow.stall) leaves only once let go, or fails with its window.
        if (FakeWindow.stall && this.loads.length > 1)
          await new Promise<void>((resolve, reject) => {
            FakeWindow.stall = { go: resolve };
            this.webContents.once('destroyed', () => reject(new Error('destroyed')));
          });
      },
      isCrashed: () => this.crashed,
      navigationHistory: { clear: () => void this.historyCleared++ },
      debugger: Object.assign(dbg, {
        attach: () => {
          dbg.attached = true;
          dbg.attaches++;
        },
        detach: () => {
          dbg.attached = false;
          dbg.emit('detach');
        },
        isAttached: () => dbg.attached,
        sendCommand: async (method: string) => void dbg.sent.push(method)
      })
    });
    this.webContents = wc;
    FakeWindow.made.push(this);
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.emit('destroyed');
  }
  getContentSize() {
    return this.size;
  }
  setContentSize(w: number, h: number) {
    this.size = [w, h];
  }
}

vi.mock('electron', () => ({ BrowserWindow: FakeWindow, session: { fromPartition: () => ({}) } }));

const { HiddenPageHolder, inHiddenPage } = await import('../../src/main/hidden-page');

const opts = (extra: Record<string, unknown> = {}) => ({ session: {} as never, width: 800, height: 600, ...extra });
const ok = async () => ({ ok: true as const });
const keepIf = (holder: InstanceType<typeof HiddenPageHolder>) => ({ holder, reuse: (v: { ok: boolean }) => v.ok });

describe('a hidden window held between jobs', () => {
  beforeEach(() => {
    FakeWindow.made = [];
    FakeWindow.stall = null;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is made once for a run of jobs that go as they should, each with a DevTools session of its own on a blank page', async () => {
    const holder = new HiddenPageHolder();
    for (let i = 0; i < 3; i++) {
      const done = await inHiddenPage(opts(), async (page) => (await page.send('Page.enable'), { ok: true as const }), keepIf(holder));
      expect(done.ok).toBe(true);
    }
    expect(FakeWindow.made).toHaveLength(1);
    const [w] = FakeWindow.made;
    expect(w.destroyed).toBe(false);
    // Opened blank, and left blank after each job, with its history cleared; never attached between jobs.
    expect(w.loads).toEqual(['about:blank', 'about:blank', 'about:blank', 'about:blank']);
    expect(w.historyCleared).toBe(3);
    expect(w.dbg.attaches).toBe(3);
    expect(w.dbg.attached).toBe(false);
    holder.dispose();
    expect(w.destroyed).toBe(true);
  });

  it('is never held after a job that failed, threw, was called off or lost its window', async () => {
    const holder = new HiddenPageHolder();
    await inHiddenPage(opts(), async () => ({ ok: false as const }), keepIf(holder));
    await inHiddenPage(opts(), async () => Promise.reject(new Error('no')), keepIf(holder));
    const abort = new AbortController();
    await inHiddenPage(opts({ signal: abort.signal }), async () => (abort.abort(), { ok: true as const }), keepIf(holder));
    await inHiddenPage(
      opts(),
      async () => (FakeWindow.made.at(-1)!.webContents.emit('render-process-gone'), { ok: true as const }),
      keepIf(holder)
    );
    expect(FakeWindow.made).toHaveLength(4);
    expect(FakeWindow.made.every((w) => w.destroyed)).toBe(true);
    // The next job has a new window.
    await inHiddenPage(opts(), ok, keepIf(holder));
    expect(FakeWindow.made).toHaveLength(5);
    holder.dispose();
  });

  it('gives a job a new window when the one held has crashed, and lets the one held go once it has waited long enough', async () => {
    vi.useFakeTimers();
    const holder = new HiddenPageHolder(1000);
    await inHiddenPage(opts(), ok, keepIf(holder));
    FakeWindow.made[0].crashed = true;
    await inHiddenPage(opts(), ok, keepIf(holder));
    expect(FakeWindow.made).toHaveLength(2);
    expect(FakeWindow.made[0].destroyed).toBe(true);
    expect(FakeWindow.made[1].destroyed).toBe(false);
    vi.advanceTimersByTime(999);
    expect(FakeWindow.made[1].destroyed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(FakeWindow.made[1].destroyed).toBe(true);
  });

  it('is sized for each job, and never held without a holder or for a job that prepares its window', async () => {
    const holder = new HiddenPageHolder();
    await inHiddenPage(opts(), ok, keepIf(holder));
    await inHiddenPage(opts({ width: 1200, height: 700 }), ok, keepIf(holder));
    expect(FakeWindow.made).toHaveLength(1);
    expect(FakeWindow.made[0].size).toEqual([1200, 700]);
    holder.dispose();
    await inHiddenPage(opts(), ok);
    await inHiddenPage(opts({ prepare: () => undefined }), ok, keepIf(holder));
    expect(FakeWindow.made).toHaveLength(3);
    expect(FakeWindow.made.every((w) => w.destroyed)).toBe(true);
  });
  it('stays the job’s while its page goes: called off, closed or lost meanwhile, it is never held', async () => {
    const holder = new HiddenPageHolder();
    const settled = async (run: Promise<unknown>) => {
      for (let i = 0; i < 20 && !(FakeWindow.stall && 'go' in FakeWindow.stall && FakeWindow.made.at(-1)!.loads.length > 1); i++)
        await Promise.resolve();
      return run;
    };
    // Called off while its page goes.
    const abort = new AbortController();
    FakeWindow.stall = { go: () => undefined };
    const first = inHiddenPage(opts({ signal: abort.signal }), ok, keepIf(holder));
    await settled(Promise.resolve());
    abort.abort();
    await first;
    expect(FakeWindow.made[0].destroyed).toBe(true);
    // Closed while its page goes: the owner finds it among the windows open, and destroys it.
    const open = new Set<{ destroy(): void }>();
    FakeWindow.stall = { go: () => undefined };
    const second = inHiddenPage(opts({ open }), ok, keepIf(holder));
    await settled(Promise.resolve());
    expect(open.size).toBe(1);
    for (const w of open) w.destroy();
    await second;
    expect(FakeWindow.made[1].destroyed).toBe(true);
    // Its renderer lost while its page goes.
    FakeWindow.stall = { go: () => undefined };
    const third = inHiddenPage(opts(), ok, keepIf(holder));
    await settled(Promise.resolve());
    FakeWindow.made[2].webContents.emit('render-process-gone');
    FakeWindow.stall.go();
    await third;
    expect(FakeWindow.made[2].destroyed).toBe(true);
    // None was held: the next job has a window of its own.
    await inHiddenPage(opts(), ok, keepIf(holder));
    expect(FakeWindow.made).toHaveLength(4);
    holder.dispose();
  });

  it('lets the page reach nothing more before it goes, and asks whether to hold the window only once it has gone', async () => {
    const holder = new HiddenPageHolder();
    const order: string[] = [];
    let refused = false;
    const keep = {
      holder,
      release: () => void order.push(`release after ${FakeWindow.made[0].loads.length} loads`),
      reuse: (v: { ok: boolean }) => (order.push(`reuse after ${FakeWindow.made[0].loads.length} loads`), v.ok && !refused)
    };
    await inHiddenPage(opts(), ok, keep);
    expect(order).toEqual(['release after 1 loads', 'reuse after 2 loads']);
    // A request refused as the page went (its unloading asked for something): not held.
    refused = true;
    await inHiddenPage(opts(), ok, keep);
    expect(FakeWindow.made[0].destroyed).toBe(true);
    await inHiddenPage(opts(), ok, keep);
    expect(FakeWindow.made).toHaveLength(2);
    holder.dispose();
  });
});
