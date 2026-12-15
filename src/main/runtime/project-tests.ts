/**
 * Running a project's own tests (#1483): the `test` script its package.json declares, run by the npm shipped with the
 * app on Electron's own Node, in the project's folder, as `npm test` would run it there. Nothing else from the project
 * runs: the script must be declared, and the caller checks that the project's setup is still what its author trusted.
 *
 * The script's own commands (`vitest`, a `.bin` shim, `node file.js`) find a `node` on the PATH that is Electron's
 * Node, so a computer without Node installed runs them too. (On Windows that `node` is a batch file, which a program
 * that starts `node` without a shell does not find; Electron's Node is then found only through npm's own.) The run gets the plain environment the preview's server
 * does (no credentials of the app's), no input, and a deadline. Stopping it ends its whole tree of processes: on macOS
 * and Linux it leads a process group of its own, which is signalled as one; on Windows taskkill ends the tree.
 *
 * Output is kept as LineTail keeps it: secrets masked, long lines cut, and a flood of output kept to its first errors
 * and its end. Updates are coalesced, so a chatty run cannot flood the editor.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { temporaryProjectRoot, workingDirectoryTooLong } from '../project-location';
import { LineTail } from './line-tail';
import { endTree, recordPipeErrors } from './process-tree';

export type TestOutcome =
  | { status: 'passed' | 'failed' | 'cancelled' | 'timed-out'; exitCode: number | null; summary: string }
  | { status: 'not-started'; exitCode: null; summary: string };

export interface ProjectTestOptions {
  /** The project's folder. */
  dir: string;
  /** npm's command-line script (`bin/npm-cli.js` of the npm shipped with the app). */
  npmCli: string;
  /** Electron's own executable, run as Node (`ELECTRON_RUN_AS_NODE`), or Node itself in tests. */
  execPath: string;
  /** The environment the run starts from (the preview's: projectEnv), to which its PATH and Node are added. */
  env: Record<string, string>;
  /**
   * The commands of the website tools that serve the project, wherever they are (project-tools.ts: toolsLocation().bin),
   * found on the PATH by the script's own commands (`vitest`) as npm finds those of the project's own node_modules.
   */
  toolsBin?: string;
  /** Told the output so far, at most every `updateMs`, and once more at the end. */
  onOutput: (lines: string[]) => void;
  signal: AbortSignal;
  timeoutMs: number;
  updateMs?: number;
  /** How long a stopped run gets to end before its processes are killed. */
  graceMs?: number;
  /**
   * Another script the package.json declares, run in place of `test` (a publish script, #4560): as `npm run <script>`,
   * and only that script, never the `pre` and `post` scripts npm would run around it.
   */
  script?: string;
  /** The most bytes of output it may write, both streams together, before it is stopped as failed. */
  maxOutputBytes?: number;
  platform?: NodeJS.Platform;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

/** The test script a package.json declares, or null when it has none (or none that runs anything). */
export function declaredTestScript(packageJson: string | null): string | null {
  if (packageJson === null) return null;
  try {
    const script = (JSON.parse(packageJson) as { scripts?: { test?: unknown } } | null)?.scripts?.test;
    // npm's own placeholder fails on purpose: it is no tests.
    return typeof script === 'string' && script.trim() && !/^echo "Error: no test specified" && exit 1$/.test(script.trim())
      ? script
      : null;
  } catch {
    return null;
  }
}

/**
 * Vitest, the test runner a project is given with its first test (#3821). A new project is made without it, since a
 * website has no tests until its author writes one. This version runs on the starter's Vite.
 */
export const VITEST = { name: 'vitest', version: '5.1.1', script: 'vitest run' } as const;

/** A path Vitest runs as a test file by default (`**\/*.{test,spec}.?(c|m)[jt]s?(x)`). */
export const isTestFile = (path: string): boolean => /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);

/** How many folder entries a search for a test file reads before it gives up. */
const TEST_SEARCH_LIMIT = 20_000;

