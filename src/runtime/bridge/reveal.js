// ---------------------------------------------------------------------------
// The list item open in the editor's inspector, revealed while it is edited
// ---------------------------------------------------------------------------

import { bridge, MAX_TEXT_CHARS } from './state.js';
import { cssEscape, findAll, rectOf } from './dom.js';
import { isSeparator, scheduleRects } from './rects.js';
import { clearTop, comfortable, endRestore, scrollShown } from './scroll-to.js';
import { lookAgain } from './hidden-reveal.js';

let revealKey = '';
/**
 * The list that scrolls sideways (a carousel's) the item was last brought into, and where the item sits in it: { list,
 * at }. A list rendered afresh (an update arrived) starts at its beginning again, and an item moved inside it
 * (reordered) is somewhere else, so either way the item is brought in again; the author scrolling the same list
 * changes neither, so where they put it stays.
 */
let revealSide = null;
/** Disclosures opened for the item. Only these are closed again; one the page or the author opened stays open. */
export const revealOpened = new Set();
/** Typed text arrived: a disclosure the author closed over it opens again, so what is typed can be seen. */
let revealTyped = false;
/**
 * Category filters asked to show every item again for the item revealed, since it was found hidden by one: counted, so
 * a filter that keeps hiding it (nothing in the page takes the request) is asked a few times, not every frame.
 */
let revealUnfiltered = 0;
/** Elements showing typed text in place of their own text node: el -> { ours, theirs, released } */
export const drafts = new Map();
/** Typed text no longer wanted goes once the page shows the saved text, or after this long at most (a refused save). */
const DRAFT_SETTLE_MS = 4000;
let draftTimer = 0;

function validReveal(t) {
  const str = (v) => typeof v === 'string' && v.length <= 2000;
  const strs = (v, max = 50) => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(str);
  const depths = (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out = new Map(Object.entries(v));
    return out.size > 0 && out.size <= 2000 && [...out.values()].every((n) => Number.isInteger(n) && n >= 0 && n <= 50) ? out : null;
  };
  const within = t && typeof t === 'object' ? depths(t.within) : null;
  if (!within || !str(t.ctx) || !str(t.list) || !t.items || !str(t.items) || !strs(t.nodes)) return null;
  const text =
    t.text && strs(t.text.nodes) && typeof t.text.value === 'string' && t.text.value.length <= MAX_TEXT_CHARS
      ? { nodes: t.text.nodes, value: t.text.value }
      : null;
  return { ctx: t.ctx, list: t.list, items: t.items, nodes: t.nodes, within, text, restore: strs(t.restore) ? t.restore : [] };
}
export function setReveal(target) {
  const before = bridge.reveal;
  bridge.reveal = validReveal(target);
  // The same item while its placement, list and id are: a change to the design only changes how it is found.
  const key = bridge.reveal ? JSON.stringify([bridge.reveal.ctx, bridge.reveal.list, bridge.reveal.items]) : '';
  if (key !== revealKey) {
    revealKey = key;
    bridge.revealScroll = !!bridge.reveal;
    revealSide = null;
    bridge.revealDeclined = new Set();
    revealUnfiltered = 0;
  } else if (bridge.reveal && bridge.reveal.text && !(before && before.text && before.text.value === bridge.reveal.text.value))
    revealTyped = true;
  reconcileReveal();
  scheduleRects();
}
export function setTyped(t) {
  const str = (v) => typeof v === 'string' && v.length <= 2000;
  const value = t && typeof t.value === 'string' && t.value.length <= MAX_TEXT_CHARS ? t.value : null;
  bridge.typed =
    t && str(t.ctx) && str(t.node) && str(t.bind) && t.bind
      ? { ctx: t.ctx, node: t.node, items: str(t.items) ? t.items : '', bind: t.bind, value, restore: !!t.restore }
      : null;
  reconcileReveal();
  // Typing that has ended is dealt with: nothing more is looked for, and what is still shown settles by itself.
  if (bridge.typed && bridge.typed.value === null) bridge.typed = null;
  scheduleRects();
}
/** Where a disclosure is on the page: its placement, node and item, or the element itself when it has none. */
export function occurrence(d) {
  return d.hasAttribute('data-so-node')
    ? [d.getAttribute('data-so-ctx'), d.getAttribute('data-so-node'), d.getAttribute('data-so-items') || ''].join('\n')
    : d;
}
/** Every disclosure an element sits in, its own included. */
function disclosuresOf(el) {
  const out = [];
  for (let d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) out.push(d);
  return out;
}
/**
 * The item's elements in the placement asked for: those of the list's own nodes whose item ids put the item's id at
 * the depth of that node's repeat. At the top of the design an element's item ids are the item's id exactly; in a list
 * repeated inside another list's rows they are the outer rows' ids, then the item's, and the item shows in each row.
 */
