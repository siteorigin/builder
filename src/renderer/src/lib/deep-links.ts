/**
 * siteorigin://open links (#4578) in the editor. The main process sends each link it takes as a prompt (what it would
 * open, and an ID), and offers it again whenever the editor says it is ready, until it is answered: it is taken here
 * once. A link that can't be asked about now is set aside with a word, never kept for later, so a confirmation never
 * comes up long after its link was clicked: over a dialog already open, while a project is being opened from here, or
 * while this window is a guest in another computer's live session. The dialog (DeepLinkDialog) answers it; a confirmed
 * link's folder is opened by the screen on show, Welcome or the editor, as its own Open Project would.
 */
import type { DeepLinkPrompt } from '@shared/deep-link';
import { openDialogs } from '../components/ui';
import { api, getState, toast } from '../store';
import { showsRemote } from './remote-session';

/** How the screen on show opens a folder: busy while an open of its own is under way. */
export interface LinkOpener {
  busy(): boolean;
  open(dir: string, page: string | undefined): void;
}

let shown: DeepLinkPrompt | null = null;
let lastId = 0;
let opener: LinkOpener | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** The prompt the dialog shows, if any. */
export const linkPrompt = (): DeepLinkPrompt | null => shown;

/** Hear when the prompt shown changes. */
export function watchLinkPrompt(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Prompt `id` was answered: the dialog goes. */
export function endLinkPrompt(id: number) {
  if (shown?.id !== id) return;
  shown = null;
  changed();
}

/** A prompt from the main process: shown, or set aside with why. One offered again is taken once. */
export function takeLinkPrompt(prompt: DeepLinkPrompt) {
  if (prompt.id <= lastId) return;
  lastId = prompt.id;
  const setAside = (message: string, tone: 'info' | 'error') => {
    toast(message, tone);
    void api.app.answerDeepLink(prompt.id, 'dismiss').catch(() => undefined);
  };
  if (prompt.kind === 'refused') return setAside(`This siteorigin:// link can’t be opened. ${prompt.reason}`, 'error');
  if (showsRemote()) return setAside('Leave the live session first, then open the link again.', 'info');
  if (openDialogs.length || getState().leaving || shown) return setAside('Close the open dialog first, then open the link again.', 'info');
  if (!opener || opener.busy()) return setAside('Another project is being opened. Open the link again once it has.', 'info');
  shown = prompt;
  changed();
}

/** The screen on show opens a confirmed link's folder; returns what stops it doing so. */
export function registerLinkOpener(o: LinkOpener): () => void {
  opener = o;
  return () => {
    if (opener === o) opener = null;
  };
}

/** Open a confirmed link's folder on the screen on show, as its Open Project would. */
export function openLinked(dir: string, page: string | undefined) {
  if (opener && !opener.busy() && !showsRemote()) return opener.open(dir, page);
  toast(`${dir} is ready, but another project was being opened. Open it with Open Project once that has finished.`, 'info');
}
