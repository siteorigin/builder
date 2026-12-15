/**
 * One run of the bundled npm (#3835), bounded three ways. A run that reports no progress for `stallMs` is stopped, with
 * its whole tree of processes, and fails with the last lines it wrote; a cancel stops it the same way; and of its
 * output only those last lines (and the first error code npm printed) are kept.
 *
 * npm runs with `--loglevel=http`: each request it answers, from the registry or the cache, is a line, and those lines
 * are the progress the stall limit watches. They are never passed on. Stopping asks the tree to end, forces it after
 * `graceMs`, and stops waiting for it `graceMs` after that, so a cancel always settles.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { workingDirectoryTooLong } from '../project-location';
import { LineTail } from './line-tail';
import { endTree, recordPipeErrors, type SpawnFn } from './process-tree';
import { npmErrorCode } from './availability';

/** A failed npm run, with the code npm printed for it (`ENOTCACHED`, `ENOTFOUND`, …), or NPM_STALLED. */
export type NpmError = Error & { code?: string };

/** The code of a run stopped for reporting no progress. */
export const NPM_STALLED = 'ESTALLED';

/**
 * `stallMs`: how long a run may go without progress; longer than npm's own five-minute wait for one request, so a
 * request npm is still waiting on, or retrying, is npm's to give up on first. `graceMs`: how long a stopping run gets
 * to end before it is forced, and again before it is no longer waited for. `drainMs`: how long output may still
 * arrive after npm exits, when something it started holds its pipes.
 */
export const NPM_LIMITS = { stallMs: 6 * 60_000, graceMs: 3000, drainMs: 1500 };

/**
 * Node's own options for npm, before its script. A packaged app ignores NODE_EXTRA_CA_CERTS (its EnableNodeOptions
 * fuse, build/fuses.cjs), so npm trusts the system's certificate authorities as well as Node's own: a proxy's or an
 * intranet registry's root that the computer trusts works for installs too, as it does for the Git worker.
 */
export const NPM_NODE_ARGS = ['--use-system-ca'];

/** How many of the run's last lines a failure reports, and how long a line may be. */
const TAIL_LINES = 6;
const MAX_LINE = 500;

/** A request npm got an answer to, from the registry (`npm http fetch GET 200 …`) or its cache (`npm http cache …`). */
const PROGRESS = /^npm http (?:cache |fetch \S+ [23]\d\d )/;
/** Any of npm's request lines, progress or not: never passed on. One that is not progress (a failed attempt) is in a stall's report alone. */
const HTTP = /^npm http /;

export interface NpmRunOptions {
  /** Node to run npm with (Electron's own, as Node). */
  execPath: string;
  /** npm's script, then its arguments (NPM_NODE_ARGS go before them). */
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Each line npm writes, but its request lines. */
  onLine: (line: string) => void;
  signal?: AbortSignal;
  spawn?: SpawnFn;
  platform?: NodeJS.Platform;
}

/** The text of a stream, given out a whole line at a time; a line that never ends is kept to its first MAX_LINE characters. */
function lines(take: (line: string) => void) {
  const decoder = new StringDecoder('utf8');
  let partial = '';
  let clipped = false;
  return {
    write(data: string | Buffer) {
      const parts = (partial + (typeof data === 'string' ? data : decoder.write(data))).split(/\r\n|\n|\r/);
      partial = parts.pop() ?? '';
      for (const line of parts) {
        if (!clipped) take(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);
        clipped = false;
      }
      if (partial.length > MAX_LINE) {
        if (!clipped) take(`${partial.slice(0, MAX_LINE)}…`);
        partial = '';
        clipped = true;
      }
    },
    end() {
      partial += decoder.end();
      if (partial && !clipped) take(partial.length > MAX_LINE ? `${partial.slice(0, MAX_LINE)}…` : partial);
      partial = '';
    }
  };
}

