/**
 * A live-session guest's own Undo and Redo (#4648). The host's History is one line of steps, the host's and every
 * guest's together, and only the host moves along it. A guest takes back, or puts back, one step of its own admission
 * at a time, on its own: what that step changed goes back to how the step found it (or forward to how it left it), as
 * a new step at the end of History that names the guest, so the host sees it and can undo it like any other. Every
 * other step, the host's, the AI's and other guests', stays as it is.
 *
 * Which step that is comes from History alone, read in order for the guest's admission (`guestGrant`): each edit of
 * its own goes onto its Undo, each of its Undos moves that edit onto its Redo, and each of its Redos moves it back; a
 * new edit of its own ends what its Redo could bring back. A step the host undid is not in the project, so it is no
 * longer the guest's to undo: the host's Redo brings it back. A step History let go of is gone for the guest too.
 *
 * A step is taken back only where nobody else has changed what it changed since: each element of a page or of the
 * header or footer, and each other field of a document, is checked on its own, so the host's edit of another element
 * on the same page never stands in the way. A step that made or deleted a whole document is checked as that document.
 */
import type { ApplyResult, ToolError } from '@shared/ops';
import type { NodeTree, ProjectState } from '@shared/types';
import { sameValue } from '@shared/same';
import { themePinProblem } from '@catalogue/index';
import { lockedChange } from '@engine/locks';
import { allTrees, anchorsInUse, childLists } from '@engine/tree';
import { syncedEntryChange, foreignSyncedEntry, strandedSyncedEntry } from '@engine/collections';
import { sourceIntegrityChange, syncedDependencyLoss } from '@engine/sources';
import { newAuthorReferencesProblem } from '@shared/authors';
import { contentModeOn } from '@pipeline/content-mode';
import { diagnosticKey } from '@pipeline/validate';
import { CUSTOM_SOURCE_RE, DOC_DIR, MANIFEST_FILE, collectionPathOf, collectionsFromDocs, docsToState, shareUnchanged } from './documents';
import { sha, toJson } from './fsutil';
import { DiskConflictError, FATAL_CODES, GuardRefusal, OUTSIDE_HISTORY } from './session-shared';
import type { SavedVersionsHost } from './session-saved-versions';
import type { GuestAccess, HistoryEntry, HistoryFile } from './session-types';

export type GuestStepDirection = 'undo' | 'redo';

/** A step of the guest's own its Undo or Redo would take, by its History ID, with the name the guest gave its edit. */
export interface GuestHistoryOffer {
  entryId: string;
  label: string;
  /** What the guest's admission let it do when it made that edit (HistoryEntry.guestAccess): the host's to weigh, never sent. */
  access?: GuestAccess;
}
/** What a guest's Undo and Redo would take now: each null when there is nothing of its own to take. */
export interface GuestHistoryOffers {
  undo: GuestHistoryOffer | null;
  redo: GuestHistoryOffer | null;
}

/** A guest's edit on its Undo or its Redo, with where in History it last moved (its own step, or its latest Undo or Redo). */
interface Stacked {
  entry: HistoryEntry;
  at: number;
}

/**
 * The guest's own edits, on its Undo and on its Redo, oldest first, read from the steps History has applied. A step the
 * AI made for the guest (#769) is never one of them: taking back an AI turn is the host's (revertAiEntry).
 */
function guestStacks(h: HistoryFile, grant: string): { undo: Stacked[]; redo: Stacked[] } {
  const undo: Stacked[] = [];
  const redo: Stacked[] = [];
  for (let at = 0; at < h.cursor && at < h.entries.length; at++) {
    const e = h.entries[at];
    if (e.guestGrant !== grant || e.runId) continue;
    const step = e.guestStep;
    if (!step) {
      undo.push({ entry: e, at });
      redo.length = 0;
      continue;
    }
    // The edit it took back or put back, where History still holds it: once let go of, its marks mean nothing.
    const [from, to] = step.direction === 'undo' ? [undo, redo] : [redo, undo];
    const i = from.findLastIndex((s) => s.entry.id === step.of);
    if (i >= 0) to.push({ entry: from.splice(i, 1)[0].entry, at });
  }
  return { undo, redo };
}

