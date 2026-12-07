// ---------------------------------------------------------------------------
// An element inserted or duplicated, shown on the page before the page renders the saved change (#4593)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { cssEscape, rectOf } from './dom.js';
import { scheduleRects } from './rects.js';
import { copyUnit, dropForms, MOVE_COPY, outer } from './move-preview.js';

/**
 * On a stand-in: the bridge's own element, shown where the page will render a new element once the save reaches it,
 * built for an element inserted (a Heading, an empty Stack) or copied from what the page already shows (an element
 * duplicated, a component placed beside an identical one). It carries the new element's own address, so the editor's
 * outline finds it at once, and nothing in it carries another's. The page's own elements are never moved or changed:
 * stand-ins sit between them until the page shows the element itself, and go in the same task it does.
 */
export const STAND_IN = 'data-so-stand-in';
/** On an empty slot's placeholder while a stand-in shows in its place. */
export const STAND_IN_HIDDEN = 'data-so-stand-in-hidden';
/** On an empty container a stand-in shows in: no empty frame around it. */
export const STAND_IN_INTO = 'data-so-stand-in-into';
/** On the bar drawn where a component with nothing to copy will go, once it takes longer than BAR_AFTER_MS. */
export const STAND_IN_BAR = 'data-so-stand-in-bar';
/** How long stand-ins show at most, their save not handed over (a save that never answers). */
export const STAND_IN_SHOW_MS = 15000;
/** How long after the page has the save a stand-in it does not show the element for yet is kept; then it goes. */
export const STAND_IN_HANDOFF_MS = 1000;
/** How long a component with nothing to copy waits before its place is marked: most arrive before anyone notices. */
export const BAR_AFTER_MS = 600;
/** How many times a stand-in the page takes away is placed again before the page is left as it is. */
const TRIES = 20;
/** What is open on the page: a copy of it would show it open, or closed, and the page's own script runs neither. */
const OPEN = '[open], [aria-expanded="true"]';
/** The most entries one change shows, and elements one built stand-in has. */
const MAX_ENTRIES = 50;
const MAX_BUILT = 24;
/** Tags a built stand-in may have: those the editor builds for an element inserted (see lib/stand-ins.ts). */
const TAGS = new Set(
  'div section article aside header footer nav figure figcaption span p h1 h2 h3 h4 h5 h6 blockquote ul ol li hr small strong em time label address'.split(
    ' '
  )
);
const ATTRS = new Set(['data-so-empty-layout', 'data-so-unlinked', 'aria-hidden']);
const CLASS = /^[A-Za-z_][\w-]{0,80}$/;
const SVG = 'http://www.w3.org/2000/svg';
/** Through the prototype: a form's control named "closest" or "matches" would hide the form's own. */
const CLOSEST = Element.prototype.closest;
const MATCHES = Element.prototype.matches;
const ADDRESS = ['data-so-ctx', 'data-so-node', 'data-so-items', 'data-so-code'];

/**
 * The changes being shown, by id: { id, navigationId, entries, until, timer, grace, bars, forms }. Each entry is one new
 * element (the first of a change's new elements in its list): { spec, placed, rows, tries, done }, `placed` holding where it
 * shows, one for each place the page shows its list (a row of a repeated list, a phone and a desktop layout): the
 * stand-in (null for one waiting for its bar), the place it went (`parent`, `before`, and the page's elements beside it,
 * `next` and `prev`), the row it is for (`items`), and the placeholder it hides or the empty container it is in.
 */
const shown = new Map();

