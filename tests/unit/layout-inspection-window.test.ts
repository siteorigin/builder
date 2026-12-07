/**
 * The windows the AI's layout checks are measured in (#4279): never shown, focused or in the Dock or taskbar, at most
 * three at once with the rest waiting their turn, kept between checks, and all gone when the project closes. Electron
 * and each load of a page are stand-ins here (layout-inspection-page.test.ts has the load).
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { LayoutPageLoad, LayoutPageResult } from '../../src/main/layout-inspection-page';

/** A hidden window as far as main/hidden-page uses one. */
class FakeWindow {
  static made: FakeWindow[] = [];
  destroyed = false;
  readonly opts: Record<string, unknown>;
  readonly webContents: EventEmitter & Record<string, unknown>;
  constructor(opts: Record<string, unknown>) {
    this.opts = opts;
    const dbg = Object.assign(new EventEmitter(), { attached: false });
    const wc = new EventEmitter() as EventEmitter & Record<string, unknown>;
    Object.assign(wc, {
      setAudioMuted: () => undefined,
      setWindowOpenHandler: () => undefined,
      loadURL: async () => undefined,
      isCrashed: () => false,
      navigationHistory: { clear: () => undefined },
      debugger: Object.assign(dbg, {
        attach: () => void (dbg.attached = true),
        detach: () => {
          dbg.attached = false;
          dbg.emit('detach');
        },
        isAttached: () => dbg.attached,
        sendCommand: async () => ({})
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
    return [this.opts.width as number, this.opts.height as number];
  }
  setContentSize() {}
}

const defaultSession = { name: 'default' };
vi.mock('electron', () => ({ BrowserWindow: FakeWindow, session: { defaultSession, fromPartition: () => ({}) } }));

/** Each load of a page waits until the test answers it (or its window is called off). */
const loads: Array<{ load: LayoutPageLoad; answer: (r: LayoutPageResult) => void }> = [];
vi.mock('../../src/main/layout-inspection-page', () => ({
  measureLayoutPage: (_page: unknown, load: LayoutPageLoad, gone: AbortSignal) =>
    new Promise<LayoutPageResult>((resolve) => {
      loads.push({ load, answer: resolve });
      gone.addEventListener('abort', () => resolve({ report: { error: 'stopped' }, answered: false }), { once: true });
    })
}));

const { createLayoutInspector, LANES } = await import('../../src/main/layout-inspection-window');

const state = createStarterState('business', 'Test', false);
const home = state.site.homePageId;
const sections = state.pages[home].rootIds.map((id) => `page:${home}|${id}`);
const STOPPED = { error: 'The page could not be measured: the check was stopped.' };

function inspector() {
  const guarded: unknown[] = [];
  const it = createLayoutInspector({
    state: () => state,
    preview: () => 'http://127.0.0.1:5173',
    scheme: () => undefined,
    host: () => 'app://editor/measure.html',
    reduceMotion: () => false,
    guard: (wc) => void guarded.push(wc)
  });
  return { inspector: it, guarded };
}
/** Let every step that is ready go on. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const req = (n: number) => ({ requestId: `r${n}`, pageId: home, width: 390 + n });
const open = () => FakeWindow.made.filter((w) => !w.destroyed);

beforeEach(() => {
  FakeWindow.made = [];
  loads.length = 0;
});

describe('the windows of the AI’s layout checks', () => {
  it('never show, take focus or appear in the taskbar, and measure in the app’s own session with the canvas’s frame rules', async () => {
    const { inspector: layout, guarded } = inspector();
    const answer = layout.inspect(req(1), new AbortController().signal);
    await settle();
    expect(FakeWindow.made).toHaveLength(1);
    const [w] = FakeWindow.made;
    expect(w.opts).toMatchObject({ show: false, focusable: false, skipTaskbar: true, width: 391, height: 900 });
    expect(w.opts.webPreferences).toMatchObject({ session: defaultSession, sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(guarded).toEqual([w.webContents]);
    expect(loads[0].load).toMatchObject({
      host: 'app://editor/measure.html',
      url: `http://127.0.0.1:5173${state.pages[home].route}`,
      width: 391
    });
    expect(loads[0].load.sessionId).toMatch(/^so-measure-so-/);
    loads[0].answer({ report: { issues: [], sections }, answered: true });
    expect(await answer).toEqual({ issues: [] });
    layout.dispose();
  });

  it('measures at most three pages at once, the rest in the order asked, each lane keeping its window', async () => {
    expect(LANES).toBe(3);
    const { inspector: layout } = inspector();
    const answers = [1, 2, 3, 4, 5].map((n) => layout.inspect(req(n), new AbortController().signal));
    await settle();
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3']);
    expect(open()).toHaveLength(3);
    // The second check done gives its lane, and its window, to the one that has waited longest.
    loads[1].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(FakeWindow.made).toHaveLength(3);
    loads[0].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(FakeWindow.made).toHaveLength(3);
    for (const l of loads.slice(2)) l.answer({ report: { issues: [], sections }, answered: true });
    expect(await Promise.all(answers)).toEqual(Array(5).fill({ issues: [] }));
    // Each lane holds its window for its next check, until the project closes.
    expect(open()).toHaveLength(3);
    layout.dispose();
    expect(open()).toHaveLength(0);
  });

  it('keeps no window a page never answered in', async () => {
    const { inspector: layout } = inspector();
    const answer = layout.inspect(req(1), new AbortController().signal);
    await settle();
    loads[0].answer({ report: { error: 'Timed out loading the page.' }, answered: false });
    expect(await answer).toEqual({ error: 'Timed out loading the page.' });
    expect(FakeWindow.made[0].destroyed).toBe(true);
    // The next check has a new one.
    const next = layout.inspect(req(2), new AbortController().signal);
    await settle();
    expect(FakeWindow.made).toHaveLength(2);
    loads[1].answer({ report: { issues: [], sections }, answered: true });
    await next;
    layout.dispose();
  });

  it('calls off every check under way or waiting when the project closes, and leaves no window behind', async () => {
    const { inspector: layout } = inspector();
    // One check done first: its window is held for the next.
    const first = layout.inspect(req(0), new AbortController().signal);
    await settle();
    loads[0].answer({ report: { issues: [], sections }, answered: true });
    await first;
    const answers = [1, 2, 3, 4].map((n) => layout.inspect(req(n), new AbortController().signal));
    await settle();
    expect(open()).toHaveLength(3);
    layout.dispose();
    expect(await Promise.all(answers)).toEqual(Array(4).fill(STOPPED));
    await settle();
    expect(open()).toHaveLength(0);
    // A check asked for after it starts afresh.
    const later = layout.inspect(req(5), new AbortController().signal);
    await settle();
    expect(open()).toHaveLength(1);
    loads.at(-1)!.answer({ report: { issues: [], sections }, answered: true });
    expect(await later).toEqual({ issues: [] });
    layout.dispose();
    expect(open()).toHaveLength(0);
  });

  it('lets a check called off while it waits leave its place, and one under way end with its window', async () => {
    const { inspector: layout } = inspector();
    const stops = [1, 2, 3, 4].map(() => new AbortController());
    const answers = stops.map((s, n) => layout.inspect(req(n + 1), s.signal));
    await settle();
    stops[3].abort();
    expect(await answers[3]).toEqual(STOPPED);
    stops[0].abort();
    expect(await answers[0]).toEqual(STOPPED);
    await settle();
    expect(FakeWindow.made[0].destroyed).toBe(true);
    // Nothing was waiting for the lane it gave up.
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3']);
    layout.dispose();
  });
});
