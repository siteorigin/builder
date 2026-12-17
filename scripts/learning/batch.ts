/**
 * A batch of teacher runs (docs/learning-mode.md, "Recording a batch"): the task file an operator writes, checked, and
 * the plan it makes, which names the open model each task is taught by before anything is sent.
 *
 * A task is one author request in a fresh session on a fixture: the mode that picks its teacher (`fast` by default), whether the hosted student is recorded with frontier access, and the answers the author
 * gives, in order, when the run asks. The plan holds no key.
 */
import { ASTRA, astraEndpoint } from '@shared/frontier-endpoint';
import { FRONTIER_LEVELS, type FrontierLevel } from '@agent/frontier-consult';
import type { RerunRequest } from '@agent/learning-export';
import { redactRecording } from '@agent/types';
import { isWelcomeTask, isBaseReply, isProjectTask } from '@shared/welcome-tasks';
import { RECENT_WORKSPACES, isRecentWorkspace } from './recent-projects';
import { isFolderSituation } from './situations';
import { STARTUP_CHAT_TEXT_MAX } from '@shared/startup-chat';
import { TEACHER_TARGETS, isTeacherTarget, type TeacherTarget } from '@shared/ai-students';
import { sha256Hex } from '@shared/sha256';
import { PROJECT_FIXTURES } from '../../tests/driver/protocol.ts';
import {
  DEFAULT_TEACHER_MODE,
  MODE_TEACHERS,
  JUDGE_ENV,
  TEACHER_ENV,
  TEACHER_HOSTS,
  TEACHER_MODES,
  isApprovedEndpoint,
  readTeacherEndpoint,
  type TeacherEndpointId,
  type TeacherMode
} from '@shared/teacher-endpoints';

/** The project fixtures a session can start on. Welcome has no editor or project. */
const WELCOME_FIXTURES = ['welcome', 'welcome-sample', ...RECENT_WORKSPACES] as const;
export type BatchFixture = keyof typeof PROJECT_FIXTURES | (typeof WELCOME_FIXTURES)[number];
export const BATCH_FIXTURES = [...Object.keys(PROJECT_FIXTURES), ...WELCOME_FIXTURES] as BatchFixture[];
export function isWelcomeFixture(fixture: unknown): fixture is (typeof WELCOME_FIXTURES)[number] {
  return WELCOME_FIXTURES.some((x) => x === fixture);
}

export interface BatchTask {
  /** Names the task in the plan, the recordings' labels and the results: letters, digits, `-` and `_`. */
  id: string;
  text: string;
  mode: TeacherMode;
  target: TeacherTarget;
  fixture: BatchFixture;
  /** The exact Markdown and images prepared for a page or site from a folder. Never an absolute path. */
  pageFolder?: { name: string; sha256: string };
  /** Sent in Ask mode, which changes nothing. */
  ask: boolean;
  /** The hosted student recorded with consult_frontier offered, at this budget (`siteorigin` only), or null without. */
  frontier: FrontierLevel | null;
  /** What the author answers, in order, to each question the run asks; a run that asks once more stops there. */
  answers: string[];
  /** A note for the teacher alone (SITEORIGIN_TEACHER_NOTE), as a rerun's hint. */
  note?: string;
  /** The kind of work the request is (scripts/learning/situations.ts), recorded as a label. */
  situation?: string;
}

/**
 * Untouched starters already open at Whole site. Preparing the grid, locks or menu is a prior
 * edit, which opens the composer on Home alone. The new component and the new page with its
 * header link need Whole site up front, as do new pages from a folder. Edits around the Home locks stay on that page.
 * No question or permission prompt during a run is answered here.
 */
export function chooseSiteScope(t: Pick<BatchTask, 'fixture' | 'ask' | 'situation'>): boolean {
  return (
    !t.ask &&
    (isFolderSituation(t.situation) ||
      (t.fixture === 'custom-v1' && t.situation === 'reusable-component') ||
      (t.fixture === 'menu-v1' && t.situation === 'menu-edit'))
  );
}

export interface PlannedTask extends BatchTask {
  teacher: TeacherEndpointId;
}