/** The name a guest gave its edit: History's, without the guest's name the host's History adds after it. */
export function guestStepLabel(entry: HistoryEntry): string {
  const suffix = entry.guestName ? ` (${entry.guestName})` : '';
  return suffix && entry.label.endsWith(suffix) ? entry.label.slice(0, -suffix.length) : entry.label;
}

/** What the guest of admission `grant` would undo and redo now. */
export function guestHistoryOffers(h: HistoryFile, grant: string): GuestHistoryOffers {
  const { undo, redo } = guestStacks(h, grant);
  const offer = (s: Stacked | undefined): GuestHistoryOffer | null =>
    s ? { entryId: s.entry.id, label: guestStepLabel(s.entry), ...(s.entry.guestAccess ? { access: s.entry.guestAccess } : {}) } : null;
  return { undo: offer(undo.at(-1)), redo: offer(redo.at(-1)) };
}

/** A guest's Undo or Redo, as the host's live session asks for it. */
export interface GuestHistoryAsk {
  /** The guest's admission, and the name it was let in under. */
  grant: string;
  name: string;
  direction: GuestStepDirection;
  /** The step it was offered (GuestHistoryOffer.entryId): taken only while that is still the one it would take. */
  entryId: string;
  /**
   * Why the guest may not take back or put back `entry` now: its access narrowed since it made it, or what it may
   * change is no longer what it changed. Asked with the project as the edit itself found it (`before`) and left it
   * (`after`), whichever way this step goes, the project as this step would leave it (`next`), and for an Undo once a
   * step since has changed a design (a component's definition or code), `next` with the designs as the edit found
   * them (`then`, else null): what the Undo brings back of a contact form must send its messages as it did then.
   */
  refusal: (
    entry: HistoryEntry,
    edit: { before: ProjectState; after: ProjectState },
    next: ProjectState,
    then: ProjectState | null
  ) => ToolError | null;
  /** The grant asked again as the last thing before anything is written (CommitOptions.guard). */
  guard: (next: ProjectState | null) => ToolError | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTree = (v: Record<string, unknown>) => Array.isArray(v.rootIds) && isRecord(v.nodes);
const SITE_DOC = `${DOC_DIR}/site.json`;
/** No collection a guest's step may rewrite the synced entries of: none (see travel's `restoredOnly`). */
const NONE: ReadonlySet<string> = new Set();

/**
 * The parts of a document a guest's step is checked and taken back by, each a path into it: every field, every element
 * of a page (and of the header and footer, which site.json holds) on its own. The manifest's fields saved outside
 * History are no step's, so none is a part. Null for a document that is not a JSON
 * object, which is checked whole.
 */
function partsOf(path: string, doc: unknown): Map<string, { at: string[]; value: unknown }> | null {
  if (!path.endsWith('.json') || !isRecord(doc)) return null;
  const parts = new Map<string, { at: string[]; value: unknown }>();
  const put = (at: string[], value: unknown) => parts.set(JSON.stringify(at), { at, value });
  const fields = (obj: Record<string, unknown>, at: string[]) => {
    for (const [k, v] of Object.entries(obj)) {
      if (path === MANIFEST_FILE && !at.length && (OUTSIDE_HISTORY as readonly string[]).includes(k)) continue;
      if (k === 'nodes' && isTree(obj)) for (const [id, n] of Object.entries(v as Record<string, unknown>)) put([...at, k, id], n);
      else if (path === SITE_DOC && !at.length && k === 'shell' && isRecord(v))
        for (const [part, tree] of Object.entries(v)) {
          if (isRecord(tree) && isTree(tree)) fields(tree, [k, part]);
          else put([k, part], tree);
        }
      else put([...at, k], v);
    }
  };
  fields(doc, []);
  return parts;
}

/** The parts two versions of a document differ in, by key: in one and not the other, or not the same value. */
function changedParts(a: Map<string, { value: unknown }>, b: Map<string, { value: unknown }>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => !sameValue(a.get(k)?.value, b.get(k)?.value));
}

/** `doc` with the part at `at` set to `value`, or taken out when it has none. */
function withPart(doc: Record<string, unknown>, at: string[], value: unknown): void {
  let obj = doc;
  for (const key of at.slice(0, -1)) {
    const inner = obj[key];
    if (!isRecord(inner)) obj[key] = {};
    obj = obj[key] as Record<string, unknown>;
  }
  const last = at[at.length - 1];
  if (value === undefined) delete obj[last];
  else obj[last] = structuredClone(value);
}

