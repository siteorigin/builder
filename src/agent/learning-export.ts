/**
 * Offline validation and export of teacher-mode recordings (#4922): learning mode's JSONL files (#1566, #4919,
 * docs/learning-mode.md) read back and turned into fine-tuning examples for the hosted SiteOrigin AI model's native
 * tool calling (siteorigin.ts, OpenAI-style chat completions with function tools).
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
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { canonicalJson } from '@catalogue/starter-mark';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { wireMessages, wireTools, type WireMessage, type WireTool } from './siteorigin';
import { TEACHER_RECORD_VERSION, toolsDigest } from './teacher';
import {
  ASK_LOCATE_NUDGE,
  ASK_REPEAT_NUDGE,
  REBUILD_NUDGE,
  STEERED_NUDGE,
  UNAPPLIED_EDIT_CHECK,
  UNAPPLIED_EDIT_NUDGE
} from './orchestrator-prompts';
import { decodeToolArgs } from './tools';
import type { CanonicalItem, ToolCall, ToolDefinition } from './types';

/** The version of an exported example's `meta` and of the report: raised whenever their fields, or what they mean, change. */
export const LEARNING_EXPORT_VERSION = 2;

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
 */
export type RejectReason =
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
  | 'ambiguous_run';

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

/** Something the exporter found: where, and what. */
export interface ExportFinding {
  code: RejectReason;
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

export interface HostedExampleMeta {
  v: typeof LEARNING_EXPORT_VERSION;
  source: { file: string; requestLine: number; responseLine: number };
  conversationId: string;
  runId: string;
  requestIndex: number;
  step: number | null;
  attempt: number;
  guest?: string;
  /** The teacher that answered. */
  provider: string;
  model: string;
  /** The model the example trains, and the teacher block it was recorded with. */
  studentModel: string;
  target: string;
  toolMode: string;
  focused: boolean;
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

/** One fine-tuning example in the hosted model's wire format: its messages, ending with the reply, and its tools. */
export interface HostedExample {
  messages: WireMessage[];
  tools: WireTool[];
  meta: HostedExampleMeta;
}

export interface ExportReport {
  v: typeof LEARNING_EXPORT_VERSION;
  target: string;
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
  };
  /** Rejected teacher requests by reason, each request counted once for each of its reasons. */
  rejectedBy: Partial<Record<RejectReason, number>>;
  /** Exported examples by repair reason. */
  repairedBy: Partial<Record<RepairReason, number>>;
  files: Array<{ file: string; lines: number; teacherRequests: number; exported: number; rejected: number }>;
  findings: ExportFinding[];
}

export interface ExportResult {
  examples: HostedExample[];
  report: ExportReport;
}

type Line = { no: number; record: Rec };
type Rec = Record<string, unknown> & { type: string; conversationId: string };

const OK_OUTCOMES = new Set(['completed', 'no-changes']);
/** The final checks' build line when the run passed it (orchestrator.ts buildChecks). */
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

/**
 * Validates every recording and exports the examples that pass, with a report of everything left out and why.
 * Records are read in each file's order; a run's later records (its outcome, an undo) decide its earlier requests.
 */
export function exportHostedTeacher(inputs: readonly LearningInput[]): ExportResult {
  const findings: ExportFinding[] = [];
  const examples: HostedExample[] = [];
  const rejectedBy: ExportReport['rejectedBy'] = {};
  const repairedBy: ExportReport['repairedBy'] = {};
  const totals: ExportReport['totals'] = {
    files: inputs.length,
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
    skippedNotTeacher: 0
  };
  const schemas = new SchemaCheck();

  // Every file's runs, keyed by conversation and run, in the order their first record appears.
  const parsed = inputs.map((input) => ({ input, lines: 0, runs: new Map<string, Line[]>() }));
  const filesOfRun = new Map<string, Set<string>>();
  for (const p of parsed) {
    const raw = typeof p.input.jsonl === 'string' ? p.input.jsonl.split('\n') : [...p.input.jsonl];
    // A file ends with a newline: the empty text after it is no line.
    if (raw.at(-1) === '') raw.pop();
    p.lines = raw.length;
    totals.lines += raw.length;
    raw.forEach((text, i) => {
      const no = i + 1;
      if (!text.trim()) return;
      let record: unknown;
      try {
        record = JSON.parse(text);
      } catch {
        totals.unreadableLines++;
        findings.push({
          code: 'unreadable_line',
          scope: 'line',
          file: p.input.file,
          line: no,
          message: 'The line is not JSON (cut off part way?).'
        });
        return;
      }
      if (!isObj(record) || typeof record.type !== 'string' || typeof record.conversationId !== 'string') {
        totals.unreadableLines++;
        findings.push({
          code: 'unreadable_record',
          scope: 'line',
          file: p.input.file,
          line: no,
          message: 'The line is not a learning record.'
        });
        return;
      }
      const runId = str(record.runId);
      if (!runId) {
        // A header, or a code fix's lines, which belong to no chat run: a code fix's requests are only counted.
        if (record.type === 'request' && record.call === 'fixer') totals.skippedFixer++;
        return;
      }
      const key = `${record.conversationId}\u0000${runId}`;
      let run = p.runs.get(key);
      if (!run) p.runs.set(key, (run = []));
      run.push({ no, record: record as Rec });
      let files = filesOfRun.get(key);
      if (!filesOfRun.has(key)) filesOfRun.set(key, (files = new Set()));
      files!.add(p.input.file);
    });
  }

  const fileStats: ExportReport['files'] = [];
  for (const p of parsed) {
    const stat = { file: p.input.file, lines: p.lines, teacherRequests: 0, exported: 0, rejected: 0 };
    fileStats.push(stat);
    for (const [key, lines] of p.runs) {
      let out: RunExport;
      try {
        out = exportRun(p.input.file, lines, (filesOfRun.get(key)?.size ?? 1) > 1, schemas);
      } catch (e) {
        // One damaged run never stops the rest of the export.
        totals.runs++;
        totals.rejectedRuns++;
        findings.push({
          code: 'unreadable_record',
          scope: 'run',
          file: p.input.file,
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
  }
  return {
    examples,
    report: {
      v: LEARNING_EXPORT_VERSION,
      target: 'siteorigin',
      studentModel: SITEORIGIN_AI_MODEL.id,
      totals,
      rejectedBy,
      repairedBy,
      files: fileStats,
      findings
    }
  };
}

interface RunExport {
  examples: HostedExample[];
  /** Each rejected teacher request's reasons. */
  rejected: RejectReason[][];
  findings: ExportFinding[];
  runRejected: boolean;
  skippedFixer: number;
  skippedNotTeacher: number;
}

function exportRun(file: string, lines: Line[], ambiguous: boolean, schemas: SchemaCheck): RunExport {
  const first = lines[0].record;
  const conversationId = first.conversationId;
  const runId = str(first.runId)!;
  const findings: ExportFinding[] = [];
  const at = (line: number) => ({ file, line, conversationId, runId });

  const requests = lines.filter((l) => l.record.type === 'request');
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
  if (ambiguous) runFinding('ambiguous_run', lines[0].no, 'This run has records in more than one file, so they cannot be put in order.');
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
  const landed = results.find(
    (l) =>
      after(l) &&
      l.record.mutated === true &&
      !(
        Array.isArray(l.record.ops) &&
        l.record.ops.length > 0 &&
        l.record.ops.every((o) => isObj(o) && typeof o.type === 'string' && o.type.startsWith('task.'))
      )
  );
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
    let example: HostedExample | null = null;
    try {
      example = exportRequest(n, req, reject);
    } catch (e) {
      reject('unreadable_record', req.no, `The request could not be read: ${e instanceof Error ? e.message : String(e)}.`);
    }
    const all = [...new Set([...runReasons, ...reasons])];
    if (all.length || !example) out.rejected.push(all.length ? all : ['unsupported_teacher_record']);
    else out.examples.push(example);
  }
  return out;

  function exportRequest(
    n: number,
    req: Line,
    reject: (code: RejectReason, line: number, message: string, callId?: string) => void
  ): HostedExample | null {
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
    if (
      teacher.v !== TEACHER_RECORD_VERSION ||
      teacher.target !== 'siteorigin' ||
      !studentSystem?.trim() ||
      !items ||
      !sent ||
      !tools ||
      !PROVENANCE.every((k) => Array.isArray(teacher[k]) && teacher[k].every((g) => typeof g === 'string'))
    )
      reject(
        'unsupported_teacher_record',
        req.no,
        `The request's teacher record is not one this exporter reads (teacher block version ${TEACHER_RECORD_VERSION} for siteorigin with where its groups came from, a student system message and tools, items and tools).`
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
    if (reply && response) {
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
        const compiled = compileState(c.name, resultContent(res.record.item));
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

    if (!response || !reply || !items || !tools || !studentSystem?.trim()) return null;

    const repairReasons: RepairReason[] = [];
    if (attempt > 0) repairReasons.push('retry');
    if (resends.length) repairReasons.push('resend');
    if (repeated) repairReasons.push('step_repeated');
    if (items.some((it) => it.kind === 'tool_result' && it.isError)) repairReasons.push('after_tool_error');
    if (items.some((it) => it.kind === 'tool_result' && compileState(it.name, resultContent(it)) === 'errors'))
      repairReasons.push('after_compile_error');
    if (nudgesIn(items, req.no).length) repairReasons.push('app_nudge');

    return {
      messages: wireMessages(studentSystem, [...items, { kind: 'assistant', text: replyText, toolCalls: calls }]),
      tools: wireTools(tools),
      meta: {
        v: LEARNING_EXPORT_VERSION,
        source: { file, requestLine: req.no, responseLine: response.no },
        conversationId,
        runId,
        requestIndex,
        step,
        attempt,
        ...(typeof r.guest === 'string' ? { guest: r.guest } : {}),
        provider: str(r.provider) ?? '',
        model: str(r.model) ?? '',
        studentModel: str(teacher.studentModel) ?? SITEORIGIN_AI_MODEL.id,
        target: 'siteorigin',
        toolMode: str(teacher.toolMode) ?? '',
        focused: teacher.focused === true,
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
    `Hosted teacher export for ${report.studentModel}`,
    '',
    `Files read: ${t.files}, with ${t.lines} lines (${t.unreadableLines} unreadable).`,
    `Teacher runs: ${t.runs}, of which ${t.rejectedRuns} were rejected whole.`,
    `Teacher requests: ${t.teacherRequests}. Exported: ${t.exported} (first-pass clean: ${t.firstPass}, repaired: ${t.repaired}). Rejected: ${t.rejected}.`,
    `Not exported, as no teacher turn: ${t.skippedFixer} code fix requests, ${t.skippedNotTeacher} requests recorded without teacher mode.`
  ];
  const list = (title: string, counts: Record<string, number | undefined>) => {
    const rows = Object.entries(counts).filter((e): e is [string, number] => !!e[1]);
    if (!rows.length) return;
    out.push('', title);
    for (const [k, v] of rows.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) out.push(`  ${k}: ${v}`);
  };
  list('Rejected requests by reason:', report.rejectedBy);
  list('Repaired examples by reason:', report.repairedBy);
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