export interface BatchPlan {
  tasks: PlannedTask[];
  judge: TeacherEndpointId;
  /** The adviser when any task has frontier access. Only the open models teach and judge. */
  frontierModel: typeof ASTRA | null;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TEXT_MAX = 8000;
const NOTE_MAX = 2000;
const ANSWERS_MAX = 8;
const TASKS_MAX = 200;

const KEYS = new Set(['id', 'text', 'mode', 'target', 'fixture', 'ask', 'frontier', 'answers', 'note', 'situation', 'pageFolder']);

/** Explicit opt-in for comparing the two open request writers. This never changes a lesson's teacher. */
export function requestWriter(mode: string = DEFAULT_TEACHER_MODE): TeacherEndpointId {
  if (mode !== 'strong' && mode !== 'fast') throw new Error('--writer is strong or fast.');
  return MODE_TEACHERS[mode];
}

/** Past writer requests can guide variation. Only that fixture's writer text may go back to the writer. */
export function previousRequests(raw: unknown, fixture: string): BatchTask[] {
  const file = raw as { writer?: TeacherEndpointId } | null;
  if (!Object.values(MODE_TEACHERS).some((w) => file?.writer?.host === w.host && file.writer.model === w.model))
    throw new Error('--avoid-from needs a file from the Kimi or DeepSeek request writer.');
  const tasks = parseBatchTasks(raw);
  if ('error' in tasks) throw new Error('--avoid-from: ' + tasks.error);
  if (tasks.some((t) => t.fixture !== fixture || t.note || t.answers.length || !t.situation))
    throw new Error('--avoid-from needs original writer tasks on the same fixture, without notes or answers.');
  return tasks;
}

/** Resolve one or more --task references in order, without taking notes or answers from a writer file. */
export function pickWritten(
  raw: unknown,
  ids: readonly string[],
  opts: { id?: string; 'id-prefix'?: string; mode?: string; frontier?: string }
): unknown[] {
  const file = raw as { writer?: unknown; tasks?: Array<Record<string, unknown>> } | null;
  if (!isApprovedEndpoint(file?.writer) || !Array.isArray(file?.tasks))
    throw new Error('--from needs a task file from learning:tasks with an approved open writer.');
  if (opts.id !== undefined && ids.length !== 1) throw new Error('--id renames one task. Use it with a single --task.');
  if (opts.id !== undefined && opts['id-prefix'] !== undefined) throw new Error('Use one of --id and --id-prefix.');
  const written = file.tasks;
  return ids.map((id) => {
    const matches = written.filter((x) => x?.id === id);
    if (matches.length !== 1) throw new Error(`Expected one task ${id} in the writer file, found ${matches.length}.`);
    const [t] = matches;
    return {
      id: opts.id ?? (opts['id-prefix'] ?? '') + id,
      text: t.text,
      // A writer file supplies the request. A previous model recommendation must never select a costlier teacher.
      mode: opts.mode ?? DEFAULT_TEACHER_MODE,
      fixture: t.fixture,
      situation: t.situation,
      ...(t.pageFolder !== undefined ? { pageFolder: t.pageFolder } : {}),
      ask: t.ask,
      frontier: opts.frontier
    };
  });
}

/** The tasks a task file holds, checked, or the first thing wrong with it. */
export function parseBatchTasks(json: unknown): BatchTask[] | { error: string } {
  const list = Array.isArray(json) ? json : (json as { tasks?: unknown } | null)?.tasks;
  if (!Array.isArray(list) || !list.length) return { error: 'A task file is a JSON array of tasks, or an object with a tasks array.' };
  if (list.length > TASKS_MAX) return { error: `At most ${TASKS_MAX} tasks a batch.` };
  const seen = new Set<string>();
  const tasks: BatchTask[] = [];
  for (const [i, raw] of list.entries()) {
    const at = `Task ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${at} is not an object.` };
    const t = raw as Record<string, unknown>;
    const unknown = Object.keys(t).filter((k) => !KEYS.has(k));
    if (unknown.length) return { error: `${at} has fields no task has: ${unknown.join(', ')}.` };
    if (typeof t.id !== 'string' || !ID.test(t.id)) return { error: `${at} needs an id of letters, digits, - and _ (at most 64).` };
    if (seen.has(t.id)) return { error: `Task id ${t.id} is used twice.` };
    seen.add(t.id);
    const named = `Task ${t.id}`;
    if (typeof t.text !== 'string' || !t.text.trim() || t.text.length > TEXT_MAX)
      return { error: `${named} needs the author's request as text (at most ${TEXT_MAX} characters).` };
    if (!TEACHER_MODES.includes(t.mode as TeacherMode)) return { error: `${named} needs a mode: ${TEACHER_MODES.join(' or ')}.` };
    const target = t.target ?? 'siteorigin';
    if (!isTeacherTarget(target)) return { error: `${named}'s target is one of ${TEACHER_TARGETS.join(', ')}.` };
    const fixture = t.fixture ?? 'business-v1';
    if (!BATCH_FIXTURES.includes(fixture as BatchFixture)) return { error: `${named}'s fixture is one of ${BATCH_FIXTURES.join(', ')}.` };
    if (t.ask !== undefined && typeof t.ask !== 'boolean') return { error: `${named}'s ask is true or false.` };
    if (t.frontier !== undefined && t.frontier !== null && !FRONTIER_LEVELS.includes(t.frontier as FrontierLevel))
      return { error: `${named}'s frontier is the frontier budget: ${FRONTIER_LEVELS.join(' or ')} (leave it out for none).` };
    if (t.frontier && target !== 'siteorigin') return { error: `${named}: only the hosted model (siteorigin) has frontier access.` };
    if (t.frontier && t.ask) return { error: `${named}: an Ask request is never offered consult_frontier, so it has no frontier access.` };
    if (isWelcomeFixture(fixture) !== isWelcomeTask(t.situation))
      return { error: `${named}: a Welcome situation needs a Welcome fixture and vice versa.` };
    if (isProjectTask(t.situation) && !isRecentWorkspace(fixture))
      return { error: `${named}: project lookup needs a Welcome workspace with recent projects.` };
    if (isWelcomeFixture(fixture) && (t.ask || t.frontier || target !== 'siteorigin' || t.text.length > STARTUP_CHAT_TEXT_MAX))
      return {
        error: `${named}: Welcome takes a hosted discovery request of at most ${STARTUP_CHAT_TEXT_MAX} characters without Ask or frontier access.`
      };
    if (isBaseReply(t.situation) && (target !== 'siteorigin' || t.frontier || !!t.ask !== (t.situation === 'base-off-topic-ask')))
      return { error: `${named}: use the matching hosted editor mode without frontier access for a base model refusal.` };
    const answers = t.answers ?? [];
    if (
      !Array.isArray(answers) ||
      ((isWelcomeFixture(fixture) || isBaseReply(t.situation)) && answers.length > 0) ||
      answers.length > ANSWERS_MAX ||
      answers.some((a) => typeof a !== 'string' || !a.trim() || a.length > TEXT_MAX)
    )
      return { error: `${named}'s answers are up to ${ANSWERS_MAX} non-empty strings.` };
    if (t.note !== undefined && (typeof t.note !== 'string' || t.note.length > NOTE_MAX))
      return { error: `${named}'s note is a string of at most ${NOTE_MAX} characters.` };
    const note = typeof t.note === 'string' && t.note.trim() ? t.note.trim() : undefined;
    if (t.situation !== undefined && (typeof t.situation !== 'string' || !ID.test(t.situation)))
      return { error: `${named}'s situation is a name of letters, digits, - and _.` };
    const folder = t.pageFolder as { name?: unknown; sha256?: unknown } | undefined;
    let pageFolder: BatchTask['pageFolder'];
    if (t.situation === 'folder-site' && fixture !== 'blank-v1') return { error: `${named} needs blank-v1 for a site from a folder.` };
    if (isFolderSituation(t.situation) || folder !== undefined) {
      if (
        !isFolderSituation(t.situation) ||
        t.ask ||
        answers.length ||
        target !== 'siteorigin' ||
        isWelcomeFixture(fixture) ||
        !folder ||
        typeof folder.name !== 'string' ||
        !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(folder.name) ||
        typeof folder.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(folder.sha256) ||
        Object.keys(folder).length !== 2
      )
        return { error: `${named} needs a folder-page or folder-site edit with a staged name, SHA-256 and no answers.` };
      pageFolder = { name: folder.name, sha256: folder.sha256 };
    }
    tasks.push({
      id: t.id,
      // As the composer sends it: a run is found by the request it started with.
      text: t.text.trim(),
      mode: t.mode as TeacherMode,
      target,
      fixture: fixture as BatchFixture,
      ...(pageFolder ? { pageFolder } : {}),
      ask: t.ask === true,
      frontier: (t.frontier as FrontierLevel | undefined) ?? null,
      answers: (answers as string[]).map((a) => a.trim()),
      ...(note ? { note } : {}),
      ...(typeof t.situation === 'string' ? { situation: t.situation } : {})
    });
  }
  return tasks;
}

