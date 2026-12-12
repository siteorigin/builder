/**
 * One line per benchmark run, for comparing tiers (#3867): a fine-tuned model on this computer, the free hosted
 * fine-tuned model, and a frontier model. `npm run eval:agent` writes one beside its full report, and
 * `npm run eval:agent -- --compare a.json b.json` reads any number of them (or the full reports) back into one table.
 */
import { REPORT_SCHEMA_VERSION, type EvalReport } from './harness';

export const SUMMARY_SCHEMA_VERSION = 1;

/**
 * Where a run's model sits. `local`: a server on this computer. `hosted`: an OpenAI-compatible server elsewhere, as the
 * free hosted tier is reached today. `frontier`: a cloud provider's own API. `scripted`: the free replay, which measures
 * the suite and the pipeline rather than a model.
 */
export type Tier = 'scripted' | 'local' | 'hosted' | 'frontier';
export const TIERS: readonly Tier[] = ['scripted', 'local', 'hosted', 'frontier'];

export interface TierSummary {
  schemaVersion: number;
  suiteVersion: number;
  generatedAt: string;
  tier: Tier;
  /** A free label for the run ("fine-tuned-2b", "qwen-35b-a3b"), the tier's own name when none was given. */
  label: string;
  adapter: string;
  model: string;
  /** How the cases called tools, and the window they ran in: `mixed` and null when they differ (a scripted run plays each case's own profile). */
  toolCalling: string;
  /** The system message the model was sent: `minimal` for a model fine-tuned for Builder (#3862). */
  prompt: 'full' | 'minimal';
  contextWindowTokens: number | null;
  cases: number;
  passed: number;
  passRate: number;
  meanScore: number;
  invalidOps: number;
  scopeViolations: number;
  /** Every case's run, end to end. */
  latencyMs: { total: number; median: number; p95: number; max: number };
  inputTokens: number;
  outputTokens: number;
  /** The provider reported no usage for at least one case, so its tokens are estimated from the request size. */
  tokensEstimated: boolean;
  /** The cases run, as `id@version`, sorted: two runs compare only over the same set. */
  caseSet: string[];
  failed: string[];
}

/** The tier a run is in when none is named: the replay, a cloud provider, or a local server here or elsewhere. */
export function inferTier(provider: string | undefined, remote: boolean): Tier {
  if (!provider) return 'scripted';
  if (provider === 'local') return remote ? 'hosted' : 'local';
  return 'frontier';
}

export function parseTier(value: string): Tier {
  if ((TIERS as readonly string[]).includes(value)) return value as Tier;
  throw new Error(`Unknown --tier "${value}". Use ${TIERS.join(', ')}.`);
}

/** The value at a quantile of the sorted values, by the nearest rank. */
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

export function tierSummary(report: EvalReport, opts: { tier: Tier; label?: string; suiteVersion: number }): TierSummary {
  const s = report.summary;
  const latencies = report.cases.map((c) => c.latencyMs).sort((a, b) => a - b);
  const caps = report.adapter.capabilities;
  /** What every case ran with, as its result records it (a window a server reported mid-run included), or the adapter's when there are none. */
  const one = <T>(values: T[], fallback: T, mixed: T): T =>
    !values.length ? fallback : values.every((v) => v === values[0]) ? values[0] : mixed;
  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    suiteVersion: opts.suiteVersion,
    generatedAt: report.generatedAt,
    tier: opts.tier,
    label: opts.label || opts.tier,
    adapter: report.adapter.name,
    model: report.adapter.model,
    toolCalling: one<string>(
      report.cases.map((c) => c.toolCalling),
      caps.toolCalling,
      'mixed'
    ),
    prompt: caps.prompt === 'minimal' ? 'minimal' : 'full',
    contextWindowTokens: one<number | null>(
      report.cases.map((c) => c.contextWindowTokens),
      caps.contextWindowTokens,
      null
    ),
    cases: s.cases,
    passed: s.passed,
    passRate: s.passRate,
    meanScore: s.meanScore,
    invalidOps: s.invalidOps,
    scopeViolations: s.scopeViolations,
    latencyMs: { total: s.latencyMs, median: quantile(latencies, 0.5), p95: quantile(latencies, 0.95), max: latencies.at(-1) ?? 0 },
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    tokensEstimated: report.cases.some((c) => c.tokensEstimated),
    caseSet: report.cases.map((c) => `${c.id}@${c.version}`).sort(),
    failed: report.cases.filter((c) => !c.pass).map((c) => c.id)
  };
}

