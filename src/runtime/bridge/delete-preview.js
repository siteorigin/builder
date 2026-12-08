// ---------------------------------------------------------------------------
// An element deleted on the canvas, taken off the page before the page renders the saved change (#4506)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { cssEscape } from './dom.js';
import { scheduleRects } from './rects.js';
import { endMove, MOVE_COPY, outer } from './move-preview.js';
import { STAND_IN } from './stand-ins.js';

/**
 * The page's own elements are taken out, not hidden: a hidden one would still count for the rules that look at an
 * element's place among its siblings (`:last-child`, `:nth-child`, `+`, `~`, `:only-child`), so the spacing trimmed off
 * the last item of a list, or a divider drawn between two, would show as before until the page renders the change.
 * Each is replaced by a comment of the bridge's own, which keeps its place: put back where it was when the save is
 * refused or never arrives, and dropped once the page shows the change. Svelte still holds the element taken out, and
 * tears its blocks down by walking from their first node to their last; the preview's every hot-updated file starts
 * and ends on nodes of its own, or is one element alone (hotBoundary in generator/markup.ts), so an element taken out
 * is never the end of a walk the update makes, and the comment that stands in its place goes with the walk. A list's
 * rows are the exception: each row is a block of its own, started and ended by its first and last elements, which
 * Svelte walks and places others before whenever the list changes. An element that stands at a row's top level is
 * hidden in its place instead (DELETE_HIDDEN), so a row is never left without its ends.
 */
const MARK = 'so-deleted';
/** On a page's own element a deletion hides rather than takes out: one at the top level of a list's row. */
export const DELETE_HIDDEN = 'data-so-delete-hidden';
/** How long a deletion shows at most, the page not showing its save (a save that never answers). */
export const DELETE_SHOW_MS = 15000;
/** How many times the page may render a deleted element again (another change arriving first) before it is left. */
const TRIES = 20;
/** The most elements, and emptied containers, one deletion names. */
const MAX_DESCS = 200;
const EMPTY = 'data-so-empty-layout';
/** Through the prototype: a form's control named "closest", "remove" or "replaceWith" would hide the form's own. */
const CLOSEST = Element.prototype.closest;
const MATCHES = Element.prototype.matches;
const QUERY = Element.prototype.querySelector;
const REPLACE = Element.prototype.replaceWith;
const GET = Element.prototype.getAttribute;
const SET = Element.prototype.setAttribute;
const REMOVE = Element.prototype.removeAttribute;
const HAS = Element.prototype.hasAttribute;
const CONTAINS = Node.prototype.contains;

/**
 * The deletions being shown, by id: { id, navigationId, descs, empty, parked, emptied, until, tries, timer }. `descs` are
 * the elements deleted (every row and layout the page shows each in), `empty` the containers left with nothing in them
 * ({ ctx, node, label }), `parked` what was taken out: the element (with any link an action wraps it in), the comment
 * in its place (null for one hidden in place), and the descriptor and row it was found by. `emptied` are the containers given an empty frame meanwhile.
 */
const shown = new Map();

const sel = (d) => `[data-so-ctx="${cssEscape(d.ctx)}"][data-so-node="${cssEscape(d.node)}"]`;
/** The page's own elements for a descriptor, in every row: never a stand-in or a move's copy, which are the bridge's. */
const ownEls = (d) =>
  [...document.querySelectorAll(sel(d))].filter((el) => !CLOSEST.call(el, `[${STAND_IN}], [${MOVE_COPY}], [${DELETE_HIDDEN}]`));
const itemsOf = (el) => GET.call(el, 'data-so-items') || '';
/**
 * Whether `unit`, of the row `items`, stands at the top level of its row: none of the elements around it the page
 * addresses is of the same row. Unsure (an unaddressed wrapper of the row's around it), it is taken as standing there.
 */
function rowTop(unit, items) {
  if (!items) return false;
  const holder = unit.parentElement && CLOSEST.call(unit.parentElement, '[data-so-node]');
  return !holder || itemsOf(holder) !== items;
}
/** Where an element of a deletion stands: the comment in its place, or the element itself when hidden in place. */
const placeOf = (p) => p.mark || p.unit;

/**
 * Take out what the page shows of each deleted element, now: the outermost of them only (one inside another goes with
 * it). One the page shows again for a row it took out before, in the same place, has been rendered afresh (another
 * change reached the page first): the earlier is the page's no more, and only the new one is put back if it comes to
 * that. One that shows in another place (a second layout of the same slot, mounting) is another, and both are kept.
 */
function park(d, again = false) {
  const units = [];
  for (const desc of d.descs)
    for (const el of ownEls(desc)) {
      const unit = outer(el);
      if (!units.some((u) => u.unit === unit)) units.push({ unit, desc, items: itemsOf(el) });
    }
  const top = units.filter((u) => !units.some((o) => o !== u && CONTAINS.call(o.unit, u.unit)));
  if (!top.length) return false;
  const rendered = (p) => top.some((u) => u.desc === p.desc && u.items === p.items && u.unit.parentNode === placeOf(p).parentNode);
  const stale = d.parked.filter(rendered);
  for (const p of stale) drop(p);
  d.parked = d.parked.filter((p) => !stale.includes(p));
  for (const u of top) {
    let mark = null;
    if (rowTop(u.unit, u.items)) SET.call(u.unit, DELETE_HIDDEN, '');
    else {
      mark = document.createComment(MARK);
      REPLACE.call(u.unit, mark);
    }
    d.parked.push({ unit: u.unit, mark, desc: u.desc, items: u.items, again });
  }
  return true;
}

/** Leave an element of a deletion where the page has it: its comment dropped, or shown again where it was hidden. */
function drop(p) {
  if (p.mark) p.mark.remove();
  else REMOVE.call(p.unit, DELETE_HIDDEN);
}

