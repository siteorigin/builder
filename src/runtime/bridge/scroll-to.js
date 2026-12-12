// ---------------------------------------------------------------------------
// A scroll the editor asked for, to an element the page shows a moment later
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { anchorOf, findAll, rectOf, send } from './dom.js';
import { scheduleRects } from './rects.js';
import { stopKeeping } from './keep-in-view.js';
import { coveredTop, heldInFrame, screenFixed } from './header.js';
import { endHiddenWait } from './hidden-reveal.js';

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
/** Whether box `r` shows from its top: one asked for in so many words (`show`) too tall to show whole below `clear`. */
function fromTop(r, show, clear) {
  return show && r.height > innerHeight - 20 - Math.max(60, clear);
}
/**
 * The page's own scroll padding at its top or bottom (`side`), in pixels, as the browser works it out: a percentage
 * is of the frame's height, and a calculation of lengths and percentages is worked through. `auto`, or a value this
 * cannot read, is 0.
 */
function pagePadding(side) {
  const tall = Math.min(innerHeight, document.documentElement.clientHeight);
  const px = (v) => {
    if (v instanceof CSSUnitValue)
      return v.unit === 'px' || v.unit === 'number' ? v.value : v.unit === 'percent' ? (v.value * tall) / 100 : NaN;
    const of = (vs) => [...vs].map(px);
    if (v instanceof CSSMathSum) return of(v.values).reduce((a, b) => a + b, 0);
    if (v instanceof CSSMathProduct) return of(v.values).reduce((a, b) => a * b, 1);
    if (v instanceof CSSMathNegate) return -px(v.value);
    if (v instanceof CSSMathInvert) return 1 / px(v.value);
    if (v instanceof CSSMathMax) return Math.max(...of(v.values));
    if (v instanceof CSSMathMin) return Math.min(...of(v.values));
    if (v instanceof CSSMathClamp) return Math.min(Math.max(px(v.lower), px(v.value)), px(v.upper));
    return NaN;
  };
  let value = NaN;
  try {
    value = px(document.documentElement.computedStyleMap().get(`scroll-padding-${side}`));
  } catch {
    // No typed reading of it here: its plain length, if it is one, below.
  }
  if (!Number.isFinite(value)) {
    const plain = getComputedStyle(document.documentElement).getPropertyValue(`scroll-padding-${side}`).trim();
    value = /^-?[\d.]+px$/.test(plain) ? parseFloat(plain) : 0;
  }
  return Number.isFinite(value) && value > 0 ? value : 0;
}
/**
 * Where `target` (box `r`) is shown (scrollShown): whether from its top (`start`), how far down the frame its top
 * lands (`top`), and the page's scroll padding at its top that has the browser land it there (`pad`). On a page
 * without a header (`clear` 0), its middle at the frame's middle, or its top at the frame's top, as the browser puts
 * it by itself. Under a header, where the browser puts it with that padding raised just enough to keep it below
 * `clear`: centred below it, or from its top there when centring would leave its top under the header (it is too tall
 * for the room below). The site's own scroll padding and the scroll margin round the element (the room a jump link
 * leaves under the header) still count, and only ever add room.
 */
