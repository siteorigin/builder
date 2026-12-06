/**
 * Open in browser (#3775): the live local preview, at the page the canvas is on, in the desktop's default browser, from
 * the Previewing bar and View > Open in Browser. It needs no export: the editor's own preview server is what opens.
 */
import { previewBrowserUrl } from '@shared/preview-url';
import { api, getState, toast } from '../store';

let address = '';

/** The canvas reports the address it shows (the page's route, #section and query included). */
export function setPreviewAddress(next: string) {
  address = next;
}

export function openPreviewInBrowser() {
  const { runtime } = getState();
  const url = previewBrowserUrl(runtime.state === 'ready' ? runtime.url : null, address);
  if (!url) {
    toast('The preview is not running yet. Try again in a moment.', 'info');
    return;
  }
  void api.app.openExternal(url);
}
