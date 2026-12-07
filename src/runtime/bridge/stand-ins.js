// ---------------------------------------------------------------------------
// An element inserted or duplicated, shown on the page before the page renders the saved change (#4593)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { cssEscape, rectOf, send } from './dom.js';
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
/** On the stylesheet a change's built stand-ins take their own styles from: the rules the page's own will have. */
const STAND_IN_CSS = 'data-so-stand-in-css';
/** How long stand-ins show at most, their save not handed over (a save that never answers). */
const STAND_IN_SHOW_MS = 15000;
/** How long after the page has the save a stand-in it does not show the element for yet is kept; then it goes. */
const STAND_IN_HANDOFF_MS = 1000;
/** How long a component with nothing to copy waits before its place is marked: most arrive before anyone notices. */
const BAR_AFTER_MS = 600;
/** How many times a stand-in the page takes away is placed again before the page is left as it is. */
const TRIES = 20;
/** What is open on the page: a copy of it would show it open, or closed, and the page's own script runs neither. */
const OPEN = '[open], [aria-expanded="true"]';
/** The most entries one change shows, elements one built stand-in has, and characters of its styles. */
const MAX_ENTRIES = 50;
const MAX_BUILT = 24;
const MAX_CSS = 100000;
/** Tags a built stand-in may have: those the editor builds for an element inserted (see lib/stand-ins.ts). */
const TAGS = new Set(
  'div section article aside header footer nav figure figcaption span p h1 h2 h3 h4 h5 h6 blockquote ul ol li hr small strong em time label address'.split(
    ' '
  )
);
const ATTRS = new Set(['data-so-empty-layout', 'data-so-unlinked', 'aria-hidden']);
const CLASS = /^[A-Za-z_][\w-]{0,80}$/;
const SVG = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';
/** What an icon's drawing is made of (shared/icons.ts), as Icon.svelte draws it. */
const ICON_TAGS = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse']);
const ICON_ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points']);
/** Through the prototype: a form's control named "closest" or "matches" would hide the form's own. */
const CLOSEST = Element.prototype.closest;
const MATCHES = Element.prototype.matches;
const HAS = Element.prototype.hasAttribute;
// A copy's elements are a page's: a form's controls named `setAttribute` or `removeAttribute` stand in for them on it.
const SET = Element.prototype.setAttribute;
const REMOVE = Element.prototype.removeAttribute;
const GET = Element.prototype.getAttribute;
const INSERT = Node.prototype.insertBefore;
const ADDRESS = ['data-so-ctx', 'data-so-node', 'data-so-items', 'data-so-code'];

/**
 * The changes being shown, by id: { id, navigationId, entries, until, timer, grace, bars, barsShown, forms, style }.
 * Each entry is one new element (the first of a change's new elements in its list): { spec, placed, rows, tries, done },
 * `placed` holding where it shows, one for each place the page shows its list (a row of a repeated list, a phone and a
 * desktop layout): the stand-in (null for one waiting for its bar), the place it went (`parent`, `before`, and the
 * page's elements beside it, `next` and `prev`), the row it is for (`items`), and the placeholder it hides or the empty
 * container it is in. `rows` are the rows it was placed for.
 */
const shown = new Map();
/** Copies made, so each has ids of its own: two copies of one element shown at once never share one. */
let copies = 0;

const itemsOf = (el) => GET.call(el, 'data-so-items') || '';
const inStandIn = (el) => !!CLOSEST.call(el, `[${STAND_IN}], [${MOVE_COPY}]`);
const sel = (d) => `[data-so-ctx="${cssEscape(d.ctx)}"][data-so-node="${cssEscape(d.node)}"]`;
const markSel = (d) =>
  `[data-so-slot-empty="${cssEscape(d.slot)}"][data-so-slot-ctx="${cssEscape(d.ctx)}"][data-so-slot-node="${cssEscape(d.node)}"]`;
/** The page's own elements for a descriptor: never a stand-in or a move's copy. */
const ownEls = (d) => [...document.querySelectorAll(sel(d))].filter((el) => !inStandIn(el));
/** The stand-ins a change shows for a descriptor: what a later element of the same change is placed beside. */
function standInsFor(b, d) {
  const out = [];
  for (const e of b.entries)
    if (e.spec.desc.ctx === d.ctx && e.spec.desc.node === d.node) for (const p of e.placed) if (p.el?.isConnected) out.push(p.el);
  return out;
}