type Env = Record<string, string | undefined>;
type KeyProblem = (key: string) => string | null;

/**
 * Each task's teacher, the judge and the frontier adviser, as a launch would read them from `env`: with `live`, each
 * must have its key too. Refuses a shared SITEORIGIN_TEACHER_API_KEY for teachers on more than one host, which would
 * send one host's key to the other.
 */
export function planBatch(tasks: readonly BatchTask[], env: Env, keyProblem: KeyProblem, live: boolean): BatchPlan | { error: string } {
  // The batch chooses each mode: one set in the shell would teach every task in it. A plan alone needs no key.
  const base: Env = { ...env, [TEACHER_ENV.mode]: undefined };
  // A host or model named in the shell would teach every task whatever its mode, so an explicit comparison could run the same model twice.
  for (const named of [TEACHER_ENV.baseURL, TEACHER_ENV.model])
    if (env[named]?.trim()) return { error: `A batch picks each task's teacher by its mode: unset ${named}.` };
  if (new Set(tasks.map((t) => t.target)).size > 1) return { error: 'A batch has one target: every task names the same one.' };
  const check: KeyProblem = live ? keyProblem : () => null;
  // A plan alone stands a placeholder in for every host's key: the mode, not a key, picks the host.
  const keyed = (e: Env, key: string): Env =>
    live ? e : { ...e, [key]: 'plan', ...Object.fromEntries(TEACHER_HOSTS.map((h) => [h.keyEnv, 'plan'])) };
  const planned: PlannedTask[] = [];
  for (const task of tasks) {
    const e = readTeacherEndpoint(keyed({ ...base, [TEACHER_ENV.mode]: task.mode }, TEACHER_ENV.key), 'teacher', check);
    if ('refused' in e) return { error: `Task ${task.id}: ${e.refused}` };
    planned.push({ ...task, teacher: { host: e.host, model: e.model } });
  }
  if (env[TEACHER_ENV.key]?.trim() && new Set(planned.map((t) => t.teacher.host)).size > 1)
    return { error: "A batch taught on more than one host needs each host's own key: unset SITEORIGIN_TEACHER_API_KEY." };
  const judge = readTeacherEndpoint(keyed(base, JUDGE_ENV.key), 'judge', check);
  if ('refused' in judge) return { error: `The judge: ${judge.refused}` };
  const frontierModel = planned.some((t) => t.frontier) ? ASTRA : null;
  if (live && frontierModel) {
    const adviser = astraEndpoint(env.OPENAI_API_KEY, env.FIREWORKS_API_KEY?.trim() ?? '');
    if ('refused' in adviser) return { error: adviser.refused };
    if (adviser.key === judge.key) return { error: 'Use a separate OpenAI key for the frontier adviser.' };
  }
  return { tasks: planned, judge: { host: judge.host, model: judge.model }, frontierModel };
}

