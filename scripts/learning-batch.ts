/**
 * Records teacher runs (docs/learning-mode.md, "Recording a batch"): each task in a fresh headless session of the built
 * app, in teacher mode, taught by the open model its mode picks, with frontier access at the budget it names. Then the
 * collection's recordings are exported, the open judge reviews every run not judged yet, and the export is made again
 * with the verdicts: `judged/` holds the training data the judge kept.
 *
 *   npm run learning:batch -- <tasks.json> [--name <label>]          a task file, as a new collection
 *   npm run learning:batch -- --id <id> --text <request> --mode fast|strong [--frontier low|high] [--situation <name>]
 *                             [--ask] [--answer <text>]…                one goal, as a new collection
 *   … --append <collection folder>                                  add the runs to a collection made before, as
 *                                                                    another attempt at a goal it holds, in another
 *                                                                    mode or with another budget, or new goals
 *   [--live] [--no-judge] [--timeout <seconds>]
 *
 * Without --live it prints the plan and sends nothing. With --live it needs `npm run build` first,
 * SITEORIGIN_DRIVER_LIVE=1 and each host's key. Each attempt prints one line `RESULT {…}`: its outcome, the run's reply,
 * what changed, its questions, how often it consulted the frontier model, the project as it left it and, once judged,
 * the judge's verdict and hint and whether it is in the training data: what the operator reads to decide whether to
 * try again.
 *
 * A collection is a folder in .tmp/teacher-runs/: collection.json (its target), tasks.json (every goal, as last run),
 * runs.json (every attempt), recordings/, projects/, candidates/ and judged/ (made again from the recordings each
 * time), verdicts.jsonl, retry-tasks.json (the goals whose latest attempt the judge sent back, each with its hint as the
 * teacher's note, at most MAX_ATTEMPTS a goal) and summary.json. A task's note is only ever one of those hints.
 */
import { closeSync, existsSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { register } from 'tsx/esm/api';
import type { RerunRequest } from '@agent/learning-export';
import type { Entry, RunView } from '../tests/driver/assistant';
import { REPO_ROOT, Session } from '../tests/driver/session.ts';
import type { BatchRun, CollectionManifest, PlannedTask } from './learning/batch';

// The driver loads with plain Node first: Playwright serializes its page functions, which can't use tsx's helpers.
register({ tsconfig: join(REPO_ROOT, 'tsconfig.node.json') });
const { localKeyProblem } = await import('@shared/local');
const { isApprovedEndpoint, readTeacherEndpoint } = await import('@shared/teacher-endpoints');
const { EXPORT_FILES, readLines, runLearningExport } = await import('./learning/export.ts');
const { judgeRuns, readExistingVerdicts, readTrajectories, verdictWriter } = await import('./learning/judge.ts');
const { MAX_ATTEMPTS, parseBatchTasks, planBatch, readCollectionManifest, retryTasks, unjudgedNote } = await import('./learning/batch.ts');
const { trajectoryDigest } = await import('@agent/learning-judge');

const USAGE =
  'Usage: npm run learning:batch -- (<tasks.json> | --from <written tasks.json> --task <id> [--id <id>] [--mode fast|strong] [--frontier low|high] | --id <id> --text <request> --mode fast|strong [--frontier low|high] [--situation <name>] [--ask] [--answer <text>]… | --finalize) [--append <collection>] [--name <label>] [--live] [--no-judge] [--timeout <seconds>]';
const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    live: { type: 'boolean', default: false },
    name: { type: 'string', default: 'batch' },
    append: { type: 'string' },
    from: { type: 'string' },
    task: { type: 'string' },
    finalize: { type: 'boolean', default: false },
    id: { type: 'string' },
    text: { type: 'string' },
    mode: { type: 'string' },
    frontier: { type: 'string' },
    situation: { type: 'string' },
    ask: { type: 'boolean', default: false },
    answer: { type: 'string', multiple: true },
    'no-judge': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '900' }
  }
});
const picked = opts.from !== undefined || opts.task !== undefined;
const inline = !picked && (opts.text !== undefined || opts.id !== undefined);
if (
  opts.finalize
    ? !opts.append || picked || inline || positionals.length
    : picked || inline
      ? positionals.length !== 0
      : positionals.length !== 1
)
  throw new Error(USAGE);
