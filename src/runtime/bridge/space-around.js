// ---------------------------------------------------------------------------
// What sizes an element and what makes the space around it (inspect_layout with refs, #6938)
// ---------------------------------------------------------------------------

import { margins } from './collapse.js';
import { boxRect, CHILD_NODES, findingDesc, parentOf } from './readability.js';

/** The most elements and runs of text one container is read for. */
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
 * What one report reads of the page, kept for all its elements: each container's boxes are worked out once, and none
 * past `deadline`. `incomplete` is set once something was left unread.
 */
export const spaceReader = (deadline) => ({ deadline, kids: new Map(), incomplete: false });

/**
 * The boxes a container lays out, in the page's order, each { node, rect }: past any laid out as their own children,
 * with text set straight in it, leaving out what is hidden, empty or (but with `placed`) taken out of the flow. Null
 * for too many to read, or no time left to.
 */
function boxesIn(reader, parent, placed = false) {
  const known = placed ? undefined : reader.kids.get(parent);
  if (known) return known;
  const out = [];
  let looked = 0;
  // A container that could not be read is not tried again.
  const more = () => known !== null && ++looked <= MOST_NODES && (looked % 50 !== 1 || Date.now() <= reader.deadline);
  const walk = (p) => {
    for (const n of CHILD_NODES.call(p)) {
      if (n.nodeType === 3) {
        if (!/[^ \t\n\r\f]/.test(n.data)) continue;
        if (!more()) return false;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width && r.height) out.push({ node: n, rect: r });
        continue;
      }
      if (n.nodeType !== 1) continue;
      if (!more()) return false;
      const s = getComputedStyle(n);
      if (s.display === 'none' || (!placed && outOfFlow(s))) continue;
      if (s.display === 'contents') {
        if (!walk(n)) return false;
        continue;
      }
      const r = boxRect(n);
      if (r.width && r.height) out.push({ node: n, rect: r });
    }
    return true;
  };
  const kids = known !== null && walk(parent) ? out : null;
  if (!kids) reader.incomplete = true;
  if (!placed) reader.kids.set(parent, kids);
  return kids;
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
  const how = own === 'auto' ? (inline ? ps.justifyItems : ps.alignItems) : own;
  // A grid leaves a picture, or a box with a shape of its own, at its own size unless told to stretch it.
  if (how === 'normal' && isGrid(ps) && (/^(img|video|canvas|svg|iframe)$/.test(el.localName) || !/^(auto)?$/.test(s.aspectRatio || '')))
    return false;
  return /^(normal|stretch)$/.test(how);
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
  if (isFlex(s) || isGrid(s)) {
    const gap = {};
    if (px(s.rowGap)) gap.row = s.rowGap;
    if (px(s.columnGap)) gap.column = s.columnGap;
    if (Object.keys(gap).length) out.gap = gap;
  }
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

/** The height inside a box's padding and borders. */
function innerHeightOf(el) {
  const s = getComputedStyle(el);
  return boxRect(el).height - px(s.paddingTop) - px(s.paddingBottom) - px(s.borderTopWidth) - px(s.borderBottomWidth);
}

/**
 * Why a container is taller than what it holds: a height or minimum of its own that it is as tall as, its container
 * growing or stretching it, or, for the page's own boxes (`main`, `body`), the page filling the window
 * (LAYOUT_FILL_CSS). `other` for anything else.
 */
