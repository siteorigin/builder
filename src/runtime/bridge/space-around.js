// ---------------------------------------------------------------------------
// What sizes an element and what makes the space around it (inspect_layout with refs, #6938)
// ---------------------------------------------------------------------------

import { margins } from './collapse.js';
import { boxRect, CHILD_NODES, findingDesc, parentOf } from './readability.js';

/** The most nodes one container is read for. */
const MOST_NODES = 500;
/** Within this many pixels two lengths are the same: the page lays boxes out on fractions of a pixel. */
const NEAR = 0.5;

const CONTAINS = Node.prototype.contains;
const QUERY = Element.prototype.querySelector;
const STYLE_MAP = Element.prototype.computedStyleMap;
const ATTRIBUTE = Element.prototype.getAttribute;
const px = (v) => Number.parseFloat(v) || 0;
// Never -0, which a side measured upwards gives.
const round = (n) => Math.round(n * 100) / 100 || 0;
const cap = (side) => side[0].toUpperCase() + side.slice(1);
const OPPOSITE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const isFlex = (s) => /(^|-)flex$/.test(s.display);
const isGrid = (s) => /(^|-)grid$/.test(s.display);
const isColumn = (s) => isFlex(s) && s.flexDirection.startsWith('column');
const outOfFlow = (s) => /^(absolute|fixed)$/.test(s.position);

/** A property as the styles set it (`auto`, a percentage or a length), where the computed style gives the size it came to. */
function authored(el, prop) {
  try {
    return String(STYLE_MAP.call(el).get(prop));
  } catch {
    return '';
  }
}

/** The element that lays a box out, past any laid out as their own children. */
function container(el) {
  let p = parentOf(el);
  while (p && getComputedStyle(p).display === 'contents') p = parentOf(p);
  return p;
}

/**
 * The boxes a container lays out, in the page's order, each { node, rect }: past any laid out as their own children,
 * with text set straight in it, leaving out what is hidden, empty or taken out of the flow. Null for too many to read.
 */
function boxesIn(parent) {
  const out = [];
  let looked = 0;
  const walk = (p) => {
    for (const n of CHILD_NODES.call(p)) {
      if (++looked > MOST_NODES) return false;
      if (n.nodeType === 3) {
        if (!/[^ \t\n\r\f]/.test(n.data)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width && r.height) out.push({ node: n, rect: r });
        continue;
      }
      if (n.nodeType !== 1) continue;
      const s = getComputedStyle(n);
      if (s.display === 'none' || outOfFlow(s)) continue;
      if (s.display === 'contents') {
        if (!walk(n)) return false;
        continue;
      }
      const r = boxRect(n);
      if (r.width && r.height) out.push({ node: n, rect: r });
    }
    return true;
  };
  return walk(parent) ? out : null;
}

/** An element in a few words: its tag and its ID or first class. */
function labelOf(el) {
  if (el.nodeType !== 1) return 'text';
  const id = ATTRIBUTE.call(el, 'id');
  const name = id
    ? `#${id}`
    : (ATTRIBUTE.call(el, 'class') || '')
        .trim()
        .replace(/^(?=.)/, '.')
        .split(/\s+/)[0];
  return `${el.localName}${/^[#.][\w-]{1,60}$/.test(name) ? name : ''}`;
}
/** How a report names an element: in a few words, with the editor's address for it where it has one. */
function named(el) {
  const desc = el.nodeType === 1 ? findingDesc(el) : null;
  return { element: labelOf(el), ...(desc ? { desc } : {}) };
}