export interface BatchRun {
  task: string;
  /** Which attempt at the goal this is in its collection, from 1. */
  attempt?: number;
  mode?: TeacherMode;
  teacher?: TeacherEndpointId;
  frontier?: FrontierLevel | null;
  /** Argument and tool-group contract in the runner checkout when this attempt started. */
  toolContract?: string;
  /** Identify a repeated attempt without copying a teacher-only hint into the result. */
  noteDigest?: string;
  runId: string | null;
  conversationId: string | null;
  /** The run's outcome (`completed`, `no-changes`, `failed`…), `input` for one left waiting on a question, `error` for a session that broke. */
  status: string;
  summary?: string;
  /** The questions the run asked and the answers given. */
  questions: Array<{ text: string; choices: string[]; answer?: string }>;
  steps: number;
  seconds: number;
  error?: string;
  /** The run's reply to the author, and what it changed, in plain words. */
  reply?: string;
  changes?: string[];
  /** The project's site and pages as the run left them (the driver's project.summary), relative to the collection. */
  project?: string;
  /** How the app ended: `killed` when it did not quit in time, and the end of its recording may be lost. */
  closed?: string;
  /** How many questions it sent to the frontier adviser. */
  consulted?: number;
  /** How many complete answers it received as successful tool results. */
  consultAnswers?: number;
  /** Teaching and consultation costs for this attempt. Judging is metered separately. */
  usage?: ReturnType<typeof import('./usage').usageSummary>;
  /** The judge's assessment, including when a run with access chose to work alone. */
  frontierReview?: string;
  /** Whether the export took the run as a trajectory at all: one with a failed call, an undone change or a broken record never is. */
  exported?: boolean;
  /** The judge's verdict on it, once judged: `keep`, `rerun` or `drop`, its hint and the issues it found. */
  verdict?: { final: string; hint: string; issues: unknown };
  /** Whether it is in the collection's training data (judged/): the export's word, not the verdict's alone. */
  kept?: boolean;
}

