/**
 * Conversation branches' design states (#5168): the site as each fork of an AI conversation starts from and as its
 * committed changes leave it, and the state each recent chat turn left, kept as manifests in History's blob store
 * (design-state.ts) and recorded in History's own file, so a save moves its branch's head in the journal that commits
 * it. Never a Saved version, and never anything in versions.git. ProjectSession delegates each of these to the
 * function of the same name here, handing itself over as the host.
 */
import { promises as fs } from 'node:fs';
import type { BranchPreviewSource, ConversationCheckout, ConversationDesignState } from '@shared/api';
import type { ApplyResult } from '@shared/ops';
import { SCHEMA_VERSION, type ProjectState } from '@shared/types';
import { BRIEF_FILE } from '@shared/brief';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { HANDOVER_FILE } from '@shared/handover-note';
import { PUBLISHED_FILE } from '@shared/published';
import { TASKS_FILE } from '@shared/tasks';
import { newAuthorReferencesProblem } from '@shared/authors';
import { defFile } from '@shared/component-paths';
import { canonicalJson } from '@shared/editorial/bytes';
import { validateState, type CoreValidation } from '@pipeline/validate';
import { contentModeOn } from '@pipeline/content-mode';
import { foreignSyncedEntry, strandedSyncedEntry } from '@engine/collections';
import { sourceIntegrityChange, syncedDependencyLoss } from '@engine/sources';
import { docsToState, MANIFEST_FILE, readProject, shareUnchanged } from './documents';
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
import { siteTheme } from '@catalogue/index';
import { designTheme } from '@engine/design-diff';
import { endpointNaming } from './endpoints';
import { sha, toJson } from './fsutil';
import { readFileAt } from './stable-read';
import type { ActiveRunInfo, BranchState, HistoryFile, PersistOptions, ReadOnlyInfo, SessionEvent } from './session-types';
import { DiskConflictError, FATAL_CODES, historyManifest, LOCK_UNCHECKED, sameDocument, UNSETTLED } from './session-shared';

/**
 * What a fork's start holds (forkStart): the project's design as it was asked for, and the head the fork made its
 * parent a branch at, if it did. The session holds it, from any sweep, until the fork is recorded or given up.
 */
export interface ForkStart extends DesignPin {
  enrolled: string | null;
  /** BranchesHost.checkouts as it started: a design put on the site since may have counted on the parent's branch. */
  checkouts: number;
  /**
   * `ref` is the site's design while another conversation's is on it (#5173): the parent, one that has never changed
   * the site, has no head of its own, so its latest reply forks from the design that reply's run left when it can.
   */
  borrowed?: true;
  /** `ref` was made from the site's documents as the fork started, so it reads whole: no need to read it again. */
  fromSite?: true;
  /**
   * Every fork made with it is recorded at `ref`, whichever reply it is forked through (#5179): the design a reply's
   * directions branch from, resolved once for all of them (directionSeed).
   */
  fixed?: true;
  /**
   * `ref` is the site's design as the fork started, which the parent's branch doesn't hold (#5437): one changed outside
   * the app, say. A fork from it is never recorded as starting from the parent's own design.
   */
  unclaimed?: true;
  /** `ref` is the parent's branch head as the fork started (#5437): a design of its own since its own fork. */
  atHead?: true;
}

const SITE_DOC = 'siteorigin/site.json';
const THEME_LOCK_DOC = 'siteorigin/theme-lock.json';

/** A theme lock document's text, parsed; undefined when there is none or it can't be read (designTheme checks its shape). */
function parsedLock(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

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
  /**
   * Whose design the site holds was not known as the project opened (settleBranch found no branch's): the owner picked
   * then took it as it was, so its head is not moved to it before another's design replaces it.
   */
  ownerUnknown: boolean;
  /**
   * The conversation that last took the site, the one it took it from (and whether whose design it was was known),
   * and the count of designs put on the site then (giveBack).
   */
  tookFrom: { id: string; from: string | null; unknown: boolean; checkouts: number } | null;
  /** A switch whose save stopped with its journal on disk, until Retry is done with it (stopMidSwitch). */
  stoppedSwitch: StoppedSwitch | null;
  stopMidSwitch: (to: string | null, docs: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, toUnknown?: boolean) => void;
  /**
   * How many times another conversation's design has been put on the site (checkoutBranch, #5170): a save asked for
   * before the latest of them lands on that design, never as the conversation it was asked in.
   */
  /** How many times another design has been put on the site, as the editor is told it (#5406). */
  designPuts: number;
  checkouts: number;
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
  /**
   * Tell the editor History changed (`history`), as a step does, or that the site is now conversation `id`'s design
   * (`site-conversation`, #5397), so its chat follows.
   */
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  stillOwner: () => Promise<boolean>;
  sweepSoon: () => void;
  committedDocs: () => Map<string, string>;
  designStateOf: (docs: ReadonlyMap<string, string>) => Promise<string>;
  designManifest: (ref: string) => Promise<Manifest | null>;
  designStateSite: (ref: string) => Promise<DesignStateSite>;
  loadProblem: (next: ProjectState) => Promise<string | null>;
  advanceBranch: (
    h: HistoryFile,
    owner: string | null | undefined,
    docs: ReadonlyMap<string, string>,
    live?: boolean
  ) => Promise<HistoryFile | null>;
  turnDesign: (runId: string) => Promise<TurnDesign>;
  runDesignState: (h: HistoryFile, runId: string, conversationId: string | null, docs: ReadonlyMap<string, string>) => Promise<HistoryFile>;
  readonly revision: number;
  state: ProjectState;
  coreOf: (state: ProjectState) => CoreValidation;
  docName: (path: string) => string;
  inHistoryNow: (path: string, text: string) => string;
  persist: (next: ProjectState, opts: PersistOptions) => Promise<SessionEvent>;
  publishing: <T>(fn: () => Promise<T>) => Promise<T>;
  unloadedEdit: (skip: Set<string>) => Promise<string | null>;
  writeBlocked: () => Promise<ApplyResult | null>;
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
  // The theme's own tokens as the release the site is on gives them (#5171, #5351): a state compared later resolves its
  // tokens as the site showed them, whatever release is installed by then. One blob per release, written once.
  const pack = siteTheme(
    designTheme({ site: { themeId: cache.themeOf(docs.get(SITE_DOC)) }, themeLock: parsedLock(docs.get(THEME_LOCK_DOC)) })
  );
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
    session.ownerUnknown = false;
  }, false);
}

/**
 * The conversation open in the editor now, for a command that saves only once something else is done (an image
 * converted, say): it saves into that conversation's branch (CommitOptions.branch) whatever is open by then.
 */
export function branchNow(session: BranchesHost): string | null {
  return session.branchWanted;
}

