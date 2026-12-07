// ---------------------------------------------------------------------------
// A move dropped on the canvas, shown in its new place before the page renders the saved change (#4507)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { cssEscape } from './dom.js';
import { scheduleRects } from './rects.js';

/**
 * The copy of the moved element shown where it lands. The page's own element is never moved: Svelte takes its blocks
 * apart by walking from their first node to their last, and an element moved out of its place would leave part of
 * a block behind, or take part of another with it, when the update arrives. It is hidden where it is instead, and the
 * copy, the bridge's own, shows in its place until the page shows the move itself.
 */
export const MOVE_COPY = 'data-so-move-copy';
/** On the page's own elements a move hides meanwhile: the moved element where it was, and an empty slot's placeholder. */
export const MOVE_HIDDEN = 'data-so-move-hidden';
/** On an empty container a move lands in: it shows no empty frame while the copy is in it. */
export const MOVE_INTO = 'data-so-move-into';
/** How long a move shows at most, its save not handed over (a save that never answers). */
export const MOVE_SHOW_MS = 15000;
/** How long after the page has the save a move it does not show yet is kept (a part still mounting); then it shows the page. */
export const MOVE_HANDOFF_MS = 1000;

/**
 * The move being shown, or null: { id, to, at, from, into, out, shown: [{ copy, hidden, into }], until, timer, grace }.
 * `to` is the list it lands in as it reads once saved, as the page finds each of its elements (null for one it shows
 * none of), the moved one at `at`; `from` the list it leaves, when that is another one; `into` and `out` what holds
 * those (null for the owner's top level; a placement's slot is found by its empty placeholder). `shown` is what is on
 * the page for it: for each copy of the element the page shows (one in every row of a list it is repeated in), the copy
 * and the page's own elements it hides.
 */
let move = null;

/** The page's own elements for a descriptor: never one of the bridge's copies. */
const own = (d) =>
  [...document.querySelectorAll(`[data-so-ctx="${cssEscape(d.ctx)}"][data-so-node="${cssEscape(d.node)}"]`)].filter(
    (el) => !el.closest(`[${MOVE_COPY}]`)
  );
