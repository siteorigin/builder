import { describe, expect, it } from 'vitest';
import type { PerfRecord } from '../../src/shared/perf';
import { Trace } from '../../scripts/perf/results';
import { chainFor, type FixtureFacts, versionsScenario, VERSIONS_WINDOWS } from '../../scripts/perf/scenarios';
import { FIXTURES } from '../../scripts/perf/fixtures';

let seq = 0;
const m = (name: string, t: number, extra: Partial<PerfRecord> = {}): PerfRecord => ({
  kind: 'mark',
  name,
  t,
  proc: 'main',
  pid: 1,
  seq: ++seq,
  ...extra
});
const r = (name: string, t: number, extra: Partial<PerfRecord> = {}) => m(name, t, { proc: 'renderer', pid: 2, ...extra });
const span = (name: string, t: number, ms: number, extra: Partial<PerfRecord> = {}) => m(name, t, { kind: 'span', ms, ...extra });
const facts: FixtureFacts = {
  spec: FIXTURES.small,
  pages: 3,
  entries: 0,
  assets: 0,
  projectComponents: 0,
  homePageId: 'pg_home',
  homeRoute: '/',
  heroId: 'n_hero',
  heading: 'Welcome'
};
const edge = (window: string, e: 'start' | 'end') => ({ attrs: { scenario: 'versions', window, edge: e } });

/** A trace of the three windows, each 100 ms apart, with the main process's counters at each edge. */
function trace(drop?: string): Trace {
  const records: PerfRecord[] = [];
  let t = 1000;
  let hashed = 0;
  for (const w of VERSIONS_WINDOWS) {
    const before = { 'snapshot.filesHashed': hashed, 'versions.gitStats': 10, 'media.reads': 5 };
    hashed += w === 'saveGit' ? 400 : 0;
    const after = { 'snapshot.filesHashed': hashed, 'versions.gitStats': w === 'reopen' ? 60 : 30, 'media.reads': w === 'save' ? 30 : 5 };
    records.push(r('versions.window', t, edge(w, 'start')), m('versions.window', t + 1, { ...edge(w, 'start'), c: before }));
    if (w === 'saveGit')
      records.push(span('versions.capture', t + 20, 30), span('versions.gitWrite', t + 45, 20), span('versions.measureGit', t + 50, 12));
    if (w === 'reopen') records.push(span('versions.load', t + 60, 7));
    records.push(m('versions.window', t + 99, { ...edge(w, 'end'), c: after }), r('versions.window', t + 100, edge(w, 'end')));
    t += 1000;
  }
  return new Trace(records.filter((x) => !(drop && x.name === drop)));
}

describe('versions metrics', () => {
  it('follows open', () => {
    expect(chainFor(['versions']).map((s) => s.name)).toEqual(['launch', 'open', 'versions']);
  });

  it('times each window from its marks and counts what the main process did in it', () => {
    const got = versionsScenario.measure(trace(), facts);
    expect(got.missing).toEqual([]);
    for (const w of VERSIONS_WINDOWS) expect(got.metrics[`versions.${w}.ms`]).toEqual({ unit: 'ms', value: 100 });
    expect(got.metrics['versions.save.mediaReads']).toEqual({ unit: 'count', value: 25 });
    expect(got.metrics['versions.saveGit.filesHashed']).toEqual({ unit: 'count', value: 400 });
    expect(got.metrics['versions.saveGit.gitStats']).toEqual({ unit: 'count', value: 20 });
    expect(got.metrics['versions.reopen.gitStats']).toEqual({ unit: 'count', value: 50 });
    expect(got.metrics['versions.saveGit.measureGit']).toEqual({ unit: 'ms', value: 12 });
    expect(got.metrics['versions.saveGit.capture']).toEqual({ unit: 'ms', value: 30 });
    expect(got.metrics['versions.saveGit.gitWrite']).toEqual({ unit: 'ms', value: 20 });
    expect(got.metrics['versions.reopen.load']).toEqual({ unit: 'ms', value: 7 });
    expect(got.metrics['versions.save.bytesHashed']?.unit).toBe('bytes');
  });

  it('fails rather than reporting nothing when a mark or span is missing', () => {
    expect(versionsScenario.measure(trace('versions.load'), facts).missing).toContain('versions.load (reopen)');
    expect(versionsScenario.measure(trace('versions.measureGit'), facts).missing).toContain('versions.measureGit (saveGit)');
    const noWindows = versionsScenario.measure(trace('versions.window'), facts);
    expect(noWindows.missing).toContain('versions.window save start (renderer)');
    expect(noWindows.metrics['versions.save.ms']).toBeUndefined();
  });
});
