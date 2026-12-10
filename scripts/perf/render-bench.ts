/**
 * The render benchmark (`npm run perf:render`, scripts/perf/render.ts): the editor's panels (Layers, Inspector, Canvas,
 * Chat, Toolbar and StatusBar) over the real store, each in a React `<Profiler>`, in headless Chromium with no Electron,
 * no Vite server and no network. render-page.ts is bundled once with React's profiling build, then each scenario loads
 * it into a fresh page, mounts the panels on a generated page of 400 nodes, and drives one of the editor's
 * high-frequency actions through the path the editor takes, counting the commits and render time each sample sets off
 * in every panel.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { createStarterState } from '../../src/catalogue/starters';
import { applyOperations } from '../../src/pipeline/apply';
import type { ChatMessage, Conversation, ProjectSnapshot } from '../../src/shared/api';
import type { ThemePack } from '../../src/catalogue/pack';
import type { ElementRef, ProjectState } from '../../src/shared/types';
import { seeded } from './fixtures';
import { layersPage } from './layers-page';
import {
  PANELS,
  RENDER_LABELS,
  RENDER_PAGES,
  RENDER_SCENARIOS,
  REQUIRED,
  type Panel,
  type PanelCounts,
  type RenderMount,
  type RenderPage,
  type RenderSample,
  type RenderScenario
} from './render-types';
import { percentile, table } from './results';

export { PANELS, RENDER_LABELS, RENDER_SCENARIOS, REQUIRED, type Panel, type RenderSample, type RenderScenario };

const ROOT = resolve(import.meta.dirname, '../..');
const SITE = 'https://editor.render.test';
const PREVIEW = 'https://preview.render.test';
const RUN_ID = 'run_bench';
/**
 * Served cross-origin isolated (secure origins, with these headers, the preview's frame included), so the page's clock,
 * which React's profiler reads, reads to a few microseconds rather than the 100 µs an ordinary page gets: a keystroke's
 * render is often less than that.
 */
const ISOLATED = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin'
};
const CONVERSATION_ID = 'c_bench';
/** Earlier turns in the conversation the reply streams into, each a request and its answer. */
const TURNS = 10;

/** A scenario that ran and found a panel not doing its job, or did not finish: the run's result, not a failure to start it. */
export class RenderScenarioError extends Error {}

/** Whether the Chromium the benchmark launches is installed. */
export function chromiumInstalled(): boolean {
  return existsSync(chromium.executablePath());
}

// ---------------------------------------------------------------------------
// the bundle
// ---------------------------------------------------------------------------

export interface RenderBundle {
  script: string;
  css: string;
}

/**
 * render-page.ts with every module it imports and the editor's stylesheets, as one script and one stylesheet, built in
 * memory. React's DOM renderer is its profiling build (`react-dom/profiling`), in production mode: the renderer the app
 * ships, with `<Profiler>` reporting.
 */
