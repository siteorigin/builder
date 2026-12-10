/**
 * The editor's own frames and windows that show a page of the site: the canvas, the component previews, and the hidden
 * windows that measure or picture a page. Each is named from its first load with a session of the editor's, `so-…`
 * (newSessionId and MEASURING_SESSION_PREFIX in the editor), which the page can read before anything else runs. A page
 * opened on its own (Open in browser) has no such name, nor does a live guest's viewer frame. No imports, so the preview
 * server's plugin and the preview bridge can read it too.
 */

/** A window name the editor gives one of its frames or windows. */
export const EDITOR_FRAME_NAME = /^so-/;

/**
 * A classic script for the head of a page the editor previews, run before any of it is drawn or measured: in one of the
 * editor's frames the page's own scrollbar takes no room, as a phone's overlay scrollbar takes none (#4138). Where the
 * computer shows classic scrollbars, the page's scrollbar took its width from the page, so at Phone (390px) the page was
 * laid out at 375px, and the site's own code measured it so as it started. The page still scrolls by wheel, keys and
 * touchpad. Inline and important, so the site's own scrollbar styles cannot bring the bar back. Only the editor's
 * preview has it, never the website (the preview bridge makes sure of it again as it starts).
 */
export const HIDE_FRAME_SCROLLBAR_JS = `if (${EDITOR_FRAME_NAME}.test(window.name)) document.documentElement.style.setProperty("scrollbar-width", "none", "important");`;

/**
 * A classic script for the head of the editor's preview while something moves with the scroll (#5051, #5379): in the
 * editor's own frames the page starts in Edit (`data-so-editing`) before any of it is drawn, as the preview bridge
 * starts it once it loads, after the page has mounted. So a container never paints moved in Edit for the frames before
 * the bridge arrives. A page opened on its own, or in a live guest's viewer, has no bridge and no editor name, and
 * moves as on the website. Component Studio's preview always has it, since its design may move.
 */
export const EDIT_HOLD_JS = `if (${EDITOR_FRAME_NAME}.test(window.name)) document.documentElement.setAttribute("data-so-editing", "");`;

/** The navigation the head script's reports name: the page's own is not known before its bridge starts (#4509). */
export const EARLY_NAVIGATION = 'early.0';

/**
 * A classic script for the head of a page the editor previews (#4509): Vite's error overlay drawn before the preview
 * bridge runs, or on a page whose bridge never loads (a browser-only module that failed to compile stops the site's
 * layout mounting, which is what loads the bridge), is told to the editor as the page's build error, as the bridge
 * would tell it (`runtimeError`, protocol 1, see src/shared/bridge.ts). The canvas then names it and recovers from it.
 * Once the bridge has started it says this itself, and the script stops watching; what it told is left for the bridge
 * (`__siteoriginBuildError`), which tells it again with the page's `ready` even if an update has cleared the overlay
 * meanwhile. Only in the editor's frames, never on the website, and only for the overlay itself: it reads the message,
 * plugin, file and stack Vite put in its shadow root. On the editor's preview pages it is in the layout's head, and the
 * preview's server hook adds it to SvelteKit's own error page, which has no layout (generateServerHook).
 */
export const VITE_OVERLAY_WATCH_JS =
  `if (${EDITOR_FRAME_NAME}.test(window.name) && window.parent !== window) (() => {` +
  `let told = null, onBody = false;` +
  `const watch = new MutationObserver(() => tell());` +
  `const tell = () => {` +
  `if (window.__siteoriginBridge) return watch.disconnect();` +
  `if (!onBody && document.body) { onBody = true; watch.disconnect(); watch.observe(document.body, { childList: true }); }` +
  `const el = document.querySelector("vite-error-overlay");` +
  `if (!el || el === told || !el.shadowRoot) return;` +
  `told = el;` +
  `const t = (s) => ((el.shadowRoot.querySelector(s) || {}).textContent || "").trim();` +
  `const plugin = t(".plugin"), body = t(".message-body");` +
  `const payload = {` +
  `message: (plugin && body ? plugin + " " + body : body || plugin || "Build error").slice(0, 2000),` +
  `file: t(".file").replace(/:\\d+(?::\\d+)?$/, "").slice(0, 500), stack: t(".stack").slice(0, 4000), build: true,` +
  `address: (location.pathname + location.search + location.hash).slice(0, 2000) };` +
  `window.__siteoriginBuildError = payload;` +
  `window.parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: ${JSON.stringify(EARLY_NAVIGATION)}, revision: 0, type: "runtimeError", payload }, "*");` +
  `};` +
  `watch.observe(document.documentElement, { childList: true });` +
  `})();`;
