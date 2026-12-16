import { refKey, type ElementRef, type ProjectState } from '@shared/types';
import { notesChecklist } from '@shared/live/note-text';
import type { LiveNote, LiveNoteResult, NoteDraft } from '@shared/live/notes';
import { VIEWPORT_PRESET_NAMES, presetForWidth } from '@shared/styles';
import { api, confirmDialog, getState, setState, setViewport, showLayer, toast, type State } from '../store';
import { VIEWPORT_LIMITS } from './layout';
import { selectPage, setMode } from './actions';
import { copyText, hostPresenceOf } from './live-host';
import { postAt, postShown } from './posts';
import { activeWorkspace } from './workspace';
import { admittedRemote, isRemoteShell, viewRole } from './remote-session';
import { sharedSelection } from './live-session';
import { previewAddress } from './preview-place';
import { noteTargetShown as targetShown, notePlaceLabel as placeLabel, placeAtPath } from '@shared/noteHandoff';
export { notePlaceLabel } from '@shared/noteHandoff';
import { dayAndTime } from './when';

/**
 * The shown project's pinned notes (#770): short feedback a live session's participants leave on a page or one of its
 * elements, which the host keeps as a checklist. The editor reads them through the shown project's `notes` API, so in
 * the remote shell they are the host's, as far as this guest's role allows.
 */

/** What this editor may do with the notes it shows: leave one, and resolve or delete any. */
export interface NoteRights {
  add: boolean;
  manage: boolean;
}

export function noteRights(s: Pick<State, 'snapshot' | 'remote' | 'notes'>): NoteRights {
  // A copy editor the author views the editor as (#5206) leaves the project's notes as they are, as one whose host has
  // not let guests leave notes does.
  if (!isRemoteShell(s)) return viewRole(s) === 'copy-editor' ? { add: false, manage: false } : { add: true, manage: true };
  const remote = admittedRemote(s);
  if (!remote) return { add: false, manage: false };
  return { add: !!s.notes?.guestNotes, manage: remote.role === 'collaborator' };
}

/**
 * Whether this editor may clear the resolved notes in one go (#4033): it manages notes, and the project it shows is not
 * open read-only. A guest's snapshot is read-only even for a role that manages notes, so a guest's rights alone decide.
 */
export function canClearResolved(s: Pick<State, 'snapshot' | 'remote' | 'notes'>): boolean {
  return noteRights(s).manage && !(s.snapshot?.readOnly && !isRemoteShell(s));
}

/** The notes not yet resolved. */
export const openNotes = (notes: readonly LiveNote[]) => notes.filter((n) => !n.resolved);

/** How many open notes each page has (#4041); a note on a collection's page counts for none. */
export function openNotesByPage(notes: readonly LiveNote[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { pageId } of openNotes(notes)) if (pageId !== undefined) counts.set(pageId, (counts.get(pageId) ?? 0) + 1);
  return counts;
}

/** Take a call's answer: the notes it left, or what went wrong, said once. False when nothing changed. */
function took(result: LiveNoteResult, opening: string): boolean {
  if (!result.ok) {
    toast(result.message, 'error');
    return false;
  }
  if (result.notes && getState().snapshot?.workspaceKey === opening) setState({ notes: { ...result.notes, opening } });
  return true;
}

const failed = (e: unknown): LiveNoteResult => ({
  ok: false,
  message: `The notes could not be changed: ${e instanceof Error ? e.message : String(e)}`
});

/**
 * Where a note is left: a page and, when one is selected there, the element; or a collection's entry (#4035); or, for a
 * guest, the address of the post its preview shows, which the host finds the entry at (#4323).
 */
export type NotePlaceNow =
  | { pageId: string; target: ElementRef | null }
  | { collectionId: string; entryId: string; target: null; previewPath?: undefined }
  | { collectionId: string; entryId: string; target: null; previewPath: string };

/**
 * Where a note left now is pinned: the page the canvas shows and, when one is selected there, the element; or, in the
 * Posts workspace, the post its writer or preview shows (#4035), as the toolbar names it (lib/posts postShown), or the
 * page its preview went on to. Null off any page or post: Site settings and the SEO view over the canvas, a component's
 * design, the writer with no post chosen, a preview at an address that is neither (an index, an old address). A guest
 * in the remote shell names no entry, as the host takes its notes: in a post's preview it names the address shown, as
 * a guest in the browser does, so a guest that only reads a published post still suggests a change on it (#4323).
 */
