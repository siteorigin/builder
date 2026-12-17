/**
 * Offline validation and export of teacher-mode recordings (#4922): learning mode's JSONL files (#1566, #4919,
 * docs/learning-mode.md) read back and turned into fine-tuning examples for a chosen SiteOrigin Studio student's native
 * tool calling (student-wire.ts, chat messages with function tools).
 *
 * One example per teacher request the model answered well: the student's system message and tools recorded beside the
 * request (`student.system`, `student.tools`, #5498), the request's own items exactly as recorded, and the reply as the
 * final assistant message. Everything the recording shows about how that reply went is weighed before it is kept: its
 * tool calls against the tools the student was offered, their results (a source patch that compiled with errors, a refused call),
 * how the run ended, whether it was handed off and rolled back, and whether its changes were later undone.
 *
 * Nothing here reads or writes a file: the caller hands in each file's text (scripts/learning/export.ts), so the
 * recordings are never touched and the same files can be exported again as prompts or formats change.
 */
import { trainingTaskFor, type TrainingTask } from '@shared/welcome-tasks';
import { ASTRA } from '@shared/frontier-endpoint';
import { CONSULT_SYSTEM, FRONTIER_LEVELS, MAX_CONSULTS, frontierLevelOf, type FrontierLevel } from './frontier-consult';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { canonicalJson } from '@catalogue/starter-mark';
import { serializeResult } from './result';
import { recordedEditorContext } from './editor-message';
import { InvalidStudentCall, wireMessages, wireTools, type WireMessage, type WireTool } from './student-wire';
import { REVIEW_NOTE_PREFIX, TEACHER_RECORD_VERSION, toolsDigest, studentModel, type TeacherTarget } from './teacher';
import { isApprovedEndpoint, teacherModeOf, type TeacherEndpointId, type TeacherMode } from '@shared/teacher-endpoints';
import { codedChecks, combineVerdict, latestVerdict, runRequest, type VerdictRecord } from './learning-judge';
import { briefIn } from './brief';
import {
  ASK_LOCATE_NUDGE,
  ASK_REPEAT_NUDGE,
  REBUILD_NUDGE,
  STEERED_NUDGE,
  UNAPPLIED_EDIT_CHECK,
  UNAPPLIED_EDIT_NUDGE
} from './orchestrator-prompts';
import { GROUP_IMPLIES, groupTools, offeredGroups, TOOL_GROUPS, type ToolGroup } from './tool-groups';
import { offeredOperationTypes } from './tool-disclosure';
import type { ToolRouterInput } from './tool-router';
import { decodeToolArgs } from './tools';
import type { CanonicalItem, ToolCall, ToolDefinition } from './types';

/** The version of an exported example's `meta` and of the report: raised whenever their fields, or what they mean, change. */
export const LEARNING_EXPORT_VERSION = 6;

/** One recording: its path (for the report only) and its text. */
export interface LearningInput {
  file: string;
  /** The file's text, or its lines (a recording can be more than one string holds). */
  jsonl: string | readonly string[];
}

/**
 * Why a request was left out, or why its run was. A request may have several; each is counted once for it.
 *
 * - `unreadable_line`, `unreadable_record`: a line that is not JSON, or not a record the exporter knows.
 * - `unsupported_teacher_record`: a teacher block of another version or target, or no student system message or tools.
 * - `tools_digest_mismatch`: the request's tools are not the ones its teacher block's digest names, the student's are
 *   not the ones the student block's digest names, or the two lists do not name the same tools in the same order.
 * - `image_dependent`: the request showed pictures, whose bytes were never recorded (or it was refused for them).
 * - `model_error`, `incomplete_reply`: the model answered with an error, or the stream ended without an answer.
 * - `truncated_reply`, `refused_reply`, `unfinished_reply`, `empty_reply`: a reply cut off at its output cap, refused,
 *   ended for another reason, or with neither text nor tool calls.
 * - `invalid_tool_call`: a call to a tool the student was not offered, with arguments that are not a JSON object or
 *   that its schema refuses, or with an ID used twice in the reply.
 * - `missing_tool_result`: a call with no recorded result.
 * - `tool_error`: a call the app refused or that failed.
 * - `nudged_reply`: the app sent the reply back with a message of its own (it claimed a change it never made, stopped
 *   with work left, missed alt text and so on), so the run did not take it as it was.
 * - `replaced_reply`: the run's last answer, given after a message from the app, is not the answer the run kept (an
 *   Ask answer that found no places to link gives way to the one before it).
 * - `compile_error`: a source patch applied, but components did not all build afterwards: any error counts, since the
 *   recording does not say which were there before the run.
 * - `compile_unverified`: a source patch's result was cut short, so whether it built cannot be read.
 * - `missing_outcome`, `conflicting_outcome`: the run has no recorded end, or more than one disagreeing.
 * - `unsuccessful_outcome`: the run ended `partial`, `failed`, `cancelled`, `conflicted` and so on.
 * - `incomplete_run`: the run ended with requested work still missing.
 * - `stopped`: the author stopped the run.
 * - `unapplied_edit`: the run ended saying it changed the site when no change was made.
 * - `undone`: the run's changes were undone, and not redone after.
 * - `rolled_back`: what the run did was taken back: it was handed to another model (`escalate`), its edits landed but
 *   its end lists no changes (the author kept a file it had removed the uses of), or a source draft it made was reverted.
 * - `unresolved_compile_error`: the run's last source patch left components that do not build, and its end does not
 *   say the build passed.
 * - `ambiguous_run`: the run's records are in more than one file.
 * - `private_guidance`: a private teacher instruction was echoed into the student context or an assistant response.
 * - `frontier_copy`: an editor target reproduced a passage of the adviser's answer. Keep it only as context.
 * - `unapproved_teacher`: a request of the run went to a model that may not teach (@shared/teacher-endpoints), or the
 *   run's requests went to more than one.
 */
export type RejectReason =
  | 'private_guidance'
  | 'frontier_copy'
  | 'unreadable_line'
  | 'unreadable_record'
  | 'unsupported_teacher_record'
  | 'tools_digest_mismatch'
  | 'image_dependent'
  | 'model_error'
  | 'incomplete_reply'
  | 'truncated_reply'
  | 'refused_reply'
  | 'unfinished_reply'
  | 'empty_reply'
  | 'invalid_tool_call'
  | 'missing_tool_result'
  | 'tool_error'
  | 'nudged_reply'
  | 'replaced_reply'
  | 'compile_error'
  | 'compile_unverified'
  | 'missing_outcome'
  | 'conflicting_outcome'
  | 'unsuccessful_outcome'
  | 'incomplete_run'
  | 'stopped'
  | 'unapplied_edit'
  | 'undone'
  | 'rolled_back'
  | 'unresolved_compile_error'
  | 'ambiguous_run'
  | 'unapproved_teacher';

/**
 * Why a kept example is not a first-pass clean one, so a training pipeline can include, weight or exclude it:
 * - `retry`: the request was sent again after a provider error (`attempt` > 0).
 * - `resend`: the provider adapter sent the request again, changed (a fallback, a smaller output budget).
 * - `step_repeated`: the run asked for the same step again (its request was too long the first time).
 * - `after_tool_error`: the conversation it answers holds a tool call that failed.
 * - `after_compile_error`: the conversation it answers holds a source patch that did not build.
 * - `app_nudge`: since the run's own message, the conversation it answers holds a message the app added to send the
 *   model back (a check that found something, a reminder of work left), not one the author wrote or sent into the run.
 */
export type RepairReason = 'retry' | 'resend' | 'step_repeated' | 'after_tool_error' | 'after_compile_error' | 'app_nudge';

/**
 * Why a run gave no router example or trajectory (#5500), though its steps may still have been exported one by one:
 * - `unclean_run`: the run, or one of its teacher requests, failed the checks above. A provider error the run retried,
 *   which left no reply in the conversation, is the one rejected request a clean run may have.
 * - `steered`: the author sent the run more words while it worked, which the router's input (the first message) lacks.
 * - `no_run_message`: the first request does not hold the run's own message as the app wraps it.
 * - `unlabelled_call`: a tool the run used came from neither the first request's tools nor a group its first menu
 *   offered (a scope the author approved, say), so no pre-turn choice could have provided it.
 * - `history_changed`: a later request does not carry the earlier ones' replies and results as they were (the app
 *   folded the history, or a reply changed), so the steps are no one conversation.
 * - `unreadable_run`: the run datasets could not be made from records the steps' checks passed.
 * - `welcome` (router only): discovery has a fixed set of tools and never uses the editor's tool groups.
 * - `masked_turns` (router examples only): a step of the run made a call that failed, which its trajectory keeps with
 *   no weight; the run's tools are not all a router's choice to label.
 */
export type DatasetSkipReason =
  'unclean_run' | 'steered' | 'no_run_message' | 'unlabelled_call' | 'history_changed' | 'unreadable_run' | 'masked_turns' | 'welcome';

/** Something the exporter found: where, and what. */
export interface ExportFinding {
  code: RejectReason | DatasetSkipReason;
  /** `line`: one line of a file; `run`: everything a run asked; `request`: one request and its reply. */
  scope: 'line' | 'run' | 'request';
  file: string;
  /** The line it was found on, from 1. */
  line: number;
  conversationId?: string;
  runId?: string;
  requestIndex?: number;
  callId?: string;
  message: string;
}

export interface StudentExampleMeta {
  v: typeof LEARNING_EXPORT_VERSION;
  source: { file: string; requestLine: number; responseLine: number };
  conversationId: string;
  runId: string;
  requestIndex: number;
  step: number | null;
  attempt: number;
  guest?: string;
  /** The only message with training weight. All earlier messages, including earlier assistant turns, are input. */
  targetMessageIndex: number;
  /** The teacher that answered. */
  provider: string;
  model: string;
  /** The model the example trains, and the teacher block it was recorded with. */
  studentModel: string;
  target: TeacherTarget;
  toolMode: string;
  trainingTask?: TrainingTask;
  focused: boolean;
  /** The student had consult_frontier, a frontier model to ask (@agent/frontier-consult): training conditions on it. */
  frontierAccess: boolean;
  /** How much it was told it may ask, or null without access. */
  frontierLevel: FrontierLevel | null;
  groups: string[];
  /** toolsDigest of the student's tools, which the example offers. */
  toolsDigest: string;
  /** toolsDigest of the tools the teacher was sent. */
  teacherToolsDigest: string;
  /** Where the request's open groups came from, and the groups request_tools offered on the run's first request. */
  wordsOpenedGroups: string[];
  branchGroups: string[];
  viewGroups: string[];
  requestedGroups: string[];
  initialMenu: string[];
  /** How the run ended (`completed` or `no-changes`). */
  outcome: string;
  stopReason: string;
  /** Not a first-pass clean turn: `repairReasons` says why. */
  repaired: boolean;
  repairReasons: RepairReason[];
}

/** The chosen student's chat template input, including the reply to train and the tools offered. */
export interface StudentExample {
  messages: WireMessage[];
  tools: WireTool[];
  meta: StudentExampleMeta;
}

/**
 * One clean run as a pre-turn tool-router example (#5500): what the student saw before its first step, and the tools
 * the run went on to use, for a small model that opens the right tool groups up front instead of the run asking.
 */