if (picked && (!opts.from || !opts.task || opts.text !== undefined || opts.answer?.length || opts.situation || opts.ask))
  throw new Error(
    '--from takes --task, and the request, its situation and Ask mode come from the file: no --text, --answer, --situation or --ask.'
  );
if (!/^[A-Za-z0-9_-]{1,40}$/.test(opts.name)) throw new Error('--name is letters, digits, - and _ (at most 40).');
const TIMEOUT_S = Number(opts.timeout);
if (!Number.isInteger(TIMEOUT_S) || TIMEOUT_S < 30 || TIMEOUT_S > 900) throw new Error('--timeout is whole seconds from 30 to 900.');
if (opts.live && process.env.SITEORIGIN_DRIVER_LIVE !== '1')
  throw new Error('A live batch costs money: set SITEORIGIN_DRIVER_LIVE=1 to use --live.');

/** A task an open model wrote (learning:tasks), picked by id: its words exactly as written, never retyped. */
async function pickWritten(file: string, id: string): Promise<unknown[]> {
  const written = JSON.parse(await readFile(resolve(file), 'utf8')) as { writer?: unknown; tasks?: Array<Record<string, unknown>> };
  if (!isApprovedEndpoint(written.writer))
    throw new Error(`--from names a task file learning:tasks wrote: ${file} names no open model that wrote it.`);
  const t = written.tasks?.find((x) => x.id === id);
  if (!t) throw new Error(`${file} has no task ${id}.`);
  return [
    {
      id: opts.id ?? t.id,
      text: t.text,
      mode: opts.mode ?? t.mode,
      fixture: t.fixture,
      ...(typeof t.situation === 'string' ? { situation: t.situation } : {}),
      ...(t.ask === true ? { ask: true } : {}),
      ...(opts.frontier ? { frontier: opts.frontier } : {})
    }
  ];
}
const source = opts.finalize ? 'collection' : picked ? resolve(opts.from!) : inline ? 'command line' : resolve(positionals[0]);
const raw = opts.finalize
  ? []
  : picked
    ? await pickWritten(opts.from!, opts.task!)
    : inline
      ? [
          {
            id: opts.id,
            text: opts.text,
            mode: opts.mode,
            ...(opts.frontier ? { frontier: opts.frontier } : {}),
            ...(opts.situation ? { situation: opts.situation } : {}),
            ...(opts.ask ? { ask: true } : {}),
            ...(opts.answer?.length ? { answers: opts.answer } : {})
          }
        ]
      : JSON.parse(await readFile(source, 'utf8'));
const tasks = opts.finalize ? [] : parseBatchTasks(raw);
if ('error' in tasks) throw new Error(`${source}: ${tasks.error}`);
const plan = opts.finalize ? null : planBatch(tasks, process.env, localKeyProblem, opts.live);
if (plan && 'error' in plan) throw new Error(plan.error);
const planned = plan?.tasks ?? [];

