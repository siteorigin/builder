// ---------------------------------------------------------------------------
// Spacing dragged on the canvas
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { boxSelectorOf, findAll, ownBoxOf, PARENT, partDesc, partItemOf, partOwner, rectOf } from './dom.js';
import { scheduleRects } from './rects.js';
import { childrenOf } from './readability.js';
import { HOLD } from './token-preview.js';

/**
 * How far a translation moves a box toward the viewer, from the `translate` property (`"0px 0px 50px"`, `"0px calc(10% +
 * 20px) 40px"`): its third value, counted outside any brackets. 0 for none.
 */
function depthOf(translate) {
  if (!translate || translate === 'none') return 0;
  const values = [''];
  let depth = 0;
  for (const ch of translate.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && /\s/.test(ch)) {
      if (values[values.length - 1]) values.push('');
    } else values[values.length - 1] += ch;
  }
  return values.length > 2 ? Number.parseFloat(values[2]) || 0 : 0;
}

/**
 * Whether a transform or zoom scales, rotates or skews: one that only moves a box keeps its padding where it is drawn. A
 * zoom draws the box at another size than its CSS pixels, as a scale does. `'depth'` for one that also moves it toward
 * or away from the viewer (translateZ), which draws it at its CSS pixels unless a perspective above it is applied.
 */
function distorts(s) {
  if (s.zoom && s.zoom !== '1' && s.zoom !== 'normal') return true;
  if (s.scale && s.scale !== 'none' && s.scale.split(/\s+/).some((v) => Math.abs(Number.parseFloat(v) - 1) > 1e-3)) return true;
  if (s.rotate && s.rotate !== 'none' && Number.parseFloat(s.rotate.trim().split(/\s+/).pop()) !== 0) return true;
  let depth = Math.abs(depthOf(s.translate)) > 1e-3;
  if (s.transform && s.transform !== 'none') {
    const m = /^matrix(3d)?\(([^)]+)\)$/.exec(s.transform);
    if (!m) return true;
    const v = m[2].split(',').map(Number);
    const off = (i, want) => Math.abs(v[i] - want) > 1e-3;
    if (!m[1]) {
      if (off(0, 1) || off(1, 0) || off(2, 0) || off(3, 1)) return true;
    } else {
      // Column-major: the linear part is the identity's and the perspective row is none at all (a far perspective's is
      // tiny, yet scales whatever is moved toward the viewer); only 12 to 14 move it.
      if ([0, 5, 10, 15].some((i) => off(i, 1)) || [1, 2, 4, 6, 8, 9].some((i) => off(i, 0))) return true;
      if (v[3] !== 0 || v[7] !== 0 || v[11] !== 0) return true;
      if (off(14, 0)) depth = true;
    }
  }
  return depth ? 'depth' : false;
}

/**
 * Whether a box is drawn at its CSS pixels: neither it nor anything holding it up to the document scales, rotates, skews
 * or zooms it, nor moves it toward the viewer under a perspective. Elsewhere its drawn box and the lengths its styles give
 * (tracks, gaps, padding) are in different units. `seen` keeps what was found of each element, for a walk that crosses
 * the same ones again.
 */
function drawnAsLaidOut(el, s = getComputedStyle(el), seen = null) {
  // Whether something below the element being looked at moves toward the viewer, in a 3D space reaching this element: a
  // perspective on it would scale that. A box that keeps its children flat (no preserve-3d) ends that space, drawing
  // what it holds onto itself unscaled.
  let deep = false;
  for (let e = el; e && e.nodeType === 1; e = PARENT.call(e)) {
    const es = e === el ? s : getComputedStyle(e);
    if (deep && es.perspective && es.perspective !== 'none') return false;
    if (deep && es.transformStyle !== 'preserve-3d') deep = false;
    let d = seen?.get(e);
    if (d === undefined) {
      d = distorts(es);
      seen?.set(e, d);
    }
    if (d === true) return false;
    if (d === 'depth') deep = true;
  }
  return true;
}

/** The elements a page lays out inline that still take a width and height of their own: a picture, a video and the like. */
const REPLACED = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'EMBED', 'OBJECT', 'SVG', 'svg']);
/**
 * An element's padding, border widths and margin in CSS pixels, by physical side. Null for a box with no padding
 * of its own to drag (laid out as its children, or an inline run of text), and for one whose sides are not where
 * the editor would draw them: set in vertical writing, or scaled, rotated or skewed by itself or what holds it. With
 * `sized`, where only what its component declares is dragged (a code component's part, #4900), an inline picture
 * counts too: its width and height are its own, as a block's are.
 */
export function spacingOf(el, sized = false) {
  const s = getComputedStyle(el);
  const inline = s.display === 'inline' && !(sized && REPLACED.has(el.tagName));
  if (s.display === 'contents' || inline || s.display === 'none' || s.writingMode !== 'horizontal-tb') return null;
  if (!drawnAsLaidOut(el, s)) return null;
  const n = (v) => {
    const x = Number.parseFloat(v);
    return Number.isFinite(x) ? x : 0;
  };
  const sides = (k, suffix = '') => ({
    top: n(s[`${k}Top${suffix}`]),
    right: n(s[`${k}Right${suffix}`]),
    bottom: n(s[`${k}Bottom${suffix}`]),
    left: n(s[`${k}Left${suffix}`])
  });
  return { padding: sides('padding'), border: sides('border', 'Width'), margin: sides('margin'), rtl: s.direction === 'rtl' };
}

const LAYOUT_ITEMS = 50;
const pxOf = (v) => {
  const x = Number.parseFloat(v);
  return Number.isFinite(x) ? x : 0;
};
const PX = /^\d+(\.\d+)?px$/;
const PCT = /^(\d+(\.\d+)?)%$/;
const isGrid = (display) => /(^|\s|-)grid$/.test(display);
/** The element that lays a box out, past any laid out as its children. */
function layoutParent(el) {
  let p = PARENT.call(el);
  while (p && getComputedStyle(p).display === 'contents') p = PARENT.call(p);
  return p;
}
/** A box's content width and height: inside its padding, border and scrollbar. */
const contentWidth = (el, s = getComputedStyle(el)) => Math.max(0, el.clientWidth - pxOf(s.paddingLeft) - pxOf(s.paddingRight));
const contentHeight = (el, s = getComputedStyle(el)) => Math.max(0, el.clientHeight - pxOf(s.paddingTop) - pxOf(s.paddingBottom));
/**
 * A computed gap in pixels: `normal` is none, a percentage is of the content box along it where that is set (a box as
 * tall as its content takes a percentage row gap as nothing while it works out its height); null for anything else.
 */
function usedGap(v, along) {
  if (v === 'normal') return 0;
  if (PX.test(v)) return pxOf(v);
  const m = PCT.exec(v);
  return m && along !== null ? (Number.parseFloat(m[1]) / 100) * along : null;
}
/**
 * Whether a box's height is set to a length rather than taken from its content, as a percentage row gap needs. A
 * percentage height counts as unset: it is one only where its container's height is set, which is not checked here.
 */
function setHeight(el) {
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get('height');
    return !!v && PX.test(String(v));
  } catch {
    return false;
  }
}
/**
 * A grid's resolved track sizes, in order, without the empty tracks as many as fit leaves at the end (they and their
 * gaps take no room); null for anything but a plain list of pixel sizes (line names left out), one too long to read,
 * or one with an empty track between others, whose gaps may or may not have collapsed with it.
 */
function trackSizes(text, max, keepEmpty = false) {
  const t = String(text);
  if (t.length > 4000) return null;
  const out = [];
  for (const part of t
    .replace(/\[[^\]]*\]/g, ' ')
    .trim()
    .split(/\s+/)) {
    if (!part) continue;
    if (!PX.test(part)) return null;
    out.push(Number.parseFloat(part));
    if (out.length > max * 2) return null;
  }
  // A grid's rows keep their empty tracks: a row a span adds can be as short as nothing, and no row gap collapses with it.
  if (keepEmpty) return out.length <= max ? out : null;
  while (out.length && out[out.length - 1] === 0) out.pop();
  return out.length <= max && !out.includes(0) ? out : null;
}

/** Positive resolved grid tracks, excluding auto-fit tracks that collapsed. A flex container
 * may retain grid-template-columns in computed style even though the value has no effect. */
export function visibleGridColumns(style) {
  if (!isGrid(style.display) || style.contentVisibility === 'hidden') return 0;
  return trackSizes(style.gridTemplateColumns, 24)?.length ?? 0;
}
/**
 * A box's children as it lays them out, in the page's order, past any laid out as their own children, leaving out
 * those taken out of the flow (which take no gap): at most `max`, looking at no more than four times that many
 * elements. Null for a box that holds more.
 */
function flowChildren(el, max) {
  const out = [];
  let looked = 0;
  const walk = (p) => {
    for (const c of childrenOf(p)) {
      if (++looked > max * 4) return false;
      const cs = getComputedStyle(c);
      if (cs.display === 'contents') {
        if (!walk(c)) return false;
      } else if (cs.display !== 'none' && !/^(absolute|fixed)$/.test(cs.position)) {
        out.push(c);
        if (out.length > max) return false;
      }
    }
    return true;
  };
  return walk(el) ? out : null;
}
/** Whether a computed margin is `auto`, as authored, rather than the length the page worked out for it. */
function autoMargin(el, prop) {
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get(prop);
    return !!v && String(v) === 'auto';
  } catch {
    return false;
  }
}

