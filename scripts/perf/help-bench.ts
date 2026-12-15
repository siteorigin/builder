/**
 * What searching Studio Help costs and what it leaves behind (#5813), measured offline on a build: `runHelpBench`
 * starts help-child.ts in fresh processes and judges what they saw. `npm run perf:help` (help.ts) is its command, and
 * scripts/perf/README.md ("Help search") says what each figure is.
 *
 * Only facts that hold on any machine fail a run (`helpProblems`): threads started and ended, files read, the sections
 * found, what is left in the main isolate, and processes that end. Times and memory are reported beside their targets.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, cpus, loadavg, platform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { HELP_PART_FILES, HELP_MANIFEST_FILE } from '@shared/help-docs/package';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_SEMANTIC_FILES } from '@shared/help-docs/semantic';
import { loadHelpEngine } from '../../src/main/help/engine';
import { openHelp } from '../../src/main/help/resources';
import { specifiers } from './static';
import { appVersion, buildHelp, HELP_SOURCE_DIR, readHelpSources } from '../help-build';

const ROOT = resolve(import.meta.dirname, '../..');

/** The issue's first targets: measured against on a named machine, never a reason to fail. */
export const HELP_TARGETS = { packageBytes: 10_000_000, coldMs: 200, warmMs: 30 } as const;

/** Every file of an installed Help, and which of them only search reads. */
export const HELP_FILES = [HELP_MANIFEST_FILE, ...Object.values(HELP_PART_FILES), ...Object.values(HELP_SEMANTIC_FILES)];
const READER_FILES: string[] = [HELP_MANIFEST_FILE, HELP_PART_FILES.content];
const isSearchOnly = (file: string) => !READER_FILES.includes(file);
/** As the read probe names them. */
const baseName = (file: string) => file.split('/').pop()!;

/**
 * The questions asked, which no report holds. The cold one shares too few words with any section for the keyword
 * ranking alone to give the same answer, so a thread whose semantic data failed to load answers it wrongly.
 */
const QUERIES = {
  cold: 'bring across my old blog',
  warm: ['do my WordPress plugins still work afterwards', 'Saved versions', 'WXR', 'go back to how the site looked yesterday', 'pictures'],
  overlapping: ['replace a picture', 'where are my versions kept']
};
const READ_REF = 'importing.wordpress#pictures';

export interface ChildConfig {
  mode: 'measure' | 'checks' | 'quit-idle' | 'quit-busy';
  /** The Help files, a copy of its own to move and damage. */
  dir: string;
  /** A folder for its snapshots, and the file its result goes to. */
  work: string;
  out: string;
  appVersion: string;
  /** The built out/main/thread-worker.js. */
  worker: string;
  /** The read probe (help-probe.cjs), for `checks` alone, and the names it counts. */
  probe?: string;
  files: string[];
  idleMs: number;
  cycles: number;
  warm: number;
  queries: typeof QUERIES;
  /** The sections each query finds in these files, best first. */
  expected: Record<string, string[]>;
  ref: string;
}

/** Threads started and exited, and searches sent to them. */
export interface Counts {
  starts: number;
  exits: number;
  dispatched: number;
}

/** The main isolate's live memory after a collection, and what the system says the whole process holds. */
export interface Reading {
  heapUsed: number;
  /** Memory outside its heap that its objects hold, `arrayBuffers` among it. */
  external: number;
  arrayBuffers: number;
  rss: number;
  /** macOS alone: the physical footprint. */
  footprint: number | null;
}

/** A thread's own isolate: `heapTotal` is what V8 has taken for it, garbage and room to grow included. */
export interface ThreadMemory {
  heapUsed: number;
  heapTotal: number;
  external: number;
}

