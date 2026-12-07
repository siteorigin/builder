/**
 * A layout check's load of a page (#4279) as its DevTools session sees it: what it asks of the window's page, which of
 * the bridge's messages it takes, and when it gives up. The bridge's messages arrive as the window's page passes them
 * on (Runtime.bindingCalled); a real browser runs the same steps in layout-inspection-browser.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CdpPage } from '../../src/main/review-shot';
import { LOAD_MS, MEASURE_MS, measureLayoutPage, type LayoutPageLoad } from '../../src/main/layout-inspection-page';
import { MAX_MESSAGE_CHARS } from '../../src/shared/bridge';

type Listener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

/** The world the session makes on the window's page, as DevTools numbers it. */
const WORLD = 41;

/**
 * A window's DevTools session: its page loads at once, and every command is kept, with the session it was sent to.
 * `hold`: commands it never answers.
 */
function fakePage(hold: (method: string, sessionId?: string) => boolean = () => false) {
  const listeners = new Set<Listener>();
  const sent: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
  const emit: Listener = (method, params, sessionId) => listeners.forEach((l) => l(method, params, sessionId));
  const page: CdpPage = {
    send: async (method, params, sessionId) => {
      sent.push({ method, params, sessionId });
      if (hold(method, sessionId)) return new Promise(() => undefined);
      if (method === 'Page.navigate') {
        queueMicrotask(() => emit('Page.loadEventFired', {}));
        return { frameId: 'F1', loaderId: 'L1' };
      }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: WORLD };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes("createElement('iframe')"))
        return { result: { value: true } };
      return {};
    },
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
  /** A message of the frame's bridge, passed on by the window's page (from its world, unless `context` says otherwise). */
  const bridge = (m: Record<string, unknown>, sessionId?: string, context = WORLD) =>
    emit(
      'Runtime.bindingCalled',
      {
        name: '__siteoriginMeasured',
        executionContextId: context,
        payload: JSON.stringify({ protocolVersion: 1, sessionId: 'so-measure-a', navigationId: 'd1.0', revision: 3, payload: {}, ...m })
      },
      sessionId
    );
  /** The commands posted to the frame, in order. */
  const posted = () =>
    sent
      .filter((c) => c.method === 'Runtime.evaluate' && String(c.params?.expression).includes('__siteoriginPost(m)'))
      .flatMap((c) => JSON.parse(String(c.params!.expression).replace(/\.forEach\(.*$/s, '')) as Array<Record<string, unknown>>);
  return { page, sent, emit, bridge, posted, listeners };
}