/** A box's border box, through the prototype: a form's control named "getBoundingClientRect" would hide the form's. */
const boxOf = (c) => Element.prototype.getBoundingClientRect.call(c);
/** A max size in pixels: Infinity for none, null where the page works it out from something it does not give. */
function capOf(cs, prop, basis) {
  const v = cs[prop];
  if (v === 'none') return Infinity;
  const m = PCT.exec(v);
  if (m) return basis === null ? Infinity : (Number.parseFloat(m[1]) / 100) * basis;
  return PX.test(v) ? pxOf(v) : null;
}

/** How far a size handle's try moves a box's edge, in CSS pixels. */
const TRY = 16;
/** How many copies of a box a try looks at: more than that, and it says nothing. */
const TRY_COPIES = 50;
/** The sheet the size handles try a box's sizes in, adopted by the page only while it tries one. */
let trySheet = null;
/** The sheet that holds every transition on the page still while a try runs (a box it moves can move others, and a
 *  container query can change what they hold), adopted beside it. */
let stillSheet = null;
/** The last try, by the box it tried, its selector and what it was tried against. { el, sel, key, out } */
let tried = null;
/** The transitions a try waited for, by their `finished` promise: each asks for the page's rects again once it ends,
 *  however it ends (played again from script, a transition has a new one). */
const awaited = new WeakSet();
const NOTHING = {
  width: null,
  maxWidth: null,
  height: null,
  minHeight: null,
  ratio: null,
  ratioLeast: null,
  shapeBy: null,
  // Not tried (see layoutReport's fitGrowth): undefined, unlike null, which says its width holds.
  padLeft: undefined,
  padRight: undefined,
  padBoth: undefined
};

/** The share of a box's growth one edge moved, as the size handles take it: 0, ½ or 1; null for anything else. */
const shareOf = (k) => (Math.abs(k) < 0.1 ? 0 : Math.abs(k - 0.5) < 0.1 ? 0.5 : Math.abs(k - 1) < 0.1 ? 1 : null);
/** What growing and shrinking a box found together: the one share both agree on, or the one that did anything. */
const agreed = (shrink, grow) => (shrink === undefined ? (grow ?? null) : grow === undefined ? shrink : shrink === grow ? shrink : null);
/** Whether a box scrolls what it holds, so the page keeps a place in it a try could move. */
const scrolls = (cs) => /(auto|scroll|hidden)/.test(`${cs.overflowX} ${cs.overflowY}`);
/** How far a box is scrolled from where it starts, and how far from where it ends, on each axis (right to left too). */
/**
 * How far trying a box (and the other `copies` a drag changes) may go before a box they sit in that the page keeps
 * scrolled would lose its place: how much narrower and shorter each may be made (narrowing a picture shortens it by its
 * `shape`, its height over its width, at least 1), and whether any wider. Inside a box scrolled down at all, none is
 * made wider, which can shorten what it holds by any amount, and none that wraps with others (in a wrapping row,
 * floated or inline), or sits in a box below it that does, is made narrower, which can bring a line up after it.
 * Inside one scrolled sideways, none is made wider (a box it centres moves what it holds back by half of it), nor
 * narrower than it has room for. The page itself is made longer while a box is tried, so only boxes inside it count,
 * and its own sideways scroll.
 */
function slackOf(copies, shape) {
  let x = scrollX !== 0 ? 0 : Infinity;
  let y = Infinity;
  const wraps = (c) => {
    const cs = getComputedStyle(c);
    if (cs.float !== 'none' || /^inline/.test(cs.display)) return true;
    const p = layoutParent(c);
    const ps = p && getComputedStyle(p);
    return !!ps && /(^|\s|-)flex$/.test(ps.display) && ps.flexWrap !== 'nowrap';
  };
  let down = false;
  let side = scrollX !== 0;
  let cramped = false;
  for (const c of copies) {
    // It, or a box it sits in below one scrolled down, wrapping with others: what it is in can bring a line up.
    const below = [c];
    let checked = 0;
    let loose = false;
    for (let p = PARENT.call(c); p && p !== document.documentElement; p = PARENT.call(p)) {
      if (scrolls(getComputedStyle(p))) {
        const at = scrollOf(p);
        if (at.x > 0) {
          x = Math.min(x, at.toX);
          side = true;
        }
        if (at.y > 0) {
          y = Math.min(y, at.toY);
          down = true;
          while (!loose && checked < below.length) loose = wraps(below[checked++]);
          if (loose) cramped = true;
        }
      }
      below.push(p);
    }
  }
  const n = copies.length;
  return {
    narrower: cramped ? 0 : Math.min(TRY, (x - 1) / n, (y - 1) / (n * shape)),
    shorter: Math.min(TRY, (y - 1) / n),
    // How much shorter all of them together may be made, for a try that finds how short they can be.
    room: y - 1,
    wider: !down && !side,
    scrolled: down || side
  };
}

function scrollOf(p) {
  const x = Math.abs(p.scrollLeft);
  const y = p.scrollTop;
  return { x, y, toX: p.scrollWidth - p.clientWidth - x, toY: p.scrollHeight - p.clientHeight - y };
}

/**
 * How far a box's left and top edges move as each of the sizes a size handle writes changes it (`width`, `max-width`,
 * `height`, `min-height`), each as a share of its growth: 0 where that edge holds, 1 where the opposite one does, ½
 * where both move half as far; null where growing and shrinking it disagree, it is moved some other way, or the size
 * does nothing to it. Found by trying it as a drag would show it: each size alone, on every copy a drag would change
 * (`desc`), a little smaller and (where it can be) larger, through a sheet of the size handles' own, measured and put
 * back in one task. So the page never paints it and no observer of the page sees it: its sheets are no element of
 * the page and are gone again after, no transition anywhere on the page starts or stops (none is tried while one is
 * under way; it is tried once they end), a box with a page of its own (an iframe) beside or inside it is never tried,
 * and no place the page keeps in a scrolled box moves (the page is longer while it is tried, a box in one scrolled to
 * near its end is not made shorter, nor wider in one scrolled down at all, and a box that is scrolled itself, or holds
 * one that is, is not tried). Tried again only when the box, where it sits in its container, how that lays it out,
 * the viewport or the page's revision changes; while a drag is shown, never.
 */
