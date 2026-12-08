/**
 * The preview bridge benchmark (`npm run perf:bridge`, scripts/perf/bridge.ts): the bridge the preview server serves
 * (src/runtime/bridge.client.js, bundled), loaded into a generated page of placements in headless Chromium, with no
 * Electron, no Vite and no network. A probe the page runs first (bridge-probe.js) counts the bridge's element lookups,
 * its whole-page walks for the editor's marks, its computed-style reads and the time it spends, while each scenario
 * drives it as the editor and the person do; the host page around it counts what the bridge tells the editor.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { table } from './results';

/** The scenarios, in the order they run on each page. */
export const SCENARIOS = ['hover', 'select', 'scroll', 'mutation', 'style'] as const;
export type Scenario = (typeof SCENARIOS)[number];

/** What each scenario does, for the table and the JSON. */
export const SCENARIO_LABELS: Record<Scenario, string> = {
  hover: 'pointer hover',
  select: 'selection rect refresh',
  scroll: 'scroll tick',
  mutation: 'unmarked attribute mutation',
  style: 'style-preview update'
};

/** The listeners' events each sample's trigger must reach: none for a mutation, which no listener hears. */
const HANDLERS: Record<Scenario, number> = { hover: 2, select: 1, scroll: 1, mutation: 0, style: 1 };

/** One sample's counts: the bridge's work from its trigger through the two frames after it. */
export interface BridgeCounts {
  /** Time in the trigger's listeners (for a mutation, the attribute's change through its microtask checkpoint). */
  syncMs: number;
  /** Time in animation-frame callbacks the bridge ran in the sample. */
  frameMs: number;
  frames: number;
  querySelectorAll: number;
  querySelector: number;
  /** Lookups from the document, its root or its body for a selector naming a `data-so-*` attribute. */
  markedWalks: number;
  getComputedStyle: number;
  /** Messages the bridge posted to the editor, and their size as JSON. */
  messages: number;
  messageBytes: number;
}
export const METRICS: (keyof BridgeCounts)[] = [
  'syncMs',
  'frameMs',
  'frames',
  'querySelectorAll',
  'querySelector',
  'markedWalks',
  'getComputedStyle',
  'messages',
  'messageBytes'
];

export interface BridgeCase {
  nodes: number;
  scenario: Scenario;
  samples: BridgeCounts[];
  /** The median of each count over the samples. */
  median: BridgeCounts;
  /** The messages' types, over every sample. */
  messageTypes: Record<string, number>;
}

export interface BridgeRun {
  sizes: number[];
  iterations: number;
  warmup: number;
  cases: BridgeCase[];
  durationMs: number;
}

const HOST = 'https://host.perf.test';
const SITE = 'https://bridge.perf.test';
/**
 * Served cross-origin isolated (a secure origin, with these headers), so the page's clock reads to a few microseconds
 * rather than the 100 µs an ordinary page gets: a listener's time is often less than that.
 */
const ISOLATED = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin'
};
const SESSION = 'so-perf-bridge';

/** The probe the page runs before the bridge: its counters and scenarios. */
export const PROBE = readFileSync(resolve(import.meta.dirname, 'bridge-probe.js'), 'utf8');

/**
 * A page of `nodes` placements, every one an element the editor marks (`data-so-node`): sections of up to ten, each a
 * section placement holding card placements, each card holding a heading and text the editor does not mark. The first
 * cards are the ones the scenarios act on (`perf-a`, `perf-b`, and `perf-c`, whose text the mutation changes).
 */
