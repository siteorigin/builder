// ---------------------------------------------------------------------------
// Navigation: the page's path as the project spells it, the navigation each message comes from, and a page just
// added loaded again until the preview server has it
// ---------------------------------------------------------------------------

import { bridge, documentId, measuring } from './state.js';
import { RENDER_ERROR_ATTR } from './reporting.js';
import { buildBroken } from './vite-overlay.js';

/**
 * The page's path as the project spells its routes ("/お問い合わせ/"), where the browser keeps it escaped
 * ("/%E3%81%8A…/"). Escapes of a slash, "?" or "#" stay escaped, as decodeURI leaves them, so the path never
 * names another place; a path that is not valid UTF-8 is reported as it is, and matches no page.
 */
function readablePath(pathname) {
  try {
    return decodeURI(pathname);
  } catch {
    return pathname;
  }
}

/** The path of the page the frame shows, as readablePath spells it. */
export const shownPath = () => readablePath(location.pathname);
/**
 * The address the page is at as the browser has it (encoded, with its query), for a report of where it arrived, when it
 * says more than the readable path: a loader can show something else for a query, and Compare sizes loads the same
 * address the canvas shows (#5380).
 */
export const shownAddress = () => {
  const address = location.pathname + location.search;
  return address !== shownPath() ? { address } : {};
};
/**
 * Whether the page shows the site's error page (generator/not-found.ts): its Not Found, or what went wrong. A page
 * opened in place that failed is there at its address, with no title or status of its own to say so.
 */
export const showsErrorPage = () => !!document.querySelector('main .so-error, main .so-not-found');

let navigationSeq = 0;
/** The address (path and query) the current navigation arrived at. */
let navigatedTo = location.pathname + location.search;
/**
 * A page arrived in place: what is sent from here on is about it. A jump within the page (a #section, Back to one)
 * or a request for the page already shown is no new page, and keeps the navigation, so what the editor asked of
 * the page meanwhile is still answered. Shown on the page for the test driver.
 */
export function nextNavigation() {
  const at = location.pathname + location.search;
  if (at === navigatedTo) return;
  navigatedTo = at;
  bridge.navigationId = `${documentId}.${++navigationSeq}`;
  document.documentElement.setAttribute('data-so-navigation', bridge.navigationId);
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installNavigation() {
  document.documentElement.setAttribute('data-so-navigation', bridge.navigationId);
}
/** A command the editor stamped with a navigation this frame has since moved on from. */
export const leftBehind = (m) => !!m.navigationId && m.navigationId !== bridge.navigationId;

/**
 * A page the editor asks for may be one just added: its file is on disk, but the preview server takes a moment to
 * pick up a new route, and a full load that arrives first can be answered 404 or a transient compile error (500).
 * The address asked for is kept for the load it may lead to, and that load retries a few times before it is shown
 * as missing or broken. Only an address the editor asked for: a visitor's broken link stays broken.
 */
export const ASKED_KEY = 'siteorigin:asked';
const MISSING_RELOADS = 6;
export function askedFor(path) {
  try {
    sessionStorage.setItem(ASKED_KEY, JSON.stringify({ path: new URL(path, location.href).pathname, tries: 0 }));
  } catch {
    // Without storage, a page not there yet stays missing until the editor asks again.
  }
}
/** A build error on the page: Vite's overlay, one the head script saw, or one the bridge heard on Vite's channel. */
const buildErrorStands = () => !!document.querySelector('vite-error-overlay') || !!window.__siteoriginBuildError || buildBroken();
/** Load the page again when it is one the editor asked for and the server did not have yet; true when it will. */
export function reloadMissingPage() {
  // The marker is the canvas's (frames of one origin share their session storage): a measuring frame leaves it be.
  if (measuring) return false;
  let asked = null;
  try {
    asked = JSON.parse(sessionStorage.getItem(ASKED_KEY) || 'null');
    sessionStorage.removeItem(ASKED_KEY);
  } catch {
    return false;
  }
  const status = performance.getEntriesByType('navigation')[0]?.responseStatus;
  if (!asked || asked.path !== location.pathname || (status !== 404 && status !== 500) || !(asked.tries < MISSING_RELOADS)) return false;
  // The page is there, with a code component that threw while it rendered (#1526): loading it again shows the same.
  if (document.querySelector(`[${RENDER_ERROR_ATTR}]`) && !document.querySelector('.so-not-found')) return false;
  // The page is broken by a build error (#4509): loading it again shows the same until the build mends, which the
  // editor watches for and loads it again at most a few times a minute, once the page has said it is ready.
  if (buildErrorStands()) return false;
  try {
    sessionStorage.setItem(ASKED_KEY, JSON.stringify({ path: asked.path, tries: asked.tries + 1 }));
  } catch {
    return false;
  }
  setTimeout(
    () => {
      // A build error drawn meanwhile is the page's problem, which the bridge has told: the editor loads it again.
      if (!buildErrorStands()) location.reload();
    },
    250 * (asked.tries + 1)
  );
  return true;
}
