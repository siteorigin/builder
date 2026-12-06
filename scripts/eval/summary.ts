/**
 * One line per benchmark run, for comparing tiers (#3867): a fine-tuned model on this computer, the free hosted
 * fine-tuned model, and a frontier model. `npm run eval:agent` writes one beside its full report, and
 * `npm run eval:agent -- --compare a.json b.json` reads any number of them (or the full reports) back into one table.
 */
import type { EvalReport } from './harness';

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
  /** A free label for the run ("fine-tuned-2b", "qwen-35b-a4b"), the tier's own name when none was given. */
  label: string;
  adapter: string;
  model: string;
  toolCalling: string;
  /** The system message the model was sent: `minimal` for a model fine-tuned for Builder (#3862). */
  prompt: 'full' | 'minimal';
  contextWindowTokens: number;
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
  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    suiteVersion: opts.suiteVersion,
    generatedAt: report.generatedAt,
    tier: opts.tier,
    label: opts.label || opts.tier,
    adapter: report.adapter.name,
    model: report.adapter.model,
    toolCalling: caps.toolCalling,
    prompt: caps.prompt === 'minimal' ? 'minimal' : 'full',
    contextWindowTokens: caps.contextWindowTokens,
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
    failed: report.cases.filter((c) => !c.pass).map((c) => c.id)
  };
}

/**
 * A summary from a file `eval:agent` wrote: its summary as it is, or a full report, whose tier is inferred from its
 * adapter (a full report does not record whether a local server was on this computer, so it reads as `local`).
 */
export function readSummary(json: unknown, file = 'input'): TierSummary {
  const o = json as Partial<TierSummary> & Partial<EvalReport> & { suiteVersion?: number; tier?: unknown; summary?: unknown };
  if (o && typeof o === 'object' && typeof o.tier === 'string' && typeof o.passRate === 'number' && o.latencyMs && typeof o.latencyMs === 'object') return o as TierSummary;
  if (o && typeof o === 'object' && o.adapter && o.summary && Array.isArray(o.cases)) {
    const report = o as EvalReport;
    const provider = report.adapter.name === 'scripted-fake' ? undefined : report.adapter.name;
    return tierSummary(report, { tier: inferTier(provider, false), suiteVersion: typeof o.suiteVersion === 'number' ? o.suiteVersion : 0 });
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
  const head = ['label', 'tier', 'model', 'prompt', 'tools', 'window', 'pass', 'rate', 'invalid ops', 'scope', 'median', 'p95', 'total', 'tokens in/out'];
  const body = rows.map((r) => [r.label, r.tier, r.model, r.prompt, r.toolCalling, String(r.contextWindowTokens), `${r.passed}/${r.cases}`, pct(r.passRate), String(r.invalidOps), String(r.scopeViolations), secs(r.latencyMs.median), secs(r.latencyMs.p95), secs(r.latencyMs.total), `${r.inputTokens}/${r.outputTokens}${r.tokensEstimated ? ' (est.)' : ''}`]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = [line(head), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)];
  const versions = [...new Set(rows.map((r) => r.suiteVersion))];
  if (versions.length > 1) out.push('', `Note: these runs used different suite versions (${versions.join(', ')}), so their cases differ.`);
  return out.join('\n');
}
