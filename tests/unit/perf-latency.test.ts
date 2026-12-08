import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { PerfRecord } from '../../src/shared/perf';
import { percentile, Trace } from '../../scripts/perf/results';
import {
  chainFor,
  devStylesheets,
  frameLatency,
  INSERT_LATENCY_KINDS,
  insertLatency,
  LATENCY_SAMPLES,
  measureLatency,
  measureStyleLatency,
  STYLE_LATENCY_KINDS,
  styleLatency,
  stylesheetRewrites,
  type LatencyFrame
} from '../../scripts/perf/scenarios';
import { STYLES_DIR } from '../../src/generator/index';

let seq = 0;
const r = (name: string, t: number, attrs?: PerfRecord['attrs']): PerfRecord => ({
  kind: 'mark',
  name,
  t,
  proc: 'renderer',
  pid: 2,
  seq: ++seq,
  ...(attrs ? { attrs } : {})
});

describe('percentile', () => {
  it('is the nearest-rank value, always one measured', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect(percentile(twenty, 50)).toBe(10);
    expect(percentile(twenty, 95)).toBe(19);
    expect(percentile(twenty, 100)).toBe(20);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5], 0)).toBe(1);
    expect(percentile([], 50)).toBeNaN();
    // A rank that is a whole number is that value, not the next.
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 7)).toBe(7);
    expect(percentile(hundred, 95)).toBe(95);
    // The values are left as they were.
    expect(twenty[0]).toBe(20);
  });
});

describe('frameLatency', () => {
  const f = (t: number, state: LatencyFrame['state'], clean = true): LatencyFrame => ({ t, state, clean });

  it('times the first frame that showed the edit, and counts the stale frames from the commit on', () => {
    // Input at 100, the editor's commit at 140: the page shows the change at 166, saved and clean from 199.
    const frames = [
      f(83, 'old'),
      f(116, 'old'),
      f(133, 'old'),
      f(150, 'old'),
      f(166, 'new', false),
      f(183, 'new', false),
      f(199, 'new'),
      f(216, 'new')
    ];
    expect(frameLatency(frames, 100, 140)).toEqual({ firstVisual: 166, clean: 199, stale: 1 });
    // A run that began before the input is this edit's only from the input on.
    expect(frameLatency([f(10, 'old'), f(20, 'new'), f(30, 'new')], 25, 25).clean).toBe(30);
    // A frame drawn at the commit itself counts, as one drawn at the input does.
    expect(frameLatency([f(100, 'new'), f(140, 'old'), f(150, 'new')], 100, 140)).toEqual({ firstVisual: 100, clean: 150, stale: 1 });
  });

  it('counts a frame that stepped back after showing the edit, and takes the clean run that lasted', () => {
    const frames = [f(10, 'old'), f(20, 'new', false), f(30, 'old'), f(40, 'new'), f(50, 'other'), f(60, 'new'), f(70, 'new')];
    expect(frameLatency(frames, 5, 15)).toEqual({ firstVisual: 20, clean: 60, stale: 2 });
  });

  it('shows no clean run when the last frame still has the editor’s overlay or another state', () => {
    expect(frameLatency([f(10, 'new'), f(20, 'new', false)], 0, 0).clean).toBeNull();
    expect(frameLatency([f(10, 'new'), f(20, 'missing', false)], 0, 0)).toEqual({ firstVisual: 10, clean: null, stale: 1 });
    expect(frameLatency([f(10, 'old'), f(20, 'old')], 0, 0)).toEqual({ firstVisual: null, clean: null, stale: 2 });
    // A frame read as clean but not the saved result ends no clean run.
    expect(frameLatency([f(10, 'new'), f(20, 'other', true)], 0, 0).clean).toBeNull();
    expect(frameLatency([], 0, 0)).toEqual({ firstVisual: null, clean: null, stale: 0 });
  });

  it('takes a scrub’s colours on the way as its first change, and counts them as stale after the commit', () => {
    const frames = [f(10, 'old'), f(20, 'other', false), f(30, 'other', false), f(40, 'new', false), f(50, 'other', false), f(60, 'new')];
    expect(frameLatency(frames, 15, 35)).toEqual({ firstVisual: 40, clean: 60, stale: 1 });
    expect(frameLatency(frames, 15, 35, true)).toEqual({ firstVisual: 20, clean: 60, stale: 1 });
    // Nothing on the page is no change, even for a scrub.
    expect(frameLatency([f(10, 'old'), f(20, 'missing', false), f(30, 'other', false)], 15, 35, true).firstVisual).toBe(30);
  });

  it('never counts a frame drawn before the input as the change', () => {
    expect(frameLatency([f(10, 'new'), f(20, 'old'), f(30, 'new')], 15, 25).firstVisual).toBe(30);
  });
});

