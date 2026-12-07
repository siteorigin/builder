import { sameRef, type ElementRef, type ProjectState } from '@shared/types';
import type { LiveNote, LiveNoteResult, NoteDraft } from '@shared/live/notes';
import { VIEWPORT_PRESET_NAMES, presetForWidth } from '@shared/styles';
import { api, getState, setState, setViewport, showLayer, toast, type State } from '../store';
import { VIEWPORT_LIMITS } from './layout';
import { selectPage, setMode } from './actions';
import { hostPresenceOf } from './live-host';
import { postAt, postShown } from './posts';
import { activeWorkspace } from './workspace';
import { admittedRemote, isRemoteShell } from './remote-session';
import { sharedSelection } from './live-session';
import { previewAddress } from './preview-place';
import { noteTargetShown as targetShown, placeAtPath } from '@shared/noteHandoff';
export { notePlaceLabel } from '@shared/noteHandoff';
import { dayAndTime } from './when';
import { refreshNotes } from './notes-feed';
import { afterOverlaysClose } from '../components/ui';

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
  if (!isRemoteShell(s)) return { add: true, manage: true };
  const remote = admittedRemote(s);
  if (!remote) return { add: false, manage: false };
  return { add: !!s.notes?.guestNotes, manage: remote.role === 'collaborator' };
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

/** Leave a note where the editor is now. True once it is kept. */
export async function addNote(text: string): Promise<boolean> {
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
      : { text, ...place, viewportWidth: s.viewport };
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

/**
 * Open Notes at its composer with this element selected, so the note typed is pinned to it (#4041). Once the menu that
 * asked has closed: its focus trap would take the composer's focus, which puts the window away. Nothing happens if the
 * project, the page or the element changed meanwhile.
 */
export function pinNoteOn(ref: ElementRef): void {
  const asked = getState();
  const opening = asked.snapshot?.workspaceKey;
  const pageId = notePinPage(asked, ref);
  if (!opening || !pageId) return;
  afterOverlaysClose(() => {
    const s = getState();
    if (s.snapshot?.workspaceKey !== opening || notePinPage(s, ref) !== pageId) return;
    refreshNotes();
    setState({
      // As the rest of the element's menu: layers selected with it are let go, so the note is about this one.
      ...(!sameRef(s.selection, ref) || s.layerSet ? { selection: ref } : {}),
      notesOpen: true,
      notesFocusRequest: { opening, target: 'notes' }
    });
  });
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

export async function deleteNote(id: string): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  return took(await api.notes.delete(opening, id).catch(failed), opening);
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
