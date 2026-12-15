/**
 * A batch of the AI's component inspection (#4297) as the main process runs it: each frame in a window of its own,
 * a preview prepared once and measured at each width in place, released once nothing shows it, and every window gone
 * once the batch is answered, called off, out of time or its project closed. The windows are fakes standing in for the
 * frame's bridge; a real browser runs the frame in component-inspection-browser.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_STEPS,
  PREVIEW_LOAD_MS,
  PREVIEW_MEASURE_MS,
  PREVIEW_PREPARE_MS,
  RESIZE_MS,
  runComponentBatch,
  stepPlace,
  type ComponentBatchDeps
} from '../../src/main/component-inspection-batch';
import type { ComponentSurface } from '../../src/main/component-inspection-page';
import type { ComponentPreviewSpec, ComponentPreviewStep, PreparedComponentPreview } from '../../src/shared/component-preview';

const PREVIEW = 'http://127.0.0.1:5173';

interface FakeWindow {
  width: number;
  first: number;
  scheme?: string;
  sessionId: string;
  signal: AbortSignal;
  lost: () => void;
  /** Where the frame was pointed, and the widths it was given, in order. */
  loads: string[];
  widths: number[];
  /** What was posted to the frame, in order. */
  posted: Array<{ type: string; payload: Record<string, unknown>; origin: string }>;
  /** Pass a message on as the frame's, from `origin`. */
  say(type: string, payload: unknown, origin?: string): void;
}

/**
 * The batch's world: a project at `revision` with its preview at PREVIEW, previews prepared at once, and windows whose
 * frames answer as the preview's bridge does (ready with the path loaded, then each inspection at the frame's width).
 * `quiet` frames never answer.
 */