const root = join(REPO_ROOT, '.tmp', 'teacher-runs');
/** Every path the runner writes in a collection: none may be a link to somewhere else. */
const WRITES = ['collection.json', 'tasks.json', 'runs.json', 'summary.json', 'retry-tasks.json', 'verdicts.jsonl', 'collection.lock'];
const FOLDERS = ['recordings', 'projects', 'work', 'candidates', 'judged'];
/** The collection to add to: a folder of the runner's own, marked by its collection.json, and none of its paths a link. */
async function collection(named: string): Promise<{ dir: string; manifest: CollectionManifest }> {
  const dir = await realpath(resolve(named)).catch(() => {
    throw new Error(`--append: ${named} does not exist.`);
  });
  const rel = relative(await realpath(root), dir);
  if (!rel || rel.startsWith('..') || rel.includes(sep) || !existsSync(join(dir, 'collection.json')))
    throw new Error(`--append names a collection this command made: a folder of ${root} with a collection.json.`);
  for (const name of [...WRITES, ...FOLDERS]) {
    const st = await lstat(join(dir, name)).catch(() => null);
    if (st?.isSymbolicLink()) throw new Error(`--append: ${name} in the collection is a link, which the runner never made.`);
    if (st && FOLDERS.includes(name) !== st.isDirectory())
      throw new Error(`--append: ${name} in the collection is not what the runner made.`);
  }
  const manifest = readCollectionManifest(JSON.parse(await readFile(join(dir, 'collection.json'), 'utf8')));
  if ('error' in manifest) throw new Error(`--append: ${manifest.error}`);
  return { dir, manifest };
}
const appendTo = opts.append ? await collection(opts.append) : null;
const target = planned[0]?.target ?? appendTo!.manifest.target;
if (appendTo && appendTo.manifest.target !== target)
  throw new Error(`The collection records ${appendTo.manifest.target}: a goal for ${target} goes in a collection of its own.`);

/** The collection's own records, read as the runner wrote them. */
const readJson = async <T>(dir: string, name: string, fallback: T): Promise<T> =>
  existsSync(join(dir, name)) ? (JSON.parse(await readFile(join(dir, name), 'utf8')) as T) : fallback;
const earlier = appendTo ? await readJson<BatchRun[]>(appendTo.dir, 'runs.json', []) : [];
const known = appendTo ? await readJson<PlannedTask[]>(appendTo.dir, 'tasks.json', []) : [];
for (const t of planned) {
  const k = known.find((x) => x.id === t.id);
  if (k && k.text !== t.text) throw new Error(`Goal ${t.id} is in this collection with other words: give the new one another id.`);
  // Failures of the machinery (a session that broke) don't count against a goal.
  const made = earlier.filter((r) => r.task === t.id && r.status !== 'error').length;
  if (made >= MAX_ATTEMPTS) throw new Error(`Goal ${t.id} has had ${made} attempts, the most a goal gets: report it instead.`);
}
// A note reaches a teacher only as the judge's effective hint on an earlier attempt at the same goal, as the
// collection's training export last worked it out (judged/reruns.jsonl).
const notes = planned.some((t) => t.note);
if (notes) {
  const reruns = appendTo ? await readReruns(appendTo.dir) : [];
  const wrong = unjudgedNote(planned, earlier, reruns);
  if (wrong)
    throw new Error(
      `Task ${wrong} has a note the judge never gave on an earlier attempt in this collection: a note comes only from retry-tasks.json, run with --append.`
    );
}

for (const t of planned)
  console.log(
    `${t.id}: ${t.mode} on ${t.teacher.model} (${t.teacher.host}) for ${t.target}${t.ask ? ', Ask' : ''}${t.frontier ? `, ${t.frontier} frontier access` : ''}${t.answers.length ? `, ${t.answers.length} answer(s)` : ''}${t.note ? ', with the judge’s hint' : ''}`
  );
