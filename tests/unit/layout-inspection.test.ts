/**
 * The AI's layout check of a page as the main process runs it (#4279): loaded once the preview has published what it
 * is measured at, stamped with the revision it served, loaded again when it looked behind the project, and called off
 * at its deadline. Each load is a stand-in here (layout-inspection-page.test.ts has the real one).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import {
  INSPECT_DEADLINE_MS,
  NOT_CAUGHT_UP,
  RETRY_MS,
  STOPPED_ERROR,
  inspectLayoutPage,
  measureWhenPublished,
  type LayoutDeps,
  type LayoutLoad
} from '../../src/main/layout-inspection';

const state = createStarterState('business', 'Test', false);
const home = state.site.homePageId;
const sections = state.pages[home].rootIds.map((id) => `page:${home}|${id}`);

/** A check whose loads answer `reports` in turn, kept with what each was asked. */
function deps(reports: unknown[], extra: Partial<LayoutDeps> = {}) {
  const loads: LayoutLoad[] = [];
  const pauses: number[] = [];
  const d: LayoutDeps = {
    state: () => state,
    preview: () => 'http://127.0.0.1:5173',
    scheme: (requested) => (requested === 'dark' || requested === 'light' ? requested : undefined),
    // Each load made once it may start, as the inspector makes it once it has a window.
    load: async (_attempt, prepare) => {
      const l = prepare();
      if ('answer' in l) return l.answer;
      loads.push(l);
      return structuredClone(reports.shift());
    },
    pause: async (ms) => void pauses.push(ms),
    ...extra
  };
  return { d, loads, pauses };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a layout check of a page', () => {
  it('asks the hidden frame for markup only with explicit targets and opt-in', async () => {
    const { d, loads } = deps([{ sections }, { sections }]);
    const req = { requestId: 'fields', pageId: home, width: 1280, markup: true };
    const ref = { owner: { kind: 'page' as const, id: home }, nodeId: state.pages[home].rootIds[0], instancePath: [] };
    await inspectLayoutPage({ ...req, targets: [ref] }, d);
    await inspectLayoutPage(req, d);
    expect(loads[0].command()).toMatchObject({ markup: true, targets: [{ node: ref.nodeId }] });
    expect(loads[1].command()).not.toHaveProperty('markup');
  });

  it('measures the page once at its address on the preview, and keeps only the evidence for the AI', async () => {
    const { d, loads, pauses } = deps([
      { viewportWidth: 390, issues: [], sections, images: { failed: 0, sources: [] }, settled: { images: 1 }, pictures: {} }
    ]);
    const report = await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390 }, d);
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ url: `http://127.0.0.1:5173${state.pages[home].route}`, width: 390, requestId: 'r1', attempt: 1 });
    expect(loads[0].command()).toEqual({
      requestId: 'r1',
      ctx: `page:${home}`,
      rootIds: state.pages[home].rootIds,
      animations: true
    });
    expect(pauses).toEqual([]);
    // The section and image address lists, and the timing, are only for the checks.
    expect(report).toEqual({ viewportWidth: 390, issues: [], images: { failed: 0 } });
  });

  it('measures a variation’s draft at the page of its own it was prepared at, against the draft’s site (#5176)', async () => {
    // The draft's site: its page holds a section the open project's doesn't, which the check expects to find.
    const draft = structuredClone(state);
    const { d, loads } = deps([{ viewportWidth: 390, issues: [], sections, images: { failed: 0, sources: [] } }], {
      state: () => draft,
      pageUrl: (route) => (route === draft.pages[home].route ? 'http://127.0.0.1:5173/__component/k1/' : null)
    });
    const report = await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390 }, d);
    expect(loads).toHaveLength(1);
    expect(loads[0].url).toBe('http://127.0.0.1:5173/__component/k1/');
    expect(report).toEqual({ viewportWidth: 390, issues: [], images: { failed: 0 } });
    // A page with nowhere to be loaded now is not measured at the preview's own route instead.
    const none = deps([], { state: () => draft, pageUrl: () => null });
    expect(await inspectLayoutPage({ requestId: 'r2', pageId: home, width: 390 }, none.d)).toEqual({
      error: 'The preview is not running.'
    });
    expect(none.loads).toHaveLength(0);
  });

  it('loads a page that looked behind once more, in the palette the first load showed', async () => {
    const { d, loads, pauses } = deps([
      { viewportWidth: 390, issues: [], sections: [], scheme: 'dark' },
      { viewportWidth: 390, issues: [], sections, scheme: 'dark' }
    ]);
    const report = await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390 }, d);
    expect(pauses).toEqual([RETRY_MS]);
    expect(loads.map((l) => [l.attempt, l.scheme])).toEqual([
      [1, undefined],
      [2, 'dark']
    ]);
    expect(report).toEqual({ viewportWidth: 390, issues: [], scheme: 'dark' });
  });

  it('does not report an empty draft as clean when both loads actually showed a collection index', async () => {
    const s = structuredClone(state);
    s.pages.pg_draft = { ...s.pages[home], id: 'pg_draft', draft: true, route: '/studies/', rootIds: [], nodes: {} };
    s.site.pageOrder.push('pg_draft');
    const wrong = { path: '/studies/', archive: true, issues: [], sections: [] };
    const { d, loads } = deps([wrong, wrong], { state: () => s });
    expect(await inspectLayoutPage({ requestId: 'r1', pageId: 'pg_draft', width: 390 }, d)).toEqual({ error: NOT_CAUGHT_UP });
    expect(loads).toHaveLength(2);
  });

  it('says the preview has not caught up when the second load still misses every section', async () => {
    const { d } = deps([
      { issues: [], sections: [] },
      { issues: [], sections: [] }
    ]);
    expect(await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390 }, d)).toEqual({ error: NOT_CAUGHT_UP });
  });

  it('keeps the first answer when only an element asked for was missing and the second load failed', async () => {
    const first = { issues: [], sections, targets: [{ elements: [] }] };
    const { d, loads } = deps([first, { error: 'Timed out loading the page.' }]);
    const ref = { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: state.pages[home].rootIds[0] };
    expect(await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390, targets: [ref] }, d)).toEqual({
      issues: [],
      targets: [{ elements: [] }]
    });
    // It was looked at again: an element that rendered nowhere may be one the server had not shown yet.
    expect(loads.map((l) => l.attempt)).toEqual([1, 2]);
    // The element, as the bridge finds it on the page.
    expect(loads[1].command().targets).toEqual([expect.objectContaining({ ctx: `page:${home}`, node: ref.nodeId })]);
  });

  it('makes each load against the preview and project as they are once it may start', async () => {
    let preview = 'http://127.0.0.1:5173';
    const loads: LayoutLoad[] = [];
    let start: () => void = () => undefined;
    const report = inspectLayoutPage(
      { requestId: 'r1', pageId: home, width: 390 },
      {
        state: () => state,
        preview: () => preview,
        scheme: () => undefined,
        load: async (_attempt, prepare) => {
          // Waiting for a window while the preview restarts on another port.
          await new Promise<void>((r) => (start = r));
          const l = prepare();
          if ('answer' in l) return l.answer;
          loads.push(l);
          return { issues: [], sections };
        },
        pause: async () => undefined
      }
    );
    await new Promise((r) => setTimeout(r, 0));
    preview = 'http://127.0.0.1:6000';
    start();
    expect(await report).toEqual({ issues: [] });
    expect(loads[0].url).toBe(`http://127.0.0.1:6000${state.pages[home].route}`);
  });

  it('answers without loading anything when the preview is not running or the page is not there', async () => {
    const stopped = deps([], { preview: () => null });
    expect(await inspectLayoutPage({ requestId: 'r1', pageId: home, width: 390 }, stopped.d)).toEqual({
      error: 'The preview is not running.'
    });
    const missing = deps([]);
    expect(await inspectLayoutPage({ requestId: 'r1', pageId: 'pg_none', width: 390 }, missing.d)).toEqual({
      error: 'There is no such page on the site.'
    });
    expect(stopped.loads.length + missing.loads.length).toBe(0);
  });
});

