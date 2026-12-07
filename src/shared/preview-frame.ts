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
