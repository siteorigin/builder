/**
 * The preview bridge benchmark (`npm run perf:bridge`, scripts/perf/bridge-bench.ts): its generated pages, its checks
 * that each scenario did its job, its table, and one short run of every scenario against the real bridge in headless
 * Chromium, so a benchmark that silently measures nothing fails here.
 */
import { describe, expect, it } from 'vitest';
import {
  bridgePage,
  bridgeTable,
  chromiumInstalled,
  median,
  medianCounts,
  runBridgeBench,
  sampleProblem,
  SCENARIOS,
  type BridgeCounts,
  type BridgeRun
} from '../../scripts/perf/bridge-bench';
import { bridge } from './bridge-script';

const zero: BridgeCounts = {
  syncMs: 0,
  frameMs: 0,
  frames: 0,
  querySelectorAll: 0,
  querySelector: 0,
  markedWalks: 0,
  getComputedStyle: 0,
  messages: 0,
  messageBytes: 0
};

describe('the bridge benchmark’s page', () => {
  it.each([500, 2000, 23, 4])('marks exactly %i placements, each named once', (nodes) => {
    const html = bridgePage(nodes);
    const body = html.slice(html.indexOf('<body>'));
    const ids = [...body.matchAll(/data-so-node="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(nodes);
    expect(new Set(ids).size).toBe(nodes);
    for (const id of ['perf-a', 'perf-b', 'perf-c']) expect(ids).toContain(id);
    // The probe runs before the bridge, so the bridge's lookups go through its counters.
    expect(html.indexOf('__perfBridge')).toBeGreaterThan(-1);
    expect(html.indexOf('__perfBridge')).toBeLessThan(html.indexOf('/bridge.js'));
  });

  it('refuses a page too small for the scenarios, or a part of a placement', () => {
    expect(() => bridgePage(3)).toThrow(/at least 4/);
    expect(() => bridgePage(4.5)).toThrow(/at least 4/);
  });
});

describe('the bridge benchmark’s checks and table', () => {
  const sample = (wanted: object, over: object = {}) => ({
    id: 1,
    counts: { ...zero, frames: 1, handlers: 1, handlerMs: 0 },
    result: {},
    ok: true,
    unclosed: 0,
    expect: wanted,
    ...over
  });
  const rects = (payload: Record<string, unknown>) => ({ type: 'rects', payload });
  const selectedA = { selectedDesc: { node: 'perf-a' }, selected: [{}], spacing: {} };

  it('takes the middle value of each count', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([10, 2, 1])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
    const counts = medianCounts([
      { ...zero, syncMs: 3, getComputedStyle: 30, messages: 1 },
      { ...zero, syncMs: 1, getComputedStyle: 10, messages: 3 },
      { ...zero, syncMs: 2, getComputedStyle: 20, messages: 2 }
    ]);
    expect(counts).toEqual({ ...zero, syncMs: 2, getComputedStyle: 20, messages: 2 });
  });

  it('fails a selection the bridge never measured', () => {
    const s = sample({ rectsSelected: 'perf-a' });
    expect(sampleProblem('select', s, [])).toMatch(/no outline and spacing/);
    // An outline of something else, none at all, or one without spacing, is not the selection measured.
    expect(sampleProblem('select', s, [rects({ ...selectedA, selectedDesc: { node: 'perf-b' } })])).toMatch(/no outline/);
    expect(sampleProblem('select', s, [rects({ ...selectedA, selected: [] })])).toMatch(/no outline/);
    expect(sampleProblem('select', s, [rects({ ...selectedA, spacing: null })])).toMatch(/no outline/);
    expect(sampleProblem('select', s, [rects(selectedA)])).toBeNull();
  });

  it('fails a scroll the bridge measured at the wrong place, or without the selection', () => {
    const s = sample({ rectsScrollY: 300, rectsSelected: 'perf-a' });
    expect(sampleProblem('scroll', s, [rects({ ...selectedA, viewport: { scrollY: 300 } })])).toBeNull();
    expect(sampleProblem('scroll', s, [rects({ ...selectedA, viewport: { scrollY: 0 } })])).toMatch(/at scroll 300/);
    expect(sampleProblem('scroll', s, [rects({ ...selectedA, selected: [], viewport: { scrollY: 300 } })])).toMatch(/at scroll 300/);
    expect(sampleProblem('scroll', s, [rects({ ...selectedA, spacing: null, viewport: { scrollY: 300 } })])).toMatch(/at scroll 300/);
  });

  it('fails a hover the bridge never reported, or reported for another placement', () => {
    const s = sample({ hover: 'perf-a', rectsHovered: 'perf-a' }, { counts: { ...zero, frames: 1, handlers: 2, handlerMs: 0 } });
    const outline = rects({ hoveredDesc: { node: 'perf-a' }, hovered: [{}] });
    expect(sampleProblem('hover', s, [outline])).toMatch(/no hover reported/);
    expect(sampleProblem('hover', s, [{ type: 'hover', payload: { chain: [{ node: 'perf-b' }] } }, outline])).toMatch(/no hover reported/);
    const hover = { type: 'hover', payload: { chain: [{ node: 'perf-a' }] } };
    expect(sampleProblem('hover', s, [hover])).toMatch(/no outline reported for the hover/);
    expect(sampleProblem('hover', s, [hover, rects({ hoveredDesc: { node: 'perf-b' }, hovered: [{}] })])).toMatch(/no outline reported/);
    expect(sampleProblem('hover', s, [hover, rects({ hoveredDesc: { node: 'perf-a' }, hovered: [] })])).toMatch(/no outline reported/);
    expect(sampleProblem('hover', s, [hover, outline])).toBeNull();
  });

  it('fails a trigger that reached too few listeners, left one open, ran no frame or failed its check', () => {
    const hover = sample({}, { counts: { ...zero, frames: 1, handlers: 1, handlerMs: 0 } });
    expect(sampleProblem('hover', hover, [])).toMatch(/1 time\(s\), not 2/);
    for (const scenario of ['select', 'scroll', 'style'] as const)
      expect(sampleProblem(scenario, sample({}, { counts: { ...zero, frames: 1, handlers: 0, handlerMs: 0 } }), [])).toMatch(
        /0 time\(s\), not 1/
      );
    for (const scenario of ['hover', 'select', 'scroll', 'style'] as const)
      expect(sampleProblem(scenario, sample({}, { counts: { ...zero, frames: 0, handlers: 2, handlerMs: 0 } }), [])).toMatch(
        /nothing in the frames/
      );
    // A mutation no listener hears and no frame follows is the scenario working.
    expect(sampleProblem('mutation', sample({}, { counts: { ...zero, handlers: 0, handlerMs: 0 } }), [])).toBeNull();
    expect(sampleProblem('scroll', sample({}, { unclosed: 1 }), [])).toMatch(/never left/);
    expect(sampleProblem('mutation', sample({}, { ok: false }), [])).toMatch(/check after the trigger failed/);
  });

  it('prints one row per page size and scenario, in the order run', () => {
    const counts = (n: number): BridgeCounts => ({
      syncMs: n / 100,
      frameMs: n + 0.345,
      frames: 1,
      querySelectorAll: n + 1,
      querySelector: n + 2,
      markedWalks: n + 3,
      getComputedStyle: n + 4,
      messages: 2,
      messageBytes: n * 10
    });
    const run: BridgeRun = {
      sizes: [500, 2000],
      iterations: 1,
      warmup: 0,
      durationMs: 1234,
      cases: [
        { nodes: 500, scenario: 'select', samples: [], median: counts(12), messageTypes: {} },
        { nodes: 2000, scenario: 'style', samples: [], median: counts(40), messageTypes: {} }
      ]
    };
    const lines = bridgeTable(run).split('\n');
    expect(lines[1].split(/\s{2,}/)).toEqual([
      'placements',
      'scenario',
      'sync ms',
      'frame ms',
      'frames',
      'qSA',
      'qS',
      'marked walks',
      'gCS',
      'messages',
      'bytes'
    ]);
    expect(lines[3].trim().split(/\s+/)).toEqual([
      '500',
      'selection',
      'rect',
      'refresh',
      '0.12',
      '12.3',
      '1',
      '13',
      '14',
      '15',
      '16',
      '2',
      '120'
    ]);
    expect(lines[4].trim().split(/\s+/)).toEqual([
      '2000',
      'style-preview',
      'update',
      '0.40',
      '40.3',
      '1',
      '41',
      '42',
      '43',
      '44',
      '2',
      '400'
    ]);
    expect(lines[5]).toBe('');
  });
});

describe.skipIf(!chromiumInstalled())('the bridge benchmark against the real bridge', () => {
  it('runs every scenario and counts the bridge’s work', async () => {
    const run = await runBridgeBench({ bridge, sizes: [40], iterations: 2, warmup: 1 });
    expect(run.cases.map((c) => c.scenario)).toEqual([...SCENARIOS]);
    // The warm-up is left out.
    for (const c of run.cases) expect(c.samples).toHaveLength(2);
    const at = (s: string) => run.cases.find((c) => c.scenario === s)!;
    // Measuring a selection walks the page for its marks, reads styles and tells the editor where it is.
    expect(at('select').median.markedWalks).toBeGreaterThan(0);
    expect(at('select').median.querySelectorAll).toBeGreaterThanOrEqual(at('select').median.markedWalks);
    expect(at('select').median.getComputedStyle).toBeGreaterThan(0);
    expect(at('select').median.frames).toBeGreaterThan(0);
    expect(at('select').median.frameMs).toBeGreaterThan(0);
    expect(at('select').median.messageBytes).toBeGreaterThan(0);
    expect(at('select').messageTypes).toEqual({ rects: 2 });
    // A hover is reported, and its outline measured as soon as the editor answers.
    expect(at('hover').messageTypes).toMatchObject({ hover: 2, rects: expect.any(Number) });
    expect(at('hover').median.syncMs).toBeGreaterThan(0);
    expect(at('scroll').messageTypes.rects).toBeGreaterThan(0);
    // A style pick over the editor's port is heard, laid out and measured.
    expect(at('style').median.syncMs).toBeGreaterThan(0);
    expect(at('style').median.getComputedStyle).toBeGreaterThan(0);
    // An attribute no part of the bridge watches costs it nothing.
    expect(at('mutation').median).toMatchObject({
      querySelectorAll: 0,
      querySelector: 0,
      markedWalks: 0,
      getComputedStyle: 0,
      frames: 0,
      messages: 0
    });
  }, 60000);
});