export interface RouterExample {
  /** What the router is asked with, as the orchestrator asks it (tool-router.ts). */
  input: ToolRouterInput;
  labels: {
    /** Every tool the run called that succeeded, sorted, request_tools aside. */
    toolsUsed: string[];
    /**
     * The fewest groups of the first menu that would have provided them: a call that fits a tool the first request
     * already had, as it had it, needs none. In menu order.
     */
    groupsNeeded: string[];
    /**
     * False when some call only ever had its tool with more than one group open that brings it: the recording shows
     * those groups together were enough, not which of them was, so fewer may have done. False too when so many groups
     * could help that a quicker cover was taken than the search for the fewest (fewestGroups).
     */
    groupsNeededMinimal: boolean;
    /** The groups the run's request_tools calls opened, whether it used them or not. Sorted. */
    groupsOpened: string[];
  };
  meta: {
    v: typeof LEARNING_EXPORT_VERSION;
    source: { file: string; requestLine: number };
    conversationId: string;
    runId: string;
    studentModel: string;
    /** The run had a frontier model to ask (@agent/frontier-consult), and how much it was told it may. */
    frontierAccess: boolean;
    frontierLevel: FrontierLevel | null;
    /** toolsDigest of the first request's student tools. */
    toolsDigest: string;
    outcome: string;
    /** The run's kept steps, and whether any of them is not first-pass clean. */
    steps: number;
    repaired: boolean;
  };
}

/** One kept step of a trajectory: the reply it trains, and the prompt that step was sent. */
export interface TrajectoryTurn {
  /** The index in `messages` of the assistant message this step replied with. */
  messageIndex: number;
  requestIndex: number;
  step: number | null;
  attempt: number;
  /** The step's student system message and tools, as indexes into the trajectory's `systems` and `toolSets`. */
  system: number;
  tools: number;
  toolsDigest: string;
  /**
   * Earlier messages this step was sent in other words than `messages` holds (the app rewrote its editor context or
   * shortened an old result): with these in place, `messages` up to `messageIndex` is exactly what the step was sent.
   */
  overrides: Array<{ index: number; message: WireMessage }>;
  repaired: boolean;
  repairReasons: RepairReason[];
  /** A successful tool in this step actually changed the site. Task-list bookkeeping does not count. */
  changedSite?: true;
  /**
   * Whether this step's reply is trained: 0 for a step whose call failed (a mistake the next step recovered from) or
   * one a hindsight judge found wasted (applyVerdicts), which stays in the conversation as context; 1 otherwise.
   */
  lossWeight: 0 | 1;
}

/**
 * One clean run as a single multi-turn conversation (#5500): every message once, in order, with `turns` naming the
 * assistant messages the run's own steps wrote. Only those with `lossWeight` 1 are trained (assistant-only loss on the
 * listed turns); earlier assistant messages are an earlier run's, and context. A run may hold a step whose call failed,
 * kept with no weight, when the steps after it recovered and the run ended well.
 */
export interface TrajectoryExample {
  /** The conversation, beginning with the first step's student system message. */
  messages: WireMessage[];
  /** Every tool a step was offered, in the order first offered, each as it was last offered. */
  tools: WireTool[];
  /** Each distinct student system message and tool list the steps were sent, which `turns` index. */
  systems: string[];
  toolSets: WireTool[][];
  turns: TrajectoryTurn[];
  meta: {
    v: typeof LEARNING_EXPORT_VERSION;
    source: {
      file: string;
      firstLine: number;
      lastLine: number;
      /** The adviser's records, linked to the turn that asked. Never assistant targets. */
      consultations?: { requestIndex: number; parentRequestIndex: number; toolCallId: string; requestLine: number; responseLine: number }[];
    };
    conversationId: string;
    runId: string;
    studentModel: string;
    toolMode: string;
    trainingTask?: TrainingTask;
    focused: boolean;
    /**
     * Training conditions on the tool offer and budget. Most runs have neither.
     */
    frontierAccess: boolean;
    frontierLevel: FrontierLevel | null;
    frontierStandIn: TeacherEndpointId | null;
    /** The real adviser, only when consulted. Its answer is a tool result and can never be a target. */
    frontierModel?: typeof ASTRA;
    /** The open model that taught the run, and the mode that model is listed for on its host (null for one listed for none). */
    teacher: TeacherEndpointId | null;
    teacherMode: TeacherMode | null;
    outcome: string;
    repaired: boolean;
    /** Steps kept with no weight (lossWeight 0). */
    masked: number;
    /**
     * The project brief as the teacher was shown it, in full: the student's own system message may hold less of it. The
     * judge weighs its facts as the author's (learning-judge.ts). A brief that changed during the run follows the first
     * (briefsOf). Absent when the run had no brief.
     */
    brief?: string;
  };
}

export interface ExportReport {
  v: typeof LEARNING_EXPORT_VERSION;
  target: TeacherTarget;
  studentModel: string;
  totals: {
    files: number;
    lines: number;
    unreadableLines: number;
    /** Runs with a teacher request, and those of them rejected whole. */
    runs: number;
    rejectedRuns: number;
    /** Teacher requests seen, and what became of them: exported (first-pass or repaired) or rejected. */
    teacherRequests: number;
    exported: number;
    firstPass: number;
    repaired: number;
    rejected: number;
    /** Requests that were not a teacher's chat turns: a code fix, or a run recorded without teacher mode. */
    skippedFixer: number;
    skippedNotTeacher: number;
    /** Runs exported as a router example and as a trajectory (#5500). */
    routerExamples: number;
    trajectories: number;
  };
  /** Rejected teacher requests by reason, each request counted once for each of its reasons. */
  rejectedBy: Partial<Record<RejectReason, number>>;
  /** Exported examples by repair reason. */
  repairedBy: Partial<Record<RepairReason, number>>;
  /** Teacher runs that gave no router example, or no trajectory, by reason. */
  routerSkippedBy: Partial<Record<DatasetSkipReason, number>>;
  trajectorySkippedBy: Partial<Record<DatasetSkipReason, number>>;
  files: Array<{ file: string; lines: number; teacherRequests: number; exported: number; rejected: number }>;
  findings: ExportFinding[];
}

export interface ExportResult {
  examples: StudentExample[];
  routerExamples: RouterExample[];
  trajectories: TrajectoryExample[];
  report: ExportReport;
}

type Line = { no: number; record: Rec };
type Rec = Record<string, unknown> & { type: string; conversationId: string };