export interface MeasureResult {
  wrong: number;
  listMs: number;
  readMs: number;
  coldMs: number;
  /** The longest the main event loop was held up during the cold search, and over as long with nothing to do. */
  coldDelayMs: number;
  idleDelayMs: number;
  warmMs: number[];
  overlapMs: number;
  reloadMs: number[];
  baseline: Reading;
  articles: Reading;
  searching: { rss: number; footprint: number | null };
  peakRssBytes: number;
  maxRssBytes: number;
  idle: Reading;
  cycles: Reading[];
  threadAfterCold: ThreadMemory;
  threadAfterWarm: ThreadMemory;
  counts: Record<'afterArticles' | 'afterWarm' | 'afterOverlap' | 'afterIdle' | 'afterCycles', Counts>;
}

/** Reads of each Help file so far, in `HELP_FILES` order, by every thread together and by the main isolate. */
export interface Reads {
  thread: number[];
  main: number[];
}
interface Seen {
  counts: Counts;
  reads: Reads;
}

export interface ChecksResult {
  wrong: number;
  /** A search with its index missing, and one whose thread was lost, were each answered `unavailable`. */
  refused: boolean;
  crashed: boolean;
  /** What the thread holds once everything is loaded and its garbage collected. */
  held: ThreadMemory;
  /** The main isolate's array buffers after the last ordinary idle exit, less those before the first search. */
  arrayBufferGrowth: number;
  afterArticles: Seen;
  afterCold: Seen;
  afterWarm: Seen;
  afterCycles: Seen;
  afterFailure: Counts;
  readsBeforeRetry: Reads;
  afterRetry: Seen;
  afterCrash: Seen;
  end: Counts;
}

/** Search data found in the main isolate's and the thread's heap snapshots (`countMarkers`). */
export interface Markers {
  /** In the thread while it is loaded: the proof that a snapshot shows them. */
  thread: { tokenizer: number; index: number };
  /** In the main isolate after its last ordinary idle exit, and not before the first search. */
  main: { tokenizer: number; index: number };
  /** Search files whose text the main isolate still has whole, unparsed. */
  texts: number;
}

/** How a process told to stop, or left alone, ended: its exit code, and how long after it had nothing more to do. */
export interface Quit {
  code: number | null;
  ms: number | null;
  answer?: string;
  /** Threads the service told to end. */
  terminated?: number;
}

export interface CorpusResult {
  name: string;
  articles: number;
  sections: number;
  /** Each Help file's size, in `HELP_FILES` order. */
  fileBytes: number[];
  trials: MeasureResult[];
  checks: ChecksResult;
  checkCycles: number;
  markers: Markers;
  quitIdle: Quit;
  quitBusy: Quit;
}

// ---------------------------------------------------------------------------
// Judging
// ---------------------------------------------------------------------------

/** A search thread idle on its three minutes, or still loading, may hold the process this long at most. */
const QUIT_MS = 10_000;
/** The fewest pieces of each kind of search data a snapshot of the thread must show for the main isolate's to mean anything. */
const MARKERS_NEEDED = 20;

