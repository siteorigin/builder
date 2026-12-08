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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { build, type Plugin } from 'esbuild';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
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

/** Within this of the expected value: px for x, hundredths for scale and opacity (Anime rounds inline values to 4 places). */
const CLOSE = 0.01;

/**
 * What an engine's correctness probes got wrong, one line each; none when everything held. A run with any stops before
 * its timings, so a broken engine is never timed against a working one.
 */
export function checkFailures(c: Json, engine: Motion): string[] {
  const out: string[] = [];
  const at = (path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v as Json | undefined)?.[k], c);
  const close = (path: string) => {
    const v = at(path);
    if (!(typeof v === 'number' && Math.abs(v) <= CLOSE)) out.push(`${path} is ${v}, not within ${CLOSE}`);
  };
  const is = (path: string, want: unknown) => {
    if (at(path) !== want) out.push(`${path} is ${at(path)}, not ${want}`);
  };
  close('seek.error');
  is('seek.duration', 950);
  close('clock.error');
  // The native engine has a clock per card to compare; Anime keeps one and gives the browser none.
  if (engine === 'waapi') {
    is('clock.clocks', 3);
    close('clock.spread');
  } else is('clock.clocks', 0);
  const holds: Array<[string, (t: number) => boolean, string]> = [
    ['beforeStart', (t) => t < 300, 'before 300 ms'],
    ['midFlight', (t) => t > 300 && t < 900, 'between 300 and 900 ms'],
    ['afterEnd', (t) => t > 900, 'after 900 ms']
  ];
  for (const [name, inPhase, phase] of holds) {
    const r = `retarget.${name}`;
    const t = at(`${r}.t`);
    if (!(typeof t === 'number' && inPhase(t))) out.push(`${r} held at ${t}, not ${phase}`);
    for (const k of ['jump', 'others', 'halfway', 'end', 'seekBackError', 'playedEnd']) close(`${r}.${k}`);
    is(`${r}.styled`, 0);
  }
  is('grow.grown', 1225);
  is('grow.after', 1225);
  close('grow.x');
  close('grow.reached');
  for (const when of ['now', 'settled']) {
    is(`cancel.${when}.styled`, 0);
    is(`cancel.${when}.animations`, 0);
    is(`cancel.${when}.resting`, true);
  }
  is('cancel.ticking', 0);
  is('lifecycle.cycles', 20);
  is('lifecycle.listenersAdded', 20);
  for (const k of ['listenersLeft', 'styledCards', 'animations', 'documentAnimations', 'ticking']) is(`lifecycle.${k}`, 0);
  is('lifecycle.hostEmpty', true);
  for (const k of ['moving', 'atRest', 'stillAtRest', 'playDisabled', 'back.playEnabled']) is(`reducedMotion.${k}`, true);
  for (const k of ['styled', 'animations', 'ticking']) is(`reducedMotion.${k}`, 0);
  close('reducedMotion.back.startError');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- //
// The pinned release

/**
 * The pinned Anime.js release, fetched into `dir` on first use, checked every time, and unpacked into a folder of this
 * run's own (so nothing left from before is bundled under the pin, and a run beside it cannot remove it): gives that
 * folder, for the caller to remove.
 */