function heightCause(el) {
  const s = getComputedStyle(el);
  const height = boxRect(el).height;
  const outside =
    s.boxSizing === 'border-box' ? 0 : px(s.paddingTop) + px(s.paddingBottom) + px(s.borderTopWidth) + px(s.borderBottomWidth);
  const p = container(el);
  // What a height or minimum comes to: 0 for none, null for a calculation (or fit-content) that cannot be told here.
  const lengthOf = (v) => {
    if (/^(auto|none|0%)?$/.test(v)) return 0;
    if (/^[\d.]+px$/.test(v)) return px(v);
    return /^[\d.]+%$/.test(v) ? (px(v) / 100) * (p ? innerHeightOf(p) : window.innerHeight) : null;
  };
  // One that does not come to the height the box has decides nothing.
  const holds = (length) => length > 0 && Math.abs(length + outside - height) <= 1;
  const minimum = lengthOf(s.minHeight);
  const own = lengthOf(authored(el, 'height'));
  const least = holds(minimum);
  const set = holds(own);
  if ((least || set) && ofThePage(el) && Math.abs(height - window.innerHeight) <= 1) return 'page-fills-window';
  if (least) return 'min-height';
  if (set) return 'height';
  if (minimum === null || own === null) return 'other';
  if (s.aspectRatio && s.aspectRatio !== 'auto') return 'aspect-ratio';
  if (!p || outOfFlow(s)) return 'other';
  const ps = getComputedStyle(p);
  const grows = isColumn(ps) && px(s.flexGrow) > 0;
  if (!grows && !stretched(el, s, ps, 'height')) return 'other';
  if (ofThePage(el) && heightCause(p) === 'page-fills-window') return 'page-fills-window';
  return grows ? 'flex-grow' : 'stretch';
}

/**
 * Whether a box may be drawn away from where the layout puts it: transformed, offset or sticky. What is beside it that
 * its margins and its container's gaps do not come to is then no one's.
 */
function moved(el) {
  if (el.nodeType !== 1) return false;
  const s = getComputedStyle(el);
  if ([s.translate, s.scale, s.rotate].some((v) => v && v !== 'none')) return true;
  if (s.transform !== 'none' && !new DOMMatrix(s.transform).isIdentity) return true;
  if (s.position === 'relative') return ['top', 'right', 'bottom', 'left'].some((k) => px(s[k]) !== 0);
  return s.position === 'sticky';
}

/** One margin as a reason for a space. */
const marginCause = (el, side) => (authored(el, `margin-${side}`) === 'auto' ? `auto-margin-${side}` : `margin-${side}`);
const marginPx = (el, side) => (el.nodeType === 1 ? px(getComputedStyle(el)[`margin${cap(side)}`]) : 0);

/**
 * The margins that collapse into one at `el`'s `side`, as the reasons for a space: the largest, with the space the
 * others would still hold without it (`over`), and the most negative, which is taken off it. Null where
 * margins do not collapse; `unknown` where that cannot be told.
 */
function collapsedMargin(el, side) {
  const met = el.nodeType === 1 ? margins(el, side) : null;
  if (!met || met === 'unknown') return met;
  const order = [...met].sort((a, b) => b.px - a.px);
  const reason = (m) => ({ px: m.px, by: m.el, cause: `margin-${m.side}` });
  const least = Math.min(0, order.at(-1).px);
  const over = round(Math.max(0, order[1]?.px ?? 0) + least);
  const reasons = [];
  if (order[0].px > 0) reasons.push({ ...reason(order[0]), ...(over > 0 ? { over } : {}) });
  if (least < 0) reasons.push(reason(order.at(-1)));
  return { met, px: reasons.reduce((sum, m) => sum + m.px, 0), reasons };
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
  let told = !moved(child.node);
  if (past > NEAR) out.push({ px: past, by: parent, cause: 'taller-sibling' });
  else {
    const collapsed = collapsedMargin(child.node, side);
    if (collapsed === 'unknown') told = false;
    // One that also meets the container's own margin goes outside it, and counts there.
    else if (!collapsed?.met.some((m) => m.el === parent)) {
      const own = marginPx(child.node, side);
      const taken = collapsed ?? { px: own, reasons: own ? [{ px: own, by: child.node, cause: marginCause(child.node, side) }] : [] };
      if (taken.px <= room + 1 || taken.px < 0) {
        out.push(...taken.reasons);
        room -= taken.px;
      } else told = false;
    }
  }
  if (Math.abs(room) > NEAR) out.push({ px: room, by: parent, cause: !told ? 'other' : room > 0 ? heightCause(parent) : 'overflow' });
  if (pad) out.push({ px: pad, by: parent, cause: `padding-${side}` });
  if (border) out.push({ px: border, by: parent, cause: `border-${side}` });
}