export async function bundleRenderPage(): Promise<RenderBundle> {
  const entry = [
    `import ${JSON.stringify(resolve(ROOT, 'src/renderer/src/styles/index.css'))};`,
    `import ${JSON.stringify(resolve(ROOT, 'scripts/perf/render-page.ts'))};`
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    root: ROOT,
    mode: 'production',
    resolve: {
      alias: [
        { find: /^react-dom\/client$/, replacement: 'react-dom/profiling' },
        ...['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => ({
          find: new RegExp(`^@${n}/`),
          replacement: `${resolve(ROOT, 'src', n)}/`
        }))
      ]
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    // Production JSX whatever NODE_ENV the caller runs under (Vitest's is `test`), to match React's production build.
    oxc: { jsx: { runtime: 'automatic', development: false } },
    plugins: [
      {
        name: 'render-bench',
        enforce: 'pre',
        resolveId: (id) => (id === '\0render-entry' ? id : null),
        load: (id) => (id === '\0render-entry' ? entry : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      reportCompressedSize: false,
      rolldownOptions: { input: '\0render-entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const output = (Array.isArray(out) ? out[0] : out).output;
  const chunk = output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The render page did not bundle.');
  const css = output
    .filter((o) => o.type === 'asset' && o.fileName.endsWith('.css'))
    .map((o) => (o.type === 'asset' ? String(o.source) : ''))
    .join('\n');
  return { script: chunk.code, css };
}

// ---------------------------------------------------------------------------
// the project
// ---------------------------------------------------------------------------

export interface RenderFixture {
  snapshot: ProjectSnapshot;
  pageId: string;
  /** The page's nodes. */
  nodes: number;
  refs: ElementRef[];
  conversation: Conversation;
}

const TIME = '2026-12-01T00:00:00.000Z';

/**
 * A new blank project with the `layers` scenario's page of `size` nodes (layers-page.ts) shown, its headings to select,
 * hover and type in, and a conversation whose last reply is still streaming. The theme packs must be loaded.
 */
export function renderFixture(size = 400): RenderFixture {
  const page = layersPage(size);
  // Seeded, so every ID the starter and the page make is the same each run.
  const state: ProjectState = seeded(`siteorigin-perf:render-${size}`, () =>
    applyOperations(createStarterState('blank', 'Render benchmark', false), page.operations as never)
  ).state;
  state.manifest.createdAt = TIME;
  const shown = state.pages[page.pageId];
  if (!shown) throw new Error(`The fixture page ${page.pageId} was not made.`);
  const nodes = Object.keys(shown.nodes).length;
  if (nodes !== size) throw new Error(`The fixture page holds ${nodes} nodes, not ${size}.`);
  const owner = { kind: 'page' as const, id: page.pageId };
  // Headings near the top of the page, in sections Layers shows open: the first section's, and its cards'.
  const headings = page.order.filter((id) => /s0[02]h$|s00c[1-3]h$/.test(id));
  if (headings.length < 4) throw new Error('The fixture page has too few headings to sample.');
  const refs: ElementRef[] = headings.map((nodeId) => ({ owner, instancePath: [], nodeId }));
  const context = { pageId: page.pageId, pageTitle: page.title, selection: null, selectionLabel: null, viewport: 1280, mode: 'ask' };
  const messages: ChatMessage[] = [];
  for (let i = 0; i < TURNS; i++) {
    const summary = `The **answer** to question ${i}.\n\n- One point\n- Another point`;
    messages.push({ id: `m_u${i}`, role: 'user', text: `Question ${i}`, time: TIME, context, runId: `run_${i}` } as ChatMessage);
    messages.push({
      id: `m_a${i}`,
      role: 'assistant',
      text: summary,
      time: TIME,
      runId: `run_${i}`,
      result: { status: 'no-changes', summary, changes: [], validation: [], checks: [], canUndo: false, ask: true }
    } as ChatMessage);
  }
  messages.push({ id: 'm_q', role: 'user', text: 'And the last one?', time: TIME, context, runId: RUN_ID } as ChatMessage);
  messages.push({ id: 'm_live', role: 'assistant', text: '', time: TIME, runId: RUN_ID } as ChatMessage);
  const snapshot = {
    dir: '/project',
    state,
    revision: 1,
    history: { canUndo: false, canRedo: false, entries: [] },
    diagnostics: [],
    runtime: { state: 'ready', url: PREVIEW },
    recoveryNotes: [],
    aiBusy: false,
    assetUsage: {},
    missingAssets: [],
    conflicts: [],
    readOnly: null,
    localState: {},
    workspaceKey: 'w_bench',
    recentExports: []
  } as unknown as ProjectSnapshot;
  return {
    snapshot,
    pageId: page.pageId,
    nodes,
    refs,
    conversation: { id: CONVERSATION_ID, title: 'Bench', createdAt: TIME, messages } as Conversation
  };
}

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------

/** The local model, set up: what the chat shows and what main answers when asked. */
const PROVIDERS = [
  {
    id: 'local',
    label: 'Local model',
    configured: true,
    source: 'stored',
    storage: 'local-file',
    models: [{ id: 'bench-model', label: 'Bench model' }]
  }
];

/**
 * The preload's stand-in. Every call is counted. Each one the panels make is answered as main would answer it: a promise
 * of the listed value, a synchronous call at once, a listener's subscription with its removal, and `project.apply` by
 * the page (render-page.ts). A call with no answer listed still answers nothing, but is noted, and fails the run: a
 * panel that got nothing a real main gives may be measured doing less than it does.
 */
const PRELOAD = `
  window.__perfRenderCalls = {};
  window.__perfRenderUnanswered = [];
  const answers = {
    'ai.providers': ${JSON.stringify(PROVIDERS)},
    'ai.localContext': { server: 'http://127.0.0.1:9/v1', reportedWindow: null },
    'ai.localModels': { ok: true, models: ['bench-model'] },
    'ai.bundledModel': { state: 'unavailable' },
    // The chat asks whether its conversation has branches to compare (#5175): none here.
    'ai.conversations': { active: null, list: [], organization: { sections: [], inbox: [], pinned: [], archived: [] }, revision: 0 },
    // And which of its replies can be forked with their design (#5173): none kept here.
    'ai.forkPoints': { latestMessageId: null, replies: {} },
    'project.previewRouteReady': true,
    'project.draftCopies': { token: 'bench', copies: [] },
    'project.keepDraftCopies': true,
    'project.keptDrafts': []
  };
  // Answered as they are, not as a promise: the preload's synchronous calls.
  const now = { zoomFactor: 1, trace: undefined, pathForFile: '' };
  const own = new Set(['project.apply']);
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.__perfRenderCalls[path] = (window.__perfRenderCalls[path] || 0) + 1;
      if (path === 'on' || path.endsWith('.on')) return () => {};
      if (path in now) return now[path];
      if (own.has(path)) return window.__perfRenderAnswer(path, args);
      if (!(path in answers) && !window.__perfRenderUnanswered.includes(path)) window.__perfRenderUnanswered.push(path);
      return Promise.resolve(structuredClone(answers[path]));
    }
  });
  window.builder = any('');
`;

/**
 * The preview's stand-in, answering the canvas as the preview's bridge does: it says it is ready on the route it was
 * loaded at; it answers each `track` with a `rects` report of a box for each element named, measured for it; and once
 * told of a save (as its server's update tells the bridge), it reports the revision shown two frames on. It also repeats
 * the canvas's `track` to the editor's page, outside the bridge's protocol, so the page knows what was asked.
 */
const PREVIEW_PAGE = `<!doctype html><meta charset="utf-8"><title>Preview</title><body><script>
  const doc = 'd' + Math.random().toString(36).slice(2);
  const navigationId = doc + '.0';
  let revision = 1;
  const send = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId, revision, type, payload }, '*');
  const tell = (m) => parent.postMessage(m, '*');
  // A box for an element, the same each time it is named.
  const boxOf = (desc) => {
    let n = 0;
    for (const c of JSON.stringify(desc)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    return { x: 40, y: 80 + (n % 24) * 40, width: 520, height: 36 };
  };
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d || e.source !== parent) return;
    if (d.perfRender === 'update') {
      revision = Math.max(revision, d.revision);
      requestAnimationFrame(() => requestAnimationFrame(() => send('revisionApplied', { revision: d.revision })));
      return;
    }
    if (d.type !== 'track') return;
    const p = d.payload || {};
    tell({ perfRender: 'track', payload: p });
    send('rects', {
      selected: p.selected ? [boxOf(p.selected)] : [],
      hovered: p.hovered ? [boxOf(p.hovered)] : [],
      revealed: [],
      headers: [],
      selectedDesc: p.selected || null,
      hoveredDesc: p.hovered || null,
      viewport: { width: innerWidth, height: innerHeight, scrollY: 0 }
    });
  });
  send('ready', { path: location.pathname, title: 'Preview' });
</script></body>`;

const editorPage = (css: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Render benchmark</title><style>${css}</style>
<style>html, body { margin: 0; height: 100%; overflow: hidden; } #root { height: 100%; }</style>
<script>${PRELOAD}</script></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;

type InPage = { __perfRender: RenderPage };

/** Fails `work` after `ms` with `fail`'s error, so a page that stops cannot hold the run. */
function deadline<T>(work: Promise<T>, ms: number, fail: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(fail()), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
const late = (what: string) => () => new RenderScenarioError(`${what} took too long`);

/**
 * A fresh page with the panels mounted. A page that never loads the benchmark, or is not cross-origin isolated, means
 * the run cannot go on (a plain Error: exit 2); panels that throw or do not mount are the result (RenderScenarioError).
 * The page's context is closed on any failure.
 */
async function openPage(browser: Browser, bundle: RenderBundle, mount: RenderMount): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const html = editorPage(bundle.css);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', headers: ISOLATED, body: bundle.script });
      if (url.origin === SITE && url.pathname === '/')
        return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: ISOLATED, body: html });
      if (url.origin === PREVIEW) return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: ISOLATED, body: PREVIEW_PAGE });
      // Offline: nothing else is fetched.
      return route.abort();
    });
    await page.goto(`${SITE}/`, { timeout: 10_000 });
    try {
      await page.waitForFunction(() => !!(globalThis as unknown as Partial<InPage>).__perfRender, null, { timeout: 10_000 });
    } catch (e) {
      failOnErrors(errors, 'as it loaded');
      throw new Error(`The benchmark's page never started: ${pageMessage(e)}`);
    }
    if (!(await page.evaluate(() => (globalThis as unknown as { crossOriginIsolated: boolean }).crossOriginIsolated)))
      throw new Error('The page is not cross-origin isolated: its clock would read to 100 µs.');
    try {
      await deadline(
        page.evaluate((m) => (globalThis as unknown as InPage).__perfRender.mount(m as RenderMount), mount as unknown),
        20_000,
        late('Mounting the panels')
      );
    } catch (e) {
      failOnErrors(errors, 'as the panels mounted');
      throw e instanceof RenderScenarioError ? e : new RenderScenarioError(`Mounting the panels: ${pageMessage(e)}`);
    }
    failOnErrors(errors, 'as the panels mounted');
    return { page, errors };
  } catch (e) {
    await context.close().catch(() => undefined);
    throw e;
  }
}

