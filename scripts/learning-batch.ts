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
 *   [--live] [--no-judge] [--timeout <seconds>] [--stop-after-usd <amount>] [--stop-total-usd <amount>] [--min-free-gib <amount>] [--workers <1-4>]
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
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { register } from 'tsx/esm/api';
import type { RerunRequest } from '@agent/learning-export';
import type { ReviewedSteps } from './learning/recovery';
import type { Entry, RunView } from '../tests/driver/assistant';
import { driveWelcome, seedWelcome } from '../tests/driver/welcome.ts';
import { isRecentWorkspace, recentWorkspaces } from './learning/recent-projects.ts';
import { REPO_ROOT, Session } from '../tests/driver/session.ts';
import type { Charge, ReasoningCounts as Counts } from './learning/usage';
import type { BatchRun, CollectionManifest, PlannedTask } from './learning/batch';

// The driver loads with plain Node first: Playwright serializes its page functions, which can't use tsx's helpers.
register({ tsconfig: join(REPO_ROOT, 'tsconfig.node.json') });
const { archiveFolder, archiveCollection, trainingStorage, inTrainingFolder } = await import('./learning/archive.ts');
const { folderInput, plannedFolder, stagePageFolder, expectedChips, requireSitePages } = await import('./learning/page-folder.ts');
const { dropPageFolder, waitForPageFolder } = await import('../tests/driver/page-folder.ts');
const { driveQueue, freeSpaceLimit, pauseForSpace, workerCount } = await import('./learning/workers.ts');
const { batchGuardDir, batchTeacherLimits } = await import('../src/main/teacher-batch.ts');
const { isTeachingStop } = await import('@shared/teacher-limits');
const { TEACHER_RUNBOOK } = await import('@agent/teacher-runbook');
const { usageSummary, pauseForSpend, recordingUsage, ReasoningCounts } = await import('./learning/usage.ts');
const { toolContractDigest, compatibilitySummary } = await import('./learning/compatibility.ts');
const { componentDesignTrace } = await import('./learning/references.ts');
const { consultationSummary, recoverySummary, stepReviewSummary } = await import('./learning/recovery.ts');
const { localKeyProblem } = await import('@shared/local');
const { readTeacherEndpoint } = await import('@shared/teacher-endpoints');
const { EXPORT_FILES, lineReader, readLines, readVerdicts, runLearningExport } = await import('./learning/export.ts');
const { judgeRuns, readExistingVerdicts, readTrajectories, reviewFiles, trajectoryRows, verdictWriter } =
  await import('./learning/judge.ts');
const {
  MAX_ATTEMPTS,
  attemptsUsed,
  batchCoverage,
  chooseSiteScope,
  isWelcomeFixture,
  noteDigest,
  parseBatchTasks,
  pendingTasks,
  pickRetries,
  pickWritten,
  planBatch,
  readCollectionManifest,
  retryQueue,
  unjudgedNote
} = await import('./learning/batch.ts');
const { isWelcomeReply, isBaseReply } = await import('@shared/welcome-tasks');
const { latestVerdict, JUDGE_RUBRIC_VERSION, themeDiscoveryTrace, projectLookupTrace } = await import('@agent/learning-judge');

const USAGE =
  'Usage: npm run learning:batch -- (<tasks.json> | --retry <id>… | --from <written tasks.json> --task <id>… [--id <id> | --id-prefix <prefix>] [--mode fast|strong] [--frontier low|high] | --id <id> --text <request> --mode fast|strong [--frontier low|high] [--situation <name>] [--ask] [--answer <text>]… | --finalize [--archive <label>]) [--append <collection> [--resume]] [--name <label>] [--live] [--no-judge] [--timeout <seconds>] [--stop-after-usd <amount>] [--stop-total-usd <amount>] [--min-free-gib <amount>] [--workers <1-4>]';