function itemElements() {
  if (!bridge.reveal || bridge.mode !== 'edit') return [];
  const { items, within } = bridge.reveal;
  return [...document.querySelectorAll(`[data-so-ctx="${cssEscape(bridge.reveal.ctx)}"][data-so-items]`)].filter((el) => {
    const depth = within.get(el.getAttribute('data-so-node'));
    if (depth === undefined) return false;
    const path = el.getAttribute('data-so-items') || '';
    if (depth === 0) return path === items;
    const parts = path.split(',');
    return parts.length === depth + 1 && parts[depth] === items;
  });
}
const ofNodes = (els, nodes) => els.filter((el) => nodes.includes(el.getAttribute('data-so-node')));
/** The item's outermost elements: what its repeat renders for it. */
export function revealRoots() {
  return bridge.reveal ? ofNodes(itemElements(), bridge.reveal.nodes) : [];
}
/** Brings the page in line with the item asked for. Safe to repeat: it runs again after every re-render. */
export function reconcileReveal() {
  bridge.revealDirty = false;
  const els = itemElements();
  const roots = bridge.reveal ? ofNodes(els, bridge.reveal.nodes) : [];
  const textEls = bridge.reveal && bridge.reveal.text ? ofNodes(els, bridge.reveal.text.nodes) : [];
  if (revealTyped) {
    revealTyped = false;
    for (const el of textEls) for (const d of disclosuresOf(el)) bridge.revealDeclined.delete(occurrence(d));
  }
  // Every disclosure the item's content sits in, whatever the design wraps it in.
  const need = new Set();
  for (const el of els) for (const d of disclosuresOf(el)) if (!bridge.revealDeclined.has(occurrence(d))) need.add(d);
  for (const d of revealOpened) {
    if (need.has(d)) continue;
    revealOpened.delete(d);
    // A detached one too: it may be put back.
    d.open = false;
    // The element the editor last asked to show may be in it: shown there for the moment instead (#4516).
    lookAgain(d);
  }
  for (const d of need) {
    if (d.open) continue;
    d.open = true;
    revealOpened.add(d);
  }
  const typedEls = bridge.typed && bridge.mode === 'edit' ? findAll(bridge.typed) : [];
  const shown = new Map();
  if (bridge.reveal && bridge.reveal.text) for (const el of textEls) shown.set(el, bridge.reveal.text.value);
  if (bridge.typed && bridge.typed.value !== null) for (const el of typedEls) shown.set(el, bridge.typed.value);
  showDrafts(shown, [
    ...(bridge.reveal ? ofNodes(els, bridge.reveal.restore) : []),
    ...(bridge.typed && bridge.typed.restore ? typedEls : [])
  ]);
  unfilter(roots);
  placeReveal(roots);
}
/**
 * An item a list's category filter hides (a visitor's choice made in Preview) is shown again: the filter of its own
 * list, the row of pills just above the element holding the item, is asked to show every item, as its All button
 * would. The page re-renders after this, so the item is looked for again before the next frame is drawn.
 */
function unfilter(roots) {
  const bars = new Set();
  for (const el of roots) {
    if (!el.classList.contains('so-filter-off')) continue;
    const bar = el.parentElement && el.parentElement.previousElementSibling;
    if (bar && bar.hasAttribute('data-so-filter')) bars.add(bar);
  }
  // Nothing hidden: the next time a filter hides the item it is asked afresh.
  if (!bars.size) {
    revealUnfiltered = 0;
    return;
  }
  if (revealUnfiltered >= 3) return;
  revealUnfiltered++;
  for (const bar of bars) bar.dispatchEvent(new CustomEvent('sofilterreset'));
  bridge.revealDirty = true;
  scheduleRects();
}
/**
 * Where the item is: scrolled to while that is still to be done, and brought back into its sideways list when that
 * list was rendered afresh, the item moved inside it, or the list only now scrolls (shown at last). Only geometry,
 * so it can run whenever the page changes size without touching its disclosures or typed text.
 */
