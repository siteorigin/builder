/**
 * Text typed on the canvas, kept through a crash (#3839). While an edit is open the words live in the preview's page,
 * so a crash of the preview or the editor, or the app being killed, would lose them: the page reports them as they are
 * typed (bridge textDraft), and they are kept on this computer, outside the project (main kept-drafts.ts), named by the
 * project, the view and element they were typed on and the revision typing began at. They go once the edit is saved,
 * typed back to what it was, or discarded.
 *
 * An edit a crash ended is offered back in the notices, as soon as the canvas has lost it (a preview that crashed and
 * came back) or the project is opened again (an editor reloaded, an app restarted). Put back, the words return to their
 * element as an edit to carry on with: nothing is saved until the author leaves it, as with any edit. Text whose
 * element has changed since (its words, or the field it writes) says so and shows what is there now, and text whose
 * element is gone can only be copied: none of it is ever written without the author.
 *
 * Only for this computer's own projects, opened to edit: never a live session's guest, or a project open read-only.
 */
import type { ElementRef, RichText } from '@shared/types';
import { KEPT_DRAFT_BYTES, type ProjectSnapshot } from '@shared/api';
import { richTextToMarkdown, richTextToPlain } from '@shared/richtext';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { api, getState, setState, useStore, type State } from '../store';
import type { BridgeDesc, CodeTextTarget } from '@shared/model';
import { canInlineEdit, canInlineEditCode, canvasTextAt, sameCanvasText, selectPage, setMode } from './actions';
import { blocksFromDom, richDom } from './richtext';
import { editLabel } from './edit-label';
import { isRemoteShell } from './remote-session';
import { activeWorkspace, canvasCovered } from './workspace';
import { provideCanvasDrafts } from './leave';
import { provideWaitingCanvasDrafts } from './draft-recovery';

export const CANVAS_DRAFT_KIND = 'canvas-text';

/** Where an edit was typed and what its element held then: what a kept draft is checked against when it comes back. */
export interface CanvasDraftBase {
  /** The canvas view it was typed in (see canvasView). */
  view: string;
  /** What the edit is, for the author: "Edit Heading on Home". */
  label: string;
  ref: ElementRef;
  /** How the page names the element (and, for a code placement's marked text, the selection it was begun from). */
  desc: BridgeDesc;
  within?: BridgeDesc;
  code?: CodeTextTarget;
  /** The project's revision when typing began. */
  revision: number;
  /** The field the edit writes, as canvasTextAt names it. */
  target: string;
  /** What that field held when typing began. */
  base: unknown;
}

/** A kept canvas draft: where it was typed, and what was typed. */
export interface CanvasDraft extends CanvasDraftBase {
  /** What was typed: plain text, or rich text as its blocks. */
  value: string | RichText;
  /** Rich text as the page copied it, to put back as it was typed. */
  rich?: unknown;
  /** Its words, to show and copy. */
  text: string;
  /** Rich text too large for the page to copy whole: its words alone, kept to be copied, never put back. */
  wordsOnly?: true;
}

/** A kept draft on offer: its id and version as kept, and the opening of the project it is offered in. */
export interface CanvasDraftOffer {
  id: string;
  seq: number;
  opening: string;
  draft: CanvasDraft;
}

/** What a kept draft finds when it comes back. */
export type CanvasDraftCheck =
  /** Its element still writes the same field, which holds what it held when typing began. */
  | { kind: 'same' }
  /** Its element writes elsewhere now, or its field changed since: `current` is what it shows now. */
  | { kind: 'changed'; current: string }
  /** Its element is no longer there to be typed into. */
  | { kind: 'gone' }
  /** Its field already holds what was typed: it was saved after all. */
  | { kind: 'saved' };

/** Whether the canvas keeps what is typed on it: this computer's own project, open to edit. */
export function keepsCanvasText(s: Pick<State, 'snapshot' | 'remote'> = getState()): boolean {
  return !!s.snapshot && !s.snapshot.readOnly && !isRemoteShell(s);
}

/** The canvas view shown: a page, a component edited everywhere (in Component Studio or not), or a collection's layout. */
export function canvasView(s: Pick<State, 'pageId' | 'definitionMode' | 'templateMode'>): string | null {
  if (s.definitionMode) return `component:${s.definitionMode.definitionId}${s.definitionMode.studio ? ':studio' : ''}`;
  if (s.templateMode) return `layout:${s.templateMode.collectionId}:${s.templateMode.archive ? 'archive' : (s.templateMode.entryId ?? '')}`;
  return s.pageId ? `page:${s.pageId}` : null;
}

