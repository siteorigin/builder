import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMainLog, type MainLog } from './main-log';

/**
 * A developer's trace of the app (in logs/ beside main.log, in the app's own data folder, never a project's or the
 * source's): what it does step by step, so a problem that shows no error (an open that never finishes, a preview that
 * never shows) can be read back afterwards. Nothing is sent anywhere. On in a build run from the source and with
 * Developer mode on (index.ts). Each traced launch writes its own file, named for when its trace started
 * (trace-2026-11-28T15-44-08-135Z.log), and the last few are kept, so launching again to look into a hang leaves the
 * hang's record. Past its size threshold a launch's file moves aside to `.1` (replacing the one before), so each launch
 * kept has two files of about that size at most (more only if the file cannot be moved). A launch that does not trace
 * touches none of them.
 *
 * Each line is one synchronous append (main-log.ts), so the last steps before a hang or a crash are in it, timed from
 * the start: `2026-11-28T15:44:08.135Z [trace] +1203ms open: …`. While tracing, a main process that could not run
 * its timers on time says so (`stall: …`), which tells it apart from a worker that was slow to answer. Lines carry folders,
 * names, states and timings, never what a project's pages or an AI chat say. Until startTrace runs (a unit test, a
 * worker), trace does nothing.
 */

/** How many launches' traces are kept, this one's included. */
const KEPT_LAUNCHES = 3;
/** How often the stall watch looks at the event loop, and how late it has to run to say so. */
const STALL_TICK_MS = 50;
const STALL_MS = 250;
/** A launch's trace, or the part of it moved aside; the first group is the launch. */
const TRACE_NAME = /^trace-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)\.log(?:\.1)?$/;

let log: MainLog | null = null;
/** This launch's trace file, once it has started one. */
let launchFile: string | null = null;
let began = Date.now();
let watch: ReturnType<typeof setInterval> | null = null;
let stallClock = () => performance.now();

export interface TraceOptions {
  /** Past this size the file moves aside (default 2 MiB). */
  maxBytes?: number;
  now?: () => Date;
  /** The clock the stall watch reads, in ms (default performance.now, which a changed system time does not move). */
  clock?: () => number;
  /** Carry on in this launch's file, if it has one (tracing turned off and on again keeps it). */
  resumed?: boolean;
}

/** Remove the traces in `dir` of all but the newest launches, leaving room for `current`. What cannot be removed stays. */
function prune(dir: string, current: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const files = names.flatMap((name) => {
    const launch = TRACE_NAME.exec(name)?.[1];
    return launch && !current.includes(launch) ? [{ name, launch }] : [];
  });
  const kept = new Set([...new Set(files.map((f) => f.launch))].sort().slice(-(KEPT_LAUNCHES - 1)));
  for (const f of files) {
    if (kept.has(f.launch)) continue;
    try {
      rmSync(join(dir, f.name), { force: true });
    } catch {
      // One that cannot be removed is tried again next launch.
    }
  }
}

/** Whether `file` has anything in it: false for one that could not be written. */
function written(file: string): boolean {
  try {
    const found = statSync(file);
    return found.isFile() && found.size > 0;
  } catch {
    return false;
  }
}

/**
 * Say when the event loop ran a tick much later than it was due: something held the main process, or the system did
 * not run it. A hang the process never comes out of leaves no such line, only the last step before it.
 */
function watchStalls(): void {
  let last = stallClock();
  watch = setInterval(() => {
    const now = stallClock();
    const late = now - last - STALL_TICK_MS;
    last = now;
    if (late >= STALL_MS) trace('stall', `the main process's event loop ran ${Math.round(late)}ms late`);
  }, STALL_TICK_MS);
  watch.unref?.();
}

/** Stop watching for stalls while the computer sleeps: the clock runs on, and the sleep would read as one. */
export function pauseStallWatch(): void {
  if (watch) clearInterval(watch);
  watch = null;
}

/** Watch again, from now, if a trace is being written. */
export function resumeStallWatch(): void {
  pauseStallWatch();
  if (log) watchStalls();
}

/** Start tracing into a new file for this launch in `dir`, or `resumed` into the one it has. Returns the file. */
export function startTrace(dir: string, { maxBytes = 2 * 1024 * 1024, now = () => new Date(), clock = () => performance.now(), resumed = false }: TraceOptions = {}): string {
  stopTrace();
  const at = now();
  const again = resumed && launchFile !== null;
  if (!again) {
    launchFile = join(dir, `trace-${at.toISOString().replace(/[:.]/g, '-')}.log`);
    began = at.getTime();
  }
  const file = launchFile!;
  log = createMainLog({ file, maxBytes, maxEntry: 2000, now });
  log.write('trace', `+${at.getTime() - began}ms trace: ${again ? 'resumed' : 'started'}`);
  // Only once this launch's file has its first line: one that cannot be written (a full disk) costs no earlier trace.
  if (!again && written(file)) prune(dir, file);
  stallClock = clock;
  watchStalls();
  return file;
}

/** Whether a trace is being written. */
export const tracing = (): boolean => log !== null;

/** One step, under `area` (open, ipc, preview, editor…). Formatted as console.log formats its arguments. */
export function trace(area: string, ...args: unknown[]): void {
  if (!log) return;
  log.write('trace', `+${Date.now() - began}ms ${area}:`, ...args);
}

/** Stop tracing and the stall watch: what was written stays. */
export function stopTrace(): void {
  pauseStallWatch();
  log = null;
}

/** An error's message, for a trace line: never throws, whatever was thrown. */
export function traced(e: unknown): string {
  try {
    return e instanceof Error ? String(e.message) : String(e);
  } catch {
    return 'an error that cannot be shown';
  }
}
