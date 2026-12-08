/**
 * The render benchmark (`npm run perf:render`, scripts/perf/render-bench.ts): its fixture, its checks that each sample
 * did its job, its summary and table, and one short run of every scenario against the real panels and store in headless
 * Chromium, so a benchmark that silently measures nothing fails here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
// The page's source, imported (not read) so that a change to it alone selects this test through Vitest's own graph.
import pageSource from '../../scripts/perf/render-page.ts?raw';
import { listThemes } from '@catalogue/index';
import {
  bundleRenderPage,
  chromiumInstalled,
  pageMessage,
  type RenderBundle,
  PANELS,
  RENDER_SCENARIOS,
  RenderScenarioError,
  renderFixture,
  renderTable,
  REQUIRED,
  runRenderBench,
  sampleProblem,
  summarizeCase,
  type Panel,
  type RenderRun,
  type RenderSample
} from '../../scripts/perf/render-bench';

/**
 * The renderer modules the benchmark's page bundles (render-page.ts, and the stylesheet render-bench.ts adds), named here
 * so that a change to any of them, or to what they import, selects this test (scripts/renderer-tests.mjs): the page is
 * bundled by path, which Vitest's import graph cannot follow.
 */
const BUNDLED = [
  'src/renderer/src/panels/Canvas',
  'src/renderer/src/panels/Chat',
  'src/renderer/src/panels/Inspector',
  'src/renderer/src/panels/LayersPanel',
  'src/renderer/src/panels/StatusBar',
  'src/renderer/src/panels/Toolbar',
  'src/renderer/src/store',
  'src/renderer/src/styles/index.css'
];

const sample = (
  commits: number,
  ms: number,
  rendered: Partial<Record<Panel, number>> = {},
  problem: string | null = null
): RenderSample => ({
  problem,
  late: 0,
  commits,
  ms,
  panels: Object.fromEntries(PANELS.map((p) => [p, { renders: rendered[p] ?? 0, ms: (rendered[p] ?? 0) * 0.5 }])) as RenderSample['panels']
});