/** The page a view shows, when it is a page. */
export const viewPage = (view: string): string | null => (view.startsWith('page:') ? view.slice(5) : null);

/** Where an edit begun now on `ref` was typed, to keep with its text. Null when the canvas does not keep it. */
export function canvasDraftBase(
  s: State,
  edit: { ref: ElementRef; desc: BridgeDesc; within?: BridgeDesc; code?: CodeTextTarget }
): CanvasDraftBase | null {
  const snap = s.snapshot;
  const view = canvasView(s);
  if (!snap || !view || !keepsCanvasText(s)) return null;
  const at = canvasTextAt(snap, edit);
  if (!at) return null;
  return {
    view,
    label: editLabel(snap.state, 'Edit', edit.ref),
    ref: edit.ref,
    desc: edit.desc,
    ...(edit.within ? { within: edit.within } : {}),
    ...(edit.code ? { code: edit.code } : {}),
    revision: snap.revision,
    target: at.key,
    base: at.value ?? null
  };
}

/** Words of a field's value, to show beside text kept for it. */
export function canvasWords(snapshot: ProjectSnapshot, value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? richTextToMarkdown(value as RichText, snapshot.state.pages) : '';
}

/** What a kept draft finds in the project as `snapshot` holds it (see CanvasDraftCheck). */
export function checkCanvasDraft(snapshot: ProjectSnapshot, d: CanvasDraft): CanvasDraftCheck {
  let at: ReturnType<typeof canvasTextAt>;
  try {
    at = canvasTextAt(snapshot, d);
  } catch {
    // A record this editor cannot place (another build's) names nothing on the page.
    return { kind: 'gone' };
  }
  if (!at) return { kind: 'gone' };
  // Words alone are not what the author typed (its formatting, or the rest of it): a field holding them is not it.
  if (at.key === d.target && !d.wordsOnly && sameCanvasText(at.value, d.value)) return { kind: 'saved' };
  if (at.key === d.target && sameCanvasText(at.value, sameBase(d.base))) return { kind: 'same' };
  return { kind: 'changed', current: canvasWords(snapshot, at.value) };
}

/** A field's value when typing began, as text is compared: a field that held nothing is the empty text. */
const sameBase = (v: unknown): string | RichText => (typeof v === 'string' || Array.isArray(v) ? (v as string | RichText) : '');

const str = (x: unknown): x is string => typeof x === 'string';
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const strs = (x: unknown) => Array.isArray(x) && x.every(str);
const isRef = (r: unknown) =>
  obj(r) &&
  obj(r.owner) &&
  str(r.owner.kind) &&
  str(r.owner.id) &&
  strs(r.instancePath) &&
  str(r.nodeId) &&
  (r.itemPath === undefined || strs(r.itemPath)) &&
  (r.partId === undefined || str(r.partId)) &&
  (r.slot === undefined || str(r.slot));
const isDesc = (d: unknown) => obj(d) && str(d.ctx) && str(d.node) && str(d.items) && (d.bind === undefined || str(d.bind));
const isCode = (c: unknown) =>
  obj(c) &&
  obj(c.owner) &&
  str(c.owner.kind) &&
  str(c.owner.id) &&
  str(c.nodeId) &&
  str(c.prop) &&
  typeof c.rich === 'boolean' &&
  str(c.label) &&
  (c.field === undefined || str(c.field)) &&
  (c.itemId === undefined || str(c.itemId));

/** Reads a kept record as a canvas draft: null when it is not one this editor can offer. */
export function readCanvasDraft(v: unknown): CanvasDraft | null {
  if (!obj(v)) return null;
  const d = v as Partial<CanvasDraft>;
  if (!str(d.view) || !str(d.label) || !str(d.target) || !str(d.text) || typeof d.revision !== 'number') return null;
  if (!isRef(d.ref) || !isDesc(d.desc) || (d.within !== undefined && !isDesc(d.within)) || (d.code !== undefined && !isCode(d.code)))
    return null;
  if (!str(d.value) && !Array.isArray(d.value)) return null;
  return d as CanvasDraft;
}

// ---------------------------------------------------------------------------
// Keeping
// ---------------------------------------------------------------------------

/** The newest version kept of each draft, by id. */
const versions = new Map<string, number>();
/** What this editor last kept of each draft it is keeping, by id: offered back at once when its edit is lost. */
const latest = new Map<string, { opening: string; draft: CanvasDraft }>();
/** Drafts committed whose edit was held (it waits for the AI, or for the author to look at a changed field): dropped
 *  once no held edit carries them any more. */