/**
 * Where the element an entry shows goes, in each place the page shows its list (each row of a repeated list, a phone
 * and a desktop layout): beside the nearest element of the list the page shows there, before the one after it, else
 * after the one before it; else in what holds the list there (its empty slot's placeholder, the empty container), or,
 * for a page's top level with nothing on it, the page's <main>. A place is a parent and a row: one a nearer element
 * gave is never given again by a farther one.
 */
function spotsFor(b, spec) {
  const out = [];
  const taken = (parent, items) => out.some((s) => s.parent === parent && s.items === items);
  const anchor = (d) => (d ? [...ownEls(d), ...standInsFor(b, d)] : []);
  const unitOf = (el) => (HAS.call(el, STAND_IN) ? el : outer(el));
  for (let k = spec.at + 1; k < spec.to.length; k++)
    for (const el of anchor(spec.to[k])) {
      const u = unitOf(el);
      const items = itemsOf(el);
      if (u.parentNode && !taken(u.parentNode, items)) out.push({ parent: u.parentNode, before: u, next: u, prev: null, items });
    }
  for (let k = spec.at - 1; k >= 0; k--)
    for (const el of anchor(spec.to[k])) {
      const u = unitOf(el);
      const items = itemsOf(el);
      if (u.parentNode && !taken(u.parentNode, items))
        out.push({ parent: u.parentNode, before: u.nextSibling, next: null, prev: u, items });
    }
  const into = spec.into;
  if (into && into.slot !== undefined) {
    for (const mark of document.querySelectorAll(markSel(into))) {
      const items = GET.call(mark, 'data-so-slot-items') || '';
      if (!inStandIn(mark) && mark.parentNode && !taken(mark.parentNode, items))
        out.push({ parent: mark.parentNode, before: mark, next: null, prev: null, items, mark });
    }
  } else if (into) {
    for (const el of ownEls(into))
      if (!out.some((s) => el.contains(s.parent)))
        out.push({ parent: el, before: null, next: null, prev: null, items: itemsOf(el), into: el });
  } else if (!out.length && spec.desc.ctx.startsWith('page:')) {
    // The page's first section: its top level is its <main>, empty until now.
    const main = document.getElementById('main');
    if (main) out.push({ parent: main, before: null, next: null, prev: null, items: '', into: main });
  }
  return out;
}

/** Whether the page shows the entry's element itself in the place `parent` gives, for the row `items`. */
const showsAt = (e, parent, items) => ownEls(e.spec.desc).some((el) => outer(el).parentNode === parent && itemsOf(el) === items);
/** Whether the page shows the entry's element itself where `p` stands for it: in its place, in its row. */
function arrived(e, p) {
  const here = ownEls(e.spec.desc).filter((el) => outer(el).parentNode === p.parent);
  if (here.some((el) => itemsOf(el) === p.items)) return true;
  // The page names its rows there otherwise than the elements beside it did: it shows the element, so it has the change.
  return here.length > 0 && !here.some((el) => e.rows.has(itemsOf(el)));
}

function stamp(el, d, items) {
  SET.call(el, 'data-so-ctx', d.ctx);
  SET.call(el, 'data-so-node', d.node);
  if (items) SET.call(el, 'data-so-items', items);
  else REMOVE.call(el, 'data-so-items');
}

/** The picture an image placeholder shows (Image.svelte), and an icon as Icon.svelte draws it from its drawing. */
function glyph(name, drawing) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  let parts = [];
  if (name === 'image') {
    svg.setAttribute('stroke-width', '1.5');
    parts = [
      ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
      ['circle', { cx: '9', cy: '9', r: '2' }],
      ['path', { d: 'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21' }]
    ];
  } else {
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    parts = Array.isArray(drawing) ? drawing.slice(0, 40) : [];
  }
  for (const part of parts) {
    if (!Array.isArray(part) || !ICON_TAGS.has(part[0]) || !part[1] || typeof part[1] !== 'object') continue;
    const n = document.createElementNS(SVG, part[0]);
    for (const [k, v] of Object.entries(part[1]))
      if (ICON_ATTRS.has(k) && (typeof v === 'string' || typeof v === 'number')) n.setAttribute(k, String(v).slice(0, 4000));
    svg.append(n);
  }
  return svg;
}