function shiftsOf(el, desc) {
  const sel = boxSelectorOf(desc);
  const r0 = boxOf(el);
  const parent = layoutParent(el);
  const pr = parent ? boxOf(parent) : null;
  const ps = parent ? getComputedStyle(parent) : null;
  // While a drag shows, the box is as the drag made it: what it was tried as before stands, for the same copies alone.
  if (spacingShown.size) return tried && tried.el === el && tried.sel === sel ? tried.out : NOTHING;
  const copies = [...document.querySelectorAll(sel)];
  if (!copies.includes(el) || copies.length > TRY_COPIES) return NOTHING;
  const shape = Math.max(1, r0.height / Math.max(1, r0.width));
  const slack = slackOf(copies, shape);
  // Copies of different sizes, each tried at one size, change by different amounts (a code component's part marked on
  // boxes of more than one size): inside a box the page keeps scrolled, they are not tried.
  const alike = (c) => {
    const b = boxOf(c);
    return Math.abs(b.width - r0.width) <= 1 && Math.abs(b.height - r0.height) <= 1;
  };
  if (slack.scrolled && !copies.every(alike)) return NOTHING;
  // All of them, as tall as they are: the most the try that makes them as short as they can be takes from the page.
  const all = copies.reduce((sum, c) => sum + boxOf(c).height, 0);
  const deep = slack.room >= all;
  const key = [
    sel,
    bridge.revision,
    innerWidth,
    innerHeight,
    r0.width,
    r0.height,
    pr ? [pr.width, pr.height, r0.left - pr.left, r0.top - pr.top] : '',
    ps ? [ps.display, ps.flexDirection, ps.flexWrap, ps.justifyContent, ps.alignItems] : '',
    // How far it could be tried: scrolled away from the end of a box it sits in, it is tried again.
    [Math.floor(slack.narrower), Math.floor(slack.shorter), slack.wider, deep]
  ].join('|');
  if (tried && tried.el === el && tried.key === key) return tried.out;
  const keep = (out) => {
    tried = { el, sel, key, out };
    return out;
  };
  // A box with a page of its own inside it, or beside it where the box's size changes theirs, would be told of the try.
  const framed = 'iframe,frame,object,embed';
  for (const c of copies) {
    const p = layoutParent(c);
    const shares = p && /(^|\s|-)(flex|grid)$/.test(getComputedStyle(p).display);
    const holds = (x) => !!x && Element.prototype.querySelector.call(x, framed) !== null;
    if (holds(c) || (shares && holds(p))) return keep(NOTHING);
  }
  // A box scrolled itself, or holding one that is, could lose its place to any change of its size (what it holds can
  // be sized from it, as a carousel's slides are), and so could one beside it in a row or grid they share: it is not
  // tried while one is.
  const scrolled = (x) => x.scrollTop !== 0 || x.scrollLeft !== 0;
  const holdsScrolled = (x) => Array.prototype.some.call(Element.prototype.getElementsByTagName.call(x, '*'), scrolled);
  for (const c of copies) {
    const p = layoutParent(c);
    const shares = p && /(^|\s|-)(flex|grid)$/.test(getComputedStyle(p).display);
    if (scrolled(c) || holdsScrolled(shares ? p : c)) return NOTHING;
  }
  // A transition under way anywhere on the page (paused too) would be cut short by the try: it is tried once they end.
  const eases = (a) => typeof CSSTransition === 'function' && a instanceof CSSTransition && a.playState !== 'finished';
  const under = document.getAnimations().filter(eases);
  if (under.length) {
    const again = () => scheduleRects();
    for (const a of under) {
      const ends = a.finished;
      if (awaited.has(ends)) continue;
      awaited.add(ends);
      ends.then(again, again);
    }
    return NOTHING;
  }
  // The page is made longer while a box is tried, by more than all its copies made shorter could take from it.
  const roomY = TRY * (copies.length + 1) * shape;
  const doc = document;
  trySheet ??= new CSSStyleSheet();
  if (!stillSheet) {
    stillSheet = new CSSStyleSheet();
    // As strong as the token preview's hold, which beats a part's own transitions marked important.
    stillSheet.replaceSync(`${HOLD}{transition:none!important}html{overflow-anchor:none!important}`);
  }
  const cs = getComputedStyle(el);
  // Its side padding as it is, read before any try: the style read is live, and a try's sheet changes it.
  const pad0 = { left: pxOf(cs.paddingLeft), right: pxOf(cs.paddingRight) };
  const inside = (a, b) =>
    cs.boxSizing === 'content-box'
      ? pxOf(cs[`padding${a}`]) + pxOf(cs[`padding${b}`]) + pxOf(cs[`border${a}Width`]) + pxOf(cs[`border${b}Width`])
      : 0;
  // Longer still by all of them, for the try that makes them as short as they can be.
  const longer = roomY + innerHeight + all;
  // A try's share, and whether the box changed by just what was asked (where its container squeezes or stretches it,
  // a drag's size is not the size it shows).
  const tryAt = (decl, d, across) => {
    trySheet.replaceSync(`html{padding-bottom:${longer}px!important}${sel}{${decl}!important}`);
    const r = boxOf(el);
    const grew = across ? r.width - r0.width : r.height - r0.height;
    // A size that (nearly) does nothing says nothing.
    if (Math.abs(grew) < Math.abs(d) / 4) return undefined;
    return { share: shareOf(-(across ? r.left - r0.left : r.top - r0.top) / grew), exact: Math.abs(grew - d) <= 1 };
  };
  const at = (prop, from, extra, d, across) => tryAt(`${prop}:${Math.max(0, from + d - extra)}px`, d, across);
  // What both ways found: nothing where neither changed it by just what was asked, so a drag would not show its size.
  const both = (shrink, grow) => {
    if ((shrink || grow) && !shrink?.exact && !grow?.exact) return null;
    return agreed(shrink?.share, grow?.share);
  };
  // As far as the boxes it sits in leave room for, and its min width: a try too small to tell anything by is not made.
  const fit = (room) => (room >= 4 ? -room : 0);
  const minW = cs.minWidth === 'auto' ? 0 : capOf(cs, 'minWidth', parent ? contentWidth(parent) : null);
  const least = minW === null || minW === Infinity ? 0 : minW + inside('Left', 'Right');
  const narrower = fit(Math.min(slack.narrower, r0.width / 2, r0.width - least));
  const shorter = fit(Math.min(slack.shorter, r0.height / 2));
  try {
    doc.adoptedStyleSheets.push(stillSheet, trySheet);
    // Wider only where its container has room for it to be: a size handle never makes it wider than that.
    // An auto margin gives way to it.
    const margin = (side) => (autoMargin(el, `margin-${side}`) ? 0 : pxOf(cs[`margin${side === 'left' ? 'Left' : 'Right'}`]));
    const wider = parent ? contentWidth(parent) - (r0.width + margin('left') + margin('right')) : 0;
    const across = (prop) =>
      both(
        r0.width > 1 && narrower ? at(prop, r0.width, inside('Left', 'Right'), narrower, true) : undefined,
        wider > 1 && slack.wider ? at(prop, r0.width, inside('Left', 'Right'), Math.min(TRY, wider), true) : undefined
      );
    const down = (prop) =>
      both(
        r0.height > 1 && shorter ? at(prop, r0.height, inside('Top', 'Bottom'), shorter, false) : undefined,
        at(prop, r0.height, inside('Top', 'Bottom'), TRY, false)
      );
    // What keeps its shape as its width changes: its width alone (its picture's shape, or a ratio of its own), a ratio
    // written with it, or neither (its container, or a min or max height, holds its height). Its content box's shape.
    // Tried narrower and wider, as far as it can be: its shape is kept where either keeps it (a min height can stop
    // it one way, which the corner then never goes), judged by the width the page gives it, not the one asked for.
    const shapeBy = () => {
      const [ex, ey] = [inside('Left', 'Right'), inside('Top', 'Bottom')];
      const [w, h] = [r0.width - ex, r0.height - ey];
      if (!(w > 2) || !(h > 0)) return null;
      const ways = [
        ...(narrower && w > 2 ? [Math.max(narrower, -w / 2)] : []),
        ...(wider > 1 && slack.wider ? [Math.min(TRY, wider)] : [])
      ];
      const keeps = (more) =>
        ways.some((d) => {
          trySheet.replaceSync(`html{padding-bottom:${longer}px!important}${sel}{width:${w + d}px!important${more}}`);
          const r = boxOf(el);
          // Where its shape would move its height less than 2px, a try cannot tell it from a height that holds.
          const by = (h * (r.width - r0.width)) / w;
          return Math.abs(by) >= 2 && Math.abs(r.height - r0.height - by) <= 0.5 + Math.abs(by) / 20;
        });
      return keeps('') ? 'width' : keeps(`;aspect-ratio:${w}/${h}!important`) ? 'ratio' : null;
    };
    // Which way its bottom goes as a shape of its own makes it taller or shorter at the width it has (#4900): an aspect
    // ratio taken over the box its box-sizing names, as the page takes one.
    const ratio = () => {
      const [ex, ey] = cs.boxSizing === 'content-box' ? [inside('Left', 'Right'), inside('Top', 'Bottom')] : [0, 0];
      const [w, h] = [r0.width - ex, r0.height - ey];
      if (!(w > 2) || !(h > 1)) return { rise: null, least: null };
      const shaped = (d) => tryAt(`aspect-ratio:${w}/${Math.max(1, h + d)}`, d, false);
      const rise = both(shorter ? shaped(Math.max(shorter, 1 - h)) : undefined, shaped(TRY));
      if (rise === null || rise === undefined) return { rise: null, least: null };
      // How short a shape of its own can make it: asked as flat as it can be, it stops where what it holds (an aspect
      // ratio's automatic minimum), its min height, padding and border, or its container keep it. Down to there it must
      // show just the height a shape asks (not where its container shares out the height it gives up, as a column of
      // boxes that grow or rows that stretch do), tried at three heights between; and a box it sits in must leave room
      // to try it so. A box that grows down a column can share out height below the last of those tries: it only grows.
      // Otherwise, as tall as it is.
      const grows = !!ps && /(^|\s|-)flex$/.test(ps.display) && /^column/.test(ps.flexDirection) && pxOf(cs.flexGrow) > 0;
      if (!deep || grows) return { rise, least: r0.height };
      const edges = r0.height - h;
      const tall = (hh) => {
        trySheet.replaceSync(`html{padding-bottom:${longer}px!important}${sel}{aspect-ratio:${w}/${hh}!important}`);
        return boxOf(el).height;
      };
      const least = tall(1);
      const shows = (k) => {
        const asked = least + ((r0.height - least) * k) / 4;
        return Math.abs(tall(asked - edges) - asked) <= 1;
      };
      return { rise, least: r0.height - least < 4 || (shows(1) && shows(2) && shows(3)) ? least : r0.height };
    };
    // As its side padding grows: whether its width does too (a box as wide as what it holds: a button), and then which
    // share of the growth goes to its left (0: its left holds, ½: it stays centred); null where its width holds.
    // Both sides at once, as a pair (paddingInline) writes them, too. Undefined where the try tells nothing (no room
    // to try it wider, or it moved some other way): layoutReport then reads it from how its container lays it out.
    const padding = (sides) => {
      if (!(wider >= TRY * sides.length && slack.wider)) return undefined;
      const decls = sides.map((side) => `padding-${side}:${pad0[side] + TRY}px!important`).join(';');
      trySheet.replaceSync(`html{padding-bottom:${longer}px!important}${sel}{${decls}}`);
      const r = boxOf(el);
      const grew = r.width - r0.width;
      if (Math.abs(grew) < 0.5) return null;
      return Math.abs(grew - TRY * sides.length) <= 1 ? (shareOf(-(r.left - r0.left) / grew) ?? undefined) : undefined;
    };
    const shaping = ratio();
    const found = {
      width: across('width'),
      maxWidth: across('max-width'),
      height: down('height'),
      minHeight: down('min-height'),
      ratio: shaping.rise,
      ratioLeast: shaping.least,
      shapeBy: shapeBy()
    };
    // Last, so a box its padding widens past its scroller's end moves nothing the tries above measure from.
    return keep({ ...found, padLeft: padding(['left']), padRight: padding(['right']), padBoth: padding(['left', 'right']) });
  } finally {
    // Back as it was, with nothing animating back: its sizes first, with transitions still held, then the sheets gone,
    // whatever the page made reading it do.
    try {
      trySheet.replaceSync('');
      boxOf(el);
    } finally {
      const list = doc.adoptedStyleSheets;
      for (const x of [trySheet, stillSheet]) {
        const i = list.lastIndexOf(x);
        if (i >= 0) list.splice(i, 1);
      }
    }
  }
}

