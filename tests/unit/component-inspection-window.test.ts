/**
 * The windows of the AI's component inspections (#4297): each frame's window opened through main/hidden-page in the
 * app's own session, held for the batch and gone after it, a window lost on its own told to the batch, reduced motion
 * read once for the whole batch, and every window gone on dispose. Electron, the hidden-page host and the frame's page
 * are stand-ins here (component-inspection-page.test.ts and component-inspection-batch.test.ts have those).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentSurface, ComponentSurfaceOptions } from '../../src/main/component-inspection-page';
import type { ComponentPreviewResult } from '../../src/shared/component-preview';

const defaultSession = { name: 'default' };
vi.mock('electron', () => ({ session: { defaultSession } }));

/** Each window the host opened: its options, and the ways it can end. */
const opened: Array<{
  opts: { session: unknown; width: number; height?: number; signal?: AbortSignal; open?: Set<unknown>; guard?: unknown };
  lose: () => void;
  ended: boolean;
  destroyed: boolean;
}> = [];
let openFails = false;
vi.mock('../../src/main/hidden-page', () => ({
  inHiddenPage: async (
    opts: (typeof opened)[number]['opts'],
    job: (page: unknown, gone: AbortSignal) => Promise<unknown>
  ): Promise<unknown> => {
    if (openFails) return { ok: false, why: 'not-opened', ended: false };
    const gone = new AbortController();
    const entry = { opts, lose: () => gone.abort(), ended: false, destroyed: false };
    const w = { isDestroyed: () => entry.destroyed, destroy: () => void (entry.destroyed = true) };
    opts.open?.add(w);
    opened.push(entry);
    opts.signal?.addEventListener('abort', () => gone.abort(), { once: true });
    try {
      return { ok: true, value: await job({}, gone.signal), lost: false };
    } finally {
      entry.ended = true;
      opts.open?.delete(w);
    }
  }
}));

/** What each frame was opened with. */
const surfaces: ComponentSurfaceOptions[] = [];
vi.mock('../../src/main/component-inspection-page', () => ({
  openComponentSurface: async (_page: unknown, opts: ComponentSurfaceOptions): Promise<ComponentSurface> => {
    surfaces.push(opts);
    const listeners = new Set<(origin: string, data: unknown) => void>();
    const say = (type: string, payload: unknown) =>
      listeners.forEach((l) =>
        l('http://127.0.0.1:5173', { protocolVersion: 1, sessionId: opts.sessionId, navigationId: 'd1.0', revision: 1, type, payload })
      );
    return {
      listen: (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
      navigate: async (url) => void setTimeout(() => say('ready', { path: new URL(url).pathname, preview: { mounted: true } }), 0),
      resize: async () => undefined,
      post: async (m) => {
        const { type, payload } = m as { type: string; payload: { requestId?: string } };
        if (type === 'inspect' && !hangMeasure)
          setTimeout(() => say('inspectResult', { requestId: payload.requestId, report: { preview: { mounted: true } } }), 0);
      }
    };
  }
}));
let hangMeasure = false;

const { createComponentInspector } = await import('../../src/main/component-inspection-window');

function inspector(reduceMotion = () => false) {
  const guard = vi.fn();
  return {
    guard,
    i: createComponentInspector({
      revision: () => 1,
      preview: () => 'http://127.0.0.1:5173',
      prepare: async (spec) => ({ ok: true, key: 'k1', path: '/__siteorigin/component/k1/', definitionId: spec.definitionId ?? 'cmp' }),
      release: () => undefined,
      host: () => 'app://editor/measure.html',
      reduceMotion,
      guard
    })
  };
}
const steps = [
  { spec: { definitionId: 'cmp' }, width: 390 },
  { spec: { definitionId: 'cmp' }, width: 1280 }
];

beforeEach(() => {
  opened.length = 0;
  surfaces.length = 0;
  openFails = false;
  hangMeasure = false;
});

describe('the windows of a component inspection', () => {
  it('opens a frame’s window in the app’s own session, as wide as its widest step, and closes it with the batch', async () => {
    const { i, guard } = inspector();
    const results = await i.run({ steps }, new AbortController().signal, () => true);
    expect(results.map((r) => r.state)).toEqual(['ready', 'ready']);
    expect(opened).toHaveLength(1);
    expect(opened[0].opts).toMatchObject({ session: defaultSession, width: 1280, height: 900, guard });
    expect(surfaces[0]).toMatchObject({ host: 'app://editor/measure.html', width: 390, reduceMotion: false });
    await vi.waitFor(() => expect(opened[0].ended).toBe(true));
    expect(i.windows).toBe(0);
  });

  it('reads reduced motion once for the whole batch, so every frame of it is measured alike', async () => {
    let reduce = true;
    const { i } = inspector(() => reduce);
    const done = i.run(
      {
        steps: [
          { spec: { definitionId: 'a' }, width: 390, frame: 0 },
          { spec: { definitionId: 'b' }, width: 390, frame: 1 }
        ]
      },
      new AbortController().signal,
      () => {
        // Turned off in the editor while the batch runs.
        reduce = false;
        return true;
      }
    );
    await done;
    expect(surfaces.map((s) => s.reduceMotion)).toEqual([true, true]);
  });

  it('tells the batch of a window lost on its own, so its step ends at once', async () => {
    hangMeasure = true;
    const { i } = inspector();
    const done = i.run({ steps: [steps[0]] }, new AbortController().signal, () => true);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    opened[0].lose();
    const answer = (await Promise.race([done, new Promise((r) => setTimeout(() => r('still waiting'), 1000))])) as ComponentPreviewResult[];
    expect(answer).toEqual([
      { state: 'error', error: 'The component preview could not be shown: its window closed.', width: 390, definitionId: 'cmp' }
    ]);
  });

  it('says a window that did not open', async () => {
    openFails = true;
    const { i } = inspector();
    expect(await i.run({ steps: [steps[0]] }, new AbortController().signal, () => true)).toEqual([
      { state: 'error', error: 'The component preview could not be shown: its window did not open.', width: 390 }
    ]);
  });

  it('calls off every batch on dispose, its windows with it', async () => {
    hangMeasure = true;
    const { i } = inspector();
    const done = i.run({ steps }, new AbortController().signal, () => true);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    i.dispose();
    // Destroyed there and then, not once the batch has heard.
    expect(opened[0].destroyed).toBe(true);
    expect((await done).map((r) => r.error)).toEqual(['The component preview was closed.']);
    expect(i.windows).toBe(0);
    await vi.waitFor(() => expect(opened[0].ended).toBe(true));
  });
});
