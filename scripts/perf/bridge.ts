/**
 * `npm run perf:bridge`: how much work the preview bridge does inside the page on each thing that sets it off, on
 * generated pages of 500 and 2,000 placements, in headless Chromium with nothing else running (bridge-bench.ts). Prints
 * a table, or with `--json` the whole run as JSON (`npm run --silent perf:bridge -- --json`, so npm adds nothing to it). Exits 0 when every scenario did its job, 1 when one did not, and 2
 * when the run could not start.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { bundleBrowserScript } from '../browser-bundle';
import { BridgeScenarioError, bridgeTable, chromiumInstalled, runBridgeBench, SCENARIOS, type Scenario } from './bridge-bench';

/** The run could not start or go on: said on stderr, exit 2. */
function cannot(message: string): never {
  console.error(message);
  process.exit(2);
}

let values: { nodes: string; iterations: string; warmup: string; scenario: string; json: boolean };
try {
  values = parseArgs({
    options: {
      nodes: { type: 'string', default: '500,2000' },
      iterations: { type: 'string', default: '5' },
      warmup: { type: 'string', default: '1' },
      scenario: { type: 'string', default: SCENARIOS.join(',') },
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
const sizes = list(values.nodes);
const iterations = whole(values.iterations, 1, 1000);
const warmup = whole(values.warmup, 0, 100);
const scenarios = list(values.scenario) as Scenario[];
const bad = [
  ...(sizes.length ? [] : ['--nodes (at least one page size)']),
  ...sizes.filter((n) => Number.isNaN(whole(n, 4, 20000))).map((n) => `--nodes ${n} (a whole number from 4 to 20000)`),
  ...(Number.isNaN(iterations) ? [`--iterations ${values.iterations} (a whole number from 1 to 1000)`] : []),
  ...(Number.isNaN(warmup) ? [`--warmup ${values.warmup} (a whole number from 0 to 100)`] : []),
  ...(scenarios.length ? [] : ['--scenario (at least one)']),
  ...scenarios.filter((s) => !SCENARIOS.includes(s)).map((s) => `--scenario ${s} (one of ${SCENARIOS.join(', ')})`)
];
if (bad.length) cannot(`Not understood: ${bad.join('; ')}.`);
if (!chromiumInstalled()) cannot('Playwright’s Chromium is not installed: run `npx playwright install chromium` first.');

let bridge: string;
try {
  ({ code: bridge } = await bundleBrowserScript(resolve(import.meta.dirname, '../../src/runtime/bridge.client.js')));
} catch (e) {
  cannot(`The bridge would not bundle: ${e instanceof Error ? e.message : String(e)}`);
}
try {
  const run = await runBridgeBench({
    bridge,
    sizes: sizes.map(Number),
    iterations,
    warmup,
    scenarios,
    progress: values.json ? undefined : (c) => process.stderr.write(`  ${c.nodes} placements, ${c.scenario}: done\n`)
  });
  console.log(values.json ? JSON.stringify(run, null, 2) : bridgeTable(run));
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  // A scenario that ran and found the bridge not doing its job is the result (1); anything else stopped the run (2).
  if (!(e instanceof BridgeScenarioError)) cannot(`The bridge benchmark could not run: ${message}`);
  console.error(`The bridge benchmark failed: ${message}`);
  process.exit(1);
}
