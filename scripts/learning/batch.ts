/**
 * A batch of teacher runs (docs/learning-mode.md, "Recording a batch"): the task file an operator writes, checked, and
 * the plan it makes, which names the open model each task is taught by before anything is sent.
 *
 * A task is one author request in a fresh session on a fixture: the mode that picks its teacher (`fast` for mechanical
 * work, `strong` for the rest), whether the hosted student is recorded with frontier access, and the answers the author
 * gives, in order, when the run asks. The plan holds no key.
 */
import { FRONTIER_LEVELS, type FrontierLevel } from '@agent/frontier-consult';
import type { RerunRequest } from '@agent/learning-export';
import { TEACHER_TARGETS, isTeacherTarget, type TeacherTarget } from '@shared/ai-students';
import {
  JUDGE_ENV,
  TEACHER_ENV,
  TEACHER_HOSTS,
  TEACHER_MODES,
  readConsultEndpoint,
  readTeacherEndpoint,
  type TeacherEndpointId,
  type TeacherMode
} from '@shared/teacher-endpoints';

/** The fixtures a session can start on (tests/driver/session.ts FIXTURES). */
export const BATCH_FIXTURES = ['business-v1'] as const;
export type BatchFixture = (typeof BATCH_FIXTURES)[number];

export interface BatchTask {
  /** Names the task in the plan, the recordings' labels and the results: letters, digits, `-` and `_`. */
  id: string;
  text: string;
  mode: TeacherMode;
  target: TeacherTarget;
  fixture: BatchFixture;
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

export interface PlannedTask extends BatchTask {
  teacher: TeacherEndpointId;
}

export interface BatchPlan {
  tasks: PlannedTask[];
  judge: TeacherEndpointId;
  /** The open model standing in for the frontier model, when any task has frontier access. */
  frontierStandIn: TeacherEndpointId | null;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TEXT_MAX = 8000;
const NOTE_MAX = 2000;
const ANSWERS_MAX = 8;
const TASKS_MAX = 200;

const KEYS = new Set(['id', 'text', 'mode', 'target', 'fixture', 'ask', 'frontier', 'answers', 'note', 'situation']);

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
    const answers = t.answers ?? [];
    if (
      !Array.isArray(answers) ||
      answers.length > ANSWERS_MAX ||
      answers.some((a) => typeof a !== 'string' || !a.trim() || a.length > TEXT_MAX)
    )
      return { error: `${named}'s answers are up to ${ANSWERS_MAX} non-empty strings.` };
    if (t.note !== undefined && (typeof t.note !== 'string' || t.note.length > NOTE_MAX))
      return { error: `${named}'s note is a string of at most ${NOTE_MAX} characters.` };
    const note = typeof t.note === 'string' && t.note.trim() ? t.note.trim() : undefined;
    if (t.situation !== undefined && (typeof t.situation !== 'string' || !ID.test(t.situation)))
      return { error: `${named}'s situation is a name of letters, digits, - and _.` };
    tasks.push({
      id: t.id,
      // As the composer sends it: a run is found by the request it started with.
      text: t.text.trim(),
      mode: t.mode as TeacherMode,
      target,
      fixture: fixture as BatchFixture,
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
 * Each task's teacher, the judge and the frontier stand-in, as a launch would read them from `env`: with `live`, each
 * must have its key too. Refuses a shared SITEORIGIN_TEACHER_API_KEY for teachers on more than one host, which would
 * send one host's key to the other.
 */
export function planBatch(tasks: readonly BatchTask[], env: Env, keyProblem: KeyProblem, live: boolean): BatchPlan | { error: string } {
  // The batch chooses each mode: one set in the shell would teach every task in it. A plan alone needs no key.
  const base: Env = { ...env, [TEACHER_ENV.mode]: undefined };
  // A host or model named in the shell would teach every task whatever its mode, so a retry in `strong` could run the
  // same model again under another name.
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
  let frontierStandIn: TeacherEndpointId | null = null;
  if (planned.some((t) => t.frontier)) {
    const c = readConsultEndpoint(keyed(env, 'FIREWORKS_API_KEY'), check);
    if ('refused' in c) return { error: `Frontier access: ${c.refused}` };
    frontierStandIn = { host: c.host, model: c.model };
  }
  return { tasks: planned, judge: { host: judge.host, model: judge.model }, frontierStandIn };
}

export interface BatchRun {
  task: string;
  /** Which attempt at the goal this is in its collection, from 1. */
  attempt?: number;
  mode?: TeacherMode;
  teacher?: TeacherEndpointId;
  frontier?: FrontierLevel | null;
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
  /** How many questions it sent to the frontier model's stand-in. */
  consulted?: number;
  /** Whether the export took the run as a trajectory at all: one with a failed call, an undone change or a broken record never is. */
  exported?: boolean;
  /** The judge's verdict on it, once judged: `keep`, `rerun` or `drop`, its hint and the issues it found. */
  verdict?: { final: string; hint: string; issues: unknown };
  /** Whether it is in the collection's training data (judged/): the export's word, not the verdict's alone. */
  kept?: boolean;
}

/** The most attempts at one goal a collection makes: past it the goal is reported, not retried. */
export const MAX_ATTEMPTS = 3;

/**
 * The goals the judge would have taught again, each with its hint as the teacher's note: a task file for the next
 * attempt. Only a goal whose latest attempt the judge sent back is retried, with that attempt's hint, and none that has
 * had MAX_ATTEMPTS already; a goal kept, dropped or not judged on its latest attempt is not. A rerun that matches no
 * goal, or none exactly, is an error: the judge never writes a task.
 */
export function retryTasks(tasks: readonly BatchTask[], runs: readonly BatchRun[], reruns: readonly RerunRequest[]): BatchTask[] {
  for (const r of reruns) {
    const run = runs.find((x) => x.runId === r.runId && x.conversationId === r.conversationId);
    const task = tasks.find((t) => t.id === run?.task);
    if (!task || task.text.trim() !== r.request.trim()) throw new Error(`A rerun of ${r.runId} matches no task of this batch.`);
  }
  const out: BatchTask[] = [];
  for (const task of tasks) {
    const attempts = runs
      .map((run, i) => ({ run, n: run.attempt ?? i + 1 }))
      .filter((a) => a.run.task === task.id)
      .sort((a, b) => a.n - b.n);
    const latest = attempts.at(-1)?.run;
    if (!latest || attempts.length >= MAX_ATTEMPTS) continue;
    const rerun = reruns.find((r) => r.runId === latest.runId && r.conversationId === latest.conversationId);
    if (!rerun) continue;
    // The task as its file has it: a plan's teacher is no field of a task.
    const { id, text, mode, target, fixture, ask, frontier, answers, situation } = task;
    // An empty hint keeps the judge's last one.
    const note = rerun.hint.trim().slice(0, NOTE_MAX) || task.note;
    out.push({ id, text, mode, target, fixture, ask, frontier, answers, ...(note ? { note } : {}), ...(situation ? { situation } : {}) });
  }
  return out;
}

/** What marks a folder as a collection learning:batch made, and the one target its export holds. */
export interface CollectionManifest {
  kind: 'teacher-collection';
  v: 1;
  target: TeacherTarget;
  created: string;
}

/** A collection's collection.json, checked, or why the folder is not one. */
export function readCollectionManifest(json: unknown): CollectionManifest | { error: string } {
  const m = json as Partial<CollectionManifest> | null;
  if (!m || m.kind !== 'teacher-collection' || m.v !== 1 || typeof m.created !== 'string' || !isTeacherTarget(m.target))
    return { error: 'its collection.json is not one learning:batch wrote.' };
  return { kind: m.kind, v: 1, target: m.target, created: m.created };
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
    const hints = reruns
      .filter((v) => runs.some((r) => r.task === t.id && r.runId === v.runId && r.conversationId === v.conversationId))
      .map((v) => (typeof v.hint === 'string' ? v.hint.trim().slice(0, NOTE_MAX) : ''))
      .filter(Boolean);
    if (!hints.includes(t.note)) return t.id;
  }
  return null;
}
