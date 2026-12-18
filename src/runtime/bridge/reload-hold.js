// ---------------------------------------------------------------------------
// The preview server's reloads of the whole page, asked of the editor before they happen (#6937)
// ---------------------------------------------------------------------------

import { send } from './dom.js';
import { shownPath } from './navigation.js';
import { asksToReload } from './state.js';

/**
 * A change to the address of the page shown reloads it at the address it has just left, where the site has nothing (or
 * a redirect to an address the server does not serve yet). The editor is on its way to the new address by then, or is
 * about to hear of it, so it says whether this page stays as it is until the one after it is ready. The page cannot
 * tell by itself: the server goes on answering the old address for a moment, with an error or with the old page.
 */

/** An .html file no page is served from: Vite's client reloads for one only on the page it names. */
const NO_PAGE = '/.siteorigin-held.html';
/** How long the editor has to answer. A page it never answers loads again, as it would have without asking. */
const ANSWER_MS = 8000;

/** Another frame takes this page's place: it stays as it is until then, and never loads or changes again. */
let left = false;
/** The page stayed through a reload, so what it would open in place could be out of date. */
let missed = false;
/** The wait for the editor's answer, while it is asked. */
let asked = 0;
/** Another reload came while the editor was asked, for a change its answer may know nothing of. */
let another = false;

/** Vite is about to reload the page (`vite:beforeFullReload`): not before the editor has said so. */
export function holdReload(payload) {
  // A reload of one HTML file is another page's, or a file of the author's own.
  if (!asksToReload || !payload || (typeof payload.path === 'string' && payload.path.endsWith('.html'))) return;
  payload.path = NO_PAGE;
  if (left) return;
  if (asked) another = true;
  else ask();
}

function ask() {
  another = false;
  asked = setTimeout(() => {
    asked = 0;
    if (!left) location.reload();
  }, ANSWER_MS);
  send('reloadHeld', { path: shownPath() });
}

/**
 * The editor's answer: the page stays as it is (`keep`), or loads again now. It stays for this reload alone: the next
 * is asked about too, so a page the editor never got away from is not left out of date. An answer that is not about the
 * page as it is now (null), or that a later reload overtook, is asked for again.
 */
export function answerReload(keep) {
  if (!asked) return;
  clearTimeout(asked);
  asked = 0;
  if (left) return;
  if (keep) missed = true;
  else if (keep === null || another) ask();
  else location.reload();
}

/** Another frame takes this page's place (the editor's `handoff`). */
export function leavePage() {
  left = true;
}

/**
 * An update on its way to every page (`vite:beforeUpdate`): not to one being left. Vite reloads a page by itself, with
 * nothing asked, when an update fails to load in a circular import, and this page's address may be gone.
 */
export function holdUpdate(payload) {
  if (left && Array.isArray(payload?.updates)) payload.updates = [];
}

/** Whether the page has stayed through a reload: it goes to another page in full, never in place. */
export const missedReload = () => missed || !!asked;
