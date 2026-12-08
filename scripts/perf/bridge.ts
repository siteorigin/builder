/**
 * `npm run perf:bridge`: how much work the preview bridge does inside the page on each thing that sets it off, on
 * generated pages of 500 and 2,000 placements, in headless Chromium with nothing else running (bridge-bench.ts). Prints
 * a table, or with `--json` the whole run as JSON. Exits 0 when every scenario did its job, 1 when one did not, and 2
 * when the run could not start.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { bundleBrowserScript } from '../browser-bundle';
import { bridgeTable, chromiumInstalled, runBridgeBench, SCENARIOS, type Scenario } from './bridge-bench';

const { values } = parseArgs({
  options: {
    nodes: { type: 'string', default: '500,2000' },
    iterations: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '1' },
    scenario: { type: 'string', default: SCENARIOS.join(',') },
    json: { type: 'boolean', default: false }
  }
});
const list = (s: string) =>
  s
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
const sizes = list(values.nodes).map(Number);
const iterations = Number(values.iterations);
const warmup = Number(values.warmup);
const scenarios = list(values.scenario) as Scenario[];
const bad = [
  ...sizes.filter((n) => !Number.isInteger(n) || n < 4).map((n) => `--nodes ${n} (a whole number of at least 4)`),
  ...(Number.isInteger(iterations) && iterations >= 1 ? [] : [`--iterations ${values.iterations} (at least 1)`]),
  ...(Number.isInteger(warmup) && warmup >= 0 ? [] : [`--warmup ${values.warmup} (0 or more)`]),
  ...scenarios.filter((s) => !SCENARIOS.includes(s)).map((s) => `--scenario ${s} (one of ${SCENARIOS.join(', ')})`)
];
if (bad.length) {
  console.error(`Not understood: ${bad.join('; ')}.`);
  process.exit(2);
}
if (!chromiumInstalled()) {
  console.error('Playwright’s Chromium is not installed: run `npx playwright install chromium` first.');
  process.exit(2);
}

const { code: bridge } = await bundleBrowserScript(resolve(import.meta.dirname, '../../src/runtime/bridge.client.js'));
try {
  const run = await runBridgeBench({
    bridge,
    sizes,
    iterations,
    warmup,
    scenarios,
    progress: values.json ? undefined : (c) => process.stderr.write(`  ${c.nodes} placements, ${c.scenario}: done\n`)
  });
  console.log(values.json ? JSON.stringify(run, null, 2) : bridgeTable(run));
} catch (e) {
  console.error(`The bridge benchmark failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
