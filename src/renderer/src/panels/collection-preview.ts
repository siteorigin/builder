/**
 * Showing a collection's pages in the preview, as visitors get them: its index (View index in Pages) and one of its
 * entries, which a note left on them opens (#2186). Here rather than in lib, as they ask the canvas (visitAddress) for
 * an address no page of the editor's has.
 */
import { entryNoun, entryRoute, hasArchivePages } from '@shared/collections';
import type { LiveNote } from '@shared/live/notes';
import { api, getState, leaveSeoView, setState, toast } from '../store';
import { closeDesignVariations, dialogInTheWay, leaveStudio, setMode } from '../lib/actions';
import { saveOpenPost } from '../lib/post-draft';
import { postAt } from '../lib/posts';
import { isRemoteShell } from '../lib/remote-session';
import { showNoteWidth } from '../lib/notes';
import { visitAddress } from './Canvas';

/** Bumped by every index or note's page asked for, so a request still waiting gives way to a later one. */
let jumps = 0;

/** What the editor shows, as far as a request waiting to show something else must find it unchanged (the sidebar's panel aside, which shows nothing there). */
const where = () => {
  const s = getState();
  return JSON.stringify({
    opening: s.snapshot?.workspaceKey,
    pageId: s.pageId,
    post: s.post,
    mode: s.mode,
    template: s.templateMode,
    definition: !!s.definitionMode
  });
};

/**
 * Whether a request is still wanted after a wait: taken once the request has made its own changes, it holds while no
 * later request was made, the editor shows what it did then (nothing chosen since), and no dialog is in the way.
 */
function holds(): () => boolean {
  const token = jumps;
  const at = where();
  return () => token === jumps && where() === at && !dialogInTheWay();
}

/** Show a collection's index in the preview, as visitors get it. */
export function viewIndex(route: string, name: string, width?: number) {
  jumps++;
  // The index is a page of the website: Component Studio and a layout being edited close first, as opening a page does.
  // So does Design Variations over the canvas, already in Preview or not (#5404).
  closeDesignVariations();
  leaveStudio();
  if (getState().templateMode)
    setState({ templateMode: null, ...(getState().selection?.owner.kind === 'template' ? { selection: null } : {}) });
  setMode('preview');
  // Once Preview's own changes are made (leaving a component's design restores its page).
  const still = holds();
  // Once the canvas shows the preview; one still starting opens the index once it is ready.
  requestAnimationFrame(
    () =>
      void (async () => {
        // Edit (or anything else) chosen meanwhile is what the editor shows, not the index.
        if (!still()) return;
        const ready = await api.project.previewRouteReady(route, getState().snapshot?.revision ?? 0);
        if (!still()) return;
        if (ready === false) {
          toast(`The ${name} index is still getting ready. Try View index again.`, 'info');
          return;
        }
        // A note's width (#2188), once the index can open.
        showNoteWidth({ viewportWidth: width });
        if (!visitAddress(route, true)) toast(`The preview is starting: the ${name} index opens in it once it is ready.`, 'info');
      })()
  );
}

/**
 * Go to the collection's page a note is on (#2186): its entry, previewed at its address as its writer's Preview does,
 * or its index. Whatever the writer holds is saved first, as leaving it for the preview saves it, and nothing moves
 * when it could not be. Says so when that page is no longer there. A guest in the remote shell has no Posts workspace
 * of the host's to open, so it is shown the address in the preview alone.
 */
export async function jumpToCollectionNote(note: Pick<LiveNote, 'collectionId' | 'entryId' | 'viewportWidth'>): Promise<void> {
  jumps++;
  const still = holds();
  if (!(await saveOpenPost()))
    return toast(
      'The entry you are writing has a change that is not saved yet, so the note’s page could not open. See the note beside it.',
      'error'
    );
  if (!still()) return;
  // Read after the save: removed meanwhile, nothing opens in its place.
  const s = getState();
  const state = s.snapshot?.state;
  const collection =
    state && note.collectionId !== undefined && Object.hasOwn(state.collections ?? {}, note.collectionId)
      ? state.collections[note.collectionId]
      : undefined;
  if (!state || !collection) return toast('That note’s collection is no longer in the site.', 'info');
  const noun = entryNoun(collection).toLowerCase();
  const guest = isRemoteShell(s);
  // Out of the SEO view, the Posts workspace and a layout or design, any of which would cover the preview.
  const uncover = () => {
    leaveSeoView();
    const now = getState();
    setState({
      ...(now.templateMode ? { templateMode: null, ...(now.selection?.owner.kind === 'template' ? { selection: null } : {}) } : {}),
      ...(now.postView === 'preview' ? { postView: 'write' as const } : {}),
      ...(now.workspace === 'posts' ? { leftTab: 'pages' as const } : {})
    });
  };
  if (note.entryId === undefined) {
    if (!hasArchivePages(collection.settings) || !collection.settings.route)
      return toast(`${collection.settings.name} has no index page now.`, 'info');
    uncover();
    viewIndex(collection.settings.route, collection.settings.name, note.viewportWidth);
    return;
  }
  const ref = { collectionId: collection.settings.id, entryId: note.entryId };
  const entry = postAt(state, ref);
  if (!entry) return toast(`That ${noun} is no longer in the site.`, 'info');
  const route = entryRoute(collection, entry);
  if (route === undefined) {
    if (guest) return toast(`That ${noun} has no page of its own now.`, 'info');
    setState({ leftTab: 'posts', post: ref, postView: 'write', postReveal: null, templateMode: null });
    return toast(`That ${noun} has no page of its own now, so it opens in the writer.`, 'info');
  }
  showNoteWidth(note);
  if (guest) {
    uncover();
    setMode('preview');
  } else {
    if (s.templateMode) setState({ templateMode: null, ...(s.selection?.owner.kind === 'template' ? { selection: null } : {}) });
    setState({ leftTab: 'posts', post: ref, postView: 'preview', postReveal: null });
    setMode('preview');
  }
  const after = holds();
  // Once the canvas shows again; a preview still starting opens the entry once it is ready.
  requestAnimationFrame(() => {
    // The preview ended before it began (a page chosen): the canvas stays on the page the editor names.
    if (!after()) return;
    if (!visitAddress(route)) toast(`The preview is starting: the ${noun} opens in it once it is ready.`, 'info');
  });
}