if (plan?.frontierStandIn) console.log(`${plan.frontierStandIn.model} (${plan.frontierStandIn.host}) stands in for the frontier model.`);
if (opts.finalize) console.log('Runs nothing: judges what is left and makes the collection’s exports again.');
else console.log(opts['no-judge'] ? 'No judging.' : `${plan!.judge.model} (${plan!.judge.host}) judges every run.`);
if (appendTo) console.log(`Adds to ${appendTo.dir}.`);
if (!opts.live) {
  console.log(`Plan only. After npm run build, set SITEORIGIN_DRIVER_LIVE=1 and pass --live to ${opts.finalize ? 'judge' : 'send'} it.`);
  process.exit(0);
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const save = async (path: string, value: unknown) => {
  // Written beside and moved into place: a stopped command leaves the last whole file.
  await writeFile(`${path}.new`, json(value), { mode: 0o600 });
  await rename(`${path}.new`, path);
};
await mkdir(root, { recursive: true, mode: 0o700 });
const out = appendTo?.dir ?? (await mkdtemp(join(root, `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.name}-`)));
if (!appendTo) await save(join(out, 'collection.json'), { kind: 'teacher-collection', v: 1, target, created: new Date().toISOString() });
// One command at a time in a collection: two would number their attempts alike and rebuild its exports over each other.
const lockFile = join(out, 'collection.lock');
let lockFd: number;
try {
  lockFd = openSync(lockFile, 'wx', 0o600);
  writeFileSync(lockFd, `${process.pid}\n`);
} catch {
  throw new Error(`Another learning:batch is adding to ${out} (or one stopped: if no learning:batch runs, remove its collection.lock).`);
}
let locked = true;
/** Releases the lock once, and only this command's: whatever ends the command. */
const unlock = () => {
  if (!locked) return;
  locked = false;
  closeSync(lockFd);
  rmSync(lockFile, { force: true });
};
process.on('exit', unlock);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    console.warn(`Stopped by ${signal}: the attempt under way is in runs.json as it stood.`);
    unlock();
    process.exit(130);
  });
const recordings = join(out, 'recordings');
const projects = join(out, 'projects');
await mkdir(join(out, 'work'), { recursive: true });
await mkdir(projects, { recursive: true });
console.log(`Collection: ${out}`);

// Read again under the lock: the collection as it is now.
const runs = await readJson<BatchRun[]>(out, 'runs.json', []);
const goals = await readJson<PlannedTask[]>(out, 'tasks.json', []);
for (const t of planned) {
  const at = goals.findIndex((k) => k.id === t.id);
  if (at >= 0 && goals[at].text !== t.text)
    throw new Error(`Goal ${t.id} is in this collection with other words: give the new one another id.`);
  if (at >= 0) goals[at] = t;
  else goals.push(t);
}
await save(join(out, 'tasks.json'), goals);

/** The judge's effective hints in a collection, as its training export last worked them out. */
async function readReruns(dir: string): Promise<RerunRequest[]> {
  const file = join(dir, 'judged', EXPORT_FILES.reruns);
  return existsSync(file) ? (await readLines(file)).filter((l) => l.trim()).map((l) => JSON.parse(l) as RerunRequest) : [];
}

/** The text the scripted model Settings name would give: a reply that is it means no teacher answered. */
const SCRIPTED = 'Scripted answer from the test driver.';

