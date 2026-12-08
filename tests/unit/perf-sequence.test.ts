/**
 * The WAAPI and Anime.js sequence benchmark (#5053, scripts/perf/sequence.ts): the timeline positions the native engine
 * reads as Anime.js v4 does, the fixture's expected values, and the runner's pure helpers and bundles. The browser runs
 * and the Anime.js engine itself need the pinned package from npm, so they run only in the benchmark.
 */
import { describe, expect, it } from 'vitest';
import { ANIME, bundle, codeLines, frameStats, integrityOf, sizeOf } from '../../scripts/perf/sequence';
import { resolveStarts, sequenceDuration } from '../../scripts/perf/sequence/positions.js';
import { STEPS, expectedAt } from '../../scripts/perf/sequence/timing.js';

describe('timeline positions', () => {
  it('starts the fixture at 0, 300 and 450 ms, 950 ms in all', () => {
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
    expect(resolveStarts([...base, { duration: 100 }])[2]).toBe(800);
  });

  it('refuses a position before the timeline and one it cannot read', () => {
    expect(() => resolveStarts([{ duration: 100, at: '-=50' }])).toThrow(/before the timeline/);
    expect(() => resolveStarts([{ duration: 100 }, { duration: 100, at: 'label' }])).toThrow(/Unknown timeline position/);
  });
});

describe('expected values', () => {
  it('holds each step at its from values before it starts and its to values after it ends, linear between', () => {
    expect(expectedAt(STEPS, 0)).toEqual([
      { x: -80, scale: 1, opacity: 0 },
      { x: -80, scale: 1, opacity: 0 },
      { x: 0, scale: 0.6, opacity: 0 }
    ]);
    const mid = expectedAt(STEPS, 600);
    expect(mid[0]).toEqual({ x: 0, scale: 1, opacity: 1 });
    expect(mid[1]).toEqual({ x: -40, scale: 1, opacity: 0.5 });
    expect(mid[2].scale).toBeCloseTo(0.72);
    expect(mid[2].opacity).toBeCloseTo(0.3);
    expect(expectedAt(STEPS, 2000).every((v) => v.x === 0 && v.scale === 1 && v.opacity === 1)).toBe(true);
  });
});

describe('runner helpers', () => {
  it('counts lines of code without blank lines or comments', () => {
    const source = `/**\n * Doc.\n */\nimport a from 'a';\n\n// note\nconst b = 1; // trailing\n/* one */ const c = 2;\n<!-- markup note -->\n`;
    expect(codeLines(source)).toBe(3);
  });

  it('measures intervals against the idle cadence', () => {
    const stats = frameStats([16.7, 16.7, 16.6, 50, 16.7], 16.7);
    expect(stats).toMatchObject({ frames: 5, p50: 16.7, max: 50, late: 0.2 });
  });

  it('pins the release by its npm integrity', () => {
    expect(ANIME.version).toMatch(/^4\./);
    expect(integrityOf(Buffer.from('x'))).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
    expect(integrityOf(Buffer.from('x'))).not.toBe(ANIME.integrity);
  });

  it('bundles the component with the native engine and with none, the native one adding a little', async () => {
    const none = await bundle('none', '/nonexistent', 'size');
    const waapi = await bundle('waapi', '/nonexistent', 'size');
    expect(waapi.inputs.some((i) => i.endsWith('waapi-sequence.js'))).toBe(true);
    expect(none.inputs.some((i) => i.endsWith('waapi-sequence.js'))).toBe(false);
    expect(waapi.code).toContain('.animate(');
    const a = sizeOf(none.code);
    const b = sizeOf(waapi.code);
    expect(b.gzip).toBeGreaterThan(a.gzip);
    expect(b.brotli - a.brotli).toBeLessThan(2048);
  });
});
