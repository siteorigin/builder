/**
 * Open in browser (#3775): the live local preview, at the page the canvas is on, in the desktop's default browser, from
 * the Previewing bar and View > Open in Browser. It needs no export: the editor's own preview server is what opens.
 */
import { previewBrowserUrl } from '@shared/preview-url';
import { api, getState, toast, type State } from '../store';
import { isRemoteShell } from './remote-session';

let address = '';

/** The canvas reports the address it shows (the page's route, #section and query included). */
export function setPreviewAddress(next: string) {
  address = next;
}

/**
 * Whether the site's preview can open in a browser: not a component on its own in Component Studio, which has no
 * address, and not a live session's guest, whose preview answers only the editor's own window.
 */
export function canOpenInBrowser(s: Pick<State, 'remote' | 'snapshot' | 'definitionMode'>): boolean {
  return !s.definitionMode?.studio && !isRemoteShell(s);
}

export function openPreviewInBrowser() {
  if (!canOpenInBrowser(getState())) return;
  const { runtime } = getState();
  const url = previewBrowserUrl(runtime.state === 'ready' ? runtime.url : null, address);
  if (!url) {
    toast('The preview is not running yet. Try again in a moment.', 'info');
    return;
  }
  void api.app.openExternal(url);
}