function placement(target, r, show, clear) {
  const start = fromTop(r, show, clear);
  if (!clear) return { start, top: start ? 0 : innerHeight / 2 - r.height / 2, pad: 0 };
  const own = getComputedStyle(target);
  const above = parseFloat(own.scrollMarginTop) || 0;
  const below = parseFloat(own.scrollMarginBottom) || 0;
  const head = pagePadding('top');
  if (!start) {
    const pad = Math.max(head, clear - above + below);
    const top = (pad + above - below + innerHeight - pagePadding('bottom') - r.height) / 2;
    if (top >= clear - 0.5) return { start, top, pad };
  }
  const pad = Math.max(head, clear - above);
  return { start: true, top: pad + above, pad };
}
/** How far down the frame the top of `target` (box `r`) lands when it is shown, wherever the page can scroll. */
export function landsAt(target, r, show, clear = clearTop(target)) {
  return placement(target, r, show, clear).top;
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
  if (
    performance.now() > h.until ||
    bridge.mode !== 'edit' ||
    bridge.editing ||
    bridge.reveal ||
    bridge.pendingScroll ||
    passed(h.change)
  ) {
    bridge.shownHold = null;
    return;
  }
  const moved = Math.abs(scrollY - h.lastY) > 0.5;
  h.lastY = scrollY;
  h.still = moved ? 0 : h.still + 1;
  // A reveal's scroll is over once the page is still: a smooth scroll after it is someone else's (endRevealing).
  if (h.change && h.still >= STILL_FRAMES) revealUntil = 0;
  const target = shownTarget(h.desc);
  const r = target && target.getBoundingClientRect();
  // Once it showed, the page scrolled with nothing on it moving (a scrollbar dragged, a search in the page, the site's
  // own code): that has the last word. A change of layout that moves it away is put right.
  if (moved && r && h.at !== null && Math.abs(r.top + scrollY - h.at) <= 1) {
    bridge.shownHold = null;
    return;
  }
  if (h.still < STILL_FRAMES || !r) return;
  // Held on the screen, it is as much in view as it can be: scrolling would only move the page behind it.
  if (screenFixed(target)) {
    h.at = r.top + scrollY;
    return;
  }
  // The header measured again. In view is clear of it as it is now; put back, it is put clear of the most it has
  // covered meanwhile, so a header that grows as the page scrolls is cleared, and one that goes away there (or shows
  // only there) is not chased back and forth.
  const now = clearTop(target);
  const clear = (h.clear = Math.max(h.clear, now));
  const top = shownTop(target, r, h.show, clear);
  // In view, or already where the page can show it best (the end of the page, or one taller than the frame). What an Undo
  // or Redo changed is in view as showChange judges it, so a section the page shifts a little is not centred again.
  if ((h.change ? inSight(target) : comfortable(r, now)) || Math.abs(top - scrollY) <= 2) {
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
 * animate (anything but `instant`), which endScrolling can then end. The browser's own scroll, which also
 * brings it into view inside a box that scrolls (a carousel's slide). Under the site's header the page's scroll
 * padding is set for the moment of the call, from a sheet of the bridge's that the page's own markup never shows:
 * the browser takes where the scroll ends as it starts.
 */
export function scrollShown(target, show, behavior) {
  if (behavior !== 'instant') smoothUntil = performance.now() + SHOWN_SETTLE_MS;
  const clear = clearTop(target);
  const { start, pad } = placement(target, target.getBoundingClientRect(), show, clear);
  const block = start ? 'start' : 'center';
  if (!clear) {
    target.scrollIntoView({ block, behavior });
    return;
  }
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
export function scrollToDesc(desc, show, waiting = false, moved = false, instant = false) {
  const all = findAll(desc);
  let el = all.find((e) => rectOf(e));
  // Kept in view while the page settles only when it shows now and is scrolled to here: one hidden when asked is not
  // moved to later, and one already in view (a pick on the page) leaves the page to the author.
  const shows = !!el;
  if (!el) {
    if (waiting || !all.length) return false;
    const wrappers = all.filter((e) => getComputedStyle(e).display === 'contents');
    if (wrappers.length) {
      // Still waited for, but the page is brought to where its content goes meanwhile: an empty wrapper picked in
      // Layers, or moved, is marked there (#4515).
      const wrapper = wrappers.find((e) => anchorOf(e));
      const at = wrapper && anchorOf(wrapper);
      if (at && !comfortable({ top: at.y, bottom: at.y + at.height }, clearTop(wrapper)))
        scrollTo({ top: scrollY + at.y + at.height / 2 - innerHeight / 2, behavior: 'instant' });
      return false;
    }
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
  const clear = clearTop(target);
  const fits = comfortable(r, clear);
  // Asked for in so many words (`show`: the command menu, Layers) or just moved, one in view already is still kept
  // there while the page settles: from where it shows now, so the author's own scrolling ends that at once.
  if (shows && (!fits || show || moved)) {
    bridge.shownHold = {
      desc,
      show,
      until: performance.now() + SHOWN_SETTLE_MS,
      still: 0,
      lastY: scrollY,
      at: fits ? r.top + scrollY : null,
      clear
    };
    scheduleRects();
  }
  if (fits) return true;
  // Reduced motion is 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
  scrollShown(target, show, instant || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
  return true;
}
/**
 * Whether `target` shows enough of itself for a change in it to be seen: all of it, or, for one taller than half the
 * room below the site's header, at least half that room. What shows is what the frame shows below that header (only
 * the header itself: the room an element shown under it is given is no part of seeing it), across as well as down,
 * and inside any box of the page that clips it (a carousel's slide scrolled aside shows nothing).
 */
function inSight(target) {
  const r = target.getBoundingClientRect();
  let { top, bottom, left, right } = r;
  for (let a = target.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    const style = getComputedStyle(a);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const b = a.getBoundingClientRect();
    if (style.overflowX !== 'visible') [left, right] = [Math.max(left, b.left), Math.min(right, b.right)];
    if (style.overflowY !== 'visible') [top, bottom] = [Math.max(top, b.top), Math.min(bottom, b.bottom)];
  }
  const covered = heldInFrame(target) ? 0 : coveredTop();
  const seen = Math.min(bottom, innerHeight) - Math.max(top, covered);
  const across = Math.min(right, innerWidth) - Math.max(left, 0);
  return across > 0 && seen >= 0 && seen >= Math.min(r.height, (innerHeight - covered) / 2) - 1;
}
/** Whether the page has moved past the step a request for what an Undo or Redo changed is about (showChange). */
const passed = (change) => !!change && change.rev > 0 && bridge.revision > change.rev;
/** When the author last scrolled or clicked in the page (Date.now()). */
let tookOverAt = 0;
/** smoothUntil as the last reveal of what an Undo or Redo changed set it: the smooth scroll on its way is that one's. */
let revealUntil = 0;
/**
 * Ends a smooth scroll the reveal of the step before started, still on its way: the page may have moved past that step
 * (its hold let go) before this one is asked. One that has come to rest, or that the author has taken over, is over, and
 * a scroll anything else started since (the author's own, the site's) goes on.
 */
export function endRevealing() {
  if (revealUntil && revealUntil === smoothUntil) endScrolling();
  revealUntil = 0;
}
/** Whether the author has scrolled or clicked in the page since `at` (Date.now()), or in the same millisecond. */
export const tookOverSince = (at) => tookOverAt >= at;

/** How long a page loaded again keeps trying to get back to where the author had it (#4511): long enough for its
 *  images and fonts to arrive and its layout to settle. */
export const RESTORE_MS = 2500;
/** How often it tries meanwhile. A timer, not an animation frame: a frame the window does not show draws none. */
const RESTORE_STEP_MS = 40;
/** The scroll back on its way: how far down, for which navigation, until when, and its next try. */
let restore = null;
/**
 * Scrolls a page loaded again back to `y`, where the author had it before (#4511): Try again, the recovery from a load
 * that failed, the preview server started again. Tried again as images arrive and the layout settles, since a page too
 * short for `y` yet goes as far as it can. The author scrolling, clicking or pressing a key that moves the page (also
 * before this was asked, or since `since`, a Date.now() time), anything the editor asks to show, a revealed item
 * scrolled to, or the page moving on ends it where the page is. The editor hears when it is over (`scrollRestored`),
 * with where the page is then.
 */
export function restoreScroll(y, since = performance.timeOrigin) {
  endRestore();
  if (!Number.isFinite(y) || y < 0 || tookOverSince(since)) return void restored();
  // Where the author had the page, also for a page that shows a placement's note now: once the change that fixes it
  // arrives, it goes back there.
  healthy = { y, navigationId: bridge.navigationId, at: here() };
  stopShowing();
  stopKeeping();
  restore = { y, navigationId: bridge.navigationId, until: performance.now() + RESTORE_MS, timer: 0 };
  stepRestore();
}
function stepRestore() {
  const r = restore;
  if (!r) return;
  if (bridge.navigationId !== r.navigationId || bridge.pendingScroll || bridge.shownHold || performance.now() >= r.until)
    return endRestore();
  // 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
  if (Math.abs(scrollY - r.y) > 0.5) window.scrollTo({ top: r.y, behavior: 'instant' });
  r.timer = setTimeout(stepRestore, RESTORE_STEP_MS);
}
/** Ends a scroll back still on its way, where the page is now, and tells the editor. */
export function endRestore() {
  const r = restore;
  if (!r) return;
  restore = null;
  clearTimeout(r.timer);
  restored();
}
/** Tells the editor where the page is once a scroll back is over, and keeps it as the page's working place. */
function restored() {
  noteHealthyScroll();
  send('scrollRestored', { y: scrollY, width: innerWidth, ...(bridge.renderBroken ? { broken: true } : {}) });
}
/** The page's address, its path and query, as the browser has it now. */
const here = () => location.pathname + location.search;
/** Where the page was scrolled while no code placement on it showed its note, for the navigation and address it was on. */
let healthy = null;
/** When the page began showing a placement's note (Date.now()), or 0 while it shows none. */
let brokenAt = 0;
/** The document scrolled: kept as the page's working place, unless a note shows or a scroll back is on its way. */
export function noteHealthyScroll() {
  if (!bridge.renderBroken && !restore) healthy = { y: scrollY, navigationId: bridge.navigationId, at: here() };
}
/**
 * The page moved where the author or the site wanted it (a key with a modifier, Back or Forward, a #section, what the
 * editor shows): a scroll back on its way ends, and while a note shows, the place kept for its going is forgotten. A
 * page that works keeps its place: where it scrolls to next is noted as it scrolls.
 */
export function giveWay() {
  endRestore();
  if (bridge.renderBroken) healthy = null;
}
/** The author set another width: a scroll back gives way, and the place is where the page is at this width, or none
 *  while a note shows (where the page was at the last width is no place at this one). */
export function widthChanged() {
  endRestore();
  if (bridge.renderBroken) healthy = null;
  else noteHealthyScroll();
}
/**
 * Whether a code placement on the page shows its note (#1526), as the page has just been looked at. The page a note
 * shortened, scrolled up as it did, goes back to where it was once the note is gone (the change that fixed it shown),
 * unless the author has scrolled, clicked or pressed a key that moves the page since it showed (#4511).
 */
export function noteRenderBroken(broken) {
  if (broken === bridge.renderBroken) return;
  bridge.renderBroken = broken;
  if (broken) return void (brokenAt = Date.now());
  const since = brokenAt;
  brokenAt = 0;
  const h = healthy;
  if (!h || h.navigationId !== bridge.navigationId || h.at !== here() || Math.abs(scrollY - h.y) <= 0.5 || tookOverSince(since)) return;
  // Something asked for since (an element to show, the selection held at another width, an item revealed) goes first.
  if (bridge.pendingScroll || bridge.shownHold || bridge.keepHold || bridge.revealScroll) return;
  restoreScroll(h.y, since);
}
/**
 * Brings what an Undo or Redo changed into view (#4060): the first of the elements `descs` names that shows decides.
 * In sight already, the author sees the change and the page stays; otherwise it is shown, from its top when it is too
 * tall for the frame, and kept there while the page settles as any element shown is. The selection stays as it is.
 * False while none of them shows and one is not on the page yet (one brought back, still mounting), or while `waiting`
 * for one; those on the page without a box (hidden at this width, in a closed disclosure) have nothing to show.
 */
export function showChange(descs, change, waiting = false) {
  let missing = false;
  for (const desc of descs) {
    const target = shownTarget(desc);
    if (!target) {
      const all = findAll(desc);
      if (!all.length || all.some((e) => getComputedStyle(e).display === 'contents')) missing = true;
      continue;
    }
    if (inSight(target)) return true;
    // Shown in place of anything else asked for: a scroll still waiting for its element would end this one's hold.
    stopShowing();
    stopKeeping();
    const clear = clearTop(target);
    bridge.shownHold = { desc, show: true, until: performance.now() + SHOWN_SETTLE_MS, still: 0, lastY: scrollY, at: null, clear, change };
    scheduleRects();
    // Reduced motion is 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
    scrollShown(target, true, matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
    revealUntil = smoothUntil;
    return true;
  }
  return !waiting && !missing;
}
/** Tried again each time the page changes or is measured, until the element shows or the wait is over. */
export function retryScroll() {
  const p = bridge.pendingScroll;
  if (!p) return;
  if (p.change) return retryChange(p);
  if (performance.now() > p.until || bridge.mode !== 'edit') bridge.pendingScroll = null;
  else if (p.after > bridge.revision) return;
  // An item opened in the inspector, or text being edited, meanwhile: the page shows that instead.
  else if (p.after && (bridge.reveal || bridge.editing)) bridge.pendingScroll = null;
  else if (p.after) {
    // The page has the change: its element is where the change put it (already on the page, for a move).
    bridge.pendingScroll = null;
    if (!scrollToDesc(p.desc, p.show, false, true))
      bridge.pendingScroll = { desc: p.desc, show: p.show, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
  } else if (scrollToDesc(p.desc, p.show, true, false, !!p.instant)) bridge.pendingScroll = null;
}
/**
 * retryScroll for what an Undo or Redo changed (showChange): shown once the page has the step's revision, and never
 * once it has moved past it, where another change (the next Undo, an edit) may have moved or taken it.
 */
function retryChange(p) {
  if (performance.now() > p.until || bridge.mode !== 'edit' || passed(p.change)) bridge.pendingScroll = null;
  else if (p.after > bridge.revision) return;
  // An item opened in the inspector, or text being edited, meanwhile: the page shows that instead.
  else if (bridge.reveal || bridge.editing) bridge.pendingScroll = null;
  else if (p.after) {
    bridge.pendingScroll = null;
    if (!showChange(p.descs, p.change)) bridge.pendingScroll = { ...p, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
  } else if (showChange(p.descs, p.change, true)) bridge.pendingScroll = null;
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
  // The author's own scrolling, or a click in the page: the page stays where the author has it, also for a request the
  // editor made before it and sends after (showChange).
  const tookOver = () => {
    tookOverAt = Date.now();
    revealUntil = 0;
    stopShowing();
    endHiddenWait();
    endRestore();
  };
  for (const type of ['wheel', 'touchstart', 'pointerdown']) window.addEventListener(type, tookOver, { capture: true, passive: true });
  window.addEventListener(
    'keydown',
    (e) => {
      if (!SCROLL_KEYS.has(e.key)) return;
      if (!e.ctrlKey && !e.altKey && !e.metaKey) tookOver();
      // With a modifier the key may be the editor's shortcut, or the page's own move (Ctrl+End): a scroll back gives way
      // either way, and the page stays where it is.
      else giveWay();
    },
    { capture: true, passive: true }
  );
  // Back or Forward within the page, or a jump to a #section: the site puts the page where that entry had it.
  for (const type of ['popstate', 'hashchange']) window.addEventListener(type, giveWay);
}
