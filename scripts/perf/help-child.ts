/**
 * What `npm run perf:help` measures, in a process of its own (help-bench.ts starts it): the app's own Help service
 * (src/main/help/service.ts) over the built task thread and the Help files of a build, on Electron's binary run as
 * Node, so V8 and Node are the app's. Bundled by esbuild into `.tmp/perf/`, since the app's modules import by alias.
 *
 * It takes a config file's path, and writes what it saw as numbers alone: no query, article or section reference.
 *
 * - `measure`: the times and the memory of a session of use, with nothing added to the thread or to the main isolate.
 * - `checks`: the same service with every read of a Help file counted on both sides and heap snapshots of both, which
 *   cost time and memory of their own, so no time or memory of this run is reported but what the thread holds live.
 * - `quit-idle` and `quit-busy`: the parent times how long the process takes to end.
 */
import { execFile } from 'node:child_process';
import { createWriteStream, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { basename, join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { setFlagsFromString, writeHeapSnapshot } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { Worker } from 'node:worker_threads';
import type { HelpSearchHit } from '@shared/help-docs/types';
import { createHelpService, HelpServiceError } from '../../src/main/help/service';
import { spawnThread } from '../../src/main/thread-pool';
import type { ChecksResult, ChildConfig, Counts, MeasureResult, Reading, ThreadMemory } from './help-bench';
import { parseFootprints } from './memory';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8')) as ChildConfig;

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** Every thread the service has started, dropped once it has exited, so nothing here keeps one. */
const live = new Set<Worker>();
const exits: Array<() => void> = [];
const counts: Counts = { starts: 0, exits: 0, dispatched: 0 };
const now = (): Counts => ({ ...counts });
/** Threads told to end, and what to do once, in the same turn, when a search is next sent: no answer can have come yet. */
let terminated = 0;
let onDispatch: ((thread: Worker) => void) | null = null;

function makeService(idleMs?: number) {
  return createHelpService({
    resources: { dir: config.dir, appVersion: config.appVersion },
    idleMs,
    spawn: () => {
      const { probe } = config;
      const thread = spawnThread(
        config.worker,
        probe ? { execArgv: ['--require', probe], workerData: { reads: threadReads.buffer, files: config.files } } : {}
      ) as Worker;
      counts.starts++;
      live.add(thread);
      const post = thread.postMessage.bind(thread);
      thread.postMessage = (...args: Parameters<Worker['postMessage']>) => {
        counts.dispatched++;
        post(...args);
        const act = onDispatch;
        onDispatch = null;
        act?.(thread);
      };
      const terminate = thread.terminate.bind(thread);
      thread.terminate = () => {
        terminated++;
        return terminate();
      };
      thread.once('exit', () => {
        counts.exits++;
        live.delete(thread);
        for (const done of exits.splice(0)) done();
      });
      return thread;
    }
  });
}

/** Reads of each Help file (`config.files`) by the threads, all of them together, and by this isolate. */
const threadReads = new Int32Array(new SharedArrayBuffer(4 * config.files.length));
const mainReads = new Int32Array(new SharedArrayBuffer(4 * config.files.length));

/** Every thread gone: at once if none is left. */
const allExited = async () => {
  while (live.size) await new Promise<void>((done) => exits.push(done));
};

/** Collected twice, a turn of the event loop apart, so what the first pass's finalizers let go of goes too. */
async function collect() {
  for (let i = 0; i < 2; i++) {
    await sleep(20);
    gc();
  }
}

/** The process's physical footprint, which on macOS leaves out pages handed back to the system (memory.ts); null elsewhere. */
function footprint(): Promise<number | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((done) =>
    execFile('/usr/bin/top', ['-l', '1', '-s', '0', '-pid', String(process.pid), '-stats', 'pid,mem'], { timeout: 10_000 }, (err, out) =>
      done(err ? null : (parseFootprints(out).get(process.pid) ?? null))
    )
  );
}

async function reading(): Promise<Reading> {
  await collect();
  const { heapUsed, external, arrayBuffers, rss } = process.memoryUsage();
  return { heapUsed, external, arrayBuffers, rss, footprint: await footprint() };
}

/** What the one live thread's isolate holds, as V8 counts it. */
async function threadMemory(): Promise<ThreadMemory> {
  const [thread] = live;
  if (!thread) throw new Error('The search thread ended before its memory was read: give it a longer --idle.');
  const s = await thread.getHeapStatistics();
  return { heapUsed: s.used_heap_size, heapTotal: s.total_heap_size, external: s.external_memory };
}

const timed = async <T>(work: () => Promise<T>): Promise<[number, T]> => {
  const t = performance.now();
  const value = await work();
  return [performance.now() - t, value];
};

/** The longest the event loop was held up while `work` ran, in ms, beyond the monitor's own period. */
async function longestDelay(work: () => Promise<unknown>): Promise<number> {
  const monitor = monitorEventLoopDelay({ resolution: 1 });
  monitor.enable();
  await sleep(10);
  monitor.reset();
  await work();
  // A delay is recorded by the tick after it.
  await sleep(5);
  monitor.disable();
  return Math.max(0, monitor.max / 1e6 - 1);
}

/** Runs `work` sampling the process's RSS every 5 ms, and gives the highest seen. */
async function peakRss(work: () => Promise<unknown>): Promise<number> {
  let peak = process.memoryUsage.rss();
  const sample = () => (peak = Math.max(peak, process.memoryUsage.rss()));
  const timer = setInterval(sample, 5);
  try {
    await work();
    sample();
  } finally {
    clearInterval(timer);
  }
  return peak;
}

/** How many answers were not exactly the sections the parent found for the same query in the same files. */
let wrong = 0;
const check = (text: string, hits: HelpSearchHit[]) => {
  if (hits.map((h) => h.ref).join('\n') !== config.expected[text].join('\n')) wrong++;
};

const { cold, warm, overlapping } = config.queries;

async function measure(): Promise<MeasureResult> {
  // The first reading loads what readings themselves need.
  await reading();
  const baseline = await reading();
  const help = makeService(config.idleMs);
  const search = async (text: string) => {
    const [ms, hits] = await timed(() => help.search({ text, locale: 'en' }));
    check(text, hits);
    return ms;
  };

  const [listMs, sections] = await timed(() => help.list('en'));
  const [readMs, read] = await timed(() => help.read(config.ref, 'en'));
  if (!sections.length || read.status !== 'ok') wrong++;
  const articles = await reading();
  const afterArticles = now();

  // Before the first search, so no thread's idle time runs out meanwhile.
  const idleDelayMs = await longestDelay(() => sleep(150));
  let coldMs = 0;
  let coldDelayMs = 0;
  const peakRssBytes = await peakRss(async () => {
    coldDelayMs = await longestDelay(async () => (coldMs = await search(cold)));
  });
  const threadAfterCold = await threadMemory();
  const warmMs: number[] = [];
  for (let i = 0; i < config.warm; i++) warmMs.push(await search(warm[i % warm.length]));
  const afterWarm = now();
  const overlapMs = Math.max(...(await Promise.all([overlapping[0], overlapping[0], ...overlapping].map(search))));
  const afterOverlap = now();
  const threadAfterWarm = await threadMemory();
  const rss = process.memoryUsage.rss();
  const held = await footprint();
  // Only while the thread is still there: a slow `top` can outlast the idle time.
  const searching = { rss, footprint: live.size ? held : null };

  // The last thing sent to the thread was its heap statistics, which the idle time doesn't count.
  await allExited();
  const idle = await reading();
  const afterIdle = now();

  const reloadMs: number[] = [];
  const cycles: Reading[] = [];
  for (let i = 0; i < config.cycles; i++) {
    reloadMs.push(await search(cold));
    await allExited();
    cycles.push(await reading());
  }
  const afterCycles = now();
  help.stop();
  return {
    wrong,
    listMs,
    readMs,
    coldMs,
    coldDelayMs,
    idleDelayMs,
    warmMs,
    overlapMs,
    reloadMs,
    baseline,
    articles,
    searching,
    peakRssBytes,
    // Kibibytes, the highest of the process's life.
    maxRssBytes: process.resourceUsage().maxRSS * 1024,
    idle,
    cycles,
    threadAfterCold,
    threadAfterWarm,
    counts: { afterArticles, afterWarm, afterOverlap, afterIdle, afterCycles }
  };
}

async function checks(): Promise<ChecksResult> {
  // The same probe the threads load, counting this isolate's own reads.
  const { count } = process.getBuiltinModule('node:module').createRequire(import.meta.url)(config.probe!) as {
    count(reads: Int32Array, files: string[]): void;
  };
  count(mainReads, config.files);
  // The first thread is ended by hand, since on a busy machine its snapshot can outlast any short idle time.
  const first = makeService();
  let help = first;
  const search = async (text: string) => check(text, await help.search({ text, locale: 'en' }));
  const taken = () => ({ thread: [...threadReads], main: [...mainReads] });
  const snapshot = (name: string) => join(config.work, `${name}.heapsnapshot`);

  await help.list('en');
  await help.read(config.ref, 'en');
  await collect();
  writeHeapSnapshot(snapshot('main-before'));
  const before = process.memoryUsage().arrayBuffers;
  const afterArticles = { counts: now(), reads: taken() };

  await Promise.all([search(cold), search(cold)]);
  const afterCold = { counts: now(), reads: taken() };
  // With the files gone, only a thread that keeps what it loaded can answer.
  const away = `${config.dir}-away`;
  renameSync(config.dir, away);
  for (const text of warm) await search(text);
  renameSync(away, config.dir);
  // Taken while the thread is live, which it also collects: what is left is what it holds.
  const [thread] = live;
  await pipeline(await thread.getHeapSnapshot(), createWriteStream(snapshot('thread')));
  const held = await threadMemory();
  const afterWarm = { counts: now(), reads: taken() };
  first.stop();
  await allExited();

  help = makeService(config.idleMs);
  for (let i = 0; i < config.cycles; i++) {
    await search(cold);
    // As the service is really used, before its first idle exit.
    if (!i) for (const text of warm) await search(text);
    await allExited();
  }
  const afterCycles = { counts: now(), reads: taken() };
  // After nothing but ordinary idle exits: a failure's cleanup could let go of what they kept.
  await collect();
  writeHeapSnapshot(snapshot('main-after'));
  const arrayBufferGrowth = process.memoryUsage().arrayBuffers - before;

  // A build's index gone missing, then back: the failed thread ends, and the next search starts one and loads once.
  const index = join(config.dir, 'index.json');
  renameSync(index, `${index}-away`);
  const refused = await help.search({ text: cold, locale: 'en' }).then(
    () => false,
    (e: unknown) => e instanceof HelpServiceError && e.code === 'unavailable'
  );
  const afterFailure = now();
  renameSync(`${index}-away`, index);
  const readsBeforeRetry = taken();
  await search(cold);
  const afterRetry = { counts: now(), reads: taken() };
  // A thread lost while it loads, and the search after it.
  await allExited();
  onDispatch = (thread) => void thread.terminate();
  const lost = help.search({ text: warm[0], locale: 'en' }).then(
    () => false,
    (e: unknown) => e instanceof HelpServiceError && e.code === 'unavailable'
  );
  const crashed = await lost;
  await search(cold);
  const afterCrash = { counts: now(), reads: taken() };
  await allExited();
  const end = now();
  help.stop();
  return {
    wrong,
    refused,
    crashed,
    held,
    arrayBufferGrowth,
    afterArticles,
    afterCold,
    afterWarm,
    afterCycles,
    afterFailure,
    readsBeforeRetry,
    afterRetry,
    afterCrash,
    end
  };
}

/** Tells the parent, at once, that the process should now end. */
const done = () => void writeSync(1, 'done\n');

if (config.mode === 'measure' || config.mode === 'checks') {
  // An idle thread and its timer hold no process open, so this run does while it waits for them.
  const open = setInterval(() => undefined, 60_000);
  writeFileSync(config.out, JSON.stringify(await (config.mode === 'measure' ? measure() : checks())));
  clearInterval(open);
} else if (config.mode === 'quit-idle') {
  // With its real three idle minutes and nobody to stop it: a thread waiting them out must not hold the process.
  await makeService().search({ text: cold, locale: 'en' });
  done();
} else if (config.mode === 'quit-busy') {
  const help = makeService();
  const answer = help.search({ text: cold, locale: 'en' }).then(
    () => 'answered',
    (e: unknown) => (e instanceof HelpServiceError ? e.code : 'failed')
  );
  // Stopped as its thread is sent the search, as `will-quit` stops it: once the pool has finished sending, which would
  // otherwise end the thread itself.
  onDispatch = () =>
    queueMicrotask(() => {
      done();
      help.stop();
    });
  writeFileSync(config.out, JSON.stringify({ answer: await answer, terminated }));
} else throw new Error(`${basename(process.argv[1])}: unknown mode`);
