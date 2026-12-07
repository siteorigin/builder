/**
 * TypeScript code intelligence for the code workspace (#4627): what the editor asks about one of the project's own
 * JavaScript or TypeScript files, and what it is told. The main process answers from a TypeScript language service in a
 * utility process of its own (src/main/code-intel/), run on SiteOrigin Builder's own copy of TypeScript, never the
 * project's: nothing the project installed is ever loaded or run to answer.
 *
 * Offsets are UTF-16 code units into the file's text, as the editor counts them.
 */
import { codeLanguage } from './code-workspace';

/**
 * What can be asked. Completions, hover and signature help answer a person typing, so they go first; diagnostics are
 * a check in the background and wait behind them.
 */
export type CodeIntelKind = 'completions' | 'hover' | 'signature' | 'diagnostics';

export const CODE_INTEL_KINDS: readonly CodeIntelKind[] = ['completions', 'hover', 'signature', 'diagnostics'];

/** The kinds a person waits on, answered before any check in the background. */
export const INTERACTIVE_KINDS: ReadonlySet<CodeIntelKind> = new Set(['completions', 'hover', 'signature']);

/**
 * A question about one of the project's own code files (`file`, project-relative, as the workspace names it). `text`
 * is what the editor holds, saved or not; without it the file is read as it is on disk. `offset` is where the caret
 * is, for every kind but diagnostics.
 */
export interface CodeIntelQuery {
  kind: CodeIntelKind;
  file: string;
  text?: string;
  offset?: number;
}

/** A span of the file: where it starts and how long it is. */
export interface CodeIntelSpan {
  start: number;
  length: number;
}

export interface CodeIntelCompletion {
  name: string;
  /** TypeScript's kind of the entry (`function`, `property`, `keyword`, ...). */
  kind: string;
  /** TypeScript's order for the entry: entries sort by it, then by name. */
  sortText: string;
  /** What to put in place of the name, when it is not the name itself. */
  insertText?: string;
  /** The text the entry replaces, when it is not just the word at the caret. */
  replacement?: CodeIntelSpan;
  /** Comma-separated modifiers (`deprecated`, `optional`, `export`, ...), when there are any. */
  kindModifiers?: string;
}

export interface CodeIntelCompletions {
  entries: CodeIntelCompletion[];
  /** More entries were found than an answer holds: the first MAX_COMPLETIONS, in TypeScript's order. */
  truncated?: true;
}

export interface CodeIntelHover {
  /** The signature or type shown first, as TypeScript writes it. */
  display: string;
  /** The documentation comment, when there is one. */
  documentation?: string;
  /** What the hover is about. */
  span: CodeIntelSpan;
  kind: string;
}

export interface CodeIntelSignature {
  /** Each overload as one line of text, with where its parameters are in that line. */
  items: Array<{ label: string; documentation?: string; parameters: Array<{ label: string; documentation?: string }> }>;
  selectedItem: number;
  argumentIndex: number;
  /** The arguments' span in the file. */
  span: CodeIntelSpan;
}

export type CodeIntelSeverity = 'error' | 'warning' | 'suggestion' | 'message';

export interface CodeIntelDiagnostic {
  /** The span in the file, or null for a problem with the file as a whole. */
  span: CodeIntelSpan | null;
  message: string;
  severity: CodeIntelSeverity;
  /** TypeScript's number for the problem (`TS2322` is 2322). */
  code: number;
}

export type CodeIntelAnswer =
  | { kind: 'completions'; completions: CodeIntelCompletions | null }
  | { kind: 'hover'; hover: CodeIntelHover | null }
  | { kind: 'signature'; signature: CodeIntelSignature | null }
  | { kind: 'diagnostics'; diagnostics: CodeIntelDiagnostic[] };

/**
 * Why there is no answer:
 * - `unavailable`: code intelligence could not answer in time, or has stopped answering for this opening of the project
 *   after failing too often; the editor carries on without it.
 * - `superseded`: a newer question of the same kind about the same file took this one's place before it was asked.
 * - `refused`: the question was not one to answer (Developer mode off, the project closed, not one of its own script files).
 */
export type CodeIntelReply =
  | { ok: true; answer: CodeIntelAnswer }
  | { ok: false; reason: 'unavailable' | 'superseded' | 'refused'; message: string };

/** The most completion entries one answer holds. */
export const MAX_COMPLETIONS = 1000;

/** The longest text a question may carry: the largest file the workspace opens, counted generously in characters. */
export const MAX_CODE_INTEL_TEXT = 1024 * 1024;

/** Whether code intelligence answers for `path`: one of the project's JavaScript or TypeScript files. */
export function codeIntelFile(path: string): boolean {
  const language = codeLanguage(path);
  return language === 'javascript' || language === 'typescript';
}

/** Why `query` is not a question to ask, or null when it is. Checked before anything reaches the language service. */
export function codeIntelQueryProblem(query: unknown): string | null {
  if (!query || typeof query !== 'object') return 'That is not a question code intelligence answers.';
  const q = query as Record<string, unknown>;
  if (typeof q.kind !== 'string' || !(CODE_INTEL_KINDS as readonly string[]).includes(q.kind))
    return 'That is not a question code intelligence answers.';
  if (typeof q.file !== 'string' || !codeIntelFile(q.file)) return 'Code intelligence answers for JavaScript and TypeScript files.';
  if (q.text !== undefined && (typeof q.text !== 'string' || q.text.length > MAX_CODE_INTEL_TEXT))
    return 'That file is too large for code intelligence.';
  if (q.kind !== 'diagnostics') {
    if (typeof q.offset !== 'number' || !Number.isInteger(q.offset) || q.offset < 0) return 'That is not a place in the file.';
    if (typeof q.text === 'string' && q.offset > q.text.length) return 'That is not a place in the file.';
  }
  return null;
}