const OK_OUTCOMES = new Set(['completed', 'no-changes']);
/** The final checks' build line when the run passed it (orchestrator-checks.ts buildChecks). */
const BUILT_CLEAN = 'All components build without errors.';
const BUILT_NO_NEW = 'No new build errors.';
/** The app's own messages that send the model back, as their fixed words begin. */
const APP_TEXTS = [UNAPPLIED_EDIT_NUDGE, REBUILD_NUDGE, ASK_LOCATE_NUDGE, ASK_REPEAT_NUDGE];
const isAppText = (text: string) => APP_TEXTS.some((t) => text.startsWith(t)) || text.endsWith(STEERED_NUDGE);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A tool result item's content as JSON, or null when it is not JSON (it never should be). */
function resultContent(item: unknown): Record<string, unknown> | null {
  const content = isObj(item) ? str(item.content) : undefined;
  if (content === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * What a source patch's result says of the build: `errors` when some component did not build, `clean` when all did,
 * `unknown` when the result was cut short and no longer says, or null when it is no source patch's applied result.
 */
function compileState(name: string, content: Record<string, unknown> | null): 'errors' | 'clean' | 'unknown' | null {
  if (name !== 'apply_source_patch' || !content || content.ok !== true) return null;
  const errors = compileErrors(content);
  // Any error at all: the recording does not say which were there before the run, so none is taken to be.
  return errors ? (errors.length ? 'errors' : 'clean') : 'unknown';
}

/** A source patch result's compile errors as they were reported, or null when it holds none that can be read. */
const compileErrors = (content: Record<string, unknown> | null): string[] | null =>
  Array.isArray(content?.compileErrors) && content.compileErrors.every((e) => typeof e === 'string')
    ? (content.compileErrors as string[])
    : null;

const pictured = (it: CanonicalItem): boolean =>
  (it.kind === 'user' && !!it.images?.length) || (it.kind === 'tool_result' && !!(it as { image?: unknown }).image);

/** Reads the canonical items of a recorded request, checking only what the export relies on. */
function readItems(v: unknown): CanonicalItem[] | null {
  if (!Array.isArray(v)) return null;
  for (const it of v) {
    if (!isObj(it)) return null;
    if (it.kind === 'user' && typeof it.text === 'string') continue;
    if (it.kind === 'assistant' && typeof it.text === 'string' && Array.isArray(it.toolCalls) && it.toolCalls.every(isCall)) continue;
    if (it.kind === 'tool_result' && typeof it.callId === 'string' && typeof it.content === 'string') continue;
    return null;
  }
  return v as CanonicalItem[];
}

function isCall(c: unknown): c is ToolCall {
  return isObj(c) && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.arguments === 'string';
}

/** The teacher block's record of where a request's groups came from (teacher.ts, GroupProvenance). */
const PROVENANCE = ['wordsOpenedGroups', 'branchGroups', 'viewGroups', 'requestedGroups', 'initialMenu'] as const;

function validGroupTools(teacher: Record<string, unknown>) {
  const groups = teacher.initialGroupTools;
  const menu = strings(teacher.initialMenu);
  return (
    isObj(groups) &&
    Object.keys(groups).length === menu.length &&
    menu.every((group) => {
      const names = groups[group];
      return Array.isArray(names) && names.length > 0 && names.every((name) => typeof name === 'string' && name.length > 0);
    })
  );
}

/**
 * The teacher's tools and the student's name the same tools in the same order, and request_tools offers both the same
 * groups in the same order: its enum as recorded, any value it lists included.
 */
function sameOffer(sent: readonly ToolDefinition[], student: readonly ToolDefinition[]): boolean {
  const menu = (tools: readonly ToolDefinition[]) => {
    const props = tools.find((t) => t.name === 'request_tools')?.parameters.properties as
      { groups?: { items?: { enum?: unknown } } } | undefined;
    return canonicalJson(props?.groups?.items?.enum ?? null);
  };
  return canonicalJson(sent.map((t) => t.name)) === canonicalJson(student.map((t) => t.name)) && menu(sent) === menu(student);
}

/** The strings of a recorded list, or none. */
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : []);

function readTools(v: unknown): ToolDefinition[] | null {
  if (!Array.isArray(v)) return null;
  return v.every((t) => isObj(t) && typeof t.name === 'string' && typeof t.description === 'string' && isObj(t.parameters))
    ? (v as ToolDefinition[])
    : null;
}

/** Schemas compiled once each, by their content: the same tool can offer a narrower schema on another step. */
class SchemaCheck {
  private ajv = new Ajv2020({ strict: false, allErrors: false, logger: false, validateFormats: false });
  private cache = new Map<string, ValidateFunction | string>();

  /** null when the arguments fit, else what is wrong. */
  check(schema: Record<string, unknown>, args: unknown): string | null {
    const key = canonicalJson(schema);
    let v = this.cache.get(key);
    if (v === undefined) {
      try {
        v = this.ajv.compile(schema);
      } catch (e) {
        v = `its schema could not be read (${e instanceof Error ? e.message : String(e)})`;
      }
      this.cache.set(key, v);
    }
    if (typeof v === 'string') return v;
    if (v(args)) return null;
    const err = v.errors?.[0];
    return err ? `${err.instancePath || 'arguments'} ${err.message ?? 'does not fit the schema'}` : 'the arguments do not fit the schema';
  }
}

type ExportRows = Omit<ExportResult, 'report'>;

/** Parse one recording. Keep line findings separate until every file has been indexed. */
function parseRecording(input: LearningInput) {
  const p = { file: input.file, lines: 0, skippedFixer: 0, findings: [] as ExportFinding[], runs: new Map<string, Line[]>() };
  const raw = typeof input.jsonl === 'string' ? input.jsonl.split('\n') : [...input.jsonl];
  // A file ends with a newline: the empty text after it is no line.
  if (raw.at(-1) === '') raw.pop();
  p.lines = raw.length;
  raw.forEach((text, i) => {
    const no = i + 1;
    if (!text.trim()) return;
    let record: unknown;
    try {
      record = JSON.parse(text);
    } catch {
      p.findings.push({
        code: 'unreadable_line',
        scope: 'line',
        file: input.file,
        line: no,
        message: 'The line is not JSON (cut off part way?).'
      });
      return;
    }
    if (!isObj(record) || typeof record.type !== 'string' || typeof record.conversationId !== 'string') {
      p.findings.push({
        code: 'unreadable_record',
        scope: 'line',
        file: input.file,
        line: no,
        message: 'The line is not a learning record.'
      });
      return;
    }
    const runId = str(record.runId);
    if (!runId) {
      // A header, or a code fix's lines, which belong to no chat run: a code fix's requests are only counted.
      if (record.type === 'request' && record.call === 'fixer') p.skippedFixer++;
      return;
    }
    const key = `${record.conversationId}\u0000${runId}`;
    let run = p.runs.get(key);
    if (!run) p.runs.set(key, (run = []));
    run.push({ no, record: record as Rec });
  });
  return p;
}

type ParsedRecording = ReturnType<typeof parseRecording>;

/** One shared validator and report. Only file names, run keys and counts survive from one recording to the next. */
function teacherExporter(target: TeacherTarget) {
  const findings: ExportFinding[] = [];
  const rejectedBy: ExportReport['rejectedBy'] = {};
  const repairedBy: ExportReport['repairedBy'] = {};
  const routerSkippedBy: ExportReport['routerSkippedBy'] = {};
  const trajectorySkippedBy: ExportReport['trajectorySkippedBy'] = {};
  const skipped = (by: Partial<Record<DatasetSkipReason, number>>, reason: DatasetSkipReason) => (by[reason] = (by[reason] ?? 0) + 1);
  const totals: ExportReport['totals'] = {
    files: 0,
    lines: 0,
    unreadableLines: 0,
    runs: 0,
    rejectedRuns: 0,
    teacherRequests: 0,
    exported: 0,
    firstPass: 0,
    repaired: 0,
    rejected: 0,
    skippedFixer: 0,
    skippedNotTeacher: 0,
    routerExamples: 0,
    trajectories: 0
  };
  const schemas = new SchemaCheck();

  const filesOfRun = new Map<string, Set<string>>();
  const fileStats: ExportReport['files'] = [];
  function index(p: ParsedRecording) {
    totals.files++;
    totals.lines += p.lines;
    totals.skippedFixer += p.skippedFixer;
    totals.unreadableLines += p.findings.length;
    for (const item of p.findings) findings.push(item);
    for (const key of p.runs.keys()) {
      const files = filesOfRun.get(key) ?? new Set<string>();
      files.add(p.file);
      filesOfRun.set(key, files);
    }
  }
  function convert(p: ParsedRecording): ExportRows {
    const examples: StudentExample[] = [];
    const routerExamples: RouterExample[] = [];
    const trajectories: TrajectoryExample[] = [];
    const stat = { file: p.file, lines: p.lines, teacherRequests: 0, exported: 0, rejected: 0 };
    fileStats.push(stat);
    for (const [key, lines] of p.runs) {
      let out: RunExport;
      try {
        out = exportRun(p.file, lines, (filesOfRun.get(key)?.size ?? 1) > 1, schemas, target);
      } catch (e) {
        // One damaged run never stops the rest of the export.
        totals.runs++;
        totals.rejectedRuns++;
        skipped(routerSkippedBy, 'unclean_run');
        skipped(trajectorySkippedBy, 'unclean_run');
        findings.push({
          code: 'unreadable_record',
          scope: 'run',
          file: p.file,
          line: lines[0].no,
          conversationId: lines[0].record.conversationId,
          runId: str(lines[0].record.runId),
          message: `The run could not be read: ${e instanceof Error ? e.message : String(e)}.`
        });
        continue;
      }
      if (out.examples.length || out.rejected.length) totals.runs++;
      findings.push(...out.findings);
      totals.skippedFixer += out.skippedFixer;
      totals.skippedNotTeacher += out.skippedNotTeacher;
      if (out.runRejected) totals.rejectedRuns++;
      if (out.router) routerExamples.push(out.router);
      else if (out.routerSkip) skipped(routerSkippedBy, out.routerSkip);
      if (out.trajectory) trajectories.push(out.trajectory);
      else if (out.trajectorySkip) skipped(trajectorySkippedBy, out.trajectorySkip);
      for (const r of out.rejected) {
        stat.teacherRequests++;
        stat.rejected++;
        for (const reason of r) rejectedBy[reason] = (rejectedBy[reason] ?? 0) + 1;
      }
      for (const ex of out.examples) {
        stat.teacherRequests++;
        stat.exported++;
        examples.push(ex);
        if (ex.meta.repaired) {
          totals.repaired++;
          for (const reason of ex.meta.repairReasons) repairedBy[reason] = (repairedBy[reason] ?? 0) + 1;
        } else totals.firstPass++;
      }
    }
    totals.teacherRequests += stat.teacherRequests;
    totals.exported += stat.exported;
    totals.rejected += stat.rejected;

    totals.routerExamples += routerExamples.length;
    totals.trajectories += trajectories.length;
    return { examples, routerExamples, trajectories };
  }
  function report(): ExportReport {
    return {
      v: LEARNING_EXPORT_VERSION,
      target,
      studentModel: studentModel(target),
      totals,
      rejectedBy,
      repairedBy,
      routerSkippedBy,
      trajectorySkippedBy,
      files: fileStats,
      findings
    };
  }
  return { index, convert, report };
}

/** Validate every recording and export the examples that pass, with a report of everything left out and why. */
export function exportTeacher(inputs: readonly LearningInput[], target: TeacherTarget = 'siteorigin'): ExportResult {
  const exporter = teacherExporter(target);
  const parsed = inputs.map(parseRecording);
  parsed.forEach(exporter.index);
  const parts = parsed.map(exporter.convert);
  return {
    examples: parts.flatMap((p) => p.examples),
    routerExamples: parts.flatMap((p) => p.routerExamples),
    trajectories: parts.flatMap((p) => p.trajectories),
    report: exporter.report()
  };
}

/** First index every run, so even a duplicate in the last file vetoes a run in the first.
 * Then export one unchanged recording at a time, releasing it before opening the next.
 * The caller stages output until both passes have completed successfully. */
export async function streamTeacher(
  files: readonly string[],
  target: TeacherTarget,
  read: (file: string) => Promise<{ jsonl: LearningInput['jsonl']; digest: string }>,
  write: (rows: ExportRows) => Promise<void>
): Promise<ExportReport> {
  const exporter = teacherExporter(target);
  const digests = new Map<string, string>();
  for (const file of files) {
    const { jsonl, digest } = await read(file);
    digests.set(file, digest);
    exporter.index(parseRecording({ file, jsonl }));
  }
  for (const file of files) {
    const { jsonl, digest } = await read(file);
    if (digest !== digests.get(file)) throw new Error(file + ' changed during export. Run the export again once recording has stopped.');
    await write(exporter.convert(parseRecording({ file, jsonl })));
  }
  return exporter.report();
}

interface RunExport {
  examples: StudentExample[];
  router?: RouterExample;
  routerSkip?: DatasetSkipReason;
  trajectory?: TrajectoryExample;
  trajectorySkip?: DatasetSkipReason;
  /** Each rejected teacher request's reasons. */
  rejected: RejectReason[][];
  findings: ExportFinding[];
  runRejected: boolean;
  skippedFixer: number;
  skippedNotTeacher: number;
}

/** What one teacher request showed, kept or not: the run's router example and trajectory are made from these (#5500). */
interface Turn {
  line: Line;
  requestIndex: number;
  step: number | null;
  attempt: number;
  items: CanonicalItem[] | null;
  /** The student's system message and tools, with their digest, and the teacher block. */
  system: string;
  tools: ToolDefinition[] | null;
  toolsDigest: string;
  teacher: Record<string, unknown>;
  /** The project brief in the system message the teacher was sent, or null. */
  brief: string | null;
  reply: { text: string; calls: ToolCall[] } | null;
  /** The provider answered with an error: nothing of this request entered the conversation. */
  errored: boolean;
  /** Each call's one recorded result, by call ID, when the call succeeded. */
  succeeded: Map<string, Line>;
  reasons: RejectReason[];
  example: StudentExample | null;
}

/**
 * The brief each kept step's teacher was sent, for the judge: the first, and any it changed to later in the run (an
 * undo or update_project_brief mid-run), so a fact the run saw only later still reads as the author's.
 */
export function briefsOf(kept: readonly { brief: string | null }[]): { brief?: string } {
  const seen = [...new Set(kept.map((t) => t.brief).filter((b): b is string => !!b))];
  if (!seen.length) return {};
  return { brief: seen.join('\n\nLater in the run, the brief read:\n') };
}

/** The frontier level a teacher block names, or null. */
const levelOf = (teacher: Record<string, unknown>): FrontierLevel | null =>
  FRONTIER_LEVELS.includes(teacher.frontierLevel as FrontierLevel) ? (teacher.frontierLevel as FrontierLevel) : null;

/** Whether a consult_frontier result is an answer: the consultant was asked, and replied. */
function consultAnswered(content: string): boolean {
  try {
    const parsed = JSON.parse(content) as { ok?: unknown };
    return parsed.ok === true;
  } catch {
    // A result too long to send whole is cut and no longer parses: only an answer is that long.
    return !/^\s*\{\s*"ok"\s*:\s*false/.test(content);
  }
}

/** The open model that answered a run's consultations in the frontier model's place, or null when it asked none. */
function standInOf(consults: Line[]): TeacherEndpointId | null {
  const standIn = consults.map((l) => l.record.standIn).find((e) => isApprovedEndpoint(e));
  return standIn ? { host: standIn.host, model: standIn.model } : null;
}

/**
 * Catch direct copies in text and inside tool arguments without hiding the work from the judge. Ignore
 * passages the question or attached project already supplied. A short answer copied whole also counts.
 * This is a backstop for literal overlap, not a measure of the usefulness or originality of an edit.
 */
export function frontierCopyCheck(answer: string, supplied: string) {
  const words = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  function* phrases(w: string[]) {
    for (let i = 8; i <= w.length; i++) yield w.slice(i - 8, i).join(' ');
  }
  const sequence = words(answer);
  const fragments = new Set(phrases(sequence));
  const original = words(supplied);
  for (const phrase of phrases(original)) fragments.delete(phrase);
  const short = sequence.length < 8 && !original.join(' ').includes(sequence.join(' ')) ? sequence.join(' ') : '';
  function matches(value: unknown): boolean {
    if (typeof value === 'string') {
      const w = words(value);
      if (short && w.join(' ') === short) return true;
      for (const phrase of phrases(w)) if (fragments.has(phrase)) return true;
    } else if (value && typeof value === 'object') return Object.values(value).some(matches);
    return false;
  }
  return (text: string, calls: ToolCall[]) =>
    matches(text) ||
    calls.some((call) => {
      try {
        return matches(JSON.parse(call.arguments));
      } catch {
        return false; // The normal invalid_tool_call check rejects malformed arguments.
      }
    });
}

/**
 * A teacher can repeat its private guidance in an answer or call. Masking that step is insufficient:
 * the next step would still read it. Only match explicit markers, whole guide lines or a complete,
 * substantial retry note. No fuzzy matches on the tool names or project facts the teacher should use.
 */
function guidanceLeak(lines: Line[], requests: Line[]): Line | undefined {
  const privateText = new Set<string>();
  for (const { record } of requests) {
    if (!isObj(record.request)) continue;
    const system = str(record.request.system) ?? '';
    const note = isObj(record.teacher) && record.teacher.noted === true;
    const suffix = note ? system.lastIndexOf('\n\n<teacher_note>\n' + REVIEW_NOTE_PREFIX) : -1;
    if (suffix >= 0 && system.endsWith('\n</teacher_note>')) {
      const hint = system.slice(suffix + '\n\n<teacher_note>\n'.length + REVIEW_NOTE_PREFIX.length, -'\n</teacher_note>'.length);
      privateText.add(REVIEW_NOTE_PREFIX);
      if (hint.length >= 64) privateText.add(hint);
    }
    const base = suffix >= 0 ? system.slice(0, suffix) : system;
    const guide = base.lastIndexOf('\n\n<teacher_runbook>\n');
    if (guide >= 0 && base.endsWith('\n</teacher_runbook>')) {
      const body = base.slice(guide + '\n\n<teacher_runbook>\n'.length, -'\n</teacher_runbook>'.length);
      for (const line of body.split('\n')) if (line.length >= 40) privateText.add(line);
    }
  }
  if (!privateText.size) return;
  const quoted = (s: string) => JSON.stringify(s).slice(1, -1);
  // A call's arguments or a tool result can themselves be JSON strings.
  const fragments = [...new Set([...privateText].flatMap((s) => [quoted(s), quoted(quoted(s))]))];
  return lines.find(({ record }) => {
    let visible: unknown;
    if (record.type === 'request' && isObj(record.request)) {
      // The teacher's transport can replay its private reasoning on later turns. student-wire
      // never sends assistant.providerData. Leave tool arguments and results intact, including
      // any identically named keys inside them. A malformed history still gets the full check.
      const items = readItems(record.request.items);
      const history = items?.map((item) => (item.kind === 'assistant' ? { ...item, providerData: undefined } : item));
      visible = [record.student, history ?? record.request.items];
    } else if (record.type === 'tool_result') visible = record.item;
    else if (record.type === 'response' && record.call === 'turn' && isObj(record.reply))
      visible = [record.reply.text, record.reply.toolCalls];
    else return false;
    const data = JSON.stringify(visible);
    return /<\/?teacher_(?:runbook|note)>/.test(data) || fragments.some((s) => data.includes(s));
  });
}

function exportRun(file: string, lines: Line[], ambiguous: boolean, schemas: SchemaCheck, target: TeacherTarget): RunExport {
  const first = lines[0].record;
  const conversationId = first.conversationId;
  const runId = str(first.runId)!;
  const findings: ExportFinding[] = [];
  const at = (line: number) => ({ file, line, conversationId, runId });

  // A question the run asked the frontier model, or the open model standing in for it (@agent/frontier-consult), is no
  // turn of the run's: its answer is the tool result the next turn reads. It is checked on its own (below).
  const consults = lines.filter((l) => l.record.type === 'request' && l.record.call === 'frontier_consult');
  const requests = lines.filter((l) => l.record.type === 'request' && l.record.call !== 'frontier_consult');
  const taught = (l: Line) => l.record.call !== 'fixer' && (isObj(l.record.teacher) || isObj(l.record.student));
  // A run with no teacher request (recorded without teacher mode, or a code fix's) is no training data: only counted.
  if (!requests.some(taught))
    return {
      examples: [],
      rejected: [],
      findings: [],
      runRejected: false,
      skippedFixer: requests.filter((l) => l.record.call === 'fixer').length,
      skippedNotTeacher: requests.filter((l) => l.record.call !== 'fixer').length
    };

  // What decides every request of the run: how it ended, and what happened to its changes afterwards.
  const runReasons: RejectReason[] = [];
  const runFinding = (code: RejectReason, line: number, message: string) => {
    if (!runReasons.includes(code)) runReasons.push(code);
    findings.push({ code, scope: 'run', ...at(line), message });
  };
  const leak = guidanceLeak(lines, requests);
  if (leak) runFinding('private_guidance', leak.no, 'A student input or assistant message repeated private teacher guidance.');
  if (ambiguous) runFinding('ambiguous_run', lines[0].no, 'This run has records in more than one file, so they cannot be put in order.');
  // Each request contains previous steps. Even one step for another student makes the whole run unsuitable.
  const mismatch = requests.find((l) => {
    const t = l.record.teacher;
    return taught(l) && isObj(t) && (t.target !== target || t.studentModel !== studentModel(target));
  });
  if (mismatch)
    runFinding(
      'unsupported_teacher_record',
      mismatch.no,
      `The whole run must be recorded for ${target} (${studentModel(target)}). Check --target.`
    );
  // Only an open model on a listed host teaches (@shared/teacher-endpoints), and one alone answers the whole run: a
  // request the run sent anywhere else (another model, or the same one reached another way) leaves none of it usable.
  const endpointOf = (l: Line) => (isObj(l.record.teacher) ? l.record.teacher.endpoint : undefined);
  const firstEndpoint = requests.map(endpointOf).find((e) => isApprovedEndpoint(e));
  const untaught = requests.find((l) => {
    if (l.record.call === 'fixer') return false;
    const e = endpointOf(l);
    if (l.record.contextOnly || !taught(l) || !isApprovedEndpoint(e) || !firstEndpoint) return true;
    // The stamp must agree with where the request was sent: the teacher runs through the open-model adapter.
    const sentTo =
      l.record.provider === 'local' &&
      l.record.model === e.model &&
      isObj(l.record.request) &&
      (l.record.request as { model?: unknown }).model === e.model;
    return !sentTo || e.host !== firstEndpoint.host || e.model !== firstEndpoint.model;
  });
  if (untaught)
    runFinding(
      'unapproved_teacher',
      untaught.no,
      'Every request of the run must go to one open model that teaches (an OpenAI or Anthropic answer never trains a student).'
    );
  // Advisers are a separate role. An Astra response is only eligible as context for a verified tool
  // call. It must never answer a teacher request or masquerade as the open stand-in.
  const strayReply = lines.find(
    ({ record: r }) =>
      r.type === 'response' &&
      r.call !== 'frontier_consult' &&
      r.call !== 'fixer' &&
      (r.contextOnly || r.provider === 'openai' || r.provider === 'anthropic')
  );
  if (strayReply) runFinding('unapproved_teacher', strayReply.no, 'The teacher must answer every editor turn.');
  const usesAstra = consults.some((l) => l.record.provider === 'openai');
  const byIndex = new Map(requests.filter(taught).map((l) => [num(l.record.requestIndex), l]));
  const strayConsult = consults.find((l) => {
    const standIn = l.record.standIn;
    const parent = byIndex.get(num(l.record.parentRequestIndex));
    const request = isObj(l.record.request) ? l.record.request : {};
    const correctAdviser = usesAstra
      ? l.record.provider === ASTRA.host &&
        l.record.model === ASTRA.model &&
        request.model === ASTRA.model &&
        l.record.contextOnly === true &&
        !standIn &&
        request.once === true &&
        // Pin each experiment to its exact system message. The framework-only control has no role.
        (l.record.consultRole === 'adviser'
          ? request.system === CONSULT_SYSTEM
          : l.record.consultRole === undefined && request.system === 'This request is for a SvelteKit site built with Svelte 5.')
      : isApprovedEndpoint(standIn) && l.record.provider === 'local' && l.record.model === standIn.model && request.model === standIn.model;
    return (
      !correctAdviser ||
      !!l.record.teacher ||
      !!l.record.student ||
      !Array.isArray(request.tools) ||
      request.tools.length > 0 ||
      !Array.isArray(request.items) ||
      request.items.length !== 1 ||
      request.items[0]?.kind !== 'user' ||
      typeof request.items[0].text !== 'string' ||
      !request.items[0].text.trim() ||
      request.items[0].images?.length ||
      !str(l.record.toolCallId) ||
      !parent ||
      !isObj(parent.record.teacher) ||
      parent.record.teacher.frontierAccess !== true
    );
  });
  if (strayConsult)
    runFinding(
      'unapproved_teacher',
      strayConsult.no,
      'A consultation must go to the named adviser with no tools, from a request that offered consult_frontier. Only the teacher supplies targets.'
    );
  // Each consultation answers a consult_frontier call of the turn it names, and each answer a run read was recorded
  // as a consultation: an answer with no record of where it came from (a record lost, or a recording edited) is no
  // training data.
  const askedBy = new Map<string, number>();
  for (const l of lines)
    if (l.record.type === 'response' && l.record.call === 'turn' && isObj(l.record.reply) && Array.isArray(l.record.reply.toolCalls))
      for (const c of l.record.reply.toolCalls)
        if (isCall(c) && c.name === 'consult_frontier') {
          const index = num(l.record.requestIndex);
          if (index !== undefined) askedBy.set(c.id, index);
        }
  const answered = new Map<string, Set<string>>();
  for (const l of requests) {
    const items = isObj(l.record.request) ? readItems(l.record.request.items) : null;
    for (const it of items ?? []) {
      if (it.kind !== 'tool_result' || !askedBy.has(it.callId) || !consultAnswered(it.content)) continue;
      const seen = answered.get(it.callId) ?? new Set<string>();
      seen.add(it.content);
      answered.set(it.callId, seen);
    }
  }
  // Tie each response to the exact consultation, not just an approved model with the same request number.
  const responses = lines.filter((l) => l.record.type === 'response' && l.record.call === 'frontier_consult');
  const consultations: NonNullable<TrajectoryExample['meta']['source']['consultations']> = [];
  const advice: Array<{ line: number; copied: (reply: string, calls: ToolCall[]) => boolean }> = [];
  const unmatched = consults.find(({ record: sent, no }) => {
    const requestIndex = num(sent.requestIndex);
    const parentRequestIndex = num(sent.parentRequestIndex);
    const toolCallId = str(sent.toolCallId);
    if (
      !toolCallId ||
      !requestIndex ||
      !parentRequestIndex ||
      askedBy.get(toolCallId) !== parentRequestIndex ||
      byIndex.has(requestIndex) ||
      consultations.some((c) => c.requestIndex === requestIndex || c.toolCallId === toolCallId)
    )
      return true;
    const pair = responses.filter((l) => l.record.requestIndex === requestIndex);
    if (pair.length !== 1 || pair[0].no <= no) return true;
    const received = pair[0].record;
    if (
      received.toolCallId !== toolCallId ||
      received.parentRequestIndex !== parentRequestIndex ||
      received.provider !== sent.provider ||
      received.consultRole !== sent.consultRole ||
      received.attempt !== sent.attempt ||
      !!received.teacher ||
      !!received.student ||
      (usesAstra
        ? received.contextOnly !== true || !!received.standIn || received.provider !== ASTRA.host
        : !isApprovedEndpoint(received.standIn) ||
          !isApprovedEndpoint(sent.standIn) ||
          received.standIn.host !== sent.standIn.host ||
          received.standIn.model !== sent.standIn.model)
    )
      return true;
    consultations.push({ requestIndex, parentRequestIndex, toolCallId, requestLine: no, responseLine: pair[0].no });
    const seen = answered.get(toolCallId);
    if (!seen) return false;
    const reply = received.reply;
    if (
      !isObj(reply) ||
      reply.type !== 'done' ||
      reply.stopReason !== 'end' ||
      !Array.isArray(reply.toolCalls) ||
      reply.toolCalls.length ||
      typeof reply.text !== 'string' ||
      !reply.text.trim()
    )
      return true;
    if (usesAstra && isObj(sent.request) && Array.isArray(sent.request.items)) {
      advice.push({ line: pair[0].no, copied: frontierCopyCheck(reply.text, sent.request.items[0].text) });
    }
    // Serialize exactly as the tool did. This also handles long replies with quotes or line breaks:
    // a truncated result holds a JSON prefix inside another JSON string, escaped twice.
    for (const content of seen) {
      const revision = num(resultContent({ content })?.revision);
      if (revision === undefined || serializeResult({ ok: true, revision, answer: reply.text.trim() }, 'consult_frontier') !== content)
        return true;
    }
    return false;
  });
  const unrecorded = [...answered.keys()].some((id) => !consultations.some((c) => c.toolCallId === id));
  // One budget a run: the launch names it, so two in one recording is no run the app made.
  const budgets = new Set(
    requests.filter((l) => taught(l) && isObj(l.record.teacher)).map((l) => levelOf(l.record.teacher as Record<string, unknown>))
  );
  if (budgets.size > 1) runFinding('unapproved_teacher', lines[0].no, 'Every request of a run must have the same frontier budget.');
  const budget = [...budgets][0];
  if (unmatched || unrecorded || consults.length !== responses.length || consults.length > (budget ? MAX_CONSULTS[budget] : 0))
    runFinding(
      'unapproved_teacher',
      unmatched?.no ?? lines[0].no,
      'Every answer to consult_frontier must be recorded as a consultation of the call that asked it, and every consultation must answer such a call.'
    );
  const outcomes = lines.filter((l) => l.record.type === 'outcome' && l.record.call !== 'fixer');
  const resultOf = (l: Line) => (isObj(l.record.message) && isObj(l.record.message.result) ? l.record.message.result : {});
  // Two outcomes agree only when they say the same about everything the export weighs.
  const ends = [...new Set(outcomes.map((l) => `${str(l.record.status) ?? '?'}${resultOf(l).incomplete === true ? ' (incomplete)' : ''}`))];
  let outcome = '';
  const result = outcomes.length ? resultOf(outcomes[0]) : {};
  const checks = Array.isArray(result.checks) ? result.checks.filter(isObj) : [];
  if (!outcomes.length)
    runFinding('missing_outcome', lines.at(-1)!.no, 'The run has no outcome record: it never ended, or its end was not recorded.');
  else if (ends.length > 1) runFinding('conflicting_outcome', outcomes[1].no, `The run has outcomes that disagree: ${ends.join(', ')}.`);
  else {
    const o = outcomes[0];
    outcome = str(o.record.status) ?? '?';
    if (!OK_OUTCOMES.has(outcome)) runFinding('unsuccessful_outcome', o.no, `The run ended ${outcome}.`);
    if (result.incomplete === true) runFinding('incomplete_run', o.no, 'The run ended with requested work still missing.');
    if (checks.some((c) => c.text === UNAPPLIED_EDIT_CHECK))
      runFinding('unapplied_edit', o.no, 'The run ended saying it changed the site, but no change was made.');
  }
  const stop = lines.find((l) => l.record.type === 'stop');
  if (stop) runFinding('stopped', stop.no, 'The author stopped the run.');
  const history = lines.filter((l) => l.record.type === 'undo' || l.record.type === 'redo');
  if (history.at(-1)?.record.type === 'undo')
    runFinding(
      'undone',
      history.at(-1)!.no,
      `The run's changes were undone${history.length > 1 ? ' again after a redo' : ''}, and not redone.`
    );
  // A handoff takes back what the model before it did: everything recorded before the last `escalate` was rolled back.
  const lastEscalate = lines.findLast((l) => l.record.type === 'escalate');
  const after = (l: Line) => !lastEscalate || l.no > lastEscalate.no;
  const results = lines.filter((l) => l.record.type === 'tool_result' && isCall(l.record.call));
  // Edits that landed, with an end that lists no change: the run took them back itself (#2838, a kept file).
  // A to-do list batch is no site edit: one that put a note back as it was is mutated, and changes nothing. An
  // edit with no ops of its own (an external source synced) is.
  const changedSite = (l: Line) =>
    after(l) &&
    l.record.mutated === true &&
    !(
      Array.isArray(l.record.ops) &&
      l.record.ops.length > 0 &&
      l.record.ops.every((o) => isObj(o) && typeof o.type === 'string' && o.type.startsWith('task.'))
    );
  const landed = results.find(changedSite);
  // Ended completed, an edit with ops of its own that left no change was put back too (a sync lists none, so is not).
  const edited = results.some(
    (l) =>
      after(l) &&
      l.record.mutated === true &&
      Array.isArray(l.record.ops) &&
      l.record.ops.some((o) => isObj(o) && typeof o.type === 'string' && !o.type.startsWith('task.'))
  );
  if (((outcome === 'no-changes' && landed) || edited) && Array.isArray(result.changes) && !result.changes.length)
    runFinding('rolled_back', outcomes[0].no, 'Edits the run made landed, but its end lists no change: they were taken back.');
  if (Array.isArray(result.sourceDrafts) && result.sourceDrafts.some((d) => isObj(d) && d.reason === 'reverted'))
    runFinding('rolled_back', outcomes[0].no, 'A source draft the run made was reverted.');

  // The build at the end: the final checks pass it only when the run added no build error.
  const builtAtEnd = checks.some((c) => c.status === 'pass' && (c.text === BUILT_CLEAN || c.text === BUILT_NO_NEW));
  const patches = results.filter((l) => after(l) && compileState((l.record.call as ToolCall).name, resultContent(l.record.item)) !== null);
  const lastPatch = patches.at(-1);
  if (lastPatch && !builtAtEnd && compileState('apply_source_patch', resultContent(lastPatch.record.item)) === 'errors')
    runFinding('unresolved_compile_error', lastPatch.no, "The run's last source patch left components that do not build.");

  const out: RunExport = {
    examples: [],
    rejected: [],
    findings,
    runRejected: runReasons.length > 0,
    skippedFixer: 0,
    skippedNotTeacher: 0
  };
  const steps = new Set<number>();
  const asked = lines.find((l) => l.record.type === 'user' && isObj(l.record.message) && typeof l.record.message.text === 'string');
  const trainingMeta = (mode: unknown) => {
    const trainingTask = trainingTaskFor(mode, asked?.record.trainingTask);
    return trainingTask ? { trainingTask } : {};
  };
  const askedText = asked ? String((asked.record.message as Record<string, unknown>).text) : '';
  /**
   * The messages the app added to the conversation a request sends, by index: the user messages after the run's own
   * (the last one holding the author's text, as its editor context wraps it) that are not something the author sent
   * into the run before the request. Before the run's own message is earlier conversation. Unknown (no run message
   * found, or none recorded): none.
   */
  const nudgesIn = (items: CanonicalItem[], before: number): number[] => {
    if (!askedText.trim()) return [];
    // An app message may quote the author's words ("make the change"): it is never the run's own message.
    const own = items.findLastIndex((it) => it.kind === 'user' && it.text.includes(askedText) && !isAppText(it.text));
    if (own < 0) return [];
    const steered = lines
      .filter((l) => l.no < before && l.record.type === 'steer' && typeof l.record.text === 'string' && l.record.text.trim())
      .map((l) => String(l.record.text));
    const out: number[] = [];
    items.forEach((it, i) => {
      if (i > own && it.kind === 'user' && (isAppText(it.text) || !steered.some((t) => it.text.includes(t)))) out.push(i);
    });
    return out;
  };
  /** Whether the next request sends `reply` back with a message from the app after it. */
  const nudgedAfter = (n: number, replyText: string, calls: ToolCall[]): boolean => {
    const next = requests[n + 1];
    const items = next && isObj(next.record.request) ? readItems(next.record.request.items) : null;
    if (!next || !items) return false;
    for (const i of nudgesIn(items, next.no)) {
      // The model's turn the nudge answers: the assistant message before it, past its tool results.
      let j = i - 1;
      while (j >= 0 && items[j].kind === 'tool_result') j--;
      const prev = items[j];
      if (
        prev?.kind === 'assistant' &&
        prev.text === replyText &&
        prev.toolCalls.length === calls.length &&
        prev.toolCalls.every((c, k) => c.id === calls[k].id)
      )
        return true;
    }
    return false;
  };

  const lastTaught = requests.findLastIndex(taught);
  const turns: Turn[] = [];
  for (const [n, req] of requests.entries()) {
    const r = req.record;
    if (!taught(req)) {
      if (r.call === 'fixer') out.skippedFixer++;
      else out.skippedNotTeacher++;
      continue;
    }
    const requestIndex = num(r.requestIndex) ?? -1;
    const reasons: RejectReason[] = [];
    const reject = (code: RejectReason, line: number, message: string, callId?: string) => {
      if (!reasons.includes(code)) reasons.push(code);
      findings.push({ code, scope: 'request', ...at(line), requestIndex, ...(callId ? { callId } : {}), message });
    };
    let example: StudentExample | null = null;
    const turn: Turn = {
      line: req,
      requestIndex,
      step: num(r.step) ?? null,
      attempt: num(r.attempt) ?? 0,
      items: null,
      system: '',
      tools: null,
      toolsDigest: '',
      teacher: {},
      brief: null,
      reply: null,
      errored: false,
      succeeded: new Map(),
      reasons,
      example: null
    };
    turns.push(turn);
    try {
      example = exportRequest(n, req, reject, turn);
    } catch (e) {
      if (e instanceof InvalidStudentCall)
        reject('invalid_tool_call', req.no, 'A previous tool call cannot be rendered by the student template.', e.callId);
      else reject('unreadable_record', req.no, `The request could not be read: ${e instanceof Error ? e.message : String(e)}.`);
    }
    const all = [...new Set([...runReasons, ...reasons])];
    if (all.length || !example) out.rejected.push(all.length ? all : ['unsupported_teacher_record']);
    else {
      out.examples.push(example);
      turn.example = example;
    }
  }
  try {
    datasets();
  } catch (e) {
    // The run's own steps stand whatever becomes of its run datasets.
    delete out.router;
    delete out.trajectory;
    out.routerSkip = out.trajectorySkip = skip(
      'unreadable_run',
      lines[0].no,
      `The run's router example and trajectory could not be made: ${e instanceof Error ? e.message : String(e)}.`
    );
  }
  return out;

  /** A run dataset's reason for leaving the run out, with a finding to say where unless the steps' own findings do. */
  function skip(code: DatasetSkipReason, line: number, message: string): DatasetSkipReason {
    if (code !== 'unclean_run' && !findings.some((f) => f.code === code && f.line === line && f.message === message))
      findings.push({ code, scope: 'run', ...at(line), message });
    return code;
  }

  /**
   * The run's router example and trajectory (#5500), each only for a clean run: one the checks above kept whole, every
   * teacher request of it exported but a provider error that was retried, which left nothing in the conversation.
   */
  function datasets() {
    const exported = turns.filter((t) => t.example);
    const retried = (t: Turn) =>
      t.errored &&
      !t.reply &&
      t.step !== null &&
      t.reasons.every((r) => r === 'model_error') &&
      exported.some((k) => k.line.no > t.line.no && k.step === t.step);
    // A failed call requires a later recovery. A copied passage is always context only, even in the last turn.
    const mistake = (t: Turn) =>
      !t.example &&
      !!t.reply &&
      !!t.items &&
      !!t.tools &&
      !!t.system &&
      t.reasons.length > 0 &&
      t.reasons.every((r) => r === 'tool_error' || r === 'frontier_copy') &&
      (!t.reasons.includes('tool_error') || exported.some((k) => k.line.no > t.line.no));
    if (out.runRejected || !exported.length || !turns.every((t) => t.example || retried(t) || mistake(t))) {
      out.routerSkip = out.trajectorySkip = 'unclean_run';
      return;
    }
    const kept = turns.filter((t) => t.example || mistake(t));
    if (kept[0].teacher.toolMode === 'welcome') out.routerSkip = 'welcome';
    else if (kept.length > exported.length) out.routerSkip = 'masked_turns';
    else {
      const routed = routerExample(turns[0], kept);
      if (typeof routed === 'string') out.routerSkip = routed;
      else out.router = routed;
    }
    const trajectory = trajectoryExample(kept);
    if (typeof trajectory === 'string') out.trajectorySkip = trajectory;
    else out.trajectory = trajectory;
  }

  /** What the student saw before its first step, and the tools and groups the run went on to use. */
  function routerExample(first: Turn, kept: Turn[]): RouterExample | DatasetSkipReason {
    const steer = lines.find((l) => l.record.type === 'steer');
    if (steer) return skip('steered', steer.no, 'The author sent the run more words while it worked, which its first message lacks.');
    const items = first.items ?? [];
    const tools = first.tools ?? [];
    const editorContext = recordedEditorContext(items, askedText);
    if (editorContext === undefined)
      return skip('no_run_message', first.line.no, "The run's first request does not hold its own message as the app wraps it.");

    const menu = offeredGroups(tools.find((t) => t.name === 'request_tools'));
    const had = new Map(tools.map((t) => [t.name, t]));
    const firstOpen = new Set(strings(first.teacher.groups));
    const domains = isObj(first.teacher.operationGroups) ? first.teacher.operationGroups : undefined;
    const initialTypes = new Set(offeredOperationTypes(had.get('apply_operations')));
    const used = new Set<string>();
    const opened = new Set<string>();
    /** Each call that needs a group: the ways the steps show it could have had its tool (`fewestGroups`). */
    const needs: Array<{ ways: ToolGroup[][]; name: string; line: number }> = [];
    for (const t of kept)
      for (const c of t.reply?.calls ?? []) {
        const res = t.succeeded.get(c.id);
        if (!res) continue;
        if (c.name === 'request_tools') {
          for (const g of strings(resultContent(res.record.item)?.opened)) opened.add(g);
          continue;
        }
        used.add(c.name);
        // A call the first request's own tool already takes, as it took it then, needs no group.
        const tool = had.get(c.name);
        let args: unknown;
        try {
          args = JSON.parse(c.arguments);
        } catch {
          args = undefined;
        }
        const decoded = decodeToolArgs(c.name, args);
        if (tool && isObj(args) && schemas.check(tool.parameters, decoded) === null) continue;
        // Multiple groups widen one union. A style and a move can be opened together, but a color change
        // needs only the style domain. Count each newly required operation from the first offer separately.
        if (c.name === 'apply_operations' && domains && isObj(decoded) && Array.isArray(decoded.operations)) {
          const missing = new Set(
            decoded.operations.flatMap((op) => (isObj(op) && typeof op.type === 'string' && !initialTypes.has(op.type) ? [op.type] : []))
          );
          if (missing.size) {
            for (const type of missing) {
              const g = domains[type];
              const known = typeof g === 'string' && isGroup(g) && strings(t.teacher.groups).includes(g) && !firstOpen.has(g);
              needs.push({ ways: known ? [[g]] : [], name: c.name, line: res.no });
            }
            continue;
          }
        }
        // Else what the steps show gave it the tool as it needed it: on each step whose tool the call fits, the groups
        // open then that bring or change the tool, beyond those already open on the first. Any one such step's groups,
        // all opened, would have done; one group alone counts only where a step had it so.
        const ways: ToolGroup[][] = [];
        for (const u of turns) {
          const offer = u.tools?.find((x) => x.name === c.name);
          if (!offer || !isObj(args) || schemas.check(offer.parameters, decoded) !== null) continue;
          const operations = isObj(u.teacher.operationGroups) ? u.teacher.operationGroups : undefined;
          const way = strings(u.teacher.groups).filter(
            (g): g is ToolGroup => isGroup(g) && groupTools(g, operations).includes(c.name) && !firstOpen.has(g)
          );
          // A group another of them opens with it gave way to that one (an import opens the editor views).
          const own = way.filter((g) => !way.some((h) => h !== g && GROUP_IMPLIES[h]?.includes(g)));
          if (own.length) ways.push(own);
        }
        needs.push({ ways, name: c.name, line: res.no });
      }
    const unmet = needs.find((n) => !meets(n.ways, menu));
    if (unmet)
      return skip(
        'unlabelled_call',
        unmet.line,
        `${unmet.name} came from neither the run's first tools nor groups its first menu offered, so no pre-turn choice provides it.`
      );
    const cover = fewestGroups(
      needs.map((n) => n.ways),
      menu
    );

    return {
      input: {
        message: askedText,
        editorContext,
        toolMode: str(first.teacher.toolMode) ?? '',
        focused: first.teacher.focused === true,
        openGroups: strings(first.teacher.groups),
        tools: tools.map((t) => t.name),
        groups: menu.map((g) => ({ name: g, tools: strings((first.teacher.initialGroupTools as Record<string, unknown>)[g]) }))
      },
      labels: {
        toolsUsed: [...used].sort(),
        groupsNeeded: cover.groups,
        groupsNeededMinimal: cover.exact && needs.every((n) => n.ways.some((w) => w.length === 1 && meets([w], menu))),
        groupsOpened: [...opened].sort()
      },
      meta: {
        v: LEARNING_EXPORT_VERSION,
        source: { file, requestLine: first.line.no },
        conversationId,
        runId,
        studentModel: str(first.teacher.studentModel) ?? studentModel(target),
        frontierAccess: first.teacher.frontierAccess === true,
        frontierLevel: levelOf(first.teacher),
        toolsDigest: first.toolsDigest,
        outcome,
        steps: kept.length,
        repaired: kept.some((t) => t.example!.meta.repaired)
      }
    };
  }

  /** The run's kept steps as one conversation: each message once, and each step's own prompt where it differs. */
  function trajectoryExample(kept: Turn[]): TrajectoryExample | DatasetSkipReason {
    const messages: WireMessage[] = [];
    const systems: string[] = [];
    const toolSets: WireTool[][] = [];
    const setKeys: string[] = [];
    const union = new Map<string, WireTool>();
    const steps: TrajectoryTurn[] = [];
    const changed = (t: Turn) =>
      skip(
        'history_changed',
        t.line.no,
        "A request does not carry the run's earlier replies and results as they were, so its steps are no one conversation."
      );
    for (const t of kept) {
      const sent = wireMessages('', t.items!, target);
      if (sent.length < messages.length) return changed(t);
      // `messages` has no system message yet: index i is message i + 1 of the trajectory.
      const overrides: TrajectoryTurn['overrides'] = [];
      for (const [i, had] of messages.entries()) {
        const now = sent[i];
        // As sent, key order and all: a message whose keys came in another order is another prompt.
        if (JSON.stringify(had) === JSON.stringify(now)) continue;
        // Only the words of a message the app wrote may change: a user message, or a tool result's content.
        if (
          had.role !== now.role ||
          had.role === 'assistant' ||
          (had.role === 'tool' && now.role === 'tool' && had.tool_call_id !== now.tool_call_id)
        )
          return changed(t);
        overrides.push({ index: i + 1, message: now });
      }
      messages.push(
        ...sent.slice(messages.length),
        ...wireMessages('', [{ kind: 'assistant', text: t.reply!.text, toolCalls: t.reply!.calls }], target)
      );
      let system = systems.indexOf(t.system);
      if (system < 0) system = systems.push(t.system) - 1;
      const wired = wireTools(t.tools!, target);
      // Their order as sent: a schema's keys in another order is another prompt.
      const key = JSON.stringify(wired);
      let tools = setKeys.indexOf(key);
      if (tools < 0) {
        setKeys.push(key);
        tools = toolSets.push(wired) - 1;
      }
      for (const w of wired) union.set(w.function.name, w);
      const meta = t.example?.meta ?? { repaired: true, repairReasons: [] as RepairReason[] };
      steps.push({
        messageIndex: messages.length,
        requestIndex: t.requestIndex,
        step: t.step,
        attempt: t.attempt,
        system,
        tools,
        toolsDigest: t.toolsDigest,
        overrides,
        repaired: meta.repaired,
        repairReasons: meta.repairReasons,
        ...([...t.succeeded.values()].some(changedSite) ? { changedSite: true as const } : {}),
        lossWeight: t.example ? 1 : 0
      });
    }
    // The last step's calls, with what they did.
    const last = kept.at(-1)!;
    for (const c of last.reply!.calls) {
      const [item] = readItems([last.succeeded.get(c.id)?.record.item]) ?? [];
      if (item?.kind !== 'tool_result' || item.callId !== c.id)
        return skip('history_changed', last.line.no, `The result of the run's last call to ${c.name} cannot be read as that call's.`);
      messages.push(...wireMessages('', [item], target));
    }
    return {
      messages: [{ role: 'system', content: systems[steps[0].system] }, ...messages],
      tools: [...union.values()],
      systems,
      toolSets,
      turns: steps,
      meta: {
        v: LEARNING_EXPORT_VERSION,
        source: { file, firstLine: kept[0].line.no, lastLine: last.line.no, ...(consultations.length ? { consultations } : {}) },
        conversationId,
        runId,
        studentModel: str(kept[0].teacher.studentModel) ?? studentModel(target),
        toolMode: str(kept[0].teacher.toolMode) ?? '',
        ...trainingMeta(kept[0].teacher.toolMode),
        focused: kept[0].teacher.focused === true,
        // The budget and the actual source of the advice are separate from the teacher.
        frontierAccess: kept.some((t) => t.teacher.frontierAccess === true),
        frontierLevel: kept.map((t) => levelOf(t.teacher)).find((l) => l !== null) ?? null,
        frontierStandIn: standInOf(consults),
        ...(usesAstra ? { frontierModel: ASTRA } : {}),
        // The open model that taught, and the mode its model is listed for: a strong model's runs and a fast one's apart.
        teacher: isApprovedEndpoint(kept[0].teacher.endpoint)
          ? { host: kept[0].teacher.endpoint.host, model: kept[0].teacher.endpoint.model }
          : null,
        teacherMode: isApprovedEndpoint(kept[0].teacher.endpoint) ? teacherModeOf(kept[0].teacher.endpoint) : null,
        outcome,
        repaired: steps.some((t) => t.repaired),
        masked: steps.filter((t) => t.lossWeight === 0).length,
        ...briefsOf(kept)
      }
    };
  }

  function exportRequest(
    n: number,
    req: Line,
    reject: (code: RejectReason, line: number, message: string, callId?: string) => void,
    turn: Turn
  ): StudentExample | null {
    const r = req.record;
    const requestIndex = num(r.requestIndex) ?? -1;
    const attempt = num(r.attempt) ?? 0;
    const step = num(r.step) ?? null;
    // A step asked before, kept or not, makes this request a repeat of it.
    const repeated = step !== null && steps.has(step);
    if (step !== null) steps.add(step);
    // This request's lines: up to the next request of the run.
    const end = requests[n + 1]?.no ?? Infinity;
    const own = lines.filter((l) => l.no > req.no && l.no < end);
    const sameCall = (l: Line) => num(l.record.requestIndex) === requestIndex && (num(l.record.attempt) ?? 0) === attempt;
    const response = own.find((l) => l.record.type === 'response' && sameCall(l));
    const resends = own.filter((l) => l.record.type === 'resend' && sameCall(l));

    const teacher = isObj(r.teacher) ? r.teacher : {};
    const student = isObj(r.student) ? r.student : {};
    const request = isObj(r.request) ? r.request : {};
    const items = readItems(request.items);
    const sent = readTools(request.tools);
    // The student's tools (#5498): the example offers them, and the teacher's calls are held to them.
    const tools = readTools(student.tools);
    const studentSystem = str(student.system);
    Object.assign(turn, {
      items,
      tools,
      system: studentSystem ?? '',
      toolsDigest: str(student.toolsDigest) ?? '',
      teacher,
      brief: briefIn(str(request.system) ?? '')
    });
    if (
      teacher.v !== TEACHER_RECORD_VERSION ||
      teacher.target !== target ||
      teacher.studentModel !== studentModel(target) ||
      !studentSystem?.trim() ||
      !items ||
      !sent ||
      !tools ||
      typeof teacher.frontierAccess !== 'boolean' ||
      // The flag says what the request offered: consult_frontier, to both models, and only to the hosted student.
      teacher.frontierAccess !== tools.some((t) => t.name === 'consult_frontier') ||
      teacher.frontierAccess !== sent.some((t) => t.name === 'consult_frontier') ||
      (teacher.frontierAccess && target !== 'siteorigin') ||
      // The level is the one the student's own system message told it, and only with access.
      (teacher.frontierAccess ? !FRONTIER_LEVELS.includes(teacher.frontierLevel as FrontierLevel) : teacher.frontierLevel !== null) ||
      teacher.frontierLevel !== frontierLevelOf(studentSystem ?? '') ||
      !validGroupTools(teacher) ||
      !PROVENANCE.every((k) => Array.isArray(teacher[k]) && teacher[k].every((g) => typeof g === 'string'))
    )
      reject(
        'unsupported_teacher_record',
        req.no,
        `Expected teacher record version ${TEACHER_RECORD_VERSION} for ${target}, including group origins, student instructions, items and tools.`
      );
    else if (teacher.toolsDigest !== toolsDigest(sent))
      reject('tools_digest_mismatch', req.no, "The request's tools are not the ones its teacher block's digest names.");
    else if (student.toolsDigest !== toolsDigest(tools))
      reject('tools_digest_mismatch', req.no, "The student's tools are not the ones its student block's digest names.");
    else if (!sameOffer(sent, tools))
      reject(
        'tools_digest_mismatch',
        req.no,
        'The teacher was sent other tools, or another request_tools menu, than the student would have been.'
      );
    if (items?.some(pictured)) reject('image_dependent', req.no, 'The request shows pictures, whose bytes were not recorded.');

    const reply = response && isObj(response.record.reply) ? response.record.reply : null;
    if (!response) reject('incomplete_reply', req.no, 'The request has no recorded response.');
    else if (isObj(response.record.error)) {
      if (response.record.error.noVision === true)
        reject('image_dependent', response.no, 'The request was refused for its pictures, as the student would refuse it.');
      else reject('model_error', response.no, `The model answered with an error: ${str(response.record.error.message) ?? 'unknown'}.`);
    } else if (!reply) reject('incomplete_reply', response.no, 'The response ended without an answer.');

    const replyText = str(reply?.text) ?? '';
    const calls = Array.isArray(reply?.toolCalls) && reply.toolCalls.every(isCall) ? (reply.toolCalls as ToolCall[]) : [];
    const stopReason = str(reply?.stopReason) ?? '';
    turn.errored = !!response && isObj(response.record.error);
    if (reply) turn.reply = { text: replyText, calls };
    if (reply && response) {
      if (advice.some((a) => a.line < req.no && a.copied(replyText, calls)))
        reject('frontier_copy', response.no, 'An editor reply reproduced frontier advice. It is context only.');
      if (!Array.isArray(reply.toolCalls) || calls.length !== reply.toolCalls.length)
        reject('invalid_tool_call', response.no, "The reply's tool calls are not a list of calls with an ID, name and arguments.");
      if (stopReason === 'max_tokens') reject('truncated_reply', response.no, 'The reply was cut off at its output cap.');
      else if (stopReason === 'refusal') reject('refused_reply', response.no, 'The model refused.');
      else if (stopReason !== 'end' && stopReason !== 'tool_use')
        reject('unfinished_reply', response.no, `The reply ended "${stopReason}".`);
      else if (!replyText.trim() && !calls.length) reject('empty_reply', response.no, 'The reply has neither text nor tool calls.');
      else if (stopReason === 'tool_use' && !calls.length)
        reject('unfinished_reply', response.no, 'The reply stopped for tool calls but made none.');

      // Each call against the tools the student would have been offered, as it would be held to them.
      const offered = new Map((tools ?? []).map((t) => [t.name, t]));
      const ids = new Set<string>();
      for (const c of calls) {
        if (!c.id.trim() || !c.name.trim())
          reject('invalid_tool_call', response.no, 'The reply contains a blank tool name or call ID.', c.id);
        if (ids.has(c.id)) reject('invalid_tool_call', response.no, `The call ID ${c.id} is used twice in the reply.`, c.id);
        ids.add(c.id);
        const tool = offered.get(c.name);
        if (!tool) {
          // Without the student's tools, already rejected above, no call can be weighed against them.
          if (tools) reject('invalid_tool_call', response.no, `${c.name} is not a tool the student was offered.`, c.id);
          continue;
        }
        let args: unknown;
        try {
          args = JSON.parse(c.arguments);
        } catch {
          reject('invalid_tool_call', response.no, `The arguments to ${c.name} are not JSON.`, c.id);
          continue;
        }
        if (!isObj(args)) {
          reject('invalid_tool_call', response.no, `The arguments to ${c.name} are not a JSON object.`, c.id);
          continue;
        }
        // As the app reads them: a list or object sent as JSON text is decoded first, as runTool does.
        const wrong = schemas.check(tool.parameters, decodeToolArgs(c.name, args));
        if (wrong) reject('invalid_tool_call', response.no, `The call to ${c.name} does not fit the tool's schema: ${wrong}.`, c.id);
      }

      // What each call did, from its one result: the same call (ID, name and arguments) recorded after the reply,
      // before the next request.
      for (const c of calls) {
        const found = own.filter((l) => {
          const call = l.record.call;
          return (
            l.no > response.no &&
            l.record.type === 'tool_result' &&
            isCall(call) &&
            call.id === c.id &&
            call.name === c.name &&
            call.arguments === c.arguments
          );
        });
        const res = found[0];
        if (found.length !== 1 || !isObj(res.record.item)) {
          reject(
            'missing_tool_result',
            response.no,
            found.length > 1 ? `The call to ${c.name} has more than one recorded result.` : `The call to ${c.name} has no recorded result.`,
            c.id
          );
          continue;
        }
        if (res.record.ok !== true) {
          const err = isObj(res.record.error) ? res.record.error : {};
          reject(
            'tool_error',
            res.no,
            `The call to ${c.name} failed${typeof err.code === 'string' ? ` (${err.code})` : ''}: ${str(err.message) ?? 'no message'}.`,
            c.id
          );
          continue;
        }
        turn.succeeded.set(c.id, res);
        const result = resultContent(res.record.item);
        if (result?.alreadyApplied === true)
          reject('nudged_reply', res.no, 'The reply repeated a selection edit that had already succeeded.', c.id);
        const compiled = compileState(c.name, result);
        if (compiled === 'errors')
          reject('compile_error', res.no, 'The source patch applied, but components did not build afterwards.', c.id);
        else if (compiled === 'unknown')
          reject('compile_unverified', res.no, "The source patch's result was cut short, so whether it built cannot be read.", c.id);
      }
      if (nudgedAfter(n, replyText, calls))
        reject(
          'nudged_reply',
          response.no,
          'The app sent this reply back with a message of its own, so the run did not take it as it was.'
        );
      // The run's last answer, after the app sent one back: the run may have kept the earlier one instead.
      const kept = outcomes.length === 1 && isObj(outcomes[0].record.message) ? str(outcomes[0].record.message.text) : undefined;
      if (
        n === lastTaught &&
        !calls.length &&
        items &&
        nudgesIn(items, req.no).length &&
        kept !== undefined &&
        kept.trim() !== replyText.trim()
      )
        reject('replaced_reply', response.no, 'The run kept another answer than this one, which it gave after a message from the app.');
    }

    // A rolled-back attempt: everything before the run's last handoff.
    if (lastEscalate && req.no < lastEscalate.no)
      reject('rolled_back', req.no, 'The run was handed to another model, which took back what this request did.');

    if (turn.reasons.length || !response || !reply || !items || !tools || !studentSystem?.trim()) return null;

    const repairReasons: RepairReason[] = [];
    if (attempt > 0) repairReasons.push('retry');
    if (resends.length) repairReasons.push('resend');
    if (repeated) repairReasons.push('step_repeated');
    if (items.some((it) => it.kind === 'tool_result' && it.isError)) repairReasons.push('after_tool_error');
    if (items.some((it) => it.kind === 'tool_result' && compileState(it.name, resultContent(it)) === 'errors'))
      repairReasons.push('after_compile_error');
    if (nudgesIn(items, req.no).length) repairReasons.push('app_nudge');

    const messages = wireMessages(studentSystem, [...items, { kind: 'assistant', text: replyText, toolCalls: calls }], target);
    return {
      messages,
      tools: wireTools(tools, target),
      meta: {
        v: LEARNING_EXPORT_VERSION,
        targetMessageIndex: messages.length - 1,
        source: { file, requestLine: req.no, responseLine: response.no },
        conversationId,
        runId,
        requestIndex,
        step,
        attempt,
        ...(typeof r.guest === 'string' ? { guest: r.guest } : {}),
        provider: str(r.provider) ?? '',
        model: str(r.model) ?? '',
        studentModel: studentModel(target),
        target,
        toolMode: str(teacher.toolMode) ?? '',
        ...trainingMeta(teacher.toolMode),
        focused: teacher.focused === true,
        frontierAccess: teacher.frontierAccess === true,
        frontierLevel: levelOf(teacher),
        groups: strings(teacher.groups),
        toolsDigest: str(student.toolsDigest) ?? '',
        teacherToolsDigest: str(teacher.toolsDigest) ?? '',
        wordsOpenedGroups: strings(teacher.wordsOpenedGroups),
        branchGroups: strings(teacher.branchGroups),
        viewGroups: strings(teacher.viewGroups),
        requestedGroups: strings(teacher.requestedGroups),
        initialMenu: strings(teacher.initialMenu),
        outcome,
        stopReason,
        repaired: repairReasons.length > 0,
        repairReasons
      }
    };
  }
}

/** The report in plain words, for a terminal or a summary file. */
export function formatExportReport(report: ExportReport): string {
  const t = report.totals;
  const out: string[] = [
    `Teacher export for ${report.studentModel}`,
    '',
    `Files read: ${t.files}, with ${t.lines} lines (${t.unreadableLines} unreadable).`,
    `Teacher runs: ${t.runs}, of which ${t.rejectedRuns} were rejected whole.`,
    `Teacher requests: ${t.teacherRequests}. Exported: ${t.exported} (first-pass clean: ${t.firstPass}, repaired: ${t.repaired}). Rejected: ${t.rejected}.`,
    `Not exported, as no teacher turn: ${t.skippedFixer} code fix requests, ${t.skippedNotTeacher} requests recorded without teacher mode.`,
    `Router examples: ${t.routerExamples}. Trajectories: ${t.trajectories}. Each is one clean run.`
  ];
  const list = (title: string, counts: Record<string, number | undefined>) => {
    const rows = Object.entries(counts).filter((e): e is [string, number] => !!e[1]);
    if (!rows.length) return;
    out.push('', title);
    for (const [k, v] of rows.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) out.push(`  ${k}: ${v}`);
  };
  list('Rejected requests by reason:', report.rejectedBy);
  list('Repaired examples by reason:', report.repairedBy);
  list('Runs with no router example, by reason:', report.routerSkippedBy);
  list('Runs with no trajectory, by reason:', report.trajectorySkippedBy);
  if (report.findings.length) {
    out.push('', 'Findings:');
    for (const f of report.findings) {
      const where = [
        `${f.file}:${f.line}`,
        f.runId && `run ${f.runId}`,
        f.requestIndex !== undefined && `request ${f.requestIndex}`,
        f.callId && `call ${f.callId}`
      ]
        .filter(Boolean)
        .join(', ');
      out.push(`  [${f.code}] ${where}: ${f.message}`);
    }
  }
  return out.join('\n') + '\n';
}

const isGroup = (g: string): g is ToolGroup => (TOOL_GROUPS as readonly string[]).includes(g);

/** The groups `chosen` opens: each, and those it opens with it (an import opens the editor views). */
const opens = (chosen: readonly ToolGroup[]) => new Set(chosen.flatMap((g) => [g, ...(GROUP_IMPLIES[g] ?? [])]));

/** Whether opening `chosen` meets the need: every group of one of its ways is open. */
const meets = (ways: readonly ToolGroup[][], chosen: readonly ToolGroup[]) => {
  const open = opens(chosen);
  return ways.some((w) => w.every((g) => open.has(g)));
};

/** Past this many groups that could help, the search for the fewest would try too many sets: a greedy cover instead. */
const EXACT_GROUPS = 16;

/**
 * The fewest groups, in `order`, that meet every need: the first such set by size, then by `order`, so a tie goes to
 * the groups the menu offers first. Every need must be one `order` meets. With more than EXACT_GROUPS groups that could
 * help, a cover that is enough but may not be the fewest (`exact` false): each step the group meeting the most needs
 * left, then any group no longer needed dropped.
 */
export function fewestGroups(needs: readonly ToolGroup[][][], order: readonly ToolGroup[]): { groups: ToolGroup[]; exact: boolean } {
  // A group that opens none of a way's groups never helps.
  const pool = order.filter((g) => {
    const open = opens([g]);
    return needs.some((ways) => ways.some((w) => w.some((x) => open.has(x))));
  });
  const all = (chosen: readonly ToolGroup[]) => needs.every((ways) => meets(ways, chosen));
  if (pool.length > EXACT_GROUPS) {
    const chosen: ToolGroup[] = [];
    while (!all(chosen)) {
      const left = needs.filter((ways) => !meets(ways, chosen));
      const gain = (g: ToolGroup) => left.filter((ways) => meets(ways, [...chosen, g])).length;
      const best = pool
        .filter((g) => !chosen.includes(g))
        .reduce<ToolGroup | null>((b, g) => (b === null || gain(g) > gain(b) ? g : b), null);
      // No one group meets a need alone (its ways each take several): a group that opens one still missing from the
      // first way `order` meets.
      const way = left[0].find((w) => meets([w], order))!;
      const missing = way.find((x) => !opens(chosen).has(x));
      const next =
        best !== null && gain(best) > 0 ? best : pool.find((g) => !chosen.includes(g) && missing !== undefined && opens([g]).has(missing));
      if (!next) break;
      chosen.push(next);
    }
    // Then each group no longer needed dropped, one at a time, so two that each cover for the other do not both go.
    let groups = chosen;
    for (const g of [...chosen].reverse()) if (all(groups.filter((h) => h !== g))) groups = groups.filter((h) => h !== g);
    return { groups: order.filter((g) => groups.includes(g)), exact: false };
  }
  const choose = (start: number, k: number, chosen: ToolGroup[]): ToolGroup[] | null => {
    if (!k) return all(chosen) ? chosen : null;
    for (let i = start; i <= pool.length - k; i++) {
      const found = choose(i + 1, k - 1, [...chosen, pool[i]]);
      if (found) return found;
    }
    return null;
  };
  for (let k = 0; k <= pool.length; k++) {
    const found = choose(0, k, []);
    if (found) return { groups: found, exact: true };
  }
  return { groups: pool, exact: true };
}

/** What applying the judge's verdicts (learning-judge.ts) made of an export. */
export interface VerdictSummary {
  /** Runs with a trajectory, and what became of them. */
  runs: number;
  kept: number;
  rerun: number;
  dropped: number;
  /** No verdict for the run, or one made for another export of it or an older rubric: left out until judged. */
  unjudged: number;
  stale: number;
  /** Steps kept as context with no weight because the judge found them wasted. */
  maskedSteps: number;
  /** Runs left out because they gave no trajectory, so could not be judged. */
  withoutTrajectory: number;
}

/** Why a candidate run is absent from the training files, using the export's effective verdict. */
export interface VerdictExclusion {
  conversationId: string;
  runId: string;
  reason: 'unjudged' | 'stale' | 'rerun' | 'drop' | 'no_trajectory';
  detail: string;
}

/** A run to teach again: its request and the hint for the teacher's next attempt (TEACHER_ENV.note). */
export interface RerunRequest {
  runId: string;
  conversationId: string;
  request: string;
  hint: string;
}

/**
 * The export as training data: only runs the judge kept (a verdict for this very trajectory, under this rubric), each
 * trajectory step the judge found wasted kept with no weight, and their per-step examples and router examples without
 * those steps. Every run not judged, judged on another export of it, or not kept is left out.
 */
export function applyVerdicts(
  result: ExportRows,
  verdicts: readonly VerdictRecord[]
): Pick<ExportResult, 'examples' | 'routerExamples' | 'trajectories'> & {
  summary: VerdictSummary;
  reruns: RerunRequest[];
  exclusions: VerdictExclusion[];
} {
  // A run is its conversation's: the same run ID in two recordings is two runs.
  const key = (m: { conversationId: string; runId: string }) => `${m.conversationId}\u0000${m.runId}`;
  const byRun = new Map<string, VerdictRecord[]>();
  for (const v of verdicts) byRun.set(key(v), [...(byRun.get(key(v)) ?? []), v]);
  const summary: VerdictSummary = { runs: 0, kept: 0, rerun: 0, dropped: 0, unjudged: 0, stale: 0, maskedSteps: 0, withoutTrajectory: 0 };
  const reruns: RerunRequest[] = [];
  const exclusions: VerdictExclusion[] = [];
  const exclude = (
    { conversationId, runId }: Pick<VerdictExclusion, 'conversationId' | 'runId'>,
    reason: VerdictExclusion['reason'],
    detail: string
  ) => exclusions.push({ conversationId, runId, reason, detail });
  const trajectories: TrajectoryExample[] = [];
  /** The requests of each kept run that are trained, by run. */
  const trained = new Map<string, Set<number>>();
  const masked = new Set<string>();
  for (const t of result.trajectories) {
    summary.runs++;
    const all = byRun.get(key(t.meta));
    if (!all) {
      summary.unjudged++;
      exclude(t.meta, 'unjudged', 'No verdict yet.');
      continue;
    }
    // The latest verdict on this very trajectory, under this rubric, whose answer reads as the judge's reply does: the
    // run is decided again from that answer and the checks made in code, never from the file's decision as written.
    const model = latestVerdict(t, all)?.consensus;
    if (!model) {
      summary.stale++;
      exclude(t.meta, 'stale', 'No valid pair of reviews for this trajectory and rubric from an approved judge.');
      continue;
    }
    const decided = combineVerdict(t, model, codedChecks(t));
    if (decided.final !== 'keep') {
      const issues = model.issues.map((i) => `${i.code}: ${i.note}`);
      if (decided.hint) issues.push(decided.hint);
      if (decided.final === 'drop' && model.verdict === 'keep') issues.push('All trainable steps were marked wasted.');
      exclude(t.meta, decided.final, issues.join(' ') || 'The judge gave no explanation.');
      if (decided.final === 'rerun') {
        summary.rerun++;
        reruns.push({ runId: t.meta.runId, conversationId: t.meta.conversationId, request: runRequest(t), hint: decided.hint });
      } else summary.dropped++;
      continue;
    }
    summary.kept++;
    const mask = new Set(decided.mask);
    const turns = t.turns.map((s, i) => (mask.has(i + 1) && s.lossWeight === 1 ? { ...s, lossWeight: 0 as const } : s));
    const newlyMasked = turns.filter((s, i) => s.lossWeight !== t.turns[i].lossWeight).length;
    summary.maskedSteps += newlyMasked;
    if (newlyMasked || t.meta.masked) masked.add(key(t.meta));
    trained.set(key(t.meta), new Set(turns.filter((s) => s.lossWeight === 1).map((s) => s.requestIndex)));
    trajectories.push({ ...t, turns, meta: { ...t.meta, masked: turns.filter((s) => s.lossWeight === 0).length } });
  }
  const judged = new Set(result.trajectories.map((t) => key(t.meta)));
  const missing = new Map(result.examples.filter((e) => !judged.has(key(e.meta))).map((e) => [key(e.meta), e.meta]));
  summary.withoutTrajectory = missing.size;
  for (const meta of missing.values()) exclude(meta, 'no_trajectory', 'No complete trajectory to judge. See the recording findings.');
  return {
    examples: result.examples.filter((e) => trained.get(key(e.meta))?.has(e.meta.requestIndex)),
    routerExamples: result.routerExamples.filter((r) => trained.has(key(r.meta)) && !masked.has(key(r.meta))),
    trajectories,
    summary,
    exclusions,
    reruns
  };
}
