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
  it.each([500, 2000, 23])('marks exactly %i placements, each named once', (nodes) => {
    const html = bridgePage(nodes);
    const ids = [...html.slice(html.indexOf('<body>')).matchAll(/data-so-node="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(nodes);
    expect(new Set(ids).size).toBe(nodes);
    for (const id of ['perf-a', 'perf-b', 'perf-c']) expect(ids).toContain(id);
    // The probe runs before the bridge, so the bridge's lookups go through its counters.
    expect(html.indexOf('__perfBridge')).toBeGreaterThan(-1);
    expect(html.indexOf('__perfBridge')).toBeLessThan(html.indexOf('/bridge.js'));
  });

  it('refuses a page too small for the scenarios', () => {
    expect(() => bridgePage(3)).toThrow(/at least 4/);
  });
});

describe('the bridge benchmark’s checks and table', () => {
  const sample = (wanted: object, over: object = {}) => ({
    id: 1,
    counts: { ...zero, handlers: 1, handlerMs: 0 },
    result: {},
    ok: true,
    unclosed: 0,
    expect: wanted,
    ...over
  });

  it('takes the middle value', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it('fails a selection the bridge never measured', () => {
    const s = sample({ rectsSelected: 'perf-a' });
    expect(sampleProblem('select', s, [])).toMatch(/no outline and spacing/);
    // An outline of something else, or one without spacing, is not the selection measured.
    expect(
      sampleProblem('select', s, [{ type: 'rects', payload: { selectedDesc: { node: 'perf-b' }, selected: [{}], spacing: {} } }])
    ).toMatch(/no outline/);
    expect(
      sampleProblem('select', s, [{ type: 'rects', payload: { selectedDesc: { node: 'perf-a' }, selected: [{}], spacing: null } }])
    ).toMatch(/no outline/);
    expect(
      sampleProblem('select', s, [{ type: 'rects', payload: { selectedDesc: { node: 'perf-a' }, selected: [{}], spacing: {} } }])
    ).toBeNull();
  });

  it('fails a hover the bridge never reported, and a trigger that reached too few listeners', () => {
    const s = sample({ hover: 'perf-a', rectsHovered: 'perf-a' }, { counts: { ...zero, handlers: 2, handlerMs: 0 } });
    expect(sampleProblem('hover', s, [{ type: 'rects', payload: { hoveredDesc: { node: 'perf-a' }, hovered: [{}] } }])).toMatch(
      /no hover reported/
    );
    expect(
      sampleProblem('hover', s, [
        { type: 'hover', payload: { chain: [{ node: 'perf-a' }] } },
        { type: 'rects', payload: { hoveredDesc: { node: 'perf-a' }, hovered: [{}] } }
      ])
    ).toBeNull();
    expect(sampleProblem('hover', { ...s, counts: { ...s.counts, handlers: 1 } }, [])).toMatch(/1 time\(s\), not 2/);
    expect(sampleProblem('scroll', sample({}, { unclosed: 1 }), [])).toMatch(/never left/);
    expect(sampleProblem('style', sample({}, { ok: false }), [])).toMatch(/check after the trigger failed/);
  });

  it('prints one row per page size and scenario', () => {
    const run: BridgeRun = {
      sizes: [500],
      iterations: 1,
      warmup: 0,
      durationMs: 1234,
      cases: [
        { nodes: 500, scenario: 'select', samples: [zero], median: { ...zero, frameMs: 12.345, getComputedStyle: 33 }, messageTypes: {} }
      ]
    };
    const lines = bridgeTable(run).split('\n');
    expect(lines[1]).toMatch(/placements\s+scenario\s+sync ms\s+frame ms/);
    expect(lines[3]).toMatch(/^500\s+selection rect refresh\s+0\.00\s+12\.3\s+0\s+0\s+0\s+0\s+33\s+0\s+0$/);
  });
});

describe.skipIf(!chromiumInstalled())('the bridge benchmark against the real bridge', () => {
  it('runs every scenario and counts the bridge’s work', async () => {
    const run = await runBridgeBench({ bridge, sizes: [40], iterations: 2, warmup: 1 });
    expect(run.cases.map((c) => c.scenario)).toEqual([...SCENARIOS]);
    const at = (s: string) => run.cases.find((c) => c.scenario === s)!.median;
    // Measuring a selection walks the page for its marks, reads styles and tells the editor.
    expect(at('select').markedWalks).toBeGreaterThan(0);
    expect(at('select').getComputedStyle).toBeGreaterThan(0);
    expect(at('select').frames).toBeGreaterThan(0);
    expect(at('select').messages).toBeGreaterThan(0);
    // A hover is reported, and its outline measured, before its frame.
    expect(at('hover').messages).toBeGreaterThanOrEqual(2);
    expect(at('hover').syncMs).toBeGreaterThan(0);
    expect(at('scroll').messages).toBeGreaterThan(0);
    expect(at('style').getComputedStyle).toBeGreaterThan(0);
    // An attribute no part of the bridge watches costs it nothing.
    expect(at('mutation')).toMatchObject({ querySelectorAll: 0, markedWalks: 0, getComputedStyle: 0, frames: 0, messages: 0 });
  }, 60000);
});