/** What the conversation store says of an open that may put a conversation's design on the site (checkoutBranch). */
export interface CheckoutAsk {
  /** The conversation's name, for the History step that puts its design on the site. */
  title: string;
  /**
   * The request going in this opening, if one is, and its conversation's name: it holds the site (or is about to), so
   * no other conversation's design replaces what it works on until it ends.
   */
  running: RunningAsk | null | (() => RunningAsk | null);
  /**
   * A request is working on a draft of this conversation's design (#5176, a variation): its design stays off the site
   * until it ends, so what it keeps becomes the conversation's design rather than being lost to the site's.
   */
  drafting?: () => boolean;
  /**
   * Whose design the site holds is not known (a project just opened, whose first conversation was picked without
   * being asked for): no branch is moved to the site as it is before another's design replaces it.
   */
  unknownOwner?: boolean;
  /**
   * The conversation takes the site as it is, whatever its own design: the one restored as the project opens, unless the
   * site holds exactly another branch's design.
   */
  adopt?: boolean;
  /** Whether the open is still the one wanted, asked as each of its turns comes: one overtaken does nothing. */
  current?: () => boolean;
  /**
   * The site is never given another design by this (a collaborator's request, #765): the conversation takes it only
   * when it has the design already, or none of its own.
   */
  keepSite?: boolean;
  /**
   * Why the site's saves stay with the branch they go to (#5403), said when the open would put another design there: an
   * edit made on the site is not saved yet. Any other conversation is opened to be read, the site kept as it is.
   */
  keepSaves?: string;
  /**
   * The open is for a request that only reads the site (Ask mode): beside another conversation's request, one with no
   * design of its own is asked about with the site as it is, which stays the other request's.
   */
  reading?: boolean;
  /**
   * The count of designs put on the site (checkouts) the request this is for was sent with, as it starts after waiting
   * its turn (#5169): a conversation with no design of its own takes the site only while it is still that design.
   */
  sentWith?: number;
}

/** Why a request that waited its turn does not start on a design put on the site since it was sent. */
export const MOVED_WHILE_WAITING =
  'The site’s design changed while your message waited its turn, so the AI didn’t start: check it still fits, then send it again.';

/** A request going on, by its conversation and that conversation's name. */
export type RunningAsk = { id: string | null; title: string | null };

/** Why a conversation's design can't be put on the site when it can't be read: it carries on from the site instead. */
export const DESIGN_UNREADABLE = 'This conversation’s saved design can’t be read, so it carries on from the site as it is.';

/** The ref `docs` would have as a design state, worked out without storing anything. */
function refOf(session: BranchesHost, docs: ReadonlyMap<string, string>): string {
  return sha(manifestText(session.designCache.leaves(docs)));
}

/**
 * Whether design state `ref`, taken to start a fork from (#5437), is branch head `head` as a design: the same ref, or,
 * for one read from the site (`onSite`), its design (an export since changes the site's record of what was published,
 * never its design).
 */
async function isHead(session: BranchesHost, head: string | null | undefined, ref: string, onSite: boolean): Promise<boolean> {
  return !!head && (head === ref || (onSite && (await sameDesign(session, head, session.committedDocs(), ref))));
}

/** The manifest as a design has it: what the site keeps as it is (the fields saved outside History, its ID) left out. */
function designManifestOf(text: string): Record<string, unknown> {
  const m = historyManifest(text);
  delete m.projectId;
  return m;
}

/**
 * Whether design state `ref` is the design of `docs` (whose ref is `here`): the same documents, but for what the site
 * keeps as it is whichever design it holds (its brief, the record of what was exported, the manifest's own fields).
 */