export function notePlaceNow(
  s: Parameters<typeof hostPresenceOf>[0] & Pick<State, 'remote' | 'sitePreviewAt'> = getState()
): NotePlaceNow | null {
  const state = s.snapshot?.state;
  if (!state) return null;
  const workspace = activeWorkspace(s);
  if (workspace === 'seo' || workspace === 'site') return null;
  // The writer covers whatever the canvas holds, a component's design too; anywhere else that design is what shows.
  if (s.definitionMode && workspace !== 'write') return null;
  const page = (pageId: string | null): NotePlaceNow | null =>
    pageId && Object.hasOwn(state.pages, pageId) ? { pageId, target: sharedSelection(s.selection, pageId) } : null;
  if (workspace === 'write' || workspace === 'preview') {
    // Asked once: in a preview that went on elsewhere it reads every entry's address.
    const shown = postShown(state, workspace, s.post, s.postPreviewAt);
    if (shown.kind === 'page') return page(shown.pageId);
    if (shown.kind === 'address' || !shown.ref || !postAt(state, shown.ref)) return null;
    if (!isRemoteShell(s)) return { collectionId: shown.ref.collectionId, entryId: shown.ref.entryId, target: null };
    // The address shown, only where the host finds this same post at it.
    const previewPath = workspace === 'preview' ? hostPresenceOf(s).previewPath : null;
    const at = previewPath ? placeAtPath(state, previewPath) : undefined;
    return at && 'entryId' in at && at.collectionId === shown.ref.collectionId && at.entryId === shown.ref.entryId
      ? { collectionId: at.collectionId, entryId: at.entryId, target: null, previewPath: previewPath! }
      : null;
  }
  // The site's preview at an address no page of the editor's has shows that, not the page under it (#3102).
  if (previewAddress(s) !== null) return null;
  return page(hostPresenceOf(s).pageId);
}

/**
 * What a note's choice of the whole page over the selected element is made for (#4034): that element on that page, as a
 * header's element is selected on many. Null where no element is selected to choose against.
 */
export const noteElementKey = (place: NotePlaceNow | null): string | null =>
  place && 'pageId' in place && place.target ? `${place.pageId} ${refKey(place.target)}` : null;

/**
 * Leave a note where the editor is now: on the page alone when `wholePage` names the element selected there. True once
 * it is kept.
 */
export async function addNote(text: string, wholePage: string | null = null): Promise<boolean> {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  const place = notePlaceNow(s);
  if (!opening || !place) {
    toast(isRemoteShell(s) ? 'Open a page to leave a note on it.' : 'Open a page or entry to leave a note on it.', 'error');
    return false;
  }
  // Written at the canvas's width, which whoever opens it is shown (#2188).
  // A guest's post goes by its address alone (see notePlaceNow).
  const draft: NoteDraft =
    'previewPath' in place && place.previewPath !== undefined
      ? { text, previewPath: place.previewPath, target: null, viewportWidth: s.viewport }
      : {
          text,
          ...place,
          ...(wholePage !== null && noteElementKey(place) === wholePage ? { target: null } : {}),
          viewportWidth: s.viewport
        };
  return addNoteAt(opening, draft);
}

/** Leave the note `draft` describes in `opening` (a comment pin saved as one, #5313). True once it is kept. */
export async function addNoteAt(opening: string, draft: NoteDraft): Promise<boolean> {
  return took(await api.notes.add(opening, draft).catch(failed), opening);
}

/**
 * The page a note would be on if pinned to this element of the canvas now (#4041), or null where it can't be: outside
 * Edit, in a collection's layout or a component's design, in a read-only project, or where this person leaves no notes.
 */
export function notePinPage(s: State, ref: ElementRef): string | null {
  const snap = s.snapshot;
  if (!snap || s.mode !== 'edit' || s.templateMode || s.definitionMode || !noteRights(s).add) return null;
  // A guest's rights say what it may leave; its snapshot is read-only for roles that still leave notes.
  if (snap.readOnly && !isRemoteShell(s)) return null;
  const place = notePlaceNow({ ...s, selection: ref });
  // Still on the page as it shows it: not removed, nor in a header or footer the page has stopped showing.
  return place && 'pageId' in place && targetShown(snap.state, place) ? place.pageId : null;
}

export async function resolveNote(id: string, resolved: boolean): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  return took(await api.notes.resolve(opening, id, resolved).catch(failed), opening);
}

/** Change the text of a note the host wrote (#4036). True once it is kept; otherwise why not is toasted. */
export async function editNote(id: string, text: string): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  return took(await api.notes.edit(opening, id, text).catch(failed), opening);
}

/** Delete a note; `onlyResolved`, only while it is still resolved as the delete is made, which is no refusal otherwise. */
export async function deleteNote(id: string, onlyResolved = false): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  const deleting = onlyResolved ? api.notes.delete(opening, id, true) : api.notes.delete(opening, id);
  return took(await deleting.catch(failed), opening);
}