/**
 * The path (with `/`) of a test file in the project in `dir`, or null when none is found. Looked for as the starter's
 * Vitest looks: never in packages, hidden folders (.svelte-kit, .siteorigin) or the site's build and static files.
 * Links are not followed.
 */
export async function findTestFile(dir: string, signal?: AbortSignal): Promise<string | null> {
  const folders = [''];
  let read = 0;
  for (let at = 0; at < folders.length; at++) {
    if (signal?.aborted) return null;
    const rel = folders[at];
    const entries = await fs.readdir(rel ? join(dir, rel) : dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (++read > TEST_SEARCH_LIMIT) return null;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isFile() && isTestFile(path)) return path;
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && !(!rel && (e.name === 'build' || e.name === 'static')))
        folders.push(path);
    }
  }
  return null;
}

/**
 * `packageJson` with the `test` script that runs Vitest, in the indentation it was written with, or null when it can't
 * be read as a package.json.
 */
export function withVitestScript(packageJson: string): string | null {
  let pkg: unknown;
  try {
    pkg = JSON.parse(packageJson);
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return null;
  const scripts = (pkg as { scripts?: unknown }).scripts;
  if (scripts !== undefined && (!scripts || typeof scripts !== 'object' || Array.isArray(scripts))) return null;
  const indent = /^[ \t]+(?=")/m.exec(packageJson)?.[0] ?? '\t';
  const out = JSON.stringify(
    { ...pkg, scripts: { ...(scripts as Record<string, unknown> | undefined), test: VITEST.script } },
    null,
    indent
  );
  return packageJson.endsWith('\n') ? `${out}\n` : out;
}

/** A deadline in words: whole minutes, or seconds under one. */
export const durationText = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 1) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
};

/** How long output may still arrive after npm exits, from something it started that still holds its output. */
const DRAIN_MS = 1500;

/** What a run that found no test files says: nothing failed, there is no test to run yet. */
export const NO_TEST_FILES = 'No test files were found. Create one, such as src/lib/helpers.test.ts, to run it here.';

/** A line worth keeping from early in a flood of output: a failure, an error, a stack. */
const important = (line: string) => /\b(FAIL|failed|Error|ERR!|AssertionError|Expected|Received)\b|✗|×/.test(line);

/** A folder holding a `node` that is Electron's Node, for the script's commands to find first on the PATH. */
async function nodeShim(execPath: string, project: string, platform: NodeJS.Platform) {
  const name = `siteorigin-node-${randomBytes(6).toString('hex')}`;
  const deep = workingDirectoryTooLong(project, platform);
  const root = deep ? temporaryProjectRoot((p) => !workingDirectoryTooLong(join(p, name, 'project'), platform)) : tmpdir();
  if (!root) throw new Error('Choose a shorter system temporary folder and restart SiteOrigin Studio.');
  const dir = join(root, name);
  const file = join(dir, platform === 'win32' ? 'node.cmd' : 'node');
  const cwd = deep ? join(dir, 'project') : project;
  const remove = async () => {
    // Unlink the junction itself. Never walk the tree it points to, even on a failed start.
    if (deep) await fs.unlink(cwd).catch(() => undefined);
    await fs.unlink(file).catch(() => undefined);
    await fs.rmdir(dir).catch(() => undefined);
  };
  await fs.mkdir(dir, { mode: 0o700 });
  try {
    // npm starts the project's commands in this folder too. A short junction lets those processes
    // start on Windows and still read and write the project's own files.
    if (deep) await fs.symlink(project, cwd, 'junction');
    if (platform === 'win32') {
      // cmd reads batch files in the console code page. Keep the file ASCII and pass the full Unicode
      // path (including any literal percent signs) through the environment.
      await fs.writeFile(file, '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%SITEORIGIN_TEST_NODE%" %*\r\n');
    } else {
      const quoted = `'${execPath.replace(/'/g, `'\\''`)}'`;
      await fs.writeFile(file, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quoted} "$@"\n`, { mode: 0o755 });
    }
  } catch (e) {
    await remove();
    throw e;
  }
  return { dir, cwd, remove };
}