/** What trying a box found, or nothing where the page made trying it fail: the rest of its report stands either way. */
function triedOf(el, desc) {
  try {
    return shiftsOf(el, desc);
  } catch {
    return NOTHING;
  }
}

/** Whether a box's height is `auto` as authored, so its content (or a min height) sizes it. */
function autoHeight(el) {
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get('height');
    return !!v && String(v) === 'auto';
  } catch {
    return false;
  }
}

/**
 * A grid's tracks along one axis as boxes along it, `[from, size]` in frame pixels in track order (the first on the
 * right of a right-to-left grid's columns), from the content box's `start` to `end`. Null where they cannot be placed
 * for certain: a gap worked out with calc(), or spare room that alignment spreads or centres.
 */
function placeTracks(sizes, gap, start, end, packed, reverse) {
  if (!sizes || !sizes.length || gap === null) return null;
  const total = sizes.reduce((a, b) => a + b, 0) + gap * (sizes.length - 1);
  if (!packed && Math.abs(total - (end - start)) > 1) return null;
  let at = 0;
  return sizes.map((size) => {
    const from = reverse ? end - at - size : start + at;
    at += size + gap;
    return [from, size];
  });
}
/**
 * A grid item's placement value as computed: a line number, `span N`, a name (`named`: an area's, or a line's an area
 * gives, such as `aside-start`), or nothing either says (auto).
 */
function placeValue(v) {
  const t = String(v).trim();
  const span = /^span (\d+)$/.exec(t);
  if (span) return { span: Number(span[1]) };
  if (/^-?\d+$/.test(t)) return { line: Number(t) };
  // An area's line, `lead` or `lead-start`; `raw` keeps the whole name for an area whose name ends in -start or -end.
  return t && t !== 'auto' ? { named: t.replace(/-(start|end)$/, ''), raw: t } : {};
}
/**
 * Each named area's first and last track along one axis (`rows` false: columns), from a grid's computed
 * grid-template-areas (`"lead lead aside" "body quote aside"`), counted from 1. Empty for none.
 */
function areaSpans(text, rows) {
  const out = new Map();
  const lines = String(text).match(/"[^"]*"/g) ?? [];
  lines.forEach((line, r) =>
    line
      .slice(1, -1)
      .trim()
      .split(/\s+/)
      .forEach((name, c) => {
        if (!name || /^\.+$/.test(name)) return;
        const at = rows ? r + 1 : c + 1;
        const was = out.get(name);
        out.set(name, was ? [Math.min(was[0], at), Math.max(was[1], at)] : [at, at]);
      })
  );
  return out;
}
/**
 * The tracks an item covers along one axis, `[first, count]` with tracks counted from 1. Its own lines say where they
 * can (a line to start or end on, with a span or the other line): a line counted from the end is not read, as the
 * tracks measured here may include implicit ones past the explicit grid's last line. Otherwise its span (the start's
 * where both give one, as CSS takes it) is placed where its box sits: the one run of that many tracks that its box
 * fills exactly, or failing that the one run that holds its box. Null where none or several do.
 */
function coveredTracks(tracks, lo, hi, startValue, endValue, areas = new Map()) {
  const n = tracks.length;
  const s = placeValue(startValue);
  const e = placeValue(endValue);
  const edge = (i) => ({ lo: tracks[i - 1][0], hi: tracks[i - 1][0] + tracks[i - 1][1] });
  const run = (first, count) => {
    const a = edge(first);
    const b = edge(first + count - 1);
    return { from: Math.min(a.lo, b.lo), to: Math.max(a.hi, b.hi) };
  };
  // A run its lines give meets its box (which may overflow it), or the tracks measured are not the ones its lines
  // count (implicit ones before them).
  const ok = (first, count) => {
    if (!(first >= 1 && count >= 1 && first + count - 1 <= n)) return null;
    const { from, to } = run(first, count);
    return Math.min(to, hi) - Math.max(from, lo) > (hi - lo > 1 ? 0.5 : -1) ? [first, count] : null;
  };
  const fills = (first, count) => {
    const { from, to } = run(first, count);
    return Math.abs(from - lo) <= 1 && Math.abs(to - hi) <= 1;
  };
  // A named area's lines are where the grid's own areas put them (#5940), whatever size its box is; a line or span set
  // beside it moves the edge it names. A name the grid's areas do not give is read from the box, as below.
  const area = (p) => (p.raw && areas.has(p.raw) ? areas.get(p.raw) : p.named ? areas.get(p.named) : undefined);
  const startLine = area(s) ? area(s)[0] : s.line > 0 ? s.line : null;
  const areaLast = area(e) ? area(e)[1] : null;
  if (area(s) && !e.named && !e.line && !e.span) return ok(startLine, 1);
  if (area(s) || areaLast !== null) {
    // An area's end line is after its last track; a start line at or past it is one track (coincident) or swapped.
    if (startLine !== null && areaLast !== null)
      return startLine <= areaLast
        ? ok(startLine, areaLast - startLine + 1)
        : startLine === areaLast + 1
          ? ok(startLine, 1)
          : ok(areaLast + 1, startLine - areaLast - 1);
    if (startLine !== null && e.span) return ok(startLine, e.span);
    // A line at or before the start: CSS swaps reversed lines and takes one track for coincident ones.
    if (startLine !== null && e.line > 0)
      return e.line > startLine
        ? ok(startLine, e.line - startLine)
        : e.line === startLine
          ? ok(startLine, 1)
          : ok(e.line, startLine - e.line);
    if (s.span && areaLast !== null) return ok(areaLast - s.span + 1, s.span);
  }
  if (s.line > 0 && e.span) return ok(s.line, e.span);
  if (s.line > 0 && e.line > 0) return ok(Math.min(s.line, e.line), Math.max(1, Math.abs(e.line - s.line)));
  // Full width's last line, counted from the end of the explicit grid, which implicit columns may follow: the tracks
  // measured where its box fills them or no fewer, none where a shorter run fits its box as well.
  if (s.line > 0 && e.line < 0) {
    const all = n + 2 + e.line - s.line;
    if (all >= 1 && s.line + all - 1 <= n && fills(s.line, all)) return [s.line, all];
    for (let count = 1; count < all; count++) if (fills(s.line, count)) return null;
    return ok(s.line, all);
  }
  if (s.line > 0 && !e.line && !e.named) return ok(s.line, 1);
  if (s.span && e.line > 0) return ok(e.line - s.span, s.span);
  if (!s.line && !s.span && !s.named && e.line > 0) return ok(e.line - 1, 1);
  const runs = (count) => {
    const filled = [];
    const holds = [];
    for (let f = 1; f + count - 1 <= n; f++) {
      const { from, to } = run(f, count);
      if (fills(f, count)) filled.push(f);
      if (from <= lo + 1 && to >= hi - 1) holds.push(f);
    }
    return filled.length === 1 ? filled[0] : holds.length === 1 ? holds[0] : null;
  };
  // A span both ways, or a line counted from the end (Full width's): the span is the run its box fills. A named area
  // may cover any number of tracks (#5940): like a line from the end, the tracks its box covers say how many.
  const count = s.span ?? e.span ?? (s.line < 0 || e.line < 0 || s.named || e.named ? null : 1);
  if (count !== null) {
    const first = runs(count);
    return first === null ? null : ok(first, count);
  }
  const covers = tracks.flatMap(([from, size], i) => (Math.min(hi, from + size) - Math.max(lo, from) > 1 ? [i + 1] : []));
  if (!covers.length) return null;
  const first = Math.min(...covers);
  const last = Math.max(...covers);
  return runs(last - first + 1) === first ? ok(first, last - first + 1) : null;
}

/**
 * What the span handles need of a grid item, in CSS pixels: the grid's columns and rows as they are laid out now, and
 * the ones the item covers. Null for a grid whose tracks cannot be placed for certain (see `placeTracks`, `trackSizes`).
 */
function gridCell(el, s, box, parent, ps) {
  // Taken out of the flow, it is no grid's item: its lines are not where the grid's would place it.
  if (ps.contentVisibility === 'hidden' || /^(absolute|fixed)$/.test(s.position)) return null;
  const pr = rectOf(parent);
  if (!pr) return null;
  // Tracks scroll with what the grid holds: its scrolled origin, as the item's box is measured.
  const x = pr.x + parent.clientLeft + pxOf(ps.paddingLeft) - parent.scrollLeft;
  const y = pr.y + parent.clientTop + pxOf(ps.paddingTop) - parent.scrollTop;
  const w = contentWidth(parent, ps);
  const h = contentHeight(parent, ps);
  const packed = (v) =>
    /^((un)?safe )?(normal|stretch|start|flex-start)$/.test(v) ||
    (v === 'left' && ps.direction !== 'rtl') ||
    (v === 'right' && ps.direction === 'rtl');
  const rtl = ps.direction === 'rtl';
  // Up to 24: a grid that matches the site's (#4902) has as many columns as the site.
  const cols = placeTracks(trackSizes(ps.gridTemplateColumns, 24), usedGap(ps.columnGap, w), x, x + w, packed(ps.justifyContent), rtl);
  const rowGap = usedGap(ps.rowGap, setHeight(parent) ? h : null);
  const rows = placeTracks(trackSizes(ps.gridTemplateRows, LAYOUT_ITEMS, true), rowGap, y, y + h, packed(ps.alignContent), false);
  if (!cols || !rows) return null;
  const col = coveredTracks(cols, box.x, box.x + box.width, s.gridColumnStart, s.gridColumnEnd, areaSpans(ps.gridTemplateAreas, false));
  // Empty rows at the end may be an auto-fit grid's collapsed ones, gutters and all: where its rows are ambiguous with
  // them, they are read without them. Rows a span would add are placed from the grid's own size and gap.
  let last = rows.length;
  while (last > 1 && rows[last - 1][1] === 0) last--;
  const areaRows = areaSpans(ps.gridTemplateAreas, true);
  const row = (rowsOf) => coveredTracks(rowsOf, box.y, box.y + box.height, s.gridRowStart, s.gridRowEnd, areaRows);
  const placed = row(rows) ?? (last < rows.length ? row(rows.slice(0, last)) : null);
  if (!col || !placed) return null;
  rows.length = Math.max(last, placed[0] + placed[1] - 1);
  // The size of a row a span adds past the last, where the grid gives its added rows one size in pixels.
  const autoRow = PX.test(String(ps.gridAutoRows).trim()) ? pxOf(ps.gridAutoRows) : null;
  return { cols, rows, col, row: placed, rtl, rowGap, autoRow };
}

