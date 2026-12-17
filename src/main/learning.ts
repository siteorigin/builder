import { FRONTIER_LEVELS, type FrontierLevel } from '@agent/frontier-consult';
import { realpathSync, statSync } from 'node:fs';
import { appendFile, mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { redactRecording } from '@agent/types';
import type { ChatRecorder, ChatRecord } from '@agent/learning';
import { TEACHER_RUNBOOK } from '@agent/teacher-runbook';
import { isTeacherTarget, TEACHER_TARGETS, type TeacherTarget } from '@agent/teacher';
import { isWelcomeTask, isBaseReply } from '@shared/welcome-tasks';
import { readTeacherEndpoint, TEACHER_ENV, teacherHostName, type TeacherEndpoint } from '@shared/teacher-endpoints';
import { TeacherLimits } from '@shared/teacher-limits';
import { batchTeacherLimits } from './teacher-batch';
import { stableHash } from '@shared/ids';
import { localKeyProblem } from '@shared/local';
import { astraEndpoint, type AstraEndpoint } from '@shared/frontier-endpoint';

type Consultant = TeacherEndpoint | AstraEndpoint;

/**
 * Learning mode (#1566): an opt-in recorder that writes every AI chat, step by step, to JSONL files on this computer,
 * for auditing chats and building training data. docs/learning-mode.md says what it records.
 *
 * Off unless SITEORIGIN_LEARNING turns it on at launch: no setting, menu item or default does. Files go to a folder
 * outside every project (SITEORIGIN_LEARNING_DIR, or `learning` in the app's user data), so nothing reaches a project,
 * an export, a commit or the live session relay, and nothing is uploaded. An automated launch (a test run) is never
 * recorded, whatever environment it inherits, unless its own command line asks for teacher mode (#4919,
 * --learning-teacher) with a folder of its own named.
 *
 * One file per conversation, named with the time it was first recorded and the conversation's ID, so files sort by time
 * and never collide. Every later step of that conversation is appended to it, in this launch or a later one: the folder
 * is searched for the conversation's file before a new one is made. Each launch's first write to a file is a header
 * with the labels, the app's version and commit, and the time. Files are only ever appended to: never rotated,
 * truncated, overwritten or deleted.
 *
 * A folder inside any SiteOrigin Studio project is never written to: the recordings would be in that project, where an export
 * could carry them or clearing its chat history could delete them.
 *
 * A record is turned into its line as it is recorded, so a request whose items grow afterwards is kept as it was sent,
 * and the line is passed through `scrub` so no API key reaches the file. Writes run one after another off the caller's
 * path: a run never waits on them, and a file that cannot be written is logged once and the chat goes on.
 */

/** The environment variables learning mode reads at launch. */
export const LEARNING_ENV = {
  on: 'SITEORIGIN_LEARNING',
  dir: 'SITEORIGIN_LEARNING_DIR',
  labels: 'SITEORIGIN_LEARNING_LABELS'
} as const;

/**
 * The command-line switch that asks for teacher mode (#4919): `--learning-teacher=siteorigin`. A switch rather than an
 * environment variable, because a launch's command line is its launcher's own: a test run started from a shell that
 * exports the learning variables inherits them, never the switch.
 */
export const TEACHER_SWITCH = '--learning-teacher';

/**
 * The target the command line names after TEACHER_SWITCH (the last one given), '' for the bare switch, or null without
 * one. Only among the switches: what follows `--` is named as it is (a folder to open, folder-handoff.ts), never a switch.
 */
function teacherAsked(argv: readonly string[]): string | null {
  let asked: string | null = null;
  for (const a of argv) {
    if (a === '--') break;
    if (a === TEACHER_SWITCH) asked = '';
    else if (a.startsWith(`${TEACHER_SWITCH}=`)) asked = a.slice(TEACHER_SWITCH.length + 1).trim();
  }
  return asked;
}

export interface LearningConfig {
  dir: string;
  labels: Record<string, string>;
  /** What could not be read in the labels, each said as the log should say it. */
  problems: string[];
  /** Teacher mode (#4919, @agent/teacher): the student whose contract teaching runs are held to, or null. */
  teacher: TeacherTarget | null;
  /** Teacher mode: the open model that teaches (@shared/teacher-endpoints), with its key. */
  endpoint?: TeacherEndpoint;
  /** Teacher mode: a note for the teacher alone, added to its system message (TEACHER_ENV.note). */
  note?: string;
  /** Separate adviser, never used as an editor teacher or judge. */
  consultant?: Consultant;
  /** With a consultant: how much runs may ask it, as their guidance says (TEACHER_ENV.frontier, `low` or `high`). */
  frontierLevel?: FrontierLevel;
}

const ON = /^(1|true|yes|on)$/i;

/**
 * Labels as `key=value` pairs separated by commas: `experiment=sol-baseline,prompt=v3`. Spaces around each key and
 * value are dropped. A part with no `=` or no key cannot be read and is reported, as is a key given twice (the last
 * one is kept); the rest are kept either way.
 */
export function parseLearningLabels(raw: string | undefined): { labels: Record<string, string>; problems: string[] } {
  // No prototype: a key such as `__proto__` is a label like any other.
  const labels: Record<string, string> = Object.create(null);
  const problems: string[] = [];
  if (!raw?.trim()) return { labels, problems };
  for (const part of raw.split(',')) {
    if (!part.trim()) continue;
    const at = part.indexOf('=');
    const key = at < 0 ? '' : part.slice(0, at).trim();
    if (!key) {
      problems.push(`"${part.trim()}" is not a key=value pair, so it was left out.`);
      continue;
    }
    if (Object.hasOwn(labels, key)) problems.push(`"${key}" is given more than once, so its last value is kept.`);
    labels[key] = part.slice(at + 1).trim();
  }
  return { labels, problems };
}

/**
 * Learning mode's settings at launch, from the environment and the command line (`argv`): null when it is off, and
 * `refused` (why, as the log should say it) when teacher mode was asked for and cannot be had, which leaves it off
 * rather than recording chats some other way. `defaultDir` is used when no folder is named.
 *
 * An automated launch (`automated`: a test run, launch-mode.ts) is recorded only in teacher mode: a test run inherits
 * whatever environment it was started from, and SITEORIGIN_LEARNING alone is no request to record it. Teacher mode
 * (TEACHER_SWITCH on the command line, with SITEORIGIN_LEARNING on) needs a folder named for its recordings, outside
 * every project and the default folder, in any launch: they are training data, never mixed with ordinary chats.
 */
export function readLearningConfig(
  env: Record<string, string | undefined>,
  defaultDir: string,
  launch: {
    automated?: boolean;
    argv?: readonly string[];
    /** Other folders ordinary recordings go to. An isolated Windows launch may have no AppData folder to ask for. */
    ordinary?: () => readonly string[];
  } = {}
): LearningConfig | { refused: string } | null {
  const on = ON.test(env[LEARNING_ENV.on]?.trim() ?? '');
  const asked = teacherAsked(launch.argv ?? []);
  const named = env[LEARNING_ENV.dir]?.trim();
  if (asked === null) return on && !launch.automated ? ordinaryConfig(env, named ? resolve(named) : defaultDir) : null;
  const off = (why: string) => ({ refused: `${TEACHER_SWITCH}: ${why} Learning mode is off.` });
  if (!on) return off(`teacher mode records chats only with ${LEARNING_ENV.on}=1 set too.`);
  if (!isTeacherTarget(asked))
    return off(
      `${asked ? `"${asked}" is not a model teacher mode knows` : 'it names no model'}: use ${TEACHER_SWITCH}=${TEACHER_TARGETS.join(' or ')}.`
    );
  if (!named) return off(`teacher mode needs ${LEARNING_ENV.dir} to name a folder for its recordings, outside every project.`);
  const dir = resolve(named);
  const holder = projectHolding(dir);
  if (holder) return off(`${dir} is inside the project ${holder}, and teacher recordings must stay outside every project.`);
  // Only teacher mode needs the other profile. If it cannot be located, we cannot rule out recording into it.
  let folders: readonly string[];
  try {
    folders = launch.ordinary?.() ?? [];
  } catch {
    return off('the folder for ordinary recordings could not be located to check that teacher recordings stay separate.');
  }
  const ordinary = [defaultDir, ...folders].find((folder) => holds(folder, dir));
  if (ordinary)
    return off(`${dir} is the folder ordinary recordings go to, ${ordinary}, or inside it: name a folder of teacher recordings' own.`);
  // Only an open model teaches (@shared/teacher-endpoints): never the provider Settings name.
  const endpoint = readTeacherEndpoint(env, 'teacher', localKeyProblem);
  if ('refused' in endpoint) return off(`the teacher can't be reached: ${endpoint.refused}`);
  const note = env[TEACHER_ENV.note]?.trim();
  // Frontier access is the hosted model's alone (@agent/frontier-consult): the models on this computer never have it.
  let consultant: Consultant | undefined;
  const level = env[TEACHER_ENV.frontier]?.trim().toLowerCase() ?? '';
  if (level && !FRONTIER_LEVELS.includes(level as FrontierLevel))
    return off(`${TEACHER_ENV.frontier} is the frontier budget runs are recorded with: ${FRONTIER_LEVELS.join(' or ')}.`);
  if (level) {
    if (asked !== 'siteorigin')
      return off(`${TEACHER_ENV.frontier} records the hosted model with frontier access; ${asked} runs on this computer and never has it.`);
    const adviser = astraEndpoint(env.SITEORIGIN_FRONTIER_API_KEY, endpoint.key);
    if ('refused' in adviser) return off(adviser.refused);
    consultant = adviser;
  }
  return {
    ...ordinaryConfig(env, dir),
    teacher: asked,
    endpoint,
    ...(note ? { note } : {}),
    ...(consultant ? { consultant, frontierLevel: level as FrontierLevel } : {})
  };
}

/**
 * Whether `path` is `folder` or inside it (isWithin), ignoring case where the file system usually does (macOS, Windows):
 * a folder not made yet, named `Learning`, would be the same folder as `learning` once it is.
 */
function holds(folder: string, path: string): boolean {
  const fold = (p: string) => (process.platform === 'linux' ? realPath(p) : realPath(p).toLowerCase());
  const rel = relative(fold(folder), fold(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function ordinaryConfig(env: Record<string, string | undefined>, dir: string): LearningConfig {
  const { labels, problems } = parseLearningLabels(env[LEARNING_ENV.labels]);
  return { dir, labels, problems: problems.map((p) => `${LEARNING_ENV.labels}: ${p}`), teacher: null };
}

/**
 * Learning mode for this launch (readLearningConfig): its recorder, or null while it is off. `log` is told that it is
 * on, and where, or why teacher mode was refused, and each problem with the labels; the recorder reports through it
 * too. An automated launch's caller logs only into the profile it was given.
 */
export function openLearning(opts: {
  env: Record<string, string | undefined>;
  argv: readonly string[];
  automated: boolean;
  defaultDir: string;
  /** readLearningConfig's `ordinary`. */
  ordinary?: () => readonly string[];
  app: LearningRecorderOptions['app'];
  log: (level: 'start' | 'warn', message: string) => void;
  /**
   * Told why teacher mode was asked for and refused: the launch then sends no chat anywhere, rather than to the model
   * Settings name, which would leave an AI driving it unaware that nothing is recorded.
   */
  refused?: (why: string) => void;
}): LearningRecorder | null {
  const config = readLearningConfig(opts.env, opts.defaultDir, { automated: opts.automated, argv: opts.argv, ordinary: opts.ordinary });
  if (!config) return null;
  if ('refused' in config) {
    opts.log('warn', config.refused);
    opts.refused?.(config.refused);
    return null;
  }
  const recorder = new LearningRecorder({
    dir: config.dir,
    labels: config.labels,
    teacher: config.teacher,
    automated: opts.automated,
    ...(opts.automated && config.teacher && config.labels['teacher-batch'] ? { batch: config.labels['teacher-batch'] } : {}),
    ...(config.endpoint ? { teacherEndpoint: config.endpoint } : {}),
    ...(config.note ? { teacherNote: config.note } : {}),
    ...(config.consultant && config.frontierLevel
      ? { teacherConsultant: config.consultant, teacherFrontierLevel: config.frontierLevel }
      : {}),
    app: opts.app,
    warn: (m) => opts.log('warn', m)
  });
  const labels = Object.entries(config.labels).map(([k, v]) => `${k}=${v}`);
  const teaching =
    config.teacher && config.endpoint
      ? `, in teacher mode: every chat goes to ${config.endpoint.model} on ${teacherHostName(config.endpoint.host)}, held to the ${config.teacher} model's tools and limits${config.consultant ? `, with ${config.frontierLevel} frontier access answered by ${config.consultant.model} on ${config.consultant.host === 'openai' ? 'OpenAI' : teacherHostName(config.consultant.host)}` : ''}${config.note ? ', with a note for the teacher' : ''}`
      : '';
  opts.log(
    'start',
    `Learning mode is on: every AI chat is recorded to ${config.dir}${teaching}${labels.length ? `, labeled ${labels.join(', ')}` : ''}.`
  );
  for (const problem of config.problems) opts.log('warn', problem);
  return recorder;
}

export interface LearningRecorderOptions {
  automated?: boolean;
  dir: string;
  labels: Record<string, string>;
  /** Teacher mode (#4919): the student teaching runs are held to the contract of, named in each file's header. */
  teacher?: TeacherTarget | null;
  /** Teacher mode: the open model that teaches, named (never its key) in each file's header. */
  teacherEndpoint?: TeacherEndpoint;
  /** An automated teacher launch can share a host stop with other sessions of this batch. */
  batch?: string;
  /** Teacher mode: a note for the teacher alone (TEACHER_ENV.note). */
  teacherNote?: string;
  /** Teacher mode with frontier access: the adviser, named (never its key) in each header. */
  teacherConsultant?: Consultant;
  /** With teacherConsultant: how much runs may ask it. */
  teacherFrontierLevel?: FrontierLevel;
  app: { name: string; version: string; commit: string | null };
  /** Where a file that cannot be written is reported, once. */
  warn: (message: string) => void;
  now?: () => Date;
}

/** A conversation's ID as it can stand in a file name: an ID with other characters is told apart by its hash. */
export function fileKey(conversationId: string): string {
  const safe = conversationId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'conversation';
  return safe === conversationId ? safe : `${safe}-${stableHash(conversationId)}`;
}

/** `2026-11-28T10:15:30.123Z` as `20261128T101530123Z`, which sorts as the time does and is a valid file name everywhere. */
const fileStamp = (d: Date) => d.toISOString().replace(/[-:.]/g, '');

/**
 * The file at the root of every SiteOrigin Studio project (main/project/documents.ts MANIFEST_FILE): a folder with one in it or
 * above it is in a project.
 */
export const PROJECT_MARKER = 'siteorigin.project.json';

/** A path as the file system resolves it (symbolic links followed), as far as it exists: the rest as written. */
function realPath(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync.native(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(realPath(parent), basename(abs));
  }
}

/** The project folder that holds `path` (it, or a folder above it, is a SiteOrigin Studio project), or null when none does. */
export function projectHolding(path: string): string | null {
  for (let at = realPath(path); ;) {
    try {
      if (statSync(join(at, PROJECT_MARKER)).isFile()) return at;
    } catch {
      // Not a project here.
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/** Whether `path` is `folder` or inside it, symbolic links followed. */
export function isWithin(path: string, folder: string): boolean {
  const rel = relative(realPath(folder), realPath(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A folder learning mode will not write to, said as the log says it. */
class RefusedFolder extends Error {}

export class LearningRecorder implements ChatRecorder {
  /** The file each conversation is written to in this launch, once its header is written. */
  private files = new Map<string, string>();
  /** The conversation each run recorded in this launch belongs to, for an undo that names only the run. */
  private runs = new Map<string, string>();
  /** Conversations of a project that holds the folder, whatever it is marked with: never recorded. */
  private refused = new Set<string>();
  /** What was last recorded of each run's changes (undone or redone), so the same change is never recorded twice. */
  private standing = new Map<string, string>();
  /** Files whose last write failed, which may end part way through a line: the next write starts a line of its own. */
  private torn = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  /** What has been reported (the folder, or one file): each is reported once. */
  private warned = new Set<string>();
  private readonly now: () => Date;

  readonly teacherLimits: TeacherLimits;
  constructor(private readonly opts: LearningRecorderOptions) {
    this.teacherLimits = opts.teacher && opts.batch ? batchTeacherLimits(opts.dir, opts.batch) : new TeacherLimits();
    this.now = opts.now ?? (() => new Date());
  }

  get dir() {
    return this.opts.dir;
  }

  get teacher(): TeacherTarget | null {
    return this.opts.teacher ?? null;
  }

  /** The open model that teaches, with its key: for the main process to send to, never to be recorded whole. */
  get teacherEndpoint(): TeacherEndpoint | null {
    return this.opts.teacher ? (this.opts.teacherEndpoint ?? null) : null;
  }

  /** Only a driver's isolated Welcome fixture can teach discovery. A regular launch can contain the author's recent projects. */
  get teachesWelcome(): boolean {
    return (
      !!this.opts.automated &&
      this.opts.labels.fixture === 'welcome' &&
      isWelcomeTask(this.opts.labels.situation) &&
      this.teacher === 'siteorigin' &&
      !this.frontierLevel &&
      !this.opts.teacherFrontierLevel
    );
  }

  /** Labels can select the built-in guide. No label text becomes part of a prompt. */
  get teacherRunbook(): boolean {
    return !!this.opts.automated && this.teacher === 'siteorigin' && this.opts.labels.runbook === TEACHER_RUNBOOK;
  }

  get teacherNote(): string | null {
    return this.opts.teacher ? (this.opts.teacherNote ?? null) : null;
  }

  /** The adviser, with its key: for the main process to send to, never to be recorded whole. */
  get teacherConsultant(): Consultant | null {
    return this.opts.teacher ? (this.opts.teacherConsultant ?? null) : null;
  }

  /** Teacher mode records runs with frontier access at this level (@agent/frontier-consult), or null without. */
  get frontierLevel(): FrontierLevel | null {
    return this.teacherConsultant ? (this.opts.teacherFrontierLevel ?? null) : null;
  }

  /** Records written or being written: none means nothing would be lost by quitting now. */
  get busy() {
    return this.pending > 0;
  }

  record(conversationId: string, record: ChatRecord): void {
    try {
      if (!conversationId || this.refused.has(conversationId)) return;
      // The chat's own project, as the run names it: refused even while it lacks the file that marks it a project.
      if (typeof record.project === 'string' && isWithin(this.opts.dir, record.project)) {
        this.refused.add(conversationId);
        this.fail(
          new RefusedFolder(
            `Learning mode does not write to ${this.opts.dir}: it is inside the project ${record.project}, and its recordings must stay outside every project. Chats go on unrecorded.`
          ),
          this.opts.dir
        );
        return;
      }
      if (typeof record.runId === 'string') this.runs.set(record.runId, conversationId);
      const time = this.now();
      // Keep the review category out of the user message and model input.
      const task = this.opts.labels.situation;
      const base =
        this.opts.automated &&
        this.opts.labels.fixture !== 'welcome' &&
        this.teacher === 'siteorigin' &&
        !this.frontierLevel &&
        isBaseReply(task);
      const entry = record.type === 'user' && (this.teachesWelcome || base) ? { ...record, trainingTask: task } : record;
      const line = this.line(conversationId, entry, time);
      this.enqueue(() => this.write(conversationId, line, time));
    } catch (e) {
      // Recording never reaches the chat.
      this.fail(e, this.opts.dir);
    }
  }

  /**
   * Keep one step of the conversation run `runId` was in, such as an undo of its changes from History: found among the
   * runs recorded in this launch, or else in the folder's files. A run in no file is not recorded. It keeps its place
   * among the steps recorded after it, however long the search takes.
   */
  recordRun(runId: string, record: ChatRecord): void {
    try {
      // An undo or redo already recorded (two History changes that both saw it) is recorded once.
      if (record.type === 'undo' || record.type === 'redo') {
        if (this.standing.get(runId) === record.type) return;
        this.standing.set(runId, record.type);
      }
      const known = this.runs.get(runId);
      if (known) return this.record(known, { ...record, runId });
      const time = this.now();
      this.enqueue(async () => {
        const conversationId = this.runs.get(runId) ?? (await this.findRun(runId));
        if (!conversationId) return;
        this.runs.set(runId, conversationId);
        await this.write(conversationId, this.line(conversationId, { ...record, runId }, time), time);
      });
    } catch (e) {
      this.fail(e, this.opts.dir);
    }
  }

  /** Settles once everything recorded so far is written (or has failed to be). */
  async flush(): Promise<void> {
    // Work in the queue can add more, which is waited for too.
    for (let tail = this.queue; ; tail = this.queue) {
      await tail;
      if (tail === this.queue) return;
    }
  }

  /** A record's line, taken now: what it holds may change once the caller goes on. No API key survives it. */
  private line(conversationId: string, record: ChatRecord, time: Date): string {
    let line: string;
    try {
      line = JSON.stringify({ ...record, conversationId, time: time.toISOString() });
    } catch (e) {
      line = JSON.stringify({
        type: 'unrecordable',
        step: record.type,
        error: String((e as Error)?.message ?? e),
        conversationId,
        time: time.toISOString()
      });
    }
    return this.scrub(line);
  }

  /** `text` with every API key taken out: those that look like one, and the teacher's and adviser's own, whatever their shape. */
  private scrub(text: string): string {
    // Match each configured secret even if it is embedded in a perfectly ordinary-looking route.
    let out = text;
    for (const key of [this.opts.teacherEndpoint?.key, this.opts.teacherConsultant?.key])
      if (key && key.length >= 8) out = out.split(key).join('[REDACTED]');
    return redactRecording(out);
  }

  private enqueue(work: () => Promise<void>) {
    this.pending++;
    this.queue = this.queue
      .then(work)
      .catch((e) => this.fail(e, (e as { learningFile?: string })?.learningFile ?? this.opts.dir))
      .finally(() => this.pending--);
  }

  /** The conversation of the file that names run `runId`, read from that file's own records. */
  private async findRun(runId: string): Promise<string | null> {
    const needle = `"runId":${JSON.stringify(runId)}`;
    const names = (await readdir(this.opts.dir, { withFileTypes: true }).catch(() => []))
      .filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const name of names) {
      const text = await readFile(join(this.opts.dir, name), 'utf8').catch(() => '');
      for (const line of text.split('\n')) {
        if (!line.includes(needle)) continue;
        try {
          // The run's own record, not a label or a message that happens to name it.
          const r = JSON.parse(line) as { runId?: unknown; conversationId?: unknown };
          if (r.runId === runId && typeof r.conversationId === 'string' && r.conversationId) return r.conversationId;
        } catch {
          // A line that cannot be read names nothing.
        }
      }
    }
    return null;
  }

  private async write(conversationId: string, line: string, time: Date) {
    const file = this.files.get(conversationId) ?? (await this.open(conversationId, time));
    await this.append(file, line);
  }

  /** Add one line to `file`, on a line of its own even when the last write to it failed part way. */
  private async append(file: string, line: string) {
    try {
      const after = this.torn.has(file) && !(await endsWithNewline(file).catch(() => true));
      await appendFile(file, `${after ? '\n' : ''}${line}\n`, { encoding: 'utf8', flag: 'a', mode: 0o600 });
      this.torn.delete(file);
    } catch (e) {
      this.torn.add(file);
      throw Object.assign(e as Error, { learningFile: file });
    }
  }

  /** The conversation's file, found or made, with this launch's header written to it. */
  private async open(conversationId: string, time: Date): Promise<string> {
    const { dir } = this.opts;
    // Looked for as each conversation's file is opened, so a folder that has come to be in a project since is refused.
    const holder = projectHolding(dir);
    if (holder)
      throw new RefusedFolder(
        `Learning mode does not write to ${dir}: it is inside the project ${holder}, and its recordings must stay outside every project. Chats go on unrecorded.`
      );
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const suffix = `-${fileKey(conversationId)}.jsonl`;
    // Only a file of the folder's own: never one a link points to elsewhere.
    const existing = (await readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isFile() && d.name.endsWith(suffix))
      .map((d) => d.name)
      .sort()[0];
    const file = join(dir, existing ?? `${fileStamp(time)}${suffix}`);
    try {
      // A new file is made only when none is there: `wx` never replaces one.
      if (!existing)
        await writeFile(file, '', { flag: 'wx', mode: 0o600 }).catch((e: NodeJS.ErrnoException) =>
          e.code === 'EEXIST' ? undefined : Promise.reject(e)
        );
      // One an earlier launch may have left part way through a line is looked at before it is added to.
      else this.torn.add(file);
      const { name, version, commit } = this.opts.app;
      const header = {
        type: 'header',
        conversationId,
        time: time.toISOString(),
        continued: !!existing,
        labels: this.opts.labels,
        ...(this.opts.teacher ? { teacher: this.opts.teacher } : {}),
        ...(this.opts.teacher && this.opts.teacherEndpoint
          ? { teacherEndpoint: { host: this.opts.teacherEndpoint.host, model: this.opts.teacherEndpoint.model } }
          : {}),
        ...(this.opts.teacher && this.opts.teacherNote ? { teacherNoted: true } : {}),
        // Whether the launch records runs with frontier access, and the adviser that answers consultations.
        ...(this.opts.teacher
          ? {
              frontierAccess: !!this.frontierLevel,
              frontierLevel: this.frontierLevel,
              ...(this.opts.teacherConsultant?.host === 'openai'
                ? { frontierModel: { host: 'openai', model: this.opts.teacherConsultant.model } }
                : this.opts.teacherConsultant
                  ? { frontierStandIn: { host: this.opts.teacherConsultant.host, model: this.opts.teacherConsultant.model } }
                  : {})
            }
          : {}),
        app: { name, version, commit }
      };
      await this.append(file, this.scrub(JSON.stringify(header)));
    } catch (e) {
      throw Object.assign(e as Error, { learningFile: file });
    }
    this.files.set(conversationId, file);
    return file;
  }

  private fail(e: unknown, key: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.report(
      e instanceof RefusedFolder
        ? e.message
        : `Learning mode could not write to ${key}: ${(e as Error)?.message ?? e}. Chats go on unrecorded where it cannot write.`
    );
  }

  private report(message: string) {
    try {
      this.opts.warn(message);
    } catch {
      // Reporting is best effort.
    }
  }
}

/** One History step as learning mode compares them (ProjectSession.historyInfo's entries). */
export interface HistoryStep {
  id: string;
  applied: boolean;
  /** The AI run whose changes the step is. */
  runId?: string;
  /** The AI run whose changes the step takes back on their own (a reviewed undo of one turn). */
  revertsRunId?: string;
}

/**
 * The AI runs whose changes a change of History took back or brought back, in the order History crossed their steps:
 * back from the newest, forward from the oldest. Crossing a run's own step undoes or redoes it; crossing a step that
 * took it back on its own does the opposite. A new step counts only when it is a reviewed undo, just made: a run's own
 * new step is a request that ended meanwhile, not a redo.
 */
export function historyChanges(before: HistoryStep[], after: HistoryStep[]): Array<{ type: 'undo' | 'redo'; runId: string }> {
  const was = new Map(before.map((s) => [s.id, s.applied]));
  const crossed = after.filter((s) => (was.has(s.id) ? was.get(s.id) !== s.applied : s.applied && !!s.revertsRunId));
  const back = crossed.some((s) => !s.applied);
  const out: Array<{ type: 'undo' | 'redo'; runId: string }> = [];
  for (const s of back ? crossed.reverse() : crossed) {
    if (s.runId) out.push({ type: s.applied ? 'redo' : 'undo', runId: s.runId });
    if (s.revertsRunId) out.push({ type: s.applied ? 'undo' : 'redo', runId: s.revertsRunId });
  }
  return out;
}

/** Whether a file is empty or ends a line: one that does not was cut off part way through its last line. */
async function endsWithNewline(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (!size) return true;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } finally {
    await handle.close();
  }
}