const heldDrafts = new Map<string, { opening: string; seq: number }>();
/** Drafts whose commit was refused, by id, with when (see refusalMark): kept for the project's next opening, unless the
 *  author leaves without them. */
const refusedDrafts = new Map<string, { opening: string; at: number }>();
let refusals = 0;
/** Where refusals stand now: a leave drops only those after it, which its question names. */
export const refusalMark = (): number => refusals;
/** A draft's commit was refused (too large to save, say): it stays kept, unless the author leaves without it. */
export const canvasDraftRefused = (opening: string, id: string): void => void refusedDrafts.set(id, { opening, at: ++refusals });

/** Whether a draft is small enough for this computer to keep (see KEPT_DRAFT_BYTES). */
const fits = (d: CanvasDraft) => new TextEncoder().encode(JSON.stringify(d)).length <= KEPT_DRAFT_BYTES - 4096;

/**
 * A draft as it can be kept: whole, or too large for that (rich text repeating a long link on every run, say) its words
 * alone, without links, to be copied, cut short if even they are too many.
 */
function keepable(d: CanvasDraft): CanvasDraft {
  if (fits(d)) return d;
  let words = Array.isArray(d.value) ? richTextToPlain(d.value) : d.text;
  const of = (w: string, base: unknown): CanvasDraft => ({ ...d, value: w, text: w, rich: undefined, base, wordsOnly: true });
  // What the field held is only for saying whether it changed since: it goes before any of the words do.
  const base = fits(of(words, d.base)) ? d.base : null;
  while (words && !fits(of(words, base))) words = words.slice(0, Math.floor(words.length * 0.9));
  return of(words, base);
}

/** Keep a draft's newest words. Returns the version kept, which its commit carries. */
export function keepCanvasDraft(opening: string, id: string, kept: CanvasDraft): number {
  const draft = keepable(kept);
  const seq = (versions.get(id) ?? 0) + 1;
  versions.set(id, seq);
  latest.set(id, { opening, draft });
  void api.project.keepDraft(opening, { id, kind: CANVAS_DRAFT_KIND, seq, at: Date.now(), data: draft }).catch(() => false);
  return seq;
}

/** Forget a draft (saved, typed back to what it was, or discarded), up to the version kept now: a later version of it
 *  (its text put back and typed again) stays. */
export function dropCanvasDraft(opening: string, id: string): void {
  // Nothing kept of it yet (typed back before its first report): none of it is dropped, so its first version is kept.
  const upTo = versions.get(id) ?? 0;
  heldDrafts.delete(id);
  refusedDrafts.delete(id);
  latest.delete(id);
  void api.project.dropDraft(opening, id, upTo).catch(() => undefined);
  const offers = getState().canvasDrafts;
  if (offers.some((o) => o.id === id)) setState({ canvasDrafts: offers.filter((o) => o.id !== id) });
}

/**
 * A draft's commit has answered. Written, or with nothing to write (its field holds what was typed), it goes. Held (it
 * waits for the AI, or for the author to look at a changed field), it stays kept while a held edit carries it, until
 * that edit is saved or discarded. Refused (longer than its field takes, say: the notice that says so is gone with a
 * crash), it stays kept, to be offered when the project next opens.
 */
export function canvasDraftCommitted(opening: string, id: string, result: 'restore' | void): void {
  const s = getState();
  if (result === 'restore') {
    if (s.heldEdits.some((h) => h.kept?.id === id)) return void heldDrafts.set(id, { opening, seq: versions.get(id) ?? 0 });
    const d = latest.get(id);
    if (!s.snapshot || !d || checkCanvasDraft(s.snapshot, d.draft).kind !== 'saved') return canvasDraftRefused(opening, id);
  }
  dropCanvasDraft(opening, id);
}

/**
 * The author leaves the project without the text it could not save (lib/leave): what was kept of it goes too, held or
 * refused, but for a save reopening finishes, which leaving loses nothing of (the question leaves it out). Drafts on
 * offer and not answered yet go as well: they count as unsaved (waitingCanvasDrafts), so the question named them.
 */
export function dropUnsavedCanvasDrafts(since: number): void {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  const finishes = new Set(s.heldEdits.filter((h) => h.kept && h.save === 'unfinished').map((h) => h.kept!.id));
  const refused = [...refusedDrafts].filter(([, r]) => r.at > since).map(([id, r]) => [id, r.opening] as const);
  const ids = new Map<string, string>([...[...heldDrafts].map(([id, h]) => [id, h.opening] as const), ...refused]);
  if (opening) for (const h of s.heldEdits) if (h.kept) ids.set(h.kept.id, opening);
  for (const o of s.canvasDrafts) if (o.opening === opening) ids.set(o.id, o.opening);
  for (const [id, at] of ids) if (!finishes.has(id)) dropCanvasDraft(at, id);
}