/** What went wrong in the page, as it said it: without Playwright's prefix and call log. */
export function pageMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text
    .split('\n')[0]
    .replace(/^(page\.evaluate|page\.waitForFunction): /, '')
    .replace(/^(Error|TypeError|RangeError): /, '');
}

/** The page's errors so far, as a failure, or nothing. */
function failOnErrors(errors: string[], when: string) {
  if (errors.length) throw new RenderScenarioError(`The page threw ${when}: ${errors.join('; ')}`);
}

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

export interface RenderCase {
  scenario: RenderScenario;
  samples: RenderSample[];
  /** Commits over every counted sample, and per sample at the middle. */
  commits: number;
  commitsMedian: number;
  /** The samples' render time (every commit's `actualDuration`, summed per sample), nearest-rank. */
  p50: number;
  p95: number;
  /** Each panel's renders and time over every counted sample. */
  panels: Record<Panel, PanelCounts>;
  /** The preload calls the panels made in this scenario, its setting up included, by name. */
  calls: Record<string, number>;
  /** The scenario's time, its setting up included, and its page's loading for the first on a page. */
  durationMs: number;
}

export interface RenderRun {
  nodes: number;
  iterations: number;
  warmup: number;
  react: 'profiling';
  cases: RenderCase[];
  /** The scenarios' time, from the browser's launch to its close. */
  durationMs: number;
  /** What came before: bundling the page and loading the theme packs. */
  setupMs: number;
}