export function animePackage(dir = WORK): string {
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, `animejs-${ANIME.version}.tgz`);
  if (!existsSync(tarball))
    execFileSync('npm', ['pack', `animejs@${ANIME.version}`, '--pack-destination', dir, '--silent'], { stdio: 'pipe' });
  const got = integrityOf(readFileSync(tarball));
  if (got !== ANIME.integrity) {
    rmSync(tarball, { force: true });
    throw new Error(`animejs-${ANIME.version}.tgz does not match its pinned integrity (got ${got})`);
  }
  const pkg = mkdtempSync(join(dir, `animejs-${ANIME.version}-`));
  try {
    execFileSync('tar', ['xzf', tarball, '-C', pkg, '--strip-components=1']);
    const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
    if (version !== ANIME.version) throw new Error(`${pkg} holds animejs ${version}, not ${ANIME.version}`);
    return pkg;
  } catch (e) {
    rmSync(pkg, { recursive: true, force: true });
    throw e;
  }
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
    absWorkingDir: ROOT,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: plugins(anime)
  });
  const inputs = Object.keys(out.metafile.inputs);
  if (engine === 'anime' && !inputs.some((i) => resolve(ROOT, i).startsWith(anime + sep)))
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
  /** Fails the probe, so a run whose precondition never held reports an error rather than a result. */
  const need = (ok, what) => { if (!ok) throw new Error(what); };
  const playTo = async (seq, ms) => { seq.play(); need(await until(() => seq.currentTime >= ms), 'The sequence never reached ' + ms + ' ms'); seq.pause(); await frame(); };
  /** A promise of the cards' state two frames after the next change of a media query, taken in the page as it happens. */
  const afterChange = (query, take) => new Promise((resolve) => {
    const media = matchMedia(query);
    media.onchange = async () => { media.onchange = null; await frames(2); resolve(take()); };
  });
  const timeout = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(null), ms))]);
  let app = null;
  const host = () => document.getElementById('app');
  const cardsNow = () => [...host().querySelectorAll('.card')];
  const mountIt = () => {
    const { mount, flushSync, Sequence, createSequence } = B();
    app = mount(Sequence, { target: host(), props: { createSequence } });
    flushSync();
    flushSync();
    return cardsNow();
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
    /** Plays to 500 ms, pauses, and compares every step with the sequence's values at the one time it reports. */
    async clock() {
      const { createSequence, STEPS, expectedAt } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      await playTo(seq, 500);
      const t = seq.currentTime;
      const want = expectedAt(STEPS, t);
      const error = Math.max(...els.map((el, i) => diff(read(el), want[i])));
      // The native engine's own clocks; Anime keeps one clock and gives the browser no animations to compare.
      const clocks = document.getAnimations().map((a) => Number(a.currentTime));
      const spread = clocks.length ? Math.max(...clocks) - Math.min(...clocks) : null;
      seq.cancel();
      return { t, error, spread, clocks: clocks.length };
    },
    /**
     * Plays to \`hold\` ms and pauses, then moves step b's x from where it is to 120 px over 300 ms: before b starts
     * (100), mid-flight (500) or after it ended (925). Checks the jump at that time, the other steps and b's opacity
     * across the whole sequence, b halfway and at the end of the move, a seek back before it, and playing it out.
     */
    async retarget(hold) {
      const { createSequence, STEPS, expectedAt } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      await playTo(seq, hold);
      const t = seq.currentTime;
      const before = read(els[1]);
      seq.retarget(1, 120, 300);
      const jump = Math.abs(read(els[1]).x - before.x);
      let others = 0;
      for (const at of [0, t, 300, 600, 800, 950, t + 300]) {
        seq.seek(at);
        const want = expectedAt(STEPS, at);
        others = Math.max(others, diff(read(els[0]), want[0]), diff(read(els[2]), want[2]), Math.abs(read(els[1]).opacity - want[1].opacity) * 100);
      }
      seq.seek(t + 150);
      const halfway = Math.abs(read(els[1]).x - (before.x + 120) / 2);
      seq.seek(t + 300);
      const end = Math.abs(read(els[1]).x - 120);
      let back = 0;
      if (t >= 50) {
        seq.seek(t - 50);
        back = diff(read(els[1]), expectedAt(STEPS, t - 50)[1]);
      }
      seq.seek(t);
      seq.play();
      need(await until(() => !seq.playing, 180), 'The retargeted sequence never finished');
      const played = Math.abs(read(els[1]).x - 120);
      seq.cancel();
      return { t, jump, others, halfway, end, seekBackError: back, playedEnd: played, duration: seq.duration, styled: styled(els) };
    },
    /** A second, shorter retarget after one that grew the sequence: the sequence keeps its grown length. */
    grow() {
      const { createSequence, STEPS } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      seq.seek(925);
      seq.retarget(1, 120, 300);
      const grown = seq.duration;
      seq.seek(940);
      seq.retarget(1, 60, 50);
      const after = seq.duration;
      seq.seek(1200);
      const x = read(els[1]).x - 60;
      // The sequence itself reaches 1,200 ms, not only its reported length.
      const reached = seq.currentTime - 1200;
      seq.cancel();
      return { grown, after, x, reached };
    },
    /** Cancels mid-play: inline styles and animations left at once and a few frames on, and frames still requested. */
    async cancel() {
      const { createSequence, STEPS } = B();
      const els = targets();
      const seq = createSequence(els, STEPS);
      seq.play();
      need(await until(() => seq.currentTime >= 300), 'The sequence never reached 300 ms');
      need(seq.playing, 'The sequence stopped before it was cancelled');
      seq.cancel();
      const now = { styled: styled(els), animations: document.getAnimations().length, resting: resting(els) };
      await frames(3);
      const settled = { styled: styled(els), animations: document.getAnimations().length, resting: resting(els) };
      return { now, settled, ticking: await ticking() };
    },
    /** Twenty mounts of the component, each moving when it is unmounted. */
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
        need(await until(() => read(cards[0]).opacity > 0, 30), 'The component never started moving');
        await unmountIt();
        styledCards += styled(cards);
        animations += cards.flatMap((c) => c.getAnimations()).length;
      }
      await frames(3);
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
    /** Mounts and plays past 400 ms; the runner then asks for reduced motion. */
    async reducedStart() {
      const cards = mountIt();
      host().querySelector('[data-play]').click();
      need(await until(() => read(cards[1]).opacity >= 0.2), 'The component never reached 400 ms');
      window.__cards = cards;
      window.__reduced = afterChange('(prefers-reduced-motion: reduce)', () => ({
        atRest: resting(cards),
        styled: styled(cards),
        animations: document.getAnimations().length
      }));
      return { moving: !resting(cards) };
    },
    /** After the visitor asked for reduced motion: the cards at rest two frames after the change, and staying there. */
    async reducedCheck() {
      const cards = window.__cards;
      const twoFrames = await timeout(window.__reduced, 2000);
      need(twoFrames, 'The page never saw the change to reduced motion');
      const tick = await ticking();
      const stillAtRest = resting(cards);
      const playDisabled = host().querySelector('[data-play]').disabled;
      const { STEPS, expectedAt, flushSync } = B();
      window.__back = afterChange('(prefers-reduced-motion: no-preference)', () => {
        flushSync();
        const now = cardsNow();
        const want = expectedAt(STEPS, 0);
        return { startError: Math.max(...now.map((el, i) => diff(read(el), want[i]))), playEnabled: !host().querySelector('[data-play]').disabled };
      });
      return { ...twoFrames, ticking: tick, stillAtRest, playDisabled };
    },
    /** Motion welcome again: a new sequence, every card held at its start. */
    async reducedBack() {
      const back = await timeout(window.__back, 2000);
      need(back, 'The page never saw motion welcome again');
      await unmountIt();
      return back;
    },
    /** One run of the whole sequence from Play, with an optional 100 ms main-thread task from 475 ms. */
    async frames(contention) {
      mountIt();
      B().flushSync();
      await frames(10);
      const idle = [];
      let last = await frame();
      for (let i = 0; i < 30; i++) { const t = await frame(); idle.push(t - last); last = t; }
      const stats = window.__stats;
      const work0 = stats.rafWork;
      const calls0 = stats.rafCalls;
      let busy = null;
      const samples = [];
      const cards = cardsNow();
      need(read(cards[0]).opacity === 0, 'The sequence is not held at its start');
      const start = performance.now();
      host().querySelector('[data-play]').click();
      // Three looks at card b while it moves, each in a frame after the engines have updated it and against the
      // sequence's value at that frame's time, so a Play that jumps or seeks from pose to pose is not timed as one
      // that plays. Taken in the probe's own frames, after the stall too, they never read a frame that is behind.
      const marks = [400, 550, 700];
      if (contention) setTimeout(() => {
        console.timeStamp('so-busy-start');
        const s = performance.now();
        while (performance.now() - s < 100) {}
        busy = { start: s - start, end: performance.now() - start };
        console.timeStamp('so-busy-end');
      }, 475);
      const stamps = [];
      while (performance.now() - start < 1150) {
        const t = await frame();
        stamps.push(t);
        if (samples.length < marks.length && t - start >= marks[samples.length]) samples.push({ t: t - start, opacity: read(cards[1]).opacity });
      }
      const work = stats.rafWork - work0;
      const calls = stats.rafCalls - calls0;
      const { STEPS, expectedAt } = B();
      need(samples.length === 3, 'Card b was not sampled three times');
      for (const [i, s] of samples.entries()) {
        // Where the sequence should be, allowing up to 100 ms behind (an animation starts on the frame after Play, and
        // an engine can draw a frame late) and 50 ms ahead (Anime reads the clock inside its tick, after the frame's time).
        const low = expectedAt(STEPS, s.t - 100)[1].opacity - 0.02;
        const high = expectedAt(STEPS, s.t + 50)[1].opacity + 0.02;
        need(s.opacity >= low && s.opacity <= high, 'Card b was at opacity ' + s.opacity + ' at ' + Math.round(s.t) + ' ms, not between ' + low.toFixed(2) + ' and ' + high.toFixed(2));
        need(!i || s.opacity > samples[i - 1].opacity || s.opacity >= 0.999, 'Card b did not keep moving');
      }
      need(
        samples.some((s) => s.opacity > 0.02 && s.opacity < 0.98),
        'Card b was never seen moving'
      );
      need(resting(cards), 'The sequence did not play to its end');
      if (contention) need(busy && busy.start < 950, 'The main-thread task did not land inside the sequence');
      await unmountIt();
      const intervals = stamps.slice(1).map((t, i) => t - stamps[i]);
      return { idle, intervals, work, calls, busy, samples };
    }
  };
})();`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; font: 16px sans-serif; }
#probe .card { width: 120px; height: 80px; }
</style></head><body><div id="app"></div><div id="probe"></div>
<script type="module">import * as b from '/harness.js'; window.__bench = b; window.__ready = true;</script>
</body></html>`;

