/**
 * Runs the Vitest unit suite under an RSS ceiling (scripts/rss-guard.mjs, #4569).
 *
 * With no arguments: the general suite in one run, then the filesystem-sensitive files one at a time. With arguments:
 * one run of `vitest <arguments>`, so other entry points (`sx test`, `npm run test:changed`, the release workflows)
 * get the same guard: `node scripts/test-unit.mjs run tests/unit/foo.test.ts`.
 *
 * Any worker whose process tree passes the ceiling (`SITEORIGIN_TEST_RSS_LIMIT_MB`, 4096 by default, `0` for none) is
 * killed and named with its peak, the rest of the run finishes, and the script exits 1.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeBreach, limitFrom, MARKER_ENV, supported, watchRss } from './rss-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
// Folder tests share filesystem state, runtime-startup tests need room to finish, and browser
// interaction tests need predictable timing under the full suite's load.
const serial = [
  'tests/unit/asset-files.test.ts',
  'tests/unit/duplicate-project.test.ts',
  'tests/unit/folder-gone.test.ts',
  'tests/unit/folder-watch.test.ts',
  'tests/unit/inline-edit-header.test.ts',
  'tests/unit/open-project.test.ts',
  'tests/unit/read-only-controller.test.ts',
  'tests/unit/rich-toolbar.test.ts'
];

const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143 };

/**
 * One Vitest run with the guard watching it. Resolves with the status to exit with: Vitest's, or 1 when the guard
 * stopped a worker.
 * @param {string[]} args
 */
async function run(args) {
  const limit = limitFrom();
  const guarded = limit !== null && supported();
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const markerDir = guarded ? mkdtempSync(join(root, '.tmp', 'rss-guard-')) : undefined;
  const child = spawn(process.execPath, [vitest, ...args], {
    cwd: root,
    stdio: 'inherit',
    env: markerDir ? { ...process.env, [MARKER_ENV]: markerDir } : process.env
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

  // A signal to this script reaches Vitest too; a second one ends it at once.
  let signalled = null;
  const forward = (signal) => {
    if (signalled) child.kill('SIGKILL');
    else child.kill(signal);
    signalled ??= signal;
  };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);

  try {
    const { code, signal } = await exited;
    // A sample still in flight may yet stop something, so it finishes before the breaches are read.
    await guard?.stop();
    if (signalled) return SIGNAL_CODES[signalled];
    if (guard?.breaches.length) {
      console.error('\nThe RSS guard stopped these test files for using too much memory:');
      for (const breach of guard.breaches) console.error(`  ${describeBreach(breach, limit)}`);
      return 1;
    }
    return code ?? (signal ? 1 : 0);
  } finally {
    await guard?.stop();
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
    if (markerDir) rmSync(markerDir, { recursive: true, force: true });
  }
}

const given = process.argv.slice(2);
const runs = given.length
  ? [given]
  : [['run', ...serial.flatMap((file) => ['--exclude', file])], ...serial.map((file) => ['run', file, '--maxWorkers', '1'])];

let status = 0;
for (const args of runs) {
  status = await run(args);
  if (status !== 0) break;
}
process.exit(status);
