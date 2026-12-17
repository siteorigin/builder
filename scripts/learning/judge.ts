/**
 * The files and requests side of the hindsight judge (src/agent/learning-judge.ts): reads an export's trajectories,
 * asks an open model (@shared/teacher-endpoints, never OpenAI or Anthropic) for each run's verdict beside the checks
 * made in code, and appends one verdict a line to a verdicts file. A run already judged there, of the same trajectory,
 * rubric and judge, is not asked again, so a stopped run resumes where it left off; one whose requests kept failing is
 * left for the next.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { appendFile, open, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { openReasoning, reportedThinkingTokens, hitReplyLimit, type OpenReply, type OpenReasoning } from '@agent/open-reasoning';
import type { TrajectoryExample } from '@agent/learning-export';
import {
  codedChecks,
  combineVerdict,
  judgeDigest,
  reviewPrompt,
  reviewConsensus,
  readOpinion,
  type FirstReview,
  type ModelVerdict,
  JUDGE_RUBRIC_VERSION,
  latestVerdict,
  parseVerdict,
  trajectoryDigest,
  type VerdictRecord
} from '@agent/learning-judge';
import { localModelProfile } from '@shared/local-models';
import { refusedTeachingRequest, teachingStop } from '@shared/teacher-limits';
import type { TeacherEndpoint } from '@shared/teacher-endpoints';
import { lineReader } from './export';
import { driveQueue } from './workers';
import { hostCharge, type Charge } from './usage';

export const JUDGE_USAGE =
  'Usage: npm run learning:judge -- [--live] [--stop-after-usd <amount>] [--concurrency <n>] --out <verdicts.jsonl> <export folder or trajectories.jsonl>';

export interface JudgeArgs {
  live: boolean;
  stopAfterUsd?: number;
  input: string;
  out: string;
  concurrency: number;
}

export function parseJudgeArgs(argv: readonly string[]): JudgeArgs | { error: string } {
  let live = false;
  let stopAfterUsd: number | undefined;
  let out: string | undefined;
  let concurrency = 4;
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = (name: string) => (a === name ? argv[++i] : a.slice(name.length + 1));
    if (a === '--live') live = true;
    else if (a === '--stop-after-usd' || a.startsWith('--stop-after-usd=')) {
      stopAfterUsd = Number(value('--stop-after-usd'));
      if (!Number.isFinite(stopAfterUsd) || stopAfterUsd <= 0) return { error: '--stop-after-usd takes a positive dollar amount.' };
    } else if (a === '--out' || a.startsWith('--out=')) out = value('--out');
    else if (a === '--concurrency' || a.startsWith('--concurrency=')) {
      concurrency = Number(value('--concurrency'));
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32)
        return { error: `--concurrency takes a whole number from 1 to 32. ${JUDGE_USAGE}` };
    } else if (a.startsWith('--')) return { error: `Unknown option ${a}. ${JUDGE_USAGE}` };
    else inputs.push(a);
  }
  if (!out || out.startsWith('--')) return { error: `Name the verdicts file with --out. ${JUDGE_USAGE}` };
  if (inputs.length !== 1) return { error: `Name one export folder or trajectories file. ${JUDGE_USAGE}` };
  return { input: inputs[0], out, concurrency, live, ...(stopAfterUsd === undefined ? {} : { stopAfterUsd }) };
}

/** The trajectories of an export folder (its trajectories.jsonl) or of a trajectories file. */
export async function* trajectoryRows(input: string): AsyncGenerator<TrajectoryExample> {
  const file = existsSync(join(input, 'trajectories.jsonl')) ? join(input, 'trajectories.jsonl') : input;
  if (!existsSync(file)) throw new Error(`${input} is neither an export folder nor a trajectories file.`);
  let no = 0;
  for await (const line of lineReader(file)) {
    no++;
    if (!line.trim()) continue;
    let parsed: TrajectoryExample;
    try {
      parsed = JSON.parse(line) as TrajectoryExample;
    } catch {
      throw new Error(`Line ${no} of ${file} is not JSON.`);
    }
    yield parsed;
  }
}