/**
 * The parts of the selected placement a split handle names (bridge.handleParts), each where it first shows: its box,
 * which way its text runs, and, for a grid, its columns (in track order, as gridCell gives a grid item's). The editor
 * draws a divider between two of them from these, and snaps it to the grid's lines. A part scaled, rotated, skewed or
 * zoomed, by itself or what holds it (a scroll motion's scale kept running in code), is reported `distorted` and no
 * more: its box is drawn at another size than its tracks and gaps, so no divider that names it could stand on its lines.
 */
export function handlePartsReport(desc, ids) {
  const out = {};
  const seen = new Map();
  for (const id of ids) {
    // In the copy of the placement selected (a repeated page's row), its first element that shows.
    const el = findAll({ ...desc, part: id, partItem: '' }).find((e) => rectOf(e));
    const part = el ? handlePartOf(el, seen) : null;
    if (part) out[id] = part;
  }
  return out;
}

/** One element a handle names, measured as handlePartsReport reports it; null where it lays out no box. */
function handlePartOf(el, seen) {
  const box = rectOf(el);
  if (!box) return null;
  const s = getComputedStyle(el);
  if (!drawnAsLaidOut(el, s, seen)) return { box, rtl: s.direction === 'rtl', distorted: true };
  const part = { box, rtl: s.direction === 'rtl' };
  const grid = isGrid(s.display);
  if ((grid || /(^|\s|-)flex$/.test(s.display)) && s.contentVisibility !== 'hidden') {
    const x = box.x + el.clientLeft + pxOf(s.paddingLeft) - el.scrollLeft;
    const w = contentWidth(el, s);
    const gap = usedGap(s.columnGap, w);
    // The row the two parts share and the gap between them, for a split that divides what is left after the gap.
    part.inner = { x, width: w };
    if (gap !== null) part.gap = gap;
    if (grid) {
      const packed = /^((un)?safe )?(normal|stretch|start|flex-start)$/.test(s.justifyContent);
      const cols = placeTracks(trackSizes(s.gridTemplateColumns, 24), gap, x, x + w, packed, part.rtl);
      if (cols) part.cols = cols;
    }
  }
  return part;
}

/**
 * Whether a repeated part shows in its row: it lays out a box, and is painted (not visibility: hidden). One laid out as
 * its children (display: contents) has no box of its own to ask, and shows where one of them does.
 */
function rowPartShows(el) {
  if (!rectOf(el)) return false;
  if (getComputedStyle(el).display === 'contents') return [...CHILDREN.call(el)].some(rowPartShows);
  return Element.prototype.checkVisibility?.call(el, { visibilityProperty: true }) !== false;
}
// The elements' own accessors: a form control named like one ("contains", "children") shadows it on its form.
const CHILDREN = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
const holds = (p, x) => Node.prototype.contains.call(p, x);

/**
 * The rows of the selected placement that its splits between two repeated parts stand in (bridge.handleRows), by the
 * two parts' IDs joined with a comma: for each, the two parts as they show in one item of their list, and the box that
 * lays both out, measured as handlePartsReport measures a part. The item asked for (`item`, as partDesc names it) when
 * it is one, else the first item, in the page's order, where both show; none where the item asked for does not show
 * both. The two are one item's by the item class the page gives each: a list it names no items for (a computed one, worked
 * out from a collection) has no row to measure. `asked` echoes the item asked for, `item` the one measured, `holderPart` the part
 * the box laying them out is (and `holderItem` its own item, where it repeats too).
 */
export function handleRowsReport(desc, rows) {
  const out = {};
  const seen = new Map();
  // The copy of the placement selected (a repeated page's row), whatever in it is selected.
  const place = { ctx: desc.ctx, node: desc.node, items: typeof desc.items === 'string' ? desc.items : '' };
  for (const row of rows) {
    const [a, b] = row.between;
    const key = `${a},${b}`;
    if (Object.hasOwn(out, key)) continue;
    const all = (part) => findAll({ ...place, part }).filter((e) => partOwner(e));
    // The second part's copies that show, by placement and the item the page names for each, read once.
    const seconds = new Map();
    for (const e of all(b)) {
      const owner = partOwner(e);
      const item = partItemOf(e, owner, b);
      if (!item || !rowPartShows(e)) continue;
      if (!seconds.has(owner)) seconds.set(owner, new Map());
      if (!seconds.get(owner).has(item)) seconds.get(owner).set(item, e);
    }
    for (const ea of all(a)) {
      const owner = partOwner(ea);
      const item = partItemOf(ea, owner, a);
      if (!item || (row.item && item !== row.item)) continue;
      const eb = seconds.get(owner)?.get(item);
      if (!eb || !rowPartShows(ea)) continue;
      const pa = handlePartOf(ea, seen);
      const pb = handlePartOf(eb, seen);
      if (!pa || !pb) continue;
      // The box laying the two out within the placement: none where they sit in different boxes, or it lays out no box.
      const holder = layoutParent(ea);
      const shared = holder && holder === layoutParent(eb) && holds(owner, holder) ? holder : null;
      const ph = shared ? handlePartOf(shared, seen) : null;
      // The part it is, where its author marked one: its own styles may lay the row out instead.
      const marked = ph && partOwner(shared) === owner ? partDesc(shared) : null;
      out[key] = {
        a: pa,
        b: pb,
        ...(ph ? { holder: ph } : {}),
        ...(marked?.part ? { holderPart: marked.part } : {}),
        ...(marked?.part && marked.partItem ? { holderItem: marked.partItem } : {}),
        ...(item ? { item } : {}),
        asked: row.item
      };
      break;
    }
  }
  return out;
}

/** Marks a code part's copies carry while an edge handle shows or tries its variable on them as a save would. */
const EDGE_MARK = 'data-so-edge';
const EDGE_TRY = 'try';
/**
 * How strong the site's stylesheet writes a placement's own rule for a part ({ times, important }: the generator's
 * overrideWeight), or null: the rule repeats the part's override class `times` times, which a mark as many times
 * matches (an attribute weighs as a class).
 */
function edgeWeight(w) {
  const times = w && typeof w === 'object' ? Number(w.times) : NaN;
  return Number.isSafeInteger(times) && times > 0 && times <= 8 ? { times, important: w.important === true } : null;
}
const edgeSelector = (token, times) => `[${EDGE_MARK}~="${CSS.escape(token)}"]`.repeat(times);
/** Mark `els` with `token`, and only those: an element no longer among them loses it. */
function markEdge(els, token) {
  for (const el of els) {
    const now = (el.getAttribute(EDGE_MARK) || '').split(' ').filter(Boolean);
    if (!now.includes(token)) el.setAttribute(EDGE_MARK, [...now, token].join(' '));
  }
  unmarkEdge(token, new Set(els));
}
function unmarkEdge(token, keep) {
  for (const el of document.querySelectorAll(`[${EDGE_MARK}~="${CSS.escape(token)}"]`)) {
    if (keep && keep.has(el)) continue;
    const rest = (el.getAttribute(EDGE_MARK) || '').split(' ').filter((t) => t && t !== token);
    if (rest.length) el.setAttribute(EDGE_MARK, rest.join(' '));
    else el.removeAttribute(EDGE_MARK);
  }
}
/** The stylesheets of the edge previews shown, which a try goes after. */
const EDGE_SHEET = 'data-so-edge-sheet';
/**
 * Put a rule as strong as a saved one where the saved one is: right after the site's stylesheet and the previews already
 * shown there, so it beats them and every stylesheet after still beats it, as it would the save. Last in <head> on a
 * page without one.
 */
function afterSite(el) {
  let at = [...document.querySelectorAll(SITE_SHEET)].pop();
  if (!at) return void document.head.append(el);
  while (
    at.nextElementSibling &&
    at.nextElementSibling !== el &&
    at.nextElementSibling.matches(`style[data-so-style-preview], style[${EDGE_SHEET}]`)
  )
    at = at.nextElementSibling;
  at.after(el);
}