/** The most attempts at one goal a collection makes: past it the goal is reported, not retried. */
export const MAX_ATTEMPTS = 3;

/** A broken session takes a number for its files, but does not use a teacher attempt. */
export function attemptsUsed(runs: readonly BatchRun[], goal: string): number {
  return runs.filter((r) => r.task === goal && r.status !== 'error').length;
}

/** A session error leaves the preceding review in force. Queueing and validating its hint must agree. */
function latestAttempt(runs: readonly BatchRun[], goal: string): BatchRun | undefined {
  let latest: BatchRun | undefined;
  let number = 0;
  for (const [index, run] of runs.entries()) {
    if (run.task !== goal || run.status === 'error') continue;
    const attempt = run.attempt ?? index + 1;
    if (attempt > number) {
      latest = run;
      number = attempt;
    }
  }
  return latest;
}

export const noteDigest = (task: BatchTask) => (task.note ? sha256Hex(task.note) : undefined);

/** Counts only. A comparison at several budgets can teach several trajectories for one author request. */
export function batchCoverage(
  tasks: readonly BatchTask[],
  runs: readonly BatchRun[],
  judged: readonly { meta: { runId: string; conversationId: string }; turns: readonly { lossWeight: 0 | 1 }[] }[]
) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const key = (r: Pick<BatchRun, 'runId' | 'conversationId'>) => JSON.stringify([r.conversationId, r.runId]);
  const kept = new Map(judged.map((t) => [key(t.meta), t.turns]));
  const rows = runs.map((run) => {
    const task = byId.get(run.task);
    if (!task) throw new Error(`No task for attempt ${run.task}.`);
    const turns = kept.get(key(run));
    if (Boolean(run.kept) !== Boolean(turns)) throw new Error(`The judged export and the attempt disagree for ${run.task}.`);
    return { run, task, request: JSON.stringify([task.fixture, task.ask, task.text, task.pageFolder?.sha256]), turns };
  });
  if (rows.filter((r) => r.turns).length !== judged.length || kept.size !== judged.length)
    throw new Error('The judged export includes duplicate or untracked runs.');
  const counts = (group: typeof rows) => {
    const used = group.filter((r) => r.turns);
    const turns = used.flatMap((r) => r.turns!);
    const verdict = (final: string) => group.filter(({ run }) => run.verdict?.final === final).length;
    return {
      requests: new Set(group.map((r) => r.request)).size,
      attempts: group.length,
      input: group.filter(({ run }) => run.status === 'input').length,
      errors: group.filter(({ run }) => run.status === 'error').length,
      candidates: group.filter(({ run }) => run.exported).length,
      rerun: verdict('rerun'),
      drop: verdict('drop'),
      unjudged: verdict('unjudged'),
      kept: used.length,
      keptRequests: new Set(used.map((r) => r.request)).size,
      examples: turns.filter((t) => t.lossWeight === 1).length,
      masked: turns.filter((t) => t.lossWeight === 0).length,
      consultedRuns: group.filter(({ run }) => run.consulted).length,
      consults: group.reduce((n, r) => n + (r.run.consulted ?? 0), 0),
      consultAnswers: group.reduce((n, r) => n + (r.run.consultAnswers ?? 0), 0)
    };
  };
  const by = (label: (r: (typeof rows)[number]) => string) =>
    Object.fromEntries([...new Set(rows.map(label))].sort().map((s) => [s, counts(rows.filter((r) => label(r) === s))]));
  return {
    total: counts(rows),
    byMode: by(({ run }) => run.mode ?? 'unknown'),
    bySituation: by(({ task }) => task.situation ?? 'unknown'),
    byFixture: by(({ task }) => task.fixture),
    byFrontier: by(({ run }) => run.frontier ?? 'none')
  };
}

