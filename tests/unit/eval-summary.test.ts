/** The benchmark's per-tier summary and comparison (scripts/eval/summary.ts, #3867), from made-up reports: no model runs. */
import { describe, expect, it } from 'vitest';
import type { CaseResult, EvalReport } from '../../scripts/eval/harness';
import {
  formatComparison,
  inferTier,
  parseTier,
  readSummary,
  SUMMARY_SCHEMA_VERSION,
  tierSummary,
  type SavedReport
} from '../../scripts/eval/summary';

const result = (id: string, over: Partial<CaseResult> = {}): CaseResult => ({
  id,
  version: 1,
  category: 'copy',
  toolCalling: 'constrained-json',
  contextWindowTokens: 12_288,
  pass: true,
  score: 1,
  status: 'completed',
  checks: [],
  turns: 2,
  toolCalls: 1,
  inputTokens: 1000,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 50,
  tokensEstimated: false,
  latencyMs: 1000,
  invalidOps: 0,
  scopeViolations: 0,
  validateClean: true,
  compileClean: true,
  validationErrors: [],
  compileErrors: [],
  ...over
});

function report(cases: CaseResult[], over: Partial<EvalReport['adapter']> = {}): EvalReport {
  const sum = (f: (c: CaseResult) => number) => cases.reduce((n, c) => n + f(c), 0);
  const passed = cases.filter((c) => c.pass).length;
  return {
    schemaVersion: 2,
    generatedAt: '2026-12-06T00:00:00.000Z',
    adapter: {
      name: 'local',
      model: 'builder-2b',
      capabilities: {
        toolCalling: 'constrained-json',
        streaming: true,
        strictSchemas: true,
        parallelToolCalls: false,
        contextWindowTokens: 12_288,
        maxOutputTokens: 8192,
        prompt: 'minimal'
      },
      ...over
    },
    summary: {
      cases: cases.length,
      passed,
      passRate: passed / cases.length,
      meanScore: sum((c) => c.score) / cases.length,
      turns: sum((c) => c.turns),
      toolCalls: sum((c) => c.toolCalls),
      inputTokens: sum((c) => c.inputTokens),
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: sum((c) => c.outputTokens),
      latencyMs: sum((c) => c.latencyMs),
      invalidOps: sum((c) => c.invalidOps),
      scopeViolations: sum((c) => c.scopeViolations),
      validateClean: cases.length,
      compileClean: cases.length
    },
    cases
  };
}

const THREE = [
  result('a', { latencyMs: 300 }),
  result('b', { latencyMs: 9000, pass: false, score: 0.5, invalidOps: 2, scopeViolations: 1 }),
  result('c', { latencyMs: 1200, tokensEstimated: true })
];