/**
 * The elements of `tree` no root reaches exactly once: held by nothing (or only by each other), held twice, or named
 * by a list and missing. The editor and the generator read a tree from its roots, so an element outside that is lost.
 */
function strayElements(tree: NodeTree): Set<string> {
  const reached = new Map<string, number>();
  const stray = new Set<string>();
  const visit = (ids: readonly string[]) => {
    for (const id of ids) {
      const times = (reached.get(id) ?? 0) + 1;
      reached.set(id, times);
      const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
      if (!node) stray.add(id);
      else if (times === 1) for (const list of childLists(node)) visit(list.ids);
    }
  };
  visit(Array.isArray(tree.rootIds) ? tree.rootIds : []);
  for (const id of Object.keys(tree.nodes)) if (reached.get(id) !== 1) stray.add(id);
  return stray;
}

/**
 * Whether `next` leaves an element out of its tree, or in it twice, that `state` did not (strayElements). Each part is
 * taken back on its own, so another's move since can meet this step's: an element this step moves back, which the host
 * has since put inside the one it held, would leave the two inside each other and reached from nowhere.
 */
function strandsElements(state: ProjectState, next: ProjectState): boolean {
  const was = new Map(allTrees(state).map((t) => [`${t.owner.kind}:${t.owner.id}`, t.tree]));
  for (const { owner, tree } of allTrees(next)) {
    const before = was.get(`${owner.kind}:${owner.id}`);
    if (before === tree) continue;
    const already = before ? strayElements(before) : new Set<string>();
    for (const id of strayElements(tree)) if (!already.has(id)) return true;
  }
  return false;
}

/**
 * An anchor `next` gives an element that something sharing its document already has (anchorsInUse), or null: one this
 * step brings back that another element has taken since would be on the page twice, and links would go to either.
 */
function anchorTaken(state: ProjectState, next: ProjectState): string | null {
  const was = new Map(allTrees(state).map((t) => [`${t.owner.kind}:${t.owner.id}`, t.tree]));
  for (const { owner, tree } of allTrees(next)) {
    const before = was.get(`${owner.kind}:${owner.id}`);
    if (before === tree) continue;
    for (const n of Object.values(tree.nodes)) {
      const anchor = n.anchor;
      if (!anchor || (before && Object.hasOwn(before.nodes, n.id) && before.nodes[n.id].anchor === anchor)) continue;
      if (anchorsInUse(next, owner, n.id).has(anchor)) return anchor;
    }
  }
  return null;
}

/** A design's own document: a component's definition, or the code of one written for the site. */
const isDesign = (path: string) => path.startsWith(`${DOC_DIR}/components/`) || CUSTOM_SOURCE_RE.test(path);

/**
 * The project an Undo of `entry` would leave (`docs`, as `next`), with every design a step applied since has changed
 * (its definition or code) as the guest's edit left it, or null when none has changed: each such document as the first
 * of those steps found it. A step the host has undone is not applied, and changes nothing here.
 */
async function designsThen(
  session: SavedVersionsHost,
  entry: HistoryEntry,
  docs: Map<string, string>,
  next: ProjectState
): Promise<ProjectState | null> {
  const made = session.history.entries.findIndex((e) => e.id === entry.id);
  const back = new Map<string, string | null>();
  for (const e of session.history.entries.slice(made + 1, session.history.cursor))
    for (const [path, d] of Object.entries(e.docs)) if (isDesign(path) && !back.has(path)) back.set(path, d.before);
  if (!back.size) return null;
  const then = new Map(docs);
  for (const [path, hash] of back) {
    if (hash === null) then.delete(path);
    else then.set(path, await session.getBlob(hash));
  }
  return docsToState(then, next);
}

/**
 * Take a guest's Undo or Redo (see the file's comment): the step it was offered, put back or taken back on its own as a
 * new step of History that names the guest, or refused with nothing changed. Refused while the AI holds the project or
 * the project cannot be written, once the step it was offered is no longer the one it would take, when someone else
 * has changed what the step changed since (or the project changed outside History), when the guest may no longer make
 * that change (`ask.refusal`), and when the project it would leave could not be saved or opened again.
 */