/**
 * Where the box of part `edge` of the selected placement stands with the variable `css`, set on part `owner`, at each of
 * `values` (an edge handle's, renderer/src/lib/variable-edge.ts): tried on the page and put back within one task, so no
 * value tried is ever painted, and whatever preview is shown stays. A theme may turn the value into the box's place
 * however it likes (a calc(), a site style), and a placement's own styles may pin it: only the page can say where it
 * goes. Transitions are held across the placement while it tries, and its own value is read again before they are let
 * go, so nothing animates from a value tried. Null where the part is not shown, or while a transition is under way in
 * the placement (holding it would cut it short); null for a value that draws it scaled, rotated or zoomed, where its box
 * is not where its side is, or that scrolls a box round the side (it moved with the scroll, not the value).
 *
 * Each value is tried as strong as the placement's own saved rule for the part (`weight`, see edgeWeight), right after the
 * site's stylesheet and the previews shown there (a drag's own among them, which it so beats): what would beat a value
 * saved (a site style marked important, on any copy) beats the value tried, and the side is seen not to move. The first
 * box is the side as the page shows it before any value is tried.
 */
export function tryHandleEdge(desc, owner, edge, css, values, weight) {
  const w = edgeWeight(weight);
  if (!w || !desc || typeof desc.ctx !== 'string' || typeof desc.node !== 'string') return null;
  if (typeof owner !== 'string' || typeof edge !== 'string' || !owner || !edge || !PART_VARIABLE.test(String(css))) return null;
  const list = Array.isArray(values) ? values.filter((v) => typeof v === 'number' && Number.isFinite(v)).slice(0, 64) : [];
  const place = { ctx: desc.ctx, node: desc.node, items: typeof desc.items === 'string' ? desc.items : '' };
  // Measured on the copy selected (a repeated page's row), tried on every copy, as a drag's preview shows.
  const el = findAll({ ...place, part: edge, partItem: '' }).find((e) => rectOf(e));
  if (!el || !list.length) return null;
  const every = { ...place, items: '' };
  const root = boxSelectorOf(every);
  const copies = Array.from(document.querySelectorAll(root));
  const eases = (a) => typeof CSSTransition === 'function' && a instanceof CSSTransition && a.playState !== 'finished';
  const within = (a) => {
    const t = a.effect && a.effect.target;
    return !!t && copies.some((c) => c.contains(t));
  };
  if (document.getAnimations().some((a) => eases(a) && within(a))) return null;
  const still = document.createElement('style');
  const tried = document.createElement('style');
  still.setAttribute('data-so-spacing', '');
  tried.setAttribute('data-so-spacing', '');
  // Pseudo-elements too: a ::before the variable sizes moves the side as surely as the part's own box.
  still.textContent = [root, `${root} *`, `${root}::before`, `${root}::after`, `${root} *::before`, `${root} *::after`]
    .join(',')
    .concat('{transition:none !important}');
  const owners = findAll({ ...every, part: owner, partItem: '' });
  // A value tried that shortens what a box scrolls clamps its scroll: the boxes round the side and in every copy tried
  // (and the page) are put back as they were before each value is read, and one read with a box round the side (or the
  // page) still moved is not read at all.
  const boxes = new Set();
  for (const c of [el, ...owners]) {
    for (let e = c; e; e = PARENT.call(e)) boxes.add(e);
    for (const e of c.getElementsByTagName('*')) boxes.add(e);
  }
  const scrolled = [...boxes].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft, e.contains(el)]);
  const [wx, wy] = [scrollX, scrollY];
  const moved = () =>
    scrollX !== wx || scrollY !== wy || scrolled.some(([e, top, left, round]) => round && (e.scrollTop !== top || e.scrollLeft !== left));
  const restore = () => {
    for (const [e, top, left] of scrolled) if (e.scrollTop !== top || e.scrollLeft !== left) e.scrollTo({ left, top, behavior: 'instant' });
    if (scrollX !== wx || scrollY !== wy) scrollTo({ left: wx, top: wy, behavior: 'instant' });
  };
  document.head.append(still);
  markEdge(owners, EDGE_TRY);
  afterSite(tried);
  const sel = edgeSelector(EDGE_TRY, w.times);
  const out = [];
  try {
    // The page as it is, with transitions held, so the first value tried starts none.
    const now = rectOf(el);
    out.push(now && drawnAsLaidOut(el) ? { x: now.x, y: now.y, width: now.width, height: now.height } : null);
    for (const v of list) {
      tried.textContent = `${sel}{${css}:${v}${w.important ? ' !important' : ''}}`;
      // Each value read at the scroll the page had, where it still allows it.
      restore();
      const box = rectOf(el);
      const shifted = moved();
      out.push(box && !shifted && drawnAsLaidOut(el) ? { x: box.x, y: box.y, width: box.width, height: box.height } : null);
    }
  } finally {
    tried.remove();
    unmarkEdge(EDGE_TRY);
    rectOf(el);
    still.remove();
    restore();
  }
  return out;
}

/**
 * Where trying it told nothing, the share of its growth a box's left edge takes as its side padding grows, from how
 * its container lays it out: null where its width holds (a border box its container stretches, grows, or sizes, or one
 * at its max width), else 0 where its left holds, 1 its right, ½ where it stays centred. A box as wide as what it holds
 * (a button in a row, a flex item that does not grow, a box sized fit-content, inline, floated, positioned from one
 * side), or one whose width sizes its content box, keeps the side its container packs it to, or its auto margins put it
 * on; `measured` (how its width moved it, where that was tried) says it for certain.
 */
function fitGrowth(el, s, parent, ps, measured) {
  if (!ps || !parent) return null;
  let w;
  try {
    w = String(el.computedStyleMap().get('width'));
  } catch {
    return null;
  }
  const content = s.boxSizing === 'content-box';
  const intrinsic = /^(auto|fit-content|max-content|min-content)$/.test(w);
  // A border box held at its max width does not grow.
  const r = el.getBoundingClientRect();
  if (!content && s.maxWidth !== 'none' && PX.test(s.maxWidth) && Math.abs(r.width - pxOf(s.maxWidth)) <= 0.5) return null;
  const rtl = ps.direction === 'rtl';
  const start = rtl ? 1 : 0;
  // The share for an alignment keyword: logical start and end by the line's direction, flex-start and flex-end by the
  // flex line's (reversed in a reversed row), left and right as they are, the middle.
  const packed = (v, reverse = false) => {
    const k = String(v)
      .replace(/^(safe|unsafe|legacy)\s+|\s+legacy$/g, '')
      .replace(/^-webkit-/, '');
    if (k === 'center') return 0.5;
    if (k === 'left') return 0;
    if (k === 'right') return 1;
    if (/^(end|self-end)$/.test(k)) return 1 - start;
    if (k === 'flex-end') return reverse ? start : 1 - start;
    return reverse && /^(flex-start|normal|stretch)$/.test(k) ? 1 - start : start;
  };
  const ml = autoMargin(el, 'margin-left');
  const mr = autoMargin(el, 'margin-right');
  const margins = ml && mr ? 0.5 : ml ? 1 : mr ? 0 : null;
  const known = (x) => x === 0 || x === 0.5 || x === 1;
  const side = (v, reverse) => (known(measured) ? measured : (margins ?? packed(v, reverse)));
  if (/^(absolute|fixed)$/.test(s.position)) {
    // Positioned from one side, it grows away from it; from both (or neither, where it sits as it would), it holds
    // where its width is its own.
    const fromLeft = s.left !== 'auto';
    const fromRight = s.right !== 'auto';
    if (fromLeft && fromRight && w === 'auto') return null;
    if (!intrinsic && !content) return null;
    return known(measured) ? measured : fromRight && !fromLeft ? 1 : fromLeft && !fromRight ? 0 : start;
  }
  if (!intrinsic && !content) return null;
  if (s.float === 'left') return 0;
  if (s.float === 'right') return 1;
  if (/(^|\s|-)flex$/.test(ps.display)) {
    if (!ps.flexDirection.startsWith('column')) {
      // Along a row: as wide as what it holds unless it grows, or a basis of its own sizes its border box.
      if (pxOf(s.flexGrow) > 0 || (!/^(auto|content)$/.test(s.flexBasis) && !content)) return null;
      const reverse = ps.flexDirection === 'row-reverse';
      const k = String(ps.justifyContent).replace(/^(safe|unsafe)\s+/, '');
      if (!known(measured) && margins === null && /^space-(between|around|evenly)$/.test(k)) {
        // Spread along its line: the first holds its line's start, the last its end, any between (or one alone
        // around or evenly) stays in its place's middle.
        const line = [...parent.children].filter((c) => {
          const b = c.getBoundingClientRect();
          return b.width > 0 && Math.abs(b.top - r.top) < 1 && getComputedStyle(c).position !== 'absolute';
        });
        line.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        const at = line.indexOf(el);
        if (line.length <= 1) return k === 'space-between' ? packed('flex-start', reverse) : 0.5;
        return at === 0 ? 0 : at === line.length - 1 ? 1 : 0.5;
      }
      return side(ps.justifyContent, reverse);
    }
    // Down a column: across it, as its items are aligned (the far side first where its lines wrap in reverse).
    if (margins !== null) return known(measured) ? measured : margins;
    const align = s.alignSelf === 'auto' ? ps.alignItems : s.alignSelf;
    if (/^(normal|stretch)$/.test(align) && w === 'auto') return null;
    return side(/^(normal|stretch)$/.test(align) ? 'flex-start' : align, ps.flexWrap === 'wrap-reverse');
  }
  if (/(^|\s|-)grid$/.test(ps.display)) {
    if (margins !== null) return known(measured) ? measured : margins;
    const j = s.justifySelf === 'auto' ? ps.justifyItems : s.justifySelf;
    const k = String(j).replace(/^legacy\s+|\s+legacy$/g, '');
    if (/^(normal|stretch|legacy)$/.test(k) && w === 'auto') return null;
    return side(/^(normal|stretch|legacy)$/.test(k) ? 'start' : k);
  }
  if (/^inline/.test(s.display)) {
    const t = String(ps.textAlign).replace(/^-webkit-/, '');
    return side(t === 'justify' ? 'start' : t);
  }
  // A block in the flow fills its line unless sized to what it holds, or its content box is.
  if (w === 'auto') return null;
  return side('start');
}