const mib = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
const live = (r: Reading) => r.heapUsed + r.external;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Everything in `result` that should hold on any machine and does not. */
export function helpProblems(result: CorpusResult): string[] {
  const problems: string[] = [];
  const expect = (ok: boolean, problem: string) => void (ok || problems.push(problem));
  const counted = (at: string, got: Counts, want: Counts) =>
    expect(
      got.starts === want.starts && got.exits === want.exits && got.dispatched === want.dispatched,
      `${at}: ${got.starts} threads started, ${got.exits} ended and ${got.dispatched} searches sent, not ${want.starts}, ${want.exits} and ${want.dispatched}`
    );

  result.trials.forEach((t, i) => {
    const at = (phase: string) => `trial ${i + 1}, ${phase}`;
    const cycles = t.cycles.length;
    const warm = 1 + t.warmMs.length;
    const overlapped = warm + QUERIES.overlapping.length;
    expect(t.wrong === 0, `${at('searches')}: ${t.wrong} answers were not the sections expected`);
    counted(at('after listing and reading'), t.counts.afterArticles, { starts: 0, exits: 0, dispatched: 0 });
    counted(at('after the warm searches'), t.counts.afterWarm, { starts: 1, exits: 0, dispatched: warm });
    counted(at('after searches at once'), t.counts.afterOverlap, { starts: 1, exits: 0, dispatched: overlapped });
    counted(at('once idle'), t.counts.afterIdle, { starts: 1, exits: 1, dispatched: overlapped });
    counted(at(`after ${cycles} more loads`), t.counts.afterCycles, {
      starts: 1 + cycles,
      exits: 1 + cycles,
      dispatched: overlapped + cycles
    });
    // Anything kept from each load would add at least what a loaded thread holds live, each time.
    const { held } = result.checks;
    if (cycles > 1) {
      const grown = live(t.cycles[cycles - 1]) - live(t.cycles[0]);
      expect(
        grown < held.heapUsed + held.external,
        `${at(`over ${cycles} loads`)}: the main isolate grew by ${mib(grown)}, as much as a loaded thread holds`
      );
    }
  });

  const c = result.checks;
  expect(c.wrong === 0, `checks: ${c.wrong} answers were not the sections expected`);
  counted('checks, after listing and reading', c.afterArticles.counts, { starts: 0, exits: 0, dispatched: 0 });
  counted('checks, two callers at once', c.afterCold.counts, { starts: 1, exits: 0, dispatched: 1 });
  const loaded = (at: string, reads: Reads, loads: number) =>
    reads.thread.forEach((n, i) => expect(n === loads, `${at}: the threads read ${HELP_FILES[i]} ${n} times, not ${loads}`));
  loaded('checks, after listing and reading', c.afterArticles.reads, 0);
  loaded('checks, two callers at once', c.afterCold.reads, 1);
  loaded('checks, after the warm searches', c.afterWarm.reads, 1);
  counted('checks, after the warm searches', c.afterWarm.counts, { starts: 1, exits: 0, dispatched: 1 + QUERIES.warm.length });
  loaded('checks, after reloads', c.afterCycles.reads, 1 + result.checkCycles);
  expect(c.afterCycles.counts.starts === 1 + result.checkCycles, 'checks: a reload did not start exactly one thread');
  expect(c.refused, 'checks: a search with no index was not answered as unavailable');
  expect(c.crashed, 'checks: a search whose thread was lost was not answered as unavailable');
  const { starts } = c.afterCycles.counts;
  expect(c.afterFailure.starts === starts + 1, 'checks: the search with no index did not start exactly one thread');
  expect(c.afterRetry.counts.starts === starts + 2, 'checks: the retry did not start exactly one thread');
  expect(c.afterRetry.counts.exits === starts + 1, 'checks: the failed thread had not ended when its retry was answered');
  c.afterRetry.reads.thread.forEach((n, i) => {
    const more = n - c.readsBeforeRetry.thread[i];
    expect(more === 1, `checks, the retry: its thread read ${HELP_FILES[i]} ${more} times, not once`);
  });
  expect(c.afterCrash.counts.starts === starts + 4, 'checks: the lost thread and the one after it were not one start each');
  expect(c.end.exits === c.end.starts, `checks: ${c.end.starts - c.end.exits} threads were left at the end`);

  // The lost thread may or may not have got as far as reading.
  c.afterCrash.reads.thread.forEach((n, i) => {
    const more = n - c.afterRetry.reads.thread[i];
    expect(more === 1 || more === 2, `checks, after a lost thread: ${HELP_FILES[i]} was read ${more} times, not once`);
  });
  c.afterCrash.reads.main.forEach((n, i) =>
    expect(!isSearchOnly(HELP_FILES[i]) || n === 0, `checks: the main isolate read ${HELP_FILES[i]}, which only search needs`)
  );
  expect(sum(c.afterArticles.reads.main) > 0, 'checks: no read of the main isolate was counted, so the probe sees nothing');
  for (const kind of ['tokenizer', 'index'] as const) {
    expect(
      result.markers.thread[kind] >= MARKERS_NEEDED,
      `checks: only ${result.markers.thread[kind]} entries of the ${kind} were found in the loaded thread, too few to look for in the main isolate`
    );
    expect(result.markers.main[kind] === 0, `checks: ${result.markers.main[kind]} entries of the ${kind} were left in the main isolate`);
  }
  expect(result.markers.texts === 0, `checks: the main isolate kept the text of ${result.markers.texts} search files`);
  const smallest = Math.min(...Object.values(HELP_SEMANTIC_FILES).map((f) => result.fileBytes[HELP_FILES.indexOf(f)]));
  expect(
    c.arrayBufferGrowth < smallest,
    `checks: the main isolate kept ${mib(c.arrayBufferGrowth)} of buffers, as much as a semantic file`
  );

  for (const [what, quit] of [
    ['left idle', result.quitIdle],
    ['stopped during a load', result.quitBusy]
  ] as const)
    expect(
      quit.code === 0 && quit.ms !== null && quit.ms < QUIT_MS,
      `a process ${what} did not end by itself within ${QUIT_MS / 1000} s (exit ${quit.code})`
    );
  expect(result.quitBusy.terminated === 1, 'stopping during a load did not end the thread');
  expect(result.quitBusy.answer === 'stopped', `a search under way on quitting was answered ${result.quitBusy.answer}, not stopped`);
  return problems;
}