// Leaving the project (lib/leave) drops what it was told goes, through these.
provideCanvasDrafts({ refusalMark, dropUnsaved: dropUnsavedCanvasDrafts });

useStore.subscribe((s, prev) => {
  if (s.heldEdits === prev.heldEdits || !heldDrafts.size) return;
  for (const [id, { opening }] of heldDrafts) if (!s.heldEdits.some((h) => h.kept?.id === id)) dropCanvasDraft(opening, id);
});

// ---------------------------------------------------------------------------
// Offering back
// ---------------------------------------------------------------------------

/** Drafts the canvas has open now, which are not offered: their text is still on the page. */
const noDrafts = (): ReadonlySet<string> => new Set();
let liveIds = noDrafts;
export function setLiveCanvasDrafts(read: () => ReadonlySet<string>): () => void {
  liveIds = read;
  return () => {
    if (liveIds === read) liveIds = noDrafts;
  };
}

/**
 * Offer drafts back, beside any already offered: those whose field already holds them go without a word. A draft
 * offered already is replaced by its newer version.
 */
export function offerCanvasDrafts(offers: CanvasDraftOffer[]): void {
  const s = getState();
  const snap = s.snapshot;
  if (!snap) return;
  const fresh: CanvasDraftOffer[] = [];
  for (const o of offers) {
    if (o.opening !== snap.workspaceKey || liveIds().has(o.id)) continue;
    if ((versions.get(o.id) ?? 0) < o.seq) versions.set(o.id, o.seq);
    // Not while the AI works, whose change may yet be undone: offered, its card hides while its field holds it.
    if (!snap.aiBusy && checkCanvasDraft(snap, o.draft).kind === 'saved') {
      dropCanvasDraft(o.opening, o.id);
      continue;
    }
    // Offered again at once if it is put back and lost again before anything newer is kept.
    latest.set(o.id, { opening: o.opening, draft: o.draft });
    fresh.push(o);
  }
  if (!fresh.length) return;
  const ids = new Set(fresh.map((o) => o.id));
  setState({ canvasDrafts: [...getState().canvasDrafts.filter((o) => !ids.has(o.id) && o.opening === snap.workspaceKey), ...fresh] });
}

/**
 * How many drafts on offer in the opening shown are still the author's to answer: not those its field already holds
 * (saved after all). Leaving counts them as unsaved, beside the Inspector's and code editors' copies read back
 * (lib/draft-recovery).
 */
export function waitingCanvasDrafts(s: Pick<State, 'snapshot' | 'canvasDrafts'> = getState()): number {
  const snap = s.snapshot;
  if (!snap || !s.canvasDrafts.length) return 0;
  return s.canvasDrafts.filter((o) => o.opening === snap.workspaceKey && checkCanvasDraft(snap, o.draft).kind !== 'saved').length;
}
provideWaitingCanvasDrafts(() => waitingCanvasDrafts());

/** Edits the canvas lost without their text coming back (their page crashed, or loaded again): what was kept of each is
 *  offered back now. */
export function releaseCanvasDrafts(ids: string[]): void {
  const offers: CanvasDraftOffer[] = [];
  for (const id of ids) {
    const kept = latest.get(id);
    if (kept) offers.push({ id, seq: versions.get(id) ?? 0, opening: kept.opening, draft: kept.draft });
  }
  // Once the canvas has let them go, so none counts as still open.
  if (offers.length) queueMicrotask(() => offerCanvasDrafts(offers));
}

/** A kept draft put back on its element has begun its edit there: it is no longer on offer, and is kept on as that
 *  edit's. */
export function takeCanvasDraftOffer(id: string): void {
  const offers = getState().canvasDrafts;
  if (offers.some((o) => o.id === id)) setState({ canvasDrafts: offers.filter((o) => o.id !== id) });
}

/** Read the drafts kept for the opening `opening` and offer them. A read answered after another opening began is dropped. */
export async function loadCanvasDrafts(opening: string): Promise<void> {
  let kept: Awaited<ReturnType<typeof api.project.keptDrafts>>;
  try {
    kept = await api.project.keptDrafts(opening);
  } catch {
    return;
  }
  if (getState().snapshot?.workspaceKey !== opening || !Array.isArray(kept)) return;
  const offers: CanvasDraftOffer[] = [];
  for (const k of kept) {
    const draft =
      k && k.kind === CANVAS_DRAFT_KIND && typeof k.id === 'string' && typeof k.seq === 'number' ? readCanvasDraft(k.data) : null;
    if (draft) offers.push({ id: k.id, seq: k.seq, opening, draft });
  }
  offerCanvasDrafts(offers);
}