const itemsOf = (el) => el.getAttribute('data-so-items') || '';
const inStandIn = (el) => !!CLOSEST.call(el, `[${STAND_IN}], [${MOVE_COPY}]`);
const sel = (d) => `[data-so-ctx="${cssEscape(d.ctx)}"][data-so-node="${cssEscape(d.node)}"]`;
/** The page's own elements for a descriptor: never a stand-in or a move's copy. */
const ownEls = (d) => [...document.querySelectorAll(sel(d))].filter((el) => !inStandIn(el));
/** The stand-ins a change shows for a descriptor: what a later element of the same change is placed beside. */
function standInsFor(b, d) {
  const out = [];
  for (const e of b.entries)
    if (e.spec.desc.ctx === d.ctx && e.spec.desc.node === d.node) for (const p of e.placed) if (p.el?.isConnected) out.push(p.el);
  return out;
}
function slotMarks(into) {
  const s = `[data-so-slot-empty="${cssEscape(into.slot)}"][data-so-slot-ctx="${cssEscape(into.ctx)}"][data-so-slot-node="${cssEscape(into.node)}"]`;
  return [...document.querySelectorAll(s)].filter((el) => !inStandIn(el));
}
/** Where the element an entry shows goes: beside the next or previous element of its list the page shows, else in what holds it. */
function spotsFor(b, spec) {
  const anchor = (d) => (d ? [...ownEls(d), ...standInsFor(b, d)] : []);
  for (let k = spec.at + 1; k < spec.to.length; k++) {
    const els = anchor(spec.to[k]);
    if (els.length)
      return els.map((el) => {
        const u = el.hasAttribute(STAND_IN) ? el : outer(el);
        return { parent: u.parentNode, before: u, next: u, prev: null, items: itemsOf(el) };
      });
  }
  for (let k = spec.at - 1; k >= 0; k--) {
    const els = anchor(spec.to[k]);
    if (els.length)
      return els.map((el) => {
        const u = el.hasAttribute(STAND_IN) ? el : outer(el);
        return { parent: u.parentNode, before: u.nextSibling, next: null, prev: u, items: itemsOf(el) };
      });
  }
  const into = spec.into;
  if (into && into.slot !== undefined)
    return slotMarks(into).map((mark) => ({
      parent: mark.parentNode,
      before: mark,
      next: null,
      prev: null,
      items: mark.getAttribute('data-so-slot-items') || '',
      mark
    }));
  if (into) return ownEls(into).map((el) => ({ parent: el, before: null, next: null, prev: null, items: itemsOf(el), into: el }));
  return [];
}

/** Whether the page shows the entry's element itself where `p` stands for it (in its row). */
function arrived(e, p) {
  const els = ownEls(e.spec.desc);
  if (!els.length) return false;
  if (els.some((el) => itemsOf(el) === p.items)) return true;
  // The page names its rows otherwise than the elements beside it did: it shows the element, so it has the change.
  return !els.some((el) => e.rows.has(itemsOf(el)));
}

function stamp(el, d, items) {
  el.setAttribute('data-so-ctx', d.ctx);
  el.setAttribute('data-so-node', d.node);
  if (items) el.setAttribute('data-so-items', items);
  else el.removeAttribute('data-so-items');
}

/** The picture an image placeholder shows (Image.svelte), and an icon's box (Icon.svelte). */
function glyph(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  if (name === 'image') {
    svg.setAttribute('stroke-width', '1.5');
    const parts = [
      ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
      ['circle', { cx: '9', cy: '9', r: '2' }],
      ['path', { d: 'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21' }]
    ];
    for (const [tag, attrs] of parts) {
      const n = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      svg.append(n);
    }
  }
  return svg;
}

/** An element built from the editor's description of it (see StandInEl in lib/stand-ins.ts), or null for one it cannot be. */
function build(spec, items, count = { n: 0 }, depth = 0) {
  if (!spec || typeof spec !== 'object' || ++count.n > MAX_BUILT || depth > 4) return null;
  const icon = spec.glyph === 'icon';
  if (!icon && (typeof spec.tag !== 'string' || !TAGS.has(spec.tag))) return null;
  const el = icon ? glyph('icon') : document.createElement(spec.tag);
  if (Array.isArray(spec.cls)) for (const c of spec.cls.slice(0, 8)) if (typeof c === 'string' && CLASS.test(c)) el.classList.add(c);
  if (spec.attrs && typeof spec.attrs === 'object')
    for (const [k, v] of Object.entries(spec.attrs)) if (ATTRS.has(k) && typeof v === 'string') el.setAttribute(k, v.slice(0, 80));
  const d = spec.desc;
  if (d && typeof d.ctx === 'string' && typeof d.node === 'string') stamp(el, d, items);
  if (spec.glyph === 'image') el.append(glyph('image'));
  if (typeof spec.text === 'string') el.textContent = spec.text.slice(0, 500);
  else if (Array.isArray(spec.children) && !icon)
    for (const c of spec.children) {
      const child = build(c, items, count, depth + 1);
      if (!child) return null;
      el.append(child);
    }
  return el;
}

/**
 * A copy of what the page shows for one of `candidates` (the element duplicated, or a placement identical to the one
 * inserted), for the row `items`: one the page shows, not open (a disclosure, a menu), as its own element. Nothing in
 * it keeps the address of the element it was copied from, so the outline, a click and the inline editor never find the
 * copy for the original; it takes the new element's own address.
 */