export interface RenderBenchOptions {
  bundle: RenderBundle;
  packs: ThemePack[];
  iterations: number;
  /** Samples run first and left out, so the code has run before it is counted. */
  warmup?: number;
  scenarios?: readonly RenderScenario[];
  /** How long bundling and loading the packs took, for the result. */
  setupMs?: number;
  /** The project and conversation, when not renderFixture's. */
  fixture?: RenderFixture;
  progress?: (c: RenderCase) => void;
}

/** Why a sample shows its trigger did not do its job, or that its count is not its own, or null when it did. */
export function sampleProblem(scenario: RenderScenario, sample: RenderSample): string | null {
  if (sample.problem) return sample.problem;
  if (sample.late) return `${sample.late} commit(s) landed after the sample before it closed, counted by neither`;
  if (!sample.commits) return 'nothing was committed';
  const quiet = REQUIRED[scenario].filter((p) => !sample.panels[p]?.renders);
  return quiet.length ? `${quiet.join(' and ')} did not render` : null;
}

/** One scenario's counted samples, summarized. */
export function summarizeCase(scenario: RenderScenario, samples: RenderSample[], calls: Record<string, number> = {}): RenderCase {
  const panels = Object.fromEntries(
    PANELS.map((p) => [
      p,
      { renders: samples.reduce((n, s) => n + s.panels[p].renders, 0), ms: samples.reduce((n, s) => n + s.panels[p].ms, 0) }
    ])
  ) as Record<Panel, PanelCounts>;
  const ms = samples.map((s) => s.ms);
  const commits = samples.map((s) => s.commits);
  return {
    scenario,
    samples,
    commits: commits.reduce((a, b) => a + b, 0),
    commitsMedian: samples.length ? percentile(commits, 50) : 0,
    p50: samples.length ? percentile(ms, 50) : 0,
    p95: samples.length ? percentile(ms, 95) : 0,
    panels,
    calls,
    durationMs: 0
  };
}