describe('eval summary', () => {
  it('carries pass rate, invalid ops, scope violations and latency, unrounded, with the run it came from', () => {
    const s = tierSummary(report(THREE), { tier: 'local', label: 'fine-tuned-2b', suiteVersion: 4 });
    expect(s).toMatchObject({
      schemaVersion: SUMMARY_SCHEMA_VERSION,
      suiteVersion: 4,
      tier: 'local',
      label: 'fine-tuned-2b',
      adapter: 'local',
      model: 'builder-2b',
      toolCalling: 'constrained-json',
      prompt: 'minimal',
      contextWindowTokens: 12_288,
      cases: 3,
      passed: 2,
      invalidOps: 2,
      scopeViolations: 1,
      inputTokens: 3000,
      outputTokens: 150,
      tokensEstimated: true,
      failed: ['b']
    });
    expect(s.passRate).toBe(2 / 3);
    expect(s.meanScore).toBeCloseTo(2.5 / 3);
    expect(s.latencyMs).toEqual({ total: 10_500, median: 1200, p95: 9000, max: 9000 });
    expect(s.caseSet).toEqual(['a@1', 'b@1', 'c@1']);
    // It is plain JSON, read back as written.
    expect(readSummary(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it('names a model on the full prompt, and the tier itself when no label is given', () => {
    const r = report([result('a', { toolCalling: 'native', contextWindowTokens: 400_000 })], {
      name: 'openai',
      model: 'gpt-6.2-sol',
      capabilities: {
        toolCalling: 'native',
        streaming: true,
        strictSchemas: false,
        parallelToolCalls: true,
        contextWindowTokens: 400_000,
        maxOutputTokens: 128_000
      }
    });
    expect(tierSummary(r, { tier: 'frontier', suiteVersion: 4 })).toMatchObject({
      label: 'frontier',
      prompt: 'full',
      toolCalling: 'native',
      contextWindowTokens: 400_000,
      latencyMs: { total: 1000, median: 1000, p95: 1000, max: 1000 }
    });
    expect(tierSummary(report([]), { tier: 'scripted', suiteVersion: 4 }).latencyMs).toEqual({ total: 0, median: 0, p95: 0, max: 0 });
  });

  it('says what the cases ran with, mixed when they differ, and sorts the case set and latencies', () => {
    // A server that reported a smaller window mid-run: the cases' own record wins over the adapter's first reading.
    expect(tierSummary(report([result('a', { contextWindowTokens: 8192 })]), { tier: 'local', suiteVersion: 4 }).contextWindowTokens).toBe(
      8192
    );
    const mixed = tierSummary(report([result('z', { version: 2 }), result('a', { toolCalling: 'native', contextWindowTokens: 200_000 })]), {
      tier: 'scripted',
      suiteVersion: 4
    });
    expect(mixed).toMatchObject({ toolCalling: 'mixed', contextWindowTokens: null, caseSet: ['a@1', 'z@2'] });
    expect(
      formatComparison([mixed])
        .split('\n')[2]
        .split(/\s{2,}/)
        .slice(4, 6)
    ).toEqual(['mixed', 'mixed']);
    const many = Array.from({ length: 40 }, (_, i) => result(`c${i}`, { latencyMs: (40 - i) * 100 }));
    expect(tierSummary(report(many), { tier: 'local', suiteVersion: 4 }).latencyMs).toEqual({
      total: 82_000,
      median: 2000,
      p95: 3800,
      max: 4000
    });
  });

  it('infers the tier from the provider and where a local server is, and refuses an unknown one', () => {
    expect(inferTier(undefined, false)).toBe('scripted');
    expect(inferTier('local', false)).toBe('local');
    expect(inferTier('local', true)).toBe('hosted');
    expect(inferTier('openai', false)).toBe('frontier');
    expect(inferTier('anthropic', false)).toBe('frontier');
    expect(parseTier('hosted')).toBe('hosted');
    expect(() => parseTier('cloud')).toThrow(/--tier "cloud".*scripted, local, hosted, frontier/);
  });

  it('reads a full report as it was run, its tier and label included, and refuses anything else', () => {
    const saved: SavedReport = { suiteVersion: 4, tier: 'hosted', label: 'qwen-35b-a3b', ...report(THREE) };
    expect(readSummary(JSON.parse(JSON.stringify(saved)), 'r.json')).toEqual(
      tierSummary(report(THREE), { tier: 'hosted', label: 'qwen-35b-a3b', suiteVersion: 4 })
    );
    // A report without the run's tier cannot say whether its local server was this computer or another.
    expect(() => readSummary({ suiteVersion: 4, ...report(THREE) }, 'old.json')).toThrow(/old\.json is neither/);
    expect(() => readSummary({ passRate: 1 }, 'x.json')).toThrow(/x\.json is neither/);
    // Malformed summaries and reports are refused, not compared.
    const good = JSON.parse(JSON.stringify(tierSummary(report(THREE), { tier: 'local', suiteVersion: 4 })));
    expect(() => readSummary({ ...good, tier: 'bogus' }, 's.json')).toThrow(/s\.json is neither/);
    expect(() => readSummary({ ...good, latencyMs: undefined }, 's.json')).toThrow(/s\.json is neither/);
    expect(() => readSummary({ ...good, passRate: '1' }, 's.json')).toThrow(/s\.json is neither/);
    expect(() => readSummary({ ...good, toolCalling: undefined }, 's.json')).toThrow(/s\.json is neither/);
    expect(() => readSummary({ ...saved, summary: { ...saved.summary, passRate: '1' } }, 'r.json')).toThrow(/r\.json is neither/);
    expect(() => readSummary({ ...saved, cases: [{ id: 'a' }] }, 'r.json')).toThrow(/r\.json is neither/);
    expect(() => readSummary({ ...saved, schemaVersion: 1 }, 'r.json')).toThrow(/r\.json is neither/);
    expect(() => readSummary({ ...saved, tier: 'cloud' }, 'r.json')).toThrow(/r\.json is neither/);
    expect(() => readSummary(null)).toThrow(/input is neither/);
  });

  it('sets the tiers side by side, and says when their cases differ', () => {
    const local = tierSummary(report(THREE), { tier: 'local', label: 'fine-tuned-2b', suiteVersion: 4 });
    const hosted = tierSummary(report([result('a'), result('b'), result('c', { pass: false })], { model: 'qwen-4-35b-a3b' }), {
      tier: 'hosted',
      label: 'qwen-35b-a3b',
      suiteVersion: 4
    });
    const table = formatComparison([local, hosted]).split('\n');
    expect(table[0]).toMatch(
      /^label\s+tier\s+model\s+prompt\s+tools\s+window\s+pass\s+rate\s+invalid ops\s+scope\s+median\s+p95\s+total\s+tokens in\/out$/
    );
    expect(table[1]).toMatch(/^-+( +-+)+$/);
    expect(table[2].split(/\s{2,}/)).toEqual([
      'fine-tuned-2b',
      'local',
      'builder-2b',
      'minimal',
      'constrained-json',
      '12288',
      '2/3',
      '67%',
      '2',
      '1',
      '1.2s',
      '9.0s',
      '10.5s',
      '3000/150 (est.)'
    ]);
    expect(table[3].split(/\s{2,}/)).toEqual([
      'qwen-35b-a3b',
      'hosted',
      'qwen-4-35b-a3b',
      'minimal',
      'constrained-json',
      '12288',
      '2/3',
      '67%',
      '0',
      '0',
      '1.0s',
      '1.0s',
      '3.0s',
      '3000/150'
    ]);
    expect(table).toHaveLength(4);
    // The same suite version over a different subset of cases.
    const subset = tierSummary(report([result('a')]), { tier: 'frontier', suiteVersion: 4 });
    expect(formatComparison([local, subset])).toMatch(/Note: these runs used different cases/);
    expect(formatComparison([local, { ...subset, suiteVersion: 5 }])).toMatch(/Note: these runs used different suite versions \(4, 5\)/);
  });
});
