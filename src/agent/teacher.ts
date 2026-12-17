/**
 * Teacher mode (#4919): an open model answers chats as one of SiteOrigin Studio's students would receive them, so
 * learning mode (#1566) records turns to fine-tune that model on. The run is held to the chosen student's contract: its
 * capabilities (window, output cap, no pictures, and the fine-tuned profile's tools in their short descriptions with
 * an editor context written without indentation), request_tools for its domains, and the budget its requests are
 * fitted to. Only the system message and the tools' words differ: the teacher is sent the full instructions for the
 * tools it has, their parameters with their descriptions (#5499), and request_tools naming what each group it offers is
 * for, and each request's record keeps beside them the short system message and the tools the student would have been
 * sent from the same project state (#5498).
 *
 * Only an open model on a host listed in @shared/teacher-endpoints teaches, opened by the main process from the launch's
 * own settings (never Settings, and never OpenAI or Anthropic, whose terms forbid training a model that could stand in
 * for theirs on their outputs). A run on any other model, or a code fix, is recorded as usual.
 */
import { teacherRunbook, type GuideContext } from './teacher-runbook';
import { frontierLevelOf, type FrontierLevel } from './frontier-consult';
import { isApprovedEndpoint, type TeacherEndpointId } from '@shared/teacher-endpoints';
import { canonicalJson } from '@catalogue/starter-mark';
import { sha256Hex } from '@shared/sha256';
import { studentModel, type TeacherTarget } from '@shared/ai-students';
import { deviceCapabilities } from './on-device';
import { noVisionMessage } from './models';
import { siteOriginCapabilities } from './siteorigin';
import { offeredGroups, requestToolsTool } from './tool-groups';
import type { CanonicalModelRequest, ModelCapabilities, ModelEvent, ToolDefinition } from './types';

export { type TeacherTarget, studentModel, TEACHER_TARGETS, isTeacherTarget } from '@shared/ai-students';

/** The version of a request record's `teacher` block: raised whenever its fields, or what they mean, change. */
export const TEACHER_RECORD_VERSION = 6;

/**
 * The target a run teaches for, or null: only a run whose adapter the main process opened for the launch's teacher
 * (`teacher`, an open model on a listed host) teaches. The same model reached through Settings never does.
 */
export function teacherFor(target: TeacherTarget | null | undefined, opened: { teacher?: TeacherEndpointId }): TeacherTarget | null {
  return target && isApprovedEndpoint(opened.teacher) ? target : null;
}

export const REVIEW_NOTE_PREFIX = 'An earlier attempt at this request was reviewed. Keep this in mind: ';

/** Append private guidance after the original stable prefix. Only the latest review supplies a retry note. */
export function withTeacherNote<S extends { text: string }>(system: S, note: string | null | undefined, guide?: GuideContext): S {
  if (!guide && !note) return system;
  let text = system.text;
  if (guide) text += '\n\n' + teacherRunbook(guide);
  if (note) text += `\n\n<teacher_note>\n${REVIEW_NOTE_PREFIX}${note}\n</teacher_note>`;
  return { ...system, text };
}

/** What a teacher run's model is taken to be able to do: its target's capabilities, whatever the teacher's own. */
export function teacherCapabilities(target: TeacherTarget): ModelCapabilities {
  if (target === 'siteorigin') return siteOriginCapabilities();
  return deviceCapabilities();
}

/**
 * The tools a request offers, as one digest: SHA-256 of the canonical JSON (object keys sorted, absent values left
 * out) of each tool's `[name, description, parameters]`, in the order they were offered. It describes the request as
 * SiteOrigin Studio made it, before a provider's adapter writes the schemas in its own form.
 */
export function toolsDigest(tools: readonly ToolDefinition[]): string {
  return `sha256:${sha256Hex(canonicalJson(tools.map((t) => [t.name, t.description, t.parameters])))}`;
}

/**
 * The tools a teacher is sent for the student's `tools`, made from the run's own `full` tools: the same tools, in the
 * same order, with the same short descriptions, but each with its parameters' descriptions (#5499), which the student
 * is sent without (minimalTool), and request_tools naming what each group it offers is for (#5498). The student's
 * fine-tuning teaches it what the fields and groups mean; the frontier teacher has never been taught them, and would
 * otherwise guess from the names.
 */
export function teacherTools(tools: readonly ToolDefinition[], full: readonly ToolDefinition[]): ToolDefinition[] {
  const parameters = new Map(full.map((t) => [t.name, t.parameters]));
  return tools.map((t) => {
    if (t.name === 'request_tools') return requestToolsTool(offeredGroups(t));
    const own = parameters.get(t.name);
    // Never the student's in their place: the teacher would be taught from schemas it was never meant to read.
    if (!own) throw new Error(`The run offers no ${t.name} to restore the teacher's parameters from.`);
    return { ...t, parameters: own };
  });
}

