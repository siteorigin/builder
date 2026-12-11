/**
 * Runs the Vitest unit suite under an RSS ceiling (scripts/rss-guard.mjs, #4569).
 *
 * With no arguments: the unit suite (vitest.config.ts) in one run, then its filesystem-sensitive files one at a time.
 * `--suite browser` or `--suite slow` does the same for that suite (`npm run test:browser`, `npm run test:slow`), and
 * `--shard <i>/<n>` after it runs one part of the suite, as spotexec's sharded tasks do (.spotexec.toml). With
 * other arguments: one run of `vitest <arguments>`, so other entry points (`sx test`, `npm run test:changed`, the release
 * workflows) get the same guard: `node scripts/test-unit.mjs run tests/unit/foo.test.ts`.
 *
 * Any worker whose process tree passes the ceiling (`SITEORIGIN_TEST_RSS_LIMIT_MB`, 4096 by default, `0` for none) is
 * killed and named with its peak, the rest of the run finishes, and the script exits 1. A signal ends the run with the
 * shell's status for it.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeBreach, limitFrom, MARKER_ENV, parsePs, supported, treeOf, watchRss } from './rss-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
// Folder tests share filesystem state, runtime-startup tests need room to finish, and browser
// interaction tests need predictable timing under the full suite's load.
const serial = [
  'tests/unit/asset-files.test.ts',
  'tests/unit/duplicate-project.test.ts',
  'tests/unit/folder-gone.test.ts',
  'tests/unit/folder-watch.test.ts',
  'tests/unit/inline-edit-header-browser.test.ts',
  'tests/unit/open-project.test.ts',
  'tests/unit/read-only-controller.test.ts',
  'tests/unit/rich-toolbar-browser.test.ts'
];

/** How long a SIGINT is left to reach Vitest from the terminal before this script sends it on. */
const FORWARD_MS = 2_000;
/** How long Vitest gets to wind down after a signal before everything under it is killed. */
const SHUTDOWN_MS = 10_000;

/** The shell's status for a process ended by `signal`: 128 and the signal's number. */
const signalStatus = (signal) => 128 + (constants.signals[signal] ?? 0);

/** SIGKILLs `root` and every process under it, deepest first. */
function killTree(root) {
  let pids = [root];
  if (supported()) {
    try {
      pids = treeOf(parsePs(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })), root);
    } catch {
      // Without a listing, Vitest alone is killed.
    }
  }
  for (const pid of pids.reverse()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
}

/**
 * One Vitest run with the guard watching it. Resolves with the status to exit with: Vitest's, or 1 when the guard
 * stopped a worker.
 * @param {string[]} args
 * @param {Record<string, string>} [extra] environment for this run alone
 */
async function run(args, extra = {}) {
  const limit = limitFrom();
  const guarded = limit !== null && supported();
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const markerDir = guarded ? mkdtempSync(join(root, '.tmp', 'rss-guard-')) : undefined;
  const child = spawn(process.execPath, [vitest, ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extra, ...(markerDir ? { [MARKER_ENV]: markerDir } : {}) }
  });
  const exited = new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });

  const guard = guarded
    ? watchRss({
        root: child.pid,
        limit,
        markerDir,
        onBreach: (breach) => console.error(`\n${describeBreach(breach, limit)}\n`),
        onWarning: (message) => console.error(message)
      })
    : null;

  // SIGTERM (a timeout, a `kill`) reaches this script alone, so it is sent on at once. Ctrl-C reaches Vitest from the
  // terminal with this script, and a second SIGINT would cut its own cleanup short, so SIGINT is sent on only if Vitest
  // is still running after FORWARD_MS: then it came to this script alone. Vitest has SHUTDOWN_MS to wind down, and a
  // second signal or the deadline kills everything under it.
  let signalled = null;
  let forward;
  let deadline;
  const onSignal = (signal) => {
    if (signalled) return killTree(child.pid);
    signalled = signal;
    if (signal === 'SIGTERM') child.kill('SIGTERM');
    else forward = setTimeout(() => child.kill(signal), FORWARD_MS);
    deadline = setTimeout(() => killTree(child.pid), SHUTDOWN_MS);
    forward?.unref();
    deadline.unref();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const { code, signal } = await exited;
    // A sample still in flight may yet stop something, so it finishes before the breaches are read.
    await guard?.stop();
    if (signalled) return signalStatus(signalled);
    if (guard?.breaches.length) {
      console.error('\nThe RSS guard stopped these test files for using too much memory:');
      for (const breach of guard.breaches) console.error(`  ${describeBreach(breach, limit)}`);
      return 1;
    }
    return code ?? signalStatus(signal);
  } finally {
    clearTimeout(forward);
    clearTimeout(deadline);
    await guard?.stop();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (markerDir) rmSync(markerDir, { recursive: true, force: true });
  }
}

const given = process.argv.slice(2);
const suite = given[0] === '--suite' ? given[1] : given.length ? null : 'unit';
// `--shard <i>/<n>`: this part of the suite, serial files included (a spotexec sharded task, .spotexec.toml).
const shard = suite !== null && given[2] === '--shard' ? given[3] : null;
if (
  suite !== null &&
  (!['unit', 'browser', 'slow'].includes(suite) ||
    given.length !== (shard === null ? (given.length ? 2 : 0) : 4) ||
    (shard !== null && !/^\d+\/\d+$/.test(shard)))
) {
  console.error('Usage: node scripts/test-unit.mjs [--suite unit|browser|slow [--shard <i>/<n>]] | [vitest arguments]');
  process.exit(2);
}
// A shard holds some of the files: a run with none of them passes.
const part = shard === null ? [] : ['--shard', shard, '--passWithNoTests'];
/** The suite a test file belongs to, by its name (vitest.config.ts). */
const suiteOf = (file) => (file.endsWith('-browser.test.ts') ? 'browser' : file.endsWith('-slow.test.ts') ? 'slow' : 'unit');
const own = serial.filter((file) => suiteOf(file) === suite);
const runs =
  suite === null
    ? [{ args: given }]
    : [
        // The serial files are left out of the suite's run (vitest.config.ts reads SITEORIGIN_TEST_APART: a project
        // ignores `--exclude`), then run one at a time.
        { args: ['run', '--project', suite, ...part], env: { SITEORIGIN_TEST_APART: own.join(',') } },
        ...own.map((file) => ({ args: ['run', '--project', suite, ...part, file, '--maxWorkers', '1'] }))
      ];

// Set rather than exited with, so the guard's report reaches a piped stderr in full.
for (const { args, env } of runs) {
  process.exitCode = await run(args, env);
  if (process.exitCode !== 0) break;
}
