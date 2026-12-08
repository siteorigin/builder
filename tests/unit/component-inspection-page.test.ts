/**
 * The frame of an AI component inspection (#4297) as its window's DevTools session sees it: what it asks of the
 * window's page, which messages it passes on, and when it gives up. A real browser runs the same steps in
 * component-inspection-browser.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CdpPage } from '../../src/main/review-shot';
import { openComponentSurface, SURFACE_MS, type ComponentSurfaceOptions } from '../../src/main/component-inspection-page';
import { MAX_MESSAGE_CHARS } from '../../src/shared/bridge';

type Listener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

const WORLD = 41;

/** A window's DevTools session whose page loads at once. `hold`: commands it never answers. */
function fakePage(hold: (method: string) => boolean = () => false) {
  const listeners = new Set<Listener>();
  const sent: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
  const emit: Listener = (method, params, sessionId) => listeners.forEach((l) => l(method, params, sessionId));
  const page: CdpPage = {
    send: async (method, params, sessionId) => {
      sent.push({ method, params, sessionId });
      if (hold(method)) return new Promise(() => undefined);
      if (method === 'Page.navigate') {
        queueMicrotask(() => emit('Page.loadEventFired', {}));
        return { frameId: 'F1', loaderId: 'L1' };
      }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: WORLD };
      if (method === 'Runtime.evaluate') return { result: { value: true } };
      return {};
    },
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
  const relay = (payload: string, context = WORLD, sessionId?: string) =>
    emit('Runtime.bindingCalled', { name: '__siteoriginComponentMeasured', executionContextId: context, payload }, sessionId);
  const evaluated = () => sent.filter((c) => c.method === 'Runtime.evaluate').map((c) => String(c.params?.expression));
  return { page, sent, emit, relay, evaluated, listeners };
}

const opts = (extra: Partial<ComponentSurfaceOptions> = {}): ComponentSurfaceOptions => ({
  host: 'app://editor/measure.html',
  width: 390,
  sessionId: 'so-measure-a',
  ...extra
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the frame of a component inspection', () => {
  it('opens the editor’s empty page and makes the measuring frame in a world of its own, then carries out commands there', async () => {
    const f = fakePage();
    const s = await openComponentSurface(f.page, opts(), new AbortController().signal);
    expect(f.sent.map((c) => c.method)).toEqual([
      'Page.enable',
      'Runtime.enable',
      'Page.navigate',
      'Runtime.addBinding',
      'Page.createIsolatedWorld',
      'Runtime.evaluate'
    ]);
    expect(f.sent[2].params).toEqual({ url: 'app://editor/measure.html' });
    const made = f.evaluated()[0];
    expect(made).toContain('frame.name = "so-measure-a"');
    expect(made).toContain("frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')");
    expect(made).toContain('"width":"390px"');
    expect(made).toContain('"height":"900px"');
    // Only what the batch reads is passed on: the rest of a busy preview's messages never reach this process.
    expect(made).toContain('const passedOn = ["ready","inspectResult","navigated","revisionApplied"]');
    expect(made).toContain('if (!passedOn.includes(type)) return;');
    await s.navigate('http://127.0.0.1:5173/__siteorigin/component/k1/');
    await s.resize(1280);
    await s.post({ type: 'inspect' }, 'http://127.0.0.1:5173');
    expect(f.evaluated().slice(1)).toEqual([
      'window.__siteoriginShow("http://127.0.0.1:5173/__siteorigin/component/k1/")',
      'window.__siteoriginWidth(1280)',
      'window.__siteoriginPost({"type":"inspect"}, "http://127.0.0.1:5173")'
    ]);
    // Every command in the world it made, which alone can reach the frame.
    expect(f.sent.filter((c) => c.method === 'Runtime.evaluate').every((c) => c.params?.contextId === WORLD)).toBe(true);
  });

  it('tells the window’s page, and every frame of another process, the palette and reduced motion before they run', async () => {
    const f = fakePage();
    await openComponentSurface(f.page, opts({ scheme: 'dark', reduceMotion: true }), new AbortController().signal);
    const media = {
      features: [
        { name: 'prefers-color-scheme', value: 'dark' },
        { name: 'prefers-reduced-motion', value: 'reduce' }
      ]
    };
    expect(f.sent.find((c) => c.method === 'Emulation.setEmulatedMedia')?.params).toEqual(media);
    f.emit('Target.attachedToTarget', { sessionId: 'S2', targetInfo: { type: 'iframe' } });
    await vi.waitFor(() => expect(f.sent.some((c) => c.method === 'Runtime.runIfWaitingForDebugger' && c.sessionId === 'S2')).toBe(true));
    expect(f.sent.filter((c) => c.sessionId === 'S2').map((c) => c.method)).toEqual([
      'Emulation.setEmulatedMedia',
      'Target.setAutoAttach',
      'Runtime.runIfWaitingForDebugger'
    ]);
    // In the made frame's style too.
    expect(f.evaluated()[0]).toContain('"colorScheme":"dark"');
  });

  it('passes on only what the frame said through its world, with the origin it said it from', async () => {
    const f = fakePage();
    const stop = new AbortController();
    const s = await openComponentSurface(f.page, opts(), stop.signal);
    const heard: Array<[string, unknown]> = [];
    s.listen((origin, data) => heard.push([origin, data]));
    f.relay('http://127.0.0.1:5173\n{"type":"ready"}');
    // Another world, another binding's session, no origin, or longer than the bridge takes: not read.
    f.relay('http://127.0.0.1:5173\n{"type":"other"}', 99);
    f.relay('http://127.0.0.1:5173\n{"type":"other"}', WORLD, 'S2');
    f.relay('{"type":"other"}');
    f.relay(`http://127.0.0.1:5173\n"${'x'.repeat(MAX_MESSAGE_CHARS + 2100)}"`);
    f.relay('http://127.0.0.1:5173\n{not json');
    expect(heard).toEqual([['http://127.0.0.1:5173', { type: 'ready' }]]);
    // Nothing once the frame is done with.
    stop.abort();
    f.relay('http://127.0.0.1:5173\n{"type":"late"}');
    expect(heard).toHaveLength(1);
    expect(f.listeners.size).toBe(0);
    await expect(s.navigate('http://127.0.0.1:5173/')).rejects.toThrow();
  });

  it('gives up on a window that never shows its page, and on one called off meanwhile', async () => {
    vi.useFakeTimers();
    const hung = fakePage((m) => m === 'Page.navigate');
    const opening = openComponentSurface(hung.page, opts(), new AbortController().signal);
    const failed = expect(opening).rejects.toThrow('its window took too long to open');
    await vi.advanceTimersByTimeAsync(SURFACE_MS + 10);
    await failed;
    expect(hung.listeners.size).toBe(0);

    const stop = new AbortController();
    const called = openComponentSurface(fakePage((m) => m === 'Page.navigate').page, opts(), stop.signal);
    stop.abort();
    await expect(called).rejects.toThrow('it was closed');
  });

  it('fails when the window’s page could not make the frame', async () => {
    const f = fakePage();
    const send = f.page.send;
    f.page.send = async (method, params, sessionId) =>
      method === 'Runtime.evaluate' ? { exceptionDetails: { text: 'no' } } : send(method, params, sessionId);
    await expect(openComponentSurface(f.page, opts(), new AbortController().signal)).rejects.toThrow('could not show the component');
  });
});