/** The gap a flex or grid container keeps between its items along an axis; null for one that cannot be worked out. */
function gapOf(parent, s, upright) {
  if (!isFlex(s) && !isGrid(s)) return 0;
  const v = upright ? s.rowGap : s.columnGap;
  if (!v.includes('%')) return v === 'normal' || /^[\d.]+px$/.test(v) ? px(v) : null;
  return upright || !/^[\d.]+%$/.test(v)
    ? null
    : (px(v) / 100) * (boxRect(parent).width - px(s.paddingLeft) - px(s.paddingRight) - px(s.borderLeftWidth) - px(s.borderRightWidth));
}

/**
 * What lies between two of the boxes (`kids`) one container lays out, the second on the first's `side`, as reasons that
 * add up to it. The margins and gap are only named where they come to no more than the space, with nothing between.
 */
function between(a, b, parent, kids, side, out) {
  const facing = OPPOSITE[side];
  const sign = side === 'bottom' || side === 'right' ? 1 : -1;
  const space = sign * (b.rect[facing] - a.rect[side]);
  const s = getComputedStyle(parent);
  const upright = side === 'top' || side === 'bottom';
  const other = () => void (Math.abs(space) > NEAR && out.push({ px: space, by: parent, cause: 'other' }));
  const among = (k) =>
    k !== a && k !== b && sign * (k.rect[facing] - a.rect[side]) >= -NEAR && sign * (b.rect[facing] - k.rect[side]) >= -NEAR;
  if (kids.some(among)) return other();
  const beside = upright ? collapsedMargin(a.node, side) : null;
  const collapsed = upright && !beside ? collapsedMargin(b.node, facing) : beside;
  if (collapsed === 'unknown') return other();
  if (collapsed) {
    if (Math.abs(collapsed.px - space) > 1) return other();
    out.push(...collapsed.reasons);
    return;
  }
  // Two items each placed on a line of a grid may share its cell, with no gap between them; one it places itself never does.
  const placed = (n) => isGrid(s) && n.nodeType === 1 && getComputedStyle(n)[upright ? 'gridRowStart' : 'gridColumnStart'] !== 'auto';
  const gap = placed(a.node) && placed(b.node) ? 0 : gapOf(parent, s, upright);
  if (gap === null) return other();
  const own = [
    [a.node, side],
    [b.node, facing]
  ]
    .map(([node, at]) => ({ px: marginPx(node, at), by: node, cause: node.nodeType === 1 ? marginCause(node, at) : '' }))
    .filter((r) => Math.abs(r.px) > NEAR);
  const reasons = gap > NEAR ? [...own, { px: gap, by: parent, cause: upright ? 'row-gap' : 'column-gap' }] : own;
  const sum = (rs) => rs.reduce((t, r) => t + r.px, 0);
  const left = space - sum(reasons);
  const told = !moved(a.node) && !moved(b.node);
  // More than one gap may lie between a grid's items, or none, with rows or columns they do not fill: all of it together.
  const items = space - sum(own);
  if (isGrid(s) && told && Math.abs(left) > 1 && items > NEAR)
    return void out.push(...own, { px: items, by: parent, cause: 'grid-tracks' });
  if (left < -1 || (left > 1 && !told)) return other();
  out.push(...reasons);
  if (left <= NEAR) return;
  // Along a flex container's main axis, room its items are spread by.
  const along = isFlex(s) && isColumn(s) === upright && a.node.nodeType === 1 && b.node.nodeType === 1;
  out.push({ px: left, by: parent, cause: along ? 'alignment' : 'other' });
}

