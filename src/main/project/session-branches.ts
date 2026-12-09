/**
 * Conversation branches' design states (#5168): the site as each fork of an AI conversation starts from and as its
 * committed changes leave it, and the state each recent chat turn left, kept as manifests in History's blob store
 * (design-state.ts) and recorded in History's own file, so a save moves its branch's head in the journal that commits
 * it. Never a Saved version, and never anything in versions.git. ProjectSession delegates each of these to the
 * function of the same name here, handing itself over as the host.
 */
import { promises as fs } from 'node:fs';
import type { BranchPreviewSource, ConversationDesignState } from '@shared/api';
import { SCHEMA_VERSION, type ProjectState } from '@shared/types';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { PUBLISHED_FILE } from '@shared/published';
import { TASKS_FILE } from '@shared/tasks';
import { validateState } from '@pipeline/validate';
import {
  branchOf,
  CONVERSATION_ID,
  type DesignCache,
  type DesignRoots,
  type Manifest,
  manifestText,
  readManifest,
  STATE_REF,
  usableDesignStates,
  withBranches,
  withTheme,
  withTurnState
} from './design-state';
import { getTheme } from '@catalogue/index';
import { readProject } from './documents';
import { sha } from './fsutil';
import { readFileAt } from './stable-read';
import type { ActiveRunInfo, BranchState, HistoryFile, ReadOnlyInfo } from './session-types';
import { FATAL_CODES, LOCK_UNCHECKED, UNSETTLED } from './session-shared';

/**
 * What a fork's start holds (forkStart): the project's design as it was asked for, and the head the fork made its
 * parent a branch at, if it did. The session holds it, from any sweep, until the fork is recorded or given up.
 */
export interface ForkStart extends DesignPin {
  enrolled: string | null;
}

const SITE_DOC = 'siteorigin/site.json';

/**
 * A design state held from every sweep, and from Free up space, while something uses it: a fork being made (ForkStart),
 * or a live preview showing it (#5172, branchSite), so the media it names stay until it is let go.
 */
export interface DesignPin {
  readonly ref: string;
}

/** The design state a turn left (turnDesignState), or why it can't be had. */
export type TurnDesign = { ref: string } | { unavailable: 'history-pruned' | 'state-unreadable' };

/** What branches need of the project session: ProjectSession itself, as its delegates hand it over. */
export interface BranchesHost {
  readonly dir: string;
  activeRun: ActiveRunInfo | null;
  docs: Map<string, string>;
  history: HistoryFile;
  readonly readOnly: ReadOnlyInfo | null;
  unsettled: boolean;
  /** The conversation whose branch a save belongs to, as of the save's turn in the queue (ownBranch). */
  branchOwner: string | null;
  /** The conversation the editor has open now, which branchOwner becomes in its turn. */
  branchWanted: string | null;
  readonly designCache: DesignCache;
  /**
   * Forks started and not yet recorded or given up (forkStart), and states live previews show (branchSite): the states
   * they hold are never swept meanwhile.
   */
  readonly designPins: Set<DesignPin>;
  local: (...parts: string[]) => string;
  putBlob: (content: string) => Promise<string>;
  getBlob: (h: string) => Promise<string>;
  installHistory: (history: HistoryFile) => Promise<void>;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  stillOwner: () => Promise<boolean>;
  sweepSoon: () => void;
  committedDocs: () => Map<string, string>;
  designStateOf: (docs: ReadonlyMap<string, string>) => Promise<string>;
  designManifest: (ref: string) => Promise<Manifest | null>;
  advanceBranch: (
    h: HistoryFile,
    owner: string | null | undefined,
    docs: ReadonlyMap<string, string>,
    live?: boolean
  ) => Promise<HistoryFile | null>;
  turnDesign: (runId: string) => Promise<TurnDesign>;
}

/**
 * The project's documents as its committed changes leave them: an AI run's checkpoint while one holds the project
 * (with any edit of the author's saved into it), so a run's provisional work is never any branch's.
 */