/**
 * How many of `candidates` (strings that only search data holds) each heap snapshot has as a string of its own. Those
 * the main isolate had before any search (a word of Node's own) prove nothing and are left out.
 */
export function countMarkers(
  candidates: Record<'tokenizer' | 'index', string[]>,
  heaps: Record<'before' | 'thread' | 'after', ReadonlySet<string>>,
  texts: string[] = []
): Markers {
  const count = (kind: 'tokenizer' | 'index') => {
    const found = candidates[kind].filter((s) => heaps.thread.has(s) && !heaps.before.has(s));
    return { thread: found.length, main: found.filter((s) => heaps.after.has(s)).length };
  };
  const [tokenizer, index] = [count('tokenizer'), count('index')];
  return {
    thread: { tokenizer: tokenizer.thread, index: index.thread },
    main: { tokenizer: tokenizer.main, index: index.main },
    // A snapshot gives only the start of a long string.
    texts: texts.filter((t) => [...heaps.after].some((s) => s.startsWith(t.slice(0, 200)))).length
  };
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** The run as Markdown tables: medians over the trials, each with its range. */
export function helpReport(run: HelpBenchRun): string {
  const { machine: m, runtime: r, options: o } = run;
  const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
  const spread = (xs: number[], show: (x: number) => string) =>
    `${show(median(xs))} (${show(Math.min(...xs))} to ${show(Math.max(...xs))})`;
  const ms = (x: number) => `${x.toFixed(x < 10 ? 2 : 0)} ms`;
  const ended = (q: Quit) => (q.code === 0 && q.ms !== null ? `by itself in ${ms(q.ms)}` : `wrongly (exit ${q.code})`);
  const lines = [
    `${m.cpu}, ${m.cores} cores, ${mib(m.memoryBytes)}, ${m.os} ${m.arch}, load ${m.loadAverage.toFixed(1)}. Electron ${r.electron} (Node ${r.node}, V8 ${r.v8}).`,
    `Medians of ${o.trials} trials (lowest to highest), each a fresh process that loads search ${1 + o.cycles} times.`
  ];
  for (const c of run.corpora) {
    const times = (pick: (t: MeasureResult) => number[]) => spread(c.trials.flatMap(pick), ms);
    const memory = (pick: (t: MeasureResult) => number | null) => {
      const xs = c.trials.map(pick).filter((x) => x !== null);
      return xs.length ? spread(xs, mib) : 'not read here';
    };
    const last = (t: MeasureResult) => t.cycles[t.cycles.length - 1];
    const minus = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
    const footprint = (pick: (t: MeasureResult) => number | null) => memory((t) => minus(pick(t), t.baseline.footprint));
    const bytes = (files: string[]) => sum(files.map((f) => c.fileBytes[HELP_FILES.indexOf(f)]));
    const row = (...cells: string[]) => `| ${cells.join(' | ')} |`;
    lines.push(
      `\n### ${c.name}: ${c.articles} articles, ${c.sections} sections\n`,
      row('Package and time', 'Measured', 'Target'),
      row('---', '---', '---'),
      row('Help files in the package', mb(bytes(HELP_FILES)), `under ${mb(HELP_TARGETS.packageBytes)}`),
      row('Of those, read by search alone', mb(bytes(HELP_FILES.filter(isSearchOnly))), ''),
      row('Search thread’s code', mb(run.codeBytes), ''),
      row(
        'List every section',
        times((t) => [t.listMs]),
        ''
      ),
      row(
        'Read one section',
        times((t) => [t.readMs]),
        ''
      ),
      row(
        'Cold search, first of the process',
        times((t) => [t.coldMs]),
        `${HELP_TARGETS.coldMs} ms`
      ),
      row(
        'Cold search, after an idle exit',
        times((t) => t.reloadMs),
        `${HELP_TARGETS.coldMs} ms`
      ),
      row(
        'Warm search',
        times((t) => t.warmMs),
        `${HELP_TARGETS.warmMs} ms`
      ),
      row(
        `Slowest of ${QUERIES.overlapping.length + 2} searches at once`,
        times((t) => [t.overlapMs]),
        ''
      ),
      row(
        'Longest hold-up of the main event loop in a cold search',
        times((t) => [t.coldDelayMs]),
        ''
      ),
      row(
        'The same with nothing to do',
        times((t) => [t.idleDelayMs]),
        ''
      ),
      '',
      row('Live memory, after a collection', 'Measured'),
      row('---', '---'),
      row(
        'Main isolate at the start',
        memory((t) => live(t.baseline))
      ),
      row(
        'Its change after listing and reading',
        memory((t) => live(t.articles) - live(t.baseline))
      ),
      row(
        'Its change after the first idle exit',
        memory((t) => live(t.idle) - live(t.baseline))
      ),
      row(
        `Its change over the next ${o.cycles} loads`,
        memory((t) => live(last(t)) - live(t.idle))
      ),
      row(
        'Its array buffers, change over the whole run',
        memory((t) => last(t).arrayBuffers - t.baseline.arrayBuffers)
      ),
      row('Search thread, loaded', mib(c.checks.held.heapUsed + c.checks.held.external)),
      row(
        'Search thread before any collection',
        memory((t) => t.threadAfterCold.heapUsed + t.threadAfterCold.external)
      ),
      '',
      row('What the system counts, more than at the start', 'Physical footprint', 'RSS'),
      row('---', '---', '---'),
      row(
        'Highest sampled around the first cold search',
        '',
        memory((t) => t.peakRssBytes - t.baseline.rss)
      ),
      row(
        'Thread loaded and idle',
        footprint((t) => t.searching.footprint),
        memory((t) => t.searching.rss - t.baseline.rss)
      ),
      row(
        'After the first idle exit',
        footprint((t) => t.idle.footprint),
        memory((t) => t.idle.rss - t.baseline.rss)
      ),
      row(
        `After ${o.cycles} more loads`,
        footprint((t) => last(t).footprint),
        memory((t) => last(t).rss - t.baseline.rss)
      ),
      '',
      `A process left with an idle thread ended ${ended(c.quitIdle)}, and one stopped during a load ${ended(c.quitBusy)}.`,
      `Of the search data, ${c.markers.thread.tokenizer} tokenizer and ${c.markers.thread.index} index entries were found in the loaded thread, and ${c.markers.main.tokenizer} and ${c.markers.main.index} of them in the main isolate at the end.`
    );
  }
  return lines.join('\n');
}

const snapshotStrings = (file: string): ReadonlySet<string> =>
  new Set((JSON.parse(readFileSync(file, 'utf8')) as { strings: string[] }).strings);

// ---------------------------------------------------------------------------
// A larger Help
// ---------------------------------------------------------------------------

/**
 * `count` made-up English articles of six sections each, the same every time: the published articles' own words in
 * another order, so the index and the postings grow as a longer manual's would.
 */
export function syntheticArticles(count: number, words: readonly string[]): Array<{ path: string; source: string }> {
  // mulberry32: small, and the same on every machine.
  let state = 5813;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const some = (n: number) => Array.from({ length: n }, () => words[Math.floor(random() * words.length)]).join(' ');
  return Array.from({ length: count }, (_, a) => ({
    path: `en/synthetic/article-${a + 1}.md`,
    source: [
      `---\nid: synthetic.article-${a + 1}\ntitle: ${some(3)} ${a + 1}\nsummary: ${some(8)}.\n---\n\n${some(40)}.`,
      ...Array.from({ length: 5 }, (_, s) => `## ${some(4)} {#part-${s + 1}}\n\n${some(60)}.\n\n${some(60)}.`)
    ].join('\n\n')
  }));
}

/** The published articles and `count` synthetic ones, compiled as a build compiles Help, into `dir`. */
function buildLargerHelp(count: number, source: string, dir: string): void {
  cpSync(join(HELP_SOURCE_DIR, 'en'), join(source, 'en'), { recursive: true });
  const words = new Set(readHelpSources(source).flatMap((f) => f.source.toLowerCase().match(/\b[a-z]{4,}\b/g) ?? []));
  const write = (file: string, data: string | Uint8Array) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  for (const { path, source: text } of syntheticArticles(count, [...words].sort())) write(join(source, path), text);
  const { files, assets } = buildHelp(source);
  for (const { file, text } of files) write(join(dir, file), text);
  for (const { file, bytes } of assets) write(join(dir, file), bytes);
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface HelpBenchOptions {
  trials: number;
  cycles: number;
  warm: number;
  idleMs: number;
  /** Also a Help with this many synthetic articles added; none at 0. */
  articles: number;
  progress?: (line: string) => void;
}

export interface HelpBenchRun {
  at: string;
  machine: Record<'cpu' | 'os' | 'arch', string> & { cores: number; memoryBytes: number; loadAverage: number };
  runtime: { electron: string; node: string; v8: string };
  /** The built code a search thread loads: its entry, its task and the chunks they share with the rest of the app. */
  codeBytes: number;
  options: Omit<HelpBenchOptions, 'progress'>;
  corpora: CorpusResult[];
}

/** The run could not start: something it needs is missing. */
export class HelpBenchSetupError extends Error {}

/** A process that hangs is ended this long after the idle times it waits out, and the run fails. */
const CHILD_MS = 10 * 60_000;

const childEnv = () => {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'USERPROFILE', 'LANG'];
  return { ...Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))), ELECTRON_RUN_AS_NODE: '1' };
};

