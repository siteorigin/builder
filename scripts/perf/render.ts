/**
 * `npm run perf:render`: how many React commits, and how much render time, the editor's panels spend on each of its
 * high-frequency actions (a keystroke in a content field, leaving it, a layer hovered, another selected, the page's
 * outline report, a piece of a streamed AI reply), over the real store on a page of 400 nodes, in headless Chromium with
 * nothing else running (render-bench.ts). Prints tables, or with `--json` the whole run as JSON (`npm run --silent
 * perf:render -- --json`, so npm adds nothing to it). Exits 0 when every sample did its job, 1 when one threw or a
 * panel that must answer it did not commit, and 2 when the run could not start.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadBundledPacks } from '../../src/main/packs/installed';
import {
  bundleRenderPage,
  chromiumInstalled,
  RENDER_SCENARIOS,
  RenderScenarioError,
  renderTable,
  runRenderBench,
  type RenderBundle,
  type RenderScenario
} from './render-bench';

/** The run could not start or go on: said on stderr, exit 2. */
function cannot(message: string): never {
  console.error(message);
  process.exit(2);
}

let values: { iterations: string; warmup: string; scenario: string; json: boolean };
try {
  values = parseArgs({
    options: {
      iterations: { type: 'string', default: '12' },
      warmup: { type: 'string', default: '2' },
      scenario: { type: 'string', default: RENDER_SCENARIOS.join(',') },
      json: { type: 'boolean', default: false }
    }
  }).values;
} catch (e) {
  cannot(e instanceof Error ? e.message : String(e));
}
const list = (s: string) =>
  s
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
/** A whole number from `min` to `max`, or NaN: an empty value is not 0. */
const whole = (s: string, min: number, max: number) => {
  const n = /^\d+$/.test(s.trim()) ? Number(s) : NaN;
  return n >= min && n <= max ? n : NaN;
};
const iterations = whole(values.iterations, 1, 1000);
const warmup = whole(values.warmup, 0, 100);
const scenarios = list(values.scenario) as RenderScenario[];
const bad = [
  ...(Number.isNaN(iterations) ? [`--iterations ${values.iterations} (a whole number from 1 to 1000)`] : []),
  ...(Number.isNaN(warmup) ? [`--warmup ${values.warmup} (a whole number from 0 to 100)`] : []),
  ...(scenarios.length ? [] : ['--scenario (at least one)']),
  ...scenarios.filter((s) => !RENDER_SCENARIOS.includes(s)).map((s) => `--scenario ${s} (one of ${RENDER_SCENARIOS.join(', ')})`)
];
if (bad.length) cannot(`Not understood: ${bad.join('; ')}.`);
if (!chromiumInstalled()) cannot('Playwright’s Chromium is not installed: run `npx playwright install chromium` first.');

let bundle: RenderBundle;
let packs: Awaited<ReturnType<typeof loadBundledPacks>>;
const setup = performance.now();
try {
  [bundle, packs] = await Promise.all([bundleRenderPage(), loadBundledPacks(resolve(import.meta.dirname, '../..'))]);
} catch (e) {
  cannot(`The render benchmark could not be built: ${e instanceof Error ? e.message : String(e)}`);
}
const setupMs = performance.now() - setup;
try {
  const run = await runRenderBench({
    bundle,
    packs,
    iterations,
    warmup,
    scenarios,
    setupMs,
    progress: values.json ? undefined : (c) => process.stderr.write(`  ${c.scenario}: done in ${(c.durationMs / 1000).toFixed(1)} s\n`)
  });
  console.log(values.json ? JSON.stringify(run, null, 2) : renderTable(run));
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  // A sample that ran and found a panel not doing its job is the result (1); anything else stopped the run (2).
  if (!(e instanceof RenderScenarioError)) cannot(`The render benchmark could not run: ${message}`);
  console.error(`The render benchmark failed: ${message}`);
  process.exit(1);
}
