/**
 * npm run learning:tasks -- --situations <name,…> [--count <n>] [--languages es,fr] [--fixture business-v1] [--page-folder <name>] [--topic civics] [--writer strong|fast] [--avoid-from <file>] [--name <label>] [--archive <label>] [--live]
 *
 * Writes a task file for learning:batch (docs/learning-mode.md, "Writing the requests"): `count` author requests for
 * each situation (scripts/learning/situations.ts), each written by an approved open model on Fireworks, so the
 * author's turns a student is trained on are never a frontier model's output. Each task gets the situation's teacher
 * mode and no frontier access: the operator chooses which to run, with what access, by editing those fields alone,
 * never the text. Without --live it prints what it would ask for and sends nothing.
 *
 * The file goes in .tmp/teacher-tasks/<time>-<name>.json.
 */
import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { register } from 'tsx/esm/api';
import { REPO_ROOT } from '../tests/driver/session.ts';
import type { OpenReply } from '../src/agent/open-reasoning';
import type { SituationName } from './learning/situations';
import type { Charge } from './learning/usage';

register({ tsconfig: join(REPO_ROOT, 'tsconfig.node.json') });
const { archiveFolder, archiveWriterFiles, trainingStorage, inTrainingFolder } = await import('./learning/archive.ts');
const { folderInput, folderEvidence } = await import('./learning/page-folder.ts');
const { refusedTeachingRequest, teachingStop } = await import('@shared/teacher-limits');
const { localKeyProblem } = await import('@shared/local');
const { DEFAULT_TEACHER_MODE, readTeacherEndpoint } = await import('@shared/teacher-endpoints');
const { isWelcomeTask } = await import('@shared/welcome-tasks');
const { isWelcomeFixture, parseBatchTasks, previousRequests, requestWriter } = await import('./learning/batch.ts');
const { openReasoning, reportedThinkingTokens, hitReplyLimit } = await import('@agent/open-reasoning');
const { hostCharge, usageSummary, ReasoningCounts } = await import('./learning/usage.ts');
const {
  FIXTURE_BRIEFS,
  SITUATIONS,
  SITUATION_NAMES,
  writerSystem,
  writerLanguages,
  isAskSituation,
  isSituation,
  readWriterReply,
  requestBrief,
  writerFixtureProblem,
  writerPrompt
} = await import('./learning/situations.ts');

