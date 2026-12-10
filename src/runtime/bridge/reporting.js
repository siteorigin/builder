// ---------------------------------------------------------------------------
// Errors, code placements that threw, and where the page went, reported to the editor
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { nextNavigation, shownPath, shownAddress, showsErrorPage } from './navigation.js';
import { reconcileMove } from './move-preview.js';
import { reconcileStandIns } from './stand-ins.js';
import { reconcileDeletes } from './delete-preview.js';
import { send, setEmptySpace } from './dom.js';
import { releaseGhost } from './ghost.js';
import { scheduleRects } from './rects.js';
import { clearStyle } from './style-preview.js';
import { stopKeeping } from './keep-in-view.js';
import { stopShowing } from './scroll-to.js';
import { scheduleForms } from './forms.js';
import { stopReplay } from './replay.js';

/** The attribute of a code placement's note that it threw while the page rendered (RENDER_ERROR_ATTR in the generator). */
export const RENDER_ERROR_ATTR = 'data-so-render-error';
/**
 * The notes on the page already reported (see reportRenderErrors), by file and message: the revision last reported
 * for each. Kept for one navigation at a time.
 */
export const renderErrorsSent = new Map();
let renderErrorsAt = '';
/** The most notes reported for one page: a list whose every item throws its own message says enough by then. */
const RENDER_ERRORS_MAX = 50;
/** A note an isolated component preview said with its `ready` (see reportRenderErrors). */
export const RENDER_ERRORS_TOLD = 'ready';
let renderErrorsReady = false;
let renderErrorsQueued = false;
export const errors = [];

/**
 * A page error, with where it came from so the editor can name the component that threw (#738): the stack, the
 * file it was thrown in, and the change the page had been told of when it happened.
 */
