// ---------------------------------------------------------------------------
// Vite's error overlay (#4509): reported to the editor as the page's build error, and its end once an update clears it
// ---------------------------------------------------------------------------

import { send } from './dom.js';
import { reportError } from './reporting.js';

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
  return el ? overlayError(el) : null;
}

/** The bridge reported Vite's `vite:error` itself (bridge.client.js): the overlay Vite draws next is not said again. */
export function viteErrorReported() {
  told = true;
  broken = true;
  setTimeout(() => {
    told = false;
  }, 0);
}

/**
 * An update was applied (`vite:afterUpdate`): Vite clears its overlay before it applies one, so a page that had one and
 * has none now is working again, and the editor hears so. An update whose own module fails draws a new overlay, which
 * is reported again.
 */
export function updateApplied() {
  told = false;
  if (!broken || document.querySelector(OVERLAY_TAG)) return;
  broken = false;
  reported = null;
  send('overlayCleared', {});
}

/**
 * Adds this module's observer. Run once, at startup (bridge.client.js). Vite appends its overlay to the body; one
 * already there is told with the page's `ready` (overlayAtReady), which is sent before the observer first runs.
 */
export function installViteOverlay() {
  new MutationObserver(checkOverlay).observe(document.body || document.documentElement, { childList: true });
}
