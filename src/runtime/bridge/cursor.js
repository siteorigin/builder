// ---------------------------------------------------------------------------
// The author's pointer, for the others in a live session (#4645): where it is, reported at most every
// CURSOR_INTERVAL_MS while the editor asks for it, as shares of the box of the element the editor names under it and of
// the page's whole width and height, so each reader places it on the same spot of that element at its own width.
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { pointedAt, rectOf, send } from './dom.js';

/** The least time between two reports (shared/live/limits.ts CURSOR_INTERVAL_MS): the latest move waits its turn. */
export const CURSOR_INTERVAL_MS = 50;

/** When the last report went (performance.now()), the trailing one waiting for its turn, and where the pointer last was. */
let sentAt = -Infinity;
let timer = 0;
let pendingAt = null;
/**
 * Where the pointer last was in the window, and when it moved there (on the editor's clock), so a scroll of the page
 * under a still pointer is reported as a move made then: the editor drops it once it has seen the pointer leave since.
 */
let lastClient = null;

/** `n` as a share of `of`, kept within 0 to 1; null when there is nothing to take a share of. */
function share(n, of) {
  return of > 0 && Number.isFinite(n) && Number.isFinite(of) ? Math.min(1, Math.max(0, n / of)) : null;
}

/**
 * Where a pointer at `clientX`, `clientY` over `target` is: on the page, as shares of its whole width and height (as
 * rects.js reads a point back), and on the element the editor names there, as shares of its box. Null when the page has
 * no size to take shares of.
 */
export function cursorAt(target, clientX, clientY) {
  const root = document.documentElement;
  const width = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  const height = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
  const page = { x: share(clientX + scrollX, width), y: share(clientY + scrollY, height) };
  if (page.x === null || page.y === null) return null;
  const at = pointedAt(target);
  if (!at) return { page, target: null };
  // Measured as the editor measures the element where it is shown (rects.js): an element laid out as its children
  // (display: contents) by what is inside it.
  const box = rectOf(at.el);
  const x = box ? share(clientX - box.x, box.width) : null;
  const y = box ? share(clientY - box.y, box.height) : null;
  return { page, target: x === null || y === null ? null : { desc: at.desc, x, y } };
}

/**
 * `movedAt`: when the pointer moved, on the clock the editor's own events use, so it can drop a move made before it saw
 * the pointer leave. `client` is where it is in the frame's window, for the editor to put this author's own cursor chat
 * beside it (#4646).
 */
function report(target, clientX, clientY, movedAt) {
  const at = cursorAt(target, clientX, clientY);
  if (!at) return;
  sentAt = performance.now();
  send('cursor', { ...at, at: movedAt, client: { x: clientX, y: clientY } });
}

function flush() {
  timer = 0;
  const next = pendingAt;
  pendingAt = null;
  // Measured now, where the pointer was last: the page may have moved under it meanwhile.
  if (next && bridge.cursorOn) report(document.elementFromPoint(next.x, next.y) ?? next.target, next.x, next.y, next.at);
}

/** The pointer is at `clientX`, `clientY` over `target` since `at` (event time): reported now, or once its turn comes. */
function moved(target, clientX, clientY, at) {
  if (!bridge.cursorOn) return;
  const movedAt = performance.timeOrigin + at;
  lastClient = { x: clientX, y: clientY, at: movedAt };
  const wait = sentAt + CURSOR_INTERVAL_MS - performance.now();
  if (wait <= 0 && !timer) return report(target, clientX, clientY, movedAt);
  pendingAt = { target, x: clientX, y: clientY, at: movedAt };
  if (!timer) timer = setTimeout(flush, Math.max(0, wait));
}

/** Whether the pointer is on the page, as last reported: where cursor chat (#4646) opens beside it. */
export const pointerOnPage = () => bridge.cursorOn && lastClient !== null;

/** Nothing more to report: a move waiting its turn is dropped with it. */
export function stopCursor() {
  if (timer) clearTimeout(timer);
  timer = 0;
  pendingAt = null;
  lastClient = null;
}

/** Turn reporting on or off, as the editor's `track` says. */
export function setCursorOn(on) {
  if (bridge.cursorOn === on) return;
  bridge.cursorOn = on;
  if (!on) stopCursor();
}

/** Adds this module's listeners. Run once, at startup (bridge.client.js). */
export function installCursor() {
  document.addEventListener('mousemove', (e) => moved(e.target, e.clientX, e.clientY, e.timeStamp), { capture: true, passive: true });
  // The page scrolled under a pointer that stayed put: it is over another spot of the page now. Only the page's own
  // scroll (one the author makes, never a carousel turning by itself), and stamped when the pointer last moved.
  document.addEventListener(
    'scroll',
    () => {
      if (lastClient)
        moved(document.elementFromPoint(lastClient.x, lastClient.y), lastClient.x, lastClient.y, lastClient.at - performance.timeOrigin);
    },
    { passive: true }
  );
  // The pointer left the page: the frame's root says so, or a pointer leaving an element for nothing in this document.
  // A frame of another process may hear neither as the pointer leaves it for the editor, which then sees the pointer
  // move on its own window and takes it off itself (lib/live-cursor.ts cursorLeft).
  const left = () => {
    if (!bridge.cursorOn || !lastClient) return;
    stopCursor();
    send('cursor', { gone: true });
  };
  document.documentElement.addEventListener('mouseleave', left);
  document.addEventListener('mouseout', (e) => !e.relatedTarget && left(), { capture: true, passive: true });
}
