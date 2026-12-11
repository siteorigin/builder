/**
 * Design states of conversation branches (#5168). A state is the site's canonical documents as a manifest: each
 * document's project-relative path and the SHA-256 of its text, every text stored in History's blob store. The manifest
 * is stored there too, under its own hash, which is the state's ref. Nothing here touches Saved versions.
 */
import type { OnTheme } from '@catalogue/index';
import { HISTORY_LIMIT } from '@shared/api';
import type { DesignDiffResult } from '@shared/design-diff';
import { sha } from './fsutil';
import type { BranchState, HistoryFile, TurnState } from './session-types';

/** A state's ref, and a document's hash in a manifest: a stored blob's name. */
export const STATE_REF = /^[a-f0-9]{64}$/;

/**
 * A state's documents: path to the hash of its text. `theme` (#5171): the hash of the stored list of its theme's own
 * tokens as the theme installed when it was saved gave them, so a comparison resolves its tokens as the site showed
 * them then, whatever is installed since; absent on a manifest made without one.
 */
export type Manifest = ReadonlyMap<string, string> & { readonly theme?: string };

/** `leaves` as a manifest whose theme's tokens are stored as `theme`. */
export function withTheme(leaves: ReadonlyMap<string, string>, theme: string | null): Manifest {
  return theme ? Object.assign(new Map(leaves), { theme }) : leaves;
}

/**
 * A manifest's stored text: its paths in code-unit order, so the same documents (and theme tokens) always give the same
 * text and ref.
 */
export function manifestText(leaves: Manifest): string {
  const docs: Record<string, string> = {};
  for (const path of [...leaves.keys()].sort()) docs[path] = leaves.get(path)!;
  return JSON.stringify(leaves.theme ? { docs, theme: leaves.theme } : { docs });
}

/** A document path a manifest may name: relative, inside the project, never a parent's. */
const docPath = (p: string) =>
  !!p && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '' || s === '.' || s === '..');

/** The manifest stored as `text`, or null when it is not one this app wrote. */
export function readManifest(text: string): Manifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const { docs, theme } = (raw ?? {}) as { docs?: unknown; theme?: unknown };
  if (!docs || typeof docs !== 'object' || Array.isArray(docs)) return null;
  if (theme !== undefined && (typeof theme !== 'string' || !STATE_REF.test(theme))) return null;
  const out = new Map<string, string>();
  for (const [path, hash] of Object.entries(docs)) {
    if (!docPath(path) || typeof hash !== 'string' || !STATE_REF.test(hash)) return null;
    out.set(path, hash);
  }
  return withTheme(out, theme ?? null);
}

/** A comparison of design states `base` and `head` kept (DesignCache.diffs). */
export interface CachedDiff {
  base: string;
  head: string;
  /**
   * The theme packs installed now that its tokens were resolved against, by the side's theme (its ID and lock): only for
   * a state stored without its theme's tokens. Filled once it is worked out.
   */
  themes: Array<[OnTheme, object]>;
  result: Promise<DesignDiffResult>;
}

/** At most this many comparisons, and parsed documents, are kept. */
export const DIFF_CACHE = 32;
export const DOC_CACHE = 256;

/** A conversation's ID, as the conversation store makes them: also its file's name. */
export const CONVERSATION_ID = /^c_[a-z0-9]+$/;

/**
 * What a session keeps in memory of design states, so a save in a branch hashes only the documents it changed: each
 * document's last text and hash, the blobs known to be stored, and the manifests read or made.
 */
export class DesignCache {
  private hashes = new Map<string, { text: string; hash: string }>();
  /** Blobs known to be on disk: a sweep that removes one forgets it (forget). */
  readonly stored = new Set<string>();
  readonly manifests = new Map<string, Manifest>();
  /**
   * Counts every forget: a manifest read that began before one (outside the queue of writes, as storageInfo reads) is
   * not cached, as what it read may be gone since.
   */
  generation = 0;

  /** The hash of each document of `docs`, worked out again only for one whose text changed since it was last hashed. */
  leaves(docs: ReadonlyMap<string, string>): Map<string, string> {
    const out = new Map<string, string>();
    for (const [path, text] of docs) {
      const kept = this.hashes.get(path);
      if (kept?.text === text) out.set(path, kept.hash);
      else {
        const hash = sha(text);
        this.hashes.set(path, { text, hash });
        out.set(path, hash);
      }
    }
    // A document gone from the project takes its text with it: the cache holds no more than the project does.
    if (this.hashes.size > docs.size) for (const path of this.hashes.keys()) if (!docs.has(path)) this.hashes.delete(path);
    return out;
  }

  /**
   * Comparisons of two design states made (#5171, session-design-diff.ts), by `base:head`, the latest used last: at
   * most DIFF_CACHE. Each notes the theme packs its tokens were resolved against, so a pack replaced since is compared
   * again.
   */
  readonly diffs = new Map<string, CachedDiff>();
  /** Documents read for comparisons, parsed, by their blob's hash, the latest used last: at most DOC_CACHE. */
  readonly parsed = new Map<string, unknown>();
  /** Each theme pack's own tokens as a manifest stores them (designStateOf): their text and its hash, by pack. */
  readonly themeTokens = new WeakMap<object, { text: string; hash: string }>();
  /** The theme ID of the last site document read for a state, by its text. */
  private site: { text: string; themeId: string } | null = null;