export function placeReveal(roots = revealRoots()) {
  bridge.revealPlace = false;
  if (bridge.revealScroll) {
    const el = roots.find((r) => !isSeparator(r) && rectOf(r));
    if (el) {
      // Scrolling never moves focus: the author keeps typing in the inspector.
      // 'instant', not 'auto': a site's own smooth scrolling would otherwise animate it.
      const instant = bridge.revealScroll === 'resize' || matchMedia('(prefers-reduced-motion: reduce)').matches;
      bridge.revealScroll = false;
      // The text being edited in it is already shown (showEdited): centring the item could put that under the header.
      const edited = !!bridge.editing && roots.some((r) => r.contains(bridge.editing.el) || bridge.editing.el.contains(r));
      // An item in a list that scrolls sideways (a carousel's slide) is brought in there, at once, so another item
      // opened next is measured where it really is; the page then scrolls to the list, which leaves the list as it is.
      const side = sideScroller(el);
      if (side) bringInside(side, el);
      revealSide = side ? { list: side, at: offsetAlong(side, el) } : null;
      const target = side || el;
      // Shown as one asked for from Layers is: one taller than the frame from its top, and clear of the site's header.
      // The item shown has the last word over a scroll back to where the page was (#4511).
      if (!edited && !comfortable(target.getBoundingClientRect(), clearTop(target))) {
        endRestore();
        scrollShown(target, true, instant ? 'instant' : 'smooth');
      }
    }
  } else if (bridge.reveal) {
    const el = roots.find((r) => !isSeparator(r) && rectOf(r));
    const side = el ? sideScroller(el) : null;
    if (side) {
      const at = offsetAlong(side, el);
      if (!revealSide || revealSide.list !== side || Math.abs(revealSide.at - at) > 1) {
        bringInside(side, el);
        revealSide = { list: side, at: offsetAlong(side, el) };
      }
    }
  }
}
/**
 * The nearest box around an element that scrolls sideways only, such as a carousel's list, or null. A box that also
 * scrolls up and down is left to the item's own reveal, which scrolls it both ways.
 */
function sideScroller(el) {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const s = getComputedStyle(p);
    if ((s.overflowX !== 'auto' && s.overflowX !== 'scroll') || p.scrollWidth <= p.clientWidth + 1) continue;
    return (s.overflowY === 'auto' || s.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 1 ? null : p;
  }
  return null;
}
/**
 * How much larger a box is drawn than it is laid out (a scale on it or around it), as scrolling measures it. Within
 * a percent of 1 it is 1: a laid-out width is rounded to a whole pixel, which is not a scale.
 */
function drawnScale(box) {
  const k = box.offsetWidth ? box.getBoundingClientRect().width / box.offsetWidth : 1;
  return k > 0 && Math.abs(k - 1) >= 0.01 ? k : 1;
}
/** Where `el` sits along `list`, however far the list is scrolled, in the list's own units. */
function offsetAlong(list, el) {
  return (el.getBoundingClientRect().left - list.getBoundingClientRect().left) / drawnScale(list) + list.scrollLeft;
}
/**
 * Scrolls `list` sideways, at once and nothing else, by as little as shows all of `el`: its nearer edge to the
 * list's edge, which in a carousel is where it stops. One wider than the list shows from its start.
 */
function bringInside(list, el) {
  const dx = clipped(list, el, false);
  if (!dx) return;
  list.scrollBy({ left: dx, behavior: 'instant' });
  // A list that stops at each item can stop short of that edge, leaving part of it out: then its start, a stop.
  const again = clipped(list, el, true);
  if (again) list.scrollBy({ left: again, behavior: 'instant' });
}
/**
 * How far `list` must scroll, in its own units, to show all of `el`: to its nearer edge, or its start when `toStart`
 * (or when it is wider than the list). 0 when all of it shows.
 */
