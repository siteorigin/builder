/**
 * A resident-memory ceiling for a test run's process tree (#4569). A failing assertion can hand a diff formatter a
 * React element whose enumerable fiber tree reaches the whole rendered app, and the walk allocates gigabytes in
 * seconds, until the machine swaps to a halt. `watchRss` samples every process under the run with `ps`, keeps each
 * worker's peak, and kills any that passes the ceiling, naming the test file it was running.
 *
 * The test file comes from a marker: with `SITEORIGIN_TEST_RSS_DIR` set, tests/unit/setup.ts writes the path of the
 * file a worker is running to `<dir>/<pid>`. A process with no marker of its own (Chromium under a browser test) is
 * charged to its nearest ancestor that has one.
 *
 * macOS and Linux only: `ps` reports RSS in KiB on both. Elsewhere the guard does nothing.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The ceiling when `SITEORIGIN_TEST_RSS_LIMIT_MB` is unset: 4 GiB for any one worker and what it started. */
export const DEFAULT_LIMIT_MB = 4096;
/** How often the tree is sampled. A runaway diff grows by about a gigabyte a second, so a sample misses little. */
export const DEFAULT_INTERVAL_MS = 250;

export const MARKER_ENV = 'SITEORIGIN_TEST_RSS_DIR';
export const LIMIT_ENV = 'SITEORIGIN_TEST_RSS_LIMIT_MB';

/** Whether the guard can run on this platform. */
export const supported = (platform = process.platform) => platform === 'darwin' || platform === 'linux';

/**
 * The ceiling in bytes from `SITEORIGIN_TEST_RSS_LIMIT_MB`: a positive number of MiB, `0` to turn the guard off
 * (`null`), and the default for anything else.
 * @param {Record<string, string | undefined>} env
 * @returns {number | null}
 */
export function limitFrom(env = process.env) {
  const raw = env[LIMIT_ENV]?.trim();
  if (raw === '0') return null;
  const mb = raw ? Number(raw) : NaN;
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_LIMIT_MB) * 1024 * 1024;
}

/**
 * `ps -A -o pid=,ppid=,rss=` output as a table by pid, RSS in bytes. Lines that don't parse are skipped.
 * @param {string} text
 * @returns {Map<number, { pid: number, ppid: number, rss: number }>}
 */
export function parsePs(text) {
  const table = new Map();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const [pid, ppid, kib] = match.slice(1).map(Number);
    table.set(pid, { pid, ppid, rss: kib * 1024 });
  }
  return table;
}

/**
 * The root and every process under it.
 * @param {Map<number, { pid: number, ppid: number }>} table
 * @param {number} root
 * @returns {number[]}
 */
export function treeOf(table, root) {
  if (!table.has(root)) return [];
  const children = new Map();
  for (const { pid, ppid } of table.values()) {
    if (pid === ppid) continue;
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const tree = [root];
  for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i]) ?? []));
  return tree;
}

/**
 * The test file a process is running: its own marker, or its nearest ancestor's up to the root.
 * @param {number} pid
 * @param {Map<number, { pid: number, ppid: number }>} table
 * @param {number} root
 * @param {(pid: number) => string | null} marker
 * @returns {string | null}
 */
export function suiteOf(pid, table, root, marker) {
  for (let at = pid, hops = 0; at && hops < 64; hops++) {
    const suite = marker(at);
    if (suite) return suite;
    if (at === root) break;
    at = table.get(at)?.ppid ?? 0;
  }
  return null;
}

/** A marker reader for a directory: the trimmed contents of `<dir>/<pid>`, or null. */
export function markerReader(dir) {
  return (pid) => {
    if (!dir) return null;
    try {
      return readFileSync(join(dir, String(pid)), 'utf8').trim() || null;
    } catch {
      return null;
    }
  };
}

/** `ps` for every process, as text. */
function readPs() {
  return new Promise((resolvePs, reject) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolvePs(stdout)
    );
  });
}

const gib = (bytes) => `${(bytes / 1024 ** 3).toFixed(2)} GB`;

/**
 * One line for a stopped worker: the test file, its peak and the ceiling.
 * @param {Breach} breach
 * @param {number} limit
 */