function world(
  over: Partial<ComponentBatchDeps> & {
    quiet?: (w: FakeWindow) => boolean;
    /** The component said not to be on the page: in its ready, or only in its measurement. */
    unmounted?: 'ready' | 'measured';
    /** The window cannot be pointed at a page, or never answers a new width. */
    broken?: 'navigate' | 'resize';
  } = {}
) {
  const windows: FakeWindow[] = [];
  const prepared: ComponentPreviewSpec[] = [];
  const released: string[] = [];
  const events: string[] = [];
  let keys = 0;
  const deps: ComponentBatchDeps = {
    revision: () => 7,
    preview: () => PREVIEW,
    current: () => true,
    prepare: async (spec) => {
      prepared.push(spec);
      const key = `k${++keys}`;
      events.push(`prepare ${key}`);
      return { ok: true, key, path: `/__siteorigin/component/${key}/`, definitionId: spec.definitionId ?? 'cmp_x' };
    },
    release: (key) => {
      released.push(key);
      events.push(`release ${key}`);
    },
    surface: async (opts, signal, lost) => {
      const listeners = new Set<(origin: string, data: unknown) => void>();
      let width = opts.first;
      let path = '';
      const w: FakeWindow = {
        ...opts,
        signal,
        lost,
        loads: [],
        widths: [],
        posted: [],
        say: (type, payload, origin = PREVIEW) =>
          listeners.forEach((l) =>
            l(origin, { protocolVersion: 1, sessionId: opts.sessionId, navigationId: `d${w.loads.length}.0`, revision: 7, type, payload })
          )
      };
      windows.push(w);
      events.push(`open ${windows.length}`);
      signal.addEventListener('abort', () => events.push(`close ${windows.indexOf(w) + 1}`));
      const quiet = () => over.quiet?.(w) ?? false;
      const surface: ComponentSurface = {
        listen: (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
        navigate: async (url) => {
          if (over.broken === 'navigate') throw new Error('no page');
          w.loads.push(url);
          path = new URL(url).pathname;
          const key = path.split('/').at(-2);
          events.push(`load ${key}`);
          if (!quiet())
            setTimeout(() => {
              events.push(`ready ${key}`);
              w.say('ready', { path, preview: { mounted: over.unmounted !== 'ready', key } });
            }, 0);
        },
        resize: (to) => {
          if (over.broken === 'resize' && w.widths.length) return new Promise(() => undefined);
          w.widths.push(to);
          width = to;
          return Promise.resolve();
        },
        post: async (message, origin) => {
          const m = message as { type: string; payload: Record<string, unknown> };
          w.posted.push({ type: m.type, payload: m.payload, origin });
          if (m.type !== 'inspect' || quiet()) return;
          const at = width;
          setTimeout(
            () =>
              w.say('inspectResult', {
                requestId: m.payload.requestId,
                report: {
                  viewportWidth: at,
                  issues: [],
                  preview: { mounted: over.unmounted !== 'measured', bounds: { x: 0, y: 0, width: at, height: 40 }, text: 'Hi' }
                }
              }),
            0
          );
        }
      };
      return surface;
    },
    ...over
  };
  return { deps, windows, prepared, released, events, open: () => windows.filter((w) => !w.signal.aborted).length };
}

const spec = (definitionId = 'cmp_card', extra: Partial<ComponentPreviewSpec> = {}): ComponentPreviewSpec => ({ definitionId, ...extra });
const both = (s: ComponentPreviewSpec, frame = 0): ComponentPreviewStep[] => [
  { spec: s, width: 390, frame },
  { spec: s, width: 1280, frame }
];
const run = (steps: ComponentPreviewStep[], deps: ComponentBatchDeps, measure = {}, signal = new AbortController().signal) =>
  runComponentBatch({ steps, measure }, deps, signal);

afterEach(() => {
  vi.useRealTimers();
});

describe('a batch of component previews in hidden windows', () => {
  it('prepares a case once and measures it at each width in place, in one window as wide as the widest step', async () => {
    const w = world();
    const results = await run(both(spec()), w.deps, { readability: true, gaps: true });
    expect(results.map((r) => [r.state, r.width, (r.report as { viewportWidth?: number }).viewportWidth])).toEqual([
      ['ready', 390, 390],
      ['ready', 1280, 1280]
    ]);
    expect(results[1]).toMatchObject({ definitionId: 'cmp_card', bounds: { width: 1280 }, text: 'Hi' });
    expect(w.prepared).toHaveLength(1);
    expect(w.windows).toHaveLength(1);
    expect(w.windows[0]).toMatchObject({ width: 1280, first: 390, loads: [`${PREVIEW}/__siteorigin/component/k1/`], widths: [390, 1280] });
    expect(w.windows[0].sessionId).toMatch(/^so-measure-/);
    // Shown as visitors see it, then asked for the checks the AI's inspection adds, at the frame's width.
    expect(w.windows[0].posted.map((p) => p.type)).toEqual(['mode', 'inspect', 'inspect']);
    expect(w.windows[0].posted[0].payload).toEqual({ mode: 'preview' });
    expect(w.windows[0].posted[1]).toMatchObject({
      origin: PREVIEW,
      payload: { width: 390, animations: true, readability: true, gaps: true }
    });
    expect(w.windows[0].posted[2].payload).toMatchObject({ width: 1280 });
    // Each measurement asked for by a request of its own.
    expect(w.windows[0].posted[1].payload.requestId).not.toBe(w.windows[0].posted[2].payload.requestId);
    // Nothing kept once the batch is answered: its window closed, and the preview's files released.
    expect(w.open()).toBe(0);
    expect(w.released).toEqual(['k1']);
  });

  it('measures the replacement document if the preview reloads while a width is being checked', async () => {
    vi.useFakeTimers();
    const w = world({ quiet: (win) => win.posted.length === 3 });
    const done = run(both(spec()), w.deps, { readability: true });
    await vi.advanceTimersByTimeAsync(50);
    const win = w.windows[0];
    const first = win.posted[2].payload;
    expect(first.width).toBe(1280);
    const path = new URL(win.loads[0]).pathname;
    win.loads.push(win.loads[0]);
    win.say('ready', { path, preview: { mounted: true } });
    // An answer to the interrupted check cannot stand in for the replacement's measurement.
    await vi.advanceTimersByTimeAsync(0);
    win.say('inspectResult', { requestId: first.requestId, report: { error: 'stale' } });
    await vi.advanceTimersByTimeAsync(PREVIEW_MEASURE_MS);
    expect((await done).map((r) => [r.state, r.bounds?.width])).toEqual([
      ['ready', 390],
      ['ready', 1280]
    ]);
    expect(win.posted.map((p) => p.type)).toEqual(['mode', 'inspect', 'inspect', 'mode', 'inspect']);
    expect(win.posted[4].payload).toMatchObject({ width: 1280, readability: true });
    expect(win.posted[4].payload.requestId).not.toBe(first.requestId);
    expect(w.prepared).toHaveLength(1);
    expect(w.released).toEqual(['k1']);
  });

  it('keeps the measurement deadline through reloads and reports a component that stopped mounting', async () => {
    vi.useFakeTimers();
    for (const mounted of [true, false]) {
      const w = world({ quiet: (win) => win.posted.length > 0 });
      const done = run([both(spec())[0]], w.deps);
      await vi.advanceTimersByTimeAsync(PREVIEW_MEASURE_MS - 100);
      const win = w.windows[0];
      win.loads.push(win.loads[0]);
      win.say('ready', { path: new URL(win.loads[0]).pathname, preview: { mounted, error: 'stopped' } });
      await vi.advanceTimersByTimeAsync(110);
      expect(w.open()).toBe(0);
      expect((await done)[0].error).toBe(
        mounted ? 'Timed out measuring the component preview.' : 'The component could not be shown: stopped'
      );
      expect(win.posted.filter((p) => p.type === 'inspect')).toHaveLength(mounted ? 2 : 1);
    }
  });

  it('loads a newly prepared preview for a new case, releasing the one before only once the frame moved on', async () => {
    const w = world();
    const results = await run([...both(spec('cmp_a')), ...both(spec('cmp_b'))], w.deps);
    expect(results.map((r) => [r.state, r.definitionId])).toEqual([
      ['ready', 'cmp_a'],
      ['ready', 'cmp_a'],
      ['ready', 'cmp_b'],
      ['ready', 'cmp_b']
    ]);
    expect(w.windows).toHaveLength(1);
    expect(w.events).toEqual([
      'open 1',
      'prepare k1',
      'load k1',
      'ready k1',
      'prepare k2',
      'load k2',
      'ready k2',
      'release k1',
      'close 1',
      'release k2'
    ]);
  });

  it('prepares the case again when the project or the preview changed since it was shown', async () => {
    let revision = 7;
    const w = world({ revision: () => revision });
    const steps = both(spec());
    const first = await run([steps[0]], w.deps);
    expect(first[0].state).toBe('ready');
    // A new batch has a frame of its own; within one, a later revision loads the preview again.
    const deps: ComponentBatchDeps = {
      ...w.deps,
      revision: () => revision++
    };
    await run(steps, deps);
    expect(w.prepared).toHaveLength(3);
  });

  it('gives each frame of the batch a window of its own, as wide as its own widest step', async () => {
    const w = world();
    const results = await run(
      [
        { spec: spec('cmp_a'), width: 390, frame: 0 },
        { spec: spec('cmp_b'), width: 800, frame: 1 },
        { spec: spec('cmp_a'), width: 1280, frame: 0 }
      ],
      w.deps
    );
    expect(results.map((r) => r.state)).toEqual(['ready', 'ready', 'ready']);
    expect(w.windows.map((x) => x.width)).toEqual([1280, 800]);
    expect(w.windows[0].sessionId).not.toBe(w.windows[1].sessionId);
    expect(w.prepared).toHaveLength(2);
    expect(w.open()).toBe(0);
  });

  it('keeps each step to a frame of 0 to 3 and a width of 200 to 4000 pixels, and runs at most 50 steps', async () => {
    expect(stepPlace({ spec: spec(), width: 50, frame: 9 })).toEqual({ frame: 0, width: 200 });
    expect(stepPlace({ spec: spec(), width: 9000.4, frame: 3 })).toEqual({ frame: 3, width: 4000 });
    expect(stepPlace({ spec: spec(), width: Number.NaN, frame: 1.5 })).toEqual({ frame: 0, width: 1280 });
    const w = world();
    const results = await run(
      Array.from({ length: MAX_STEPS + 5 }, () => ({ spec: spec(), width: 390 })),
      w.deps
    );
    expect(results).toHaveLength(MAX_STEPS);
  });

  it('shows the whole batch in the palette chosen for it, and says so', async () => {
    const w = world();
    const surface = w.deps.surface;
    const dark: ComponentBatchDeps = {
      ...w.deps,
      surface: async (opts, signal, lost) => {
        const s = await surface(opts, signal, lost);
        // The frame's page read the palette it was shown in.
        return {
          ...s,
          listen: (cb) =>
            s.listen((origin, data) => {
              const m = data as { type: string; payload: { report?: Record<string, unknown> } };
              if (m.type === 'inspectResult') m.payload.report!.colorScheme = 'dark';
              cb(origin, data);
            })
        };
      }
    };
    const results = await run(both(spec()), dark, { scheme: 'dark' });
    expect(w.windows[0].scheme).toBe('dark');
    expect(results.map((r) => (r.report as { scheme?: string }).scheme)).toEqual(['dark', 'dark']);
  });

  it('takes only the ready of the preview asked for, from its origin', async () => {
    const w = world({ quiet: () => true });
    const surface = w.deps.surface;
    const deps: ComponentBatchDeps = {
      ...w.deps,
      surface: async (opts, signal, lost) => {
        const s = await surface(opts, signal, lost);
        return {
          ...s,
          navigate: async (url) => {
            await s.navigate(url);
            const win = w.windows[w.windows.length - 1];
            const path = new URL(url).pathname;
            setTimeout(() => {
              // An earlier load of the frame, and another origin, say nothing of this one.
              win.say('ready', { path: path.replace(/k\d+/, (k) => 'x'.repeat(k.length)), preview: { mounted: true } });
              win.say('ready', { path, preview: { mounted: true } }, 'http://127.0.0.1:9999');
            }, 0);
          }
        };
      }
    };
    vi.useFakeTimers();
    const done = run([both(spec())[0]], deps);
    await vi.advanceTimersByTimeAsync(PREVIEW_LOAD_MS + 10);
    expect(await done).toEqual([
      { state: 'error', error: 'Timed out loading the component preview.', width: 390, definitionId: 'cmp_card' }
    ]);
  });

  it('says a component that could not be shown, and a preparation that failed', async () => {
    for (const when of ['ready', 'measured'] as const) {
      const unmounted = world({ unmounted: when });
      expect((await run([both(spec())[0]], unmounted.deps))[0]).toMatchObject({
        state: 'error',
        error: 'The component could not be shown.'
      });
    }
    const failing = world({ prepare: async (): Promise<PreparedComponentPreview> => ({ ok: false, message: 'No such component.' }) });
    expect(await run([both(spec())[0]], failing.deps)).toEqual([{ state: 'error', error: 'No such component.', width: 390 }]);
    const throwing = world({ prepare: () => Promise.reject(new Error('disk full')) });
    expect((await run([both(spec())[0]], throwing.deps))[0].error).toBe('The component preview could not be prepared: disk full');
    const stopped = world({ preview: () => null });
    expect((await run([both(spec())[0]], stopped.deps))[0].error).toBe('The preview is not running.');
    expect(stopped.windows).toHaveLength(0);
  });

  it('gives each wait its own deadline, and releases a preview prepared too late', async () => {
    vi.useFakeTimers();
    let late: ((p: PreparedComponentPreview) => void) | null = null;
    const slow = world({ prepare: () => new Promise((resolve) => (late = resolve)) });
    const prep = run([both(spec())[0]], slow.deps);
    await vi.advanceTimersByTimeAsync(PREVIEW_PREPARE_MS + 10);
    expect((await prep)[0].error).toBe('Timed out preparing the component preview.');
    late!({ ok: true, key: 'k9', path: '/__siteorigin/component/k9/', definitionId: 'cmp_card' });
    await vi.advanceTimersByTimeAsync(0);
    expect(slow.released).toEqual(['k9']);

    const quiet = world({ quiet: (w) => w.posted.length > 0 });
    const measuring = run([both(spec())[0]], quiet.deps);
    await vi.advanceTimersByTimeAsync(PREVIEW_MEASURE_MS + 10);
    expect((await measuring)[0].error).toBe('Timed out measuring the component preview.');
    expect(quiet.open()).toBe(0);
  });

  it('starts no step once its budget has passed, ending with the last step started', async () => {
    vi.useFakeTimers();
    const w = world({ quiet: (x) => x.posted.length > 0 });
    const done = run([...both(spec('cmp_a')), ...both(spec('cmp_b'))], w.deps, { budgetMs: 1000 });
    await vi.advanceTimersByTimeAsync(PREVIEW_MEASURE_MS + 10);
    // The first step outlasted the budget: no other started.
    expect(await done).toHaveLength(1);
    expect(w.prepared).toHaveLength(1);
  });

  it('stops at once when called off: the step under way ends with an error, and every window closes', async () => {
    vi.useFakeTimers();
    const w = world({ quiet: () => true });
    const stop = new AbortController();
    const done = run(both(spec()), w.deps, {}, stop.signal);
    await vi.advanceTimersByTimeAsync(10);
    expect(w.open()).toBe(1);
    stop.abort();
    expect(await done).toEqual([{ state: 'error', error: 'The component preview was closed.', width: 390, definitionId: 'cmp_card' }]);
    expect(w.open()).toBe(0);
    expect(w.released).toEqual(['k1']);
  });

  it('starts no step once its project is no longer the one open', async () => {
    let open = true;
    const w = world({
      current: () => open,
      prepare: async (s) => {
        open = false;
        return { ok: true, key: 'k1', path: '/__siteorigin/component/k1/', definitionId: s.definitionId! };
      }
    });
    expect(await run(both(spec()), w.deps)).toHaveLength(1);
    expect(w.open()).toBe(0);
  });

  it('says a frame whose window was lost, and opens another for the next step', async () => {
    const w = world({ quiet: (x) => x.posted.length > 0 && x === w.windows[0] });
    const done = run(both(spec()), w.deps);
    await vi.waitFor(() => expect(w.windows[0]?.posted.length).toBeGreaterThan(0));
    w.windows[0].lost();
    const results = await done;
    expect(results[0]).toMatchObject({ state: 'error', error: 'The component preview could not be shown: its window closed.' });
    // The next step loads its preview again in a new window.
    expect(results[1]).toMatchObject({ state: 'ready', width: 1280 });
    expect(w.windows).toHaveLength(2);
    expect(w.prepared).toHaveLength(2);
    expect(w.open()).toBe(0);
  });

  it('says a window that did not open', async () => {
    const w = world({ surface: () => Promise.reject(new Error('its window did not open')) });
    expect(await run([both(spec())[0]], w.deps)).toEqual([
      { state: 'error', error: 'The component preview could not be shown: its window did not open.', width: 390 }
    ]);
  });

  it('ends a step at once when its window is lost while its preview is prepared, releasing the late key', async () => {
    let late: ((p: PreparedComponentPreview) => void) | null = null;
    const w = world({ prepare: () => new Promise((resolve) => (late = resolve)) });
    const done = run([both(spec())[0]], w.deps);
    await vi.waitFor(() => expect(late).not.toBeNull());
    w.windows[0].lost();
    // Answered at once, not once the preparation's own deadline passes.
    const answer = await Promise.race([done, new Promise((r) => setTimeout(() => r('still waiting'), 1000))]);
    expect(answer).toEqual([{ state: 'error', error: 'The component preview could not be shown: its window closed.', width: 390 }]);
    late!({ ok: true, key: 'k7', path: '/__siteorigin/component/k7/', definitionId: 'cmp_card' });
    await vi.waitFor(() => expect(w.released).toEqual(['k7']));
  });

  it('gives up on a window that cannot be pointed at the preview, or never takes a new width', async () => {
    const lost = world({ broken: 'navigate' });
    expect((await run(both(spec()), lost.deps)).map((r) => r.error)).toEqual([
      'The component preview could not be shown: its window closed.',
      'The component preview could not be shown: its window closed.'
    ]);
    // Each step tried a new window, and none is left open; the files of the preview it could not show are released.
    expect(lost.windows).toHaveLength(2);
    expect(lost.open()).toBe(0);
    expect(lost.released).toEqual(['k1', 'k2']);

    vi.useFakeTimers();
    const stuck = world({ broken: 'resize' });
    const done = run(both(spec()), stuck.deps);
    await vi.advanceTimersByTimeAsync(RESIZE_MS + 10);
    const results = await done;
    expect(results.map((r) => r.state)).toEqual(['ready', 'error']);
    expect(results[1].error).toBe('The component preview could not be shown: its window closed.');
    expect(stuck.open()).toBe(0);
  });

  it('leaves a later step’s window be when an earlier step’s load fails only after it gave up on it', async () => {
    vi.useFakeTimers();
    const w = world();
    const surface = w.deps.surface;
    let first = true;
    const deps: ComponentBatchDeps = {
      ...w.deps,
      surface: async (opts, signal, lost) => {
        const s = await surface(opts, signal, lost);
        return {
          ...s,
          // The first load is never answered, and its command fails long after its step gave up on it.
          // The next load takes a moment, so the failure comes while it is under way.
          navigate: (url) => {
            if (!first) return new Promise((r) => setTimeout(r, 100)).then(() => s.navigate(url));
            first = false;
            return new Promise((_, reject) => setTimeout(() => reject(new Error('gone')), PREVIEW_LOAD_MS + 50));
          }
        };
      }
    };
    const done = run([both(spec('cmp_a'))[0], ...both(spec('cmp_b'))], deps);
    await vi.advanceTimersByTimeAsync(PREVIEW_LOAD_MS + 500);
    const results = await done;
    expect(results.map((r) => r.error ?? r.state)).toEqual(['Timed out loading the component preview.', 'ready', 'ready']);
    expect(w.windows).toHaveLength(1);
  });
});
