// ---------------------------------------------------------------------------
// A scroll the editor asked for, to an element the page shows a moment later
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { findAll, rectOf } from './dom.js';
import { scheduleRects } from './rects.js';
import { stopKeeping } from './keep-in-view.js';
import { coveredTop, heldInFrame } from './header.js';

/** How long a scroll waits for its element: long enough for the site to build and mount a new section. */
export const SCROLL_WAIT_MS = 3000;
/** How long a scroll waits for the revision it is about, before it gives up. */
export const REVISION_WAIT_MS = 10000;
/** How long a shown element is kept in view while the page settles. */
const SHOWN_SETTLE_MS = 2500;
/** Frames the page must go without scrolling before the element is put back: a smooth scroll moves it every frame. */
const STILL_FRAMES = 6;
/** Room kept between the site's header and an element shown under it, in the editor's pixels: past the Add button on
 *  the element's top edge, which keeps 19px clear of a header (lib/add-place), with its outline and a little more. */
const HEADER_ROOM = 24;
/**
 * How far down the frame `el` shows clear of the site's header that stays at the top (coveredTop, #4173), with room
 * at the editor's size, whatever the zoom: 0 on a page without such a header, and for an element in that header or
 * fixed in the frame, which scrolling never brings clear of it.
 */
export function clearTop(el) {
  const covered = coveredTop();
  return covered > 0 && !heldInFrame(el) ? covered + HEADER_ROOM / bridge.chromeScale : 0;
}
/** Whether a box shows comfortably in the frame, clear of its edges and of the header above `clear` (clearTop). */
export function comfortable(r, clear) {
  return r.top >= Math.max(60, clear) && r.bottom <= innerHeight - 20;
}
/**
 * Whether box `r` shows from its top, too tall to show whole below `clear`: one asked for in so many words (`show`),
 * and under the site's header any one, whose top centring it would leave under the header.
 */