/** What `eval:agent` writes as its full report: the graded report, with the suite and the run's tier and label. */
export type SavedReport = EvalReport & { suiteVersion: number; tier: Tier; label: string };

/** A summary from a file `eval:agent` wrote: its summary as it is, or a full report, summarized as it was run. */
export function readSummary(json: unknown, file = 'input'): TierSummary {
  // A file read from disk, walked loosely: the fields that tell the two shapes apart are checked below, the rest is
  // taken as written.
  // oxlint-disable-next-line typescript/no-explicit-any -- see above
  const o = (json && typeof json === 'object' ? json : {}) as Record<string, any>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const tier = (v: unknown) => typeof v === 'string' && (TIERS as readonly string[]).includes(v);
  const isSummary =
    o.schemaVersion === SUMMARY_SCHEMA_VERSION &&
    tier(o.tier) &&
    typeof o.label === 'string' &&
    typeof o.model === 'string' &&
    typeof o.toolCalling === 'string' &&
    (o.prompt === 'full' || o.prompt === 'minimal') &&
    (o.contextWindowTokens === null || num(o.contextWindowTokens)) &&
    Array.isArray(o.caseSet) &&
    Array.isArray(o.failed) &&
    ['suiteVersion', 'cases', 'passed', 'passRate', 'meanScore', 'invalidOps', 'scopeViolations', 'inputTokens', 'outputTokens'].every(
      (k) => num(o[k])
    ) &&
    ['total', 'median', 'p95', 'max'].every((k) => num(o.latencyMs?.[k]));
  if (isSummary) return o as TierSummary;
  const isReport =
    o.schemaVersion === REPORT_SCHEMA_VERSION &&
    tier(o.tier) &&
    typeof o.label === 'string' &&
    num(o.suiteVersion) &&
    typeof o.adapter?.model === 'string' &&
    o.adapter?.capabilities &&
    ['cases', 'passed', 'passRate', 'meanScore', 'invalidOps', 'scopeViolations', 'inputTokens', 'outputTokens', 'latencyMs'].every((k) =>
      num(o.summary?.[k])
    ) &&
    Array.isArray(o.cases) &&
    o.cases.every(
      (c: { id?: unknown; version?: unknown; latencyMs?: unknown } | null) =>
        typeof c?.id === 'string' && num(c.version) && num(c.latencyMs)
    );
  if (isReport) {
    const report = o as SavedReport;
    return tierSummary(report, { tier: report.tier, label: report.label, suiteVersion: report.suiteVersion });
  }
  throw new Error(`${file} is neither an eval:agent summary nor a report.`);
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * The runs side by side, one row each, in the order given. Runs of different suite versions ran different cases, so
 * the table says so rather than set their pass rates against each other silently.
 */
export function formatComparison(rows: TierSummary[]): string {
  const head = [
    'label',
    'tier',
    'model',
    'prompt',
    'tools',
    'window',
    'pass',
    'rate',
    'invalid ops',
    'scope',
    'median',
    'p95',
    'total',
    'tokens in/out'
  ];
  const body = rows.map((r) => [
    r.label,
    r.tier,
    r.model,
    r.prompt,
    r.toolCalling,
    r.contextWindowTokens === null ? 'mixed' : String(r.contextWindowTokens),
    `${r.passed}/${r.cases}`,
    pct(r.passRate),
    String(r.invalidOps),
    String(r.scopeViolations),
    secs(r.latencyMs.median),
    secs(r.latencyMs.p95),
    secs(r.latencyMs.total),
    `${r.inputTokens}/${r.outputTokens}${r.tokensEstimated ? ' (est.)' : ''}`
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i]))
      .join('  ')
      .trimEnd();
  const out = [line(head), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)];
  const sets = [...new Set(rows.map((r) => r.caseSet.join(',')))];
  if (sets.length > 1) {
    const versions = [...new Set(rows.map((r) => r.suiteVersion))];
    const why = versions.length > 1 ? `different suite versions (${versions.join(', ')})` : 'different cases';
    out.push('', `Note: these runs used ${why}, so their pass rates do not compare directly.`);
  }
  return out.join('\n');
}