/** Frame each container the deletion leaves empty, as the page will once it renders the change (see emptyFrameAttr). */
function frame(d) {
  for (const e of d.empty)
    for (const el of ownEls(e)) {
      if (HAS.call(el, EMPTY)) continue;
      SET.call(el, EMPTY, e.label);
      d.emptied.push(el);
    }
}

/**
 * Take the deletion off the page. `restore`: put back every element taken out where its comment stands (the save was
 * refused, never arrived, or the page left Edit), else only drop the comments (the page shows the change, or another
 * page is shown, whose elements are none of these); `'again'`: put back only those the page rendered after the deletion
 * was shown, dropping the rest. Short of the page showing the change, the empty frames given meanwhile come off.
 */
function end(d, restore) {
  if (shown.get(d.id) !== d) return;
  shown.delete(d.id);
  clearTimeout(d.timer);
  for (const p of d.parked) {
    if (!placeOf(p).parentNode) continue;
    if (p.mark && (restore === true || (restore === 'again' && p.again))) p.mark.replaceWith(p.unit);
    else drop(p);
  }
  if (restore)
    for (const el of d.emptied) {
      // Only the frame given here: one the page has given it since is the page's.
      const frameOf = d.empty.find((e) => GET.call(el, 'data-so-ctx') === e.ctx && GET.call(el, 'data-so-node') === e.node);
      if (frameOf && GET.call(el, EMPTY) === frameOf.label) REMOVE.call(el, EMPTY);
    }
  d.parked = [];
  d.emptied = [];
  scheduleRects();
}

/** Take every deletion off the page, putting back what it took out (Preview, a build error). */
export function endDeletes() {
  for (const d of [...shown.values()]) end(d, d.navigationId === bridge.navigationId);
}

/**
 * Bring the deletions up to date with the page: run whenever the page changes (page-watch's observer), before it is
 * painted, or goes to another page (reporting.js). An element the page renders again before its save arrives (an
 * earlier change re-rendering its part of the page) is taken out again, so it never shows back; a page that keeps
 * rendering it past TRIES is left showing it. Another page arriving ends the deletion: its comments are dropped, and
 * nothing is put back on a page it was not taken from: whatever the navigation tore down of it is none of the page's.
 */
export function reconcileDeletes() {
  for (const d of [...shown.values()]) {
    if (d.navigationId !== bridge.navigationId) {
      end(d, false);
      continue;
    }
    if (bridge.mode !== 'edit') {
      end(d, true);
      continue;
    }
    if (!d.descs.some((desc) => ownEls(desc).length)) {
      frame(d);
      continue;
    }
    if (++d.tries > TRIES) {
      end(d, false);
      continue;
    }
    park(d, true);
    frame(d);
    scheduleRects();
  }
}

/**
 * The page has a new revision (or the editor has said which revision is the deletion's): once the page shows the
 * deletion's own, the page has rendered the change itself, and the deletion is over. A later one (an Undo, which has
 * the last word) may have reached the page in the same update: what the page rendered of the element since it was
 * taken out is that revision's own, and goes back where the page put it, while the element first taken out stays out.
 */
export function settleDeletes() {
  if (!shown.size) return;
  reconcileDeletes();
  for (const d of [...shown.values()]) {
    if (d.until === null || bridge.revision < d.until) continue;
    end(d, bridge.revision > d.until ? 'again' : false);
  }
}

const descOf = (v) =>
  v && typeof v === 'object' && typeof v.ctx === 'string' && typeof v.node === 'string' ? { ctx: v.ctx, node: v.node } : null;
const emptyOf = (v) => {
  const d = descOf(v);
  return d && typeof v.label === 'string' ? { ...d, label: v.label.slice(0, 200) } : null;
};

/**
 * The editor's word on a deletion: take its elements off the page this frame shows (`descs`, with `empty` the
 * containers it leaves with nothing in them), hand it to its save (`handoff`: the revision the save made), or put
 * them back (`clear`: the save was refused or failed).
 */
export function deletePreviewMessage(p, current) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '').slice(0, 64);
  if (!id) return;
  const d = shown.get(id);
  if (p.clear) {
    if (d) end(d, d.navigationId === bridge.navigationId);
    return;
  }
  if (p.handoff !== undefined) {
    if (!d || d.until !== null || !Number.isSafeInteger(p.handoff)) return;
    d.until = p.handoff;
    settleDeletes();
    return;
  }
  if (d) end(d, true);
  const descs = Array.isArray(p.descs) ? p.descs.slice(0, MAX_DESCS).map(descOf) : [];
  const empty = Array.isArray(p.empty) ? p.empty.slice(0, MAX_DESCS).map(emptyOf) : [];
  if (!current || bridge.mode !== 'edit' || !descs.length || descs.some((x) => !x) || empty.some((x) => !x)) return;
  // A move still showing one of them, or showing something in one of them, gives way first: the page's own elements
  // are where the page has them before any is taken out.
  if (bridge.moving) {
    const copies = [...document.querySelectorAll(`[${MOVE_COPY}]`)];
    if (
      descs.some((x) =>
        copies.some((c) => MATCHES.call(c, sel(x)) || QUERY.call(c, sel(x)) || ownEls(x).some((el) => CONTAINS.call(el, c)))
      )
    )
      endMove();
  }
  const made = {
    id,
    navigationId: bridge.navigationId,
    descs,
    empty,
    parked: [],
    emptied: [],
    until: null,
    tries: 0,
    timer: 0
  };
  if (!park(made)) return;
  shown.set(id, made);
  frame(made);
  made.timer = setTimeout(() => end(made, made.navigationId === bridge.navigationId), DELETE_SHOW_MS);
  scheduleRects();
}