export function committedDocs(session: BranchesHost): Map<string, string> {
  return session.activeRun?.before ?? session.docs;
}

/**
 * The ref of `docs` as a design state: every document's text stored, then the manifest naming them. Only a document
 * whose text changed since the last state is hashed again, and only a blob not known to be stored is looked for.
 * Run in the queue of writes, so no sweep takes a blob between being stored here and being named by History.
 */
export async function designStateOf(session: BranchesHost, docs: ReadonlyMap<string, string>): Promise<string> {
  const cache = session.designCache;
  const leaves = cache.leaves(docs);
  for (const [path, hash] of leaves)
    if (!cache.stored.has(hash)) {
      await session.putBlob(docs.get(path)!);
      cache.stored.add(hash);
    }
  // The theme's own tokens as the pack installed now gives them (#5171): a state compared later resolves its tokens as
  // the site showed them, whatever release is installed by then. One blob per release, written once.
  const pack = getTheme(cache.themeOf(docs.get(SITE_DOC)));
  let theme = cache.themeTokens.get(pack);
  if (!theme) {
    const text = JSON.stringify(pack.tokens);
    theme = { text, hash: sha(text) };
    cache.themeTokens.set(pack, theme);
  }
  if (!cache.stored.has(theme.hash)) {
    await session.putBlob(theme.text);
    cache.stored.add(theme.hash);
  }
  const manifest = withTheme(leaves, theme.hash);
  const text = manifestText(manifest);
  const ref = sha(text);
  if (!cache.stored.has(ref)) {
    await session.putBlob(text);
    cache.stored.add(ref);
  }
  cache.manifests.set(ref, manifest);
  return ref;
}

/**
 * The documents of design state `ref`, or null when its manifest is gone or is not one this app wrote. A manifest that
 * can't be read for any other reason (a disk error) throws: a sweep that met one takes nothing.
 */
export async function designManifest(session: BranchesHost, ref: string): Promise<Manifest | null> {
  const cache = session.designCache;
  const known = cache.manifests.get(ref);
  if (known) return known;
  const generation = cache.generation;
  let text: string;
  try {
    text = await session.getBlob(ref);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || /corrupted|Invalid history blob/.test((e as Error).message)) return null;
    throw e;
  }
  const manifest = readManifest(text);
  if (manifest && cache.generation === generation) {
    cache.manifests.set(ref, manifest);
    cache.stored.add(ref);
  }
  return manifest;
}

/**
 * What every kept design state needs (#5168): each branch's base and head, each a fork holds until it is recorded, and
 * each recent turn's. A state whose manifest is gone keeps nothing.
 */
export async function designRoots(session: BranchesHost): Promise<DesignRoots> {
  const blobs = new Set<string>();
  const docs = new Map<string, [string, string]>();
  const held = new Set<string>([...session.designPins].map((p) => p.ref));
  for (const b of Object.values(session.history.branches ?? {})) for (const r of [b.base, b.head]) if (r) held.add(r);
  for (const ref of held) {
    const manifest = await session.designManifest(ref);
    if (!manifest) continue;
    blobs.add(ref);
    if (manifest.theme) blobs.add(manifest.theme);
    for (const [path, hash] of manifest) {
      blobs.add(hash);
      // Most states share most of their documents: each version of each document is searched once.
      docs.set(`${path}\u0000${hash}`, [path, hash]);
    }
  }
  const turns: DesignRoots['turns'] = [];
  for (const t of session.history.turnStates ?? []) {
    if (held.has(t.ref)) continue;
    const manifest = await session.designManifest(t.ref);
    if (!manifest) continue;
    const theme = manifest.theme ? [manifest.theme] : [];
    turns.push({ runId: t.runId, blobs: [t.ref, ...theme, ...manifest.values()], docs: [...manifest] });
  }
  return { blobs, docs: [...docs.values()], turns };
}