export async function readTrajectories(input: string): Promise<TrajectoryExample[]> {
  const rows: TrajectoryExample[] = [];
  for await (const t of trajectoryRows(input)) rows.push(t);
  return rows;
}

/**
 * The verdicts already in `file`, which is rewritten without a line a stopped run left cut off, and ended with a line
 * break, so what is appended next starts a line of its own. One judge writes to a file at a time.
 */
export async function readExistingVerdicts(file: string): Promise<VerdictRecord[]> {
  // The reader checks the record identity. latestVerdict validates both answers for this trajectory.
  return (await readExistingReviews(file)) as VerdictRecord[];
}

async function readExistingReviews(file: string): Promise<FirstReview[]> {
  if (!existsSync(file)) return [];
  const kept: FirstReview[] = [];
  const text = await readFile(file, 'utf8');
  let torn = text.length > 0 && !text.endsWith('\n');
  const lines = text.split('\n');
  // The last line with anything on it: only it can be one a stopped run cut off.
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let v: unknown;
    let parsed = true;
    try {
      v = JSON.parse(line);
    } catch {
      parsed = false;
    }
    if (parsed && isVerdictRow(v)) kept.push(v);
    // A last line cut off mid-write, after whole verdicts. Anything else is no verdicts file (a recording, an export
    // or another file named as --out by mistake), which is never rewritten.
    else if (i === last && !parsed && kept.length) torn = true;
    else throw new Error(`${file} is not a verdicts file (line ${i + 1}): name a new file, or the one learning:judge wrote.`);
  }
  if (torn) {
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, kept.map((v) => JSON.stringify(v) + '\n').join(''), { mode: 0o600 });
    await rename(temp, file);
  }
  return kept;
}

/**
 * A row that says which run of which trajectory it judged, and by which judge: the mark of a verdicts file. Whether its
 * answer reads as one is decided when a verdict is picked for a run, as the export decides it.
 */
function isVerdictRow(v: unknown): v is FirstReview {
  const r = v as Partial<FirstReview> | null;
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.runId === 'string' &&
    typeof r.conversationId === 'string' &&
    typeof r.digest === 'string' &&
    typeof r.v === 'number' &&
    typeof r.judge?.host === 'string' &&
    typeof r.judge.model === 'string' &&
    !!r.model &&
    typeof r.model === 'object'
  );
}

type ReviewCharge = Charge & { cutoff?: { digest: string; host: string; limit: number } };

function cutoffKey(digest: string, judge: FirstReview['judge'], review: 'task' | 'evidence') {
  return JSON.stringify([digest, judge.host, judge.model, review]);
}

/** Reuse only numeric limits. Resuming one review must never show it a partial answer or the other review. */
async function readCutoffs(file: string): Promise<Map<string, number>> {
  const limits = new Map<string, number>();
  if (!existsSync(file)) return limits;
  for await (const line of lineReader(file)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as ReviewCharge & { v: number; review: 'task' | 'evidence' };
    if (row.v !== JUDGE_RUBRIC_VERSION || !row.cutoff) continue;
    const { digest, host, limit } = row.cutoff;
    if (limit !== 16_000 && limit !== 24_000 && limit !== 32_000 && limit !== 32_768) continue;
    const key = cutoffKey(digest, { host, model: row.model }, row.review);
    limits.set(key, Math.max(limits.get(key) ?? 0, limit));
  }
  return limits;
}

export interface JudgeOptions {
  /** Batches preserve approved verdicts on the same trajectory and rubric even when the default judge changes. */
  preserveCurrent?: boolean;
  /** A batch checkpoints a valid first answer before paying for verification. */
  checkpoint?: {
    existing: readonly FirstReview[];
    cutoffs?: ReadonlyMap<string, number>;
    write(review: FirstReview): Promise<void>;
  };
  endpoint: TeacherEndpoint;
  concurrency: number;
  signal: AbortSignal;
  /** Appends one verdict. */
  write(record: VerdictRecord): Promise<void>;
  log(message: string): void;
  fetch?: typeof fetch;
  /** Waits between attempts; tests pass a quick one. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  attempts?: number;
  /** Account for every reply, even one the judge must be asked to correct. */
  onCharge?: (charge: ReviewCharge, meta: TrajectoryExample['meta'], review: 'task' | 'evidence') => void;
  /** Raw judge traces belong to the private collection, never verdicts or the next review. */
  onReasoning?: (
    row: Omit<FirstReview, 'model'> & { review: 'task' | 'evidence'; attempt: number; trace: OpenReasoning; rawOnly: true; cutoff?: true }
  ) => void;
  pause?: () => string | undefined;
}

