/**
 * Showing a collection's pages in the preview, as visitors get them: its index (View index in Pages) and one of its
 * entries. Here rather than in lib, as they ask the canvas (visitAddress) for an address no page of the editor's has.
 */
import { entryNoun, entryRoute, hasArchivePages } from '@shared/collections';
import type { LiveNote } from '@shared/live/notes';
import { api, getState, setState, toast } from '../store';
import { setMode } from '../lib/actions';
import { saveOpenPost } from '../lib/post-draft';
import { postAt } from '../lib/posts';
import { visitAddress } from './Canvas';

/** Show a collection's index in the preview, as visitors get it. */
export function viewIndex(route: string, name: string) {
  // The index is a page of the website: a layout being edited closes first, as opening a page closes it.
  if (getState().templateMode) setState({ templateMode: null, ...(getState().selection?.owner.kind === 'template' ? { selection: null } : {}) });
  setMode('preview');
  // Once the canvas shows the preview; one still starting opens the index once it is ready.
  requestAnimationFrame(() => void (async () => {
    // Edit chosen meanwhile shows the page being edited, not the index.
    if (getState().mode !== 'preview') return;
    const ready = await api.project.previewRouteReady(route, getState().snapshot?.revision ?? 0);
    if (getState().mode !== 'preview') return;
    if (ready === false) {
      toast(`The ${name} index is still getting ready. Try View index again.`, 'info');
      return;
    }
    if (!visitAddress(route, true)) toast(`The preview is starting: the ${name} index opens in it once it is ready.`, 'info');
  })());
}

/**
 * Preview one of a collection's entries at its address, as its writer's Preview does: the entry open now is saved first,
 * as opening another in Content saves it, and stays when it could not be. An entry with no page of its own now opens in
 * the writer instead.
 */
export async function previewEntry(collectionId: string, entryId: string): Promise<void> {
  const saved = getState().post?.entryId === entryId || (await saveOpenPost());
  if (!saved) return toast('The entry you are writing has a change that is not saved yet, so another could not open. See the note beside it.', 'error');
  // Removed while the open one saved: nothing else is opened in its place.
  const state = getState().snapshot?.state;
  const ref = { collectionId, entryId };
  const entry = state ? postAt(state, ref) : undefined;
  if (!state || !entry) return toast('That entry is no longer in the site.', 'info');
  const collection = state.collections[collectionId];
  const route = entryRoute(collection, entry);
  if (route === undefined) {
    setState({ leftTab: 'posts', post: ref, postView: 'write', postReveal: null });
    return toast(`That ${entryNoun(collection).toLowerCase()} has no page of its own now, so it opens in the writer.`, 'info');
  }
  setState({ leftTab: 'posts', post: ref, postView: 'preview', postReveal: null });
  setMode('preview');
  // Once the canvas shows again; a preview still starting opens the entry once it is ready.
  requestAnimationFrame(() => {
    // The preview ended before it began (a page chosen): the canvas stays on the page the editor names.
    if (getState().postView !== 'preview' || getState().post?.entryId !== entryId) return;
    if (!visitAddress(route)) toast(`The preview is starting: the ${entryNoun(collection).toLowerCase()} opens in it once it is ready.`, 'info');
  });
}

/** Go to the collection's page a note is on (#2186): its entry, or its index. Says so when that is no longer there. */
export function jumpToCollectionNote(note: Pick<LiveNote, 'collectionId' | 'entryId'>): void {
  const state = getState().snapshot?.state;
  const collection = state && note.collectionId !== undefined && Object.hasOwn(state.collections ?? {}, note.collectionId) ? state.collections[note.collectionId] : undefined;
  if (!collection) return toast('That note’s collection is no longer in the site.', 'info');
  if (note.entryId !== undefined) return void previewEntry(collection.settings.id, note.entryId);
  if (!hasArchivePages(collection.settings) || !collection.settings.route) return toast(`${collection.settings.name} has no index page now.`, 'info');
  viewIndex(collection.settings.route, collection.settings.name);
}