/** Run the project's `npm test` (or `opts.script`) once, to its end, a stop (`signal`) or its deadline. Never rejects. */
export async function runProjectTests(opts: ProjectTestOptions): Promise<TestOutcome> {
  const platform = opts.platform ?? process.platform;
  const spawn = opts.spawn ?? nodeSpawn;
  const updateMs = opts.updateMs ?? 100;
  const graceMs = opts.graceMs ?? 3000;
  const { script } = opts;
  // What the summaries call the run.
  const what = script === undefined ? 'tests' : 'script';
  const notStarted = `Stopped before the ${what} started.`;
  if (opts.signal.aborted) return { status: 'cancelled', exitCode: null, summary: notStarted };
  // Some test runners print terminal colors even with FORCE_COLOR=0. Checks shows plain text.
  const tail = new LineTail(400, 2000, important, 30, 10, 'strip');
  // Two streams share one view: a line one of them left unfinished is ended before the other's text follows it.
  let open: 'out' | 'err' | null = null;
  // Everything it wrote, counted against maxOutputBytes.
  let written = 0;
  const take = (from: 'out' | 'err', chunk: Buffer) => {
    written += chunk.length;
    if (open && open !== from) tail.write('\n');
    tail.write(chunk);
    open = chunk[chunk.length - 1] === 0x0a ? null : from;
  };
  let shim: Awaited<ReturnType<typeof nodeShim>>;
  try {
    shim = await nodeShim(opts.execPath, opts.dir, platform);
  } catch (e) {
    return { status: 'not-started', exitCode: null, summary: `The ${what} could not be started: ${(e as Error).message}` };
  }
  // Stopped while that was being made: nothing is started.
  if (opts.signal.aborted) {
    await shim.remove();
    return { status: 'cancelled', exitCode: null, summary: notStarted };
  }
  const pathKey = platform === 'win32' ? (Object.keys(opts.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH') : 'PATH';
  // cmd.exe treats a semicolon as the end of a Path entry unless the folder is quoted. The inherited Path is
  // already a list, so quote only the individual folders we add.
  const pathEntry = (dir?: string) => (platform === 'win32' && dir?.includes(';') ? `"${dir}"` : dir);
  const env: Record<string, string> = {
    ...opts.env,
    [pathKey]: [pathEntry(shim.dir), pathEntry(opts.toolsBin), opts.env[pathKey]].filter(Boolean).join(platform === 'win32' ? ';' : ':'),
    ...(platform === 'win32' ? { SITEORIGIN_TEST_NODE: opts.execPath } : {}),
    ELECTRON_RUN_AS_NODE: '1',
    CI: '1',
    FORCE_COLOR: '0',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false'
    // The project's own npm settings (.npmrc, workspaces) are as much the project's as the tests the script runs:
    // they are taken as npm takes them, with the project the author trusted.
  };
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let sent = '';
  const flush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    const lines = tail.read();
    const key = lines.join('\n');
    if (key === sent) return;
    sent = key;
    opts.onOutput(lines);
  };
  const soon = () => {
    flushTimer ??= setTimeout(flush, updateMs);
  };
  try {
    return await new Promise<TestOutcome>((resolve) => {
      let child: ChildProcess;
      try {
        // `--ignore-scripts` keeps npm to the script named: its `pre` and `post` scripts are not run with it.
        const args = script === undefined ? [opts.npmCli, 'test'] : [opts.npmCli, 'run', script, '--ignore-scripts'];
        child = spawn(opts.execPath, args, {
          cwd: shim.cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: platform !== 'win32',
          windowsHide: true
        });
      } catch (e) {
        resolve({ status: 'not-started', exitCode: null, summary: `The ${what} could not be started: ${(e as Error).message}` });
        return;
      }
      let ending: 'cancelled' | 'timed-out' | 'output' | null = null;
      const timers: Array<ReturnType<typeof setTimeout>> = [];
      let settled = false;
      const later = (ms: number, fn: () => void) => void (settled || timers.push(setTimeout(fn, ms)));
      // How npm exited, once it has: its output may still be on its way.
      let exited: { code: number | null; sig: NodeJS.Signals | null } | null = null;
      const finish = (outcome: TestOutcome) => {
        if (settled) return;
        settled = true;
        for (const t of timers) clearTimeout(t);
        opts.signal.removeEventListener('abort', onAbort);
        // Nothing it says from here on is the run's.
        child.stdout?.removeAllListeners('data');
        child.stderr?.removeAllListeners('data');
        // Whatever the script left running in its group goes with it.
        if (platform !== 'win32') endTree(child, platform, 'SIGKILL', spawn);
        resolve(outcome);
      };
      /** How the run ended, once npm has: by its exit code, or by the stop that ended it. */
      const conclude = (code: number | null, sig: NodeJS.Signals | null) => {
        if (ending === 'cancelled') return finish({ status: 'cancelled', exitCode: code, summary: 'Stopped.' });
        if (ending === 'output')
          return finish({
            status: 'failed',
            exitCode: null,
            summary: `The ${what} wrote more than ${Math.round((opts.maxOutputBytes ?? 0) / 1024)} KB of output, so it was stopped.`
          });
        if (ending === 'timed-out')
          return finish({
            status: 'timed-out',
            exitCode: code,
            summary:
              script === undefined
                ? `Stopped after ${Math.round(opts.timeoutMs / 60_000)} minutes: the tests were still running.`
                : `Stopped after ${durationText(opts.timeoutMs)}: the script was still running.`
          });
        if (code === 0) return finish({ status: 'passed', exitCode: 0, summary: `The ${what} passed.` });
        // Vitest (the starter's runner) fails a run that found no test files: no test failed, there is none yet.
        if (script === undefined && code === 1 && tail.read().some((l) => /^No test files found\b/.test(l.trim())))
          return finish({ status: 'not-started', exitCode: null, summary: NO_TEST_FILES });
        finish({
          status: 'failed',
          exitCode: code,
          summary: code === null ? `The ${what} stopped (${sig ?? 'signal'}).` : `The ${what} failed (exit code ${code}).`
        });
      };
      const stop = (why: 'cancelled' | 'timed-out' | 'output') => {
        if (ending || settled) return;
        // npm had already ended (its output still draining): that is how the run ended, said once all of it is in, or
        // the drain after its exit gives up, so what is still on its way is counted (maxOutputBytes).
        if (why === 'timed-out' && exited) return;
        ending = why;
        endTree(child, platform, 'SIGTERM', spawn);
        later(graceMs, () => {
          endTree(child, platform, 'SIGKILL', spawn);
          // Ended however it went: a run is never left running once it was stopped.
          later(graceMs, () => conclude(null, 'SIGKILL'));
        });
      };
      later(opts.timeoutMs, () => stop('timed-out'));
      const onAbort = () => stop('cancelled');
      opts.signal.addEventListener('abort', onAbort);
      // Past the most it may write, it is stopped as a deadline stops it.
      const overflowed = () => {
        if (opts.maxOutputBytes !== undefined && written > opts.maxOutputBytes) stop('output');
      };
      recordPipeErrors(child, tail);
      child.stdout?.on('data', (d: Buffer) => (take('out', d), overflowed(), soon()));
      child.stderr?.on('data', (d: Buffer) => (take('err', d), overflowed(), soon()));
      child.on('error', (e) =>
        finish({ status: 'not-started', exitCode: null, summary: `The ${what} could not be started: ${e.message}` })
      );
      // Once its output has all arrived; or a moment after npm exits, when something it started still holds its output.
      child.on('close', (code, sig) => conclude(code, sig));
      child.on('exit', (code, sig) => {
        exited = { code, sig };
        later(DRAIN_MS, () => conclude(code, sig));
      });
    });
  } finally {
    // The last of the output, said once, after which nothing more is told.
    flush();
    if (flushTimer) clearTimeout(flushTimer);
    await shim.remove();
  }
}