async function sameDesign(session: BranchesHost, ref: string | null, docs: ReadonlyMap<string, string>, here: string): Promise<boolean> {
  if (ref === null) return false;
  if (ref === here) return true;
  const there = await session.designManifest(ref).catch(() => null);
  if (!there) return false;
  const leaves = session.designCache.leaves(docs);
  for (const path of new Set([...leaves.keys(), ...there.keys()])) {
    if (path === BRIEF_FILE || path === PUBLISHED_FILE || leaves.get(path) === there.get(path)) continue;
    const blob = there.get(path);
    if (path !== MANIFEST_FILE || blob === undefined || !docs.has(path)) return false;
    try {
      if (!sameDocument(designManifestOf(docs.get(path)!), designManifestOf(await session.getBlob(blob)))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * The conversation other than `except` whose branch's design is `docs` (whose ref is `here`), if one's is: `prefer`
 * first, when several share it.
 */
async function designOf(
  session: BranchesHost,
  docs: ReadonlyMap<string, string>,
  here: string,
  except: string | null,
  prefer: string | null = null
): Promise<string | null> {
  const branches = Object.entries(session.history.branches ?? {})
    .filter(([k]) => k !== except)
    .sort(([a], [b]) => Number(b === prefer) - Number(a === prefer));
  for (const [k, b] of branches) if (b?.head === here) return k;
  for (const [k, b] of branches) if (b?.head && (await sameDesign(session, b.head, docs, here))) return k;
  return null;
}

/** The requests going on as the open asks: the one it was told of (being sent, or at work), and the project's own. */
function runsNow(session: BranchesHost, ask: CheckoutAsk): RunningAsk[] {
  const told = typeof ask.running === 'function' ? ask.running() : ask.running;
  const active = session.activeRun ? { id: session.activeRun.conversationId, title: null } : null;
  return [told, active].filter((r): r is RunningAsk => !!r);
}

/** Why another conversation's design waits for request `running` to end. */
const runHolds = (running: RunningAsk) =>
  `The AI is still working${running.title ? ` in “${running.title}”` : ''}, so the site keeps that conversation’s design until it finishes. Open this conversation again then to work on its design.`;

/** Why a conversation whose variation is being tried is opened to be read (#5176). */
export const VARIATION_BEING_TRIED =
  'The AI is still trying this variation, so the site keeps the design it has until it finishes. Open this conversation again then to see the variation on the site.';

/** Why a collaborator's request can't go while the site holds another design than its conversation's. */
export const SITE_KEPT = 'The site shows another design right now, so this request was not sent. Try again in a moment.';

/**
 * What opening conversation `id` does to the site, as things stand: its design put there (`load`), or the site kept as
 * it is (it is already there, the conversation has none of its own), with whether the branch whose design the site
 * holds has fallen behind it (`behind`: a change loaded from disk moves no branch).
 */
type CheckoutPlan =
  | { blocked: string }
  | { load: true; head: string; behind: boolean }
  | { load: false; behind: boolean; note?: string; reads?: true; design?: TakenDesign };

/**
 * Whether the site a conversation takes without anything loaded is its design (`known`), or one it carries on from that
 * is not (`unknown`, session.ownerUnknown). Not said: as it was, when the conversation holds the site already.
 */
type TakenDesign = 'known' | 'unknown';

async function checkoutPlan(session: BranchesHost, id: string, ask: CheckoutAsk): Promise<CheckoutPlan> {
  // A save that stopped after its journal puts its documents in on Retry: whose design the site holds waits for that.
  if (session.unsettled) return { blocked: UNSETTLED };
  if (ask.drafting?.()) return { blocked: VARIATION_BEING_TRIED };
  const docs = session.committedDocs();
  const here = refOf(session, docs);
  const outgoing = ask.unknownOwner || session.ownerUnknown ? null : session.branchOwner;
  const leaving = outgoing !== null && outgoing !== id ? branchOf(session.history, outgoing) : null;
  const behind = !!leaving && !(await sameDesign(session, leaving.head, docs, here));
  const head = branchOf(session.history, id)?.head ?? null;
  // While a request goes on, any other conversation is opened to be read until it ends: the site, and the saves made
  // meanwhile, are the request's. A question asked meanwhile in one with no design of its own is about the site as it
  // is. The request's own is shown with the site as the request has it once it is at work; until then, it is opened as
  // any is, and the request starts only on the design it was sent with (session-ai-runs.ts beginRun).
  const other = runsNow(session, ask).find((r) => r.id !== id);
  if (other) return !head && ask.reading ? { load: false, behind: false, reads: true } : { blocked: runHolds(other) };
  // With no design of its own, a request that waited starts only on the design it was sent with.
  if (!head && ask.sentWith !== undefined && ask.sentWith !== session.checkouts) return { blocked: MOVED_WHILE_WAITING };
  // The site is its design already, with whatever was loaded since that moved no branch: nothing to put there.
  if (session.activeRun || (outgoing === id && session.branchOwner === id)) return { load: false, behind };
  // An edit not saved yet belongs to the branch the site's saves go to (#5403): any other conversation is opened to be
  // read, its design (when it differs) left off the site, which is said.
  if (ask.keepSaves !== undefined)
    return head && !(await sameDesign(session, head, docs, here))
      ? { blocked: ask.keepSaves }
      : { load: false, behind: false, reads: true, note: ask.keepSaves };
  // It holds a site whose design is not known to be its own (restored as the project opened, or kept when its own
  // couldn't be read): kept as it is, edits made outside the app included, unless that is exactly another branch's
  // design, which its own, readable now, replaces.
  if (
    session.branchOwner === id &&
    head &&
    !(await sameDesign(session, head, docs, here)) &&
    (await designOf(session, docs, here, id)) === null
  )
    return { load: false, behind, design: 'unknown' };
  if (!head || (await sameDesign(session, head, docs, here))) return { load: false, behind, design: 'known' };
  // Restored as the project opens, it takes the site as it is, unless that is another branch's design: then it is shown
  // to be read, the site and its saves still that branch's, and its own design is put there once it is opened or sent
  // in. Putting it there unasked would be a step that drops what Undo took back before the project closed.
  if (ask.adopt)
    return (await designOf(session, docs, here, id)) === null
      ? { load: false, behind, design: 'unknown' }
      : { load: false, behind: false, reads: true };
  // Its own can't be read: it carries on from the site as it is, which is not its design (`unknown`) until it saves.
  if (!(await session.designManifest(head).catch(() => null))) return { load: false, behind, note: DESIGN_UNREADABLE, design: 'unknown' };
  if (ask.keepSite) return { blocked: SITE_KEPT };
  return { load: true, head, behind };
}

/**
 * The site is conversation `id`'s from now: the saves queued after this are its branch's. `design` says whether the
 * site is its design (TakenDesign): one that is not (a design it can't read, one restored as the project opens) moves
 * no head to the site before another's replaces it, until a change of its own lands. Not said, it stays as it was for
 * the conversation holding the site already, and is its design for one taking it.
 */
function take(session: BranchesHost, id: string, note?: string, design?: TakenDesign): ConversationCheckout {
  const held = session.branchOwner === id;
  if (!held) session.tookFrom = { id, from: session.branchOwner, unknown: session.ownerUnknown, checkouts: session.checkouts };
  session.branchOwner = id;
  session.branchWanted = id;
  session.ownerUnknown = design === 'unknown' || (design === undefined && held && session.ownerUnknown);
  return note ? { status: 'unchanged', message: note } : { status: 'unchanged' };
}

/**
 * Before another conversation's design replaces the site, or the site passes to another conversation, the branch whose
 * design it holds is moved to it as its changes have committed it: one saved as a conversation that is not a branch
 * yet becomes one (`enroll`), so switching back to it brings back what it left. Never one whose owner is not known.
 */
async function checkpoint(session: BranchesHost, id: string, ask: CheckoutAsk, enroll: boolean): Promise<void> {
  const outgoing = ask.unknownOwner || session.ownerUnknown ? null : session.branchOwner;
  if (!outgoing || outgoing === id || (!enroll && !branchOf(session.history, outgoing))) return;
  if (await recordRefusal(session)) return;
  const moved = await session.advanceBranch(session.history, outgoing, session.committedDocs());
  if (moved) await session.installHistory(moved);
}

/**
 * The documents of design state `head` as the site would take them: each read and checked, the manifest's own fields
 * saved outside History kept as they are now (Content mode, the project's name), and what the project says of itself
 * rather than of its design (its brief, the record of what was exported, its ID) left as it is. Null when it can't be
 * read.
 */
async function headDocs(session: BranchesHost, head: string): Promise<Map<string, string> | null> {
  const manifest = await session.designManifest(head).catch(() => null);
  if (!manifest) return null;
  const docs = new Map<string, string>();
  try {
    for (const [path, hash] of manifest)
      if (path !== BRIEF_FILE && path !== PUBLISHED_FILE) docs.set(path, session.inHistoryNow(path, await session.getBlob(hash)));
  } catch {
    return null;
  }
  for (const path of [BRIEF_FILE, PUBLISHED_FILE]) {
    const now = session.docs.get(path);
    if (now !== undefined) docs.set(path, now);
  }
  // Every state holds every document: one without the project's own is damaged, not empty.
  const own = docs.get(MANIFEST_FILE);
  if (own === undefined || !docs.has('siteorigin/site.json')) return null;
  // The project stays itself, as a Saved version's restore keeps it: its sources' secrets and publishing are found by it.
  try {
    const m = JSON.parse(own) as Record<string, unknown>;
    if (m.projectId !== session.state.manifest.projectId)
      docs.set(MANIFEST_FILE, toJson({ ...m, projectId: session.state.manifest.projectId }));
  } catch {
    return null;
  }
  return docs;
}

/**
 * Conversation `id` is opened (#5170): the site takes the design its own changes left it with, as one History step,
 * once the branch whose design the site holds now is moved to it (checkpoint). Nothing is written when the site holds
 * that design already, or the conversation has none of its own (it carries on from the site as it is). While a request
 * holds the site, in Content mode, in a project that can't be written here, or with a change made outside the app not
 * loaded yet, the conversation opens to be read, with the site as it is and still its owner's, and says why. Decided
 * in turn with every save; one that writes takes a turn of its own, and decides again.
 */
export async function checkoutBranch(session: BranchesHost, id: string, ask: CheckoutAsk): Promise<ConversationCheckout | null> {
  const first = await session.serialize(async (): Promise<ConversationCheckout | null | 'write'> => {
    if (ask.current && !ask.current()) return null;
    const plan = await checkoutPlan(session, id, ask);
    if ('blocked' in plan) return { status: 'blocked', message: plan.blocked };
    if (plan.load || plan.behind) return 'write';
    // Asked again after what deciding awaited: one overtaken meanwhile leaves the site's saves where they are.
    if (ask.current && !ask.current()) return null;
    return plan.reads ? toRead(plan.note) : take(session, id, plan.note, plan.design);
  }, false);
  return first === 'write' ? session.serialize(() => checkoutNow(session, id, ask)) : first;
}

/** Opened to be read, the site and its saves another's: said, when there is why. */
const toRead = (note?: string): ConversationCheckout => (note ? { status: 'unchanged', message: note } : { status: 'unchanged' });

async function checkoutNow(session: BranchesHost, id: string, ask: CheckoutAsk): Promise<ConversationCheckout | null> {
  if (ask.current && !ask.current()) return null;
  const plan = await checkoutPlan(session, id, ask);
  if ('blocked' in plan) return { status: 'blocked', message: plan.blocked };
  const keep = async (note?: string, design?: TakenDesign) => {
    if (plan.behind) await checkpoint(session, id, ask, false);
    return ask.current && !ask.current() ? null : take(session, id, note, design);
  };
  if (!plan.load) return plan.reads ? toRead(plan.note) : keep(plan.note, plan.design);
  const blocked = (message: string): ConversationCheckout => ({ status: 'blocked', message });
  const docs = await headDocs(session, plan.head);
  if (!docs) return keep(DESIGN_UNREADABLE, 'unknown');
  let next: ProjectState;
  try {
    next = shareUnchanged(session.state, session.docs, docsToState(docs, session.state), docs);
  } catch {
    return keep(DESIGN_UNREADABLE, 'unknown');
  }
  // Reading fills a component's missing code with nothing: a design without it is damaged, not empty.
  for (const def of Object.values(next.components))
    if (def.sourcePath && !docs.has(def.sourcePath)) return keep(DESIGN_UNREADABLE, 'unknown');
  const writes = new Set([...session.docs.keys(), ...docs.keys()].filter((p) => session.docs.get(p) !== docs.get(p)));
  // Only what the site keeps as it is differs (its brief, Content mode): its design is there already.
  if (!writes.size) return keep();
  const refused = await session.writeBlocked();
  if (refused) return blocked(refused.error?.message ?? LOCK_UNCHECKED);
  if (contentModeOn(session.state))
    return blocked(`Loading this conversation’s design would change the site’s design. ${CONTENT_MODE_UNLOCK}`);
  const problem = await session.loadProblem(next);
  if (problem) return blocked(`This conversation’s design can’t be loaded: ${problem}`);
  // A change made outside the app and not loaded yet would vanish under it: it waits for that.
  const outside = (path: string) => {
    const name = session.docName(path);
    return blocked(
      `${name.charAt(0).toUpperCase()}${name.slice(1)} changed outside the app. Open this conversation again in a moment to load its design.`
    );
  };
  const unloaded = await session.unloadedEdit(writes);
  if (unloaded) return outside(unloaded);
  await checkpoint(session, id, ask, true);
  // Asked again with nothing more awaited before the site changes: an open overtaken meanwhile, or a request that
  // started meanwhile, leaves the site as it is.
  if (ask.current && !ask.current()) return null;
  const other = runsNow(session, ask).find((r) => r.id !== id);
  if (other) return blocked(runHolds(other));
  // Its own request started meanwhile: the site is the request's.
  if (session.activeRun) return { status: 'unchanged' };
  // Whose design the site held, if that is known: Undo of the switch gives the site back to it, and to none otherwise.
  const from = ask.unknownOwner || session.ownerUnknown ? null : session.branchOwner;
  const before = session.docs;
  let failed: { error: unknown } | null = null;
  try {
    // A step of its own, so Undo takes it back (and the site back to `from`'s branch); its documents and generated
    // files reach the preview as one update. A request is never started meanwhile on the design it leaves: one starts
    // only on its own conversation's (session-ai-runs.ts beginRun), which this is not until it lands.
    await session.publishing(() =>
      session.persist(next, {
        label: `Switch to “${ask.title}”`,
        source: 'user',
        restore: true,
        wholeProject: true,
        branch: id,
        // Left a design no conversation was known to have (#5406): recorded, so taking the switch back says so.
        switched: { from, ...(from === null && (ask.unknownOwner || session.ownerUnknown) ? { unknown: true as const } : {}) },
        designMoves: true,
        holder: id
      })
    );
  } catch (e) {
    failed = { error: e };
  }
  // Once its documents are the project's (whatever a listener of the save threw), the site is the conversation's: a
  // save asked for before then lands on its design, as its own.
  if (session.docs !== before) {
    session.checkouts++;
    take(session, id, undefined, 'known');
    return { status: 'applied', revision: session.revision };
  }
  // One that stopped after its journal may put them in on Retry, or not (stopMidSwitch).
  if (session.unsettled) session.stopMidSwitch(id, docs, before);
  if (failed?.error instanceof DiskConflictError) return outside(failed.error.path);
  if (failed) throw failed.error;
  return keep();
}

/**
 * Why design `next` can't be put on the site, as Undo and Redo refuse a step for (travel): a project that could not be
 * opened again (a page now on a route it uses, changed outside the app since), a synced collection stranded or missing
 * what its entries need, a post crediting an author the directory lacks, or a component taken away that an API
 * endpoint left in place may import. Null when it can.
 */
export async function loadProblem(session: BranchesHost, next: ProjectState): Promise<string | null> {
  const now = session.state;
  const fatal = (s: ProjectState) => session.coreOf(s).core.filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  const already = new Set(fatal(now).map((d) => d.message));
  const broken = fatal(next).find((d) => !already.has(d.message));
  if (broken) return broken.message;
  // A collection it puts back holds only entries its source wrote, or the next sync refuses it.
  const restored = Object.keys(next.collections ?? {}).filter(
    (c) => JSON.stringify(now.collections?.[c] ?? null) !== JSON.stringify(next.collections?.[c])
  );
  const synced =
    strandedSyncedEntry(now, next) ??
    syncedDependencyLoss(now, next) ??
    sourceIntegrityChange(now, next) ??
    foreignSyncedEntry(next, restored);
  if (synced) return `it ${synced}`;
  const unnamed = newAuthorReferencesProblem(now, next);
  if (unnamed) return unnamed;
  // Taken away, or its code moved from where an endpoint may import it.
  const taken = Object.keys(now.components).filter(
    (c) => !next.components[c] || defFile(next.components[c]) !== defFile(now.components[c])
  );
  const named = await endpointNaming(
    session.dir,
    taken.map((c) => defFile(now.components[c]))
  );
  if (!named) return null;
  const def = now.components[taken.find((c) => defFile(now.components[c]) === named.path)!];
  return named.file
    ? `the API endpoint ${named.file} may import “${def.name}”, which it takes away.`
    : `not every API endpoint could be read to check that none imports “${def.name}”, which it takes away.`;
}

/**
 * A switch between two designs whose save stopped with its journal on disk (#5170): the conversation each design is
 * (`to` the one it was putting on the site, `from` the one there before, and whether that was known to be its design).
 */
export interface StoppedSwitch {
  to: string | null;
  /** `to` is null for a design no conversation was known to have (#5406). */
  toUnknown: boolean;
  docs: ReadonlyMap<string, string>;
  from: string | null;
  before: ReadonlyMap<string, string>;
  unknown: boolean;
}

/**
 * A switch to conversation `to`'s design `docs`, from `before`, stopped after its journal (a checkout, or Undo or Redo
 * of one): Retry may put its documents in, or set the journal aside and keep the design there. Until it is done, the
 * site's saves are no branch's, so none is given the other's design; then they are the one's whose design it holds
 * (settleStoppedSwitch).
 */
export function stopMidSwitch(
  session: BranchesHost,
  to: string | null,
  docs: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, string>,
  toUnknown = false
): void {
  session.stoppedSwitch = { to, toUnknown, docs, from: session.branchOwner, before, unknown: session.ownerUnknown };
  session.checkouts++;
  [session.branchOwner, session.branchWanted] = [null, null];
}

/**
 * Retry is done with the save a switch stopped in (stopMidSwitch): the site's saves are the conversation's whose design
 * it holds now, the one it was switching to or the one it was switching from, unless one was opened meanwhile.
 */
export function settleStoppedSwitch(session: BranchesHost): void {
  const at = session.stoppedSwitch;
  session.stoppedSwitch = null;
  if (!at) return;
  // Compared as designs (sameDesign): what the site keeps as it is (its brief, Content mode, the project file's own
  // fields) may have changed meanwhile.
  const design = (docs: ReadonlyMap<string, string>) => {
    const leaves = new Map(session.designCache.leaves(docs));
    for (const path of [BRIEF_FILE, PUBLISHED_FILE]) leaves.delete(path);
    const manifest = docs.get(MANIFEST_FILE);
    if (manifest !== undefined) leaves.set(MANIFEST_FILE, manifestKey(manifest));
    return sha(manifestText(leaves));
  };
  const here = design(session.committedDocs());
  const was = design(at.before);
  const landed = here === design(at.docs);
  // Another design than the one there as the switch stopped (#5406): put on the site now, so a publish or an export
  // asked for in between doesn't capture it.
  if (here !== was) session.designPuts++;
  // Given to a conversation meanwhile (a fresh one, as the chat's history was cleared): its, whatever design this left.
  if (session.branchOwner !== null) return;
  // Neither design: one no conversation is known to have (#5406).
  const [id, unknown] = landed ? [at.to, at.toUnknown] : here === was ? [at.from, at.unknown] : [null, true];
  // No conversation's: whether any is known to have it, told so, never as the main design when none is (#5406).
  if (id === null) session.ownerUnknown = unknown;
  if (id !== null) [session.branchOwner, session.branchWanted, session.ownerUnknown] = [id, id, unknown];
  // The switch's design put on the site, whoever's it is: the editor's chat follows, as it follows Undo and Redo of one
  // (#5397). One that kept the design it held leaves the chat as it is.
  if (landed) session.emit('site-conversation', at.to);
}

/** The project file as a design has it, whatever order its fields are in; as it is, when it can't be read. */
function manifestKey(text: string): string {
  try {
    return sha(canonicalJson(designManifestOf(text)));
  } catch {
    return sha(text);
  }
}

/** Whether conversation `id`'s branch head is the design of `docs` (#5170). */
export function headIsDesign(session: BranchesHost, id: string, docs: ReadonlyMap<string, string>): Promise<boolean> {
  return sameDesign(session, branchOf(session.history, id)?.head ?? null, docs, refOf(session, docs));
}

/**
 * `h` with conversation `id`'s branch moved from the design of `before` to that of `after`, or null when its head is
 * not `before`'s design (#5170, CommitOptions.follows).
 */
export async function followBranch(
  session: BranchesHost,
  h: HistoryFile,
  id: string,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>
): Promise<HistoryFile | null> {
  const head = branchOf(h, id)?.head ?? null;
  if (!(await sameDesign(session, head, before, refOf(session, before)))) return null;
  return session.advanceBranch(h, id, after);
}

/**
 * As the project opens, with conversation `id` shown first without being asked for (#5170): the site holds the design
 * of the branch whose head it is (as checkoutBranch compares designs), so saves go to that one when it is another's;
 * otherwise to `id`, which takes the site as it is. Which conversation that is, and whether the site is its design.
 */
export function settleBranch(session: BranchesHost, id: string): Promise<{ owner: string; exact: boolean }> {
  return session.serialize(async () => {
    const docs = session.committedDocs();
    const here = refOf(session, docs);
    const own = await sameDesign(session, branchOf(session.history, id)?.head ?? null, docs, here);
    const other = own ? null : await designOf(session, docs, here, id, session.history.holder ?? null);
    const owner = other ?? id;
    take(session, owner);
    const exact = own || other !== null;
    // A conversation with no design of its own yet (a new project's first) has the site as its first design.
    session.ownerUnknown = !exact && !!branchOf(session.history, owner)?.head;
    return { owner, exact };
  }, false);
}

/**
 * Conversation `id` took the site for a request that was not sent after all (#5170): the site, and its saves, go back
 * to the conversation it took them from, unless they have changed hands, or another design was put on the site, since.
 */
export function giveBack(session: BranchesHost, id: string): Promise<void> {
  return session.serialize(async () => {
    const took = session.tookFrom;
    if (!took || took.id !== id || session.branchOwner !== id || session.branchWanted !== id || took.checkouts !== session.checkouts)
      return;
    [session.branchOwner, session.branchWanted, session.ownerUnknown] = [took.from, took.from, took.unknown];
    session.tookFrom = null;
  }, false);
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
  return withBranches(h, { ...h.branches, [owner]: branch ? { ...branch, head } : { base: null, head } });
}

/**
 * Whether conversation `id` is still the project's (#5170): it has a branch (a new one's first transcript is saved after
 * its request lets the project go), or its file.
 */
export async function conversationKept(session: BranchesHost, id: string): Promise<boolean> {
  return !!branchOf(session.history, id) || (await chatSaved(session, id));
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
 * a project that can't be written here, nor for a turn of conversation `conversationId` while the site doesn't hold
 * that conversation's design (#5170): another's, or one it carries on from that is not its own (a request that ended
 * before its own was put there, a question asked beside another's request) left nothing of its conversation's.
 */
export function noteTurnState(session: BranchesHost, runId: string, conversationId?: string): Promise<void> {
  return session.serialize(async () => {
    if ((session.history.turnStates ?? []).some((t) => t.runId === runId)) return;
    if (conversationId !== undefined && (session.branchOwner !== conversationId || session.ownerUnknown)) return;
    if (await recordRefusal(session)) return;
    const ref = await session.designStateOf(session.committedDocs());
    await session.installHistory(withTurnState(session.history, runId, ref));
    // Which turns' designs are kept changed (an older one may have aged out): the editor's forks offered read it (#5173).
    session.emit('history');
  });
}

/** The design state chat turn `runId` left (#5168), or why there is none: aged out of History, or its manifest unreadable. */
export async function turnDesign(session: BranchesHost, runId: string): Promise<TurnDesign> {
  const turn = (session.history.turnStates ?? []).findLast((t) => t.runId === runId);
  if (!turn) return { unavailable: 'history-pruned' };
  const manifest = await session.designManifest(turn.ref).catch(() => null);
  return manifest ? { ref: turn.ref } : { unavailable: 'state-unreadable' };
}

/** Why a fork asked for with its design (#5173) was refused: the design its reply's turn left can't be had. */
function forkDesignRefusal(why: 'history-pruned' | 'state-unreadable'): string {
  return why === 'history-pruned'
    ? 'The site’s design at that reply is no longer kept, so the conversation can’t be forked from there.'
    : 'The site’s design at that reply couldn’t be read, so the conversation can’t be forked from there.';
}

/**
 * Which of chat turns `runIds` still have the design state they left kept (#5173), in turn with the saves queued before
 * the question: those a fork can start from.
 */
export function keptTurnDesigns(session: BranchesHost, runIds: readonly string[]): Promise<Set<string>> {
  return session.serialize(async () => {
    const kept = new Set((session.history.turnStates ?? []).map((t) => t.runId));
    return new Set(runIds.filter((id) => kept.has(id)));
  }, false);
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
    const owns = session.branchOwner === parentId || session.activeRun?.conversationId === parentId;
    // A parent the site doesn't hold now (another conversation's design is on it, its own read beside it, #5173) forks
    // from its own branch's head: the design it has, never the one on the site.
    const head = owns ? null : (branchOf(session.history, parentId)?.head ?? null);
    const held = branchOf(session.history, parentId);
    const site = head ?? (await session.designStateOf(session.committedDocs()));
    const atHead = await isHead(session, held?.head, site, owns);
    // At its parent's head as a design, it starts from that state itself, so forks of one design share one ref (an
    // export since changes only the site's record of what was published, which a checkout keeps as it is).
    const ref = atHead && held?.head ? held.head : site;
    const start: ForkStart = {
      ref,
      enrolled: null,
      checkouts: session.checkouts,
      ...(head ? {} : { fromSite: true as const }),
      ...(owns || head ? {} : { borrowed: true as const }),
      ...(owns && held && !atHead ? { unclaimed: true as const } : {}),
      ...(atHead ? { atHead: true as const } : {})
    };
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
  parentRunId: string | null,
  requireDesign = false
): Promise<ConversationDesignState> {
  return session.serialize(async () => {
    try {
      const why = await recordRefusal(session);
      if (why) throw new Error(why);
      // A parent with no design of its own: its latest reply's, while kept; asked for with its design, never another's.
      const latest = async (): Promise<TurnDesign> => {
        if (!start.borrowed) return { ref: start.ref };
        const own: TurnDesign = parentRunId === null ? { unavailable: 'history-pruned' } : await session.turnDesign(parentRunId);
        return 'ref' in own || requireDesign ? own : { ref: start.ref };
      };
      const at: TurnDesign = start.fixed
        ? { ref: start.ref }
        : turn === null
          ? await latest()
          : turn.runId
            ? await session.turnDesign(turn.runId)
            : { unavailable: 'history-pruned' };
      // Asked for with its design (#5173): one that can't be had is refused before anything is recorded.
      if (requireDesign && 'unavailable' in at) throw new Error(forkDesignRefusal(at.unavailable));
      // A state that isn't the site's as it is now (an earlier reply's, or a parent's own head beside another's design)
      // is read whole first: one whose stored documents are gone would fork a design that can never be put on the site.
      const fromSite = (turn === null && 'ref' in at && at.ref === start.ref && !!start.fromSite) || !!start.fixed;
      if (requireDesign && 'ref' in at && !fromSite && !(await headDocs(session, at.ref)))
        throw new Error(forkDesignRefusal('state-unreadable'));
      const child: BranchState = 'ref' in at ? { base: at.ref, head: at.ref } : { base: null, head: null };
      const branches = { ...session.history.branches, [childId]: child };
      let enrolled: string | null = null;
      if (!branchOf(session.history, parentId)) {
        const own = parentRunId === null ? null : await session.turnDesign(parentRunId);
        enrolled = own && 'ref' in own ? own.ref : start.ref;
        branches[parentId] = { base: null, head: enrolled };
      }
      // Its base is its parent's own design as it was then (#5437): never a site the parent's branch didn't hold as the
      // fork started (one changed outside the app, say), nor another conversation's design a parent with none of its
      // own borrowed, unless the parent takes that as its own here.
      const unclaimed = !!start.unclaimed && turn === null && 'ref' in at && at.ref === start.ref;
      if ('ref' in at && !unclaimed && (!start.borrowed || branches[parentId]?.head === at.ref)) {
        child.parent = parentId;
        // Forked at the parent's head as it was then, not a reply it inherited: a fork of a fork compares through it.
        if (start.atHead && at.ref === start.ref) child.fromHead = true;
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
 * put it: one a change of its own has moved since is the parent's, and so is one another design was put on the site
 * since, which may have taken the parent's design from the site with its head where the fork put it (#5170).
 */
export function forkAbandon(session: BranchesHost, start: ForkStart, parentId: string, childId: string | null): Promise<void> {
  return session.serialize(async () => {
    session.designPins.delete(start);
    const parent =
      start.enrolled && start.checkouts === session.checkouts && branchOf(session.history, parentId)?.head === start.enrolled
        ? parentId
        : null;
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
 * The conversations among `ids` (all of them, for null: the history cleared) whose own designs deleting them would lose
 * (#5429), as dropBranches would drop their branches now: each whose head is not the site's design, and that no branch
 * left holds as its head. Its design can't be reopened once its branch goes, while the site's design stays, with its
 * undo history. A fork's base that keeps the same state shows it only as a baseline, which can't be put on the site, so
 * it keeps nothing reopenable. None in a project that can't be written here, where nothing is dropped. Only reads.
 */
export function designsLost(session: BranchesHost, ids: string[] | null): Promise<string[]> {
  return session.serialize(async () => {
    if (session.readOnly) return [];
    const all = session.history.branches ?? {};
    const gone = new Set(ids === null ? Object.keys(all) : ids.filter((id) => Object.hasOwn(all, id)));
    const kept = new Set(Object.entries(all).flatMap(([id, b]) => (!gone.has(id) && b?.head ? [b.head] : [])));
    const docs = session.committedDocs();
    const here = refOf(session, docs);
    const lost: string[] = [];
    for (const id of gone) {
      const head = all[id]?.head ?? null;
      if (head && !kept.has(head) && !(await sameDesign(session, head, docs, here))) lost.push(id);
    }
    return lost;
  }, false);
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
function branchRef(h: HistoryFile, source: BranchPreviewSource): string | null {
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
    const read = await session.designStateSite(ref);
    if (!read.ok) return read;
    const pin: DesignPin = { ref };
    session.designPins.add(pin);
    return { ok: true, ref, state: read.state, pin };
  }, false);
}

/** A design state read as a site (designStateSite), with the manifest naming its documents, or why it can't be. */
export type DesignStateSite = { ok: true; state: ProjectState; manifest: Manifest } | { ok: false; message: string };

/**
 * The site design state `ref` holds (branchSite, and adopting a variation, #5177): every document of the state that the
 * site shows, read from History's blob store as the project reads its folder, with nothing taken from the folder or the
 * open site, then checked as a project is as it opens. Read in the queue of writes by the caller, so no sweep takes
 * what it reads meanwhile; nothing is held once it returns.
 */
export async function designStateSite(session: BranchesHost, ref: string): Promise<DesignStateSite> {
  const stored = new Map<string, string>();
  let manifest: Manifest | null;
  try {
    manifest = await session.designManifest(ref);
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
  return { ok: true, state, manifest };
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

// -------------------------------------------------------------------------
// Variations on drafts (#5176)
// -------------------------------------------------------------------------

/** Said when variations of a conversation can't start because no design of its own can be had. */
export const VARIATIONS_NO_DESIGN =
  'The site shows another conversation’s design right now, and this one has none of its own yet, so variations can’t start from it. Try again once the other request finishes.';
/** Said of a variation whose conversation was deleted, or lost its design, while it was being tried. */
export const VARIATION_GONE = 'This conversation was deleted while the variation was being tried, so nothing was kept.';
/** Said of a variation whose conversation's design changed while it was being tried. */
export const VARIATION_MOVED =
  'This conversation’s design changed while the variation was being tried, so the variation wasn’t kept. Try it again.';
/** Said of a variation whose conversation's design was put on the site while it was being tried. */
export const VARIATION_ON_SITE =
  'This conversation’s design was put on the site while the variation was being tried, so the variation wasn’t kept. Try it again.';

/**
 * The design variations of conversation `parentId` start from (#5176), as the reply `runId` that says they are being
 * tried is added to it: the site as its committed changes leave it while the site is the parent's (the parent becomes a
 * branch at it, as a fork's parent does, so a change it commits meanwhile is its own), else the parent's own head. Held
 * from any sweep until every variation is forked from it (each a fork of that reply, recorded at its ref by forkRecord)
 * and it is let go of (unpinDesign), or given up (forkAbandon), and recorded as the design state turn `runId` left, so a
 * fork from that reply later starts from it too. Throws, saying why, when the
 * project can't be written here or the parent has no design to start from.
 */
export function variationSeed(session: BranchesHost, parentId: string, runId: string): Promise<ForkStart> {
  return session.serialize(async () => {
    const why = await recordRefusal(session);
    if (why) throw new Error(why);
    const owns = session.branchOwner === parentId && !session.ownerUnknown;
    const branch = branchOf(session.history, parentId);
    let ref: string;
    let enrolled: string | null = null;
    if (owns) {
      ref = await session.designStateOf(session.committedDocs());
      if (!branch) enrolled = ref;
    } else {
      if (!branch?.head) throw new Error(VARIATIONS_NO_DESIGN);
      if (!(await session.designManifest(branch.head).catch(() => null))) throw new Error(BRANCH_STATE_DAMAGED);
      ref = branch.head;
    }
    // Kept as the site's own state: its draft is read from it (draftSeed), the record of what was exported with it.
    const atHead = await isHead(session, branch?.head, ref, owns);
    const branches = enrolled ? { ...session.history.branches, [parentId]: { base: null, head: enrolled } } : session.history.branches;
    await installOrUndo(session, withTurnState(withBranches(session.history, branches ?? {}), runId, ref));
    const start: ForkStart = { ref, enrolled, checkouts: session.checkouts, ...(atHead ? { atHead: true as const } : {}) };
    session.designPins.add(start);
    return start;
  });
}

/** Said when a reply's design directions can't branch because the design they would start from can't be had. */
export const DIRECTIONS_NO_DESIGN =
  'The site’s design at that reply is no longer kept, and this conversation has no design of its own, so its directions can’t be tried.';

/**
 * The design a reply's design directions branch from (#5179), resolved once for every branch Try this direction or
 * Compare all directions makes from that reply at once, so they all start alike. A reply with a direction branched
 * before (`reply.sibling`) branches the rest from the design that one started from, while it is kept, so a change made
 * between the clicks never sets one direction apart from another. Otherwise the reply's design as Fork from here
 * (#5173) takes it: for the conversation's latest reply (`reply.latest`), its design now (the site as its committed
 * changes leave it while the site is the parent's, else its own branch's head); for an earlier reply, or a latest one
 * whose conversation has no design of its own, the design its turn (`reply.runId`) left, while that is kept. A parent
 * that holds the site and is not a branch yet becomes one at the site's design, as a fork's parent does, so a change
 * it commits meanwhile is its own. Every fork made with it is recorded at its ref (`fixed`). Held from any sweep until
 * each is forked and it is let go of (unpinDesign), or given up (forkAbandon). Never writes a turn's state. Throws,
 * saying why, when the project can't be written here or the design can't be had.
 */
export function directionSeed(
  session: BranchesHost,
  parentId: string,
  reply: { runId?: string; latest: boolean; sibling?: string }
): Promise<ForkStart> {
  return session.serialize(async () => {
    const why = await recordRefusal(session);
    if (why) throw new Error(why);
    const owns = session.branchOwner === parentId && !session.ownerUnknown;
    const branch = branchOf(session.history, parentId);
    const before = reply.sibling ? (branchOf(session.history, reply.sibling)?.base ?? null) : null;
    const kept = before && (await headDocs(session, before)) ? before : null;
    // The site's design, wanted to start from, or to enrol a parent that holds the site and is not a branch yet.
    const site = owns && (!kept || !branch) ? await session.designStateOf(session.committedDocs()) : null;
    let ref: string;
    if (kept) ref = kept;
    else if (reply.latest && site) ref = site;
    else if (reply.latest && branch?.head) {
      // Read whole, as an earlier reply's is: a head whose stored documents are gone would fork a design that can never
      // be put on the site.
      if (!(await headDocs(session, branch.head))) throw new Error(BRANCH_STATE_DAMAGED);
      ref = branch.head;
    } else {
      const at: TurnDesign = reply.runId ? await session.turnDesign(reply.runId) : { unavailable: 'history-pruned' };
      if ('unavailable' in at) throw new Error(reply.latest ? DIRECTIONS_NO_DESIGN : forkDesignRefusal(at.unavailable));
      if (!(await headDocs(session, at.ref))) throw new Error(forkDesignRefusal('state-unreadable'));
      ref = at.ref;
    }
    const enrolled = site && !branch ? site : null;
    if (enrolled)
      await installOrUndo(
        session,
        withBranches(session.history, { ...session.history.branches, [parentId]: { base: null, head: enrolled } })
      );
    // A direction branched before from this reply lends its start: from the parent's head, as that one recorded.
    const first = kept ? branchOf(session.history, reply.sibling) : null;
    const atHead = first ? first.parent === parentId && !!first.fromHead : await isHead(session, branch?.head, ref, ref === site);
    const start: ForkStart = { ref, enrolled, checkouts: session.checkouts, fixed: true, ...(atHead ? { atHead: true as const } : {}) };
    session.designPins.add(start);
    return start;
  });
}

/**
 * Whether a reply in conversation `id` could branch design directions now (#5179): it holds the site as its own, so the
 * design its turn leaves is kept, or it has a design of its own. One read beside another conversation's request has
 * neither, so its directions could never be branched: they are not offered to it (directionSeed).
 */
export function directionsReady(session: BranchesHost, id: string): boolean {
  // The one the editor opened holds the site once the saves queued before it are written (ownBranch), as its turn ends.
  const holds = session.branchOwner === id ? !session.ownerUnknown : session.branchWanted === id;
  return holds || !!branchOf(session.history, id)?.head;
}

/** The head of conversation `id`'s branch (#5168), or null when it has no design of its own. */
export function branchHead(session: BranchesHost, id: string): string | null {
  return branchOf(session.history, id)?.head ?? null;
}

/**
 * A variation's draft (#5176): the site conversation `id`'s branch head holds, every document of it read from History's
 * blob store (the ones no page shows too, so the draft keeps them as they are when it is committed), as the project
 * reads its folder with nothing taken from the folder or the open site. Pinned as it is read (DesignPin), until the draft
 * lets go of it (unpinDesign). Never writes.
 */
export function draftSeed(session: BranchesHost, id: string): Promise<BranchSite> {
  return session.serialize(async (): Promise<BranchSite> => {
    const ref = branchOf(session.history, id)?.head ?? null;
    if (!ref) return { ok: false, message: BRANCH_STATE_GONE };
    const stored = new Map<string, string>();
    try {
      const manifest = await session.designManifest(ref);
      if (!manifest) return { ok: false, message: BRANCH_STATE_DAMAGED };
      for (const [path, hash] of manifest) stored.set(path, await session.getBlob(hash));
    } catch {
      return { ok: false, message: BRANCH_STATE_DAMAGED };
    }
    let state: ProjectState;
    try {
      state = (await readProject(session.dir, { only: stored })).state;
    } catch (e) {
      return { ok: false, message: `That design can’t be worked on: ${(e as Error).message}` };
    }
    for (const def of Object.values(state.components))
      if (def.sourcePath && !stored.has(def.sourcePath)) return { ok: false, message: BRANCH_STATE_DAMAGED };
    let fatal: { message: string } | undefined;
    try {
      fatal = validateState(state, { sectionLinks: false }).find((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    } catch {
      return { ok: false, message: BRANCH_STATE_DAMAGED };
    }
    if (fatal) return { ok: false, message: `That design can’t be worked on: ${fatal.message}` };
    // Content mode is this working copy's (#2403), never a design's: the draft is edited as the site is now.
    const manifest = { ...state.manifest };
    delete manifest.editingMode;
    if (session.state.manifest.editingMode) manifest.editingMode = session.state.manifest.editingMode;
    state = { ...state, manifest };
    const pin: DesignPin = { ref };
    session.designPins.add(pin);
    return { ok: true, ref, state, pin };
  }, false);
}

/**
 * `h` with every switch to or from conversation `id` marked as one a variation was kept in since (#5176,
 * HistoryEntry.switched.kept): Undo and Redo never cross it for that conversation again.
 */
function keptSince(h: HistoryFile, id: string): HistoryFile {
  let marked = false;
  const entries = h.entries.map((e) => {
    const s = e.switched;
    if (!s || (s.from !== id && s.to !== id && s.back !== id) || s.kept?.includes(id)) return e;
    marked = true;
    return { ...e, switched: { ...s, kept: [...(s.kept ?? []), id] } };
  });
  return marked ? { ...h, entries } : h;
}

/** How a variation's draft was committed (commitDraft): kept, or why not. `cancelled`: it was no longer wanted. */
export type DraftCommit = { ok: true; ref: string } | { ok: false; message: string; cancelled?: true };

/**
 * Keep variation run `runId`'s draft (#5176): its documents (`docs`) stored as a design state, which conversation `id`'s
 * branch head moves to, and the state the run's turn left. Only while the branch's head is still the design the draft
 * started from (`startRef`), and the site is not that conversation's (its design put on the site meanwhile is the
 * author's to edit, which the draft would leave behind): otherwise nothing is kept, and the answer says why. Nothing of
 * the site changes, nor its History steps or revision. `stillWanted` is asked as its turn comes and just before History
 * is written: false keeps nothing (`cancelled`).
 */
export function commitDraft(
  session: BranchesHost,
  id: string,
  startRef: string,
  runId: string,
  docs: ReadonlyMap<string, string> | null,
  stillWanted?: () => boolean
): Promise<DraftCommit> {
  return session.serialize(async (): Promise<DraftCommit> => {
    const stopped: DraftCommit = { ok: false, message: 'Stopped.', cancelled: true };
    if (stillWanted && !stillWanted()) return stopped;
    const why = await recordRefusal(session);
    if (why) return { ok: false, message: why };
    const branch = branchOf(session.history, id);
    if (!branch) return { ok: false, message: VARIATION_GONE };
    // A turn that changed nothing records the design it started from as its own, and moves no head: stored again, the
    // same documents could hash to another state (the theme's tokens read as they are now).
    if (docs === null) {
      if (stillWanted && !stillWanted()) return stopped;
      await installOrUndo(session, withTurnState(session.history, runId, startRef));
      return { ok: true, ref: startRef };
    }
    if (branch.head !== startRef) return { ok: false, message: VARIATION_MOVED };
    if (session.branchOwner === id) return { ok: false, message: VARIATION_ON_SITE };
    const next = await session.runDesignState(session.history, runId, id, docs);
    // Asked again with nothing more awaited before History is written: from there, the variation is kept.
    if (stillWanted && !stillWanted()) return stopped;
    if (branchOf(session.history, id)?.head !== startRef || session.branchOwner === id) return { ok: false, message: VARIATION_MOVED };
    await installOrUndo(session, keptSince(next, id));
    return { ok: true, ref: branchOf(next, id)!.head! };
  });
}