describe('a layout check waits for the preview to publish', () => {
  /** A measurement that loads the page once admitted (as the inspector does once a window is free), answering `report`. */
  const measuring =
    (report: unknown, loaded: string[] = []) =>
    async (_signal: AbortSignal, admitted: () => Promise<unknown>) => {
      const instead = await admitted();
      if (instead !== undefined) return instead;
      loaded.push('load');
      return report;
    };

  it('stamps a report with the revision the preview served as the page was loaded, and never an error', async () => {
    expect(await measureWhenPublished(async () => ({ previewRevision: 7, caughtUp: true }), measuring({ issues: [] }))).toEqual({
      issues: [],
      previewRevision: 7
    });
    expect(
      await measureWhenPublished(async () => ({ previewRevision: 7, caughtUp: true }), measuring({ error: 'Timed out loading the page.' }))
    ).toEqual({ error: 'Timed out loading the page.' });
    // No preview revision to say.
    expect(await measureWhenPublished(async () => ({ previewRevision: null, caughtUp: true }), measuring({ issues: [] }))).toEqual({
      issues: []
    });
    // A check answered before it loaded anything (no preview, no such page, called off) says no revision.
    expect(
      await measureWhenPublished(
        async () => ({ previewRevision: 7, caughtUp: true }),
        async () => ({ issues: [] })
      )
    ).toEqual({
      issues: []
    });
  });

  it('reads the revision when the page is loaded, not when the check was asked for', async () => {
    let revision = 7;
    let admit: () => void = () => undefined;
    const answer = measureWhenPublished(
      async () => ({ previewRevision: revision, caughtUp: true }),
      async (signal, admitted) => {
        // Waiting for a window while the project moves on.
        await new Promise<void>((r) => (admit = r));
        return measuring({ issues: [] })(signal, admitted);
      }
    );
    await new Promise((r) => setTimeout(r, 0));
    revision = 8;
    admit();
    expect(await answer).toEqual({ issues: [], previewRevision: 8 });
  });

  it('measures nothing before the change it is about has reached the preview', async () => {
    const loaded: string[] = [];
    const published = vi.fn(async () => ({ previewRevision: 6, caughtUp: false }));
    expect(await measureWhenPublished(published, measuring({ issues: [] }, loaded))).toEqual({ error: NOT_CAUGHT_UP });
    expect(loaded).toEqual([]);
    expect(published).toHaveBeenCalledTimes(1);
  });

  it('calls the check off at its deadline, its window with it, and throws', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null = null;
    const answer = measureWhenPublished(
      async () => ({ previewRevision: 7, caughtUp: true }),
      (s) => ((signal = s), new Promise(() => undefined))
    );
    const failed = expect(answer).rejects.toThrow('The preview did not respond in time.');
    // As long as the editor gave it: two loads of 20 s and the pause between them.
    expect([INSPECT_DEADLINE_MS, RETRY_MS]).toEqual([50000, 1500]);
    await vi.advanceTimersByTimeAsync(INSPECT_DEADLINE_MS - 1);
    expect(signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(signal!.aborted).toBe(true);
  });

  it('calls the check off when its asker does, its window with it, and throws (#5307)', async () => {
    const cancel = new AbortController();
    let signal: AbortSignal | null = null;
    const answer = measureWhenPublished(
      async () => ({ previewRevision: 7, caughtUp: true }),
      (s) => ((signal = s), new Promise(() => undefined)),
      INSPECT_DEADLINE_MS,
      cancel.signal
    );
    const failed = expect(answer).rejects.toThrow(STOPPED_ERROR);
    await new Promise((r) => setTimeout(r, 0));
    expect(signal!.aborted).toBe(false);
    cancel.abort();
    await failed;
    expect(signal!.aborted).toBe(true);
    // Called off before it was asked for, nothing is measured at all.
    const measure = vi.fn(async () => ({ issues: [] }));
    await expect(
      measureWhenPublished(async () => ({ previewRevision: 7, caughtUp: true }), measure, INSPECT_DEADLINE_MS, cancel.signal)
    ).rejects.toThrow(STOPPED_ERROR);
    expect(measure).not.toHaveBeenCalled();
    // A check that answered keeps its answer, whatever its asker does after.
    const later = new AbortController();
    const done = await measureWhenPublished(
      async () => ({ previewRevision: 7, caughtUp: true }),
      measuring({ issues: [] }),
      INSPECT_DEADLINE_MS,
      later.signal
    );
    later.abort();
    expect(done).toEqual({ issues: [], previewRevision: 7 });
  });

  it('throws when the request could not be made, whatever the measurement made of it', async () => {
    await expect(measureWhenPublished(() => Promise.reject(new Error('No project is open.')), measuring({}))).rejects.toThrow(
      'No project is open.'
    );
    // The page's load turns its failure into an answer of its own (its window had to be put away): still thrown.
    await expect(
      measureWhenPublished(
        () => Promise.reject(new Error('No project is open.')),
        async (_signal, admitted) => admitted().catch(() => ({ error: 'The page could not be measured: No project is open.' }))
      )
    ).rejects.toThrow('No project is open.');
  });
});