export function bridgePage(nodes: number, bridgeSrc = '/bridge.js'): string {
  if (!Number.isInteger(nodes) || nodes < 4) throw new Error(`A page needs at least 4 placements, not ${nodes}.`);
  const named = ['perf-a', 'perf-b', 'perf-c'];
  const out: string[] = [];
  let made = 0;
  let card = 0;
  for (let s = 0; made < nodes; s++) {
    made++;
    const cards: string[] = [];
    for (let i = 0; i < 9 && made < nodes; i++, made++, card++) {
      const id = named[card] ?? `card-${card}`;
      const cls = card === 0 ? ' so-perf-a' : '';
      cards.push(
        `<div class="card${cls}" data-so-ctx="page:perf" data-so-node="${id}"><h3>Card ${card + 1}</h3><p>Text of card ${card + 1}, which the editor does not mark.</p></div>`
      );
    }
    out.push(`<section class="band" data-so-ctx="page:perf" data-so-node="section-${s}">${cards.join('')}</section>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bridge benchmark, ${nodes} placements</title>
<style>
html { scroll-behavior: auto; }
body { margin: 0; font: 16px/1.4 system-ui, sans-serif; }
.band { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; padding: 24px; }
.card { padding: 16px; border: 1px solid #ccc; border-radius: 6px; height: 120px; box-sizing: border-box; overflow: hidden; }
.card h3 { margin: 0 0 8px; font-size: 18px; }
.card p { margin: 0; }
</style>
<script>${PROBE}</script>
</head><body>
${out.join('\n')}
<script type="module" src="${bridgeSrc}"></script>
</body></html>`;
}

/** The middle value: the mean of the two middle ones for an even count. */
export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianCounts(samples: BridgeCounts[]): BridgeCounts {
  return Object.fromEntries(METRICS.map((k) => [k, median(samples.map((s) => s[k]))])) as unknown as BridgeCounts;
}

interface SeenMessage {
  type?: string;
  payload?: Record<string, unknown>;
  bytes?: number;
  perfBridge?: 'start' | 'end';
  id?: number;
}

interface ProbeSample {
  id: number;
  counts: Omit<BridgeCounts, 'messages' | 'messageBytes'> & { handlers: number; handlerMs: number };
  result: Record<string, unknown>;
  ok: boolean;
  unclosed: number;
  expect: { hover?: string; rectsHovered?: string; rectsSelected?: string; rectsScrollY?: number; attribute?: boolean };
}

/** Why a sample shows the bridge did not do its job, or null when it did. */
export function sampleProblem(scenario: Scenario, sample: ProbeSample, messages: SeenMessage[]): string | null {
  if (!sample.ok) return 'the check after the trigger failed';
  if (sample.unclosed) return `${sample.unclosed} event(s) never left the page's listeners`;
  if (sample.counts.handlers < HANDLERS[scenario])
    return `the trigger reached the listeners ${sample.counts.handlers} time(s), not ${HANDLERS[scenario]}`;
  const rects = messages.filter((m) => m.type === 'rects').map((m) => m.payload ?? {});
  const node = (d: unknown) => (d && typeof d === 'object' ? (d as { node?: unknown }).node : undefined);
  const e = sample.expect;
  if (e.hover !== undefined) {
    const hover = messages.find((m) => m.type === 'hover');
    const chain = hover?.payload?.chain as unknown[] | undefined;
    if (!chain?.length || node(chain[0]) !== e.hover) return `no hover reported for ${e.hover}`;
  }
  if (e.rectsHovered !== undefined && !rects.some((r) => node(r.hoveredDesc) === e.rectsHovered && (r.hovered as unknown[])?.length))
    return `no outline reported for the hover on ${e.rectsHovered}`;
  if (
    e.rectsSelected !== undefined &&
    !rects.some((r) => node(r.selectedDesc) === e.rectsSelected && (r.selected as unknown[])?.length && r.spacing)
  )
    return `no outline and spacing reported for the selection of ${e.rectsSelected}`;
  if (e.rectsScrollY !== undefined && !rects.some((r) => (r.viewport as { scrollY?: number })?.scrollY === e.rectsScrollY))
    return `no outline reported at scroll ${e.rectsScrollY}`;
  if (e.attribute === false) return 'the attribute did not change';
  return null;
}

export interface BridgeBenchOptions {
  /** The bundled bridge, as the preview server serves it. */
  bridge: string;
  sizes: number[];
  iterations: number;
  /** Samples run first and left out, so the bridge's code has been run before it is counted. */
  warmup?: number;
  scenarios?: readonly Scenario[];
  /** Said as each case finishes. */
  progress?: (c: BridgeCase) => void;
}

export function chromiumInstalled(): boolean {
  return existsSync(chromium.executablePath());
}

async function openPage(browser: Browser, bridge: string, nodes: number): Promise<{ page: Page; frame: Frame }> {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const html = bridgePage(nodes);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === SITE && url.pathname === '/bridge.js')
      return route.fulfill({ contentType: 'text/javascript', headers: ISOLATED, body: bridge });
    if (url.origin === SITE && url.pathname === '/') return route.fulfill({ contentType: 'text/html', headers: ISOLATED, body: html });
    if (url.origin === HOST)
      return route.fulfill({
        contentType: 'text/html',
        headers: ISOLATED,
        body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="${SESSION}" allow="cross-origin-isolated" src="${SITE}/" style="border:0;width:1000px;height:700px"></iframe></body>`
      });
    // Offline: nothing else is fetched.
    return route.abort();
  });
  // The editor's side: every message from the frame, with its size, in the order it came.
  await page.addInitScript(`if (location.origin === '${HOST}') {
    window.seen = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || e.origin !== '${SITE}') return;
      if (d.perfBridge) return window.seen.push({ perfBridge: d.perfBridge, id: d.id });
      if (d.sessionId !== '${SESSION}' || d.protocolVersion !== 1) return;
      window.seen.push({ type: d.type, payload: d.payload, bytes: JSON.stringify(d).length });
    });
  }`);
  await page.goto(`${HOST}/`);
  await page.waitForFunction(() => (window as unknown as { seen: SeenMessage[] }).seen.some((m) => m.type === 'ready'), null, {
    timeout: 10000
  });
  const frame = page.frames().find((f) => f.name() === SESSION);
  if (!frame) throw new Error('The page frame never loaded.');
  // The editor puts the canvas in Edit, as it does every page that reports ready.
  const navigationId = await frame.evaluate(() => document.documentElement.getAttribute('data-so-navigation') || '');
  await page.evaluate(
    ([session, nav]) =>
      window.frames[0].postMessage(
        { protocolVersion: 1, sessionId: session, navigationId: nav, revision: 0, type: 'mode', payload: { mode: 'edit', canvas: true } },
        '*'
      ),
    [SESSION, navigationId] as const
  );
  await frame.waitForSelector('html[data-so-bridge="edit"]', { state: 'attached', timeout: 5000 });
  if (!(await frame.evaluate(() => crossOriginIsolated)))
    throw new Error('The page is not cross-origin isolated: its clock would read to 100 µs.');
  await frame.evaluate(() => (window as unknown as { __perfBridge: { arm(): void } }).__perfBridge.arm());
  if (errors.length) throw new Error(`The page failed as it loaded: ${errors.join('; ')}`);
  return { page, frame };
}

/** The messages the frame posted between a sample's two marks. */
async function sampleMessages(page: Page, id: number): Promise<SeenMessage[]> {
  await page.waitForFunction(
    (n) => (window as unknown as { seen: SeenMessage[] }).seen.some((m) => m.perfBridge === 'end' && m.id === n),
    id,
    { timeout: 5000 }
  );
  return page.evaluate((n) => {
    const seen = (window as unknown as { seen: SeenMessage[] }).seen;
    const start = seen.findIndex((m) => m.perfBridge === 'start' && m.id === n);
    const end = seen.findIndex((m) => m.perfBridge === 'end' && m.id === n);
    return seen.slice(start + 1, end);
  }, id);
}

/** Runs every scenario on a page of each size, `iterations` counted samples each, in one Chromium. */
export async function runBridgeBench(options: BridgeBenchOptions): Promise<BridgeRun> {
  const started = performance.now();
  const warmup = options.warmup ?? 1;
  const scenarios = options.scenarios ?? SCENARIOS;
  const browser = await chromium.launch({ headless: true });
  const cases: BridgeCase[] = [];
  try {
    for (const nodes of options.sizes) {
      const { page, frame } = await openPage(browser, options.bridge, nodes);
      type Probe = { __perfBridge: Record<string, (...a: unknown[]) => Promise<unknown>> };
      const call = <T>(fn: string, ...args: unknown[]) =>
        frame.evaluate(([f, a]) => (window as unknown as Probe).__perfBridge[f as string](...(a as unknown[])), [
          fn,
          args
        ] as const) as Promise<T>;
      for (const scenario of scenarios) {
        await call('setup', scenario);
        const samples: BridgeCounts[] = [];
        const messageTypes: Record<string, number> = {};
        for (let i = 0; i < warmup + options.iterations; i++) {
          const sample = await call<ProbeSample>('sample', scenario, i);
          const messages = await sampleMessages(page, sample.id);
          const problem = sampleProblem(scenario, sample, messages);
          if (problem) throw new Error(`${SCENARIO_LABELS[scenario]} on ${nodes} placements, sample ${i + 1}: ${problem}.`);
          if (i < warmup) continue;
          for (const m of messages) messageTypes[m.type ?? '?'] = (messageTypes[m.type ?? '?'] ?? 0) + 1;
          const { syncMs, frameMs, frames, querySelectorAll, querySelector, markedWalks, getComputedStyle } = sample.counts;
          samples.push({
            syncMs,
            frameMs,
            frames,
            querySelectorAll,
            querySelector,
            markedWalks,
            getComputedStyle,
            messages: messages.length,
            messageBytes: messages.reduce((n, m) => n + (m.bytes ?? 0), 0)
          });
        }
        await call('teardown', scenario);
        const c: BridgeCase = { nodes, scenario, samples, median: medianCounts(samples), messageTypes };
        cases.push(c);
        options.progress?.(c);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return {
    sizes: options.sizes,
    iterations: options.iterations,
    warmup,
    cases,
    durationMs: Math.round(performance.now() - started)
  };
}

const ms = (n: number) => (n < 10 ? n.toFixed(2) : n.toFixed(1));
const count = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The run as one terminal table: the median of each count per page size and scenario. */
export function bridgeTable(run: BridgeRun): string {
  const head = ['placements', 'scenario', 'sync ms', 'frame ms', 'frames', 'qSA', 'qS', 'marked walks', 'gCS', 'messages', 'bytes'];
  const rows = run.cases.map((c) => [
    String(c.nodes),
    SCENARIO_LABELS[c.scenario],
    ms(c.median.syncMs),
    ms(c.median.frameMs),
    count(c.median.frames),
    count(c.median.querySelectorAll),
    count(c.median.querySelector),
    count(c.median.markedWalks),
    count(c.median.getComputedStyle),
    count(c.median.messages),
    count(c.median.messageBytes)
  ]);
  return [
    `Preview bridge, median of ${run.iterations} sample(s) per row after ${run.warmup} warm-up, ${(run.durationMs / 1000).toFixed(1)} s`,
    table(head, rows),
    '',
    'Each sample is the trigger and the two animation frames after it. sync ms: time in the trigger’s listeners (a mutation: to its',
    'microtask checkpoint); frame ms: the bridge’s animation-frame callbacks; qSA, qS: querySelectorAll and querySelector calls;',
    'marked walks: lookups from the whole document for a data-so-* selector; gCS: getComputedStyle calls; messages and bytes: what',
    'the bridge posted to the editor.'
  ].join('\n');
}
