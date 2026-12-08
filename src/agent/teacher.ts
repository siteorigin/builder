/**
 * Teacher mode (#4919): a frontier model answers chats as the free SiteOrigin tier's fine-tuned model is asked them, so
 * learning mode (#1566) records turns to fine-tune that model on. The run is held to the hosted tier's contract: its
 * capabilities (window, output cap, no pictures, and the fine-tuned profile's tools in their short descriptions with
 * an editor context written without indentation), request_tools for its domains, and the budget its requests are
 * fitted to. Only the system message differs: the teacher is sent the full instructions for the tools it has, and each
 * request's record keeps beside it the short one the student would have been sent from the same project state.
 *
 * Only a frontier model teaches. A run on the hosted tier itself, a local model or a code fix is recorded as usual.
 */
import type { ProviderId } from '@shared/api';
import { isFrontierProvider } from '@shared/ai-routing';
import { canonicalJson } from '@catalogue/starter-mark';
import { sha256Hex } from '@shared/sha256';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { noVisionMessage } from './models';
import { siteOriginCapabilities } from './siteorigin';
import type { CanonicalModelRequest, ModelCapabilities, ModelEvent, ToolDefinition } from './types';

/** The models a teacher run can stand in for: the free SiteOrigin tier's. */
export type TeacherTarget = 'siteorigin';

export const TEACHER_TARGETS: readonly TeacherTarget[] = ['siteorigin'];

export const isTeacherTarget = (v: unknown): v is TeacherTarget => TEACHER_TARGETS.includes(v as TeacherTarget);

/** The version of a request record's `teacher` block: raised whenever its fields, or what they mean, change. */
export const TEACHER_RECORD_VERSION = 1;

/** The target a run sent to `provider` teaches for, or null: only a frontier model teaches. */
export function teacherFor(target: TeacherTarget | null | undefined, provider: ProviderId): TeacherTarget | null {
  return target && isFrontierProvider(provider) ? target : null;
}

/** What a teacher run's model is taken to be able to do: its target's capabilities, whatever the teacher's own. */
export function teacherCapabilities(target: TeacherTarget): ModelCapabilities {
  switch (target) {
    case 'siteorigin':
      return siteOriginCapabilities();
  }
}

/** The target's model, as its own requests name it. */
export function studentModel(target: TeacherTarget): string {
  switch (target) {
    case 'siteorigin':
      return SITEORIGIN_AI_MODEL.id;
  }
}

/**
 * The tools a request offers, as one digest: SHA-256 of the canonical JSON (object keys sorted, absent values left
 * out) of each tool's `[name, description, parameters]`, in the order they were offered. It describes the request as
 * Builder made it, before a provider's adapter writes the schemas in its own form.
 */
export function toolsDigest(tools: readonly ToolDefinition[]): string {
  return `sha256:${sha256Hex(canonicalJson(tools.map((t) => [t.name, t.description, t.parameters])))}`;
}

/** What a teacher request's record carries beside the request itself. */
export interface TeacherNote {
  /** The system message the student would have been sent, with its stable part's length (CanonicalModelRequest.stableSystem). */
  student: { system: string; stableSystem: number };
  teacher: {
    v: typeof TEACHER_RECORD_VERSION;
    /** The profile the run was held to. */
    target: TeacherTarget;
    /** The student model's ID, as its own requests name it. */
    studentModel: string;
    /** The run's tool mode (RunTools.mode): `page`, `site`, `selection`, `ask` and so on. */
    toolMode: string;
    /** Only the small tool set was offered (RunTools.focused). */
    focused: boolean;
    /** The tool groups open for the request, sorted: those the request's words opened and those request_tools did. */
    groups: string[];
    /** toolsDigest of the request's tools. */
    toolsDigest: string;
  };
}

export function teacherNote(
  target: TeacherTarget,
  student: { text: string; stable: number },
  run: { mode: string; focused: boolean },
  groups: readonly string[],
  tools: readonly ToolDefinition[]
): TeacherNote {
  return {
    student: { system: student.text, stableSystem: student.stable },
    teacher: {
      v: TEACHER_RECORD_VERSION,
      target,
      studentModel: studentModel(target),
      toolMode: run.mode,
      focused: run.focused,
      groups: [...groups].sort(),
      toolsDigest: toolsDigest(tools)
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
  return { type: 'error', code: 'invalid_request', message: noVisionMessage(target, studentModel(target)), noVision: true };
}