  /** The theme a site document `text` names ('' when it names none or is not one). */
  themeOf(text: string | undefined): string {
    if (text === undefined) return '';
    if (this.site?.text === text) return this.site.themeId;
    let themeId = '';
    try {
      const id = (JSON.parse(text) as { themeId?: unknown } | null)?.themeId;
      if (typeof id === 'string') themeId = id;
    } catch {
      /* not a site document: no theme */
    }
    this.site = { text, themeId };
    return themeId;
  }

  /** Blobs a sweep removed: neither stored nor, for a manifest, still read, and no comparison of a state among them kept. */
  forget(removed: Iterable<string>) {
    // Bumped before and after the blobs go (as the sweeps call it): a read that overlapped a removal is never cached.
    this.generation++;
    const gone = new Set(removed);
    for (const h of gone) {
      this.stored.delete(h);
      this.manifests.delete(h);
      this.parsed.delete(h);
    }
    if (gone.size) for (const [key, entry] of this.diffs) if (gone.has(entry.base) || gone.has(entry.head)) this.diffs.delete(key);
  }

  clear() {
    this.generation++;
    this.hashes.clear();
    this.stored.clear();
    this.manifests.clear();
    this.diffs.clear();
    this.parsed.clear();
  }
}

/** `h` with `branches`, the field left out when no conversation is a branch. */
export function withBranches(h: HistoryFile, branches: Record<string, BranchState>): HistoryFile {
  const { branches: _old, ...rest } = h;
  return Object.keys(branches).length ? { ...rest, branches } : rest;
}

/** The branch of conversation `id` in `h`, if it is one. */
export function branchOf(h: HistoryFile, id: string | null | undefined): BranchState | null {
  return id && h.branches && Object.hasOwn(h.branches, id) ? h.branches[id] : null;
}

/** `h` with run `runId`'s turn leaving state `ref`: listed last, the oldest let go past HISTORY_LIMIT. */
export function withTurnState(h: HistoryFile, runId: string, ref: string): HistoryFile {
  const kept: TurnState[] = (h.turnStates ?? []).filter((t) => t.runId !== runId);
  kept.push({ runId, ref });
  return { ...h, turnStates: kept.slice(-HISTORY_LIMIT) };
}

/** What the kept design states need (designRoots). */
export interface DesignRoots {
  /**
   * The manifest of each state a branch's base or head or a fork's start holds, and every document it names: kept
   * whatever History keeps, and never counted toward its size.
   */
  blobs: Set<string>;
  /**
   * Each document, by path and hash, of a branch's base or head or a fork's start: the media they name are kept until
   * the branch goes or its head moves on.
   */
  docs: Array<[string, string]>;
  /**
   * Each recent turn's state that no branch or fork holds, oldest first, with its manifest and documents: kept with
   * the media it names by a sweep, and counted toward History's size once its steps are trimmed (the oldest turns go
   * then). Freeing up space lets a turn go with the media it names (reclaimStorage), so a fork from it starts with no
   * state.
   */
  turns: Array<{ runId: string; blobs: string[]; docs: Array<[string, string]> }>;
}

/** `h` without the turn states `gone` picks. */
export function withoutTurns(h: HistoryFile, gone: (t: TurnState) => boolean): HistoryFile {
  const { turnStates, ...rest } = h;
  const kept = (turnStates ?? []).filter((t) => !gone(t));
  return kept.length ? { ...rest, turnStates: kept } : rest;
}

const ref = (v: unknown): v is string => typeof v === 'string' && STATE_REF.test(v);

/**
 * `h` with only the branches and turn states this app could have written: a record damaged on disk is let go, so it
 * can neither stop a save nor keep anything from a sweep.
 */
export function usableDesignStates(h: HistoryFile): HistoryFile {
  const branches: Record<string, BranchState> = {};
  const raw: unknown = h.branches;
  if (raw && typeof raw === 'object' && !Array.isArray(raw))
    for (const [id, b] of Object.entries(raw as Record<string, unknown>)) {
      const { base, head, parent, fromHead } = (b ?? {}) as Partial<BranchState>;
      if (CONVERSATION_ID.test(id) && (base === null || ref(base)) && (head === null || ref(head)))
        branches[id] =
          typeof parent === 'string' && CONVERSATION_ID.test(parent) && parent !== id
            ? { base, head, parent, ...(fromHead === true ? { fromHead } : {}) }
            : { base, head };
    }
  const turns = (Array.isArray(h.turnStates) ? (h.turnStates as unknown[]) : []).filter(
    (t): t is TurnState => !!t && typeof (t as TurnState).runId === 'string' && ref((t as TurnState).ref)
  );
  const { turnStates: _turns, ...rest } = withBranches(h, branches);
  return turns.length ? { ...rest, turnStates: turns.slice(-HISTORY_LIMIT) } : rest;
}
