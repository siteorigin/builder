/**
 * Native WAAPI against Anime.js v4 on one seekable sequence (#5053): `npx tsx --tsconfig tsconfig.node.json
 * scripts/perf/sequence.ts [--runs 10] [--out <file>] [--no-trace]`. The fixture is in `sequence/`: one Svelte 5 code
 * component (Sequence.svelte) bringing in three cards with relative offsets, with play, pause and a seek slider, and
 * the same controller written twice, on Element.animate() (waapi-sequence.js) and on Anime.js's timeline submodule
 * (anime-sequence.js). A third controller that does nothing (none-sequence.js) is the size baseline.
 *
 * Anime.js is not a dependency of the app or its starters: the run fetches the pinned release's tarball from npm into
 * `.tmp/perf/sequence/` (the first run needs the network), checks its SHA-512 against the pinned one before unpacking
 * it, and bundles from there. What it records, per engine:
 *
 * - **Size**: the component, mounted as a site would mount it, bundled minified by esbuild with Svelte's runtime, raw,
 *   gzip (level 9) and Brotli (quality 11), and each engine's marginal bytes over the baseline.
 * - **Correctness**: seeks forward and back across every step's start and end, against the sequence's linear values;
 *   the three steps' clocks while playing; retargeting step b's x from a held point (the jump at that point, the other
 *   steps untouched, the new end reached, a seek back before it); cancelling mid-play (inline styles, animations left,
 *   frames still requested); twenty mounts and unmounts of the playing component (media listeners, styles left on its
 *   cards, frames still requested); and a visitor asking for reduced motion mid-play (the cards at rest within two
 *   frames and staying there, then a new sequence when motion is welcome again).
 * - **Frames**: paired runs of the whole sequence from the component's Play button, engines alternating which goes
 *   first, idle and with a 100 ms task blocking the main thread mid-sequence: requestAnimationFrame intervals (the main
 *   thread's cadence), the share of frames over 1.5 times the idle cadence, and the time spent inside requestAnimationFrame
 *   callbacks the page's own code asked for (the engine's per-frame work; the native engine asks for none). A traced
 *   contention run per engine counts the frames the compositor drew while the main thread was blocked.
 * - **Complexity**: the controller's lines of code, blank lines and comments left out, with the position reader the
 *   native one needs (positions.js).
 *
 * The result is written as JSON (default `.tmp/perf/sequence/<time>.json`) and printed as markdown tables. The method
 * and the adoption recommendation drawn from it are in docs/motion-sequence-benchmark.md.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { build, type Plugin } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { compile } from 'svelte/compiler';
import { median, percentile, table } from './results';

export const ANIME = {
  version: '4.5.0',
  integrity: 'sha512-NQimYX+lz8WaXonGS9zVVoviCIAjONeJayxacUditaivYLqyXgGjFKjuyl0aUUhFKm5MriX9ty1TGovNzoJQWA=='
};
export const ENGINES = ['none', 'waapi', 'anime'] as const;
export type Engine = (typeof ENGINES)[number];
const FIXTURE = resolve(import.meta.dirname, 'sequence');
const ROOT = resolve(import.meta.dirname, '../..');
const WORK = join(ROOT, '.tmp/perf/sequence');

// ---------------------------------------------------------------------------------------------------------------- //
// Pure helpers (tests/unit/perf-sequence.test.ts)

/** A tarball's npm integrity string (`sha512-<base64>`). */
export const integrityOf = (bytes: Buffer): string => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

/** Lines of code in a JavaScript or Svelte script: blank lines, `//` lines and block comments left out. */
export function codeLines(source: string): number {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
  return stripped.split('\n').filter((line) => {
    const t = line.trim();
    return t !== '' && !t.startsWith('//');
  }).length;
}

export interface FrameStats {
  /** Frames in the run. */
  frames: number;
  p50: number;
  p95: number;
  max: number;
  /** Share of intervals longer than 1.5 times the idle cadence. */
  late: number;
}

/** A run's requestAnimationFrame intervals against the cadence the same page showed idle. */
export function frameStats(intervals: number[], cadence: number): FrameStats {
  return {
    frames: intervals.length,
    p50: percentile(intervals, 50),
    p95: percentile(intervals, 95),
    max: Math.max(...intervals),
    late: intervals.length ? intervals.filter((i) => i > cadence * 1.5).length / intervals.length : 0
  };
}

