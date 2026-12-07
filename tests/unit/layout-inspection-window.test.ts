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

/**
 * Each load of a page waits until the test answers it (or its window is called off). As the real load does, it asks
 * `admit` first, once its window is open, and takes that answer instead of loading the page when there is one; and it
 * marks the page's report as it comes (onDone).
 */
const loads: Array<{ load: LayoutPageLoad; answer: (r: LayoutPageResult) => void }> = [];
vi.mock('../../src/main/layout-inspection-page', () => ({
  measureLayoutPage: (_page: unknown, load: LayoutPageLoad, gone: AbortSignal) =>
    new Promise<LayoutPageResult>((resolve) => {
      gone.addEventListener('abort', () => resolve({ report: { error: 'stopped' }, answered: false }), { once: true });
      void (load.admit ? load.admit() : Promise.resolve({ url: load.url })).then(
        (next) => {
          if ('answer' in next) return resolve({ report: next.answer, answered: true });
          loads.push({ load: { ...load, url: next.url }, answer: (r) => (load.onDone?.(r.report), resolve(r)) });
        },
        (e: unknown) => resolve({ report: { error: String(e) }, answered: false })
      );
    })
}));

const { createLayoutInspector, LANES } = await import('../../src/main/layout-inspection-window');

const state = createStarterState('business', 'Test', false);
const home = state.site.homePageId;
const sections = state.pages[home].rootIds.map((id) => `page:${home}|${id}`);
const STOPPED = { error: 'The page could not be measured: the check was stopped.' };