/** Runs every scenario, `iterations` counted samples each after `warmup`, a fresh page for each of RENDER_PAGES, in one Chromium. */
export async function runRenderBench(options: RenderBenchOptions): Promise<RenderRun> {
  const started = performance.now();
  const warmup = options.warmup ?? 2;
  const scenarios = options.scenarios ?? RENDER_SCENARIOS;
  const fixture = options.fixture ?? renderFixture();
  const mount: RenderMount = {
    snapshot: fixture.snapshot,
    packs: options.packs,
    pageId: fixture.pageId,
    refs: fixture.refs,
    preview: PREVIEW,
    conversation: fixture.conversation,
    runId: RUN_ID
  };
  // The Chromium chromiumInstalled checks, not the headless shell Playwright would pick on its own.
  const browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  const cases: RenderCase[] = [];
  try {
    for (const group of RENDER_PAGES) {
      const run = group.filter((s) => scenarios.includes(s));
      if (!run.length) continue;
      let begun = performance.now();
      const what = run.map((s) => RENDER_LABELS[s]).join(', ');
      const { page, errors } = await openPage(browser, options.bundle, mount).catch((e: unknown) => {
        if (e instanceof RenderScenarioError) throw new RenderScenarioError(`${what}: ${e.message}`);
        throw e;
      });
      try {
        const inPage = async <T>(label: string, fn: () => Promise<T>, ms = 15_000): Promise<T> => {
          try {
            return await deadline(fn(), ms, late(label));
          } catch (e) {
            failOnErrors(errors, `in ${label}`);
            throw e instanceof RenderScenarioError ? e : new RenderScenarioError(`${label}: ${pageMessage(e)}`);
          }
        };
        for (const scenario of run) {
          const where = RENDER_LABELS[scenario];
          const before = await inPage(`Reading ${where}'s preload calls`, () =>
            page.evaluate(() => (globalThis as unknown as InPage).__perfRender.calls())
          );
          await inPage(`Setting up ${where}`, () =>
            page.evaluate((s) => (globalThis as unknown as InPage).__perfRender.setup(s as RenderScenario), scenario)
          );
          failOnErrors(errors, `setting up ${where}`);
          const samples: RenderSample[] = [];
          for (let i = 0; i < warmup + options.iterations; i++) {
            const sample = await inPage(`${where}, sample ${i + 1}`, () =>
              page.evaluate(([s, n]) => (globalThis as unknown as InPage).__perfRender.sample(s as RenderScenario, n as number), [
                scenario,
                i
              ] as const)
            );
            failOnErrors(errors, `in ${where}, sample ${i + 1}`);
            const problem = sampleProblem(scenario, sample);
            if (problem) throw new RenderScenarioError(`${where}, sample ${i + 1}: ${problem}.`);
            if (i >= warmup) samples.push(sample);
          }
          const after = await inPage(`${where}, after the last sample`, () =>
            page.evaluate(() => (globalThis as unknown as InPage).__perfRender.drain())
          );
          failOnErrors(errors, `after ${where}'s last sample`);
          if (after) throw new RenderScenarioError(`${where}: ${after} commit(s) landed after the last sample closed, counted by none.`);
          const [total, unanswered] = await inPage(`Reading ${where}'s preload calls`, () =>
            page.evaluate(() => {
              const p = (globalThis as unknown as InPage).__perfRender;
              return [p.calls(), p.unanswered()] as const;
            })
          );
          failOnErrors(errors, `in ${where}`);
          if (unanswered.length)
            throw new RenderScenarioError(
              `${where}: the panels called ${unanswered.map((c) => `builder.${c}`).join(', ')}, which the benchmark's preload does not answer (render-bench.ts, PRELOAD).`
            );
          // This scenario's own calls, its setting up included: the page's since it began.
          const calls = Object.fromEntries(
            Object.entries(total)
              .map(([k, n]) => [k, n - (before[k] ?? 0)] as const)
              .filter(([, n]) => n > 0)
          );
          const c = { ...summarizeCase(scenario, samples, calls), durationMs: Math.round(performance.now() - begun) };
          begun = performance.now();
          cases.push(c);
          options.progress?.(c);
        }
      } finally {
        // Bounded: a page whose renderer is stuck is closed with its context all the same.
        await deadline(
          page.evaluate(() => (globalThis as unknown as InPage).__perfRender.unmount()),
          2_000,
          late('Unmounting')
        ).catch(() => undefined);
        await page.context().close();
      }
    }
  } finally {
    await browser.close();
  }
  return {
    nodes: fixture.nodes,
    iterations: options.iterations,
    warmup,
    react: 'profiling',
    cases,
    durationMs: Math.round(performance.now() - started),
    setupMs: Math.round(options.setupMs ?? 0)
  };
}