// Each opening of a project, this computer's and open to edit, is offered what was kept for it.
let loadedFor: string | null = null;
useStore.subscribe((s) => {
  const opening = s.snapshot?.workspaceKey ?? null;
  if (opening === loadedFor) return;
  loadedFor = opening;
  // What was offered in the opening before is that opening's.
  if (s.canvasDrafts.length || s.canvasRestore) setState({ canvasDrafts: [], canvasRestore: null });
  if (opening && keepsCanvasText(s)) void loadCanvasDrafts(opening);
});

/**
 * Whether a kept draft can be put back on its element now: the element is there, the draft holds what the page needs to
 * show it again, and the view it was typed in is a page (opened for it) or the view shown.
 */
export function canRestoreCanvasDraft(s: State, o: CanvasDraftOffer): boolean {
  const snap = s.snapshot;
  if (!snap || o.opening !== snap.workspaceKey || !keepsCanvasText(s) || o.draft.wordsOnly) return false;
  // Never into a page out of sight under a workspace (Site settings, say): the author would not see what they put back.
  if (canvasCovered(activeWorkspace(s))) return false;
  if (Array.isArray(o.draft.value) && !readsBack(snap, o.draft)) return false;
  const page = viewPage(o.draft.view);
  if (page ? !Object.hasOwn(snap.state.pages, page) : canvasView(s) !== o.draft.view) return false;
  // Typed into as any text on the canvas is: not content locked since, say.
  if (!(o.draft.code ? canInlineEditCode(o.draft.code) : canInlineEdit(o.draft.ref))) return false;
  return checkCanvasDraft(snap, o.draft).kind !== 'gone';
}

/**
 * Whether rich text the page copied still reads as the blocks kept: its links go where they went when it was typed (a
 * page moved to another address since, and another put at its old one, would take the link).
 */
function readsBack(snap: ProjectSnapshot, d: CanvasDraft): boolean {
  if (!Array.isArray(d.rich)) return false;
  try {
    const dom = richDom(d.rich);
    const live = snap.state;
    const blocks = dom ? blocksFromDom(dom, live.pages, undefined, collectionIndexRoutes(live), linkRoutes(live)).blocks : null;
    return !!blocks && sameCanvasText(blocks, d.value);
  } catch {
    return false;
  }
}

/**
 * Put a kept draft back on its element: its page is opened (when it was typed on one), the element selected, and the
 * canvas begins an edit of it with the kept words in it once it shows the element (Canvas). Nothing is saved until the
 * author leaves that edit; the draft stays on offer until the edit has begun.
 */
export function restoreCanvasDraft(id: string): void {
  const s = getState();
  const o = s.canvasDrafts.find((d) => d.id === id);
  if (!o || !canRestoreCanvasDraft(s, o)) return;
  if (s.mode !== 'edit') setMode('edit');
  const page = viewPage(o.draft.view);
  if (page && canvasView(getState()) !== o.draft.view) selectPage(page, o.draft.ref);
  else setState({ selection: o.draft.ref });
  // What the author saw of its element when they chose: changed by the time it is shown, it waits for them to look again.
  setState({ canvasRestore: { id: o.id, opening: o.opening, seen: restoreSeen(s, o) } });
}

/** What a kept draft finds now, as a restore of it is checked against (see restoreCanvasDraft). */
export const restoreSeen = (s: State, o: CanvasDraftOffer): string =>
  s.snapshot && canRestoreCanvasDraft(s, o)
    ? JSON.stringify([checkCanvasDraft(s.snapshot, o.draft), canvasTextAt(s.snapshot, o.draft)?.key ?? null])
    : '';

/** Whether a kept draft is on its way back to its element (see restoreCanvasDraft): it is that edit's now. */
export const restoringCanvasDraft = (s: Pick<State, 'canvasRestore'>, id: string): boolean =>
  s.canvasRestore?.id === id || liveIds().has(id);

/** The author is finished with a kept draft without putting it back. */
export function discardCanvasDraft(id: string): void {
  const s = getState();
  const o = s.canvasDrafts.find((d) => d.id === id);
  if (o && !restoringCanvasDraft(s, id)) dropCanvasDraft(o.opening, o.id);
}

/** Test helper: forget every version and held draft. */
export function resetCanvasDraftsForTests(): void {
  versions.clear();
  latest.clear();
  heldDrafts.clear();
  refusedDrafts.clear();
  loadedFor = null;
  liveIds = noDrafts;
}