function copyFor(b, spec, items) {
  for (const c of spec.clone) {
    const els = ownEls(c).filter((el) => rectOf(el));
    const el = els.find((x) => itemsOf(x) === items) ?? els[0];
    if (!el) continue;
    const unit = outer(el);
    if (MATCHES.call(unit, OPEN) || unit.querySelector(OPEN)) continue;
    const copy = copyUnit(unit, b.forms);
    const own = unit === el ? copy : copy.querySelector(sel(c));
    if (!own) continue;
    for (const n of [copy, ...copy.querySelectorAll('*')]) {
      if (n === own) continue;
      for (const a of ADDRESS) n.removeAttribute(a);
      n.removeAttribute('data-so-slot-ctx');
      n.removeAttribute('data-so-slot-node');
    }
    stamp(own, spec.desc, items);
    // An element of the page's that a link wraps (an action's): the copy is the wrapper with it.
    return copy;
  }
  return null;
}

/** Show one entry: a stand-in in each place its list shows, or the place kept for its bar. */
function place(b, e) {
  e.placed = [];
  if (ownEls(e.spec.desc).length) {
    e.done = true;
    return;
  }
  for (const s of spotsFor(b, e.spec)) {
    if (!s.parent || (s.before && s.before.parentNode !== s.parent)) continue;
    let el = null;
    if (e.spec.el) el = build(e.spec.el, s.items);
    else if (e.spec.clone) el = copyFor(b, e.spec, s.items);
    const p = { ...s, el, bar: null };
    if (el) {
      el.setAttribute(STAND_IN, b.id);
      s.parent.insertBefore(el, s.before);
      if (s.mark) s.mark.setAttribute(STAND_IN_HIDDEN, '');
      if (s.into) s.into.setAttribute(STAND_IN_INTO, '');
    }
    e.placed.push(p);
  }
  // The rows it shows in, as placed: one that arrives leaves the others waiting for theirs.
  e.rows = new Set(e.placed.map((q) => q.items));
  if (!e.placed.length) e.done = true;
}
function unplace(p) {
  p.el?.remove();
  p.bar?.remove();
  if (p.mark?.isConnected && p.el) p.mark.removeAttribute(STAND_IN_HIDDEN);
  if (p.into?.isConnected && p.el) p.into.removeAttribute(STAND_IN_INTO);
}
/** Whether what `p` stands for is still where it was put: a stand-in, or the place its bar marks. */
const stillThere = (p) => (p.el ? p.el.isConnected : p.parent.isConnected && (!p.before || p.before.parentNode === p.parent));

/** Take a change off the page: its stand-ins, bars and marks, and its forms. */
function end(b) {
  shown.delete(b.id);
  clearTimeout(b.timer);
  clearTimeout(b.grace);
  clearTimeout(b.bars);
  for (const e of b.entries) for (const p of e.placed) unplace(p);
  dropForms(b.forms);
  // Anything a page's script copied with a stand-in (a carousel keeping a slide aside) goes too.
  for (const el of document.querySelectorAll(`[${STAND_IN}="${cssEscape(b.id)}"]`)) el.remove();
  if (!shown.size) {
    for (const el of document.querySelectorAll(`[${STAND_IN_HIDDEN}]`)) el.removeAttribute(STAND_IN_HIDDEN);
    for (const el of document.querySelectorAll(`[${STAND_IN_INTO}]`)) el.removeAttribute(STAND_IN_INTO);
    for (const el of document.querySelectorAll(`[${STAND_IN_BAR}]`)) el.remove();
  }
  scheduleRects();
}
/** Take every change off the page (Preview, a build error, another page). */
export function endStandIns() {
  for (const b of [...shown.values()]) end(b);
}

/** Where a bar marking `p` goes, in the page's coordinates: across the element after it, or the one before, or what holds it. */
function barBox(p) {
  const near = p.next || p.prev || p.mark || p.into;
  const r = near?.isConnected ? rectOf(near) : null;
  if (!r) return null;
  const y = p.next || p.mark || p.into ? r.y : r.y + r.height;
  return `left:${Math.round(r.x + scrollX)}px;top:${Math.round(y + scrollY - 2)}px;width:${Math.max(24, Math.round(r.width))}px`;
}
function drawBars(b) {
  for (const e of b.entries)
    for (const p of e.placed) {
      if (p.el || e.done) continue;
      const box = barBox(p);
      if (!box) continue;
      if (!p.bar?.isConnected) {
        p.bar = document.createElement('div');
        p.bar.setAttribute(STAND_IN_BAR, b.id);
        p.bar.setAttribute('aria-hidden', 'true');
        document.documentElement.append(p.bar);
      }
      if (p.bar.style.cssText !== box) p.bar.style.cssText = box;
    }
}

/**
 * Bring the changes shown up to date with the page: run whenever the page changes (page-watch's observer, before it is
 * painted) or goes to another page (reporting.js). Each place the page now shows the new element itself loses its
 * stand-in in the same task, so the page never shows it twice; a stand-in the page took away (it rendered the list
 * again) is placed again from where the page has things now, at most TRIES times. A change is over once the page shows
 * each of its elements, or on another page.
 */