/** Whether `n` is a block kept under `float`, a floated box before it in the same container (styled `s`), by its `clear`. */
function clears(n, float, s) {
  if (n.nodeType !== 1 || float.nodeType !== 1) return false;
  const own = getComputedStyle(n);
  const physical = (v) => (/^inline-/.test(v) ? ((v === 'inline-start') === (s.direction === 'ltr') ? 'left' : 'right') : v);
  const side = physical(getComputedStyle(float).float);
  if (side === 'none' || own.clear === 'none' || /^inline/.test(own.display)) return false;
  if (own.clear !== 'both' && physical(own.clear) !== side) return false;
  return !!(float.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
}

const crosses = (a, b, start, end) => Math.min(a[end], b[end]) - Math.max(a[start], b[start]) > 1;
/**
 * The box nearest `a` on `side` among the `kids` of `parent`. Where they are laid out one after another that way (a flex
 * row or column, blocks), any of them; elsewhere one level with `el`'s box (`box`), as a grid's next row holds others
 * too. One that overlaps `a` a little (a negative margin) counts.
 */
function nearest(kids, a, box, side, parent) {
  const upright = side === 'top' || side === 'bottom';
  const sign = side === 'bottom' || side === 'right' ? 1 : -1;
  const [start, end] = upright ? ['left', 'right'] : ['top', 'bottom'];
  const size = upright ? 'height' : 'width';
  const s = getComputedStyle(parent);
  // Two boxes set in lines of text (inline boxes, runs of text) may be side by side, as a floated one and any other: a
  // block is under or over the rest.
  const block = (n) => n.nodeType === 1 && !/^inline/.test(getComputedStyle(n).display);
  const floated = (n) => n.nodeType === 1 && getComputedStyle(n).float !== 'none';
  const stacked = (n) => upright && !isGrid(s) && !floated(a.node) && !floated(n) && (block(a.node) || block(n));
  const under = (n) => upright && !isGrid(s) && (clears(a.node, n, s) || clears(n, a.node, s));
  const follows = (n) => (isFlex(s) ? isColumn(s) === upright && s.flexWrap === 'nowrap' : stacked(n) || under(n));
  let found = null;
  for (const k of kids) {
    if (k.node === a.node) continue;
    const space = sign * (k.rect[OPPOSITE[side]] - a.rect[side]);
    if (!crosses(k.rect, box, start, end) && !follows(k.node)) continue;
    const further = sign * (k.rect[side] - a.rect[side]) > 0;
    if (!further || space < -Math.max(1, Math.min(k.rect[size], a.rect[size]) / 2)) continue;
    if (!found || space < found.space) found = { box: k, space };
  }
  return found?.box ?? null;
}

/** Reasons that add up to `space`: what is left once those too small to name are left out, on many nested boxes, is said. */
function reconciled(reasons, space, parent) {
  const left = space - reasons.reduce((sum, r) => sum + r.px, 0);
  return Math.abs(left) > 1 ? [...reasons, { px: left, by: parent, cause: 'other' }] : reasons;
}

/**
 * The box above or below an element and what makes the space between them: the nearest on that side in its container, or
 * in the nearest around that which has one, up to the page's body, so the last section meets the footer. A box of the
 * page's own around the editor's elements (`main`, a collection index's wrappers) is looked into, for the element of
 * them that faces this one. Null when there is none, or it cannot be told.
 */
function beyond(reader, el, side) {
  const self = { node: el, rect: boxRect(el) };
  const facing = OPPOSITE[side];
  const reasons = [];
  let a = self;
  for (let p = container(el); p && p !== document.documentElement; p = container(p)) {
    if (outOfFlow(getComputedStyle(a.node))) return null;
    const kids = boxesIn(reader, p);
    if (!kids) return null;
    let b = nearest(kids, a, self.rect, side, p);
    if (!b) {
      toEdge(a, p, kids, side, reasons);
      a = { node: p, rect: boxRect(p) };
      continue;
    }
    between(a, b, p, kids, side, reasons);
    const inside = [];
    while (b.node.nodeType === 1 && !findingDesc(b.node) && QUERY.call(b.node, '[data-so-node]')) {
      const held = boxesIn(reader, b.node) ?? [];
      const sign = side === 'bottom' ? 1 : -1;
      const level = held.filter((k) => crosses(k.rect, self.rect, 'left', 'right'));
      const next = (level.length ? level : held).reduce(
        (best, k) => (!best || sign * (k.rect[facing] - best.rect[facing]) < 0 ? k : best),
        null
      );
      if (!next) break;
      const step = [];
      toEdge(next, b.node, held, facing, step);
      inside.unshift(...step);
      b = next;
    }
    const space = (side === 'bottom' ? 1 : -1) * (b.rect[facing] - self.rect[side]);
    return { box: b, space, reasons: reconciled([...reasons, ...inside.reverse()], space, p) };
  }
  return null;
}

/** The box beside an element in its own container, and what makes the space between them. */
function beside(reader, el, side) {
  const p = container(el);
  const kids = p && !outOfFlow(getComputedStyle(el)) && getComputedStyle(el).display !== 'inline' ? boxesIn(reader, p) : null;
  const self = { node: el, rect: boxRect(el) };
  const b = kids && nearest(kids, self, self.rect, side, p);
  if (!b) return null;
  const reasons = [];
  between(self, b, p, kids, side, reasons);
  const sign = side === 'right' ? 1 : -1;
  return { box: b, space: sign * (b.rect[OPPOSITE[side]] - self.rect[side]), reasons };
}

/**
 * What sizes an element and what makes the space around it, in CSS pixels: its own computed spacing and sizes; the
 * nearest box on each side (`above`, `below`, and in its own container `left` and `right`) with the space to it and the
 * reasons for that space (`from`, which add up to it); and the ancestors up to the page's body that add space around it
 * (`within`). Null for one that lays out no box. A wrapper laid out as its children (a code component's) is measured by
 * the box inside it, and by the outermost on each side where it has several, whose own spacing is then left out.
 * `incomplete` when a box on some side was not looked for: a container of too many, or no time left (`reader`).
 */
export function spaceAround(el, reader) {
  reader.incomplete = false;
  const wrapper = getComputedStyle(el).display === 'contents';
  const inside = wrapper ? boxesIn(reader, el) : null;
  // A wrapper whose only boxes are taken out of the flow (a fixed header) is those.
  const all = wrapper ? (inside?.length ? inside : boxesIn(reader, el, true)) : [{ node: el, rect: boxRect(el) }];
  const boxes = all?.filter((b) => b.node.nodeType === 1);
  if (!boxes?.length) return null;
  const outermost = (side, sign) => boxes.reduce((a, b) => (sign * (b.rect[side] - a.rect[side]) > 0 ? b : a)).node;
  const high = outermost('top', -1);
  const found = {
    above: beyond(reader, high, 'top'),
    below: beyond(reader, outermost('bottom', 1), 'bottom'),
    left: beside(reader, outermost('left', -1), 'left'),
    right: beside(reader, outermost('right', 1), 'right')
  };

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
      if (boxes.some((b) => b.node === n)) return { by: 'this' };
      if (n === next) return { by: 'neighbor' };
      const { element, ...address } = named(n);
      return { by: names.get(n) ?? element, ...address };
    };
    report[side] = {
      ...named(next),
      space: round(f.space),
      ...(padding ? { [`padding${cap(facing)}`]: padding } : {}),
      ...(f.reasons.length ? { from: f.reasons.map(({ by: n, px: length, ...why }) => ({ px: round(length), ...why, ...by(n) })) } : {})
    };
  }
  if (within.length) report.within = within;
  if (reader.incomplete) report.incomplete = true;
  return report;
}
