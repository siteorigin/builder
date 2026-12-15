#!/usr/bin/env node
/**
 * The unit tests a branch can affect, picked here and run here or through spotexec. This is the check pull request CI
 * used to run on GitHub, which no longer runs one (CLAUDE.md, Testing).
 *
 * The selection is Vitest's `--changed` against the branch's merge base with develop (the import graph from every
 * changed file to the tests that import it, plus uncommitted and untracked files), and the tests that reach a changed
 * file through the renderer code they name as strings (scripts/renderer-tests.mjs). It is worked out on this machine
 * because a spotexec slot gets a one-commit `.git` that has no base to compare against; only the chosen files go to
 * `sx test`.
 *
 * Only the unit suite runs (vitest.config.ts): the browser and slow tests the change reaches are named, not run. They
 * belong to the stabilize pass and the release workflows (`npm run test:browser`, `npm run test:slow`).
 *
 * A change to a force-rerun trigger (package.json, the lockfile, the Vitest config, the setup file, the committed packs:
 * vitest.config.ts) selects the whole suite. That is stabilize's job, so the script stops with exit 3 and says so,
 * unless `--all` asks for it anyway.
 *
 * Usage: node scripts/test-changed.mjs [--base <ref>] [--sx] [--list] [--all]
 *   --base  what to compare with (default: the merge base of HEAD and origin/develop)
 *   --sx    run the tests through `sx test` instead of local Vitest
 *   --list  print the selected test files, one a line, and run nothing
 *   --all   run the selection even when it is the whole suite
 * Exit: the test run's own status; 0 with nothing to run; 2 for bad usage or a failed selection; 3 when the selection
 * is the whole suite and --all was not given.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const usage = () => {
  console.error('Usage: node scripts/test-changed.mjs [--base <ref>] [--sx] [--list] [--all]');
  process.exit(2);
};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base') i++;
  else if (!['--sx', '--list', '--all'].includes(args[i])) usage();
}
const baseAt = args.indexOf('--base');
if (baseAt >= 0 && !args[baseAt + 1]) usage();

const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
// On Windows npx is a command script. Run the local Vitest entry point directly, as test-unit.mjs does.
const listUnit = (...args) =>
  run(process.execPath, ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', '--project', 'unit', ...args]);
const lines = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
// Vitest prints paths relative to the root, each after its project's name in brackets; keep only test files, whatever
// else it logs.
const testFiles = (text) =>
  lines(text)
    .map((l) => l.replace(/^\[[\w-]+\] /, ''))
    .filter((l) => /^tests\/unit\/.+\.test\.ts$/.test(l));

let base;
try {
  base =
    baseAt >= 0
      ? run('git', ['rev-parse', '--verify', `${args[baseAt + 1]}^{commit}`]).trim()
      : run('git', ['merge-base', 'HEAD', 'origin/develop']).trim();
} catch {
  console.error('test-changed: could not resolve the base. Fetch origin, or pass --base <ref>.');
  process.exit(2);
}

/** The browser and slow suites' files (vitest.config.ts), which a change never runs. */
const SEPARATE = /-(?:browser|slow)\.test\.ts$/;
let selected;
let separate;
let total;
try {
  const changed = testFiles(listUnit('--changed', base));
  const renderer = testFiles(run(process.execPath, ['scripts/renderer-tests.mjs', base]));
  const reached = [...new Set([...changed, ...renderer])].sort();
  selected = reached.filter((t) => !SEPARATE.test(t));
  separate = reached.filter((t) => SEPARATE.test(t));
  total = testFiles(listUnit()).length;
} catch (error) {
  console.error(`test-changed: the selection failed: ${error.message}`);
  process.exit(2);
}

if (flag('--list')) {
  process.stdout.write(selected.map((t) => `${t}\n`).join(''));
  process.exit(0);
}
console.error(`test-changed: ${selected.length} of ${total} unit test files, against ${base.slice(0, 10)}.`);
if (separate.length)
  console.error(
    `test-changed: the change also reaches ${separate.length} browser or slow test files, left to stabilize ` +
      '(`npm run test:browser`, `npm run test:slow`).'
  );
if (!selected.length) process.exit(0);
if (selected.length >= total && !flag('--all')) {
  console.error(
    'test-changed: the change reaches the whole suite (a force-rerun trigger such as package.json changed). ' +
      "That is the stabilize pass's job: run the tests for the files you changed instead, or pass --all."
  );
  process.exit(3);
}

// The files by path: never an empty list, which would run the whole suite. Locally through scripts/test-unit.mjs, for its
// RSS ceiling (#4569); `sx test` runs it there too. A shared spotexec slot has a quarter of a VM's CPUs (vitest.config.ts
// sizes the workers to it), where a large selection ran past its timeout: past EXCLUSIVE_FROM files it takes a whole VM.
const EXCLUSIVE_FROM = 150;
const [cmd, argsBeforeFiles] = flag('--sx')
  ? ['sx', [...(selected.length >= EXCLUSIVE_FROM ? ['--exclusive'] : []), 'test']]
  : [process.execPath, ['scripts/test-unit.mjs', 'run', '--passWithNoTests']];

// Windows limits the whole command line to 32,767 UTF-16 units. Leave space for Node, the checkout
// and Vitest's absolute path on the second launch. Each file may also need two quotes and a space.
const budget = process.platform === 'win32' ? 30_000 : Infinity;
let from = 0;
while (from < selected.length) {
  let to = from;
  let room = budget;
  while (to < selected.length && (to === from || room >= selected[to].length + 3)) {
    room -= selected[to++].length + 3;
  }
  const result = spawnSync(cmd, [...argsBeforeFiles, ...selected.slice(from, to)], { cwd: root, stdio: 'inherit' });
  if (result.error) console.error(`test-changed: could not start ${cmd}: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
  from = to;
}