export function reconcileStandIns() {
  if (!shown.size) return;
  for (const b of [...shown.values()]) {
    if (bridge.navigationId !== b.navigationId || bridge.mode !== 'edit') {
      end(b);
      continue;
    }
    for (const e of b.entries) {
      if (e.done) continue;
      for (const p of [...e.placed])
        if (arrived(e, p)) {
          unplace(p);
          e.placed.splice(e.placed.indexOf(p), 1);
          e.came = true;
        }
      if (e.came && !e.placed.length) e.done = true;
      else if (!e.came && e.placed.some((p) => !stillThere(p))) {
        for (const p of e.placed) unplace(p);
        if (++e.tries > TRIES) e.done = true;
        else place(b, e);
      }
    }
    if (b.entries.every((e) => e.done)) end(b);
    else if (b.barsShown) drawBars(b);
  }
}

/**
 * The page has a new revision (or the editor has said which revision is the change's): a later one than the change's
 * (an Undo) has the last word, and the change's own that does not show an element within STAND_IN_HANDOFF_MS never will.
 */
export function settleStandIns() {
  if (!shown.size) return;
  reconcileStandIns();
  for (const b of [...shown.values()]) {
    if (b.until === null) continue;
    if (bridge.revision > b.until) end(b);
    else if (bridge.revision === b.until && !b.grace) b.grace = setTimeout(() => shown.get(b.id) === b && end(b), STAND_IN_HANDOFF_MS);
  }
}

const descOf = (d) =>
  d && typeof d === 'object' && typeof d.ctx === 'string' && typeof d.node === 'string' ? { ctx: d.ctx, node: d.node } : null;
function entryOf(v) {
  if (!v || typeof v !== 'object') return null;
  const desc = descOf(v.desc);
  const to = Array.isArray(v.to) && v.to.length <= 1000 ? v.to.map(descOf) : null;
  if (!desc || !to || !Number.isSafeInteger(v.at) || v.at < 0 || v.at >= to.length) return null;
  const into = descOf(v.into);
  const slot = v.into && typeof v.into.slot === 'string' ? v.into.slot : undefined;
  const clone = Array.isArray(v.clone) ? v.clone.slice(0, 5).map(descOf).filter(Boolean) : null;
  return {
    desc,
    to,
    at: v.at,
    into: into ? { ...into, ...(slot !== undefined ? { slot } : {}) } : null,
    el: v.el && typeof v.el === 'object' ? v.el : null,
    clone: clone?.length ? clone : null
  };
}

/**
 * The editor's word on an element inserted or duplicated: show it (on the page this frame shows, while editing), hand it
 * to its save, or take it away (the save refused or failed).
 */
export function standInMessage(p, current) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '').slice(0, 64);
  if (!id) return;
  const b = shown.get(id);
  if (p.clear) {
    if (b) end(b);
    return;
  }
  if (p.handoff !== undefined) {
    if (!b || b.until !== null || !Number.isSafeInteger(p.handoff)) return;
    b.until = p.handoff;
    settleStandIns();
    return;
  }
  if (b) end(b);
  const entries = Array.isArray(p.entries) ? p.entries.slice(0, MAX_ENTRIES).map(entryOf) : [];
  if (!current || bridge.mode !== 'edit' || !entries.length || entries.some((e) => !e)) return;
  const made = {
    id,
    navigationId: bridge.navigationId,
    entries: entries.map((spec) => ({ spec, placed: [], rows: new Set(), tries: 0, done: false, came: false })),
    until: null,
    timer: 0,
    grace: 0,
    bars: 0,
    barsShown: false,
    forms: new Map()
  };
  shown.set(id, made);
  // In the list's order, so each is placed beside the one before it in the same change.
  for (const e of [...made.entries].sort((x, y) => x.spec.at - y.spec.at)) place(made, e);
  if (made.entries.every((e) => e.done)) return end(made);
  made.timer = setTimeout(() => shown.get(id) === made && end(made), STAND_IN_SHOW_MS);
  if (made.entries.some((e) => e.placed.some((q) => !q.el)))
    made.bars = setTimeout(() => {
      if (shown.get(id) !== made) return;
      made.barsShown = true;
      drawBars(made);
    }, BAR_AFTER_MS);
  scheduleRects();
}

/** How many stand-ins and bars are on the page (the test driver reads it). */
export const standInsShown = () => document.querySelectorAll(`[${STAND_IN}], [${STAND_IN_BAR}]`).length;