/** Runs `args` on Electron as Node; gives its output, its exit code, and the time from its saying `done` to its end. */
function runElectron(
  electron: string,
  args: string[],
  limitMs = CHILD_MS
): Promise<{ out: string; code: number | null; afterDoneMs: number | null }> {
  return new Promise((done, fail) => {
    const child = spawn(electron, args, { env: childEnv(), stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    let spoke: number | null = null;
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('done\n')) spoke ??= performance.now();
    });
    const watchdog = setTimeout(() => child.kill('SIGKILL'), limitMs);
    child.once('error', fail);
    let exited = 0;
    child.once('exit', () => (exited = performance.now()));
    child.once('close', (code) => {
      clearTimeout(watchdog);
      done({ out, code, afterDoneMs: spoke === null ? null : exited - spoke });
    });
  });
}

/** The bytes of `entries` and everything in the build they import statically, each file once. */
function codeBytes(entries: string[]): number {
  const seen = new Set(entries);
  let bytes = 0;
  for (const file of seen) {
    const source = readFileSync(file, 'utf8');
    bytes += Buffer.byteLength(source);
    for (const s of specifiers(source).imports) if (s.startsWith('.')) seen.add(resolve(dirname(file), s));
  }
  return bytes;
}

export async function runHelpBench(opts: HelpBenchOptions): Promise<HelpBenchRun> {
  const main = join(ROOT, 'out', 'main');
  const worker = join(main, 'thread-worker.js');
  const built = join(main, 'help');
  for (const path of [worker, ...HELP_FILES.map((f) => join(built, f))])
    if (!existsSync(path)) throw new HelpBenchSetupError(`${path} is missing: run \`npm run build\` first.`);
  let electron: string;
  try {
    electron = createRequire(import.meta.url)('electron') as string;
  } catch (e) {
    throw new HelpBenchSetupError(`Electron is not installed: run \`npx install-electron\` first. (${e instanceof Error ? e.message : e})`);
  }
  if (!existsSync(electron)) throw new HelpBenchSetupError('Electron is not installed: run `npx install-electron` first.');
  const task = readdirSync(join(main, 'chunks')).filter((f) => /^help-search-.*\.js$/.test(f));
  if (task.length !== 1)
    throw new HelpBenchSetupError(`The build has ${task.length} help-search chunks, not one: run \`npm run build\` again.`);

  const parent = join(ROOT, '.tmp', 'perf');
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, 'help-'));
  try {
    const child = join(work, 'help-child.mjs');
    await build({
      entryPoints: [join(import.meta.dirname, 'help-child.ts')],
      outfile: child,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      tsconfig: join(ROOT, 'tsconfig.node.json'),
      logLevel: 'silent'
    });
    const versions = JSON.parse((await runElectron(electron, ['-p', 'JSON.stringify(process.versions)'])).out) as HelpBenchRun['runtime'];

    const corpora: CorpusResult[] = [];
    const corpus = async (name: string, dir: string) => {
      opts.progress?.(`${name}: ${opts.trials} trials of ${1 + opts.cycles} loads, then the checks`);
      corpora.push(await runCorpus({ name, dir, work: join(work, name), electron, child, worker, opts }));
    };
    await corpus('skeleton', built);
    if (opts.articles) {
      const dir = join(work, 'larger-help');
      opts.progress?.(`compiling ${opts.articles} synthetic articles`);
      buildLargerHelp(opts.articles, join(work, 'larger-source'), dir);
      await corpus('larger', dir);
    }
    const [cpu] = cpus();
    const { progress: _progress, ...options } = opts;
    return {
      at: new Date().toISOString(),
      machine: {
        cpu: cpu?.model ?? 'unknown',
        os: `${platform()} ${release()}`,
        arch: arch(),
        cores: cpus().length,
        memoryBytes: totalmem(),
        loadAverage: loadavg()[0]
      },
      runtime: { electron: versions.electron, node: versions.node, v8: versions.v8 },
      codeBytes: codeBytes([worker, join(main, 'chunks', task[0])]),
      options,
      corpora
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function runCorpus(at: {
  name: string;
  dir: string;
  work: string;
  electron: string;
  child: string;
  worker: string;
  opts: HelpBenchOptions;
}): Promise<CorpusResult> {
  const version = appVersion();
  const opened = await openHelp(at.dir, version);
  if (opened.status !== 'ok')
    throw new HelpBenchSetupError(`The built Help can't be read: run \`npm run build\` again. (${opened.problems.join('; ')})`);
  const { bundle } = opened.value;
  const engine = await loadHelpEngine({ dir: at.dir, appVersion: version });
  const expected: Record<string, string[]> = {};
  for (const text of [QUERIES.cold, ...QUERIES.warm, ...QUERIES.overlapping])
    expected[text] = (await engine.search({ text, locale: 'en' })).map((h) => h.ref);
  const byKeyword = searchHelp(bundle, { text: QUERIES.cold, locale: 'en' }).map((h) => h.ref);
  if (!expected[QUERIES.cold].length || byKeyword.join('\n') === expected[QUERIES.cold].join('\n'))
    throw new Error(
      'Keyword search alone answers the cold question the same, so it no longer shows that the semantic data loaded: pick another.'
    );

  // A copy, since the checks move it and take a file out of it.
  mkdirSync(at.work, { recursive: true });
  const dir = join(at.work, 'help');
  cpSync(at.dir, dir, { recursive: true });
  const out = join(at.work, 'result.json');
  const start = async (mode: ChildConfig['mode'], more: Partial<ChildConfig> = {}) => {
    const config: ChildConfig = {
      mode,
      dir,
      work: at.work,
      out,
      appVersion: version,
      worker: at.worker,
      files: HELP_FILES.map(baseName),
      idleMs: at.opts.idleMs,
      cycles: at.opts.cycles,
      warm: at.opts.warm,
      queries: QUERIES,
      expected,
      ref: READ_REF,
      ...more
    };
    const file = join(at.work, 'config.json');
    writeFileSync(file, JSON.stringify(config));
    rmSync(out, { force: true });
    // Only a run that loads search again waits its idle times out.
    const limitMs = mode.startsWith('quit') ? 60_000 : CHILD_MS + (config.cycles + 5) * config.idleMs;
    return runElectron(at.electron, [at.child, file], limitMs);
  };
  const result = async <T>(mode: ChildConfig['mode'], more?: Partial<ChildConfig>): Promise<T> => {
    const { code } = await start(mode, more);
    if (code !== 0 || !existsSync(out)) throw new Error(`The ${mode} run ended (exit ${code}) without a result.`);
    return JSON.parse(readFileSync(out, 'utf8')) as T;
  };

  const trials: MeasureResult[] = [];
  for (let i = 0; i < at.opts.trials; i++) trials.push(await result<MeasureResult>('measure'));
  const checkCycles = Math.min(3, at.opts.cycles);
  const checks = await result<ChecksResult>('checks', {
    probe: join(import.meta.dirname, 'help-probe.cjs'),
    cycles: checkCycles
  });
  const heap = (name: string) => snapshotStrings(join(at.work, `${name}.heapsnapshot`));
  const { vocab } = (
    JSON.parse(readFileSync(join(dir, HELP_SEMANTIC_FILES.tokenizer), 'utf8')) as { model: { vocab: Record<string, number> } }
  ).model;
  // Word pieces and whole headings in lower case: no code of Node's or Studio's holds either, as it can a plain word.
  const markers = countMarkers(
    {
      tokenizer: Object.keys(vocab).filter((t) => t.startsWith('##') && t.length >= 5),
      index: bundle.index.labels.filter((t) => t.includes(' '))
    },
    { before: heap('main-before'), thread: heap('thread'), after: heap('main-after') },
    HELP_FILES.filter((f) => isSearchOnly(f) && f.endsWith('.json')).map((f) => readFileSync(join(dir, f), 'utf8'))
  );

  const quit = async (mode: 'quit-idle' | 'quit-busy'): Promise<Quit> => {
    const { code, afterDoneMs } = await start(mode);
    const seen = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Pick<Quit, 'answer' | 'terminated'>) : {};
    return { code, ms: afterDoneMs, ...seen };
  };
  return {
    name: at.name,
    articles: new Set(bundle.catalogue.sections.map((s) => s.article)).size,
    sections: bundle.catalogue.sections.length,
    fileBytes: HELP_FILES.map((f) => statSync(join(at.dir, f)).size),
    trials,
    checks,
    checkCycles,
    markers,
    quitIdle: await quit('quit-idle'),
    quitBusy: await quit('quit-busy')
  };
}