/** An element built from the editor's description of it (see StandInEl in lib/stand-ins.ts), or null for one it cannot be. */
function build(spec, items, count = { n: 0 }, depth = 0) {
  if (!spec || typeof spec !== 'object' || ++count.n > MAX_BUILT || depth > 4) return null;
  const icon = spec.glyph === 'icon';
  if (!icon && (typeof spec.tag !== 'string' || !TAGS.has(spec.tag))) return null;
  const el = icon ? glyph('icon', spec.icon) : document.createElement(spec.tag);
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
 * Whether what the page shows of an element may be copied: nothing in it open (a disclosure, a menu), which the copy
 * would show open, or closed, with the page's own script running neither; and no element of the page's own script (a
 * custom element, defined yet or not, or a built-in one customized with `is`), which would start its work again in the
 * copy whether or not the save is made.
 */
function copyable(unit) {
  if (MATCHES.call(unit, OPEN) || unit.querySelector(OPEN)) return false;
  return ![unit, ...unit.querySelectorAll('*')].some((n) => (n.namespaceURI === XHTML && n.localName.includes('-')) || HAS.call(n, 'is'));
}
/** The first of `candidates` the page shows, in the row `items` where it can, and a copy of it as its own element. */
function copyOf(b, candidates, items) {
  for (const c of candidates) {
    const els = ownEls(c).filter((el) => rectOf(el));
    const el = els.find((x) => itemsOf(x) === items) ?? els[0];
    if (!el) continue;
    const unit = outer(el);
    let copy;
    try {
      if (!copyable(unit)) continue;
      copy = copyUnit(unit, b.forms, `--so-stand-in-${++copies}`);
    } catch {
      continue;
    }
    const own = unit === el ? copy : copy.querySelector(sel(c));
    if (own) return { copy, own };
  }
  return null;
}
/** Nothing in a copy but its own element keeps an address: the outline, a click and the inline editor never find it. */
function strip(copy, own) {
  for (const n of [copy, ...copy.querySelectorAll('*')]) {
    if (n === own) continue;
    for (const a of ADDRESS) REMOVE.call(n, a);
    REMOVE.call(n, 'data-so-slot-ctx');
    REMOVE.call(n, 'data-so-slot-node');
  }
}

/**
 * A copy of what the page shows for one of `spec.clone` (the element duplicated, or a placement identical to the one
 * inserted), for the row `items`. It takes the new element's own address, and an element of the page's that a link
 * wraps (an action's) is copied with the link.
 */
function copyFor(b, spec, items) {
  const got = copyOf(b, spec.clone, items);
  if (!got) return null;
  strip(got.copy, got.own);
  stamp(got.own, spec.desc, items);
  return got.copy;
}

/**
 * A copy of a placement the page shows that looks as the new one will, all but what it holds (a Section beside the one
 * made for an element placed on a page's top level): what it holds is taken out of the copy and the elements built for
 * the new one put in their place, so the stand-in has the Section's own room and width at once.
 */
function shellFor(b, spec, items) {
  const kids = spec.el?.children ?? [];
  if (!kids.length) return null;
  for (const s of spec.shell) {
    const got = copyOf(b, [s.desc], items);
    if (!got) continue;
    const held = s.kids.flatMap((k) => [...got.copy.querySelectorAll(sel(k))]).map(outer);
    const mark = s.slot ? got.copy.querySelector(markSel(s.slot)) : null;
    const holder = held[0]?.parentNode ?? mark?.parentNode;
    if (!holder) continue;
    for (const u of held) u.remove();
    mark?.remove();
    // What it holds is all gone from its slot, which is still in the copy: else (a list it holds renders rows of no
    // element of its own, or one of them held the slot) the copy would show the other Section's content, or none.
    if (!got.copy.contains(holder) || holder.children.length) continue;
    strip(got.copy, got.own);
    const made = kids.map((k) => build(k, items));
    if (made.some((k) => !k)) continue;
    holder.append(...made);
    stamp(got.own, spec.desc, items);
    return got.copy;
  }
  return null;
}

/**
 * Show one entry in each place the page shows its list that neither the page nor a stand-in shows it in yet: a
 * stand-in (a copy of a Section with the element in it, the element built, or a copy), or the place kept for its bar.
 */
function place(b, e) {
  const spec = e.spec;
  let spots = [];
  try {
    spots = spotsFor(b, spec);
  } catch {
    // Nowhere the page's own elements could be read: nothing shown, as for a place the page does not show.
  }
  for (const s of spots) {
    if (!s.parent || (s.before && s.before.parentNode !== s.parent)) continue;
    if (e.placed.some((q) => q.parent === s.parent && q.items === s.items) || showsAt(e, s.parent, s.items)) continue;
    let el = null;
    try {
      el =
        (spec.shell && shellFor(b, spec, s.items)) ||
        (spec.el && build(spec.el, s.items)) ||
        (spec.clone && copyFor(b, spec, s.items)) ||
        null;
    } catch {
      // What the page shows could not be copied after all: its place is kept instead.
    }
    if (el)
      try {
        SET.call(el, STAND_IN, b.id);
        INSERT.call(s.parent, el, s.before);
      } catch {
        el = null;
      }
    const p = { ...s, el, bar: null };
    if (el) {
      if (s.mark) SET.call(s.mark, STAND_IN_HIDDEN, '');
      if (s.into) SET.call(s.into, STAND_IN_INTO, '');
    }
    e.placed.push(p);
    e.rows.add(s.items);
  }
}
/** Whether a stand-in of a change still shown, other than `p`, hides the same placeholder or is in the same container. */
function claimed(p, key) {
  for (const b of shown.values())
    for (const e of b.entries) for (const q of e.placed) if (q !== p && q.el && q[key] === p[key]) return true;
  return false;
}
function unplace(p) {
  p.el?.remove();
  p.bar?.remove();
  if (p.el && p.mark?.isConnected && !claimed(p, 'mark')) REMOVE.call(p.mark, STAND_IN_HIDDEN);
  if (p.el && p.into?.isConnected && !claimed(p, 'into')) REMOVE.call(p.into, STAND_IN_INTO);
}
/** Whether what `p` stands for is still where it was put: a stand-in, or the place its bar marks. */
const stillThere = (p) => (p.el ? p.el.isConnected : p.parent.isConnected && (!p.before || p.before.parentNode === p.parent));

/** The editor hears, once, that a change it shows is gone before its save was handed over. */
function tell(b) {
  if (b.told) return;
  b.told = true;
  send('standInShown', { id: b.id, ended: true });
}

/**
 * Take a change off the page: its stand-ins, bars, marks, styles and forms. `said`: ended by anything but the editor's
 * word or the page showing every element itself (its time running out, a build error, Preview, another page, the page
 * taking a stand-in away for good), which the editor hears: it may have selected an element no longer shown.
 */
function end(b, said = false) {
  shown.delete(b.id);
  clearTimeout(b.timer);
  clearTimeout(b.grace);
  clearTimeout(b.bars);
  for (const e of b.entries) for (const p of e.placed) unplace(p);
  b.style?.remove();
  dropForms(b.forms);
  // Anything a page's script copied with a stand-in (a carousel keeping a slide aside) goes too.
  for (const el of document.querySelectorAll(`[${STAND_IN}="${cssEscape(b.id)}"]`)) el.remove();
  if (!shown.size) {
    for (const el of document.querySelectorAll(`[${STAND_IN_HIDDEN}]`)) REMOVE.call(el, STAND_IN_HIDDEN);
    for (const el of document.querySelectorAll(`[${STAND_IN_INTO}]`)) REMOVE.call(el, STAND_IN_INTO);
    for (const el of document.querySelectorAll(`[${STAND_IN_BAR}], [${STAND_IN_CSS}]`)) el.remove();
  }
  if (said) tell(b);
  scheduleRects();
}
/** Take every change off the page (Preview, a build error, another page). */
export function endStandIns() {
  for (const b of [...shown.values()]) end(b, true);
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
 * stand-in in the same task, so the page never shows it twice; a place whose stand-in the page took away (it rendered
 * the list again) is shown again from where the page has things now, the entry at most TRIES times. An entry is over
 * once nothing stands in for it, and a change once each of its entries is, or on another page.
 */
export function reconcileStandIns() {
  if (!shown.size) return;
  for (const b of [...shown.values()]) {
    if (bridge.navigationId !== b.navigationId || bridge.mode !== 'edit') {
      end(b, true);
      continue;
    }
    for (const e of b.entries) {
      if (e.done) continue;
      let lost = false;
      for (const p of [...e.placed]) {
        const came = arrived(e, p);
        if (!came && stillThere(p)) continue;
        e.placed.splice(e.placed.indexOf(p), 1);
        unplace(p);
        if (!came) lost = true;
      }
      if (lost && ++e.tries <= TRIES) place(b, e);
      if (!e.placed.length) {
        e.done = true;
        // Taken away, and not to be shown again, with the page showing the element nowhere: said at once, whatever
        // else of the change still shows.
        if (lost && !ownEls(e.spec.desc).length) tell(b);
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
const slotOf = (d) => {
  const at = descOf(d);
  return at && typeof d.slot === 'string' ? { ...at, slot: d.slot } : null;
};
function shellOf(v) {
  const desc = descOf(v?.desc);
  if (!desc) return null;
  const kids = Array.isArray(v.kids) ? v.kids.slice(0, 200).map(descOf).filter(Boolean) : [];
  return { desc, kids, slot: slotOf(v.slot) };
}
function entryOf(v) {
  if (!v || typeof v !== 'object') return null;
  const desc = descOf(v.desc);
  const to = Array.isArray(v.to) && v.to.length <= 1000 ? v.to.map(descOf) : null;
  if (!desc || !to || !Number.isSafeInteger(v.at) || v.at < 0 || v.at >= to.length) return null;
  const into = descOf(v.into);
  const slot = v.into && typeof v.into.slot === 'string' ? v.into.slot : undefined;
  const clone = Array.isArray(v.clone) ? v.clone.slice(0, 5).map(descOf).filter(Boolean) : null;
  const shell = Array.isArray(v.shell) ? v.shell.slice(0, 5).map(shellOf).filter(Boolean) : null;
  return {
    desc,
    to,
    at: v.at,
    into: into ? { ...into, ...(slot !== undefined ? { slot } : {}) } : null,
    el: v.el && typeof v.el === 'object' ? v.el : null,
    clone: clone?.length ? clone : null,
    shell: shell?.length ? shell : null,
    css: typeof v.css === 'string' ? v.css : ''
  };
}

/**
 * The editor's word on an element inserted or duplicated: show it (on the page this frame shows, while editing), hand it
 * to its save, or take it away (the save refused or failed). Shown, the editor hears which of the entries the page shows
 * at once (`standInShown`), so it selects only what is there to see.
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
    entries: entries.map((spec) => ({ spec, placed: [], rows: new Set(), tries: 0, done: false })),
    told: false,
    until: null,
    timer: 0,
    grace: 0,
    bars: 0,
    barsShown: false,
    forms: new Map(),
    style: null
  };
  shown.set(id, made);
  // The styles the elements built have on the page, there before they are, so they show as the page will show them.
  const css = entries
    .map((e) => e.css)
    .join('\n')
    .slice(0, MAX_CSS);
  if (css.trim()) {
    made.style = document.createElement('style');
    made.style.setAttribute(STAND_IN_CSS, id);
    made.style.textContent = css;
    document.head.append(made.style);
  }
  made.timer = setTimeout(() => shown.get(id) === made && end(made, true), STAND_IN_SHOW_MS);
  // In the list's order, so each is placed beside the one before it in the same change.
  for (const e of [...made.entries].sort((x, y) => x.spec.at - y.spec.at)) {
    place(made, e);
    if (!e.placed.length) e.done = true;
  }
  send('standInShown', { id, shown: made.entries.flatMap((e, i) => (e.placed.some((q) => q.el) ? [i] : [])) });
  if (made.entries.every((e) => e.done)) return end(made);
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