const load = (extra: Partial<LayoutPageLoad> = {}): LayoutPageLoad => ({
  host: 'app://editor/measure.html',
  url: 'http://127.0.0.1:5173/about',
  width: 390,
  sessionId: 'so-measure-a',
  requestId: 'r1',
  command: () => ({ requestId: 'r1', ctx: 'page:p', rootIds: ['s1'], animations: true }),
  ...extra
});
/** Let the session's answers and the page's load go through. */
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe('a layout check’s load of a page', () => {
  it('opens the editor’s empty page, puts the page in a measuring frame of it, and measures it once its bridge is ready', async () => {
    const f = fakePage();
    const marks: unknown[] = [];
    const done = measureLayoutPage(
      f.page,
      load({
        scheme: 'dark',
        onLoad: () => marks.push('load'),
        onReady: () => marks.push('ready'),
        onDone: (report) => marks.push(['done', report])
      }),
      new AbortController().signal
    );
    await settle();
    expect(f.sent.find((c) => c.method === 'Page.navigate')?.params).toEqual({ url: 'app://editor/measure.html' });
    // Once the window's page has loaded: a world of the session's own on it, which alone has the binding, and the frame
    // made from there.
    const order = f.sent.map((c) => c.method);
    expect(order.indexOf('Runtime.addBinding')).toBeGreaterThan(order.indexOf('Page.navigate'));
    expect(order.indexOf('Page.createIsolatedWorld')).toBeGreaterThan(order.indexOf('Runtime.addBinding'));
    expect(f.sent.find((c) => c.method === 'Runtime.addBinding')?.params).toEqual({
      name: '__siteoriginMeasured',
      executionContextName: 'siteorigin-measure'
    });
    expect(f.sent.find((c) => c.method === 'Page.createIsolatedWorld')?.params).toEqual({ frameId: 'F1', worldName: 'siteorigin-measure' });
    const made = f.sent.find((c) => String(c.params?.expression).includes("createElement('iframe')"));
    expect(made?.params?.contextId).toBe(WORLD);
    const script = String(made?.params?.expression);
    expect(script).toContain('frame.name = "so-measure-a"');
    expect(script).toContain("'allow-scripts allow-same-origin'");
    expect(script).toContain('"width":"390px","height":"900px"');
    expect(script).toContain('"colorScheme":"dark"');
    expect(script).toContain('frame.src = "http://127.0.0.1:5173/about"');
    // Only what came from the frame, from the preview's origin, is passed on.
    expect(script).toContain('e.source !== frame.contentWindow || e.origin !== origin');
    expect(script).toContain('const origin = "http://127.0.0.1:5173"');
    // Nothing longer than the bridge takes is passed on.
    expect(script).toContain(`text.length <= ${MAX_MESSAGE_CHARS}`);
    expect(marks).toEqual(['load']);

    f.bridge({ type: 'ready', payload: { path: '/about' } });
    await settle();
    expect(marks).toEqual(['load', 'ready']);
    // Shown as visitors see it, then measured, each stamped with the load it is for.
    expect(f.posted()).toEqual([
      { protocolVersion: 1, sessionId: 'so-measure-a', navigationId: 'd1.0', revision: 3, type: 'mode', payload: { mode: 'preview' } },
      {
        protocolVersion: 1,
        sessionId: 'so-measure-a',
        navigationId: 'd1.0',
        revision: 3,
        type: 'inspect',
        payload: { requestId: 'r1', ctx: 'page:p', rootIds: ['s1'], animations: true }
      }
    ]);
    // Sent into the world it made.
    expect(f.sent.filter((c) => String(c.params?.expression).includes('__siteoriginPost(m)')).map((c) => c.params?.contextId)).toEqual([
      WORLD
    ]);
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { viewportWidth: 390, issues: [], colorScheme: 'dark' } } });
    // Said in the palette it was measured in.
    expect(await done).toEqual({ report: { viewportWidth: 390, issues: [], scheme: 'dark' }, answered: true });
    // The report is marked as it came, before it is put in the palette's words.
    expect(marks.at(-1)).toEqual(['done', { viewportWidth: 390, issues: [], colorScheme: 'dark' }]);
    // Nothing is left listening.
    expect(f.listeners.size).toBe(0);
  });

  it('takes no answer from another session, another request, a load it has moved past, or a frame’s own session', async () => {
    const f = fakePage();
    const done = measureLayoutPage(f.page, load(), new AbortController().signal);
    await settle();
    // Before the page said it is ready, a result is no answer.
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { early: true } } });
    f.bridge({ type: 'ready', payload: {} });
    f.bridge({ sessionId: 'so-measure-b', type: 'inspectResult', payload: { requestId: 'r1', report: { other: 'session' } } });
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r0', report: { other: 'request' } } });
    // A frame's own DevTools session is not the window's page, and no other script on it has the binding.
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { other: 'target' } } }, 'child-1');
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { other: 'world' } } }, undefined, 1);
    // Longer than the bridge takes: not read.
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { long: 'x'.repeat(MAX_MESSAGE_CHARS) } } });
    // The page reloaded: a result from the load before it is about a page no longer there.
    f.bridge({ navigationId: 'd2.0', revision: 4, type: 'ready', payload: {} });
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { stale: true } } });
    // Asked again of the new load.
    expect(
      f
        .posted()
        .filter((m) => m.type === 'inspect')
        .map((m) => [m.navigationId, m.revision])
    ).toEqual([
      ['d1.0', 3],
      ['d2.0', 4]
    ]);
    f.bridge({ navigationId: 'd2.0', revision: 4, type: 'inspectResult', payload: { requestId: 'r1', report: { fresh: true } } });
    expect(await done).toEqual({ report: { fresh: true }, answered: true });
  });

  it('gives up on a page that never says it is ready, or never answers, as the editor did', async () => {
    // The editor's deadlines: 12 s to load and say it is ready, then 8 s to be measured.
    expect([LOAD_MS, MEASURE_MS]).toEqual([12000, 8000]);
    vi.useFakeTimers();
    const f = fakePage();
    const never = measureLayoutPage(f.page, load(), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(await never).toEqual({ report: { error: 'Timed out loading the page.' }, answered: false });

    const g = fakePage();
    const silent = measureLayoutPage(g.page, load({ scheme: 'light' }), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(LOAD_MS - 1);
    g.bridge({ type: 'ready', payload: {} });
    // Once ready, it has its own deadline to be measured in.
    await vi.advanceTimersByTimeAsync(MEASURE_MS - 1);
    g.bridge({ type: 'inspectResult', payload: { requestId: 'r0', report: {} } });
    await vi.advanceTimersByTimeAsync(1);
    // A check that could not run still names the palette it was for.
    expect(await silent).toEqual({ report: { error: 'Timed out measuring the page.', scheme: 'light' }, answered: false });

    // A window whose page never commits: DevTools never answers the navigation, and the load still gives up on time.
    const h = fakePage((method) => method === 'Page.navigate');
    const stuck = measureLayoutPage(h.page, load(), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(LOAD_MS);
    expect(await stuck).toEqual({ report: { error: 'Timed out loading the page.' }, answered: false });
    expect(h.listeners.size).toBe(0);
  });

  it('asks where the page is just before the frame is given it, with no deadline of its own meanwhile, or answers that instead', async () => {
    vi.useFakeTimers();
    const f = fakePage();
    const order: string[] = [];
    let go: (v: { url: string }) => void = () => undefined;
    const script = () => f.sent.find((c) => String(c.params?.expression).includes("createElement('iframe')"))?.params?.expression;
    const inserted = () => script() !== undefined;
    const done = measureLayoutPage(
      f.page,
      load({
        admit: () => (order.push(`admit after ${f.sent.at(-1)?.method}`), new Promise((r) => (go = r))),
        onLoad: () => order.push('load')
      }),
      new AbortController().signal
    );
    let settled = false;
    void done.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    // The window shows its empty page and the world is made; the frame waits for the answer.
    expect(order).toEqual(['admit after Page.createIsolatedWorld']);
    expect(inserted()).toBe(false);
    // The preview's own wait (up to 5 s, and the check's deadline) is not cut short by the load's.
    await vi.advanceTimersByTimeAsync(LOAD_MS * 2);
    expect(settled).toBe(false);
    // The preview restarted on another port meanwhile: the page is loaded where it is now, and only its messages taken.
    go({ url: 'http://127.0.0.1:6000/about' });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['admit after Page.createIsolatedWorld', 'load']);
    expect(script()).toContain('frame.src = "http://127.0.0.1:6000/about"');
    expect(script()).toContain('const origin = "http://127.0.0.1:6000"');
    // The page's own 12 s start as its frame is given it, as in the editor.
    await vi.advanceTimersByTimeAsync(LOAD_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await done).toEqual({ report: { error: 'Timed out loading the page.' }, answered: false });

    // The preview had not caught up: that is the answer, as it is (no palette said), with nothing loaded or marked.
    const g = fakePage();
    const marks: string[] = [];
    const behind = measureLayoutPage(
      g.page,
      load({
        scheme: 'dark',
        admit: async () => ({ answer: { error: 'behind' } }),
        onLoad: () => marks.push('load'),
        onDone: () => marks.push('done')
      }),
      new AbortController().signal
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(await behind).toEqual({ report: { error: 'behind' }, answered: true });
    expect(g.sent.some((c) => String(c.params?.expression).includes("createElement('iframe')"))).toBe(false);
    expect(marks).toEqual([]);
  });

  it('answers at once when called off, whatever it was waiting for', async () => {
    const f = fakePage();
    const stop = new AbortController();
    const done = measureLayoutPage(f.page, load(), stop.signal);
    await settle();
    stop.abort();
    expect(await done).toEqual({ report: { error: 'The page could not be measured: the check was stopped.' }, answered: false });
    // Called off before it began: the window's page is never opened.
    const g = fakePage();
    const gone = new AbortController();
    gone.abort();
    expect((await measureLayoutPage(g.page, load(), gone.signal)).answered).toBe(false);
    expect(g.sent.some((c) => c.method === 'Page.navigate')).toBe(false);
  });

  it('tells each frame the palette, and reduced motion when the canvas has it, before it runs anything', async () => {
    const f = fakePage();
    const done = measureLayoutPage(f.page, load({ reduceMotion: true, scheme: 'dark' }), new AbortController().signal);
    await settle();
    const reduce = {
      features: [
        { name: 'prefers-color-scheme', value: 'dark' },
        { name: 'prefers-reduced-motion', value: 'reduce' }
      ]
    };
    expect(f.sent.find((c) => c.method === 'Target.setAutoAttach')?.params).toEqual({
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true
    });
    expect(f.sent.find((c) => c.method === 'Emulation.setEmulatedMedia' && !c.sessionId)?.params).toEqual(reduce);
    f.emit('Target.attachedToTarget', { sessionId: 'child-1', targetInfo: { type: 'iframe' }, waitingForDebugger: true });
    f.emit('Target.attachedToTarget', { sessionId: 'worker-1', targetInfo: { type: 'worker' }, waitingForDebugger: true });
    // A frame inside the measured page (a map, a player), attached through the frame that holds it.
    f.emit('Target.attachedToTarget', { sessionId: 'child-2', targetInfo: { type: 'iframe' }, waitingForDebugger: true }, 'child-1');
    await settle();
    const of = (s: string) => f.sent.filter((c) => c.sessionId === s).map((c) => [c.method, c.params]);
    const follow = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    for (const frame of ['child-1', 'child-2'])
      expect(of(frame)).toEqual([
        ['Emulation.setEmulatedMedia', reduce],
        ['Target.setAutoAttach', follow],
        ['Runtime.runIfWaitingForDebugger', {}]
      ]);
    // Anything else is let go as it is.
    expect(of('worker-1')).toEqual([['Runtime.runIfWaitingForDebugger', {}]]);
    f.bridge({ type: 'ready', payload: {} });
    f.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: { reducedMotion: true, colorScheme: 'dark' } } });
    expect((await done).report).toEqual({ reducedMotion: true, scheme: 'dark' });

    // Reduced motion alone, on a site with one palette.
    const h = fakePage();
    const motion = measureLayoutPage(h.page, load({ reduceMotion: true }), new AbortController().signal);
    await settle();
    expect(h.sent.find((c) => c.method === 'Emulation.setEmulatedMedia')?.params).toEqual({
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    h.bridge({ type: 'ready', payload: {} });
    h.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: {} } });
    await motion;

    // A frame that never answers being told is let go regardless, before long.
    vi.useFakeTimers();
    const k = fakePage((method, sessionId) => method === 'Emulation.setEmulatedMedia' && sessionId === 'slow');
    const slow = measureLayoutPage(k.page, load({ reduceMotion: true }), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    k.emit('Target.attachedToTarget', { sessionId: 'slow', targetInfo: { type: 'iframe' }, waitingForDebugger: true });
    await vi.advanceTimersByTimeAsync(1999);
    expect(k.sent.some((c) => c.sessionId === 'slow' && c.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(k.sent.some((c) => c.sessionId === 'slow' && c.method === 'Runtime.runIfWaitingForDebugger')).toBe(true);
    k.bridge({ type: 'ready', payload: {} });
    k.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: {} } });
    await slow;
    vi.useRealTimers();

    // With neither, nothing is held at its start: the page follows this computer, as the editor's frames do.
    const g = fakePage();
    const plain = measureLayoutPage(g.page, load(), new AbortController().signal);
    await settle();
    expect(g.sent.some((c) => c.method === 'Target.setAutoAttach' || c.method === 'Emulation.setEmulatedMedia')).toBe(false);
    g.bridge({ type: 'ready', payload: {} });
    g.bridge({ type: 'inspectResult', payload: { requestId: 'r1', report: {} } });
    await plain;
  });
});