/** A box's four lengths of one kind, without the sides that have none; null where no side has any. */
function sides(s, name) {
  const out = {};
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const v = round(px(s[name(cap(side))]));
    if (v) out[side] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** Whether a flex or grid container stretches a box along an axis: its size there is its container's, not its own. */
function stretched(el, s, ps, axis) {
  const across = isFlex(ps) && (isColumn(ps) ? axis === 'width' : axis === 'height');
  if (!across && !isGrid(ps)) return false;
  const [start, end] = axis === 'height' ? ['margin-top', 'margin-bottom'] : ['margin-left', 'margin-right'];
  if (authored(el, axis) !== 'auto' || authored(el, start) === 'auto' || authored(el, end) === 'auto') return false;
  // Along the rows of a grid it is justified; everywhere else aligned.
  const inline = isGrid(ps) && axis === 'width';
  const own = inline ? s.justifySelf : s.alignSelf;
  return /^(normal|stretch)$/.test(own === 'auto' ? (inline ? ps.justifyItems : ps.alignItems) : own);
}

/** A box's own spacing and sizes as the browser computed them, and what its container does to its size. Nothing unset is listed. */
function sizing(el) {
  const s = getComputedStyle(el);
  const p = container(el);
  const ps = p && getComputedStyle(p);
  const out = {};
  for (const [key, name] of [
    ['margin', (side) => `margin${side}`],
    ['padding', (side) => `padding${side}`],
    ['border', (side) => `border${side}Width`]
  ]) {
    const v = sides(s, name);
    if (v) out[key] = v;
  }
  for (const [key, prop] of [
    ['width', 'width'],
    ['height', 'height']
  ]) {
    const v = authored(el, prop);
    if (v && v !== 'auto') out[key] = v.slice(0, 60);
  }
  for (const key of ['minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'aspectRatio'])
    if (s[key] && !/^(0px|auto|none)$/.test(s[key])) out[key] = s[key].slice(0, 60);
  if (s.position !== 'static') out.position = s.position;
  if (ps && !outOfFlow(s)) {
    const stretches = ['width', 'height'].filter((axis) => stretched(el, s, ps, axis));
    if (stretches.length) out.stretches = stretches;
    if (isFlex(ps) && px(s.flexGrow) > 0) out.grows = isColumn(ps) ? 'height' : 'width';
  }
  return out;
}

/** Whether an element is the page's own, around every section: nothing of the author's sets its size. */
function ofThePage(el) {
  const main = document.getElementById('main');
  return !!main && CONTAINS.call(el, main) && !findingDesc(el);
}

/**
 * Why a container is taller than what it holds: a height or minimum of its own, its container growing or stretching
 * it, or, for the page's own boxes (`main`, `body`), the page filling the window (LAYOUT_FILL_CSS).
 */
function heightCause(el) {
  const s = getComputedStyle(el);
  const height = boxRect(el).height;
  const outside =
    s.boxSizing === 'border-box' ? 0 : px(s.paddingTop) + px(s.paddingBottom) + px(s.borderTopWidth) + px(s.borderBottomWidth);
  const least = s.minHeight.endsWith('px') ? px(s.minHeight) + outside : 0;
  const set = !/^(auto)?$/.test(authored(el, 'height'));
  const held = (least > 0 && Math.abs(least - height) <= 1) || (s.minHeight.endsWith('%') && px(s.minHeight) > 0);
  if ((held || set) && ofThePage(el) && Math.abs(height - window.innerHeight) <= 1) return 'page-fills-window';
  if (held) return 'min-height';
  if (set) return 'height';
  if (s.aspectRatio && s.aspectRatio !== 'auto') return 'aspect-ratio';
  const p = container(el);
  if (!p || outOfFlow(s)) return 'other';
  const ps = getComputedStyle(p);
  const grows = isColumn(ps) && px(s.flexGrow) > 0;
  if (!grows && !stretched(el, s, ps, 'height')) return 'other';
  if (ofThePage(el) && heightCause(p) === 'page-fills-window') return 'page-fills-window';
  return grows ? 'flex-grow' : 'stretch';
}

/** One margin as a reason for a space. */
const marginCause = (el, side) => (authored(el, `margin-${side}`) === 'auto' ? `auto-margin-${side}` : `margin-${side}`);
const marginPx = (el, side) => (el.nodeType === 1 ? px(getComputedStyle(el)[`margin${cap(side)}`]) : 0);

/**
 * The margins that collapse into one at `el`'s `side`, as the reason for a space: the largest, with the next largest it
 * hides (`over`), which would still hold the boxes that far apart without it. Null where margins do not collapse.
 */
function collapsedMargin(el, side) {
  const met = el.nodeType === 1 ? margins(el, side) : null;
  if (!met) return null;
  const order = [...met].sort((a, b) => b.px - a.px);
  const least = Math.min(0, ...met.map((m) => m.px));
  const most = Math.max(0, order[0].px);
  const by = most > 0 ? order[0] : order.at(-1);
  const over = most > 0 && order[1]?.px > 0 ? round(order[1].px) : 0;
  return { met, px: most + least, reason: { by: by.el, cause: `margin-${by.side}`, ...(over ? { over } : {}) } };
}

/**
 * What lies between a box and the same edge (`side`) of its container, as reasons that add up to it: the box's margin,
 * a sibling reaching further, room the container has to spare, and the container's own padding and border.
 */
function toEdge(child, parent, kids, side, out) {
  const s = getComputedStyle(parent);
  const sign = side === 'bottom' ? 1 : -1;
  const pad = px(s[`padding${cap(side)}`]);
  const border = px(s[`border${cap(side)}Width`]);
  const inner = boxRect(parent)[side] - sign * (pad + border);
  const reach = kids.reduce((most, k) => (sign * (k.rect[side] - most) > 0 ? k.rect[side] : most), child.rect[side]);
  const past = sign * (reach - child.rect[side]);
  let room = sign * (inner - reach);
  if (past > NEAR) out.push({ px: past, by: parent, cause: 'taller-sibling' });
  else {
    const collapsed = collapsedMargin(child.node, side);
    // One that also meets the container's own margin goes outside it, and counts there.
    if (!collapsed?.met.some((m) => m.el === parent)) {
      const m = collapsed ? collapsed.px : marginPx(child.node, side);
      const reason = collapsed ? collapsed.reason : { by: child.node, cause: m ? marginCause(child.node, side) : '' };
      if (Math.abs(m) > NEAR && (m < 0 || room >= m - 1)) {
        out.push({ px: m, ...reason });
        room -= m;
      }
    }
  }
  if (Math.abs(room) > NEAR) out.push({ px: room, by: parent, cause: room > 0 ? heightCause(parent) : 'overflow' });
  if (pad) out.push({ px: pad, by: parent, cause: `padding-${side}` });
  if (border) out.push({ px: border, by: parent, cause: `border-${side}` });
}

/** What lies between two boxes one container lays out, the second on the first's `side`, as reasons that add up to it. */
function between(a, b, parent, side, out) {
  const facing = OPPOSITE[side];
  const sign = side === 'bottom' || side === 'right' ? 1 : -1;
  const space = sign * (b.rect[facing] - a.rect[side]);
  const s = getComputedStyle(parent);
  const upright = side === 'top' || side === 'bottom';
  const collapsed = upright ? (collapsedMargin(a.node, side) ?? collapsedMargin(b.node, facing)) : null;
  if (collapsed) {
    if (Math.abs(collapsed.px - space) <= 1) {
      if (Math.abs(space) > NEAR) out.push({ px: space, ...collapsed.reason });
      return;
    }
    if (Math.abs(space) > NEAR) out.push({ px: space, by: parent, cause: 'other' });
    return;
  }
  let left = space;
  const take = (n, by, cause) => {
    if (Math.abs(n) <= NEAR || (n > 0 && n > left + 1)) return;
    out.push({ px: n, by, cause });
    left -= n;
  };
  take(marginPx(a.node, side), a.node, a.node.nodeType === 1 ? marginCause(a.node, side) : '');
  take(marginPx(b.node, facing), b.node, b.node.nodeType === 1 ? marginCause(b.node, facing) : '');
  const laysOut = isFlex(s) || isGrid(s);
  if (laysOut) take(px(upright ? s.rowGap : s.columnGap), parent, upright ? 'row-gap' : 'column-gap');
  if (Math.abs(left) > NEAR) out.push({ px: left, by: parent, cause: laysOut && left > 0 ? 'alignment' : 'other' });
}

const crosses = (a, b, start, end) => Math.min(a[end], b[end]) - Math.max(a[start], b[start]) > 1;
/** The box nearest `a` on `side` among `kids`, level with `el`'s box; ones that overlap it a little (a negative margin) count. */
function nearest(kids, a, box, side) {
  const upright = side === 'top' || side === 'bottom';
  const sign = side === 'bottom' || side === 'right' ? 1 : -1;
  const [start, end] = upright ? ['left', 'right'] : ['top', 'bottom'];
  const size = upright ? 'height' : 'width';
  let found = null;
  for (const k of kids) {
    if (k.node === a.node || !crosses(k.rect, box, start, end)) continue;
    const space = sign * (k.rect[OPPOSITE[side]] - a.rect[side]);
    const further = sign * (k.rect[side] - a.rect[side]) > 0;
    if (!further || space < -Math.max(1, Math.min(k.rect[size], a.rect[size]) / 2)) continue;
    if (!found || space < found.space) found = { box: k, space };
  }
  return found?.box ?? null;
}

/**
 * The box above or below an element and what makes the space between them: the nearest on that side in its container, or
 * in the nearest around that which has one, up to the page's body, so the last section meets the footer. A box of the
 * page's own around the editor's elements (`main`, a collection index's wrappers) is looked into, for the element of
 * them that faces this one. Null when there is none, or it cannot be told.
 */
function beyond(el, side) {
  const self = { node: el, rect: boxRect(el) };
  const facing = OPPOSITE[side];
  const reasons = [];
  let a = self;
  for (let p = container(el); p && p !== document.documentElement; p = container(p)) {
    if (outOfFlow(getComputedStyle(a.node))) return null;
    const kids = boxesIn(p);
    if (!kids) return null;
    let b = nearest(kids, a, self.rect, side);
    if (!b) {
      toEdge(a, p, kids, side, reasons);
      a = { node: p, rect: boxRect(p) };
      continue;
    }
    between(a, b, p, side, reasons);
    const inside = [];
    while (b.node.nodeType === 1 && !findingDesc(b.node) && QUERY.call(b.node, '[data-so-node]')) {
      const held = boxesIn(b.node);
      const sign = side === 'bottom' ? 1 : -1;
      const next = held
        ?.filter((k) => crosses(k.rect, self.rect, 'left', 'right'))
        .reduce((best, k) => (!best || sign * (k.rect[facing] - best.rect[facing]) < 0 ? k : best), null);
      if (!next) break;
      const step = [];
      toEdge(next, b.node, held, facing, step);
      inside.unshift(...step);
      b = next;
    }
    return { box: b, space: (side === 'bottom' ? 1 : -1) * (b.rect[facing] - self.rect[side]), reasons: [...reasons, ...inside.reverse()] };
  }
  return null;
}

/** The box beside an element in its own container, and what makes the space between them. */
function beside(el, side) {
  const p = container(el);
  const kids = p && !outOfFlow(getComputedStyle(el)) && getComputedStyle(el).display !== 'inline' ? boxesIn(p) : null;
  const self = { node: el, rect: boxRect(el) };
  const b = kids && nearest(kids, self, self.rect, side);
  if (!b) return null;
  const reasons = [];
  between(self, b, p, side, reasons);
  const sign = side === 'right' ? 1 : -1;
  return { box: b, space: sign * (b.rect[OPPOSITE[side]] - self.rect[side]), reasons };
}

/**
 * What sizes an element and what makes the space around it, in CSS pixels: its own computed spacing and sizes; the
 * nearest box on each side (`above`, `below`, and in its own container `left` and `right`) with the space to it and the
 * reasons for that space (`from`, which add up to it); and the ancestors up to the page's body that add space around it
 * (`within`). Null for one that lays out no box. A wrapper laid out as its children (a code component's) is measured by
 * the box inside it, and by its first and last where it has several, whose own spacing is then left out.
 */
export function spaceAround(el) {
  const wrapper = getComputedStyle(el).display === 'contents';
  const boxes = wrapper ? boxesIn(el)?.filter((b) => b.node.nodeType === 1) : [{ node: el, rect: boxRect(el) }];
  if (!boxes?.length) return null;
  const high = boxes.reduce((a, b) => (b.rect.top < a.rect.top ? b : a)).node;
  const low = boxes.reduce((a, b) => (b.rect.bottom > a.rect.bottom ? b : a)).node;
  const found = { above: beyond(high, 'top'), below: beyond(low, 'bottom') };
  if (boxes.length === 1) Object.assign(found, { left: beside(high, 'left'), right: beside(high, 'right') });

  // The ancestors that add space, the reasons' own among them, each by a name no other has.
  const blamed = new Set(Object.values(found).flatMap((f) => (f ? f.reasons.map((r) => r.by) : [])));
  const within = [];
  const names = new Map();
  for (let p = container(high); p && p !== document.documentElement; p = container(p)) {
    const { position: _position, width: _width, maxWidth: _maxWidth, minWidth: _minWidth, ...own } = sizing(p);
    const adds = own.margin || own.padding || own.border || own.height || own.minHeight || own.grows;
    if (!adds && !blamed.has(p)) continue;
    const at = named(p);
    const same = [...names.values()].filter((n) => n === at.element || n.startsWith(`${at.element} (`)).length;
    if (same) at.element += ` (${same + 1})`;
    names.set(p, at.element);
    within.push({ ...at, ...own });
  }
  const report = boxes.length === 1 ? sizing(high) : {};
  for (const [side, f] of Object.entries(found)) {
    if (!f) continue;
    const next = f.box.node;
    const facing = { above: 'bottom', below: 'top', left: 'right', right: 'left' }[side];
    const padding = next.nodeType === 1 ? round(px(getComputedStyle(next)[`padding${cap(facing)}`])) : 0;
    const by = (n) => {
      if (n === high || n === low) return { by: 'this' };
      if (n === next) return { by: 'neighbor' };
      if (names.has(n)) return { by: names.get(n) };
      const { element, ...address } = named(n);
      return { by: element, ...address };
    };
    report[side] = {
      ...named(next),
      space: round(f.space),
      ...(padding ? { [`padding${cap(facing)}`]: padding } : {}),
      ...(f.reasons.length ? { from: f.reasons.map(({ by: n, px: length, ...why }) => ({ px: round(length), ...why, ...by(n) })) } : {})
    };
  }
  if (within.length) report.within = within;
  return report;
}