function clipped(list, el, toStart) {
  const k = drawnScale(list);
  const l = list.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const left = l.left + list.clientLeft * k;
  const right = left + list.clientWidth * k;
  if (r.left >= left - 1 && r.right <= right + 1) return 0;
  const start = getComputedStyle(list).direction === 'rtl' ? r.right - right : r.left - left;
  if (toStart || r.width > right - left + 1) return start / k;
  return (r.left < left - 1 ? r.left - left : r.right - right) / k;
}
/**
 * Typed text (`want`: plain text element -> what is typed for it), shown there in a text node of the bridge's own.
 * The page's node is kept aside, not changed, so an update the page makes to it meanwhile is what shows once the
 * typed text goes: at once in the `restoreNow` elements (typing there was cancelled) and in Preview, otherwise once
 * the save has arrived.
 */
function showDrafts(want, restoreNow) {
  const now = new Set(restoreNow);
  for (const [el, d] of drafts) {
    // The page replaced the text itself: nothing of the bridge's is left there.
    if (d.ours.parentNode !== el) drafts.delete(el);
    else if (!el.isConnected || bridge.mode !== 'edit' || (now.has(el) && !want.has(el))) restoreDraft(el);
    else if (!want.has(el) && !d.released) {
      d.released = Date.now();
      scheduleSettle();
    }
  }
  for (const [el, value] of want) {
    // The text being edited on the page itself is the inline edit's.
    if (bridge.editing && bridge.editing.el === el) continue;
    let d = drafts.get(el);
    if (!d) {
      // Svelte's anchors stay where they are: a `<svelte:element>` has a comment after its text when the server
      // rendered it, and an empty text node when the browser did.
      const [text, ...rest] = [...el.childNodes].filter((n) => n.nodeType !== Node.COMMENT_NODE);
      if ((text && text.nodeType !== Node.TEXT_NODE) || rest.some((n) => n.nodeType !== Node.TEXT_NODE || n.nodeValue)) continue;
      d = { ours: document.createTextNode(value), theirs: text || null, released: 0 };
      drafts.set(el, d);
      if (d.theirs) el.replaceChild(d.ours, d.theirs);
      else el.appendChild(d.ours);
    }
    d.released = 0;
    if (d.ours.nodeValue !== value) d.ours.nodeValue = value;
  }
}
/** Puts the page's own text node back. */
export function restoreDraft(el) {
  const d = drafts.get(el);
  if (!d) return;
  drafts.delete(el);
  if (d.ours.parentNode !== el) return;
  // The page's own node goes back only while the page has written nothing else there: content it rendered afresh in
  // the meantime (a snippet that changes form, as a clock range set apart does) is what it shows now.
  if (d.theirs && !freshContent(el, d).length) el.replaceChild(d.theirs, d.ours);
  else el.removeChild(d.ours);
}
/** What the page has put in an element showing typed text, beside it: its anchors and blank text aside. */
function freshContent(el, d) {
  return [...el.childNodes].filter(
    (n) => n !== d.ours && n.nodeType !== Node.COMMENT_NODE && (n.nodeType !== Node.TEXT_NODE || /\S/.test(n.nodeValue))
  );
}
/** The page's own text for an element showing typed text. */
function pageText(el, d) {
  const fresh = freshContent(el, d);
  return d.theirs && !fresh.length ? d.theirs.nodeValue : fresh.map((n) => n.textContent).join('');
}
/**
 * Typed text no longer wanted goes once the page's own text says the same (the save arrived), so the old text never
 * flashes back in between; or after DRAFT_SETTLE_MS when it never does.
 */
export function settleDrafts() {
  clearTimeout(draftTimer);
  draftTimer = 0;
  let waiting = false;
  for (const [el, d] of drafts) {
    if (!d.released) continue;
    if (pageText(el, d) === d.ours.nodeValue || Date.now() - d.released >= DRAFT_SETTLE_MS) restoreDraft(el);
    else waiting = true;
  }
  if (waiting) scheduleSettle();
}
function scheduleSettle() {
  if (!draftTimer) draftTimer = setTimeout(settleDrafts, 150);
}