const itemsOf = (el) => el.getAttribute('data-so-items') || '';
function ancestors(el) {
  const out = [];
  for (let n = el; n; n = n.parentNode) out.push(n);
  return out;
}
/** The nearest element holding all of `els`. */
function shared(els) {
  let common = ancestors(els[0]);
  for (const el of els.slice(1)) {
    const of = new Set(ancestors(el));
    common = common.filter((n) => of.has(n));
  }
  return common[0] || null;
}
/** The child of `parent` that `el` is or is inside: a wrapper the page puts around one element of a list (a link). */
function unitIn(el, parent) {
  let n = el;
  while (n && n.parentNode !== parent) n = n.parentNode;
  return n;
}
/** Of `els`, the one nearest `el` on the page (inside the same copy of what repeats them). */
function nearest(els, el) {
  let best = null;
  let depth = -1;
  for (const c of els) {
    const d = ancestors(shared([c, el])).length;
    if (d > depth) {
      best = c;
      depth = d;
    }
  }
  return best;
}
/** Whether each of `els` comes after the one before it on the page. */
function inOrder(els) {
  for (let k = 1; k < els.length; k++) if (!(els[k - 1].compareDocumentPosition(els[k]) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
  return true;
}

/**
 * Where one copy `a` of the moved element stands against the move, read from the page's own elements: null when the
 * page shows nothing to place it by; `{ landed: true }` once the page shows it where the move puts it; otherwise where
 * the copy goes (`parent`, `before`) and what it hides.
 */
function planFor(m, a) {
  const items = itemsOf(a);
  // The same row's elements: the moved one's siblings share the rows of the lists around them.
  const find = (d) => {
    const els = d ? own(d).filter((el) => itemsOf(el) === items) : [];
    return els.length ? nearest(els, a) : null;
  };
  const holder = (h) => (h && h.slot === undefined ? find(h) : null);
  const at = m.at;
  const els = m.to.map((d, i) => (i === at ? a : find(d)));
  const peers = els.filter((el, i) => el && i !== at);
  const into = holder(m.into);
  const slotMark = m.into && m.into.slot !== undefined ? placeholderFor(m, a, items) : null;
  // The parent the list's elements sit in, read from those it shows; an empty container is its own.
  const listParent = (shownEls, box) => {
    if (shownEls.length > 1) return shared(shownEls);
    if (shownEls.length === 1) return box && box !== shownEls[0] && box.contains(shownEls[0]) ? box : shownEls[0].parentNode;
    return box;
  };
  // Shown where it lands already: every element of the list in the list's order, each in a place of its own beside
  // the others (never inside one of them), and for a move from another list, in this one.
  const shownEls = els.filter(Boolean);
  const parent = shownEls.length > 1 ? shared(shownEls) : null;
  const units = parent ? shownEls.map((el) => unitIn(el, parent)) : [];
  let landed = units.every(Boolean) && new Set(units).size === units.length && inOrder(units);
  if (landed && !m.same) {
    if (peers.length > 1 && shared(peers) !== parent) landed = false;
    if (peers.length <= 1 && into && !into.contains(a)) landed = false;
    if (slotMark) landed = false;
  }
  if (landed) return { landed: true };
  // Where it goes: before the next element of the list the page shows, else after the one before it, else into what
  // holds the list (an empty slot's placeholder stands where its content goes).
  const target = m.same ? (peers.length ? shared([a, ...peers]) : null) : listParent(peers, into);
  const next = els.slice(at + 1).find(Boolean);
  const prev = els.slice(0, at).reverse().find(Boolean);
  let before;
  let dest;
  if (next || prev) {
    if (!target) return null;
    dest = target;
    before = next ? unitIn(next, dest) : unitIn(prev, dest)?.nextSibling;
    if (before === undefined || (next && !before)) return null;
  } else if (slotMark) {
    dest = slotMark.parentNode;
    before = slotMark;
  } else if (into) {
    dest = into;
    before = null;
  } else return null;
  // What it moves out of: the element, with any wrapper of its own in the list it leaves.
  const from = m.same ? els.filter(Boolean) : (m.from || []).map(find).filter(Boolean).concat(a);
  const source = m.same ? target : listParent(from, holder(m.out));
  const unit = source && source.contains(a) ? unitIn(a, source) : a;
  if (!unit || unit === dest || unit.contains(dest) || (before && unit.contains(before))) return null;
  // Beside the others it lands among, never around one of them.
  if (peers.some((el) => unit.contains(el))) return null;
  return { unit, dest, before: before || null, slotMark, into: next || prev || slotMark ? null : into };
}
function placeholderFor(m, a, items) {
  const sel = `[data-so-slot-empty="${cssEscape(m.into.slot)}"][data-so-slot-ctx="${cssEscape(m.into.ctx)}"][data-so-slot-node="${cssEscape(m.into.node)}"]`;
  const marks = [...document.querySelectorAll(sel)].filter(
    (el) => (el.getAttribute('data-so-slot-items') || '') === items && !el.closest(`[${MOVE_COPY}]`)
  );
  return marks.length ? nearest(marks, a) : null;
}

/**
 * A copy of `unit` to show in its place: nothing in it plays or loads (a video, a map's frame), and the ids in it are
 * its own, so a picture's gradient or symbol inside it is found in it rather than in the hidden element.
 */
function copyOf(unit) {
  const copy = unit.cloneNode(true);
  copy.setAttribute(MOVE_COPY, '');
  const all = [copy, ...copy.querySelectorAll('*')];
  const renamed = new Map();
  for (const el of all) {
    const tag = el.localName;
    if (tag === 'iframe' || tag === 'embed' || tag === 'object') {
      el.removeAttribute('src');
      el.removeAttribute('srcdoc');
      el.removeAttribute('data');
    } else if (tag === 'video' || tag === 'audio') {
      el.removeAttribute('autoplay');
      el.setAttribute('preload', 'none');
    }
    if (el.id) {
      renamed.set(el.id, `${el.id}--so-move`);
      el.id = `${el.id}--so-move`;
    }
  }
  if (renamed.size) {
    const ref = /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g;
    for (const el of all)
      for (const attr of [...el.attributes]) {
        let v = attr.value;
        if (v.includes('url(')) v = v.replace(ref, (s, q, id) => (renamed.has(id) ? `url(${q}#${renamed.get(id)}${q})` : s));
        if (attr.localName === 'href' && el instanceof SVGElement && v.startsWith('#') && renamed.has(v.slice(1)))
          v = `#${renamed.get(v.slice(1))}`;
        if (v !== attr.value) attr.value = v;
      }
  }
  return copy;
}

function project(m, plan) {
  const copy = copyOf(plan.unit);
  plan.dest.insertBefore(copy, plan.before);
  const hidden = [plan.unit, ...(plan.slotMark ? [plan.slotMark] : [])];
  for (const el of hidden) el.setAttribute(MOVE_HIDDEN, '');
  if (plan.into) plan.into.setAttribute(MOVE_INTO, '');
  m.shown.push({ copy, hidden, into: plan.into });
}
function unproject(m) {
  for (const s of m.shown) {
    s.copy.remove();
    for (const el of s.hidden) el.removeAttribute(MOVE_HIDDEN);
    if (s.into) s.into.removeAttribute(MOVE_INTO);
  }
  m.shown = [];
}

/** Take the move off the page: the copies, and what they hid shows again where the page has it. */
export function endMove() {
  const m = move;
  if (!m) return;
  move = null;
  clearTimeout(m.timer);
  clearTimeout(m.grace);
  unproject(m);
  scheduleRects();
}

/**
 * Bring the move up to date with the page: run whenever the page changes (page-watch's observer). While what it hid
 * and its copies are where it put them, nothing has changed. Once the page has rendered any of it again (an update
 * arrived), the page is read afresh: a copy of the element it shows where the move puts it needs no copy, and one it
 * still shows where it was is copied again; when none needs one, the move is over. Run before the page is painted,
 * so the page never shows the element twice or back where it was.
 */
export function reconcileMove() {
  const m = move;
  if (!m) return;
  if (m.shown.length && m.shown.every((s) => s.copy.isConnected && s.hidden.every((el) => el.isConnected))) return;
  unproject(m);
  for (const a of own(m.to[m.at])) {
    const plan = planFor(m, a);
    if (plan && !plan.landed) project(m, plan);
  }
  if (!m.shown.length) return endMove();
  scheduleRects();
}

/**
 * The page has a new revision (or the editor has said which revision is the move's): a later one than the move's (an
 * Undo) has the last word, and the move's own that does not show it within MOVE_HANDOFF_MS never will.
 */
export function settleMove() {
  const m = move;
  if (!m) return;
  reconcileMove();
  if (move !== m || m.until === null) return;
  if (bridge.revision > m.until) return endMove();
  if (bridge.revision === m.until && !m.grace) m.grace = setTimeout(() => move === m && endMove(), MOVE_HANDOFF_MS);
}

const descOf = (d) =>
  d && typeof d === 'object' && typeof d.ctx === 'string' && typeof d.node === 'string' ? { ctx: d.ctx, node: d.node } : null;
/** A list as the editor names its elements: a descriptor, or null for one the page shows none of. */
const listOf = (v) => (Array.isArray(v) && v.length <= 1000 ? v.map(descOf) : null);
const holderOf = (h) => {
  const d = descOf(h);
  return d && (h.slot === undefined || typeof h.slot === 'string') ? { ...d, ...(h.slot !== undefined ? { slot: h.slot } : {}) } : null;
};

/** The editor's word on a move: show it (the page this frame shows only), hand it to its save, or put it back. */
export function movePreviewMessage(p, current) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '');
  if (!id) return;
  if (p.clear) {
    if (move?.id === id) endMove();
    return;
  }
  if (p.handoff !== undefined) {
    if (move?.id !== id || move.until !== null || !Number.isSafeInteger(p.handoff)) return;
    move.until = p.handoff;
    settleMove();
    return;
  }
  endMove();
  const to = listOf(p.to);
  const from = p.from === undefined ? null : listOf(p.from);
  if (!current || bridge.mode !== 'edit' || !to || !Number.isSafeInteger(p.at) || !to[p.at] || (p.from !== undefined && !from)) return;
  move = {
    id,
    to,
    at: p.at,
    same: !from,
    from,
    into: holderOf(p.into),
    out: holderOf(p.out),
    shown: [],
    until: null,
    timer: 0,
    grace: 0
  };
  const m = move;
  m.timer = setTimeout(() => move === m && endMove(), MOVE_SHOW_MS);
  reconcileMove();
}

/** Whether a move is being shown (the test driver reads it). */
export const moveShown = () => !!move && move.shown.length > 0;
