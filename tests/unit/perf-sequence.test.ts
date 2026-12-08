/**
 * The WAAPI and Anime.js sequence benchmark (#5053, scripts/perf/sequence.ts): the timeline positions the native engine
 * reads as Anime.js v4 does, the fixture's expected values, and the runner's pure helpers and bundles. The browser runs
 * and the Anime.js engine itself need the pinned package from npm, so they run only in the benchmark.
 */
import { describe, expect, it } from 'vitest';
import { ANIME, bundle, checkFailures, codeLines, frameStats, integrityOf, sizeOf } from '../../scripts/perf/sequence';
import { resolveStarts, sequenceDuration } from '../../scripts/perf/sequence/positions.js';
import { STEPS, expectedAt } from '../../scripts/perf/sequence/timing.js';

describe('timeline positions', () => {
  it('starts the fixture at 0, 300 and 450 ms, 950 ms in all, from relative positions', () => {
    expect(STEPS.map((s) => s.at)).toEqual([undefined, '-=300', '<<+=150']);
    expect(resolveStarts(STEPS)).toEqual([0, 300, 450]);
    expect(sequenceDuration(STEPS)).toBe(950);
  });

  it('reads a bare offset from the end of everything so far, and < and << from the step before', () => {
    // A runs 0-800 and B 300-400, so the end so far (800) is not B's end (400).
    const base = [{ duration: 800 }, { duration: 100, at: 300 }];
    const third = (at: string) => resolveStarts([...base, { duration: 100, at }])[2];
    expect(third('-=200')).toBe(600);
    expect(third('+=50')).toBe(850);
    expect(third('<')).toBe(400);
    expect(third('<-=200')).toBe(200);
    expect(third('<<')).toBe(300);
    expect(third('<<+=25')).toBe(325);
    expect(third('<+=10')).toBe(410);
    expect(third('<<-=100')).toBe(200);
    expect(third('<+=.5')).toBe(400.5);
    expect(resolveStarts([...base, { duration: 100 }])[2]).toBe(800);
    // The end so far is the latest end of any step, not the last step's.
    expect(sequenceDuration(base)).toBe(800);
  });

  it('refuses a position before the timeline and one it cannot read', () => {
    expect(() => resolveStarts([{ duration: 100, at: '-=50' }])).toThrow(/before the timeline/);
    expect(() => resolveStarts([{ duration: 100, at: -50 }])).toThrow(/before the timeline/);
    expect(() => resolveStarts([{ duration: 100 }, { duration: 100, at: 'label' }])).toThrow(/Unknown timeline position/);
    expect(() => resolveStarts([{ duration: 100, at: '<' }])).toThrow(/before the first/);
    expect(() => resolveStarts([{ duration: 0 }])).toThrow(/takes no time/);
  });
});

describe('expected values', () => {
  it('holds each step at its from values before it starts and its to values after it ends, linear between', () => {
    expect(expectedAt(STEPS, 0)).toEqual([
      { x: -80, scale: 1, opacity: 0 },
      { x: -80, scale: 1, opacity: 0 },
      { x: 0, scale: 0.6, opacity: 0 }
    ]);
    expect(expectedAt(STEPS, 150)[0]).toEqual({ x: -60, scale: 1, opacity: 0.25 });
    const mid = expectedAt(STEPS, 600);
    expect(mid[0]).toEqual({ x: 0, scale: 1, opacity: 1 });
    expect(mid[1]).toEqual({ x: -40, scale: 1, opacity: 0.5 });
    expect(mid[2].scale).toBeCloseTo(0.72);
    expect(mid[2].opacity).toBeCloseTo(0.3);
    expect(expectedAt(STEPS, 2000)).toEqual(STEPS.map(() => ({ x: 0, scale: 1, opacity: 1 })));
  });
});