describe('the render benchmark’s page', () => {
  it('imports only the renderer modules named here', () => {
    const bench = readFileSync(resolve('scripts/perf/render-bench.ts'), 'utf8');
    // Every module specifier the page names: static, side-effect and dynamic imports, either quote.
    const specifiers = [...pageSource.matchAll(/(?:from|import)\s*\(?\s*(['"])([^'"]+)\1/g)].map((m) => m[2]);
    const imported = specifiers.filter((s) => s.includes('renderer/')).map((s) => s.replace(/^(\.\.\/)+/, ''));
    expect(specifiers).toContain('react-dom/client');
    expect(imported.length).toBeGreaterThan(0);
    expect(bench).toContain("'src/renderer/src/styles/index.css'");
    expect([...new Set([...imported, 'src/renderer/src/styles/index.css'])].sort()).toEqual([...BUNDLED].sort());
  });
});

describe('the render benchmark’s fixture', () => {
  it('shows a page of 400 nodes, with headings to sample and a reply still streaming', () => {
    const f = renderFixture();
    expect(f.nodes).toBe(400);
    expect(Object.keys(f.snapshot.state.pages[f.pageId].nodes)).toHaveLength(400);
    expect(f.refs.length).toBeGreaterThanOrEqual(4);
    expect(new Set(f.refs.map((r) => r.nodeId)).size).toBe(f.refs.length);
    for (const r of f.refs) {
      expect(r.owner).toEqual({ kind: 'page', id: f.pageId });
      expect(f.snapshot.state.pages[f.pageId].nodes[r.nodeId]).toBeDefined();
    }
    const live = f.conversation.messages.at(-1)!;
    expect(live).toMatchObject({ role: 'assistant', text: '' });
    expect(live.runId).toBeTruthy();
  });

  it('is the same project every time, whenever it is made', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      const a = JSON.stringify(renderFixture());
      vi.setSystemTime(new Date('2031-06-15T12:34:56Z'));
      expect(JSON.stringify(renderFixture())).toBe(a);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the render benchmark’s checks, summary and table', () => {
  it('fails a sample that threw, came after work no sample counted, committed nothing, or left a panel unrendered', () => {
    expect(sampleProblem('stream', sample(2, 1, { chat: 2 }, 'it threw: boom'))).toBe('it threw: boom');
    expect(sampleProblem('stream', { ...sample(2, 1, { chat: 2 }), late: 3 })).toBe(
      '3 commit(s) landed after the sample before it closed, counted by neither'
    );
    expect(sampleProblem('stream', { ...sample(2, 1, { chat: 2 }), late: 1 })).toMatch(/^1 commit/);
    expect(sampleProblem('select', { ...sample(2, 1, { inspector: 1, layers: 1 }), late: 2 })).toMatch(/^2 commit/);
    expect(sampleProblem('stream', sample(0, 0))).toBe('nothing was committed');
    expect(sampleProblem('stream', sample(1, 1, { canvas: 1 }))).toBe('chat did not render');
    expect(sampleProblem('select', sample(2, 1, { status: 2 }))).toBe('inspector and layers did not render');
    expect(sampleProblem('select', sample(2, 1, { inspector: 1, layers: 1 }))).toBeNull();
    // Every scenario names at least one panel it must reach.
    for (const s of RENDER_SCENARIOS) expect(REQUIRED[s].length).toBeGreaterThan(0);
  });

  it('totals the commits and each panel’s renders, and takes nearest-rank percentiles of the samples’ time', () => {
    const samples = [
      sample(1, 4, { chat: 1 }),
      sample(3, 1, { chat: 2, toolbar: 1 }),
      sample(2, 2, { chat: 1 }),
      sample(2, 10, { chat: 1 })
    ];
    const c = summarizeCase('stream', samples, { 'ai.providers': 1 });
    expect(c.commits).toBe(8);
    expect(c.commitsMedian).toBe(2);
    expect(c.p50).toBe(2);
    expect(c.p95).toBe(10);
    expect(c.panels.chat).toEqual({ renders: 5, ms: 2.5 });
    expect(c.panels.toolbar).toEqual({ renders: 1, ms: 0.5 });
    expect(c.panels.layers).toEqual({ renders: 0, ms: 0 });
    expect(c.calls).toEqual({ 'ai.providers': 1 });
  });

  it('reports what the page said, without Playwright’s prefix and call log', () => {
    const e = new Error('page.evaluate: Error: The chat shows no reply streaming.\n    at eval (eval at evaluate)\nCall log:\n  - …');
    expect(pageMessage(e)).toBe('The chat shows no reply streaming.');
    expect(pageMessage(new Error('page.evaluate: TypeError: x is undefined'))).toBe('x is undefined');
    expect(pageMessage('plain')).toBe('plain');
  });

  it('takes the nearest-rank p50 and p95, not a neighbour or the extremes', () => {
    // 31 distinct times, shuffled: the 16th smallest is the p50, the 30th the p95 (the 31st is the maximum).
    const times = Array.from({ length: 31 }, (_, i) => ((i * 17) % 31) + 1);
    const c = summarizeCase(
      'stream',
      times.map((t) => sample(1, t, { chat: 1 }))
    );
    expect(c.p50).toBe(16);
    expect(c.p95).toBe(30);
  });

  it('lays out a stable table: every scenario run, and every panel in a fixed order', () => {
    const run: RenderRun = {
      nodes: 400,
      iterations: 2,
      warmup: 1,
      react: 'profiling',
      cases: [summarizeCase('keystroke', [sample(1, 0.04, { inspector: 1 })]), summarizeCase('stream', [sample(2, 0.5, { chat: 2 })])],
      durationMs: 9000,
      setupMs: 800
    };
    const out = renderTable(run);
    expect(out).toContain('page of 400 nodes');
    expect(out).toContain('scenarios 9.0 s, after 0.8 s bundling');
    expect(out).toMatch(/content keystroke\s+1\s+1\s+1\s+0\.040\s+0\.040/);
    expect(out).toContain('AI streaming chunk');
    // Rows in the order the scenarios ran, in both tables.
    const [summary, perPanel] = out.split('Renders per panel');
    for (const part of [summary, perPanel]) expect(part.indexOf('content keystroke')).toBeLessThan(part.indexOf('AI streaming chunk'));
    expect(out).toMatch(/scenario\s+layers\s+inspector\s+canvas\s+chat\s+toolbar\s+status/);
    expect(out).toMatch(/AI streaming chunk\s+0\s+0\s+0\s+2 in 1\.00 ms\s+0\s+0/);
  });
});

describe.skipIf(!chromiumInstalled())('the render benchmark in Chromium', { timeout: 120_000 }, () => {
  let bundle: RenderBundle;
  beforeAll(async () => {
    bundle = await bundleRenderPage();
  }, 60_000);

  it('runs every scenario on the real panels and store, each sample re-rendering the panels that show it', async () => {
    const run = await runRenderBench({ bundle, packs: listThemes(), iterations: 2, warmup: 1 });
    expect(run.nodes).toBe(400);
    expect(run.cases.map((c) => c.scenario)).toEqual([...RENDER_SCENARIOS]);
    for (const c of run.cases) {
      // The warm-up is left out.
      expect(c.samples).toHaveLength(2);
      for (const s of c.samples) {
        expect(s.problem).toBeNull();
        expect(s.late).toBe(0);
        expect(s.commits).toBeGreaterThan(0);
        expect(Number.isFinite(s.ms)).toBe(true);
        for (const p of REQUIRED[c.scenario]) expect(s.panels[p].renders, `${c.scenario}: ${p}`).toBeGreaterThan(0);
      }
    }
    // React's profiler measured the renders: a benchmark reading a build without it would report no time at all.
    expect(run.cases.some((c) => c.p95 > 0)).toBe(true);
    const by = Object.fromEntries(run.cases.map((c) => [c.scenario, c]));
    // Leaving the field saved the project through `project.apply`: once a sample, warm-up included, and once as the save
    // scenario set up, for the draft the keystroke samples left in the field on their shared page.
    expect(by.save.calls['project.apply']).toBe(4);
    expect(by.keystroke.calls['project.apply']).toBeUndefined();
  });

  it('fails the run when a scenario cannot do its job', async () => {
    const fixture = renderFixture();
    // A conversation with no reply streaming: the stream scenario has nothing to stream into.
    fixture.conversation = { ...fixture.conversation, messages: fixture.conversation.messages.slice(0, -1) };
    const run = runRenderBench({ bundle, packs: listThemes(), iterations: 1, warmup: 0, scenarios: ['stream'], fixture });
    await expect(run).rejects.toBeInstanceOf(RenderScenarioError);
    await expect(run).rejects.toThrow(/^Setting up AI streaming chunk: The chat shows no reply streaming\.$/);
  });
});