/** One attempt in a session of its own: started, sent, answered as the task says, and closed whatever happened. */
async function teach(task: PlannedTask, run: BatchRun): Promise<void> {
  const attempt = run.attempt!;
  const started = Date.now();
  const session = new Session({
    parentDir: join(out, 'work'),
    teacher: {
      dir: recordings,
      target: task.target,
      mode: task.mode,
      ...(task.frontier ? { frontier: task.frontier } : {}),
      ...(task.note ? { note: task.note } : {}),
      labels: {
        experiment: opts.name,
        task: task.id,
        attempt: String(attempt),
        ...(task.situation ? { situation: task.situation } : {})
      }
    }
  });
  let n = 0;
  const call = async <T>(op: string, args: object, timeoutMs?: number): Promise<T> => {
    const reply = await session.call({ v: 1, id: `r${++n}`, op, args, ...(timeoutMs ? { timeoutMs } : {}) });
    if (!reply.ok) throw new Error(`${op}: ${reply.error.code} ${reply.error.message}`);
    return reply.result as T;
  };
  const locate = async (role: string, name: string, exact = true) =>
    ({ ref: (await call<{ node: { ref: string } }>('ui.locate', { role, name, exact, scope: 'editor' })).node.ref }) as const;
  const click = async (role: string, name: string, exact = true) => call('ui.click', { target: await locate(role, name, exact) });
  const observe = (after?: number) => call<{ next: number; entries: Entry[] }>('assistant.observe', after === undefined ? {} : { after });
  let failed = true;
  try {
    await session.start({ fixture: task.fixture, keepArtifacts: 'never' }, { timeoutMs: 180_000 });
    // Settings name a scripted model so the AI panel opens; a teacher launch sends to its teacher whatever they name.
    await call('assistant.script', { scenario: 'answer', params: { text: SCRIPTED } });
    await click('button', 'AI');
    if (task.ask) {
      await click('button', 'What your next message does: Edit');
      await click('menuitemradio', 'Ask', false);
    }
    await call('ui.fill', { target: await locate('textbox', 'Message'), text: task.text });
    let after = (await observe()).next;
    await call('ui.press', { key: 'Enter' });
    const until = Date.now() + 30_000;
    let start: Entry | undefined;
    while (!start && Date.now() < until) {
      start = (await observe(after)).entries.find((e) => e.type === 'run.started' && e.request?.text === task.text);
      if (!start) await delay(250);
    }
    if (!start?.runId) throw new Error('No run started: is the teacher reachable, and the app built from this checkout?');
    // Kept at once: an attempt whose session breaks later is still found in the recordings by these.
    run.runId = start.runId;
    run.conversationId = start.conversationId;
    await save(join(out, 'runs.json'), runs);
    const deadline = Date.now() + TIMEOUT_S * 1000;
    const answers = [...task.answers];
    let view: RunView;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`The run took longer than ${TIMEOUT_S} s.`);
      const r = await call<{ reason: 'input' | 'terminal'; run: RunView }>('assistant.wait', { runId: run.runId, after }, left);
      view = r.run;
      if (r.reason === 'terminal' || !view.question) break;
      const q = view.question;
      const answer = answers.shift();
      const asked: BatchRun['questions'][number] = { text: q.text, choices: q.choices };
      run.questions.push(asked);
      if (!answer) break;
      after = (await observe()).next;
      // A choice is clicked (only a choice grants a wider scope); any other answer is typed.
      const choice = q.choices.find((c) => c.trim().toLowerCase() === answer.trim().toLowerCase());
      if (choice) await click('button', choice);
      else {
        await call('ui.fill', { target: await locate('textbox', 'Your answer'), text: answer });
        await call('ui.press', { key: 'Enter' });
      }
      // Recorded once given.
      asked.answer = answer;
    }
    run.conversationId = view.conversationId ?? run.conversationId;
    run.steps = view.steps.length;
    if (view.text.trim() === SCRIPTED) throw new Error('The scripted model answered, not the teacher: rebuild the app.');
    run.status = view.question && !view.result ? 'input' : (view.result?.status ?? view.status ?? 'unknown');
    run.reply = view.text.trim().slice(0, 4000);
    if (view.result?.summary) run.summary = view.result.summary;
    if (view.result?.changes?.length) run.changes = view.result.changes;
    if (view.result?.error) run.error = view.result.error;
    run.project = await projectSummary(call, `${task.id}-${attempt}`).catch((e) => {
      console.warn(`${task.id}: the project could not be read: ${String(e)}`);
      return undefined;
    });
    failed = false;
  } catch (e) {
    run.error = e instanceof Error ? e.message : String(e);
  } finally {
    const closed = await session.close({ failed }).catch((e) => {
      console.warn(`${task.id}: the session did not close cleanly: ${String(e)}`);
      return null;
    });
    if (closed?.ended === 'killed') {
      run.closed = 'killed';
      console.warn(`${task.id}: the app did not quit in time and was killed: the end of its recording may be lost.`);
    }
    run.seconds = Math.round((Date.now() - started) / 1000);
  }
}