// ---------------------------------------------------------------------------------------------------------------- //
// The pinned release

/** The pinned Anime.js release unpacked under `dir`, fetched and checked on first use; gives the package's folder. */
export function animePackage(dir = WORK): string {
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, `animejs-${ANIME.version}.tgz`);
  const pkg = join(dir, `animejs-${ANIME.version}`);
  if (!existsSync(tarball))
    execFileSync('npm', ['pack', `animejs@${ANIME.version}`, '--pack-destination', dir, '--silent'], { stdio: 'pipe' });
  const got = integrityOf(readFileSync(tarball));
  if (got !== ANIME.integrity) {
    rmSync(tarball, { force: true });
    rmSync(pkg, { recursive: true, force: true });
    throw new Error(`animejs-${ANIME.version}.tgz does not match its pinned integrity (got ${got})`);
  }
  if (!existsSync(join(pkg, 'package.json'))) {
    mkdirSync(pkg, { recursive: true });
    execFileSync('tar', ['xzf', tarball, '-C', pkg, '--strip-components=1']);
  }
  const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
  if (version !== ANIME.version) throw new Error(`${pkg} holds animejs ${version}, not ${ANIME.version}`);
  return pkg;
}

// ---------------------------------------------------------------------------------------------------------------- //
// Bundles

/** Compiles `.svelte` files for the browser, as a site's build does, and resolves `animejs/*` to the pinned package. */
function plugins(anime: string): Plugin[] {
  return [
    {
      name: 'svelte',
      setup(b) {
        b.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
          const out = compile(readFileSync(path, 'utf8'), { filename: path, generate: 'client', dev: false, css: 'injected' });
          return { contents: out.js.code, loader: 'js', resolveDir: FIXTURE };
        });
      }
    },
    {
      name: 'animejs',
      setup(b) {
        b.onResolve({ filter: /^animejs(\/|$)/ }, ({ path }) => {
          const exports = JSON.parse(readFileSync(join(anime, 'package.json'), 'utf8')).exports;
          const entry = exports[path === 'animejs' ? '.' : `.${path.slice('animejs'.length)}`]?.import;
          if (!entry) return { errors: [{ text: `animejs ${ANIME.version} exports no ${path}` }] };
          return { path: join(anime, entry) };
        });
      }
    }
  ];
}

/**
 * One bundle of the component with an engine. `size` is what a site ships: the component mounted with the engine and
 * nothing else. The harness bundle also hands the page Svelte's mount and unmount, the controller on its own, and the
 * fixture's expected values.
 */
