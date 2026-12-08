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
 * is never the end of a walk the update makes, and the comment that stands in its place goes with the walk. The
 * exception is an element that may be the end of a block of Svelte's (a list's row, a slot's content, a branch shown
 * by a condition), which Svelte walks and moves whenever the page's state changes it: one the editor says is in a row
 * or a slot's content (`edge`, from the project's tree), or one beside a comment of Svelte's (the anchors and markers
 * it keeps beside a block). Those are hidden in their place instead (DELETE_HIDDEN), so a block never loses its ends,
 * and an element taken out is only ever inside one: its comment goes wherever the page takes that block.
 */
const MARK = 'so-deleted';
/** On a page's own element a deletion hides rather than takes out: one at either end of a block (see above). */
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
/** Where an element of a deletion stands: the comment in its place, or the element itself when hidden in place. */
const placeOf = (p) => p.mark || p.unit;
/** The node beside `n` the other way from it, whitespace aside. */
function beside(n, next) {
  let s = next ? n.nextSibling : n.previousSibling;
  while (s && s.nodeType === Node.TEXT_NODE && !s.data.trim()) s = next ? s.nextSibling : s.previousSibling;
  return s;
}
/** Whether a comment not of this bridge's stands beside `unit`: Svelte's anchor or marker for a block it may end. */
const besideBlock = (unit) => [beside(unit, false), beside(unit, true)].some((s) => s?.nodeType === Node.COMMENT_NODE && s.data !== MARK);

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
  // Only one taken out can be rendered afresh in its place: one hidden there is still the page's own.
  const rendered = (p) => !!p.mark && top.some((u) => u.desc === p.desc && u.items === p.items && u.unit.parentNode === p.mark.parentNode);
  const stale = d.parked.filter(rendered);
  for (const p of stale) drop(p);
  d.parked = d.parked.filter((p) => !stale.includes(p));
  for (const u of top) {
    let mark = null;
    let display = null;
    if (u.desc.edge || besideBlock(u.unit)) {
      // Inline as well: a rule of the page's own marked important outranks the bridge's stylesheet.
      display = [
        u.unit.style?.getPropertyValue('display') ?? '',
        u.unit.style?.getPropertyPriority('display') ?? '',
        HAS.call(u.unit, 'style')
      ];
      SET.call(u.unit, DELETE_HIDDEN, '');
      u.unit.style?.setProperty('display', 'none', 'important');
    } else {
      mark = document.createComment(MARK);
      REPLACE.call(u.unit, mark);
    }
    d.parked.push({ unit: u.unit, mark, desc: u.desc, items: u.items, again, display });
  }
  return true;
}

/** Leave an element of a deletion where the page has it: its comment dropped, or shown again where it was hidden. */
function drop(p) {
  if (p.mark) {
    p.mark.remove();
    return;
  }
  REMOVE.call(p.unit, DELETE_HIDDEN);
  const style = p.unit.style;
  // Its own display given back, unless the page has set one since.
  if (!style || !p.display || style.getPropertyValue('display') !== 'none' || style.getPropertyPriority('display') !== 'important') return;
  if (p.display[0]) style.setProperty('display', p.display[0], p.display[1]);
  else style.removeProperty('display');
  if (!p.display[2] && !GET.call(p.unit, 'style')) REMOVE.call(p.unit, 'style');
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
  crossed(d);
  for (const p of d.parked) {
    // A comment inside an element another deletion took out goes back with it; one the page dropped is not put back.
    // One hidden is shown again wherever it is, to come back with whatever holds it.
    if (p.mark && !p.mark.parentNode) continue;
    if (p.mark && (restore === true || (restore === 'again' && p.again))) p.mark.replaceWith(p.unit);
    else drop(p);
  }
  if (restore)
    for (const el of d.emptied) {
      // Only the frame given here: one the page has given it since is the page's.
      const frameOf = d.empty.find((e) => GET.call(el, 'data-so-ctx') === e.ctx && GET.call(el, 'data-so-node') === e.node);
      if (frameOf && GET.call(el, EMPTY) === frameOf.label) REMOVE.call(el, EMPTY);
    }
  const showed = restore && d.parked.length;
  d.parked = [];
  d.emptied = [];
  scheduleRects();
  // What came back may hold an element another deletion still takes off (shown again by an attribute, which the
  // page's observer does not watch): brought up to date before the page is painted.
  if (showed && shown.size) queueMicrotask(reconcileDeletes);
}

/**
 * The page has navigated since the deletion was shown. An element taken out is never the end of a block (see above),
 * so its comment leaves the page with whatever block the navigation takes down, and one still on the page marks a place
 * the page still has: kept, to be put back if it comes to that. What the navigation took down is dropped. The deletion
 * carries on with the page now shown.
 */
function crossed(d) {
  if (d.navigationId === bridge.navigationId) return;
  d.parked = d.parked.filter((p) => kept(placeOf(p)));
  d.navigationId = bridge.navigationId;
  d.tries = 0;
}

/** Whether `n` is on the page, or inside an element a deletion took out (which keeps it, to go back with it). */
function kept(n) {
  if (n.isConnected) return true;
  const top = n.getRootNode();
  for (const d of shown.values()) if (d.parked.some((p) => p.mark && p.unit === top && kept(p.mark))) return true;
  return false;
}

/** Take every deletion off the page, putting back what it took out (Preview, a build error). */
export function endDeletes() {
  for (const d of [...shown.values()]) end(d, true);
}

/**
 * Bring the deletions up to date with the page: run whenever the page changes (page-watch's observer), before it is
 * painted, or goes to another page (reporting.js). An element the page renders again before its save arrives (an
 * earlier change re-rendering its part of the page) is taken out again, so it never shows back; a page that keeps
 * rendering it past TRIES is left showing it. A navigation keeps what the page still has (crossed), and the deletion
 * goes on with the page now shown: an element of it the page shows there is taken off too (the same header).
 */
export function reconcileDeletes() {
  for (const d of [...shown.values()]) {
    crossed(d);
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
  v && typeof v === 'object' && typeof v.ctx === 'string' && typeof v.node === 'string'
    ? { ctx: v.ctx, node: v.node, edge: v.edge === true }
    : null;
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
    if (d) end(d, true);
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
  // Kept even when the page shows none of them now (every copy inside another deletion's elements): they are taken off
  // as soon as the page shows them, until the save answers.
  park(made);
  shown.set(id, made);
  frame(made);
  made.timer = setTimeout(() => end(made, true), DELETE_SHOW_MS);
  scheduleRects();
}