describe('dev stylesheet rewrites', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const styles = () => join(dir, '.siteorigin', 'cache', 'dev', ...STYLES_DIR.split('/'));

  it('see a stylesheet replaced, even by the same bytes, and nothing when none was', () => {
    dir = mkdtempSync(join(tmpdir(), 'perf-latency-'));
    mkdirSync(join(styles(), 'parts'), { recursive: true });
    writeFileSync(join(styles(), 'tokens.css'), ':root{--a:1}');
    writeFileSync(join(styles(), 'site.css'), 'body{}');
    writeFileSync(join(styles(), 'parts', 'x.css'), '.x{}');
    writeFileSync(join(styles(), 'notes.txt'), 'not a stylesheet');
    const before = devStylesheets(dir);
    expect([...before.keys()].map((p) => relative(styles(), p).split(sep).join('/')).sort()).toEqual([
      'parts/x.css',
      'site.css',
      'tokens.css'
    ]);
    expect(stylesheetRewrites(before, devStylesheets(dir))).toBe(0);
    // Replaced as the app writes them: a temporary file renamed into place, here with the very same bytes.
    writeFileSync(join(styles(), '.tmp'), ':root{--a:1}');
    renameSync(join(styles(), '.tmp'), join(styles(), 'tokens.css'));
    expect(stylesheetRewrites(before, devStylesheets(dir))).toBe(1);
    rmSync(join(styles(), 'site.css'));
    writeFileSync(join(styles(), 'global.css'), 'html{}');
    expect(stylesheetRewrites(before, devStylesheets(dir))).toBe(3);
  });

  it('find none in a project with no preview files yet', () => {
    dir = mkdtempSync(join(tmpdir(), 'perf-latency-'));
    expect(devStylesheets(dir).size).toBe(0);
  });
});

/** A scenario's start and end, and `n` samples of each kind, sample k of each from `base + k * 1000`. */
function latencyTrace(scenario: string, kinds: readonly string[], n = LATENCY_SAMPLES, extra: PerfRecord[] = []) {
  const records: PerfRecord[] = [r('scenario.start', 0, { scenario })];
  let revision = 10;
  kinds.forEach((kind, j) => {
    for (let k = 0; k < n; k++) {
      const input = (j * 100 + k) * 1000;
      const rev = ++revision;
      // First change k ms after the input; clean 100 + k ms after; the preview says it shows the revision at 120 ms.
      records.push(r('canvas.revisionApplied', input + 120, { revision: rev }));
      records.push(
        r('latency.sample', input + Math.max(120, 100 + k), {
          scenario,
          kind,
          i: k,
          revision: rev,
          input,
          firstVisual: input + k,
          clean: input + 100 + k,
          stale: k % 2,
          frames: 30,
          clockErr: 0.6
        })
      );
    }
  });
  records.push(...extra, r('scenario.end', 1e9, { scenario }));
  return new Trace(records);
}