const sameWork = (a: BatchTask, b: BatchTask) =>
  a.text === b.text && a.fixture === b.fixture && a.ask === b.ask && a.pageFolder?.sha256 === b.pageFolder?.sha256;
const samePlan = (a: BatchTask, b: BatchTask) => sameWork(a, b) && a.mode === b.mode && a.frontier === b.frontier && a.note === b.note;

/** A different goal ID cannot make the same paid work a new attempt. */
function alreadyAttempted(t: BatchTask, known: readonly BatchTask[], runs: readonly BatchRun[]): boolean {
  const digest = noteDigest(t);
  return runs.some(
    (r) =>
      r.status !== 'error' &&
      r.mode === t.mode &&
      r.frontier === t.frontier &&
      r.noteDigest === digest &&
      known.some((g) => g.id === r.task && sameWork(g, t))
  );
}

/**
 * Validate both the dry plan and the live plan under its collection lock. A restart of a paid queue
 * may skip work already done. A fresh attempt changes teacher, access or the judge's note.
 */
export function pendingTasks<T extends BatchTask>(
  tasks: readonly T[],
  known: readonly BatchTask[],
  runs: readonly BatchRun[],
  resume: boolean
): T[] {
  const pending: T[] = [];
  for (const t of tasks) {
    const k = known.find((x) => x.id === t.id);
    if (k && k.text !== t.text) throw new Error(`Goal ${t.id} is in this collection with other words: give the new one another id.`);
    if (k && (k.pageFolder?.sha256 !== t.pageFolder?.sha256 || k.pageFolder?.name !== t.pageFolder?.name))
      throw new Error(`Goal ${t.id} has different page materials in this collection.`);
    if (k && (k.fixture !== t.fixture || k.ask !== t.ask || JSON.stringify(k.answers) !== JSON.stringify(t.answers)))
      throw new Error(`Goal ${t.id} has a different fixture, Ask mode or answers in this collection.`);
    if (
      k &&
      (k.pageFolder || isWelcomeFixture(k.fixture) || isBaseReply(k.situation) || isBaseReply(t.situation)) &&
      k.situation !== t.situation
    )
      throw new Error(`Goal ${t.id} has a different training situation in this collection.`);
    const repeat = alreadyAttempted(t, known, runs);
    if (repeat && resume) continue;
    if (repeat || pending.some((g) => samePlan(g, t)))
      throw new Error(
        `Goal ${t.id} repeats a request unchanged. Change the teacher or budget, use the judge's retry file, or resume the queue with --resume.`
      );
    const made = attemptsUsed(runs, t.id);
    if (made >= MAX_ATTEMPTS) throw new Error(`Goal ${t.id} has had ${made} attempts, the most a goal gets: report it instead.`);
    pending.push(t);
  }
  return pending;
}

/**
 * The goals the judge would have taught again, each with its hint as the teacher's note: a task file for the next
 * attempt. Only a goal whose latest attempt the judge sent back is retried, with that attempt's hint, and none that has
 * had MAX_ATTEMPTS already; a goal kept, dropped or not judged on its latest attempt is not. A rerun that matches no
 * goal, or none exactly, is an error: the judge never writes a task.
 */