/** The notes as a plain-text checklist, open first and then resolved, each with the place it is pinned to. */
export const notesAsText = (state: ProjectState, notes: readonly LiveNote[]): string => notesChecklist(notes, (n) => placeLabel(state, n));

/** Copy the shown project's notes as text, and say whether it worked. */
export async function copyNotesAsText(): Promise<boolean> {
  const s = getState();
  const state = s.snapshot?.state;
  const list = s.notes && s.notes.opening === s.snapshot?.workspaceKey ? s.notes.notes : [];
  if (!state || !list.length) return false;
  const ok = await copyText(notesAsText(state, list));
  toast(ok ? 'Copied the notes.' : 'Couldn’t copy the notes.', ok ? 'info' : 'error');
  return ok;
}

/**
 * Delete every resolved note after one confirmation (notes are outside History, so there is no undo). Deleted one at a
 * time, stopping at the first refusal, which is toasted. True when they are all gone.
 */
export async function clearResolvedNotes(): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  const resolved = () => (getState().notes?.notes ?? []).filter((n) => n.resolved).map((n) => n.id);
  const asked = resolved();
  if (!opening || !asked.length || !canClearResolved(getState())) return false;
  const count = asked.length;
  const ok = await confirmDialog({
    title: count === 1 ? 'Clear 1 resolved note?' : `Clear ${count} resolved notes?`,
    body: 'Resolved notes are deleted for everyone in the session.',
    details: [
      { kind: 'risk', text: 'Notes are not part of History, so this can’t be undone.' },
      { kind: 'keep', text: 'Open notes stay as they are.' }
    ],
    confirmLabel: 'Clear resolved',
    cancelLabel: 'Keep them',
    tone: 'caution'
  });
  if (ok !== true) return false;
  // Only the notes the question was about, and only while each is still resolved: one reopened, or a note resolved
  // since, is never deleted by it; and never in a project opened, or made read-only, since. Whoever keeps the notes
  // checks again that each is resolved as its delete is made, so a reopen on its way there is never undone by this.
  for (const id of asked) {
    if (getState().snapshot?.workspaceKey !== opening || !canClearResolved(getState())) return false;
    if (!resolved().includes(id)) continue;
    if (!(await deleteNote(id, true))) return false;
  }
  return true;
}

/**
 * Go to what a note on a page is about: its page, with the element it is pinned to selected (and so outlined and
 * scrolled to on the canvas). An element no longer there opens its page, and says so; a page no longer there goes
 * nowhere. A note on a collection's page is opened in the preview (panels/collection-preview jumpToCollectionNote).
 */
export function jumpToNote(note: LiveNote): void {
  const st = getState().snapshot?.state;
  if (!st || note.pageId === undefined || !Object.hasOwn(st.pages, note.pageId)) {
    toast('That note’s page is no longer in the project.', 'info');
    return;
  }
  const target = note.target && targetShown(st, note) ? note.target : null;
  showNoteWidth(note);
  if (target && getState().mode !== 'edit') setMode('edit');
  selectPage(note.pageId, target);
  if (target) {
    // Outlined, which Site styles does not do, and scrolled to even when it was selected already and scrolled away.
    if (getState().rightTab === 'styles') setState({ rightTab: 'inspect' });
    showLayer(target);
  }
  if (note.target && !target) toast('What that note was pinned to is no longer on the page.', 'info');
}

/**
 * Show the canvas at the width a note was written at (#2188), so what it is about is laid out as its author saw it. A
 * width the canvas cannot show (narrower or wider than it goes) leaves it as it is; the note still says it.
 */
export function showNoteWidth(note: Pick<LiveNote, 'viewportWidth'>): void {
  const width = note.viewportWidth;
  if (width === undefined || width < VIEWPORT_LIMITS.min || width > VIEWPORT_LIMITS.max || getState().viewport === width) return;
  setViewport(width);
}

/** The width a note was written at, in words: a preset's name and its pixels, or the pixels alone (#2188). */
export function noteWidthLabel(width: number): string {
  const preset = presetForWidth(width);
  return preset ? `${VIEWPORT_PRESET_NAMES[preset]}, ${width} px` : `${width} px`;
}

/** How long ago a note was left: moments, minutes and hours, then the day and time. */
export function noteAge(createdAt: number, now = Date.now()): string {
  const mins = Math.floor(Math.max(0, now - createdAt) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)} h ago`;
  return dayAndTime(new Date(createdAt).toISOString(), new Date(now));
}