/**
 * The conversation the editor has open is `id` (null: none saved yet, or none): saves queued from now belong to its
 * branch, if it is one. Taken in turn, so a save queued before the change still belongs to the conversation it was
 * made in.
 */
export function ownBranch(session: BranchesHost, id: string | null): Promise<void> {
  session.branchWanted = id;
  return session.serialize(async () => {
    session.branchOwner = id;
  }, false);
}

/**
 * The conversation open in the editor now, for a command that saves only once something else is done (an image
 * converted, say): it saves into that conversation's branch (CommitOptions.branch) whatever is open by then.
 */
export function branchNow(session: BranchesHost): string | null {
  return session.branchWanted;
}

/**
 * `h` with the head of conversation `owner`'s branch moved to design state `docs`, or null when there is no owner or
 * its head is already there. A conversation's first committed change makes it a branch, with no base when it was not
 * forked: switching away from it later has its own changes to come back to (#5170). Only one saved as a conversation
 * (never an empty chat nothing was sent in, nor one deleted meanwhile), unless it is `live`: an AI request's own, whose
 * transcript is saved as it ends. The state is stored before this returns; run in the queue of writes, by a save about
 * to journal the History it returns.
 */
export async function advanceBranch(
  session: BranchesHost,
  h: HistoryFile,
  owner: string | null | undefined,
  docs: ReadonlyMap<string, string>,
  live = false
): Promise<HistoryFile | null> {
  if (!owner || !CONVERSATION_ID.test(owner)) return null;
  const branch = branchOf(h, owner);
  if (!branch && !live && !(await chatSaved(session, owner))) return null;
  const head = await session.designStateOf(docs);
  if (branch?.head === head) return null;
  return withBranches(h, { ...h.branches, [owner]: { base: branch ? branch.base : null, head } });
}