const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    live: { type: 'boolean', default: false },
    name: { type: 'string', default: 'batch' },
    append: { type: 'string' },
    archive: { type: 'string' },
    resume: { type: 'boolean', default: false },
    retry: { type: 'string', multiple: true },
    from: { type: 'string' },
    task: { type: 'string', multiple: true },
    'id-prefix': { type: 'string' },
    finalize: { type: 'boolean', default: false },
    id: { type: 'string' },
    text: { type: 'string' },
    mode: { type: 'string' },
    frontier: { type: 'string' },
    situation: { type: 'string' },
    ask: { type: 'boolean', default: false },
    answer: { type: 'string', multiple: true },
    'no-judge': { type: 'boolean', default: false },
    'stop-after-usd': { type: 'string' },
    'stop-total-usd': { type: 'string' },
    'min-free-gib': { type: 'string' },
    workers: { type: 'string' },
    timeout: { type: 'string', default: '900' }
  }
});
if (opts.archive !== undefined && !opts.finalize) throw new Error('--archive takes --finalize so that only rebuilt exports are copied.');
if (opts.resume && (!opts.append || opts.finalize)) throw new Error('--resume takes --append and the queue to continue.');
if (opts.finalize && opts['no-judge']) throw new Error('--finalize judges any pending work and cannot take --no-judge.');
const picked = opts.from !== undefined || opts.task !== undefined;
if (opts['id-prefix'] !== undefined && !picked) throw new Error('--id-prefix takes --from and one or more --task references.');
const inline = !picked && (opts.text !== undefined || opts.id !== undefined);
if (opts.retry) {
  if (
    !opts.append ||
    positionals.length ||
    opts.resume ||
    opts.finalize ||
    picked ||
    inline ||
    opts.mode !== undefined ||
    opts.frontier !== undefined ||
    opts.ask ||
    opts.answer ||
    opts.situation !== undefined ||
    opts['no-judge']
  )
    throw new Error('--retry takes --append and one or more goal IDs, with no task overrides.');
  positionals.push(join(opts.append, 'retry-tasks.json'));
}
if (
  opts.finalize
    ? !opts.append || picked || inline || positionals.length
    : picked || inline
      ? positionals.length !== 0
      : positionals.length !== 1
)
  throw new Error(USAGE);
if (picked && (!opts.from || !opts.task?.length || opts.text !== undefined || opts.answer?.length || opts.situation || opts.ask))
  throw new Error(
    '--from takes --task, and the request, its situation and Ask mode come from the file: no --text, --answer, --situation or --ask.'
  );
if (!/^[A-Za-z0-9_-]{1,40}$/.test(opts.name)) throw new Error('--name is letters, digits, - and _ (at most 40).');
const workers = workerCount(opts.workers);
const freeSpace = freeSpaceLimit(opts['min-free-gib']);
const spendLimit = opts['stop-after-usd'] === undefined ? undefined : Number(opts['stop-after-usd']);
if (spendLimit !== undefined && (!Number.isFinite(spendLimit) || spendLimit <= 0))
  throw new Error('--stop-after-usd takes a positive dollar amount.');
const TIMEOUT_S = Number(opts.timeout);
if (!Number.isInteger(TIMEOUT_S) || TIMEOUT_S < 30 || TIMEOUT_S > 900) throw new Error('--timeout is whole seconds from 30 to 900.');
if (opts.live && process.env.SITEORIGIN_DRIVER_LIVE !== '1')
  throw new Error('A live batch costs money: set SITEORIGIN_DRIVER_LIVE=1 to use --live.');

