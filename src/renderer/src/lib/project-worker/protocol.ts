import type { ThemePack } from '@catalogue/index';
import type { ObjectPatch } from '@shared/project-feed';
import type { ProjectState } from '@shared/types';

/**
 * What the editor and its project worker say to each other (#4277). The worker holds a copy of the open project's state
 * (never its History, Project health or anything else of the snapshot) and the themes the editor has loaded, and
 * answers questions about them away from the editor's own thread.
 *
 * Every message names the copy it is about: the opening of the project (its snapshot's workspaceKey), the copy's number
 * (counted across every worker the editor starts, so a number is never used twice), the project's revision in it, and
 * the editor's count of theme catalogues loaded. An answer is the editor's only while all four are still what the
 * editor holds: one worked out from an earlier copy, a project since closed or a theme catalogue since replaced is
 * dropped.
 */
export interface Stamp {
  /** The opening of the project: its snapshot's workspaceKey. */
  opening: string;
  /** The copy's number. */
  seq: number;
  /** The project's revision in this copy. */
  revision: number;
  /** How many theme catalogues the editor had loaded (packsGeneration) when it made this copy. */
  packs: number;
}

export const sameStamp = (a: Stamp, b: Stamp): boolean =>
  a.opening === b.opening && a.seq === b.seq && a.revision === b.revision && a.packs === b.packs;

/** What the editor sends its project worker. */
export type ToWorker =
  /**
   * A copy made whole: the worker's first, or the first since the one it held went wrong. Always with the themes, and the
   * earlier releases kept beside them (#5350).
   */
  | { kind: 'seed'; stamp: Stamp; state: ProjectState; packs: ThemePack[]; kept?: ThemePack[] }
  /**
   * The copy numbered `base` changed: its documents as `state` says (none when only the revision moved), and the themes
   * when the editor loaded others.
   */
  | { kind: 'patch'; stamp: Stamp; base: number; state?: ObjectPatch; packs?: ThemePack[]; kept?: ThemePack[] }
  /** A question, asked of the copy `stamp` names. */
  | { kind: 'query'; id: number; stamp: Stamp; query: string; input: unknown }
  /** A question no longer wanted. */
  | { kind: 'cancel'; id: number };

/** What the project worker sends back. */
export type FromWorker =
  /** The answer to question `id`, worked out from the copy `stamp` names. */
  | { kind: 'answer'; id: number; stamp: Stamp; value: unknown }
  /** Question `id` could not be answered. */
  | { kind: 'failed'; id: number; stamp: Stamp; message: string }
  /** A change did not fit the copy the worker holds: it holds none now, and answers nothing until it is sent another. */
  | { kind: 'lost'; message: string };

/**
 * A question the project worker answers, by name, with what it is given and what it answers. A surface that asks it
 * imports only this; the worker's answer to it is a module of its own beside the worker (queries/*.worker-query.ts).
 */
export interface ProjectQuery<Input, Output> {
  readonly id: string;
  /** Never set: carries the types. */
  readonly types?: (input: Input) => Output;
}

export function projectQuery<Input, Output>(id: string): ProjectQuery<Input, Output> {
  return { id };
}

/** What a question is answered from: the project's state and the opening it belongs to. The themes are the catalogue's. */
export interface QueryContext {
  readonly state: ProjectState;
  readonly opening: string;
}

/**
 * How the worker answers a question: a generator that yields wherever it may stop for a while, so a change of the
 * project or a cancel is taken between two parts of the work, and returns the answer. Most of it runs in parts of a
 * few milliseconds; an answer that needs only a moment need not yield at all. A question given up (cancelled, or asked
 * of a copy since replaced) is closed where it stands and never stepped again, so a `finally` of its own must not yield.
 */
export interface QueryHandler<Input = unknown, Output = unknown> {
  readonly id: string;
  run(input: Input, context: QueryContext): Generator<unknown, Output, void>;
}

/** The worker's answer to `query`, for a queries/*.worker-query.ts module to export as its default. */
export function answers<Input, Output>(
  query: ProjectQuery<Input, Output>,
  run: (input: Input, context: QueryContext) => Generator<unknown, Output, void>
): QueryHandler<Input, Output> {
  return { id: query.id, run };
}