export async function bundle(engine: Engine, anime: string, kind: 'size' | 'harness'): Promise<{ code: string; inputs: string[] }> {
  const contents =
    kind === 'size'
      ? `import { mount } from 'svelte';
import Sequence from './Sequence.svelte';
import { createSequence } from './${engine}-sequence.js';
mount(Sequence, { target: document.getElementById('app'), props: { createSequence } });`
      : `export { mount, unmount, flushSync } from 'svelte';
export { default as Sequence } from './Sequence.svelte';
export { createSequence } from './${engine}-sequence.js';
export { STEPS, expectedAt } from './timing.js';`;
  const out = await build({
    stdin: { contents, resolveDir: FIXTURE, sourcefile: `${engine}-${kind}.js`, loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
    metafile: true,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: plugins(anime)
  });
  const inputs = Object.keys(out.metafile.inputs);
  if (engine === 'anime' && !inputs.some((i) => resolve(ROOT, i).startsWith(anime)))
    throw new Error('The Anime.js bundle holds nothing from the pinned package');
  return { code: out.outputFiles[0].text, inputs };
}

export interface Size {
  raw: number;
  gzip: number;
  brotli: number;
}

export function sizeOf(code: string): Size {
  const bytes = Buffer.from(code);
  return {
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length
  };
}

// ---------------------------------------------------------------------------------------------------------------- //
// The page

/**
 * Installed before any of the page's scripts, so before Anime's engine takes its scheduler at module load: counts
 * requestAnimationFrame requests and the time their callbacks take, the media-query listeners added and removed by
 * callback, and document visibility listeners. The probe itself waits for frames on the browser's own scheduler.
 */
const INSTRUMENT = `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  const stats = (window.__stats = { rafCalls: 0, rafWork: 0, mqlAdd: 0, mqlRemove: 0, visibility: 0 });
  window.__frame = () => new Promise((r) => raf(r));
  window.requestAnimationFrame = (cb) => {
    stats.rafCalls++;
    return raf((t) => {
      const s = performance.now();
      try { cb(t); } finally { stats.rafWork += performance.now() - s; }
    });
  };
  const live = (window.__mqlLive = new Set());
  const add = MediaQueryList.prototype.addEventListener;
  const remove = MediaQueryList.prototype.removeEventListener;
  MediaQueryList.prototype.addEventListener = function (type, cb, o) {
    if (type === 'change') { stats.mqlAdd++; live.add(cb); }
    return add.call(this, type, cb, o);
  };
  MediaQueryList.prototype.removeEventListener = function (type, cb, o) {
    if (type === 'change') { stats.mqlRemove++; live.delete(cb); }
    return remove.call(this, type, cb, o);
  };
  const dadd = Document.prototype.addEventListener;
  Document.prototype.addEventListener = function (type, ...rest) {
    if (type === 'visibilitychange') stats.visibility++;
    return dadd.call(this, type, ...rest);
  };
})();`;

/** The probes, run in the page against the harness bundle (window.__bench). Each returns plain data. */
const PROBES = `(() => {
  const B = () => window.__bench;
  const frame = () => window.__frame();
  const frames = async (n) => { for (let i = 0; i < n; i++) await frame(); };
  const read = (el) => {
    const cs = getComputedStyle(el);
    const m = new DOMMatrixReadOnly(cs.transform);
    return { x: m.m41, scale: m.a, opacity: parseFloat(cs.opacity) };
  };
  const diff = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.scale - b.scale) * 100, Math.abs(a.opacity - b.opacity) * 100);
  const resting = (els) => els.every((el) => { const r = read(el); return Math.abs(r.x) < 0.01 && Math.abs(r.scale - 1) < 1e-4 && Math.abs(r.opacity - 1) < 1e-4; });
  const styled = (els) => els.filter((el) => el.style.cssText !== '').length;
  const targets = () => {
    const box = document.getElementById('probe');
    box.replaceChildren();
    return [0, 1, 2].map(() => { const d = document.createElement('div'); d.className = 'card'; box.append(d); return d; });
  };
  const ticking = async () => { await frames(3); const r0 = window.__stats.rafCalls; await frames(10); return window.__stats.rafCalls - r0; };
  const until = async (test, max = 240) => { for (let i = 0; i < max && !test(); i++) await frame(); return test(); };
  let app = null;
  const host = () => document.getElementById('app');
  const mountIt = () => {
    const { mount, flushSync, Sequence, createSequence } = B();
    app = mount(Sequence, { target: host(), props: { createSequence } });
    flushSync();
    flushSync();
    return [...host().querySelectorAll('.card')];
  };
  const unmountIt = async () => { if (app) await B().unmount(app); app = null; B().flushSync(); };
  window.__probe = {
    /** Paused seeks forward and back across every step's start and end. Errors in px, and in hundredths of scale and opacity. */
    seek() {
      const { createSequence, STEPS, expectedAt } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      const times = [0, 150, 299, 300, 450, 599, 600, 750, 899, 900, 950, 700, 449, 301, 0];
      let error = 0;
      let worst = null;
      for (const t of times) {
        seq.seek(t);
        const want = expectedAt(STEPS, t);
        els.forEach((el, i) => {
          const got = read(el);
          const d = diff(got, want[i]);
          if (d > error) { error = d; worst = { t, step: STEPS[i].name, got, want: want[i] }; }
        });
      }
      const duration = seq.duration;
      seq.cancel();
      return { duration, error, worst };
    },
    /** Plays for a while, pauses, and compares every step with the sequence's values at the one time it reports. */
    async clock() {
      const { createSequence, STEPS, expectedAt } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      seq.play();
      await until(() => seq.currentTime >= 500);
      seq.pause();
      await frame();
      const t = seq.currentTime;
      const want = expectedAt(STEPS, t);
      const error = Math.max(...els.map((el, i) => diff(read(el), want[i])));
      const clocks = document.getAnimations().map((a) => Number(a.currentTime));
      const spread = clocks.length ? Math.max(...clocks) - Math.min(...clocks) : 0;
      seq.cancel();
      return { t, error, spread };
    },
    /** Holds at about 500 ms, moves step b's x to 120 px for the rest of its slot, and checks what that does. */
    async retarget() {
      const { createSequence, STEPS, expectedAt } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      seq.play();
      await until(() => seq.currentTime >= 500);
      seq.pause();
      await frame();
      const t = seq.currentTime;
      const before = els.map(read);
      seq.retarget(1, 120, 900 - t);
      const after = els.map(read);
      const jump = Math.abs(after[1].x - before[1].x);
      const others = Math.max(diff(after[0], before[0]), diff(after[2], before[2]));
      seq.seek(900);
      const atEnd = read(els[1]);
      seq.seek(t - 100);
      const back = diff(read(els[1]), expectedAt(STEPS, t - 100)[1]);
      seq.seek(t);
      seq.play();
      const played = await until(() => !seq.playing, 180);
      const end = read(els[1]);
      seq.cancel();
      return { t, jump, others, endX: atEnd.x, endOpacity: atEnd.opacity, seekBackError: back, played, playedEndX: end.x, styled: styled(els) };
    },
    /** Cancels mid-play: inline styles and animations left at once and a few frames on, and frames still requested. */
    async cancel() {
      const { createSequence, STEPS } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      seq.play();
      await until(() => seq.currentTime >= 300);
      seq.cancel();
      const now = { styled: styled(els), animations: document.getAnimations().length, resting: resting(els) };
      await frames(3);
      const settled = { styled: styled(els), animations: document.getAnimations().length, resting: resting(els) };
      return { now, settled, ticking: await ticking() };
    },
    /** Twenty mounts of the component, each playing when it is unmounted. */
    async lifecycle(cycles) {
      const stats = window.__stats;
      const live0 = window.__mqlLive.size;
      const add0 = stats.mqlAdd;
      const vis0 = stats.visibility;
      let styledCards = 0;
      let animations = 0;
      for (let i = 0; i < cycles; i++) {
        const cards = mountIt();
        host().querySelector('[data-play]').click();
        await frames(3);
        await unmountIt();
        styledCards += styled(cards);
        animations += cards.flatMap((c) => c.getAnimations()).length;
      }
      return {
        cycles,
        listenersAdded: stats.mqlAdd - add0,
        listenersLeft: window.__mqlLive.size - live0,
        styledCards,
        animations,
        documentAnimations: document.getAnimations().length,
        visibilityListeners: stats.visibility - vis0,
        hostEmpty: host().childElementCount === 0,
        ticking: await ticking()
      };
    },
    /** Mounts and plays to about 400 ms; the runner then asks for reduced motion. */
    async reducedStart() {
      const cards = mountIt();
      const media = matchMedia('(prefers-reduced-motion: reduce)');
      window.__mediaChanged = new Promise((r) => { media.onchange = () => { media.onchange = null; r(performance.now()); }; });
      host().querySelector('[data-play]').click();
      await until(() => read(cards[1]).opacity >= 0.2);
      window.__cards = cards;
      return { moving: !resting(cards) };
    },
    /** After the visitor asked for reduced motion: the cards at rest within two frames, and staying there. */
    async reducedCheck() {
      const cards = window.__cards;
      const changed = await Promise.race([window.__mediaChanged, new Promise((r) => setTimeout(() => r(null), 2000))]);
      await frames(2);
      const atRest = resting(cards);
      const styledNow = styled(cards);
      const animations = document.getAnimations().length;
      const tick = await ticking();
      const stillAtRest = resting(cards);
      const playDisabled = host().querySelector('[data-play]').disabled;
      const media = matchMedia('(prefers-reduced-motion: no-preference)');
      window.__mediaChanged = new Promise((r) => { media.onchange = () => { media.onchange = null; r(performance.now()); }; });
      return { changed: changed !== null, atRest, styled: styledNow, animations, ticking: tick, stillAtRest, playDisabled };
    },
    /** Motion welcome again: a new sequence, held at its start. */
    async reducedBack() {
      const changed = await Promise.race([window.__mediaChanged, new Promise((r) => setTimeout(() => r(null), 2000))]);
      await frames(2);
      B().flushSync();
      const cards = [...host().querySelectorAll('.card')];
      const first = read(cards[0]);
      const playEnabled = !host().querySelector('[data-play]').disabled;
      await unmountIt();
      return { changed: changed !== null, firstOpacity: first.opacity, firstX: first.x, playEnabled };
    },
    /** One run of the whole sequence from Play, with an optional 100 ms main-thread task from 475 ms. */
    async frames(contention) {
      mountIt();
      await frames(10);
      const idle = [];
      let last = await frame();
      for (let i = 0; i < 30; i++) { const t = await frame(); idle.push(t - last); last = t; }
      const stats = window.__stats;
      const work0 = stats.rafWork;
      const calls0 = stats.rafCalls;
      let busy = null;
      const start = performance.now();
      host().querySelector('[data-play]').click();
      if (contention) setTimeout(() => {
        console.timeStamp('so-busy-start');
        const s = performance.now();
        while (performance.now() - s < 100) {}
        busy = { start: s - start, end: performance.now() - start };
        console.timeStamp('so-busy-end');
      }, 475);
      const stamps = [];
      while (performance.now() - start < 1150) stamps.push(await frame());
      const work = stats.rafWork - work0;
      const calls = stats.rafCalls - calls0;
      await unmountIt();
      const intervals = stamps.slice(1).map((t, i) => t - stamps[i]);
      return { idle, intervals, work, calls, busy };
    }
  };
})();`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; font: 16px sans-serif; }
#probe .card { width: 120px; height: 80px; }
</style></head><body><div id="app"></div><div id="probe"></div>
<script type="module">import * as b from '/harness.js'; window.__bench = b; window.__ready = true;</script>
</body></html>`;

async function openPage(browser: Browser, harness: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: 'no-preference' });
  await context.addInitScript(INSTRUMENT);
  await context.addInitScript(PROBES);
  await context.route('http://bench.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: harness });
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('http://bench.test/');
  await page.waitForFunction('window.__ready === true', undefined, { timeout: 15_000 });
  if (await page.evaluate('document.hidden')) throw new Error('The benchmark page is hidden: frames would be throttled');
  return {
    page,
    close: async () => {
      if (errors.length) console.warn(`Page errors: ${errors.join('; ')}`);
      await context.close();
    }
  };
}

const probe = <T>(page: Page, call: string): Promise<T> => page.evaluate(`window.__probe.${call}`) as Promise<T>;

// ---------------------------------------------------------------------------------------------------------------- //
// The run

type Json = Record<string, unknown>;
type Motion = Exclude<Engine, 'none'>;

async function correctness(browser: Browser, harness: string): Promise<Json> {
  const { page, close } = await openPage(browser, harness);
  try {
    const out: Json = {};
    out.seek = await probe(page, 'seek()');
    out.clock = await probe(page, 'clock()');
    out.retarget = await probe(page, 'retarget()');
    out.cancel = await probe(page, 'cancel()');
    out.lifecycle = await probe(page, 'lifecycle(20)');
    const start = await probe<Json>(page, 'reducedStart()');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const check = await probe<Json>(page, 'reducedCheck()');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const back = await probe<Json>(page, 'reducedBack()');
    out.reducedMotion = { ...start, ...check, back };
    return out;
  } finally {
    await close();
  }
}

interface FrameRun {
  idle: number[];
  intervals: number[];
  work: number;
  calls: number;
  busy: { start: number; end: number } | null;
}

async function frameRun(browser: Browser, harness: string, contention: boolean): Promise<FrameRun> {
  const { page, close } = await openPage(browser, harness);
  try {
    return await probe<FrameRun>(page, `frames(${contention})`);
  } finally {
    await close();
  }
}

interface TraceEvent {
  name: string;
  cat: string;
  ts: number;
  ph: string;
  id?: string;
  id2?: unknown;
  args?: { data?: { message?: string; compositeFailed?: number; unsupportedProperties?: string[] } };
}

/**
 * One traced contention run: the frames the compositor drew while the main thread was blocked (between the page's
 * `so-busy-start` and `so-busy-end` stamps), and the animations Chromium reported it could not composite.
 */
async function tracedRun(browser: Browser, harness: string): Promise<Json> {
  const { page, close } = await openPage(browser, harness);
  const cdp = await page.context().newCDPSession(page);
  try {
    const events: TraceEvent[] = [];
    cdp.on('Tracing.dataCollected', (e: { value: TraceEvent[] }) => events.push(...e.value));
    const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()));
    await cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink.animations', 'cc', 'viz']
      }
    });
    const run = await probe<FrameRun>(page, 'frames(true)');
    await cdp.send('Tracing.end');
    await done;
    const stamp = (m: string) => events.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === m)?.ts;
    const from = stamp('so-busy-start');
    const to = stamp('so-busy-end');
    if (from === undefined || to === undefined) return { stall: null, note: 'the stall stamps are not in the trace' };
    const inStall = (e: TraceEvent) => e.ts > from && e.ts < to;
    const count = (name: string) => events.filter((e) => e.name === name && inStall(e)).length;
    // Chromium reports why it could not run an animation on the compositor as a bit set (compositor_animations.h).
    const failed = events.filter((e) => e.name === 'Animation' && (e.args?.data?.compositeFailed ?? 0) !== 0);
    const reasons = [...new Set(failed.map((e) => e.args!.data!.compositeFailed!))];
    return {
      stallMs: (to - from) / 1000,
      drawFramesInStall: count('DrawFrame'),
      beginFramesInStall: count('BeginFrame'),
      compositeFailed: new Set(failed.map((e) => JSON.stringify(e.id2 ?? e.id))).size,
      compositeFailedReasons: reasons,
      unsupported: [...new Set(failed.flatMap((e) => e.args?.data?.unsupportedProperties ?? []))],
      busy: run.busy
    };
  } finally {
    await cdp.detach().catch(() => {});
    await close();
  }
}

function summarizeFrames(runs: FrameRun[]): Json {
  const stats = runs.map((r) => {
    const cadence = median(r.idle);
    return {
      cadence,
      ...frameStats(r.intervals, cadence),
      work: r.work,
      workPerFrame: r.work / Math.max(1, r.intervals.length),
      calls: r.calls
    };
  });
  const pick = (k: keyof (typeof stats)[number]) => median(stats.map((s) => s[k] as number));
  return {
    runs: runs.length,
    cadence: pick('cadence'),
    p50: pick('p50'),
    p95: pick('p95'),
    max: pick('max'),
    maxOfRuns: Math.max(...stats.map((s) => s.max)),
    late: pick('late'),
    work: pick('work'),
    workPerFrame: pick('workPerFrame'),
    calls: pick('calls'),
    stats
  };
}

async function main(): Promise<void> {
  const { values: args } = parseArgs({
    options: { runs: { type: 'string', default: '10' }, out: { type: 'string' }, 'no-trace': { type: 'boolean', default: false } }
  });
  const runs = Math.max(1, Number(args.runs) || 10);
  const anime = animePackage();
  if (!existsSync(chromium.executablePath())) throw new Error('Playwright Chromium is not installed (npx playwright install chromium)');

  const sizes = {} as Record<Engine, Size>;
  const harness = {} as Record<Engine, string>;
  for (const engine of ENGINES) {
    sizes[engine] = sizeOf((await bundle(engine, anime, 'size')).code);
    harness[engine] = (await bundle(engine, anime, 'harness')).code;
  }
  const marginal = (e: Motion): Size => ({
    raw: sizes[e].raw - sizes.none.raw,
    gzip: sizes[e].gzip - sizes.none.gzip,
    brotli: sizes[e].brotli - sizes.none.brotli
  });
  const lines = {
    waapi:
      codeLines(readFileSync(join(FIXTURE, 'waapi-sequence.js'), 'utf8')) + codeLines(readFileSync(join(FIXTURE, 'positions.js'), 'utf8')),
    anime: codeLines(readFileSync(join(FIXTURE, 'anime-sequence.js'), 'utf8'))
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const motion: Motion[] = ['waapi', 'anime'];
    const checks = {} as Record<Motion, Json>;
    for (const e of motion) checks[e] = await correctness(browser, harness[e]);

    // A warm-up run each, then paired runs, the engine that goes first alternating.
    for (const e of motion) await frameRun(browser, harness[e], false);
    const frames = { idle: { waapi: [], anime: [] }, contention: { waapi: [], anime: [] } } as Record<
      'idle' | 'contention',
      Record<Motion, FrameRun[]>
    >;
    for (const condition of ['idle', 'contention'] as const) {
      for (let i = 0; i < runs; i++) {
        for (const e of i % 2 ? [...motion].reverse() : motion)
          frames[condition][e].push(await frameRun(browser, harness[e], condition === 'contention'));
      }
    }
    const traces = {} as Record<Motion, Json>;
    if (!args['no-trace']) for (const e of motion) traces[e] = await tracedRun(browser, harness[e]);

    const result = {
      schemaVersion: 1,
      issue: 5053,
      animejs: ANIME,
      browser: { name: 'chromium', version: browser.version(), headless: true },
      machine: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, cores: cpus().length },
      time: new Date().toISOString(),
      sizes,
      marginal: { waapi: marginal('waapi'), anime: marginal('anime') },
      lines,
      checks,
      frames: {
        idle: { waapi: summarizeFrames(frames.idle.waapi), anime: summarizeFrames(frames.idle.anime) },
        contention: { waapi: summarizeFrames(frames.contention.waapi), anime: summarizeFrames(frames.contention.anime) }
      },
      traces
    };
    const out = resolve(args.out ?? join(WORK, `${result.time.replace(/[:.]/g, '-')}.json`));
    mkdirSync(resolve(out, '..'), { recursive: true });
    writeFileSync(out, JSON.stringify(result, null, 2));
    console.log(report(result));
    console.log(`\nWritten to ${out}`);
  } finally {
    await browser.close();
  }
}

/** The run as markdown tables. */
function report(r: {
  sizes: Record<Engine, Size>;
  marginal: Record<Motion, Size>;
  lines: Record<Motion, number>;
  frames: Record<'idle' | 'contention', Record<Motion, Json>>;
  traces: Partial<Record<Motion, Json>>;
}): string {
  const kib = (n: number) => `${(n / 1024).toFixed(2)} KiB`;
  const ms = (n: unknown) => `${Number(n).toFixed(1)} ms`;
  const pct = (n: unknown) => `${(Number(n) * 100).toFixed(1)}%`;
  const size = table(
    ['Bundle', 'Raw', 'Gzip', 'Brotli', 'Marginal gzip', 'Marginal Brotli'],
    ENGINES.map((e) => [
      e,
      kib(r.sizes[e].raw),
      kib(r.sizes[e].gzip),
      kib(r.sizes[e].brotli),
      e === 'none' ? '' : kib(r.marginal[e].gzip),
      e === 'none' ? '' : kib(r.marginal[e].brotli)
    ])
  );
  const rows: string[][] = [];
  for (const c of ['idle', 'contention'] as const) {
    for (const e of ['waapi', 'anime'] as const) {
      const f = r.frames[c][e];
      rows.push([c, e, ms(f.cadence), ms(f.p50), ms(f.p95), ms(f.max), pct(f.late), ms(f.work), String(f.calls)]);
    }
  }
  const frames = table(['Condition', 'Engine', 'Idle cadence', 'p50', 'p95', 'Max', 'Late frames', 'rAF work', 'rAF requests'], rows);
  const traced = Object.keys(r.traces).length
    ? table(
        ['Engine', 'Stall', 'Frames drawn in stall', 'Not composited'],
        (['waapi', 'anime'] as const).map((e) => {
          const t = r.traces[e] ?? {};
          return [e, ms(t.stallMs), String(t.drawFramesInStall ?? 'n/a'), String(t.compositeFailed ?? 'n/a')];
        })
      )
    : '';
  return [size, `Lines of code: waapi ${r.lines.waapi}, anime ${r.lines.anime}`, frames, traced].filter(Boolean).join('\n\n');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exit(1);
  });
}