const storage = await trainingStorage(REPO_ROOT);
const root = join(storage.work, 'teacher-runs');
/** Every path the runner writes in a collection: none may be a link to somewhere else. */
const WRITES = [
  'collection.json',
  'tasks.json',
  'runs.json',
  'summary.json',
  'retry-tasks.json',
  'verdicts.jsonl',
  'judge-usage.jsonl',
  'judge-first.jsonl',
  'judge-reasoning.jsonl',
  'collection.lock'
];
const FOLDERS = ['recordings', 'projects', 'work', 'candidates', 'judged', 'teacher-folders'];
/** The collection to add to: a folder of the runner's own, marked by its collection.json, and none of its paths a link. */
async function collection(named: string): Promise<{ dir: string; manifest: CollectionManifest }> {
  const dir = await realpath(resolve(named)).catch(() => {
    throw new Error(`--append: ${named} does not exist.`);
  });
  if (!(await inTrainingFolder(storage, 'teacher-runs', dir)) || !existsSync(join(dir, 'collection.json')))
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
const stopTotalUsd = opts['stop-total-usd'] === undefined ? appendTo?.manifest.stopTotalUsd : Number(opts['stop-total-usd']);
if (stopTotalUsd !== undefined && (!Number.isFinite(stopTotalUsd) || stopTotalUsd <= 0))
  throw new Error('--stop-total-usd takes a positive dollar amount.');

const source = opts.finalize ? 'collection' : picked ? resolve(opts.from!) : inline ? 'command line' : resolve(positionals[0]);
if (opts.retry && !existsSync(source)) throw new Error('No pending retries in this collection.');
const raw = opts.finalize
  ? []
  : picked
    ? pickWritten(JSON.parse(await readFile(source, 'utf8')), opts.task!, opts)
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
const parsed = opts.finalize ? [] : parseBatchTasks(raw);
if ('error' in parsed) throw new Error(`${source}: ${parsed.error}`);
const tasks = opts.retry ? pickRetries(parsed, opts.retry) : parsed;
const plan = planBatch(tasks, process.env, localKeyProblem, opts.live);
if ('error' in plan) throw new Error(plan.error);
const requested = plan.tasks;

const target = requested[0]?.target ?? appendTo!.manifest.target;
if (appendTo && appendTo.manifest.target !== target)
  throw new Error(`The collection records ${appendTo.manifest.target}: a goal for ${target} goes in a collection of its own.`);

/** The collection's own records, read as the runner wrote them. */
const readJson = async <T>(dir: string, name: string, fallback: T): Promise<T> =>
  existsSync(join(dir, name)) ? (JSON.parse(await readFile(join(dir, name), 'utf8')) as T) : fallback;
const earlier = appendTo ? await readJson<BatchRun[]>(appendTo.dir, 'runs.json', []) : [];
const known = appendTo ? await readJson<PlannedTask[]>(appendTo.dir, 'tasks.json', []) : [];
async function validatedPlan(before: BatchRun[], goals: PlannedTask[]) {
  const pending = pendingTasks(requested, goals, before, opts.resume);
  if (opts.retry || pending.some((t) => t.note)) {
    const reruns = appendTo ? await readReruns(appendTo.dir) : [];
    if (opts.retry) {
      const current = pickRetries(retryQueue(goals, before, reruns).tasks, opts.retry);
      if (!isDeepStrictEqual(current, tasks)) throw new Error('The named retry differs from the latest judge queue.');
    }
    const wrong = unjudgedNote(pending, before, reruns);
    if (wrong)
      throw new Error(
        `Task ${wrong} has a note the judge never gave on the latest attempt in this collection: a note comes only from retry-tasks.json, run with --append.`
      );
  }
  return pending;
}
const planned = await validatedPlan(earlier, known);
const materialFolders = new Map<string, Awaited<ReturnType<typeof folderInput>>>();
for (const { pageFolder, situation } of planned) {
  if (!pageFolder) continue;
  const staged = materialFolders.get(pageFolder.name);
  if (staged && staged.sha256 !== pageFolder.sha256) throw new Error('A page folder name must identify a single set of files.');
  const page = staged ?? (await plannedFolder(storage.work, appendTo?.dir, pageFolder));
  if (situation === 'folder-site') requireSitePages(page);
  if (staged) continue;
  materialFolders.set(page.name, page);
  console.log(`Folder ${page.name}, ${page.sha256}. ${page.files.length} Markdown file(s) and ${page.pictures.length} picture(s).`);
}
const toolContract = toolContractDigest();
const earlierContracts = earlier.filter((r) => r.toolContract && r.toolContract !== toolContract);
if (earlierContracts.length)
  console.warn('The tool contract differs from ' + earlierContracts.length + ' previous attempt(s). See compatibility in summary.json.');
if (planned.length < requested.length) console.log(`Resuming: skipping ${requested.length - planned.length} completed attempt(s).`);
for (const t of planned)
  console.log(
    `${t.id}: ${t.mode} on ${t.teacher.model} (${t.teacher.host}) for ${t.target}${isWelcomeFixture(t.fixture) ? (t.fixture === 'welcome-sample' ? ', Welcome with a signed sample of the gallery' : ', Welcome with the signed gallery catalogue') : t.ask ? ', Ask' : chooseSiteScope(t) ? ', select Whole site before sending' : ''}${t.frontier ? `, ${t.frontier} frontier access` : ''}${t.answers.length ? `, ${t.answers.length} answer(s)` : ''}${t.note ? ', with the judge’s hint' : ''}`
  );
if (planned.some((t) => t.target === 'siteorigin'))
  console.log(`Hosted teacher requests include the private ${TEACHER_RUNBOOK} guide. Student prompts do not.`);
if (workers > 1 && planned.length)
  console.log(
    'Up to ' +
      Math.min(workers, planned.length) +
      ' headless sessions at a time. Stop limits can be exceeded by sessions already in progress.'
  );
if (!opts['no-judge'] && workers > 1)
  console.log('Up to ' + workers + ' concurrent judgments after the sessions close. In-flight judgments can exceed a stop threshold.');
if (plan.frontierModel) console.log(`${plan.frontierModel.model} (${plan.frontierModel.host}) answers consult_frontier as input only.`);
if (opts.finalize) console.log('Runs nothing: judges what is left and makes the collection’s exports again.');
console.log(
  opts['no-judge']
    ? 'No judging.'
    : `${plan.judge.model} (${plan.judge.host}) reviews each pending run twice. Only two approvals can keep it.`
);
if (appendTo && !opts['no-judge'] && existsSync(join(appendTo.dir, 'candidates', EXPORT_FILES.trajectories))) {
  // A new digest/rubric re-judges every affected run. Make the extra expense visible on the dry plan.
  let prior = 0,
    due = 0;
  const verdictFile = join(appendTo.dir, 'verdicts.jsonl');
  const records = existsSync(verdictFile) ? await readVerdicts(verdictFile).catch(() => []) : [];
  for await (const t of trajectoryRows(join(appendTo.dir, 'candidates'))) {
    prior++;
    if (!latestVerdict(t, records)) due++;
  }
  console.log(`Existing candidates needing judgment under rubric ${JUDGE_RUBRIC_VERSION}: ${due} of ${prior} (before rebuilding).`);
}
if (stopTotalUsd !== undefined) {
  const previous = appendTo?.manifest.stopTotalUsd;
  if (previous !== undefined && previous !== stopTotalUsd) console.log('Changes the previous $' + previous + ' threshold.');
  console.log(
    'Collection threshold $' +
      stopTotalUsd +
      ' estimated, including prior attempts and judgments. Persists across appends. In-flight sessions can exceed it.'
  );
}
if (spendLimit !== undefined)
  console.log(`Pause after an attempt or judge reply reaches $${spendLimit} estimated for this command. An attempt can exceed this.`);
if (freeSpace !== undefined)
  console.log(`Pause before starting more paid work below ${opts['min-free-gib']} GiB free. In-flight work and exports still need space.`);
if (appendTo) console.log(`Adds to ${appendTo.dir}.`);
if (!appendTo) console.log(`New collection under ${root}.`);
if (opts.archive !== undefined) console.log(`Copy and verify the collection in ${await archiveFolder(storage.archive, opts.archive)}.`);
if (!opts.live) {
  console.log(`Plan only. After npm run build, set SITEORIGIN_DRIVER_LIVE=1 and pass --live to ${opts.finalize ? 'judge' : 'send'} it.`);
  process.exit(0);
}

// Only the parent writes the two small queues. Synchronous replacement lets a worker claim and
// checkpoint its attempt before yielding to a sibling, with no shared staging-file race.
function checkpoint(file: 'tasks.json' | 'runs.json', value: unknown) {
  const path = join(out, file);
  writeFileSync(path + '.new', json(value), { mode: 0o600 });
  renameSync(path + '.new', path);
}
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const save = async (path: string, value: unknown) => {
  // Written beside and moved into place: a stopped command leaves the last whole file.
  await writeFile(`${path}.new`, json(value), { mode: 0o600 });
  await rename(`${path}.new`, path);
};
if (!appendTo) await mkdir(root, { recursive: true, mode: 0o700 });
const out = appendTo?.dir ?? (await mkdtemp(join(root, `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.name}-`)));
if (!appendTo)
  await save(join(out, 'collection.json'), { kind: 'teacher-collection', v: 1, target, created: new Date().toISOString(), stopTotalUsd });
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
    console.warn(`Stopped by ${signal}: unfinished attempts are in runs.json as they stood.`);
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
const lockedPlan = await validatedPlan(runs, goals);
if (lockedPlan.length !== planned.length || lockedPlan.some((t, i) => t.id !== planned[i].id))
  throw new Error('The collection changed while this command was starting. Print the plan again.');

if (appendTo) {
  const latest = await collection(out);
  if (!isDeepStrictEqual(latest.manifest, appendTo.manifest)) throw new Error('The collection budget changed. Print the plan again.');
}
// Keep the complete user inputs with the collection, even if the working folder is later retired.
for (const [name, input] of materialFolders) {
  const dest = join(out, 'teacher-folders', input.name);
  if (!existsSync(dest)) await stagePageFolder(input, out);
  materialFolders.set(name, await folderInput(out, name, input.sha256));
}

/** The judge's effective hints in a collection, as its training export last worked them out. */
async function readReruns(dir: string): Promise<RerunRequest[]> {
  const file = join(dir, 'judged', EXPORT_FILES.reruns);
  return existsSync(file) ? (await readLines(file)).filter((l) => l.trim()).map((l) => JSON.parse(l) as RerunRequest) : [];
}

/** The text the scripted model Settings name would give: a reply that is it means no teacher answered. */
const SCRIPTED = 'Scripted answer from the test driver.';

/** One attempt in a session of its own: started, sent, answered as the task says, and closed whatever happened. */
async function teach(task: PlannedTask, slot: BatchRun): Promise<BatchRun> {
  // A sibling can checkpoint this slot at any time. Publish IDs early and the outcome only after close.
  const run: BatchRun = { ...slot, questions: [] };
  delete run.error;
  const attempt = run.attempt!;
  const started = Date.now();
  const session = new Session({
    parentDir: join(out, 'work'),
    ...(isWelcomeFixture(task.fixture)
      ? {
          welcomeProjects: isRecentWorkspace(task.fixture),
          welcomeCatalogue: async (dir: string) => {
            const { writeGalleryCatalogue } = await import('../tests/unit/fixtures/gallery-catalogue.ts');
            writeGalleryCatalogue(dir, new Date(), task.fixture === 'welcome-sample' ? task.text : undefined);
          }
        }
      : {}),
    teacher: {
      dir: recordings,
      target: task.target,
      mode: task.mode,
      ...(task.frontier ? { frontier: task.frontier } : {}),
      ...(task.note ? { note: task.note } : {}),
      labels: {
        experiment: opts.name,
        ...(task.target === 'siteorigin' ? { runbook: TEACHER_RUNBOOK } : {}),
        ...(isWelcomeFixture(task.fixture) ? { catalogue: task.fixture } : {}),
        ...(group ? { 'teacher-batch': group } : {}),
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
  // A new panel can still be rendering. Wait on the lookup only, never replay a click, fill or submission.
  const locate = async (role: string, name: string, exact = true) =>
    ({ ref: (await call<{ node: { ref: string } }>('ui.waitFor', { role, name, exact, scope: 'editor' })).node.ref }) as const;
  const click = async (role: string, name: string, exact = true) => call('ui.click', { target: await locate(role, name, exact) });
  const observe = (after?: number) => call<{ next: number; entries: Entry[] }>('assistant.observe', after === undefined ? {} : { after });
  let failed = true;
  try {
    await session.start(
      { fixture: isWelcomeFixture(task.fixture) ? 'welcome' : task.fixture, keepArtifacts: 'never' },
      { timeoutMs: 180_000 }
    );
    // Settings name a scripted model so the AI panel opens; a teacher launch sends to its teacher whatever they name.
    await call('assistant.script', { scenario: 'answer', params: { text: SCRIPTED } });
    if (isWelcomeFixture(task.fixture)) {
      if (!session.page || !session.paths) throw new Error('No Welcome window.');
      const recent = isRecentWorkspace(task.fixture)
        ? await seedWelcome(session.page, session.paths.projects, recentWorkspaces[task.fixture].sites)
        : [];
      const answer = await driveWelcome(
        session.page,
        task.text,
        TIMEOUT_S * 1000,
        (id) => {
          slot.runId = run.runId = slot.conversationId = run.conversationId = id;
          checkpoint('runs.json', runs);
        },
        recent
      );
      if (answer.summary.model !== task.teacher.model || answer.reply.trim() === SCRIPTED)
        throw new Error('Welcome did not use the selected teacher.');
      const file = join(projects, `${task.id}-${attempt}.json`);
      await save(file, answer.summary);
      run.project = relative(out, file);
      run.steps = answer.steps;
      run.reply = answer.reply.trim().slice(0, 4000);
      run.status = answer.status;
      if (answer.status === 'failed') run.error = answer.error;
      run.summary =
        'opened' in answer.summary
          ? `Welcome opened ${answer.summary.opened} in the editor.`
          : 'offered' in answer.summary && answer.summary.offered
            ? `Welcome offered ${answer.summary.offered.length} project cards.`
            : `Welcome recommended ${answer.summary.recommendations.length} designs.`;
      failed = false;
      return run;
    }
    await click('button', 'AI');
    if (task.pageFolder) {
      if (!session.paths || !session.page) throw new Error('No project window for page materials.');
      const input = materialFolders.get(task.pageFolder.name)!;
      const folder = await stagePageFolder(input, session.paths.imports);
      if (task.situation === 'folder-site') await dropPageFolder(session.page, folder);
      else {
        await call('desktop.setAnswers', { answers: [{ dialog: 'open', selection: 'folder', paths: [folder] }] });
        await click('button', 'Attach files');
        await click('menuitem', 'Page folder…', false);
      }
      // The folder action installs all chips together, after the verified import.
      await waitForPageFolder(session.page, expectedChips(input));
    }
    if (task.ask) {
      await click('button', 'What your next message does: Edit');
      await click('menuitemradio', 'Ask', false);
    } else if (chooseSiteScope(task)) {
      if (!task.pageFolder || !(await session.page!.getByRole('button', { name: /^What the AI may change: Whole site/ }).count())) {
        await click('button', 'What the AI may change', false);
        await click('menuitemradio', 'Whole site, from Home');
      }
      await locate('button', 'What the AI may change: Whole site, from Home');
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
    slot.runId = run.runId = start.runId;
    slot.conversationId = run.conversationId = start.conversationId;
    checkpoint('runs.json', runs);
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
  return run;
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

// Reading the completed recording catches refusals inside a consultation too, even if the turn was interrupted.
async function measure(r: BatchRun, names?: string[], reasoning?: Counts): Promise<Charge[]> {
  if (!r.runId || !r.conversationId || !existsSync(recordings)) return [];
  const files = (names ?? (await readdir(recordings))).filter((f) => f.endsWith(`-${r.conversationId}.jsonl`));
  const charges: Charge[] = [];
  r.consulted = 0;
  r.consultAnswers = 0;
  for (const f of files) {
    const usage = recordingUsage(await readLines(join(recordings, f)), r.runId, r.conversationId, reasoning);
    charges.push(...usage.charges);
    r.consulted += usage.consulted;
    r.consultAnswers += usage.answered;
    if (usage.stop && !names) {
      r.status = 'error';
      r.error = usage.stop;
    }
  }
  return charges;
}

const key = (r: { runId: string | null; conversationId: string | null }) => r.conversationId + '\u0000' + r.runId;
async function measuredHistory(reasoning?: Counts) {
  const names = existsSync(recordings) ? await readdir(recordings) : [];
  const history: Charge[] = [];
  for (const r of runs) history.push(...(await measure(r, names, reasoning)));
  return history;
}
async function collectionUsage(history: Charge[]) {
  // Recovery reads the same recordings and the append-only judge ledger, never a previous estimate.
  const ledger = reviewFiles(join(out, 'verdicts.jsonl'), 'batch').usage;
  const metered = new Set<string>();
  if (existsSync(ledger)) {
    for (const line of await readLines(ledger)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as Charge & { v: number; runId: string; conversationId: string };
      metered.add(`${row.v}:${key(row)}`);
      history.push(row);
    }
  }
  const file = join(out, 'verdicts.jsonl');
  const unmetered = existsSync(file) ? (await readVerdicts(file)).filter((v) => !metered.has(`${v.v}:${key(v)}`)).length : 0;
  return { ...usageSummary(history), verdictsWithoutUsage: unmetered };
}

// Reconstruct the balance under the lock. A crash may have left charges newer than summary.json.
const total = stopTotalUsd === undefined ? undefined : { limit: stopTotalUsd, previous: await collectionUsage(await measuredHistory()) };
if (total) {
  console.log('Estimated collection spend before this command: $' + total.previous.estimatedUsd + '.');
  if (appendTo && appendTo.manifest.stopTotalUsd !== total.limit) {
    if (total.previous.verdictsWithoutUsage || total.previous.unpriced)
      throw new Error('Cannot set a collection threshold with incomplete usage history.');
    await save(join(out, 'collection.json'), { ...appendTo.manifest, stopTotalUsd: total.limit });
  }
}

const fresh: BatchRun[] = [];
const charges: Charge[] = [];
let paused: string | undefined;
const group = workers > 1 && planned.length > 1 ? randomBytes(16).toString('hex') : undefined;
const guardDir = group && batchGuardDir(recordings, group);
let guard = group ? batchTeacherLimits(recordings, group) : undefined;
const availableBytes = () => {
  const { bavail, bsize } = statfsSync(out);
  return bavail * bsize;
};
const pause = () =>
  paused ?? guard?.stopped?.message ?? pauseForSpend(charges, spendLimit, total) ?? pauseForSpace(freeSpace, availableBytes);
if (guardDir) await mkdir(guardDir, { mode: 0o700 });
const startedQueue = Date.now();
try {
  await driveQueue(
    planned,
    workers,
    () => !!pause(),
    async (task) => {
      // A stopped queue must not replace the last settings of any attempt that never started.
      const at = goals.findIndex((g) => g.id === task.id);
      if (at >= 0) goals[at] = task;
      else goals.push(task);
      checkpoint('tasks.json', goals);
      const attempt = Math.max(0, ...runs.filter((r) => r.task === task.id).map((r, i) => r.attempt ?? i + 1)) + 1;
      // In runs.json before the session starts, its number taken: a command stopped mid-attempt leaves it there, as
      // `error`, with the run's ids once it started.
      const slot: BatchRun = {
        task: task.id,
        attempt,
        mode: task.mode,
        teacher: task.teacher,
        toolContract,
        frontier: task.frontier,
        ...(task.note ? { noteDigest: noteDigest(task) } : {}),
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
      runs.push(slot);
      fresh.push(slot);
      checkpoint('runs.json', runs);
      const r = await teach(task, slot);
      const measured = await measure(r);
      charges.push(...measured);
      r.usage = usageSummary(measured);
      if (isTeachingStop(r.error)) r.status = 'error';
      if (r.status === 'error' || r.closed === 'killed' || !r.project || !measured.length) {
        paused ??= r.error ?? `Check ${task.id}: the session, project or recorded usage was incomplete.`;
      } else paused ??= pause();
      // Publish the completed attempt only after its recording has been closed and measured.
      delete slot.error;
      Object.assign(slot, r);
      console.log(
        `${task.id} (attempt ${attempt}): ${r.status} in ${r.seconds} s${r.error ? ` (${r.error})` : ''}${r.questions.length ? `, asked ${r.questions.length}` : ''}`
      );
      checkpoint('runs.json', runs);
    }
  );
  if (planned.length) paused ??= pause();
} finally {
  guard = undefined;
  if (guardDir) await rm(guardDir, { recursive: true, force: true });
}
const queueSeconds = (Date.now() - startedQueue) / 1000;
if (paused) {
  console.warn('Paused before any more paid work: ' + paused);
  process.exitCode = 3;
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

const summary: Record<string, unknown> = {
  name: opts.name,
  target,
  goals: goals.length,
  stopTotalUsd,
  attempts: runs.length,
  ...(fresh.length
    ? { queue: { workers, seconds: queueSeconds, attempts: fresh.length, sessionSeconds: fresh.reduce((n, r) => n + r.seconds, 0) } }
    : {}),
  ...(paused ? { paused, remaining: planned.slice(fresh.length).map((t) => t.id) } : {}),
  statuses: Object.fromEntries([...new Set(runs.map((r) => r.status))].map((s) => [s, runs.filter((r) => r.status === s).length]))
};
try {
  // Recompute usage and delivered consultations from the records before reporting coverage.
  const teacherCounts = new ReasoningCounts();
  const history = await measuredHistory(teacherCounts);
  if (runs.some((r) => r.runId)) {
    // candidates/ and judged/ are made from the recordings alone: made again, they take in every attempt.
    const exported = await exportTo('candidates');
    summary.export = exported.report.totals;
    const candidates = join(out, 'candidates');
    const trajectories = await readTrajectories(candidates);
    const exportedRuns = new Map(trajectories.map((t) => [key(t.meta), t]));
    for (const r of runs) r.exported = exportedRuns.has(key(r));
    summary.componentDesigns = runs.flatMap((r) => {
      const t = exportedRuns.get(key(r));
      const trace = t && componentDesignTrace(t);
      return trace ? [{ task: r.task, attempt: r.attempt, frontier: r.frontier, ...trace }] : [];
    });
    summary.themeDiscovery = runs.flatMap((r) => {
      const t = exportedRuns.get(key(r));
      const trace = t && themeDiscoveryTrace(t);
      return trace ? [{ task: r.task, attempt: r.attempt, ...trace }] : [];
    });
    summary.projectLookups = runs.flatMap((r) => {
      const t = exportedRuns.get(key(r));
      const trace = t && projectLookupTrace(t);
      return trace ? [{ task: r.task, attempt: r.attempt, ...trace }] : [];
    });
    summary.directReplies = runs.flatMap((r) => {
      const t = exportedRuns.get(key(r));
      const task = t?.meta.trainingTask;
      return t && (isWelcomeReply(task) || isBaseReply(task))
        ? [{ task: r.task, attempt: r.attempt, situation: task, mode: t.meta.toolMode, steps: t.turns.length }]
        : [];
    });
    summary.notExported = runs.filter((r) => !r.exported).map((r) => `${r.task} (attempt ${r.attempt})`);
    const verdicts = join(out, 'verdicts.jsonl');
    if (!opts['no-judge'] && trajectories.length) {
      const endpoint = readTeacherEndpoint(process.env, 'judge', localKeyProblem);
      if ('refused' in endpoint) throw new Error(`The judge: ${endpoint.refused}`);
      // Read (and a torn last line mended) before the writer opens the file, which then appends to the file read.
      const existing = await readExistingVerdicts(verdicts);
      const writer = await verdictWriter(verdicts, reviewFiles(verdicts, 'batch'));
      try {
        // Use the same approved-verdict check as the dry plan, even across a change of default judge.
        const judged = await judgeRuns(trajectories, existing, {
          endpoint,
          preserveCurrent: true,
          ...writer,
          concurrency: opts.workers === undefined && spendLimit === undefined && !total ? 4 : workers,
          pause,
          onCharge: (charge, meta, review) => {
            charges.push(charge);
            writer.onCharge(charge, meta, review);
          },
          signal: new AbortController().signal,
          log: console.warn
        });
        summary.judge = judged;
        if (judged.paused) summary.paused = judged.paused;
        if (judged.pending) process.exitCode = 3;
        if (judged.pending) console.warn(`Some runs were not judged: run this again with --append "${out}" --finalize --live.`);
      } finally {
        await writer.close();
      }
    }
    // With --no-judge, the training data stays as the last judging left it.
    if (!opts['no-judge'] && existsSync(verdicts)) {
      const kept = await exportTo('judged', verdicts);
      summary.verdicts = kept.verdicts;
      const training = await readTrajectories(join(out, 'judged'));
      const inJudged = new Map(training.map((t) => [key(t.meta), t]));
      const reviewedSteps: ReviewedSteps[] = [];
      const reruns = await readReruns(out);
      // Each run's verdict as the export applied it: kept, sent back with its hint, or neither; the judge's issues from
      // the latest verdict on the trajectory as it is now exported.
      const all = await readExistingVerdicts(verdicts);
      const reviews = { pairs: 0, disagreements: 0, taskKeeps: 0, evidenceKeeps: 0, bothKeep: 0 };
      for (const r of runs) {
        const t = exportedRuns.get(key(r));
        const v = t && latestVerdict(t, all);
        if (v) {
          reviews.pairs++;
          if (v.model.verdict !== v.verification.verdict) reviews.disagreements++;
          if (v.model.verdict === 'keep') reviews.taskKeeps++;
          if (v.verification.verdict === 'keep') reviews.evidenceKeeps++;
          if (v.consensus.verdict === 'keep') reviews.bothKeep++;
        }
        const rerun = reruns.find((x) => key(x) === key(r));
        const judged = inJudged.get(key(r));
        r.kept = !!judged;
        if (judged && t && v)
          reviewedSteps.push({ candidate: t.turns, judged: judged.turns, task: v.model.wastedSteps, evidence: v.verification.wastedSteps });
        if (v?.consensus.frontierReview) r.frontierReview = v.consensus.frontierReview;
        else delete r.frontierReview;
        if (r.kept) r.verdict = { final: 'keep', hint: '', issues: v?.consensus.issues ?? [] };
        else if (rerun) r.verdict = { final: 'rerun', hint: rerun.hint, issues: v?.consensus.issues ?? [] };
        else if (v) r.verdict = { final: 'drop', hint: v.hint ?? '', issues: v.consensus.issues ?? [] };
        else if (r.exported) r.verdict = { final: 'unjudged', hint: '', issues: [] };
        else delete r.verdict;
      }
      summary.reviews = reviews;
      summary.coverage = batchCoverage(goals, runs, training);
      summary.stepReview = stepReviewSummary(reviewedSteps);
      summary.recovery = recoverySummary(training);
      summary.consultations = consultationSummary(training);
      const compatibility = compatibilitySummary(training);
      summary.compatibility = {
        toolContract,
        otherContractAttempts: earlierContracts.length,
        unstampedAttempts: runs.filter((r) => !r.toolContract).length,
        ...compatibility
      };
      if (compatibility.issues.length)
        console.warn(
          compatibility.issues.length +
            ' supervised tool call(s) need review against the current editor. See compatibility in summary.json.'
        );
      const { tasks: retry, unchanged } = retryQueue(goals, runs, reruns);
      await rm(join(out, 'retry-tasks.json'), { force: true });
      if (retry.length) await save(join(out, 'retry-tasks.json'), retry);
      summary.retry = retry.map((t) => t.id);
      summary.unchangedRetries = unchanged;
      summary.stopped = goals
        .filter((g) => !runs.some((r) => r.task === g.id && r.kept) && attemptsUsed(runs, g.id) >= MAX_ATTEMPTS)
        .map((g) => g.id);
    }
  }
  const judgeCounts = new ReasoningCounts();
  const judgeReasoning = reviewFiles(join(out, 'verdicts.jsonl'), 'batch').reasoning;
  if (existsSync(judgeReasoning)) {
    for await (const line of lineReader(judgeReasoning)) {
      if (line.trim()) judgeCounts.add(JSON.parse(line).trace);
    }
  }
  summary.reasoning = { teacher: teacherCounts, judge: judgeCounts };
  summary.commandUsage = usageSummary(charges);
  summary.collectionUsage = await collectionUsage(history);
  await save(join(out, 'runs.json'), runs);
  await save(join(out, 'summary.json'), summary);
  if (opts.archive && !process.exitCode) {
    if (!existsSync(join(out, 'judged', EXPORT_FILES.report))) throw new Error('There is no judged export to archive.');
    const dest = await archiveCollection(out, storage.archive, opts.archive);
    console.log(`Verified archive: ${dest}`);
  }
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