/**
 * The project's site and pages as the run left them, read from its documents by the driver (project.summary), saved in
 * projects/: its path in the collection. Screenshots are never taken in a teacher session: the driver withholds every
 * picture while it knows a key, since pixels can't be scrubbed.
 */
async function projectSummary(call: <T>(op: string, args: object) => Promise<T>, name: string): Promise<string> {
  const summary = await call<unknown>('project.summary', {});
  const file = join(projects, `${name}.json`);
  await save(file, summary);
  return relative(out, file);
}

const fresh: BatchRun[] = [];
for (const task of planned) {
  const attempt = Math.max(0, ...runs.filter((r) => r.task === task.id).map((r, i) => r.attempt ?? i + 1)) + 1;
  // In runs.json before the session starts, its number taken: a command stopped mid-attempt leaves it there, as
  // `error`, with the run's ids once it started.
  const r: BatchRun = {
    task: task.id,
    attempt,
    mode: task.mode,
    teacher: task.teacher,
    frontier: task.frontier,
    runId: null,
    conversationId: null,
    status: 'error',
    error: 'The command stopped during this attempt.',
    questions: [],
    steps: 0,
    seconds: 0,
    exported: false,
    kept: false
  };
  runs.push(r);
  fresh.push(r);
  await save(join(out, 'runs.json'), runs);
  delete r.error;
  await teach(task, r);
  console.log(
    `${task.id} (attempt ${attempt}): ${r.status} in ${r.seconds} s${r.error ? ` (${r.error})` : ''}${r.questions.length ? `, asked ${r.questions.length}` : ''}`
  );
  await save(join(out, 'runs.json'), runs);
}

/** How many questions each run sent to the frontier model's stand-in, from the recordings; a line that won't read is skipped. */
async function consultCounts(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!existsSync(recordings)) return counts;
  for (const name of await readdir(recordings))
    if (name.endsWith('.jsonl'))
      for (const line of (await readFile(join(recordings, name), 'utf8')).split('\n')) {
        if (!line.includes('"frontier_consult"')) continue;
        let r: { type?: string; call?: string; runId?: string };
        try {
          r = JSON.parse(line);
        } catch {
          console.warn(`${name}: a line that is not JSON was skipped in counting consultations.`);
          continue;
        }
        if (r.type === 'request' && r.call === 'frontier_consult' && r.runId) counts.set(r.runId, (counts.get(r.runId) ?? 0) + 1);
      }
  return counts;
}

/**
 * An export made in a fresh folder beside its place and moved there only once it is whole: a failed or stopped export
 * leaves the collection's last one as it was.
 */
async function exportTo(name: string, verdicts?: string) {
  const staged = join(out, `${name}.new`);
  await rm(staged, { recursive: true, force: true });
  const made = await runLearningExport({ target, inputs: [recordings], out: staged, ...(verdicts ? { verdicts } : {}) });
  // The last export is moved aside, not deleted, until the new one is in its place.
  const old = join(out, `${name}.old`);
  await rm(old, { recursive: true, force: true });
  if (existsSync(join(out, name))) await rename(join(out, name), old);
  await rename(staged, join(out, name));
  await rm(old, { recursive: true, force: true });
  return made;
}

