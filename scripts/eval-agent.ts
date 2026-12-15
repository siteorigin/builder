/**
 * Headless agent benchmark.
 *
 *   npm run eval:agent                     Free: replays the scripted fake adapter.
 *   npm run eval:agent -- --scripted-profile local-2b   Offline on the named model's tools and context.
 *   npm run eval:agent -- --list           List the case IDs.
 *   npm run eval:agent -- --cases a,b      Run some cases.
 *   npm run eval:agent -- --out r.json     Where to write the JSON report (default .tmp/eval/).
 *   npm run eval:agent -- --trace t.jsonl  Also save each run's prompt, tool calls and outcome.
 *
 * Real providers cost money and run only with --live. Without --yes that prints the estimated cost and stops:
 *   npm run eval:agent -- --live --provider openai --model gpt-6.2-sol [--yes]
 * Keys come from OPENAI_API_KEY / ANTHROPIC_API_KEY. --input-price, --output-price and
 * --cached-input-price (USD per million tokens) set the prices the estimate and the run's cost line assume; the estimate
 * models a live run's turns and the conversation each resends, and the cost line prices the cached input the provider reported.
 *
 * Run SiteOrigin Studio's own weights through a local module exporting loadStudent(), without a server:
 *   npm run eval:agent -- --live --device-loader ./my-loader.ts --cases copy-edit-hero-heading
 * A compatible model server on this computer is free, needs no key and runs without --yes:
 *   npm run eval:agent -- --live --provider local [--base-url http://127.0.0.1:8080/v1] [--model id]
 * Without --model it uses the first model the loopback server lists. --tool-mode auto|native|constrained-json
 * overrides the model's capability profile, --prompt full|minimal the system message it is sent (minimal: a model
 * fine-tuned for SiteOrigin Studio) and --context-window the window it plans against. A server on another machine (such as
 * the free hosted fine-tuned tier) is never queried for its models:
 *   npm run eval:agent -- --live --provider local --base-url http://host:8080/v1 --model id --allow-remote --yes
 * A hosted open model (an OpenAI-compatible host that needs a key) names the variable that holds the key:
 *   npm run eval:agent -- --live --provider local --base-url https://api.deepseek.com/v1 --model deepseek-flash \
 *     --allow-remote --api-key-env DEEPSEEK_API_KEY --input-price 0.3 --output-price 1.2 --yes
 *
 * Comparing tiers (#3867): every run also writes a summary (pass rate, invalid ops, scope violations, latency) beside
 * its report, as `<report>.summary.json` or at --summary, tagged with its tier (local, hosted, frontier or scripted,
 * inferred unless --tier names it) and --label. --compare reads summaries or reports back into one table:
 *   npm run eval:agent -- --compare .tmp/eval/a.summary.json .tmp/eval/b.summary.json [--json]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ProviderId } from '@shared/api';
import type { AgentModelAdapter } from '@agent/types';
import { AnthropicAdapter } from '@agent/anthropic';
import { OpenAIAdapter } from '@agent/openai';
import { EVAL_CASES, SUITE_VERSION } from './eval/cases';
import { resolveLocalRun } from './eval/local';
import { runDeviceSuite } from './eval/device';
import {
  costUsd,
  estimateLiveRun,
  runSuite,
  ScriptedAdapter,
  scriptedAdapter,
  scriptedRun,
  tracesToJsonl,
  type EvalCase,
  type EvalReport,
  type RunOptions
} from './eval/harness';
import { formatComparison, inferTier, parseTier, readSummary, tierSummary, type SavedReport } from './eval/summary';

/** The summary's default place: beside the report, `<report>.summary.json`. */
const summaryPath = (report: string) => report.replace(/\.json$/, '') + '.summary.json';

const ASSUMED_PRICES = { inputPerMillion: 5, outputPerMillion: 25 };
/** What cached input costs, as a share of ordinary input, when --cached-input-price is not given. */
const CACHED_INPUT_SHARE = 0.1;
/** What writing to the cache costs, as a share of ordinary input (Anthropic's five-minute cache). */
const CACHE_WRITE_SHARE = 1.25;

/** The prices the estimate before a run and the cost line after it share, so both read a run the same way. */
function pricesFrom(values: { 'input-price'?: string; 'output-price'?: string; 'cached-input-price'?: string }) {
  // A blank flag (an empty shell variable) is an error, not a price of zero.
  const given = (v: string | undefined, fallback: number) => (v === undefined ? fallback : v.trim() === '' ? NaN : Number(v));
  const inputPerMillion = given(values['input-price'], ASSUMED_PRICES.inputPerMillion);
  const outputPerMillion = given(values['output-price'], ASSUMED_PRICES.outputPerMillion);
  const cachedInputPerMillion = given(values['cached-input-price'], inputPerMillion * CACHED_INPUT_SHARE);
  if (![inputPerMillion, outputPerMillion, cachedInputPerMillion].every((p) => Number.isFinite(p) && p >= 0))
    throw new Error('Prices must be numbers of zero or more.');
  return { inputPerMillion, outputPerMillion, cachedInputPerMillion, cacheWritePerMillion: inputPerMillion * CACHE_WRITE_SHARE };
}