// ---------------------------------------------------------------------------
// the table
// ---------------------------------------------------------------------------

const ms = (n: number) => (n < 1 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toFixed(1));
const count = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The run as terminal tables: each scenario's commits and render time, then each panel's part in it. */
export function renderTable(run: RenderRun): string {
  const head = ['scenario', 'samples', 'commits', 'commits/sample', 'p50 ms', 'p95 ms'];
  const rows = run.cases.map((c) => [
    RENDER_LABELS[c.scenario],
    String(c.samples.length),
    String(c.commits),
    count(c.commitsMedian),
    ms(c.p50),
    ms(c.p95)
  ]);
  const panelHead = ['scenario', ...PANELS];
  const panelRows = run.cases.map((c) => [
    RENDER_LABELS[c.scenario],
    ...PANELS.map((p) => (c.panels[p].renders ? `${c.panels[p].renders} in ${ms(c.panels[p].ms)} ms` : '0'))
  ]);
  return [
    `Editor panels on a page of ${run.nodes} nodes, ${run.iterations} sample(s) per scenario after ${run.warmup} warm-up, React's`,
    `production profiling build: scenarios ${(run.durationMs / 1000).toFixed(1)} s, after ${(run.setupMs / 1000).toFixed(1)} s bundling and loading themes`,
    table(head, rows),
    '',
    'Renders per panel over every counted sample, and their time',
    table(panelHead, panelRows),
    '',
    'Each sample is one trigger and what it set off, until nothing renders. commits: React commits that reached any panel; p50 and',
    'p95 ms: the samples’ render time (React’s actualDuration over their commits); per panel: how many commits re-rendered it, and the time.'
  ].join('\n');
}