export function stepGuestHistory(session: SavedVersionsHost, ask: GuestHistoryAsk): Promise<ApplyResult> {
  return session.serialize(async (): Promise<ApplyResult> => {
    const undoing = ask.direction === 'undo';
    const refuse = (code: ToolError['code'], message: string, recoverable = false): ApplyResult => ({
      ok: false,
      revision: session.revision,
      error: { code, message, recoverable }
    });
    const verb = undoing ? 'undone' : 'redone';
    const first = ask.guard(null);
    if (first) return { ok: false, revision: session.revision, error: first };
    if (session.activeRun) return refuse('BUSY', 'The host’s AI is making changes. Try again once it has finished.', true);
    const blocked = await session.writeBlocked();
    if (blocked) return blocked;
    const stacks = guestStacks(session.history, ask.grant);
    const top = (undoing ? stacks.undo : stacks.redo).at(-1);
    if (!top) return refuse('INVALID_ARGUMENT', `Nothing of yours to ${ask.direction}.`, true);
    if (top.entry.id !== ask.entryId)
      return refuse('STALE_REVISION', `Nothing was ${verb}: your changes moved on before that reached the host. Try again.`, true);
    const entry = top.entry;
    const label = guestStepLabel(entry);
    const conflict = () =>
      refuse(
        'CONFLICT',
        undoing
          ? `Nothing was undone: someone else has changed what “${label}” changed since.`
          : `Nothing was redone: someone else has changed what “${label}” changed since you undid it.`
      );
    if (entry.files && Object.keys(entry.files).length) return refuse('SCOPE_MISMATCH', `Only the host can ${ask.direction} “${label}”.`);
    // Content mode (#2403) takes back and puts back only what was made in it, as the host's Undo does (travel).
    if (contentModeOn(session.state) && !entry.contentMode)
      return refuse(
        'SCOPE_MISMATCH',
        `“${label}” was made before the host turned on Content mode, so only the host can ${ask.direction} it.`
      );
    // Where it last moved, and every step after it but the guest's own: those take back or put back only edits of its
    // own above this one on its Undo or Redo, each in turn, so between them they leave what this step changed as it was.
    const since = session.history.entries.slice(top.at + 1, session.history.cursor).filter((e) => e.guestGrant !== ask.grant || e.runId);
    const read = async (path: string, hash: string | null): Promise<unknown> => {
      if (hash === null) return null;
      const text = await session.getBlob(hash);
      return path.endsWith('.json') ? (JSON.parse(text) as unknown) : text;
    };
    const docs = new Map(session.docs);
    try {
      for (const [path, d] of Object.entries(entry.docs)) {
        const [from, to] = undoing ? [d.after, d.before] : [d.before, d.after];
        const cur = docs.get(path);
        const fromParts = partsOf(path, await read(path, from));
        const toParts = partsOf(path, await read(path, to));
        const curDoc = cur === undefined ? null : path.endsWith('.json') ? (JSON.parse(cur) as unknown) : cur;
        const curParts = partsOf(path, curDoc);
        if (fromParts && toParts && curParts && isRecord(curDoc)) {
          const parts = changedParts(fromParts, toParts);
          if (!parts.length) continue;
          // Nobody else changed one of them since, even to change it back: then a step of theirs still applied says so.
          for (const e of since) {
            const later = e.docs[path];
            if (!later) continue;
            const [b, a] = [partsOf(path, await read(path, later.before)), partsOf(path, await read(path, later.after))];
            if (!b || !a || parts.some((k) => !sameValue(b.get(k)?.value, a.get(k)?.value))) return conflict();
          }
          // And each is still as the step left it: a change made outside History (a sync folded into a step) says so too.
          if (parts.some((k) => !sameValue(curParts.get(k)?.value, fromParts.get(k)?.value))) return conflict();
          const next = structuredClone(curDoc);
          for (const k of parts) withPart(next, (toParts.get(k) ?? fromParts.get(k))!.at, toParts.get(k)?.value);
          docs.set(path, session.inHistoryNow(path, toJson(next)));
          continue;
        }
        // Made or deleted whole, or not a document of fields: checked as a whole, as History's Undo checks it (travel).
        if (since.some((e) => e.docs[path])) return conflict();
        if ((cur === undefined ? null : sha(cur)) !== from && !(await session.sameInHistory(path, cur, from))) return conflict();
        if (to === null) docs.delete(path);
        else docs.set(path, session.inHistoryNow(path, await session.getBlob(to)));
      }
    } catch {
      return refuse('CONFLICT', `Nothing was ${verb}: the host’s History no longer holds what “${label}” changed.`);
    }
    if ([...docs].every(([p, t]) => session.docs.get(p) === t) && docs.size === session.docs.size)
      return refuse('CONFLICT', `Nothing was ${verb}: what “${label}” changed is already as it would leave it.`);
    // The same gates as History's Undo (travel): a project that could not be saved or opened again is never made.
    const restored = collectionsFromDocs([...docs].filter(([p]) => collectionPathOf(p)).map(([p, c]) => [p, JSON.parse(c)]));
    if (restored.orphans.length || restored.duplicates.length) return conflict();
    const next = { ...shareUnchanged(session.state, session.docs, docsToState(docs, session.state), docs) };
    const state = session.state;
    if (strandsElements(state, next)) return conflict();
    const anchor = anchorTaken(state, next);
    if (anchor)
      return refuse('CONFLICT', `Nothing was ${verb}: something else now uses the anchor “#${anchor}” that “${label}” would bring back.`);
    // The guest's edit itself, made again over what the project holds now: without it (as this Undo leaves the project,
    // or as it stands before this Redo) and with it.
    let then: ProjectState | null = null;
    try {
      then = undoing ? await designsThen(session, entry, docs, next) : null;
    } catch {
      return refuse('CONFLICT', `Nothing was ${verb}: the host’s History no longer holds what “${label}” changed.`);
    }
    const refused = ask.refusal(entry, undoing ? { before: next, after: state } : { before: state, after: next }, next, then);
    if (refused) return { ok: false, revision: session.revision, error: refused };
    const lock = lockedChange(state, next);
    if (lock) return refuse('SCOPE_MISMATCH', `Nothing was ${verb}: the host has locked “${lock.name}”.`);
    const fatal = (s: ProjectState) => session.coreOf(s).core.filter((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    const already = new Set(fatal(state).map((d) => d.message));
    const broken =
      fatal(next).find((d) => !already.has(d.message))?.message ??
      syncedEntryChange(state, next, NONE) ??
      foreignSyncedEntry(next, NONE) ??
      strandedSyncedEntry(state, next) ??
      syncedDependencyLoss(state, next) ??
      sourceIntegrityChange(state, next) ??
      newAuthorReferencesProblem(state, next) ??
      themePinProblem(next);
    if (broken) return refuse('CONFLICT', `Nothing was ${verb}: it would leave a problem in the project.`);
    // What it brings back must still make sense with everything changed since (a component or image it uses may be
    // gone), as an Undo of one change on its own checks it (restoreOnItsOwn).
    const known = new Set(session.savingProblems(state).map(diagnosticKey));
    if (session.savingProblems(next).some((x) => !known.has(diagnosticKey(x))))
      return refuse('CONFLICT', `Nothing was ${verb}: something it needs has changed since.`);
    const writes = new Set([...session.docs.keys(), ...docs.keys()].filter((p) => session.docs.get(p) !== docs.get(p)));
    if (await session.unloadedEdit(writes))
      return refuse('CONFLICT', `Nothing was ${verb} yet: the host’s project changed on their computer. Try again in a moment.`, true);
    try {
      const ev = await session.persist(next, {
        label: `${undoing ? 'Undo' : 'Redo'} ${label} (${ask.name})`,
        source: 'user',
        guestName: ask.name,
        guestGrant: ask.grant,
        guestStep: { of: entry.id, direction: ask.direction },
        contentMode: !!entry.contentMode,
        guard: ask.guard
      });
      return { ok: true, revision: session.revision, changed: ev.changedDocs, entryId: ev.entryId, label };
    } catch (e) {
      if (e instanceof DiskConflictError) return { ok: false, revision: session.revision, error: session.diskConflict(e) };
      if (e instanceof GuardRefusal) return { ok: false, revision: session.revision, error: e.refusal };
      throw e;
    }
  });
}