export interface JudgeRunSummary {
  judged: number;
  skipped: number;
  pending: number;
  keep: number;
  rerun: number;
  drop: number;
  paused?: string;
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });

/** Asks the judge about every trajectory not judged yet, `concurrency` at a time, and writes each verdict as it comes. */
export async function judgeRuns(
  trajectories: readonly TrajectoryExample[],
  existing: readonly VerdictRecord[],
  opts: JudgeOptions
): Promise<JudgeRunSummary> {
  const send = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? wait;
  const attempts = opts.attempts ?? 4;
  // Every verdict on each run of each conversation: one on this very trajectory, by this rubric and judge, is enough.
  const runKey = (m: { conversationId: string; runId: string }) => `${m.conversationId}\u0000${m.runId}`;
  const had = new Map<string, VerdictRecord[]>();
  for (const v of existing) had.set(runKey(v), [...(had.get(runKey(v)) ?? []), v]);
  const summary: JudgeRunSummary = { judged: 0, skipped: 0, pending: 0, keep: 0, rerun: 0, drop: 0 };
  const queue = trajectories.filter((t) => {
    // The verdict the export would take (the latest on this very trajectory, by this rubric) is this judge's.
    const latest = latestVerdict(t, had.get(runKey(t.meta)) ?? []);
    const skip =
      !!latest && (opts.preserveCurrent || (latest.judge.host === opts.endpoint.host && latest.judge.model === opts.endpoint.model));
    if (skip) summary.skipped++;
    return !skip;
  });
  const profile = localModelProfile(opts.endpoint.model);
  const fields = profile.requestFields ?? {};
  /** Set when the host refuses the key, model or further requests: no run is asked again. */
  let fatal = '';

  const judge = { host: opts.endpoint.host, model: opts.endpoint.model };
  const saved = new Map<string, FirstReview>();
  for (const r of opts.checkpoint?.existing ?? []) {
    if (r.v === JUDGE_RUBRIC_VERSION && r.judge.host === judge.host && r.judge.model === judge.model) saved.set(r.digest, r);
  }
  // Each review gets a new two-message request. No previous verdict, hint or rationale is shared.
  const ask = async (
    t: TrajectoryExample,
    evidence: string,
    digest: string,
    review: 'task' | 'evidence'
  ): Promise<ModelVerdict | string> => {
    // Long editor reviews and cross-checking each Welcome card can spend 16k tokens
    // on reasoning alone. A cutoff would force another paid read of the entire run.
    const verifyCards = review === 'evidence' && t.meta.toolMode === 'welcome';
    const previous = opts.checkpoint?.cutoffs?.get(cutoffKey(digest, judge, review)) ?? 0;
    const longReview = (verifyCards || evidence.length > 60_000 || previous >= 16_000) && (profile.maxOutput ?? 0) >= 32_000;
    // A very long trajectory can exhaust even the enlarged review. On resume keep every step
    // and the same rubric, use the remaining output allowance and ask for a compact response.
    const exhausted = previous >= 32_000;
    const retryLimit = exhausted && (profile.maxOutput ?? 0) >= 32_768 ? 32_768 : longReview ? 32_000 : 24_000;
    let limit = previous >= 24_000 ? retryLimit : longReview || previous ? 24_000 : 16_000;
    const numbers = `wasted_steps must be an array of integers from 1 through ${t.turns.length}, or [] if none. Use the bracketed assistant step numbers. Parallel calls share a step. Do not put strings, call numbers, objects or reasons in this array.`;
    const concise = exhausted
      ? '\nReserve room for the complete JSON verdict. Check every step against the full rubric. Keep the analysis concise, group repeated operations and avoid restating the transcript.'
      : '';
    // At the provider ceiling another increase is impossible. Keep the full evidence and rubric.
    // Give the reviewer a bounded way to organise the work without sharing any earlier answer.
    const atCeiling =
      previous === 32_768
        ? '\nUse one structured pass. For each step and each claim, compare the evidence with the applicable criteria once. Track issues by step number in short phrases. After covering every criterion, resolve conflicts, check the required fields and return the JSON immediately. Avoid repeatedly translating or recounting the same material.'
        : '';
    let formatReminder = t.meta.toolMode === 'welcome' ? '\n' + numbers : '';
    const body = () =>
      JSON.stringify({
        model: opts.endpoint.model,
        messages: [
          { role: 'system', content: reviewPrompt(t.meta.toolMode, review, t.meta.trainingTask) + concise + formatReminder + atCeiling },
          { role: 'user', content: evidence }
        ],
        response_format: { type: 'json_object' },
        // A reasoning model spends much of it thinking: less, and the answer can come back empty.
        max_tokens: limit,
        temperature: 0.2,
        ...fields
      });
    let problem = '';
    for (let attempt = 0; attempt < attempts && !opts.signal.aborted && !fatal; attempt++) {
      if (attempt) {
        opts.log(`${t.meta.runId} ${review} review, ${problem.replace(/\.$/, '')}. Retrying with attempt ${attempt + 1} of ${attempts}.`);
        await sleep(Math.min(60_000, 2_000 * 2 ** attempt), opts.signal);
      }
      // Another run may have found the key refused while this one waited.
      if (opts.signal.aborted || fatal) break;
      const pause = opts.pause?.();
      if (pause) return (fatal = pause);
      let res: Response;
      try {
        res = await send(`${opts.endpoint.baseURL}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.endpoint.key}` },
          body: body(),
          // A judge that never answers is given up on, as one that fails is.
          signal: AbortSignal.any([opts.signal, AbortSignal.timeout(10 * 60_000)]),
          redirect: 'error'
        });
      } catch {
        problem = opts.signal.aborted ? 'stopped' : 'the request failed';
        if (attempt + 1 === attempts && !opts.signal.aborted) fatal ||= 'The judge host remained unreachable after retries.';
        continue;
      }
      if (!res.ok) {
        // The body is the host's, and is never logged: it may repeat the request.
        problem = `the judge answered ${res.status}`;
        const after = Number(res.headers.get('retry-after'));
        const stop = await refusedTeachingRequest(res);
        if (stop) return (fatal = stop);
        // A host outage affects the whole queue. Leave the remaining requests for recovery.
        if (res.status >= 500 && attempt + 1 === attempts)
          fatal ||= `The judge host remained unavailable (HTTP ${res.status}) after retries.`;
        if (after > 0 && attempt < attempts - 1) await sleep(Math.min(120_000, after * 1000), opts.signal);
        continue;
      }
      let json: OpenReply;
      try {
        json = (await res.json()) ?? {};
      } catch {
        opts.onCharge?.(hostCharge('judge', opts.endpoint.model, undefined), t.meta, review);
        problem = 'the judge’s answer was not JSON';
        continue;
      }
      const stop = json.error ? teachingStop(0, JSON.stringify(json.error)) : undefined;
      if (stop) return (fatal = stop.message);
      const cutoff = hitReplyLimit(json, limit);
      const charge: ReviewCharge = hostCharge('judge', opts.endpoint.model, json.usage);
      if (cutoff) charge.cutoff = { digest, host: judge.host, limit };
      opts.onCharge?.(charge, t.meta, review);
      opts.onReasoning?.({
        ...(cutoff ? { cutoff: true as const } : {}),
        v: JUDGE_RUBRIC_VERSION,
        judge,
        review,
        digest,
        runId: t.meta.runId,
        conversationId: t.meta.conversationId,
        attempt: attempt + 1,
        rawOnly: true,
        trace: openReasoning(json.choices?.[0]?.message, opts.endpoint.key, reportedThinkingTokens(json.usage))
      });
      if (cutoff) {
        problem = `the judge hit its ${limit} token output limit`;
        // One larger response is cheaper than repeatedly paying for incomplete judgments.
        if (limit === retryLimit) return problem;
        limit = retryLimit;
        continue;
      }
      const text = typeof json.choices?.[0]?.message?.content === 'string' ? json.choices[0].message.content : '';
      const model = parseVerdict(text, t.turns.length, t.meta.frontierAccess);
      if ('error' in model) {
        problem = text.trim() ? model.error : 'the judge’s answer was empty';
        // The parser supplies fixed validation messages. Never feed a reviewer's failed draft to another request.
        if (text.trim())
          formatReminder = `\nCheck the JSON format before returning it. ${model.error} ${numbers} Include issues, wasted_steps, hint and frontier_review.`;
        continue;
      }
      return model;
    }
    return fatal || problem || 'stopped';
  };

  const pair = async (t: TrajectoryExample): Promise<VerdictRecord | string> => {
    const coded = codedChecks(t);
    const digest = trajectoryDigest(t);
    const evidence = judgeDigest(t, coded);
    const prior = saved.get(digest);
    const cached =
      prior && prior.runId === t.meta.runId && prior.conversationId === t.meta.conversationId ? readOpinion(t, prior.model) : undefined;
    const model = cached ?? (await ask(t, evidence, digest, 'task'));
    if (typeof model === 'string') return model;
    const first: FirstReview = {
      v: JUDGE_RUBRIC_VERSION,
      runId: t.meta.runId,
      conversationId: t.meta.conversationId,
      digest,
      judge,
      model
    };
    if (!cached) await opts.checkpoint?.write(first);
    const verification = await ask(t, evidence, digest, 'evidence');
    if (typeof verification === 'string') return verification;
    return { ...first, verification, coded, ...combineVerdict(t, reviewConsensus(model, verification), coded) };
  };

  // A write failure must not close the shared writer while another reply is still in flight.
  await driveQueue(
    queue,
    opts.concurrency,
    () => opts.signal.aborted || !!fatal,
    async (t) => {
      try {
        const got = await pair(t);
        if (typeof got === 'string') {
          if (got !== 'stopped' && got !== fatal) opts.log(`${t.meta.runId}: left for the next run, ${got}.`);
          return;
        }
        await opts.write(got);
        summary.judged++;
        summary[got.final]++;
      } catch (error) {
        fatal ||= 'A judgment could not be recorded.';
        throw error;
      }
    }
  );
  if (fatal) {
    summary.paused = fatal;
    opts.log(`Stopped: ${fatal}`);
  }
  summary.pending = queue.length - summary.judged;
  return summary;
}