describe('runner helpers', () => {
  it('counts lines of code without blank lines or comments', () => {
    const source = `/**\n * Doc.\n */\nimport a from 'a';\n\n// note\nconst b = 1; // trailing\n/* one */ const c = 2;\n/* alone */\n<!-- markup note -->\n<!-- another -->\n`;
    expect(codeLines(source)).toBe(3);
    expect(codeLines('a;\nb;\n')).toBe(2);
  });

  it('measures intervals against the idle cadence', () => {
    const stats = frameStats([16.7, 16.7, 16.6, 50, 16.7, 25, 25.1, 16.7, 16.7, 16.7], 16.7);
    // 1.5 × 16.7 is 25.05: 25 is on time and 25.1 late.
    expect(stats).toMatchObject({ frames: 10, p50: 16.7, p95: 50, max: 50, late: 0.2 });
    expect(frameStats([20, 20], 10).late).toBe(1);
    const spread = frameStats(
      Array.from({ length: 20 }, (_, i) => i + 1),
      100
    );
    expect(spread).toMatchObject({ p50: 10, p95: 19, max: 20, late: 0 });
  });

  it('pins the release by its npm integrity', () => {
    expect(ANIME.version).toMatch(/^4\./);
    expect(ANIME.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    // The SHA-512 of the empty string, as npm writes it.
    expect(integrityOf(Buffer.alloc(0))).toBe(
      'sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg=='
    );
    expect(integrityOf(Buffer.from('abc'))).toBe(
      'sha512-3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw=='
    );
  });

  it('bundles the component with the native engine and with none, the native one adding a little', async () => {
    const none = await bundle('none', '/nonexistent', 'size');
    const waapi = await bundle('waapi', '/nonexistent', 'size');
    expect(waapi.inputs.some((i) => i.endsWith('waapi-sequence.js'))).toBe(true);
    expect(none.inputs.some((i) => i.endsWith('waapi-sequence.js'))).toBe(false);
    expect(waapi.code).toContain('.animate(');
    const a = sizeOf(none.code);
    const b = sizeOf(waapi.code);
    expect(b.raw).toBe(Buffer.byteLength(waapi.code));
    expect(b.raw).toBeGreaterThan(a.raw);
    expect(b.gzip).toBeGreaterThan(a.gzip);
    expect(b.gzip).toBeLessThan(b.raw / 2);
    expect(b.brotli).toBeGreaterThan(a.brotli);
    expect(b.brotli - a.brotli).toBeLessThan(2048);
  });
});

describe('correctness verdict', () => {
  const hold = (t: number) => ({ t, jump: 0, others: 0.003, halfway: 0, end: 0, seekBackError: 0, playedEnd: 0, styled: 0 });
  const passing = () => ({
    seek: { duration: 950, error: 0.003 },
    clock: { t: 510, error: 0, spread: 0 as number | null, clocks: 3 },
    retarget: { beforeStart: hold(110), midFlight: hold(510), afterEnd: hold(940) },
    grow: { grown: 1225, after: 1225, x: 0, reached: 0 },
    cancel: { now: { styled: 0, animations: 0, resting: true }, settled: { styled: 0, animations: 0, resting: true }, ticking: 0 },
    lifecycle: {
      cycles: 20,
      listenersAdded: 20,
      listenersLeft: 0,
      styledCards: 0,
      animations: 0,
      documentAnimations: 0,
      visibilityListeners: 0,
      hostEmpty: true,
      ticking: 0
    },
    reducedMotion: {
      moving: true,
      atRest: true,
      styled: 0,
      animations: 0,
      ticking: 0,
      stillAtRest: true,
      playDisabled: true,
      back: { startError: 0, playEnabled: true }
    }
  });

  it('passes a run where everything held', () => {
    expect(checkFailures(passing(), 'waapi')).toEqual([]);
    const anime = passing();
    anime.clock = { ...anime.clock, spread: null, clocks: 0 };
    expect(checkFailures(anime, 'anime')).toEqual([]);
  });

  it('names each thing that did not hold', () => {
    const c = passing();
    c.retarget.midFlight.end = 120;
    c.retarget.beforeStart.t = 320;
    c.clock.spread = 4;
    c.grow.grown = 950;
    c.grow.after = 990;
    c.grow.reached = -210;
    c.lifecycle.listenersLeft = 1;
    c.reducedMotion.back.playEnabled = false;
    expect(checkFailures(c, 'waapi')).toEqual([
      'clock.spread is 4, not within 0.01',
      'retarget.beforeStart held at 320, not before 300 ms',
      'retarget.midFlight.end is 120, not within 0.01',
      'grow.grown is 950, not 1225',
      'grow.after is 990, not 1225',
      'grow.reached is -210, not within 0.01',
      'lifecycle.listenersLeft is 1, not 0',
      'reducedMotion.back.playEnabled is false, not true'
    ]);
  });

  it('fails a probe that is missing', () => {
    const { seek: _, ...rest } = passing();
    expect(checkFailures(rest, 'waapi')).toEqual(['seek.error is undefined, not within 0.01', 'seek.duration is undefined, not 950']);
  });

  it('wants the native clocks compared and every mount cycle run', () => {
    const c = passing();
    c.clock = { ...c.clock, spread: null, clocks: 0 };
    c.lifecycle = { ...c.lifecycle, cycles: 0, listenersAdded: 0 };
    expect(checkFailures(c, 'waapi')).toEqual([
      'clock.clocks is 0, not 3',
      'clock.spread is null, not within 0.01',
      'lifecycle.cycles is 0, not 20',
      'lifecycle.listenersAdded is 0, not 20'
    ]);
  });
});
