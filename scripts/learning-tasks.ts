/**
 * npm run learning:tasks -- --situations <name,…> [--count <n>] [--fixture business-v1] [--name <label>] [--live]
 *
 * Writes a task file for learning:batch (docs/learning-mode.md, "Writing the requests"): `count` author requests for
 * each situation (scripts/learning/situations.ts), each written by Kimi K3.1 Pro on Fireworks, an open model, so the
 * author's turns a student is trained on are never a frontier model's output. Each task gets the situation's teacher
 * mode and no frontier access: the operator chooses which to run, with what access, by editing those fields alone,
 * never the text. Without --live it prints what it would ask for and sends nothing.
 *
 * The file goes in .tmp/teacher-tasks/<time>-<name>.json.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { register } from 'tsx/esm/api';
import { REPO_ROOT } from '../tests/driver/session.ts';
import type { SituationName } from './learning/situations';

register({ tsconfig: join(REPO_ROOT, 'tsconfig.node.json') });
const { localKeyProblem } = await import('@shared/local');
const { MODE_TEACHERS, readTeacherEndpoint } = await import('@shared/teacher-endpoints');
const { parseBatchTasks } = await import('./learning/batch.ts');
const { FIXTURE_BRIEFS, SITUATIONS, SITUATION_NAMES, WRITER_SYSTEM, isSituation, readWriterReply, writerPrompt } =
  await import('./learning/situations.ts');

const { values: opts } = parseArgs({
  options: {
    situations: { type: 'string' },
    count: { type: 'string', default: '3' },
    fixture: { type: 'string', default: 'business-v1' },
    name: { type: 'string', default: 'tasks' },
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
const count = Number(opts.count);
if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('--count is a whole number from 1 to 20.');
if (!Object.hasOwn(FIXTURE_BRIEFS, opts.fixture)) throw new Error(`--fixture is one of ${Object.keys(FIXTURE_BRIEFS).join(', ')}.`);
if (!/^[A-Za-z0-9_-]{1,40}$/.test(opts.name)) throw new Error('--name is letters, digits, - and _ (at most 40).');

// The writer is the strong teacher, whatever the shell names: an open model on its own host, with that host's own key
// (FIREWORKS_API_KEY), never a teacher key the shell set for another host.
const env = {
  ...process.env,
  SITEORIGIN_TEACHER_MODE: 'strong',
  SITEORIGIN_TEACHER_BASE_URL: undefined,
  SITEORIGIN_TEACHER_MODEL: undefined,
  SITEORIGIN_TEACHER_API_KEY: undefined
};
for (const s of names)
  console.log(`${s}: ${count} request(s), taught ${SITUATIONS[s].mode}, consults at ${SITUATIONS[s].consultsAt ?? 'no budget'}`);
console.log(`${MODE_TEACHERS.strong.model} (${MODE_TEACHERS.strong.host}) writes them.`);
if (!opts.live) {
  console.log('Plan only: pass --live to have them written (a few cents).');
  process.exit(0);
}
const found = readTeacherEndpoint(env, 'teacher', localKeyProblem);
if ('refused' in found) throw new Error(`The writer: ${found.refused}`);
const writer: Exclude<typeof found, { refused: string }> = found;

/** One reply from the writer: its text, or why there is none (`permanent` when asking again can't help). */
async function ask(situation: SituationName, want: number): Promise<{ text: string } | { error: string; permanent?: boolean }> {
  let res: Response;
  try {
    res = await fetch(`${writer.baseURL}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${writer.key}` },
      body: JSON.stringify({
        model: writer.model,
        messages: [
          { role: 'system', content: WRITER_SYSTEM },
          { role: 'user', content: writerPrompt(situation, opts.fixture, want) }
        ],
        max_tokens: 16_000
      }),
      signal: AbortSignal.timeout(300_000)
    });
  } catch (e) {
    return { error: `the request failed (${e instanceof Error ? e.name : 'error'}).` };
  }
  if (res.status === 401 || res.status === 403) return { error: `${writer.host} refused the key (${res.status}).`, permanent: true };
  if (!res.ok) return { error: `the writer answered ${res.status}.` };
  const body = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown } }> } | null;
  const text = body?.choices?.[0]?.message?.content;
  return typeof text === 'string' ? { text } : { error: 'the reply held no text.' };
}

/** `count` different requests for a situation, asking again (up to five times) until there are that many. */
async function write(situation: SituationName): Promise<string[]> {
  const got: string[] = [];
  for (let attempt = 1; attempt <= 5 && got.length < count; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 2000 * attempt));
    const reply = await ask(situation, count - got.length);
    if ('error' in reply) {
      if (reply.permanent) throw new Error(`${situation}: ${reply.error}`);
      console.warn(`${situation}: ${reply.error} Trying again.`);
      continue;
    }
    const read = readWriterReply(reply.text, count - got.length);
    if (!Array.isArray(read)) {
      console.warn(`${situation}: ${read.error} Trying again.`);
      continue;
    }
    for (const r of read) if (!got.some((g) => g.toLowerCase() === r.toLowerCase())) got.push(r);
  }
  if (got.length < count) throw new Error(`${situation}: the writer gave ${got.length} of ${count} requests in 5 tries.`);
  return got.slice(0, count);
}

const tasks: Array<{ id: string; situation: string; text: string; mode: string; fixture: string; ask?: true }> = [];
for (const situation of names) {
  const requests = await write(situation);
  requests.forEach((text, i) =>
    tasks.push({
      id: `${situation}-${i + 1}`,
      situation,
      text,
      mode: SITUATIONS[situation].mode,
      fixture: opts.fixture,
      // A question changes nothing: it is asked in Ask mode.
      ...(situation === 'question' ? { ask: true as const } : {})
    })
  );
  console.log(`${situation}: ${requests.length} written.`);
}
const valid = parseBatchTasks(tasks);
if ('error' in valid) throw new Error(`The written tasks are not a task file: ${valid.error}`);
const dir = join(REPO_ROOT, '.tmp', 'teacher-tasks');
await mkdir(dir, { recursive: true, mode: 0o700 });
const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.name}.json`);
await writeFile(file, JSON.stringify({ writer: { host: writer.host, model: writer.model }, tasks }, null, 2) + '\n', {
  flag: 'wx',
  mode: 0o600
});
console.log(`Tasks in ${file}`);