function inspector() {
  const guarded: unknown[] = [];
  const marks: unknown[] = [];
  const it = createLayoutInspector({
    state: () => state,
    preview: () => 'http://127.0.0.1:5173',
    scheme: () => undefined,
    host: () => 'app://editor/measure.html',
    reduceMotion: () => false,
    guard: (wc) => void guarded.push(wc),
    // As the report was then: the check goes on to trim it.
    mark: (name, load, report) =>
      void marks.push([name, load.requestId, load.attempt, ...(report === undefined ? [] : [structuredClone(report)])])
  });
  return { inspector: it, guarded, marks };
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
    // Nothing was waiting for the lane it gave up: it is free for the next check, not kept by the one that left.
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3']);
    const next = layout.inspect(req(5), new AbortController().signal);
    await settle();
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3', 'r5']);
    loads[3].answer({ report: { issues: [], sections }, answered: true });
    expect(await next).toEqual({ issues: [] });
    layout.dispose();
  });

  it('reads what the preview published only once a check has its window, so it is what the page is loaded at', async () => {
    const { inspector: layout } = inspector();
    const asked: string[] = [];
    const admit = (id: string, instead?: unknown) => async () => (asked.push(id), instead);
    const answers = [1, 2, 3, 4].map((n) => layout.inspect(req(n), new AbortController().signal, admit(`r${n}`)));
    await settle();
    // The fourth waits its turn before it asks.
    expect(asked).toEqual(['r1', 'r2', 'r3']);
    loads[0].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(asked).toEqual(['r1', 'r2', 'r3', 'r4']);
    // A preview that had not caught up is the answer, and nothing is loaded for it.
    const behind = layout.inspect(req(5), new AbortController().signal, admit('r5', { error: 'behind' }));
    loads[1].answer({ report: { issues: [], sections }, answered: true });
    expect(await behind).toEqual({ error: 'behind' });
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3', 'r4']);
    for (const l of loads.slice(2)) l.answer({ report: { issues: [], sections }, answered: true });
    expect(await Promise.all(answers)).toEqual(Array(4).fill({ issues: [] }));
    // A check called off while it reads gives its lane back and answers as stopped.
    const stop = new AbortController();
    const reading = layout.inspect(req(6), stop.signal, () => new Promise(() => undefined));
    await settle();
    stop.abort();
    expect(await reading).toEqual(STOPPED);
    // A request that could not be made gives its lane back too: three of them, then a check that loads at once.
    const refused = [7, 8, 9].map((n) => layout.inspect(req(n), new AbortController().signal, () => Promise.reject(new Error('gone'))));
    await Promise.all(refused);
    const after = layout.inspect(req(10), new AbortController().signal);
    await settle();
    expect(loads.at(-1)?.load.requestId).toBe('r10');
    loads.at(-1)!.answer({ report: { issues: [], sections }, answered: true });
    expect(await after).toEqual({ issues: [] });
    layout.dispose();
  });

  it('makes each load once it has a window, against the preview as it is then', async () => {
    let preview: string | null = 'http://127.0.0.1:5173';
    const layout = createLayoutInspector({
      state: () => state,
      preview: () => preview,
      scheme: () => undefined,
      host: () => 'app://editor/measure.html',
      reduceMotion: () => false,
      guard: () => undefined
    });
    const answers = [1, 2, 3, 4].map((n) => layout.inspect(req(n), new AbortController().signal));
    await settle();
    // The preview restarts on another port while the fourth waits for a window.
    preview = 'http://127.0.0.1:6000';
    loads[0].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(loads[3].load.url).toBe(`http://127.0.0.1:6000${state.pages[home].route}`);
    for (const l of loads.slice(1)) l.answer({ report: { issues: [], sections }, answered: true });
    await Promise.all(answers);
    // Where the page is is read again once what the preview published is: it may restart while that is waited for.
    let published: (v: unknown) => void = () => undefined;
    const waiting = layout.inspect(req(5), new AbortController().signal, () => new Promise((r) => (published = r)));
    await settle();
    preview = 'http://127.0.0.1:7000';
    published(undefined);
    await settle();
    expect(loads.at(-1)?.load).toMatchObject({ requestId: 'r5', url: `http://127.0.0.1:7000${state.pages[home].route}` });
    loads.at(-1)!.answer({ report: { issues: [], sections }, answered: true });
    expect(await waiting).toEqual({ issues: [] });
    // One that stopped meanwhile is the answer, with nothing loaded.
    const stopping = layout.inspect(req(6), new AbortController().signal, () => new Promise((r) => (published = r)));
    await settle();
    preview = null;
    published(undefined);
    expect(await stopping).toEqual({ error: 'The preview is not running.' });
    expect(loads.map((l) => l.load.requestId)).not.toContain('r6');
    layout.dispose();
  });

  it('gives a second look at a page that looked behind the next lane, before checks that have not started', async () => {
    const { inspector: layout, marks } = inspector();
    const answers = [1, 2, 3, 4, 5].map((n) => layout.inspect(req(n), new AbortController().signal));
    await settle();
    // r1's page is missing its sections: its lane goes to r4 while it is given time.
    loads[0].answer({ report: { issues: [], sections: [] }, answered: true });
    await settle();
    expect(loads.map((l) => l.load.requestId)).toEqual(['r1', 'r2', 'r3', 'r4']);
    await new Promise((r) => setTimeout(r, 1600));
    // The next lane free goes to r1's second look, not to r5, which asked later than r1.
    loads[1].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(loads.slice(4).map((l) => l.load.requestId)).toEqual(['r1']);
    loads[4].answer({ report: { issues: [], sections }, answered: true });
    await settle();
    expect(loads.slice(5).map((l) => l.load.requestId)).toEqual(['r5']);
    for (const l of [loads[2], loads[3], loads[5]]) l.answer({ report: { issues: [], sections }, answered: true });
    expect(await Promise.all(answers)).toEqual(Array(5).fill({ issues: [] }));
    // Each load's report is marked as it came, with the request and attempt it was for.
    expect(marks.filter((m) => (m as unknown[])[0] === 'inspect.done' && (m as unknown[])[1] === 'r1')).toEqual([
      ['inspect.done', 'r1', 1, { issues: [], sections: [] }],
      ['inspect.done', 'r1', 2, { issues: [], sections }]
    ]);
    layout.dispose();
  });
});