function fromTop(r, show, clear) {
  return (show || clear > 0) && r.height > innerHeight - 20 - Math.max(60, clear);
}
/** A length of the page's own scroll padding in pixels: a percentage of the frame's height; `auto`, or one not read, 0. */
function paddingPx(value) {
  const n = parseFloat(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  if (value.endsWith('%')) return (n * document.documentElement.clientHeight) / 100;
  return value.endsWith('px') ? n : 0;
}
/**
 * Where `target` (box `r`) is shown (scrollShown): `top`, how far down the frame its top lands, and `pad`, the page's
 * scroll padding at its top that has the browser land it there. On a page without a header (`clear` 0), its middle
 * at the frame's middle, or its top at the frame's top (`start`), as the browser puts it by itself. Under a header,
 * where the browser puts it with that padding raised just enough to keep it below `clear`: its top there, or centred
 * below it. The site's own scroll padding and the scroll margin round the element (the room a jump link leaves under
 * the header) still count, and only ever add room.
 */
function landing(target, r, start, clear) {
  if (!clear) return { top: start ? 0 : innerHeight / 2 - r.height / 2, pad: 0 };
  const page = getComputedStyle(document.documentElement);
  const own = getComputedStyle(target);
  const above = parseFloat(own.scrollMarginTop) || 0;
  const below = start ? 0 : parseFloat(own.scrollMarginBottom) || 0;
  const pad = Math.max(paddingPx(page.scrollPaddingTop), clear - above + below);
  const foot = start ? 0 : paddingPx(page.scrollPaddingBottom);
  return { top: start ? pad + above : (pad + above - below + innerHeight - foot - r.height) / 2, pad };
}
/** How far down the frame the top of `target` (box `r`) lands when it is shown, wherever the page can scroll. */
export function landsAt(target, r, show, clear = clearTop(target)) {
  return landing(target, r, fromTop(r, show, clear), clear).top;
}
/** The element `desc` names that shows on the page, through any wrapper laid out as its content, or null. */
export function shownTarget(desc) {
  let target = findAll(desc).find((e) => rectOf(e));
  if (!target) return null;
  while (getComputedStyle(target).display === 'contents') {
    const next = [...target.children].find((c) => rectOf(c));
    if (!next) break;
    target = next;
  }
  return target;
}
/** The scroll position that shows `target` (box `r`) as scrollToDesc does (landsAt), as far as the page can scroll. */
function shownTop(target, r, show, clear) {
  const root = document.scrollingElement || document.documentElement;
  const end = Math.max(0, root.scrollHeight - root.clientHeight);
  return Math.max(0, Math.min(end, Math.round(scrollY + r.top - landsAt(target, r, show, clear))));
}
/** Keeps the shown element in view while the page settles: run with each measurement, every frame while it holds. */
export function settleShown() {
  const h = bridge.shownHold;
  if (!h) return;
  if (performance.now() > h.until || bridge.mode !== 'edit' || bridge.editing || bridge.reveal || bridge.pendingScroll) {
    bridge.shownHold = null;
    return;
  }
  const moved = Math.abs(scrollY - h.lastY) > 0.5;
  h.lastY = scrollY;
  h.still = moved ? 0 : h.still + 1;
  const target = shownTarget(h.desc);
  const r = target && target.getBoundingClientRect();
  // Once it showed, the page scrolled with nothing on it moving (a scrollbar dragged, a search in the page, the site's
  // own code): that has the last word. A change of layout that moves it away is put right.
  if (moved && r && h.at !== null && Math.abs(r.top + scrollY - h.at) <= 1) {
    bridge.shownHold = null;
    return;
  }
  if (h.still < STILL_FRAMES || !r) return;
  // The header measured again: one that changes as the page scrolls is cleared as it is now.
  const clear = clearTop(target);
  const top = shownTop(target, r, h.show, clear);
  // In view, or already where the page can show it best (the end of the page, or one taller than the frame).
  if (comfortable(r, clear) || Math.abs(top - scrollY) <= 2) {
    h.at = r.top + scrollY;
    return;
  }
  h.at = null;
  const from = scrollY;
  // 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
  window.scrollTo({ top, behavior: 'instant' });
  const by = scrollY - from;
  const after = target.getBoundingClientRect();
  // One that does not move with the page (something fixed or sticky) cannot be brought into view by scrolling it.
  if (Math.abs(by) > 1 && Math.abs(after.top - (r.top - by)) > Math.abs(by) / 2) {
    bridge.shownHold = null;
    return;
  }
  h.lastY = scrollY;
  h.still = 0;
}
/** Until when (performance.now()) a smooth scroll the bridge started may still be on its way. */
let smoothUntil = 0;
/** A stylesheet the page adopts for the moment of a scroll only (scrollShown), made the first time it is needed. */
let padSheet = null;
/**
 * Scrolls `target` into view where landsAt says (`show`: asked for in so many words), noting a scroll that may
 * animate (`auto` follows the site's CSS), which endScrolling can then end. The browser's own scroll, which also
 * brings it into view inside a box that scrolls (a carousel's slide). Under the site's header the page's scroll
 * padding is set for the moment of the call, from a sheet of the bridge's that the page's own markup never shows:
 * the browser takes where the scroll ends as it starts.
 */
export function scrollShown(target, show, behavior) {
  if (behavior !== 'instant') smoothUntil = performance.now() + SHOWN_SETTLE_MS;
  const r = target.getBoundingClientRect();
  const clear = clearTop(target);
  const start = fromTop(r, show, clear);
  const block = start ? 'start' : 'center';
  if (!clear) {
    target.scrollIntoView({ block, behavior });
    return;
  }
  const { pad } = landing(target, r, start, clear);
  if (!padSheet) padSheet = new CSSStyleSheet();
  padSheet.replaceSync(`:root{scroll-padding-top:${pad}px!important}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, padSheet];
  try {
    target.scrollIntoView({ block, behavior });
  } finally {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== padSheet);
  }
}
/**
 * Ends a smooth scroll of the bridge's still on its way, where it is. Chromium ignores a scroll to where the page
 * already is, so it steps off and back. With none on its way the page is left alone, and the site hears of no scroll.
 */
export function endScrolling() {
  if (performance.now() > smoothUntil) return;
  smoothUntil = 0;
  const top = scrollY;
  window.scrollTo({ top: top >= 1 ? top - 1 : top + 1, behavior: 'instant' });
  window.scrollTo({ top, behavior: 'instant' });
}
/** The author or the editor has taken over the page: nothing scrolls it back to an element asked for earlier. */
export function stopShowing() {
  bridge.pendingScroll = null;
  bridge.shownHold = null;
}
/**
 * Scrolls the element `desc` names into view, unless it already shows comfortably. False while there is nothing to
 * scroll to yet: it is not on the page, or it is a component's wrapper whose content has not arrived. One already on
 * the page when asked, without a box of its own (hidden at this width, in a closed disclosure, an empty anchor), is
 * asked to scroll as it is, and never waited for: the page is not moved to it later, when something else shows it.
 * Once `waiting` for one that was not there, a hidden copy mounting first (one a component shows at another width)
 * is not it: the wait goes on for one that shows.
 */
export function scrollToDesc(desc, show, waiting = false, moved = false) {
  const all = findAll(desc);
  let el = all.find((e) => rectOf(e));
  // Kept in view while the page settles only when it shows now and is scrolled to here: one hidden when asked is not
  // moved to later, and one already in view (a pick on the page) leaves the page to the author.
  const shows = !!el;
  if (!el) {
    if (waiting || !all.length || all.some((e) => getComputedStyle(e).display === 'contents')) return false;
    el = all[0];
  }
  stopKeeping();
  // A wrapper is laid out as its content: the first of its children that shows, through any wrapper inside it.
  let target = el;
  while (getComputedStyle(target).display === 'contents') {
    const next = [...target.children].find((c) => rectOf(c));
    if (!next) break;
    target = next;
  }
  const r = target.getBoundingClientRect();
  // Shown from Layers (`show`), one taller than the frame shows from its top (scrollShown), as does any one too tall
  // for the frame below the site's header. A pick on the page itself keeps its place on the page. Either is in view
  // only clear of that header.
  const fits = comfortable(r, clearTop(target));
  // Asked for in so many words (`show`: the command menu, Layers) or just moved, one in view already is still kept
  // there while the page settles: from where it shows now, so the author's own scrolling ends that at once.
  if (shows && (!fits || show || moved)) {
    bridge.shownHold = {
      desc,
      show,
      until: performance.now() + SHOWN_SETTLE_MS,
      still: 0,
      lastY: scrollY,
      at: fits ? r.top + scrollY : null
    };
    scheduleRects();
  }
  if (fits) return true;
  scrollShown(target, show, matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  return true;
}
/** Tried again each time the page changes or is measured, until the element shows or the wait is over. */
export function retryScroll() {
  const p = bridge.pendingScroll;
  if (!p) return;
  if (performance.now() > p.until || bridge.mode !== 'edit') bridge.pendingScroll = null;
  else if (p.after > bridge.revision) return;
  // An item opened in the inspector, or text being edited, meanwhile: the page shows that instead.
  else if (p.after && (bridge.reveal || bridge.editing)) bridge.pendingScroll = null;
  else if (p.after) {
    // The page has the change: its element is where the change put it (already on the page, for a move).
    bridge.pendingScroll = null;
    if (!scrollToDesc(p.desc, p.show, false, true))
      bridge.pendingScroll = { desc: p.desc, show: p.show, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
  } else if (scrollToDesc(p.desc, p.show, true)) bridge.pendingScroll = null;
}
/**
 * The keys that scroll the page, or move focus to what the page then scrolls to (Tab). A modifier alone (Shift as a
 * shortcut begins) moves nothing, and with Ctrl, Alt or Command held they are the editor's shortcuts.
 */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab']);
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installScrollTo() {
  // A press on a page still scrolling to what the editor asked to show stops it where it is (issue #1109): what is
  // under the pointer stays there, so a double-click's second press lands on the word its first did.
  window.addEventListener('pointerdown', endScrolling, { capture: true, passive: true });
  // The author's own scrolling, or a click in the page: the page stays where the author has it.
  for (const type of ['wheel', 'touchstart', 'pointerdown']) window.addEventListener(type, stopShowing, { capture: true, passive: true });
  window.addEventListener(
    'keydown',
    (e) => {
      if (SCROLL_KEYS.has(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) stopShowing();
    },
    { capture: true, passive: true }
  );
}