/** Each case's script, played as the model its profile names. */
const scripted: RunOptions = { adapterName: 'scripted-fake', model: 'scripted', adapter: scriptedAdapter };

/** A cloud provider's key is only ever sent to that provider's own API, so a cloud run takes no --base-url. */
function liveAdapter(provider: string, model: string): () => AgentModelAdapter {
  if (provider === 'openai') {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error('Set OPENAI_API_KEY to run against OpenAI.');
    return () => new OpenAIAdapter(key, model);
  }
  if (provider === 'anthropic') {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('Set ANTHROPIC_API_KEY to run against Anthropic.');
    return () => new AnthropicAdapter(key, model);
  }
  throw new Error(`Unknown provider "${provider}". Use openai, anthropic or local.`);
}

function printSummary(report: EvalReport, prices: ReturnType<typeof pricesFrom> | null) {
  const s = report.summary;
  console.log(
    `\n${report.adapter.name} (${report.adapter.model}): ${s.passed}/${s.cases} passed (${Math.round(s.passRate * 100)}%), mean score ${s.meanScore.toFixed(2)}`
  );
  console.log(
    `turns ${s.turns} · tool calls ${s.toolCalls} · tokens ${s.inputTokens} in${s.cachedInputTokens ? ` (${s.cachedInputTokens} cached)` : ''} / ${s.outputTokens} out · ${(s.latencyMs / 1000).toFixed(1)}s`
  );
  if (prices)
    console.log(
      `cost ≈ $${costUsd(s, prices).toFixed(2)} for the requests that finished at $${prices.inputPerMillion}/M input, $${prices.cachedInputPerMillion}/M cached input, $${prices.outputPerMillion}/M output${report.cases.some((c) => c.tokensEstimated) ? ' (tokens estimated)' : ''}`
    );
  console.log(
    `invalid ops ${s.invalidOps} · scope violations ${s.scopeViolations} · validate clean ${s.validateClean}/${s.cases} · compile clean ${s.compileClean}/${s.cases}`
  );
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      list: { type: 'boolean' },
      cases: { type: 'string' },
      out: { type: 'string' },
      trace: { type: 'string' },
      live: { type: 'boolean' },
      'scripted-profile': { type: 'string' },
      'device-loader': { type: 'string' },
      yes: { type: 'boolean' },
      provider: { type: 'string' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      'tool-mode': { type: 'string' },
      'allow-remote': { type: 'boolean' },
      'api-key-env': { type: 'string' },
      prompt: { type: 'string' },
      'context-window': { type: 'string' },
      tier: { type: 'string' },
      label: { type: 'string' },
      summary: { type: 'string' },
      compare: { type: 'boolean' },
      json: { type: 'boolean' },
      'input-price': { type: 'string' },
      'output-price': { type: 'string' },
      'cached-input-price': { type: 'string' }
    }
  });
  const replay = values['scripted-profile'];
  const deviceLoader = values['device-loader'];
  if (deviceLoader !== undefined) {
    if (!values.live || !deviceLoader.trim()) throw new Error('Use --live --device-loader with a local module path.');
    if (
      values.provider !== undefined ||
      values.model !== undefined ||
      values['base-url'] !== undefined ||
      values['tool-mode'] !== undefined ||
      values['allow-remote'] ||
      (values.tier !== undefined && values.tier !== 'local')
    )
      throw new Error('--device-loader selects the local model and its tools. Omit provider, model and server options.');
  }
  if (replay !== undefined && values.live) throw new Error('--scripted-profile is offline and cannot be combined with --live.');
  if ((values.prompt !== undefined || values['context-window'] !== undefined) && !(values.live && values.provider === 'local'))
    throw new Error('--prompt and --context-window apply only to --live --provider local.');
  if (values.compare) {
    if (!positionals.length) throw new Error('--compare needs the summary or report files to compare.');
    const rows = positionals.map((file) => readSummary(JSON.parse(readFileSync(file, 'utf8')), file));
    console.log(values.json ? JSON.stringify(rows, null, 2) : formatComparison(rows));
    return 0;
  }
  if (positionals.length) throw new Error(`Unexpected argument: ${positionals.join(' ')}.`);
  // Each file the run writes is its own: one named twice would leave only the last written.
  const named = [
    values.out && resolve(values.out),
    values.summary ? resolve(values.summary) : values.out && summaryPath(resolve(values.out)),
    values.trace && resolve(values.trace)
  ].filter((f): f is string => !!f);
  if (new Set(named).size < named.length) throw new Error('--out, --summary and --trace must name different files.');
  const tier = values.tier === undefined ? undefined : parseTier(values.tier);
  if (values.list) {
    for (const c of EVAL_CASES) console.log(`${c.id}@${c.version}\t${c.category}\t${c.prompt}`);
    return 0;
  }
  let cases: EvalCase[] = EVAL_CASES;
  if (values.cases) {
    const wanted = values.cases.split(',').map((s) => s.trim());
    const unknown = wanted.filter((id) => !EVAL_CASES.some((c) => c.id === id));
    if (unknown.length) throw new Error(`Unknown case: ${unknown.join(', ')}. Use --list.`);
    cases = EVAL_CASES.filter((c) => wanted.includes(c.id));
  }

  let options = scripted;
  let capabilities = new ScriptedAdapter([]).capabilities();
  if (replay !== undefined) ({ options, capabilities } = scriptedRun(replay));
  let remote = false;
  if (values.live && !deviceLoader) {
    if (!values.provider || (values.provider !== 'local' && !values.model)) throw new Error('--live needs --provider and --model.');
    if (
      values.provider !== 'local' &&
      (values['tool-mode'] !== undefined ||
        values['allow-remote'] ||
        values['base-url'] !== undefined ||
        values['api-key-env'] !== undefined)
    )
      throw new Error('--base-url, --tool-mode, --allow-remote and --api-key-env apply only to --provider local.');
    const keyEnv = values['api-key-env'];
    const apiKey = keyEnv === undefined ? undefined : process.env[keyEnv]?.trim();
    if (keyEnv !== undefined && !apiKey) throw new Error(`--api-key-env names ${keyEnv}, which is not set.`);
    const local =
      values.provider === 'local'
        ? await resolveLocalRun({
            baseURL: values['base-url'],
            model: values.model,
            toolMode: values['tool-mode'],
            allowRemote: values['allow-remote'],
            apiKey,
            prompt: values.prompt,
            contextWindow: values['context-window']
          })
        : null;
    const model = local?.model ?? values.model!;
    const make = local?.make ?? liveAdapter(values.provider, model);
    // A model on this computer costs nothing and sends nothing anywhere, so there is nothing to confirm.
    if (!local || local.remote) {
      const prices = pricesFrom(values);
      // The free scripted run measures how large these cases are.
      const dry = await runSuite(cases, scripted, capabilities);
      const est = estimateLiveRun(dry.report.cases, cases, prices);
      console.warn(
        `\nWARNING: this calls ${values.provider} ${model} for ${cases.length} cases and ${local ? 'sends project content to another machine, which may cost money' : 'costs real money'}.`
      );
      console.warn(
        `Estimated cost: about $${est.usd.toFixed(2)}, from ~${est.turns} model turns that resend a growing conversation (~${Math.round(est.inputTokens / 1000)}k input, ~${Math.round(est.outputTokens / 1000)}k output tokens) at an assumed $${prices.inputPerMillion}/M input, $${prices.outputPerMillion}/M output, with no cache hits; a run that takes more turns costs more. Not a quote.`
      );
      if (est.largeBuilds.length)
        console.warn(
          `Large builds (many turns, each resending the whole conversation): ${est.largeBuilds.map((b) => `${b.id} ~${b.turns} turns, about $${b.usd.toFixed(2)}`).join('; ')}.`
        );
      if (!values.yes) {
        console.warn('Nothing was sent. Add --yes to run it.');
        return 2;
      }
    }
    options = { adapterName: values.provider, model, adapter: make, provider: values.provider as ProviderId };
    capabilities = make().capabilities();
    remote = local?.remote ?? false;
  }

  const onCase: RunOptions['onCase'] = (r) =>
    console.log(
      `${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  (${r.turns} turns, ${r.toolCalls} calls, ${r.status})${
        r.pass
          ? ''
          : `  ${r.checks
              .filter((x) => !x.pass)
              .map((x) => x.id)
              .join(', ')}`
      }`
    );
  const { report, traces } = deviceLoader
    ? await runDeviceSuite(deviceLoader, cases, onCase)
    : await runSuite(cases, { ...options, onCase }, capabilities);
  // Only a run that costs money gets a cost line; the scripted fake and a model on this computer cost nothing.
  printSummary(report, values.live && !deviceLoader && (values.provider !== 'local' || remote) ? pricesFrom(values) : null);

  const out = resolve(values.out ?? join('.tmp', 'eval', `agent-${report.generatedAt.replace(/[:.]/g, '-')}.json`));
  mkdirSync(dirname(out), { recursive: true });
  const runTier = deviceLoader ? 'local' : (tier ?? inferTier(values.live ? values.provider : undefined, remote));
  const label = values.label || replay || (deviceLoader ? report.adapter.model : runTier);
  const saved: SavedReport = { suiteVersion: SUITE_VERSION, tier: runTier, label, ...report };
  writeFileSync(out, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(`Report: ${out}`);
  const summary = tierSummary(report, { tier: runTier, label, suiteVersion: SUITE_VERSION });
  const summaryFile = values.summary ? resolve(values.summary) : summaryPath(out);
  mkdirSync(dirname(summaryFile), { recursive: true });
  writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`Summary: ${summaryFile}`);
  if (values.trace) {
    const file = resolve(values.trace);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, tracesToJsonl(traces));
    console.log(`Traces: ${file}`);
  }
  return report.summary.passed === report.summary.cases ? 0 : 1;
}

main().then(
  // Exits once stdout has taken everything written to it, so a piped --json comparison arrives whole.
  (code) => process.stdout.write('', () => process.exit(code)),
  (e) => {
    console.error((e as Error).message);
    process.exit(2);
  }
);