/** Whether the page is being left: set as the browser starts loading another in its place. */
let leaving = false;
let stayed = 0;
export function reportError(message, stack, file, build = false) {
  send('runtimeError', {
    // Bounded, so a build error's whole source in its message never takes the report past what the editor reads.
    message: String(message).slice(0, 4000),
    ...(typeof stack === 'string' && stack ? { stack: stack.slice(0, 4000) } : {}),
    ...(typeof file === 'string' && file ? { file: file.slice(0, 500) } : {}),
    ...(build ? { build: true } : {}),
    // Heard as the page is being left for another (#4509): Vite tells every page of the error loading the next one, and
    // it is the next page's, wherever that is.
    ...(build && leaving ? { unplaced: true } : {}),
    revision: bridge.revision
  });
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installReporting() {
  window.addEventListener('beforeunload', () => {
    leaving = true;
    // Still here a while on: the load was no page (a download, an empty answer), and this page is the one still shown.
    clearTimeout(stayed);
    stayed = setTimeout(() => (leaving = false), 10000);
  });
  window.addEventListener('error', (e) => {
    errors.push(String(e.message));
    reportError(String(e.message), e.error && e.error.stack, e.filename);
  });
  window.addEventListener('unhandledrejection', (e) => {
    errors.push(String(e.reason));
    reportError(String(e.reason), e.reason && e.reason.stack);
  });
  window.addEventListener('siteorigin:navigated', reportNav);
  window.addEventListener('popstate', reportNav);
  if (window.navigation) window.navigation.addEventListener('currententrychange', reportHistory);
}

/**
 * Code placements that threw while the page rendered, on the server or here (#1526): each shows a note in its place,
 * naming its file and the error (see renderErrorBoundary in the generator), which SvelteKit's own error handling never
 * raises as an error of the window. Each note is reported as the page's error, once for the page it is on and again
 * for each change the page shows while it is still there, so showing the change never reads as the page working.
 * See renderErrorsSent.
 */
export function reportRenderErrors() {
  renderErrorsQueued = false;
  if (renderErrorsAt !== bridge.navigationId) {
    renderErrorsAt = bridge.navigationId;
    renderErrorsSent.clear();
  }
  // An isolated component preview that said with its `ready` that its component did not get on the page (see
  // previewEntry) has said the notes there then: they are not said again, and one that appears later is. One that
  // said it was shown, then threw before the bridge ran, says its notes here.
  const told = !!window.__siteoriginPreview && window.__siteoriginPreview.mounted === false && !renderErrorsReady;
  renderErrorsReady = true;
  /** The notes on the page now: one gone and back is a problem again. */
  const shown = new Set();
  for (const el of document.querySelectorAll(`[${RENDER_ERROR_ATTR}]`)) {
    const message = (el.getAttribute(RENDER_ERROR_ATTR) || 'Something went wrong.').slice(0, 2000);
    const file = el.getAttribute('data-so-error-file') || '';
    const key = `${file}\n${message}`;
    if (shown.has(key)) continue;
    if (shown.size >= RENDER_ERRORS_MAX) break;
    shown.add(key);
    const last = renderErrorsSent.get(key);
    if (last === bridge.revision || last === RENDER_ERRORS_TOLD) continue;
    if (last === undefined) errors.push(message);
    renderErrorsSent.set(key, told ? RENDER_ERRORS_TOLD : bridge.revision);
    if (!told) reportError(message, undefined, file);
  }
  for (const key of [...renderErrorsSent.keys()]) if (!shown.has(key)) renderErrorsSent.delete(key);
}
/** Report the notes once the page has finished changing, however many changes arrive in a frame. */
export function queueRenderErrors() {
  if (renderErrorsQueued) return;
  renderErrorsQueued = true;
  requestAnimationFrame(reportRenderErrors);
}
/**
 * The page took a change: every placement still showing its note renders again, from its code as it is now. A failed
 * boundary stays failed until it is retried, so a component whose source was fixed (and nothing else on the page
 * changed) would otherwise go on showing the note. One that still throws shows its note again before the change is
 * acknowledged; the throw is not thrown here.
 */
export function retryRenderErrors() {
  for (const el of document.querySelectorAll(`[${RENDER_ERROR_ATTR}]`)) {
    try {
      if (typeof el.__soRetry === 'function') el.__soRetry();
    } catch {
      // The boundary went with its page: nothing to retry.
    }
  }
}

function reportNav() {
  nextNavigation();
  // A move shown on the page left is over (move-preview.js), whether or not the page arriving changes anything, and so
  // are stand-ins (stand-ins.js).
  reconcileMove();
  reconcileStandIns();
  reconcileDeletes();
  // A style shown before its save was of the page left (its save, if any, shows on the page it is of).
  clearStyle();
  // What the page drew is of the page it was on: the editor draws its own (or none) before it goes.
  releaseGhost();
  // Another page's room is not this one's: the editor asks again for the page it shows. A jump within the page keeps it.
  if (bridge.emptySpace && bridge.emptySpace.path !== shownPath()) setEmptySpace(null);
  stopKeeping();
  stopShowing();
  stopReplay();
  send('navigated', { path: shownPath(), ...shownAddress(), ...(showsErrorPage() ? { error: true } : {}) });
  // The page arrived at may have a code placement that threw: said after the editor hears where the page went.
  queueRenderErrors();
  scheduleRects();
  // What a practice send says belongs to the page it started on.
  bridge.formEpoch++;
  scheduleForms();
}

/**
 * Where this frame is in its own history: the address with its #fragment, and the keys of the entries either side,
 * so the editor can offer Back and Forward through a visitor's journey. Every link, section jump, Back and Forward
 * changes the current entry. Without the Navigation API only the address is known.
 */
export function reportHistory() {
  const nav = window.navigation;
  const current = nav && nav.currentEntry;
  const list = current ? nav.entries() : [];
  const i = current ? current.index : -1;
  // As the page has it, its path spelled as the project's routes are (an address in another script reads as written,
  // and is shorter than escaped). A very long query gives way before the #fragment does.
  const hash = location.hash.slice(0, 300);
  let address = shownPath() + location.search;
  if (address.length + hash.length > 2000) address = address.slice(0, 1999 - hash.length) + '…';
  send('history', {
    address: address + hash,
    key: (current && current.key) || null,
    back: (i > 0 && list[i - 1] && list[i - 1].key) || null,
    forward: (i >= 0 && list[i + 1] && list[i + 1].key) || null
  });
}