export function describeBreach(breach, limit) {
  const who = breach.suite ? `${breach.suite} (pid ${breach.pid})` : `pid ${breach.pid}, test file unknown`;
  const spread = breach.processes > 1 ? ` across ${breach.processes} processes` : '';
  return `RSS guard: ${who} reached ${gib(breach.peak)}${spread}, past the ${gib(limit)} ceiling (${LIMIT_ENV}), and was stopped.`;
}

/**
 * Samples the tree under `root` (the Vitest process) every `intervalMs`. Each worker (a child of the root) is measured
 * with everything under it, since a browser test's memory sits in Chromium's processes rather than the worker's; the
 * root is measured on its own. A worker whose total passes `limit` is SIGKILLed with all its descendants, taken from the
 * same sample so a detached Chromium is not orphaned once its worker is gone; a root that passes it is killed with the
 * whole tree. `breaches` lists everything stopped; `stop()` ends the sampling once any sample in flight has finished.
 * @param {{
 *   root: number,
 *   limit: number,
 *   intervalMs?: number,
 *   markerDir?: string,
 *   onBreach?: (breach: Breach) => void,
 *   onWarning?: (message: string) => void,
 *   ps?: () => Promise<string>,
 *   kill?: (pid: number) => void
 * }} options
 */
export function watchRss({
  root,
  limit,
  intervalMs = DEFAULT_INTERVAL_MS,
  markerDir,
  onBreach,
  onWarning,
  ps = readPs,
  kill = (pid) => process.kill(pid, 'SIGKILL')
}) {
  /** @type {Breach[]} */
  const breaches = [];
  /** Each measured unit's peak, by its pid: the root alone, each worker with its descendants. */
  const peaks = new Map();
  const stopped = new Set();
  const marker = markerReader(markerDir);
  let sampling = Promise.resolve();
  let busy = false;
  let done = false;
  let failures = 0;

  function stopUnit(pid, pids, table, total) {
    stopped.add(pid);
    // The test file is read before the kill, while the marker still names what the process was running.
    const breach = { pid, suite: suiteOf(pid, table, root, marker), peak: peaks.get(pid) ?? total, processes: pids.length };
    // Descendants first, so none is left running once the process that started it is gone.
    for (const target of [...pids].reverse()) {
      try {
        kill(target);
      } catch {
        // Gone already.
      }
    }
    breaches.push(breach);
    onBreach?.(breach);
  }

  async function sample() {
    let text;
    try {
      text = await ps();
      failures = 0;
    } catch (error) {
      // A failed `ps` is skipped and the next sample tries again; a run of them is said once, so an unguarded run
      // never passes for a guarded one.
      if (++failures === 20) onWarning?.(`RSS guard: ps has failed 20 times in a row (${error?.message ?? error}).`);
      return;
    }
    // A listing taken before `stop()` is still read: a worker that passed the ceiling just before Vitest exited is
    // still reported.
    const table = parsePs(text);
    // A pid gone from the table is forgotten, so a process that later reuses it is measured afresh.
    for (const pid of [...peaks.keys()]) if (!table.has(pid)) peaks.delete(pid);
    for (const pid of [...stopped]) if (!table.has(pid)) stopped.delete(pid);
    if (!table.has(root) || stopped.has(root)) return;
    const own = table.get(root).rss;
    peaks.set(root, Math.max(peaks.get(root) ?? 0, own));
    if (own > limit) {
      stopUnit(root, treeOf(table, root), table, own);
      return;
    }
    for (const { pid, ppid } of table.values()) {
      if (ppid !== root || pid === root || stopped.has(pid)) continue;
      const pids = treeOf(table, pid);
      const total = pids.reduce((sum, at) => sum + table.get(at).rss, 0);
      peaks.set(pid, Math.max(peaks.get(pid) ?? 0, total));
      if (total > limit) stopUnit(pid, pids, table, total);
    }
  }

  const timer = setInterval(() => {
    if (busy || done) return;
    busy = true;
    sampling = sample().finally(() => {
      busy = false;
    });
  }, intervalMs);
  timer.unref?.();

  return {
    breaches,
    peaks,
    async stop() {
      done = true;
      clearInterval(timer);
      await sampling;
    }
  };
}

/** @typedef {{ pid: number, suite: string | null, peak: number, processes: number }} Breach */
