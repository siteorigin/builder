/**
 * `npm run learning:judge -- --out <verdicts.jsonl> <export folder>` plans a review. Add --live to pay for it. An
 * open model reviews each exported trajectory twice and says whether to keep it, teach it again or drop it. Checks made
 * in code can veto keeping it. The judge is named by SITEORIGIN_JUDGE_BASE_URL and SITEORIGIN_JUDGE_MODEL (DeepSeek V4.1
 * Flash 1214 on Fireworks unless they name another listed in @shared/teacher-endpoints), its key by SITEORIGIN_JUDGE_API_KEY
 * or the host's own variable (FIREWORKS_API_KEY). Then `npm run learning:export -- --verdicts <verdicts.jsonl>`.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { localKeyProblem } from '@shared/local';
import { JUDGE_ENV, TEACHER_HOSTS, readTeacherEndpoint, teacherHostName } from '@shared/teacher-endpoints';
import { pauseForSpend, usageSummary, type Charge } from './learning/usage';
import { JUDGE_RUBRIC_VERSION } from '@agent/learning-judge';
import { judgeRuns, parseJudgeArgs, readExistingVerdicts, readTrajectories, reviewFiles, verdictWriter } from './learning/judge';

const args = parseJudgeArgs(process.argv.slice(2));
if ('error' in args) {
  console.error(args.error);
  process.exit(2);
}
// A plan needs the selected judge but no key, output directory or file repairs.
const env = args.live
  ? process.env
  : { ...process.env, [JUDGE_ENV.key]: 'plan', ...Object.fromEntries(TEACHER_HOSTS.map((h) => [h.keyEnv, 'plan'])) };
const endpoint = readTeacherEndpoint(env, 'judge', localKeyProblem);
if ('refused' in endpoint) {
  console.error(`The judge can't be used: ${endpoint.refused}`);
  process.exit(2);
}
const stop = new AbortController();
process.once('SIGINT', () => {
  console.error('Stopping: the verdicts so far are kept, and the next run picks up the rest.');
  stop.abort();
});
// The verdicts go to a file of their own, never over what they judge.
const judged = existsSync(join(args.input, 'trajectories.jsonl')) ? join(args.input, 'trajectories.jsonl') : args.input;
const files = reviewFiles(args.out);
if ([args.out, ...Object.values(files)].some((file) => resolve(file) === resolve(judged) || resolve(file) === resolve(args.input))) {
  console.error('--out and the private review files must be separate from the trajectories being judged.');
  process.exit(2);
}
try {
  const trajectories = await readTrajectories(args.input);
  console.log(
    `Review up to ${trajectories.length} runs twice each under rubric ${JUDGE_RUBRIC_VERSION} with ${endpoint.model} on ${teacherHostName(endpoint.host)}, ${args.concurrency} at a time. Reuse matching reviews. Write to ${args.out}.`
  );
  if (args.stopAfterUsd !== undefined) console.log(`Pause at $${args.stopAfterUsd} estimated. In-flight judgments can exceed it.`);
  if (!args.live) {
    console.log('Plan only. Pass --live to send the pending reviews.');
    process.exit(0);
  }
  const existing = await readExistingVerdicts(args.out);
  const writer = await verdictWriter(args.out, files);
  const charges: Charge[] = [];
  try {
    const s = await judgeRuns(trajectories, existing, {
      endpoint,
      concurrency: args.concurrency,
      signal: stop.signal,
      ...writer,
      pause: () => pauseForSpend(charges, args.stopAfterUsd),
      onCharge: (c, meta, review) => {
        charges.push(c);
        writer.onCharge(c, meta, review);
      },
      log: (m) => console.error(m)
    });
    console.log(
      `Judged ${s.judged} (${s.keep} kept, ${s.rerun} to teach again, ${s.drop} dropped); ${s.skipped} already judged; ${s.pending} left for the next run.`
    );
    if (s.paused) console.warn(s.paused);
    console.log(JSON.stringify(usageSummary(charges)));
    if (s.pending) process.exitCode = 3;
  } finally {
    await writer.close();
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
