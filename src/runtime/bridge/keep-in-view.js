// ---------------------------------------------------------------------------
// The selection kept in view when the page changes width
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { descOf, findAll, innermost, rectOf, sameDesc } from './dom.js';
import { scheduleRects } from './rects.js';

/**
 * Where the selection showed at the last measurement: which of its elements (`el`, and its item ids and place among the
 * elements with those ids, to find it again once the page renders it afresh), the point of it to keep (its top, or for
 * one whose top is scrolled away, the middle of what showed of it, through the editor's element there when there is
 * one) and how far down the frame that point was, as a share of its height. Null when none of it showed.
 */
let keepSample = null;
/** How long after the last change of width the page may still move it (a re-render, an image) and have it put back. */
const KEEP_MS = 250;

const itemsOf = (el) => el.getAttribute('data-so-items') || '';
export function sampleSelection(els, boxes) {
  // Laid out at a new width the resize event has not announced yet: what showed at the old width is still the one to keep.
  if (innerWidth !== bridge.lastWidth) return;
  keepSample = null;
  if (!bridge.selected || bridge.mode !== 'edit') return;
  const w = innerWidth;
  const h = innerHeight;
  const index = boxes.findIndex((b) => b && b.y < h && b.y + b.height > 0 && b.x < w && b.x + b.width > 0);
  if (index < 0) return;
  const el = els[index];
  const b = boxes[index];
  const items = itemsOf(el);
  const nth = els.slice(0, index).filter((e) => itemsOf(e) === items).length;
  const base = { desc: bridge.selected, width: w, el, items, nth };
  if (b.y >= 0) {
    keepSample = { ...base, at: b.y / h, depth: 0, landmark: null };
    return;
  }
  const y = (Math.max(0, b.y) + Math.min(h, b.y + b.height)) / 2;
  const x = (Math.max(0, b.x) + Math.min(w, b.x + b.width)) / 2;
  const hit = innermost(document.elementFromPoint(x, y));
  const hb = hit && hit !== el && el.contains(hit) ? rectOf(hit) : null;
  const landmark =
    hb && hb.height > 0 && hb.y <= y && y <= hb.y + hb.height && hb.x <= x && x <= hb.x + hb.width
      ? { el: hit, desc: descOf(hit), depth: (y - hb.y) / hb.height }
      : null;
  keepSample = { ...base, at: y / h, depth: (y - b.y) / b.height, landmark };
}
/** The page changed width (`widthChanged`, from `before`) or only height: hold the point the selection showed at the last width. */
export function holdSelection(widthChanged, before) {
  if (!widthChanged) {
    bridge.keepHold = null;
    return;
  }
  const now = performance.now();
  // Still settling from the last width (a drag through many): the same point is kept. What the browser does to the
  // scroll position for the new width (keeping its own place) is not the author scrolling.
  if (bridge.keepHold && now <= bridge.keepHold.until) Object.assign(bridge.keepHold, { until: now + KEEP_MS, last: null });
  else if (keepSample && keepSample.width === before && sameDesc(keepSample.desc, bridge.selected))
    bridge.keepHold = { ...keepSample, until: now + KEEP_MS, last: null };
  else bridge.keepHold = null;
}
/** The selection's element the hold is about: the same one while it is on the page, else the one rendered in its place. */
function heldElement(k) {
  if (k.el.isConnected && findAll(bridge.selected).includes(k.el)) return k.el;
  return findAll(bridge.selected).filter((e) => itemsOf(e) === k.items)[k.nth] || null;
}
/** Where the held point is in the frame now (`y`) and through what (`via`: its landmark or the element), or null. */
function heldPoint(k, el) {
  if (k.landmark) {
    const l = k.landmark;
    const mark = l.el.isConnected && el.contains(l.el) ? l.el : findAll(l.desc).find((m) => el.contains(m));
    const mb = mark && rectOf(mark);
    if (mb) return { y: mb.y + l.depth * mb.height, via: 'landmark' };
  }
  const b = rectOf(el);
  return b ? { y: b.y + k.depth * b.height, via: 'element' } : null;
}
/** Puts the held point back where it showed, before the outlines are measured. */
export function keepInView() {
  const k = bridge.keepHold;
  if (!k) return;
  // The list item open in the inspector is brought into view by its own reveal, and an element the editor just asked
  // to show by that scroll's own hold (what showed before it was asked for is not the point to keep).
  if (
    performance.now() > k.until ||
    bridge.mode !== 'edit' ||
    bridge.editing ||
    bridge.reveal ||
    bridge.shownHold ||
    !sameDesc(k.desc, bridge.selected)
  ) {
    bridge.keepHold = null;
    return;
  }
  const el = heldElement(k);
  const p = el && heldPoint(k, el);
  if (!p) return;
  const y = p.y;
  // Since the last pass the page was scrolled and nothing else moved (a scrollbar dragged, the site's own code): that
  // has the last word. A scroll that came with a change of layout (the browser keeping its place), or that only took
  // the page back up to its new end (content below it gone for a moment), is corrected.
  const scrolled = k.last && k.last.via === p.via ? scrollY - k.last.scrollY : 0;
  const root = document.scrollingElement || document.documentElement;
  const end = root.scrollHeight - root.clientHeight;
  if (Math.abs(scrolled) > 1 && Math.abs(y - (k.last.y - scrolled)) <= 1 && !(scrolled < 0 && scrollY >= end - 1)) {
    bridge.keepHold = null;
    return;
  }
  const delta = y - k.at * innerHeight;
  let now = p;
  if (Math.abs(delta) > 1) {
    const from = scrollY;
    // 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
    window.scrollBy({ top: delta, behavior: 'instant' });
    const moved = scrollY - from;
    const after = heldPoint(k, el);
    // A point that does not move with the page (something sticky or fixed) cannot be put back: it is left alone. One
    // the page could not scroll far enough for (its end) is tried again as the page settles.
    if (!after || (Math.abs(moved) > 1 && Math.abs(after.y - (y - moved)) > Math.abs(moved) / 2)) {
      bridge.keepHold = null;
      return;
    }
    now = after;
  }
  k.last = { scrollY, y: now.y, via: now.via };
}
/** Another page or a scroll the editor asked for: what showed before is no longer there to keep. */
export function stopKeeping() {
  bridge.keepHold = null;
  keepSample = null;
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installKeepInView() {
  // The author's own scrolling (or a click, a key) just after a change of width is never undone. A wheel or a touch also
  // means what showed before may be gone by the next change of width: it is measured afresh. A click or a key alone (a
  // shortcut to the command menu, then a width from it) leaves what shows as it is.
  for (const type of ['wheel', 'touchstart']) {
    window.addEventListener(
      type,
      () => {
        stopKeeping();
        // A reveal still waiting for its item to show (its list hidden) no longer scrolls the page to it: the author has
        // gone elsewhere. The item is still brought into its sideways list once that shows.
        if (bridge.revealScroll) bridge.revealScroll = false;
        if (bridge.selected) scheduleRects();
      },
      { capture: true, passive: true }
    );
  }
  for (const type of ['pointerdown', 'keydown'])
    window.addEventListener(type, () => (bridge.keepHold = null), { capture: true, passive: true });
}