/** Where a request's open tool groups came from (#5498), each sorted, and the menu the run started from. A group can come from more than one. */
export interface GroupProvenance {
  /** Opened from the first step by the author's words (never in a teacher's run, which asks with request_tools). */
  wordsOpenedGroups: string[];
  /** Opened by the design branches the request names (#5178). */
  branchGroups: string[];
  /** Opened by the editor view a whole-site request comes from (#5496): the SEO view, an open post or collection layout. */
  viewGroups: string[];
  /** Opened by the run's own request_tools calls, with the groups they bring. */
  requestedGroups: string[];
  /** The groups request_tools offered on the run's first recorded request, in its order (none when it offered no request_tools). */
  initialMenu: string[];
  /** The names each of those choices would add or widen in that specific editor state. */
  initialGroupTools: Record<string, string[]>;
}

/** What a teacher request's record carries beside the request itself. */
export interface TeacherNote {
  /**
   * What the student would have been sent: its system message, with its stable part's length
   * (CanonicalModelRequest.stableSystem), and its tools, which differ from the request's in their parameters'
   * descriptions and request_tools alone (teacherTools), with their toolsDigest.
   */
  student: { system: string; stableSystem: number; tools: ToolDefinition[]; toolsDigest: string };
  teacher: {
    v: typeof TEACHER_RECORD_VERSION;
    /** The profile the run was held to. */
    target: TeacherTarget;
    /** The open model that taught, and its host. */
    endpoint: TeacherEndpointId;
    /** Its system message carried a note for the teacher alone (withTeacherNote). */
    noted?: true;
    /** The student model's ID, as its own requests name it. */
    studentModel: string;
    /** The run's tool mode (RunTools.mode): `page`, `site`, `selection`, `ask` and so on. */
    toolMode: string;
    /** Only the small tool set was offered (RunTools.focused). */
    focused: boolean;
    /**
     * The request offered consult_frontier (frontier-consult.ts): the student had a frontier model to ask, played in a
     * teacher run by an open model standing in. Training conditions on it: without it, the student works alone.
     */
    frontierAccess: boolean;
    /** How much it may ask, as its system message told it (frontier-consult.ts CONSULT_GUIDANCE), or null without access. */
    frontierLevel: FrontierLevel | null;
    /** The tool groups open for the request, sorted, whatever opened them (see the provenance below). */
    groups: string[];
    /** Which group supplies each optional operation type in this scope, including groups still closed. */
    operationGroups?: Readonly<Record<string, string>>;
    /** toolsDigest of the request's own tools: the teacher's. */
    toolsDigest: string;
  } & GroupProvenance;
}

const sorted = (groups: readonly string[]) => [...new Set(groups)].sort();

export function teacherNote(
  target: TeacherTarget,
  endpoint: TeacherEndpointId,
  noted: boolean,
  student: { text: string; stable: number; tools: readonly ToolDefinition[] },
  run: { mode: string; focused: boolean; operationGroups?: Readonly<Record<string, string>> },
  groups: readonly string[],
  provenance: GroupProvenance,
  tools: readonly ToolDefinition[]
): TeacherNote {
  const frontierAccess = student.tools.some((t) => t.name === 'consult_frontier');
  const frontierLevel = frontierAccess ? frontierLevelOf(student.text) : null;
  return {
    student: { system: student.text, stableSystem: student.stable, tools: [...student.tools], toolsDigest: toolsDigest(student.tools) },
    teacher: {
      v: TEACHER_RECORD_VERSION,
      target,
      endpoint: { host: endpoint.host, model: endpoint.model },
      ...(noted ? { noted: true as const } : {}),
      studentModel: studentModel(target),
      toolMode: run.mode,
      focused: run.focused,
      frontierAccess,
      frontierLevel,
      groups: sorted(groups),
      ...(run.operationGroups ? { operationGroups: run.operationGroups } : {}),
      toolsDigest: toolsDigest(tools),
      wordsOpenedGroups: sorted(provenance.wordsOpenedGroups),
      branchGroups: sorted(provenance.branchGroups),
      viewGroups: sorted(provenance.viewGroups),
      requestedGroups: sorted(provenance.requestedGroups),
      initialMenu: [...provenance.initialMenu],
      initialGroupTools: provenance.initialGroupTools
    }
  };
}

/**
 * The target's refusal of a request it could not take, as its own adapter refuses it before anything is sent, or null:
 * the hosted tier reads text only, so a message that shows pictures (canvas screenshots, a comment pin's crop) is
 * refused rather than sent to a teacher that would see them (#4261).
 */
export function teacherRefusal(target: TeacherTarget, request: CanonicalModelRequest): Extract<ModelEvent, { type: 'error' }> | null {
  if (!request.items.some((it) => it.kind === 'user' && it.images?.length)) return null;
  return {
    type: 'error',
    code: 'invalid_request',
    message: noVisionMessage(target === 'siteorigin' ? 'siteorigin' : 'local', studentModel(target)),
    noVision: true
  };
}
