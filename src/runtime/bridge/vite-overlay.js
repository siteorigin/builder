// ---------------------------------------------------------------------------
// Vite's error overlay (#4509): reported to the editor as the page's build error, and its end once an update clears it
// ---------------------------------------------------------------------------

import { send } from './dom.js';
import { queueRenderErrors, RENDER_ERRORS_TOLD, renderErrorsSent, reportError } from './reporting.js';

/** The element Vite draws over the page for a compile or update error (vite/dist/client/client.mjs, createErrorOverlay). */
export const OVERLAY_TAG = 'vite-error-overlay';
/** The overlay last reported, so each one Vite draws is reported once. */
let reported = null;
/**
 * The bridge has just reported the error itself, from Vite's hot channel (`vite:error`), which Vite tells before it
 * draws the overlay in the same task: the overlay that follows is that error, not another. Only until that task ends,
 * so an error Vite never drew (its overlay turned off) keeps no later overlay from being reported.
 */
let told = false;
/**
 * An overlay was drawn and no update has cleared it since. Closing it (a click on it, Escape) mends nothing: the page is
 * still broken until an update arrives with no overlay left after it.
 */
let broken = false;
/** The file the error is in, as Vite named it ('' when it named none): an update that touches it may be its fix. */
let brokenFile = '';

/**
 * A file as Vite names it in an error, or in an update (an address from the server's root, `/@fs/` for any other), in
 * one spelling: forward slashes, no query, and a Windows drive's path without the slash `/@fs/` puts before it.
 */
const plainFile = (file) => {
  const plain = String(file || '')
    .replace(/\\/g, '/')
    .split('?')[0]
    .replace(/^\/@fs(?=\/)/, '')
    .replace(/^\/(?=[a-z]:\/)/i, '');
  // A drive's letter, and every name on it, in either case.
  return /^[a-z]:\//i.test(plain) ? plain.toLowerCase() : plain;
};

/** Whether the update Vite applied touched the file the error is in. */
function touchesBroken(payload) {
  const file = plainFile(brokenFile);
  if (!file || file === 'unknown file' || !Array.isArray(payload?.updates)) return false;
  return payload.updates.some((u) =>
    [u?.path, u?.acceptedPath].some((p) => {
      let path = plainFile(p);
      // An address from the server's root, against a file on a Windows drive: compared in one case, as the drive is.
      if (/^[a-z]:\//.test(file)) path = path.toLowerCase();
      return !!path && (file === path || file.endsWith(path.startsWith('/') ? path : `/${path}`));
    })
  );
}

/** What the overlay says: Vite's message (with the plugin that raised it), the file, and the stack, from its shadow root. */
function overlayError(el) {
  const root = el.shadowRoot;
  const text = (selector) => ((root && root.querySelector(selector)?.textContent) || '').trim();
  const plugin = text('.plugin');
  const body = text('.message-body');
  return {
    message: (plugin && body ? `${plugin} ${body}` : body || plugin || 'Build error').slice(0, 2000),
    // The file as Vite names it, without the line and column it adds, so the editor can tell whose file it is.
    file: text('.file')
      .replace(/:\d+(?::\d+)?$/, '')
      .slice(0, 500),
    stack: text('.stack').slice(0, 4000)
  };
}

/** An overlay on the page that has not been reported yet, marked reported now; null when there is none. */
function unreported() {
  const el = document.querySelector(OVERLAY_TAG);
  if (!el || el === reported) return null;
  reported = el;
  broken = true;
  if (!told) brokenFile = overlayError(el).file;
  if (told) {
    told = false;
    return null;
  }
  return el;
}

/** Report an overlay drawn since the page said it was ready, unless it has been reported already. */
export function checkOverlay() {
  const el = unreported();
  if (!el) return;
  const { message, file, stack } = overlayError(el);
  reportError(message, stack, file, true);
}

/**
 * The overlay on the page as it says it is ready, for the `ready` report itself (bridge.client.js): one drawn before the
 * bridge ran (an error Vite sent as the page connected), which the editor would otherwise take for cleared by the
 * page's arrival.
 */
export function overlayAtReady() {
  const el = unreported();
  if (el) return overlayError(el);
  // The head script told of an overlay before the bridge ran (VITE_OVERLAY_WATCH_JS) that an update has cleared since:
  // the error stands until an update of its file mends it, or the page loaded again shows it gone.
  const early = window.__siteoriginBuildError;
  if (reported || document.querySelector(OVERLAY_TAG) || !early || typeof early.message !== 'string') return null;
  broken = true;
  brokenFile = typeof early.file === 'string' ? early.file : '';
  return { message: early.message, file: brokenFile, stack: typeof early.stack === 'string' ? early.stack : '' };
}

/**
 * The bridge reported Vite's `vite:error` itself (bridge.client.js), for an error in `file`: the overlay Vite draws next
 * is not said again.
 */
export function viteErrorReported(file) {
  told = true;
  broken = true;
  brokenFile = typeof file === 'string' ? file : '';
  setTimeout(() => {
    told = false;
  }, 0);
}

/**
 * An update was applied (`vite:afterUpdate`). Vite clears its overlay before it applies any update, whatever it is of,
 * so the overlay going says nothing by itself: a page that had one is working again only when the update touched the
 * file the error was in and left no overlay after it, and the editor hears so then. Otherwise the error stands (the
 * canvas loads the page again to see), and one that the update itself raised draws a new overlay, which is reported.
 */
export function updateApplied(payload) {
  told = false;
  if (!broken || document.querySelector(OVERLAY_TAG) || !touchesBroken(payload)) return;
  broken = false;
  brokenFile = '';
  reported = null;
  // What the head script saw is mended too: a bridge started again in this document does not tell it.
  window.__siteoriginBuildError = undefined;
  send('overlayCleared', {});
  // A placement's note the editor was not shown while the build error stood is said again now (reporting.js), but not
  // one an isolated component preview said with its ready, which the editor did show.
  for (const [key, last] of [...renderErrorsSent]) if (last !== RENDER_ERRORS_TOLD) renderErrorsSent.delete(key);
  queueRenderErrors();
}

/** Whether the page still has a build error no update has mended (see updateApplied). */
export function buildBroken() {
  return broken;
}

/**
 * Adds this module's observer. Run once, at startup (bridge.client.js). Vite appends its overlay to the body; one
 * already there is told with the page's `ready` (overlayAtReady), which is sent before the observer first runs.
 */
export function installViteOverlay() {
  new MutationObserver(checkOverlay).observe(document.body || document.documentElement, { childList: true });
}