/**
 * What the gap, max width and column handles need of the selected box, in CSS pixels: how it lays out what it holds
 * (a stack's items, a grid's tracks, its gaps) and how wide it may be in its container. Only the selected box and a
 * bounded number of its own children are read, in the pass that has just measured it. Nothing inside a box whose
 * contents the page skips (content-visibility: hidden) is read, since reading it would lay it out.
 */
export function layoutReport(el, desc = null) {
  const s = getComputedStyle(el);
  const box = rectOf(el);
  if (!box) return null;
  const flex = /(^|\s|-)flex$/.test(s.display);
  const grid = isGrid(s.display);
  // The content box: inside the border (and a scrollbar on either side), and the padding.
  const inner = {
    x: box.x + el.clientLeft + pxOf(s.paddingLeft),
    y: box.y + el.clientTop + pxOf(s.paddingTop),
    width: contentWidth(el, s),
    height: contentHeight(el, s)
  };
  const out = {
    box,
    inner,
    kind: flex ? 'flex' : grid ? 'grid' : 'block',
    rowGap: usedGap(s.rowGap, setHeight(el) ? inner.height : null),
    columnGap: usedGap(s.columnGap, inner.width)
  };
  const open = s.contentVisibility !== 'hidden';
  if (flex) {
    out.column = s.flexDirection.startsWith('column');
    out.wrap = s.flexWrap !== 'nowrap';
    out.spread = /^space-/.test(s.justifyContent);
    const kids = open ? flowChildren(el, LAYOUT_ITEMS) : null;
    out.items = kids ? kids.map(rectOf).filter(Boolean) : [];
  } else if (grid) {
    out.cols = (open && trackSizes(s.gridTemplateColumns, 12)) || [];
    out.rows = (open && trackSizes(s.gridTemplateRows, LAYOUT_ITEMS)) || [];
    const packed = (v) =>
      /^((un)?safe )?(normal|stretch|start|flex-start)$/.test(v) ||
      (v === 'left' && s.direction !== 'rtl') ||
      (v === 'right' && s.direction === 'rtl');
    out.packedCols = packed(s.justifyContent);
    out.packedRows = packed(s.alignContent);
    // Its items, which break the gutters they span across.
    const kids = open ? flowChildren(el, LAYOUT_ITEMS) : null;
    out.items = kids ? kids.map(rectOf).filter(Boolean) : [];
  }
  const parent = layoutParent(el);
  const ps = parent && getComputedStyle(parent);
  // A grid item: the tracks of the grid it sits in, and the ones it covers, for its span handles.
  if (parent && isGrid(ps.display)) {
    const cell = gridCell(el, s, box, parent, ps);
    if (cell) out.cell = cell;
  }
  if (!parent) return out;
  // For its size handles (#4896): the side that holds as its width changes (none for a grid's item, sized by its
  // area), which way its bottom goes as its height does, whether its height is its content's (or its min height's), its
  // min height in pixels (0 for none, null for one the page works out from something else), its max height (null for
  // none; unknown where the page works it out from something else), and the box they size.
  const minH = s.minHeight === 'auto' ? 0 : PX.test(s.minHeight) ? pxOf(s.minHeight) : null;
  const maxH = s.maxHeight === 'none' ? null : PX.test(s.maxHeight) ? pxOf(s.maxHeight) : undefined;
  // Tried on the copies a drag changes: every item of a list where a drag changes them all (and every item's copy of a
  // code placement's part).
  const reach = desc && bridge.sizeEvery ? { ...desc, items: '', partItem: '' } : desc;
  const shifts = reach && typeof reach.ctx === 'string' && typeof reach.node === 'string' && !bridge.editing ? triedOf(el, reach) : NOTHING;
  // A box its container centres top to bottom grows from both edges only until it is the tallest of its row, where the
  // row grows with it: how far its top sits below the top of its row (its grid area, or its flex row) says when, where
  // the container's own height follows what it holds. Null where that is not known, or its row does not grow.
  let slack = null;
  if ((shifts.height === 0.5 || shifts.minHeight === 0.5) && autoHeight(parent)) {
    const cell = out.cell;
    const rowTop =
      cell && cell.rows[cell.row[0] - 1]
        ? cell.rows[cell.row[0] - 1][0]
        : /(^|\s|-)flex$/.test(ps.display) && !ps.flexDirection.startsWith('column') && ps.flexWrap === 'nowrap'
          ? rectOf(parent).y + parent.clientTop + pxOf(ps.paddingTop)
          : null;
    if (rowTop !== null && Number.isFinite(rowTop)) slack = Math.max(0, box.y - pxOf(s.marginTop) - rowTop);
  }
  const side = (x) => (x === 0 ? 'left' : x === 1 ? 'right' : x === 0.5 ? 'center' : null);
  const rise = (y) => (y === 0 ? 'top' : y === 0.5 ? 'middle' : null);
  out.size = {
    // Which side holds as each size a drag writes changes it: its width, and its max width.
    anchor: isGrid(ps.display) ? null : side(shifts.width),
    anchorMax: isGrid(ps.display) ? null : side(shifts.maxWidth),
    // Which way its bottom goes as its height, and its min height, change.
    rise: rise(shifts.height),
    riseMin: rise(shifts.minHeight),
    // And as an aspect ratio of its own does, its width kept.
    riseRatio: rise(shifts.ratio),
    slack,
    // Its width as its side padding grows (see shiftsOf): null where it holds.
    padGrow: (() => {
      const guess = () => fitGrowth(el, s, parent, ps, shifts.width);
      const of = (tried) => (tried !== undefined ? tried : guess());
      return { left: of(shifts.padLeft), right: of(shifts.padRight), both: of(shifts.padBoth) };
    })(),
    // How short (its border box) a shape of its own can make it: what it holds, its min height, padding and border, or
    // its container keep it at least as tall as that.
    ratioLeast: shifts.ratioLeast ?? 0,
    // What keeps its shape as its width changes: `width` alone, a `ratio` written with it, or null for neither.
    shapeBy: shifts.shapeBy,
    autoHeight: autoHeight(el),
    minHeight: minH,
    maxHeight: maxH ?? null,
    unknownMaxHeight: maxH === undefined,
    content: s.boxSizing === 'content-box'
  };
  // A grid item's container is its grid area, whose width the page does not report: no width for it.
  if (!isGrid(ps.display)) {
    const basis = contentWidth(parent, ps);
    const max = capOf(s, 'maxWidth', basis);
    const min = s.minWidth === 'auto' ? 0 : capOf(s, 'minWidth', basis);
    out.width = {
      centered: autoMargin(el, 'margin-left') && autoMargin(el, 'margin-right'),
      // None, or one the page works out from something it does not give (a calc() of a percentage): no limit known.
      max: max === Infinity || max === null ? null : max,
      unknownMax: max === null,
      // Its min width in pixels: 0 for none, null for one the page works out from something it does not give.
      min: min === Infinity ? 0 : min,
      content: s.boxSizing === 'content-box',
      basis
    };
  }
  return out;
}

/**
 * Each site style's size as padding on the dragged box, in CSS pixels, or null where it has none. Measured on a probe
 * outside the page's body (so its layout and observers never see it), in the box's font, so lengths in em, ch or lh
 * come out as they would on the box. A percentage is taken of the page's width; or, with `basis` 'box' or 'boxHeight'
 * (a gap), of the box's own content width or height, or with 'parent' (a max width), of the width its container
 * gives it. A box as tall as its content takes a percentage row gap as nothing, so that is what one measures there.
 * Probe and host are elements of the bridge's own, sized inline, so the page's rules for divs leave them be.
 */
export function measureSpace(vars, desc, basis) {
  // The box the editor outlines: the first copy that shows, as the spacing report takes it.
  const el =
    desc && typeof desc.ctx === 'string' && typeof desc.node === 'string'
      ? (findAll(desc)
          .map(ownBoxOf)
          .find((e) => rectOf(e)) ?? null)
      : null;
  const fixed =
    'display:block;margin:0;border:0;box-sizing:content-box;min-width:0;max-width:none;min-height:0;max-height:none;visibility:hidden;pointer-events:none;';
  const probe = document.createElement('so-measure');
  probe.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;${fixed}`;
  let host = probe;
  if (el) {
    const s = getComputedStyle(el);
    probe.style.font = s.font;
    probe.style.lineHeight = s.lineHeight;
    const parent = basis === 'parent' ? layoutParent(el) : null;
    const width =
      basis === 'box'
        ? contentWidth(el, s)
        : basis === 'boxHeight'
          ? setHeight(el)
            ? contentHeight(el, s)
            : 0
          : parent
            ? contentWidth(parent)
            : null;
    if (width !== null) {
      // A box as wide as the one a percentage is taken of, holding the probe.
      host = document.createElement('so-measure');
      host.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:0;padding:0;${fixed}`;
      probe.style.position = 'static';
      host.appendChild(probe);
    }
  }
  document.documentElement.appendChild(host);
  try {
    return vars.map((v) => {
      if (typeof v !== 'string' || !/^--so-[a-zA-Z0-9-]+$/.test(v)) return null;
      probe.style.paddingTop = `var(${v})`;
      const px = Number.parseFloat(getComputedStyle(probe).paddingTop);
      return Number.isFinite(px) ? px : null;
    });
  } finally {
    host.remove();
  }
}