/** Whether conversation `id` has its file (sessions/chat/<id>.json); one that can't be checked counts as having it. */
async function chatSaved(session: BranchesHost, id: string): Promise<boolean> {
  try {
    await fs.lstat(session.local('sessions', 'chat', `${id}.json`));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * `h` as a finished AI run `runId` leaves it: the design state of `docs`, the project as the run's commit leaves it,
 * is the state its turn left, and its conversation's branch moves to it (made one by it if it was not). Run in the
 * commit's turn, before the journal that decides it.
 */
export async function runDesignState(
  session: BranchesHost,
  h: HistoryFile,
  runId: string,
  conversationId: string | null,
  docs: ReadonlyMap<string, string>
): Promise<HistoryFile> {
  const ref = await session.designStateOf(docs);
  const moved = (await session.advanceBranch(h, conversationId, docs, true)) ?? h;
  return withTurnState(moved, runId, ref);
}

/**
 * Install History `next` for a fork, or, when it can't be written, leave History in memory as it was too: a branch the
 * fork made is never saved by a later change once the fork has failed.
 */
async function installOrUndo(session: BranchesHost, next: HistoryFile): Promise<void> {
  const before = session.history;
  try {
    await session.installHistory(next);
  } catch (e) {
    if (session.history === next) session.history = before;
    throw e;
  }
}

/** Whether this session may record anything now, and if not, why. */
async function recordRefusal(session: BranchesHost): Promise<string | null> {
  if (session.readOnly) return session.readOnly.reason;
  if (session.unsettled) return UNSETTLED;
  // Checking the lock can find the project taken over, which makes it read-only here.
  if (!(await session.stillOwner())) return (session.readOnly as ReadOnlyInfo | null)?.reason ?? LOCK_UNCHECKED;
  return null;
}

/**
 * Record the design state chat turn `runId` left, the project as its changes are committed now, unless its run's
 * commit recorded it already: a request that asked a question, changed nothing, failed or was stopped (#5168). Never in
 * a project that can't be written here.
 */
export function noteTurnState(session: BranchesHost, runId: string): Promise<void> {
  return session.serialize(async () => {
    if ((session.history.turnStates ?? []).some((t) => t.runId === runId)) return;
    if (await recordRefusal(session)) return;
    const ref = await session.designStateOf(session.committedDocs());
    await session.installHistory(withTurnState(session.history, runId, ref));
  });
}

/** The design state chat turn `runId` left (#5168), or why there is none: aged out of History, or its manifest unreadable. */
export async function turnDesign(session: BranchesHost, runId: string): Promise<TurnDesign> {
  const turn = (session.history.turnStates ?? []).findLast((t) => t.runId === runId);
  if (!turn) return { unavailable: 'history-pruned' };
  const manifest = await session.designManifest(turn.ref).catch(() => null);
  return manifest ? { ref: turn.ref } : { unavailable: 'state-unreadable' };
}

/**
 * The design state chat turn `runId` left, in turn with the saves queued before the question (see turnDesign).
 */
export function turnDesignState(session: BranchesHost, runId: string): Promise<TurnDesign> {
  return session.serialize(() => session.turnDesign(runId), false);
}

/**
 * A fork of conversation `parentId` is asked for (#5168): the project's design as its committed changes leave it now,
 * held from any sweep until the fork is recorded (forkRecord) or given up (forkAbandon). A parent whose branch this
 * session's saves belong to (the one open, or the one a run is going in) becomes a branch now, at that state, so a
 * change it commits before the fork is recorded is its own.
 */
export function forkStart(session: BranchesHost, parentId: string): Promise<ForkStart> {
  return session.serialize(async () => {
    const why = await recordRefusal(session);
    if (why) throw new Error(why);
    const start: ForkStart = { ref: await session.designStateOf(session.committedDocs()), enrolled: null };
    const owns = session.branchOwner === parentId || session.activeRun?.conversationId === parentId;
    if (owns && !branchOf(session.history, parentId)) {
      await installOrUndo(
        session,
        withBranches(session.history, { ...session.history.branches, [parentId]: { base: null, head: start.ref } })
      );
      start.enrolled = start.ref;
    }
    session.designPins.add(start);
    return start;
  });
}

/**
 * Record fork `childId` of `parentId` (#5168), started as `start`: its base and head the design state it was forked at,
 * `start`'s for its parent's latest reply (`turn` null), else the state the reply's run (`turn.runId`) left. One whose
 * turn's state can't be had (aged out, or a reply with no run) is recorded without one, and says why. A parent that is
 * not a branch yet (one that never committed a change) becomes one, with no base: its head the state its own latest
 * reply's run left (`parentRunId`) when that can be had, else `start`'s. Recorded before the fork's file is written; a
 * fork that then fails is dropped (forkAbandon).
 */
export function forkRecord(
  session: BranchesHost,
  start: ForkStart,
  parentId: string,
  childId: string,
  turn: { runId?: string } | null,
  parentRunId: string | null
): Promise<ConversationDesignState> {
  return session.serialize(async () => {
    try {
      const why = await recordRefusal(session);
      if (why) throw new Error(why);
      const at: TurnDesign =
        turn === null ? { ref: start.ref } : turn.runId ? await session.turnDesign(turn.runId) : { unavailable: 'history-pruned' };
      const child: BranchState = 'ref' in at ? { base: at.ref, head: at.ref } : { base: null, head: null };
      const branches = { ...session.history.branches, [childId]: child };
      let enrolled: string | null = null;
      if (!branchOf(session.history, parentId)) {
        const own = parentRunId === null ? null : await session.turnDesign(parentRunId);
        enrolled = own && 'ref' in own ? own.ref : start.ref;
        branches[parentId] = { base: null, head: enrolled };
      }
      await installOrUndo(session, withBranches(session.history, branches));
      if (enrolled) start.enrolled = enrolled;
      return 'ref' in at
        ? { baseStateRef: at.ref, headStateRef: at.ref }
        : { baseStateRef: null, headStateRef: null, unavailable: at.unavailable };
    } finally {
      session.designPins.delete(start);
    }
  });
}

/**
 * A fork started as `start` that will not be recorded, or whose file could not be written: its state is let go, and
 * so are the branches it made of `childId` and of `parentId`, the parent's only while its head is still where the fork
 * put it: one a change of its own has moved since is the parent's.
 */
export function forkAbandon(session: BranchesHost, start: ForkStart, parentId: string, childId: string | null): Promise<void> {
  return session.serialize(async () => {
    session.designPins.delete(start);
    const parent = start.enrolled && branchOf(session.history, parentId)?.head === start.enrolled ? parentId : null;
    const gone = [childId, parent].filter((id): id is string => !!id && !!branchOf(session.history, id));
    if (!gone.length || (await recordRefusal(session))) return;
    const branches = { ...session.history.branches };
    for (const id of gone) delete branches[id];
    await session.installHistory(withBranches(session.history, branches));
    session.sweepSoon();
  });
}

/**
 * Conversations `ids` were deleted (all of them, for null: the history was cleared): their branches go, and the next
 * sweep lets go of whatever only they kept. Never in a project that can't be written here.
 */
export function dropBranches(session: BranchesHost, ids: string[] | null): Promise<void> {
  return session.serialize(async () => {
    const all = session.history.branches ?? {};
    const gone = ids === null ? Object.keys(all) : ids.filter((id) => Object.hasOwn(all, id));
    if (!gone.length || (await recordRefusal(session))) return;
    const branches = { ...all };
    for (const id of gone) delete branches[id];
    await session.installHistory(withBranches(session.history, branches));
    session.sweepSoon();
  });
}

/**
 * On opening, let go of each branch whose conversation has no file: a fork whose file never landed, or a conversation
 * that became a branch before its first save, both cut short by a crash. Only a file that is certainly not there
 * counts: one that can't be looked at now keeps its branch.
 */
export async function reconcileBranches(session: BranchesHost): Promise<void> {
  const all = session.history.branches;
  if (!all || session.readOnly) return;
  const gone: string[] = [];
  for (const id of Object.keys(all)) {
    const missing = await fs.lstat(session.local('sessions', 'chat', `${id}.json`)).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT'
    );
    if (missing) gone.push(id);
  }
  if (!gone.length) return;
  const branches = { ...all };
  for (const id of gone) delete branches[id];
  await session.installHistory(withBranches(session.history, branches));
}

/**
 * A design state read as a site (branchSite): its ref, the site its documents hold, and the pin that holds it until
 * the preview showing it lets go of it (unpinDesign); or why it can't be shown.
 */
export type BranchSite = { ok: true; ref: string; state: ProjectState; pin: DesignPin } | { ok: false; message: string };

/** Said of a state no branch holds now: the conversation was deleted, or its head has moved on. */
export const BRANCH_STATE_GONE = 'That design is no longer in this project.';
/** Said of a state a branch holds whose stored documents can't be read. */
export const BRANCH_STATE_DAMAGED = 'Part of that design is missing or damaged, so it can’t be shown.';

/**
 * The ref `source` names in `h` (#5172): a conversation's branch at its head or its base, or a ref given as it is while
 * some branch's head or base is that state. Null when none does: never a state only a turn, a fork under way or a
 * preview holds, so nothing else of History's blob store can be read through it.
 */
export function branchRef(h: HistoryFile, source: BranchPreviewSource): string | null {
  if ('conversationId' in source) return branchOf(h, source.conversationId)?.[source.at] ?? null;
  if (!STATE_REF.test(source.stateRef)) return null;
  const held = Object.values(h.branches ?? {}).some((b) => b.head === source.stateRef || b.base === source.stateRef);
  return held ? source.stateRef : null;
}

/**
 * The branches as the project's History has them now: this session's own, or, in a project only looked at here (whose
 * History the session read as it opened, while its owner's saves have moved the heads on since), its owner's on disk.
 * None when that can't be read.
 */
async function branchesNow(session: BranchesHost): Promise<HistoryFile> {
  if (!session.readOnly) return session.history;
  const none = withBranches(session.history, {});
  // Read without waiting, and only as a regular file: whatever is at the path never holds the session's queue up. Read
  // again when the owner replaced it while it was read.
  let read: Awaited<ReturnType<typeof readFileAt>> = 'changed';
  for (let i = 0; i < 3 && read === 'changed'; i++) read = await readFileAt(session.local('history', 'history.json'), () => undefined);
  if (typeof read === 'string') return none;
  try {
    const file = JSON.parse(read.bytes.toString('utf8')) as HistoryFile | null;
    return file && file.schemaVersion === SCHEMA_VERSION ? usableDesignStates(file) : none;
  } catch {
    return none;
  }
}

/**
 * Documents a state holds that no page shows (the brief, the record of what was exported, the to-do list and the
 * handover note): never read for a preview, so one lost from the store never keeps a design from being shown.
 */
const UNSHOWN = new Set([BRIEF_FILE, PUBLISHED_FILE, TASKS_FILE, HANDOVER_FILE]);

/**
 * The site a conversation branch's design state holds (#5172), for a live preview of it: every document of the state
 * that the site shows, read from History's blob store, in turn with the saves and sweeps queued before it, and read as
 * the project reads its folder with nothing taken from the folder or the open site, so it is the branch's design and
 * nothing else. The state is pinned as it is read (DesignPin), so a branch whose head moves on, or is deleted, while the
 * preview still shows it keeps the media it names until the preview lets go of it. Never writes, so a project open
 * read-only, or one the AI is at work on, can be looked at.
 */
export function branchSite(session: BranchesHost, source: BranchPreviewSource): Promise<BranchSite> {
  return session.serialize(async (): Promise<BranchSite> => {
    const ref = branchRef(await branchesNow(session), source);
    if (!ref) return { ok: false, message: BRANCH_STATE_GONE };
    const stored = new Map<string, string>();
    try {
      const manifest = await session.designManifest(ref);
      if (!manifest) return { ok: false, message: BRANCH_STATE_DAMAGED };
      for (const [path, hash] of manifest) if (!UNSHOWN.has(path)) stored.set(path, await session.getBlob(hash));
    } catch {
      return { ok: false, message: BRANCH_STATE_DAMAGED };
    }
    let state: ProjectState;
    try {
      state = (await readProject(session.dir, { only: stored })).state;
    } catch (e) {
      return { ok: false, message: `That design can’t be shown: ${(e as Error).message}` };
    }
    // Reading fills a component's missing code with nothing: a state without it is damaged, not empty.
    for (const def of Object.values(state.components))
      if (def.sourcePath && !stored.has(def.sourcePath)) return { ok: false, message: BRANCH_STATE_DAMAGED };
    let fatal: { message: string } | undefined;
    try {
      fatal = validateState(state, { sectionLinks: false }).find((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    } catch {
      // A document that reads but holds what no check expects.
      return { ok: false, message: BRANCH_STATE_DAMAGED };
    }
    if (fatal) return { ok: false, message: `That design can’t be shown: ${fatal.message}` };
    const pin: DesignPin = { ref };
    session.designPins.add(pin);
    return { ok: true, ref, state, pin };
  }, false);
}

/**
 * A preview no longer shows the state `pin` holds (branchSite). Once nothing holds that state, a sweep soon lets go of
 * what only it kept, unless `sweep` is false (every preview let go of as the preview stops or the project closes: the
 * next sweep is soon enough, and a close never waits for one).
 */
export function unpinDesign(session: BranchesHost, pin: DesignPin, sweep = true): void {
  if (!session.designPins.delete(pin) || !sweep) return;
  const held = (ref: string) =>
    [...session.designPins].some((p) => p.ref === ref) ||
    Object.values(session.history.branches ?? {}).some((b) => b.head === ref || b.base === ref);
  if (!held(pin.ref) && !session.readOnly) session.sweepSoon();
}
