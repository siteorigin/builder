/**
 * `npm run perf:help`: what searching Studio Help costs and what it leaves behind (help-bench.ts), on this checkout's
 * build, offline. Run `npm run build` first. Prints the tables and writes every figure to a JSON file, which holds no
 * query, article or path. Exits 0 when everything that must hold did, 1 when something did not, and 2 when the run
 * could not start.
 *
 *     npm run perf:help                                  # the Help this build ships, 5 trials
 *     npm run perf:help -- --articles 100                # and the same with 100 synthetic articles added
 *     npm run perf:help -- --trials 3 --cycles 20 --out .tmp/perf/help.json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { helpProblems, helpReport, HelpBenchSetupError, runHelpBench } from './help-bench';

/** The run could not start: said on stderr, exit 2. */
function cannot(message: string): never {
  console.error(message);
  process.exit(2);
}

const LIMITS = { trials: [1, 100], cycles: [2, 200], warm: [5, 10_000], idle: [500, 60_000], articles: [0, 2000] } as const;
let values: Record<keyof typeof LIMITS, string> & { out?: string };
try {
  values = parseArgs({
    options: {
      trials: { type: 'string', default: '5' },
      cycles: { type: 'string', default: '8' },
      warm: { type: 'string', default: '50' },
      idle: { type: 'string', default: '2000' },
      articles: { type: 'string', default: '0' },
      out: { type: 'string' }
    }
  }).values;
} catch (e) {
  cannot(e instanceof Error ? e.message : String(e));
}
const whole = (name: keyof typeof LIMITS) => {
  const [min, max] = LIMITS[name];
  const n = /^\d+$/.test(values[name]) ? Number(values[name]) : NaN;
  if (!(n >= min && n <= max)) cannot(`--${name} is a whole number from ${min} to ${max}, not ${values[name]}`);
  return n;
};

try {
  const run = await runHelpBench({
    trials: whole('trials'),
    cycles: whole('cycles'),
    warm: whole('warm'),
    idleMs: whole('idle'),
    articles: whole('articles'),
    progress: (line) => process.stderr.write(`  ${line}\n`)
  });
  const problems = run.corpora.flatMap((c) => helpProblems(c).map((p) => `${c.name}: ${p}`));
  const out = resolve(values.out ?? join('.tmp', 'perf', `help-${Date.now()}.json`));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ ...run, problems }, null, 2) + '\n');
  console.log(`${helpReport(run)}\n\nWritten to ${out}`);
  if (problems.length) {
    console.error(`\nHelp search did not behave as it should:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    process.exitCode = 1;
  }
} catch (e) {
  if (e instanceof HelpBenchSetupError) cannot(e.message);
  console.error(`The Help search benchmark could not go on: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