interface Opened {
  page: Page;
  /** Uncaught errors in the page so far: any fails the probe that saw it. */
  errors: string[];
  close: () => Promise<void>;
}

async function openPage(browser: Browser, harness: string): Promise<Opened> {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: 'no-preference' });
  try {
    return await prepare(context, harness);
  } catch (e) {
    await context.close();
    throw e;
  }
}

async function prepare(context: BrowserContext, harness: string): Promise<Opened> {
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
  return { page, errors, close: () => context.close() };
}

/** `promise`, or a failure naming `what` once a minute has gone by, so a stalled browser call cannot hold the run. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over a minute`)), 60_000);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** One probe, which fails on an error in the page or after a minute, so a stalled page cannot hold the run. */
async function probe<T>(opened: Opened, call: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${call} took over a minute`)), 60_000);
  });
  try {
    const out = (await Promise.race([opened.page.evaluate(`window.__probe.${call}`), limit])) as T;
    if (opened.errors.length) throw new Error(`${call}: the page threw ${opened.errors.join('; ')}`);
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------------------------- //
// The run

type Json = Record<string, unknown>;
type Motion = Exclude<Engine, 'none'>;

async function correctness(browser: Browser, harness: string): Promise<Json> {
  const opened = await openPage(browser, harness);
  try {
    const out: Json = {};
    out.seek = await probe(opened, 'seek()');
    out.clock = await probe(opened, 'clock()');
    out.retarget = {
      beforeStart: await probe(opened, 'retarget(100)'),
      midFlight: await probe(opened, 'retarget(500)'),
      afterEnd: await probe(opened, 'retarget(925)')
    };
    out.grow = await probe(opened, 'grow()');
    out.cancel = await probe(opened, 'cancel()');
    out.lifecycle = await probe(opened, 'lifecycle(20)');
    const start = await probe<Json>(opened, 'reducedStart()');
    await opened.page.emulateMedia({ reducedMotion: 'reduce' });
    const check = await probe<Json>(opened, 'reducedCheck()');
    await opened.page.emulateMedia({ reducedMotion: 'no-preference' });
    const back = await probe<Json>(opened, 'reducedBack()');
    out.reducedMotion = { ...start, ...check, back };
    return out;
  } finally {
    await opened.close();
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
  const opened = await openPage(browser, harness);
  try {
    return await probe<FrameRun>(opened, `frames(${contention})`);
  } finally {
    await opened.close();
  }
}

interface TraceEvent {
  name: string;
  cat: string;
  ts: number;
  ph: string;
  pid: number;
  id?: string;
  id2?: unknown;
  args?: { data?: { message?: string; compositeFailed?: number; unsupportedProperties?: string[] } };
}

/**
 * One traced contention run: the frames the page's compositor drew while its main thread was blocked (`DrawFrame`
 * events of the renderer process that stamped `so-busy-start` and `so-busy-end`, between the two), and the native
 * animations Chromium traced and those it could not composite. The raw trace is kept beside the result, so the count
 * can be checked. A trace that lost data, or holds no `DrawFrame` from the page at all, counts nothing.
 */
async function tracedRun(browser: Browser, harness: string, engine: Motion, out: string): Promise<Json> {
  const opened = await openPage(browser, harness);
  let cdp: CDPSession | undefined;
  try {
    cdp = await opened.page.context().newCDPSession(opened.page);
    const events: TraceEvent[] = [];
    let lost = false;
    cdp.on('Tracing.dataCollected', (e) => events.push(...(e.value as unknown as TraceEvent[])));
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The trace never completed')), 60_000);
      cdp!.once('Tracing.tracingComplete', (e) => {
        clearTimeout(timer);
        lost = !!e.dataLossOccurred;
        resolve();
      });
    });
    // Handled here too, so the deadline cannot end the process before the cleanup below runs.
    done.catch(() => {});
    await within(
      cdp.send('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: {
          includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink.animations', 'cc', 'viz']
        }
      }),
      'Tracing.start'
    );
    const run = await probe<FrameRun>(opened, 'frames(true)');
    await within(cdp.send('Tracing.end'), 'Tracing.end');
    await done;
    const file = join(dirname(out), `${basename(out, '.json')}-trace-${engine}.json`);
    writeFileSync(file, JSON.stringify({ traceEvents: events }));
    const stamp = (m: string) => events.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === m);
    const from = stamp('so-busy-start');
    const to = stamp('so-busy-end');
    if (lost || !from || !to)
      return { drawFramesInStall: null, note: lost ? 'the trace lost data' : 'the stall stamps are not in the trace', file };
    const page = events.filter((e) => e.pid === from.pid);
    const draws = page.filter((e) => e.name === 'DrawFrame');
    if (!draws.length) return { drawFramesInStall: null, note: 'the trace holds no DrawFrame from the page', file };
    const inStall = (e: TraceEvent) => e.ts > from.ts && e.ts < to.ts;
    // Chromium reports why it could not run an animation on the compositor as a bit set (compositor_animations.h).
    const animations = page.filter((e) => e.name === 'Animation');
    const failed = animations.filter((e) => (e.args?.data?.compositeFailed ?? 0) !== 0);
    const key = (e: TraceEvent) => JSON.stringify(e.id2 ?? e.id ?? null);
    return {
      stallMs: (to.ts - from.ts) / 1000,
      drawFramesInStall: draws.filter(inStall).length,
      beginFramesInStall: page.filter((e) => e.name === 'BeginFrame' && inStall(e)).length,
      animationsTraced: new Set(animations.filter((e) => e.ph === 'b').map(key)).size,
      compositeFailed: new Set(failed.map(key)).size,
      compositeFailedReasons: [...new Set(failed.map((e) => e.args!.data!.compositeFailed!))],
      unsupported: [...new Set(failed.flatMap((e) => e.args?.data?.unsupportedProperties ?? []))],
      busy: run.busy,
      file
    };
  } finally {
    if (cdp) await within(cdp.detach(), 'Detaching from the page').catch(() => {});
    await opened.close();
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
      calls: r.calls,
      busy: r.busy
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
  // This run's own unpacked copy goes when the process does, however it ends.
  // It never throws, so Playwright's own exit cleanup (which kills the browser) still runs after it.
  process.on('exit', () => {
    try {
      rmSync(anime, { recursive: true, force: true });
    } catch {
      // Left for the next run's folder to sit beside: each run unpacks into its own.
    }
  });
  // Interrupted runs exit through the handler above too.
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ] as const)
    process.once(signal, () => process.exit(code));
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
    const time = new Date().toISOString();
    const out = resolve(args.out ?? join(WORK, `${time.replace(/[:.]/g, '-')}.json`));
    mkdirSync(dirname(out), { recursive: true });
    const failures = Object.fromEntries(motion.map((e) => [e, checkFailures(checks[e], e)]));
    if (motion.some((e) => failures[e].length)) {
      writeFileSync(out, JSON.stringify({ schemaVersion: 1, issue: 5053, animejs: ANIME, time, checks, failures }, null, 2));
      throw new Error(
        `Correctness failed, so nothing was timed (${out}):\n${motion.flatMap((e) => failures[e].map((f) => `  ${e}: ${f}`)).join('\n')}`
      );
    }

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
    if (!args['no-trace']) for (const e of motion) traces[e] = await tracedRun(browser, harness[e], e, out);

    const result = {
      schemaVersion: 1,
      issue: 5053,
      animejs: ANIME,
      browser: { name: 'chromium', version: browser.version(), headless: true },
      machine: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, cores: cpus().length },
      time,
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
      rows.push([c, e, ms(f.cadence), ms(f.p50), ms(f.p95), ms(f.maxOfRuns), pct(f.late), ms(f.work), String(f.calls)]);
    }
  }
  const frames = table(
    ['Condition', 'Engine', 'Idle cadence', 'p50', 'p95', 'Worst run max', 'Late intervals', 'rAF callback time', 'rAF requests'],
    rows
  );
  const traced = Object.keys(r.traces).length
    ? table(
        ['Engine', 'Stall', 'Frames drawn in stall', 'Native animations', 'Not composited'],
        (['waapi', 'anime'] as const).map((e) => {
          const t = r.traces[e] ?? {};
          const traced = Number(t.animationsTraced ?? 0);
          return [e, ms(t.stallMs), String(t.drawFramesInStall ?? 'n/a'), String(traced), traced ? String(t.compositeFailed) : 'n/a'];
        })
      )
    : '';
  return [
    size,
    'Correctness: every check held on both engines.',
    `Lines of code: waapi ${r.lines.waapi}, anime ${r.lines.anime}`,
    frames,
    traced
  ]
    .filter(Boolean)
    .join('\n\n');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exit(1);
  });
}