const { values: opts } = parseArgs({
  options: {
    situations: { type: 'string' },
    topic: { type: 'string' },
    languages: { type: 'string' },
    'avoid-from': { type: 'string', multiple: true },
    count: { type: 'string', default: '3' },
    writer: { type: 'string', default: DEFAULT_TEACHER_MODE },
    fixture: { type: 'string', default: 'business-v1' },
    'page-folder': { type: 'string' },
    name: { type: 'string', default: 'tasks' },
    archive: { type: 'string' },
    live: { type: 'boolean', default: false }
  }
});
const asked = (opts.situations ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (!asked.length || !asked.every(isSituation) || new Set(asked).size !== asked.length)
  throw new Error(`--situations is a comma-separated list, each named once, of: ${SITUATION_NAMES.join(', ')}.`);
const names = asked as SituationName[];
if (names.some((n) => isWelcomeTask(n) !== isWelcomeFixture(opts.fixture)))
  throw new Error('Use a Welcome fixture for Welcome situations. Other work needs a project fixture.');
for (const name of names) {
  requestBrief(name, opts.topic);
  const problem = writerFixtureProblem(name, opts.fixture);
  if (problem) throw new Error(problem);
}
const count = Number(opts.count);
if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('--count is a whole number from 1 to 20.');
const languages = writerLanguages(opts.languages, count);
if (!Object.hasOwn(FIXTURE_BRIEFS, opts.fixture)) throw new Error(`--fixture is one of ${Object.keys(FIXTURE_BRIEFS).join(', ')}.`);
if (!/^[A-Za-z0-9_-]{1,40}$/.test(opts.name)) throw new Error('--name is letters, digits, - and _ (at most 40).');

const storage = await trainingStorage(REPO_ROOT);
if (names.includes('folder-page') ? names.length !== 1 || !opts['page-folder'] : opts['page-folder'] !== undefined)
  throw new Error('Use --page-folder <staged name> together with --situations folder-page alone.');
const materials = opts['page-folder'] ? await folderInput(storage.work, opts['page-folder']) : undefined;
if (materials)
  console.log(
    `Page folder ${materials.name}, ${materials.sha256}. The writer sees up to 4,000 characters per Markdown file and ${materials.pictures.length} picture name(s).`
  );
const trainingRoot = storage.archive;
const dir = join(storage.work, 'teacher-tasks');
console.log(`Write requests under ${dir}.`);
if (opts.topic) console.log(`Writer topic: ${opts.topic}. The topic is private to the writer.`);
if (languages.length)
  console.log(`Writer language order per situation is ${languages.join(', ')}. Check the messages before spending on attempts.`);
const previous = new Map<string, string[]>();
for (const file of opts['avoid-from'] ?? []) {
  const source = await realpath(file);
  if (!(await inTrainingFolder(storage, 'teacher-tasks', source)) || !source.endsWith('.json'))
    throw new Error('--avoid-from takes a writer file in .tmp/teacher-tasks.');
  const prior = previousRequests(JSON.parse(await readFile(source, 'utf8')), opts.fixture);
  for (const t of prior) {
    const list = previous.get(t.situation!) ?? [];
    list.push(t.text);
    previous.set(t.situation!, list);
  }
  console.log(`Avoid repeating ${prior.length} requests from ${source}.`);
}

// The selected writer is an approved open model on its own host, with that host's own key
// (FIREWORKS_API_KEY), never a teacher key the shell set for another host.
const selected = requestWriter(opts.writer);
const env = {
  ...process.env,
  SITEORIGIN_TEACHER_MODE: opts.writer,
  SITEORIGIN_TEACHER_BASE_URL: undefined,
  SITEORIGIN_TEACHER_MODEL: undefined,
  SITEORIGIN_TEACHER_API_KEY: undefined
};
for (const s of names)
  console.log(
    `${s}: ${count} request(s)${isAskSituation(s) ? ' in Ask mode' : ''}, taught ${SITUATIONS[s].mode}, consults at ${SITUATIONS[s].consultsAt ?? 'no budget'}`
  );
console.log(`${selected.model} (${selected.host}) writes them.`);
if (opts.archive !== undefined)
  console.log(`Copy and verify the writer file and private traces in ${await archiveFolder(trainingRoot, opts.archive)}.`);
if (!opts.live) {
  console.log('Plan only: pass --live to have them written (a few cents).');
  process.exit(0);
}
const found = readTeacherEndpoint(env, 'teacher', localKeyProblem);
if ('refused' in found) throw new Error(`The writer: ${found.refused}`);
const writer: Exclude<typeof found, { refused: string }> = found;
const charges: Charge[] = [];
const WRITER_LIMIT = 16_000;
const reasoning = new ReasoningCounts();
await mkdir(dir, { recursive: true, mode: 0o700 });
const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.name}.json`);
const thoughts = file + '.reasoning.jsonl';

/** One reply from the writer: its text, or why there is none (`permanent` when asking again can't help). */
async function ask(
  situation: SituationName,
  want: number,
  avoid: readonly string[]
): Promise<{ text: string } | { error: string; permanent?: boolean }> {
  let res: Response;
  try {
    res = await fetch(`${writer.baseURL}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${writer.key}` },
      body: JSON.stringify({
        model: writer.model,
        messages: [
          { role: 'system', content: writerSystem(situation) },
          {
            role: 'user',
            content:
              writerPrompt(situation, opts.fixture, want, avoid, opts.topic, languages) +
              (materials ? '\n' + folderEvidence(materials) : '')
          }
        ],
        max_tokens: WRITER_LIMIT
      }),
      signal: AbortSignal.timeout(300_000)
    });
  } catch (e) {
    return { error: `the request failed (${e instanceof Error ? e.name : 'error'}).` };
  }
  if (!res.ok) {
    const stop = await refusedTeachingRequest(res);
    return { error: stop ?? `the writer answered ${res.status}.`, permanent: !!stop };
  }
  const body = (await res.json().catch(() => null)) as OpenReply | null;
  const cutoff = hitReplyLimit(body, WRITER_LIMIT);
  const stop = body?.error ? teachingStop(0, JSON.stringify(body.error)) : undefined;
  if (stop) return { error: stop.message, permanent: true };
  charges.push(hostCharge('writer', writer.model, body?.usage));
  // Keep each writer return, even one requiring a retry. A task reference reads only the separate author file.
  const trace = openReasoning(body?.choices?.[0]?.message, writer.key, reportedThinkingTokens(body?.usage));
  reasoning.add(trace);
  await appendFile(
    thoughts,
    JSON.stringify({ model: writer.model, rawOnly: true, situation, request: charges.length, trace, ...(cutoff ? { cutoff: true } : {}) }) +
      '\n',
    {
      flag: charges.length === 1 ? 'wx' : 'a',
      mode: 0o600
    }
  );
  if (cutoff) return { error: 'the writer hit its output limit.' };
  const text = body?.choices?.[0]?.message?.content;
  return typeof text === 'string' ? { text } : { error: 'the reply held no text.' };
}

/** `count` different requests for a situation, asking again (up to five times) until there are that many. */
async function write(situation: SituationName): Promise<string[]> {
  const got: string[] = [];
  for (let attempt = 1; attempt <= 5 && got.length < count; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 2000 * attempt));
    const avoid = [...(previous.get(situation) ?? []), ...got];
    const reply = await ask(situation, count - got.length, avoid);
    if ('error' in reply) {
      if (reply.permanent) throw new Error(`${situation}: ${reply.error}`);
      console.warn(`${situation}: ${reply.error} Trying again.`);
      continue;
    }
    const read = readWriterReply(reply.text, count - got.length, avoid, languages.length > 0);
    if (!Array.isArray(read)) {
      console.warn(`${situation}: ${read.error} Trying again.`);
      continue;
    }
    got.push(...read);
  }
  if (got.length < count) throw new Error(`${situation}: the writer gave ${got.length} of ${count} requests in 5 tries.`);
  return got.slice(0, count);
}

const tasks: Array<{
  id: string;
  situation: string;
  text: string;
  mode: string;
  fixture: string;
  ask?: true;
  pageFolder?: { name: string; sha256: string };
}> = [];
for (const situation of names) {
  const requests = await write(situation);
  requests.forEach((text, i) =>
    tasks.push({
      id: `${situation}-${i + 1}`,
      situation,
      text,
      mode: SITUATIONS[situation].mode,
      fixture: opts.fixture,
      ...(materials ? { pageFolder: { name: materials.name, sha256: materials.sha256 } } : {}),
      // A question changes nothing: it is asked in Ask mode.
      ...(isAskSituation(situation) ? { ask: true as const } : {})
    })
  );
  console.log(`${situation}: ${requests.length} written.`);
}
const valid = parseBatchTasks(tasks);
if ('error' in valid) throw new Error(`The written tasks are not a task file: ${valid.error}`);
const usage = usageSummary(charges);
console.log(`Writer usage: ${JSON.stringify(usage)}`);
await writeFile(
  file,
  JSON.stringify(
    {
      writer: { host: writer.host, model: writer.model },
      ...(languages.length ? { requestedLanguages: languages } : {}),
      tasks,
      usage,
      reasoning
    },
    null,
    2
  ) + '\n',
  {
    flag: 'wx',
    mode: 0o600
  }
);
if (opts.archive) console.log(`Verified writer archive: ${await archiveWriterFiles(file, trainingRoot, opts.archive)}`);
console.log(`Private writer reasoning in ${thoughts}`);
console.log(`Tasks in ${file}`);