/** Standalone outputs each have their own ledgers, even when they share a folder. */
export function reviewFiles(file: string, kind: 'standalone' | 'batch' = 'standalone') {
  const prefix = kind === 'batch' ? join(dirname(file), 'judge-') : file + '.';
  return { first: prefix + 'first.jsonl', usage: prefix + 'usage.jsonl', reasoning: prefix + 'reasoning.jsonl' };
}

/** Store private reasoning outside verdicts. The two CLI paths checkpoint and meter the same calls. */
export async function verdictWriter(
  file: string,
  files = reviewFiles(file)
): Promise<Required<Pick<JudgeOptions, 'write' | 'checkpoint' | 'onCharge' | 'onReasoning'>> & { close(): Promise<void> }> {
  const existing = await readExistingReviews(files.first);
  const cutoffs = await readCutoffs(files.usage);
  const handle = await open(file, 'a', 0o600);
  let chain = Promise.resolve();
  return {
    checkpoint: {
      existing,
      cutoffs,
      write: (record) => (chain = chain.then(() => appendFile(files.first, JSON.stringify(record) + '\n', { mode: 0o600 })))
    },
    onCharge: (charge, { runId, conversationId }, review) => {
      const row = { v: JUDGE_RUBRIC_VERSION, runId, conversationId, review, ...charge };
      appendFileSync(files.usage, JSON.stringify(row) + '\n', { mode: 0o600 });
    },
    onReasoning: (row) => appendFileSync(files.reasoning, JSON.stringify(row) + '\n', { mode: 0o600 }),
    write: (record) => (chain = chain.then(() => handle.appendFile(JSON.stringify(record) + '\n'))),
    close: async () => {
      try {
        await chain;
      } finally {
        await handle.close();
      }
    }
  };
}