/**
 * The drags being shown, by drag: each one rule giving the dragged element(s) the dragged value until the page's
 * own stylesheet shows the saved change. { el (a <style>), desc, props, text, still, until, deadline, raf }
 */
export const spacingShown = new Map();
/** What a drag can show, by property: margins may pull in (below zero), padding, gaps and sizes may not, column
 *  sizes are only the fr shares a column drag writes, and a grid item's lines only those a span drag writes, as the
 *  stylesheet writes them, and a shape is two whole or decimal numbers, as a corner drag writes it. A code part's
 *  variable takes a number (PART_VARIABLE below). */
const LENGTH_VALUE = /^(var\(--so-[a-zA-Z0-9-]+\)|\d+(\.\d+)?px|0)$/;
const SIGNED_VALUE = /^(var\(--so-[a-zA-Z0-9-]+\)|-?\d+(\.\d+)?px|0)$/;
const TRACKS_VALUE = /^minmax\(0, \d+(\.\d+)?fr\)( minmax\(0, \d+(\.\d+)?fr\)){1,11}$/;
/** A grid item's placement as a span drag writes it: a start line, and a span along either axis. */
const LINE_VALUE = /^(auto|[1-9]|1[0-2])$/;
const SPAN_VALUE = /^span ([1-9]|1[0-2])$/;
const POSITIVE = String.raw`(\d*[1-9]\d*(\.\d+)?|\d+\.\d*[1-9]\d*)`;
const RATIO_VALUE = new RegExp(String.raw`^${POSITIVE} ?\/ ?${POSITIVE}$`);
const SPACING_PROPS = new Map([
  ...[
    'padding-block-start',
    'padding-block-end',
    'padding-inline-start',
    'padding-inline-end',
    'row-gap',
    'column-gap',
    'max-width',
    'width',
    'height',
    'min-height'
  ].map((p) => [p, LENGTH_VALUE]),
  ['margin-block-start', SIGNED_VALUE],
  ['margin-block-end', SIGNED_VALUE],
  ['grid-template-columns', TRACKS_VALUE],
  ['grid-column-start', LINE_VALUE],
  ['grid-column-end', SPAN_VALUE],
  ['grid-row-start', SPAN_VALUE],
  ['grid-row-end', SPAN_VALUE],
  ['aspect-ratio', RATIO_VALUE]
]);
/** A code part's own variable (shared/part-variables.ts PART_VARIABLE_RE) and a number, as a split drag writes it. */
export const PART_VARIABLE = /^--(?!so-)[a-z][a-z0-9-]{1,47}$/;
/** The site's stylesheet, where the saved rule of every pick lives (the generator's src/lib/siteorigin/styles/site.css). */
export const SITE_SHEET =
  'style[data-vite-dev-id*="siteorigin/styles/site.css"], link[rel="stylesheet"][href*="siteorigin/styles/site.css"]';
export const NUMBER_VALUE = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/;
const shownProp = (k, v) =>
  typeof v === 'string' && (SPACING_PROPS.has(k) ? SPACING_PROPS.get(k).test(v) : PART_VARIABLE.test(k) && NUMBER_VALUE.test(v));
export const SPACING_MEDIA = /^\((min|max)-width: \d+(\.\d+)?px\)( and \((min|max)-width: \d+(\.\d+)?px\))?$/;
/**
 * Whether two computed values show the same: the same words and units, each pixel length within half a pixel and every
 * other number exactly. Every number counts, so a column list whose first column matches but whose second does not
 * differs, `none` never matches a length, and 5% is not 5.4%.
 */
function sameShown(a, b) {
  const NUM = /(-?\d*\.?\d+(?:e[+-]?\d+)?)(px)?/gi;
  const parts = (v) => [...v.matchAll(NUM)].map((m) => ({ n: Number(m[1]), px: !!m[2] }));
  const words = (v) =>
    v
      .replace(NUM, (_, n, px) => (px ? '#px' : '#'))
      .replace(/\s+/g, ' ')
      .trim();
  const x = parts(a);
  const y = parts(b);
  return words(a) === words(b) && x.length === y.length && x.every((p, i) => Math.abs(p.n - y[i].n) < (p.px ? 0.5 : 1e-6));
}

/** Put the page back for one drag, or for every drag. */
export function clearSpacing(drag) {
  for (const [id, p] of spacingShown) {
    if (drag !== undefined && id !== drag) continue;
    if (p.raf) cancelAnimationFrame(p.raf);
    p.el.remove();
    if (p.token) unmarkEdge(p.token);
    spacingShown.delete(id);
  }
  scheduleRects();
}

/**
 * Show a drag's value on the page. `weight` (an edge handle's, see edgeWeight): shown as strong as the placement's saved
 * rule, on every copy of the part, so the page never shows a value a save would not (a copy a site style pins stays put).
 */
export function showSpacing(drag, desc, decls, media, weight) {
  const list = Array.isArray(decls) ? decls.filter((d) => Array.isArray(d) && typeof d[0] === 'string' && shownProp(d[0], d[1])) : [];
  if (
    !desc ||
    typeof desc.ctx !== 'string' ||
    typeof desc.node !== 'string' ||
    !list.length ||
    (media !== null && media !== undefined && !(typeof media === 'string' && SPACING_MEDIA.test(media)))
  )
    return clearSpacing(drag);
  const w = typeof desc.part === 'string' && desc.part ? edgeWeight(weight) : null;
  let p = spacingShown.get(drag);
  if (p?.raf) cancelAnimationFrame(p.raf);
  if (p && !!p.token !== !!w) {
    clearSpacing(drag);
    p = undefined;
  }
  if (!p) {
    const el = document.createElement('style');
    el.setAttribute('data-so-spacing', '');
    if (w) {
      el.setAttribute(EDGE_SHEET, '');
      afterSite(el);
    } else document.head.appendChild(el);
    p = { el, token: w ? `drag-${String(drag).replace(/\s/g, '_')}` : '' };
    spacingShown.set(drag, p);
  }
  // A code placement's part is named by its marker (and one item's by that item), so the preview shows on it alone.
  const part = typeof desc.part === 'string' && desc.part ? desc.part : '';
  const item = part && typeof desc.partItem === 'string' ? desc.partItem : '';
  const target = {
    ctx: desc.ctx,
    node: desc.node,
    items: typeof desc.items === 'string' ? desc.items : '',
    ...(part ? { part } : {}),
    ...(item ? { partItem: item } : {})
  };
  const wrap = (rule) => (media ? `@media ${media}{${rule}}` : rule);
  // A code placement's own box is its root, inside its wrapper.
  const box = boxSelectorOf(target);
  // The weighted value shows on every copy, so transitions are held on every copy too.
  const hold = w ? boxSelectorOf({ ...target, items: '' }) : box;
  const sel = w ? edgeSelector(p.token, w.times) : box;
  const token = p.token;
  const mark = w ? () => markEdge(findAll({ ...target, items: '', partItem: '' }), token) : null;
  if (mark) mark();
  const bang = !w || w.important ? ' !important' : '';
  // Transitions stay off while it shows, so the page's own value can be read the moment the rule steps aside: held by
  // the part's own selector, whatever weight the value takes.
  Object.assign(p, {
    desc: target,
    mark,
    props: list.map((d) => d[0]),
    text: wrap(
      w
        ? `${sel}{${list.map(([k, v]) => `${k}:${v}${bang}`).join(';')}}${hold}{transition:none !important}`
        : `${sel}{${list.map(([k, v]) => `${k}:${v} !important`).join(';')};transition:none !important}`
    ),
    still: wrap(`${hold}{transition:none !important}`),
    until: null,
    deadline: 0,
    raf: 0
  });
  p.el.textContent = p.text;
  // A copy the page draws while the drag holds still (a new row) takes the mark too.
  if (mark) {
    const keep = () => {
      if (spacingShown.get(drag) !== p || p.until !== null) return;
      mark();
      p.raf = requestAnimationFrame(keep);
    };
    p.raf = requestAnimationFrame(keep);
  }
  scheduleRects();
}

/**
 * Hand a drag over to the saved change: once the page has the revision the save made, the rule is taken away
 * whenever the page shows the same spacing without it. Checked within one task, so a page still waiting for its
 * new stylesheet never paints without the rule. A later revision (an Undo, another edit) or a page that never
 * matches ends it, showing the page as it is.
 */
export function settleSpacing(drag) {
  const p = spacingShown.get(drag);
  if (!p || p.until === null) return;
  if (p.raf) cancelAnimationFrame(p.raf);
  p.raf = 0;
  if (bridge.revision > p.until || Date.now() > p.deadline) return clearSpacing(drag);
  // Copies the page drew again since (a new row) take the mark too.
  if (p.mark) p.mark();
  if (bridge.revision === p.until) {
    const els = findAll(p.desc).map(ownBoxOf);
    const read = () =>
      els.flatMap((el) => {
        const s = getComputedStyle(el);
        return p.props.map((k) => s.getPropertyValue(k));
      });
    const shown = read();
    p.el.textContent = p.still;
    const own = read();
    if (own.every((v, i) => sameShown(v, shown[i]))) return clearSpacing(drag);
    p.el.textContent = p.text;
  }
  p.raf = requestAnimationFrame(() => settleSpacing(drag));
}