export function retryQueue(tasks: readonly BatchTask[], runs: readonly BatchRun[], reruns: readonly RerunRequest[]) {
  for (const r of reruns) {
    const run = runs.find((x) => x.runId === r.runId && x.conversationId === r.conversationId);
    const task = tasks.find((t) => t.id === run?.task);
    // The judge saw the recorder's JSON, which can mask even part of a word such as "risk-assessed".
    // Project the original one way only. Never redact the verdict to make it fit, or use its text in
    // the retry. pendingTasks still checks a submitted task against the unmodified original.
    if (!task || redactRecording(JSON.stringify(task.text.trim())) !== JSON.stringify(r.request.trim()))
      throw new Error(`A rerun of ${r.runId} matches no task of this batch.`);
  }
  const out: BatchTask[] = [];
  const unchanged: string[] = [];
  for (const task of tasks) {
    const latest = latestAttempt(runs, task.id);
    if (!latest || attemptsUsed(runs, task.id) >= MAX_ATTEMPTS) continue;
    const rerun = reruns.find((r) => r.runId === latest.runId && r.conversationId === latest.conversationId);
    if (!rerun) continue;
    // Retry with Flash on the same request and access, using only the latest judge hint.
    const { id, text, target, fixture, ask, answers, situation } = task;
    const { frontier = task.frontier } = latest;
    const note = rerun.hint.trim().slice(0, NOTE_MAX);
    const next: BatchTask = {
      id,
      text,
      mode: DEFAULT_TEACHER_MODE,
      target,
      fixture,
      ask,
      frontier,
      answers,
      ...(note ? { note } : {}),
      ...(task.pageFolder ? { pageFolder: task.pageFolder } : {}),
      ...(situation ? { situation } : {})
    };
    // An empty or repeated hint must not block the rest of the queue or buy another identical attempt.
    if (!note || alreadyAttempted(next, tasks, runs) || out.some((g) => samePlan(g, next))) unchanged.push(id);
    else out.push(next);
  }
  return { tasks: out, unchanged };
}

/** A named retry can only be the queue entry itself. Leave the rest for a later command. */
export function pickRetries(queue: readonly BatchTask[], ids: readonly string[]): BatchTask[] {
  const seen = new Set<string>();
  return ids.map((id) => {
    if (seen.has(id)) throw new Error(`Goal ${id} was requested twice.`);
    seen.add(id);
    const task = queue.find((t) => t.id === id);
    if (!task) throw new Error(`No pending retry for ${id} in this collection.`);
    return task;
  });
}

/** What marks a folder as a collection learning:batch made, and the one target its export holds. */
export interface CollectionManifest {
  kind: 'teacher-collection';
  /** Estimated dollars for the whole collection, including subsequent commands and the judge. */
  stopTotalUsd?: number;
  v: 1;
  target: TeacherTarget;
  created: string;
}

/** A collection's collection.json, checked, or why the folder is not one. */
export function readCollectionManifest(json: unknown): CollectionManifest | { error: string } {
  const m = json as Partial<CollectionManifest> | null;
  if (!m || m.kind !== 'teacher-collection' || m.v !== 1 || typeof m.created !== 'string' || !isTeacherTarget(m.target))
    return { error: 'its collection.json is not one learning:batch wrote.' };
  const total = m.stopTotalUsd;
  if (total !== undefined && (!Number.isFinite(total) || total <= 0)) return { error: 'its collection.json has an invalid stopTotalUsd.' };
  return { kind: m.kind, v: 1, target: m.target, created: m.created, ...(total === undefined ? {} : { stopTotalUsd: total }) };
}

/**
 * Whether every note a batch carries is a hint the judge gave on an earlier attempt at the same goal in the collection,
 * as the export applied its verdicts (`reruns`, judged/reruns.jsonl): a note shapes the teacher's work, so only the
 * open judge writes one, and the operator only passes it on (retry-tasks.json). The first note that isn't, or null.
 */
export function unjudgedNote(
  tasks: readonly BatchTask[],
  runs: readonly BatchRun[],
  reruns: ReadonlyArray<{ runId: string; conversationId: string; hint: string }>
): string | null {
  for (const t of tasks) {
    if (!t.note) continue;
    const latest = latestAttempt(runs, t.id);
    const hints = reruns
      .filter((v) => latest && v.runId === latest.runId && v.conversationId === latest.conversationId)
      .map((v) => (typeof v.hint === 'string' ? v.hint.trim().slice(0, NOTE_MAX) : ''))
      .filter(Boolean);
    if (!hints.includes(t.note)) return t.id;
  }
  return null;
}
