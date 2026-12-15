/** How a notice or the chat opens something in the editor, handed over by the modules that know how. */
import type { EditorOpening } from '@shared/api';

/** How a notice opens a page (lib/actions selectPage, which needs this store first, so it is handed over from there). */
export let pageOpener: ((pageId: string) => void) | null = null;
export function setPageOpener(open: (pageId: string) => void) {
  pageOpener = open;
}
/** Open page `pageId` in the editor as choosing it in Pages does, from a module the editor's actions don't load with them. */
export function openPage(pageId: string) {
  pageOpener?.(pageId);
}

/**
 * How Chat opens an entry, a section or an editor view the author asked for (#1406): lib/actions openFromChat, handed
 * over from there as the page opener is. `still` says whether the request that asked is still the one to follow,
 * checked again after anything the opening waits for.
 */
export let editorOpener: ((opening: EditorOpening, still: () => boolean) => void) | null = null;
export function setEditorOpener(open: (opening: EditorOpening, still: () => boolean) => void) {
  editorOpener = open;
}