const key = (r: { runId: string | null; conversationId: string | null }) => `${r.conversationId}\u0000${r.runId}`;
const summary: Record<string, unknown> = {
  name: opts.name,
  target,
  goals: goals.length,
  attempts: runs.length,
  statuses: Object.fromEntries([...new Set(runs.map((r) => r.status))].map((s) => [s, runs.filter((r) => r.status === s).length]))
};
try {
  if (runs.some((r) => r.runId)) {
    // candidates/ and judged/ are made from the recordings alone: made again, they take in every attempt.
    const exported = await exportTo('candidates');
    summary.export = exported.report.totals;
    const candidates = join(out, 'candidates');
    const trajectories = await readTrajectories(candidates);
    const exportedRuns = new Map(trajectories.map((t) => [key(t.meta), t]));
    for (const r of runs) r.exported = exportedRuns.has(key(r));
    summary.notExported = runs.filter((r) => !r.exported).map((r) => `${r.task} (attempt ${r.attempt})`);
    const verdicts = join(out, 'verdicts.jsonl');
    if (!opts['no-judge'] && trajectories.length) {
      const endpoint = readTeacherEndpoint(process.env, 'judge', localKeyProblem);
      if ('refused' in endpoint) throw new Error(`The judge: ${endpoint.refused}`);
      // Read (and a torn last line mended) before the writer opens the file, which then appends to the file read.
      const existing = await readExistingVerdicts(verdicts);
      const writer = await verdictWriter(verdicts);
      try {
        // Runs judged before, by this rubric and judge, are not asked again.
        const judged = await judgeRuns(trajectories, existing, {
          endpoint,
          concurrency: 4,
          signal: new AbortController().signal,
          write: writer.write,
          log: console.warn
        });
        summary.judge = judged;
        if (judged.pending) console.warn(`Some runs were not judged: run this again with --append "${out}" --finalize --live.`);
      } finally {
        await writer.close();
      }
    }
    // With --no-judge, the training data stays as the last judging left it.
    if (!opts['no-judge'] && existsSync(verdicts)) {
      const kept = await exportTo('judged', verdicts);
      summary.verdicts = kept.verdicts;
      const inJudged = new Set((await readTrajectories(join(out, 'judged'))).map((t) => key(t.meta)));
      const reruns = await readReruns(out);
      // Each run's verdict as the export applied it: kept, sent back with its hint, or neither; the judge's issues from
      // the latest verdict on the trajectory as it is now exported.
      const all = await readExistingVerdicts(verdicts);
      for (const r of runs) {
        const t = exportedRuns.get(key(r));
        const v = t && all.filter((x) => key(x) === key(r) && x.digest === trajectoryDigest(t)).at(-1);
        const rerun = reruns.find((x) => key(x) === key(r));
        r.kept = inJudged.has(key(r));
        if (r.kept) r.verdict = { final: 'keep', hint: '', issues: v?.model?.issues ?? [] };
        else if (rerun) r.verdict = { final: 'rerun', hint: rerun.hint, issues: v?.model?.issues ?? [] };
        else if (v) r.verdict = { final: 'drop', hint: v.hint ?? '', issues: v.model?.issues ?? [] };
        else if (r.exported) r.verdict = { final: 'unjudged', hint: '', issues: [] };
        else delete r.verdict;
      }
      const retry = retryTasks(goals, runs, reruns);
      await rm(join(out, 'retry-tasks.json'), { force: true });
      if (retry.length) await save(join(out, 'retry-tasks.json'), retry);
      summary.retry = retry.map((t) => t.id);
      summary.stopped = goals
        .filter((g) => !runs.some((r) => r.task === g.id && r.kept) && runs.filter((r) => r.task === g.id).length >= MAX_ATTEMPTS)
        .map((g) => g.id);
    }
  }
  const consults = await consultCounts();
  for (const r of runs) if (r.runId) r.consulted = consults.get(r.runId) ?? 0;
  await save(join(out, 'runs.json'), runs);
  await save(join(out, 'summary.json'), summary);
} catch (e) {
  summary.finalizeError = e instanceof Error ? e.message : String(e);
  console.error(
    `Exporting or judging failed: ${summary.finalizeError} The attempts are saved: run this again with --append "${out}" --finalize --live.`
  );
  await save(join(out, 'runs.json'), runs).catch(() => undefined);
  process.exitCode = 1;
} finally {
  unlock();
  // One line an attempt, whatever happened after it.
  for (const r of fresh) console.log(`RESULT ${JSON.stringify({ collection: out, ...r })}`);
  console.log(JSON.stringify(summary, null, 2));
}