export function runNpmProcess(opts: NpmRunOptions): Promise<void> {
  const { signal } = opts;
  const platform = opts.platform ?? process.platform;
  const spawn = opts.spawn ?? nodeSpawn;
  const limits = NPM_LIMITS;
  return new Promise<void>((resolve, reject) => {
    // Cancelled before it started (while the cache was being prepared): an abort event will not come again.
    if (signal?.aborted) return reject(new Error('Canceled'));
    const tail = new LineTail(TAIL_LINES, MAX_LINE);
    // The last failed requests, for a stall's report: an ordinary failure is told by what npm said of it, never by a retry.
    const failed = new LineTail(2, MAX_LINE);
    let code: string | undefined;
    const take = (stderr: boolean) => (line: string) => {
      if (!line.trim()) return;
      if (PROGRESS.test(line)) return progressed();
      // An address's query can carry a signature that grants access (a private registry's tarball): never kept.
      if (HTTP.test(line)) return failed.write(`${line.replace(/(\w+:\/\/[^\s?#]+)[?#]\S*/g, '$1')}\n`);
      tail.write(`${line}\n`);
      // The first code npm printed is the run's, however much it writes after it.
      if (stderr) code ??= npmErrorCode(line);
      if (!stopping && !settled) opts.onLine(line);
    };
    const out = lines(take(false));
    const err = lines(take(true));
    // A Windows tools folder can be writable but too long to start npm in. Start on the same drive and
    // give npm its actual install folder before the command (and any user-supplied package arguments).
    const deep = workingDirectoryTooLong(opts.cwd, platform);
    const [script, ...args] = opts.args;
    if (deep) args.unshift(`--prefix=${opts.cwd}`);
    const child = spawn(opts.execPath, [...NPM_NODE_ARGS, script, ...args], {
      cwd: deep ? win32.parse(opts.cwd).root : opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: platform !== 'win32',
      windowsHide: true
    });
    let settled = false;
    let stopping: 'cancel' | 'stall' | null = null;
    // Once npm has exited, it can no longer stall: its exit code is how the run ended.
    let exited = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, fn: () => void) => {
      const t = setTimeout(() => (timers.delete(t), fn()), ms);
      if (!settled) timers.add(t);
      else clearTimeout(t);
      return t;
    };
    let stallTimer = later(limits.stallMs, () => stop('stall'));
    function progressed() {
      if (stopping || settled || exited) return;
      clearTimeout(stallTimer);
      timers.delete(stallTimer);
      stallTimer = later(limits.stallMs, () => stop('stall'));
    }
    const report = (from: LineTail) =>
      from
        .read()
        .filter((l) => !l.startsWith('… '))
        .join(' ');
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      signal?.removeEventListener('abort', onAbort);
      child.stdout?.removeAllListeners('data');
      child.stderr?.removeAllListeners('data');
      // A stopped run leaves nothing of its group behind (macOS and Linux; on Windows taskkill took the tree).
      if (stopping && platform !== 'win32' && child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* gone */
        }
      }
      if (error) reject(error);
      else resolve();
    };
    /** How the run ended: by the cancel or the stall that stopped it, else by npm's exit code. */
    const conclude = (exit: number | null) => {
      if (settled) return;
      out.end();
      err.end();
      if (signal?.aborted || stopping === 'cancel') return settle(new Error('Canceled'));
      const said = report(tail);
      if (stopping === 'stall') {
        const last = [said, report(failed)].filter(Boolean).join(' ');
        const minutes = Math.round(limits.stallMs / 60_000);
        return settle(
          Object.assign(
            new Error(
              `npm made no progress for ${minutes} minute${minutes === 1 ? '' : 's'}, so it was stopped.${last ? ` Its last output: ${last}` : ''}`
            ),
            { code: NPM_STALLED }
          )
        );
      }
      if (exit === 0) return settle();
      settle(Object.assign(new Error(`Installing dependencies failed (exit ${exit}). ${said}`.trim()), { code }));
    };
    function stop(why: 'cancel' | 'stall') {
      if (stopping || settled) return;
      stopping = why;
      clearTimeout(stallTimer);
      timers.delete(stallTimer);
      // Armed first, so the deadlines hold whatever signalling meets.
      later(limits.graceMs, () => endTree(child, platform, 'SIGKILL', spawn));
      // Ended or not, a stopped run is no longer waited for.
      later(2 * limits.graceMs, () => conclude(null));
      endTree(child, platform, 'SIGTERM', spawn);
    }
    const onAbort = () => stop('cancel');
    signal?.addEventListener('abort', onAbort);
    recordPipeErrors(child, tail);
    child.stdout?.on('data', (d: string | Buffer) => out.write(d));
    child.stderr?.on('data', (d: string | Buffer) => err.write(d));
    // One that never started fails; a stopping one that cannot be signalled is still given up on by the limits above.
    child.on('error', (e) => {
      if (!stopping) settle(e);
    });
    // Once its output has all arrived; or a moment after npm exits, when something it started still holds its output.
    child.on('close', (exit) => conclude(exit));
    child.on('exit', (exit) => {
      exited = true;
      clearTimeout(stallTimer);
      timers.delete(stallTimer);
      later(limits.drainMs, () => conclude(exit));
    });
  });
}