describe('latency metrics', () => {
  it('report each kind’s p50 and p95 of the first change and the reconciled completion, and its stale frames', () => {
    const got = measureLatency(latencyTrace('insertLatency', INSERT_LATENCY_KINDS), 'insertLatency', INSERT_LATENCY_KINDS);
    expect(got.missing).toEqual([]);
    for (const kind of INSERT_LATENCY_KINDS) {
      const v = (metric: string) => got.metrics[`insertLatency.${kind}.${metric}`];
      // First changes 0…19 ms: the 10th and 19th. Reconciled: the later of 120 ms and 100 + k: 120 up to k = 20.
      expect(v('firstVisual.p50')).toEqual({ unit: 'ms', value: 9 });
      expect(v('firstVisual.p95')).toEqual({ unit: 'ms', value: 18 });
      expect(v('reconciledHmr.p50')).toEqual({ unit: 'ms', value: 120 });
      expect(v('reconciledHmr.p95')).toEqual({ unit: 'ms', value: 120 });
      expect(v('staleFrames')).toEqual({ unit: 'count', value: 10 });
      expect(v('samples')).toEqual({ unit: 'count', value: LATENCY_SAMPLES });
    }
    expect(insertLatency.measure(latencyTrace('insertLatency', INSERT_LATENCY_KINDS), {} as never).missing).toEqual([]);
  });

  it('take the page drawing the saved result after the preview said it showed it as the completion', () => {
    const late = new Trace(
      latencyTrace('insertLatency', ['delete']).records.map((x) =>
        x.name === 'latency.sample'
          ? {
              ...x,
              t: (x.attrs!.input as number) + 500 + (x.attrs!.i as number),
              attrs: { ...x.attrs, clean: (x.attrs!.input as number) + 500 + (x.attrs!.i as number) }
            }
          : x
      )
    );
    const got = measureLatency(late, 'insertLatency', ['delete']);
    expect(got.metrics['insertLatency.delete.reconciledHmr.p50']).toEqual({ unit: 'ms', value: 509 });
    expect(got.metrics['insertLatency.delete.reconciledHmr.p95']).toEqual({ unit: 'ms', value: 518 });
  });

  it('name a kind with too few samples, or a revision the preview never said it showed, instead of timing less', () => {
    expect(measureLatency(latencyTrace('insertLatency', ['insert'], 19), 'insertLatency', ['insert']).missing).toEqual([
      `latency.sample insert (19 of ${LATENCY_SAMPLES}, each once)`
    ]);
    const unshown = new Trace(
      latencyTrace('insertLatency', ['reorder']).records.filter((x) => !(x.name === 'canvas.revisionApplied' && x.attrs?.revision === 13))
    );
    const got = measureLatency(unshown, 'insertLatency', ['reorder']);
    expect(got.missing).toEqual(['canvas.revisionApplied (reorder 3)']);
    expect(got.metrics['insertLatency.reorder.firstVisual.p50']).toBeUndefined();
    // A sample done twice, or one too many, is not the same measurement.
    const twice = new Trace(
      latencyTrace('insertLatency', ['insert']).records.map((x) =>
        x.name === 'latency.sample' && x.attrs?.i === 3 ? { ...x, attrs: { ...x.attrs, i: 4 } } : x
      )
    );
    expect(measureLatency(twice, 'insertLatency', ['insert']).missing).toEqual([
      `latency.sample insert (${LATENCY_SAMPLES} of ${LATENCY_SAMPLES}, each once)`
    ]);
    expect(measureLatency(latencyTrace('insertLatency', ['insert'], 21), 'insertLatency', ['insert']).missing).toEqual([
      `latency.sample insert (21 of ${LATENCY_SAMPLES}, each once)`
    ]);
    // Twenty distinct indexes are not the twenty samples when one is not a sample's index at all.
    const fraction = new Trace(
      latencyTrace('insertLatency', ['insert']).records.map((x) =>
        x.name === 'latency.sample' && x.attrs?.i === 7 ? { ...x, attrs: { ...x.attrs, i: 7.5 } } : x
      )
    );
    expect(measureLatency(fraction, 'insertLatency', ['insert']).missing).toEqual([
      `latency.sample insert (${LATENCY_SAMPLES} of ${LATENCY_SAMPLES}, each once)`
    ]);
    // A sample without its first change is named, never taken as a time of 0.
    const blind = new Trace(
      latencyTrace('insertLatency', ['insert']).records.map((x) =>
        x.name === 'latency.sample' && x.attrs?.i === 0 ? { ...x, attrs: { ...x.attrs, firstVisual: null } } : x
      )
    );
    expect(measureLatency(blind, 'insertLatency', ['insert']).missing).toEqual([
      'latency.sample insert 1 (with its times and stale frames)'
    ]);
    // Samples of another scenario are never counted as this one's, inside its window or not.
    const own = latencyTrace('insertLatency', ['insert']);
    const foreign = latencyTrace('styleLatency', ['insert']).records.filter((x) => x.name === 'latency.sample');
    expect(measureLatency(new Trace([...own.records, ...foreign].sort((a, b) => a.t - b.t)), 'insertLatency', ['insert']).missing).toEqual(
      []
    );
    expect(measureLatency(latencyTrace('styleLatency', ['insert']), 'insertLatency', ['insert']).missing).toContain(
      'scenario.start (renderer)'
    );
  });

  it('report the stylesheets the text-only edits wrote, and need the count', () => {
    const counted = (rewrites: number) =>
      latencyTrace('styleLatency', STYLE_LATENCY_KINDS, LATENCY_SAMPLES, [
        r('latency.stylesheets', 5e8, { scenario: 'styleLatency', kind: 'text', edits: 3, rewrites })
      ]);
    const got = measureStyleLatency(counted(0));
    expect(got.missing).toEqual([]);
    expect(got.metrics['styleLatency.text.devStylesheetWrites']).toEqual({ unit: 'count', value: 0 });
    expect(got.metrics['styleLatency.token.firstVisual.p95']).toEqual({ unit: 'ms', value: 18 });
    expect(measureStyleLatency(counted(2)).metrics['styleLatency.text.devStylesheetWrites']).toEqual({ unit: 'count', value: 2 });
    expect(styleLatency.measure(latencyTrace('styleLatency', STYLE_LATENCY_KINDS), {} as never).missing).toEqual([
      'latency.stylesheets (text)'
    ]);
  });

  it('run after the fixture opens, and keep the iteration’s whole set of samples within its deadline', () => {
    expect(chainFor(['styleLatency']).map((s) => s.name)).toEqual(['launch', 'open', 'styleLatency']);
    expect(chainFor(['insertLatency', 'styleLatency']).map((s) => s.name)).toEqual(['launch', 'open', 'styleLatency', 'insertLatency']);
    expect(LATENCY_SAMPLES).toBe(20);
    expect(styleLatency.deadlineMs).toBeGreaterThan(5 * 60_000);
    expect(insertLatency.deadlineMs).toBeGreaterThan(5 * 60_000);
  });
});
