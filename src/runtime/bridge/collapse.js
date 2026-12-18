// ---------------------------------------------------------------------------
// Vertical margins that collapse into a larger one (#4513)
// ---------------------------------------------------------------------------

import { CHILD_NODES, parentOf } from './readability.js';

/**
 * The most margins one walk takes in, the most nodes it looks at among boxes' children, and the most wrappers laid out
 * as their own children it steps past to a box's container: past any of them it says nothing.
 */
const MOST_MARGINS = 24;
const MOST_NODES = 200;
const MOST_WRAPPERS = 16;
/** Within this many pixels two lengths are the same: the page lays boxes out on fractions of a pixel. */
const NEAR = 0.5;

/** Boxes that sit in a block container's flow as blocks, whose own margins can meet their neighbours'. */
const BLOCK_LEVEL = new Set(['block', 'flow-root', 'list-item', 'flow-root list-item', 'flex', 'grid', 'table']);
/** Boxes that lay what they hold out as blocks, one under the next, so their children's margins can meet. */
const FLOW_CONTAINER = new Set(['block', 'flow-root', 'list-item', 'flow-root list-item', 'inline-block', 'table-cell', 'table-caption']);
/** Boxes that keep their children's margins to themselves (a new block formatting context), by display. */
const OWN_CONTEXT = new Set([
  'flow-root',
  'flow-root list-item',
  'inline-block',
  'table-cell',
  'table-caption',
  'flex',
  'grid',
  'table',
  'inline-flex',
  'inline-grid',
  'inline-table'
]);

/** Elements that lay out on their own terms whatever their display says: a fieldset, a button, a details, and replaced
 *  elements. Their children's margins never meet theirs. */
const OWN_LAYOUT = new Set([
  'fieldset',
  'legend',
  'button',
  'details',
  'summary',
  'input',
  'select',
  'textarea',
  'img',
  'video',
  'audio',
  'iframe',
  'object',
  'embed',
  'canvas',
  'meter',
  'progress'
]);
const HTML_NS = 'http://www.w3.org/1999/xhtml';

// Read through the prototypes: a form's controls are also its properties by name (an input named "contains").
const CONTAINS = Node.prototype.contains;
const COMPARE = Node.prototype.compareDocumentPosition;
const GET_ATTRIBUTE = Element.prototype.getAttribute;
const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name)?.get;
const SHADOW_ROOT = getter(Element.prototype, 'shadowRoot');
const ASSIGNED_SLOT = getter(Element.prototype, 'assignedSlot');
const OFFSET_HEIGHT = getter(HTMLElement.prototype, 'offsetHeight');
const OFFSET_WIDTH = getter(HTMLElement.prototype, 'offsetWidth');
const NAMESPACE = getter(Element.prototype, 'namespaceURI');
const LOCAL_NAME = getter(Element.prototype, 'localName');
/** Whether an element is HTML's, and its tag, read past any control a form names the same. */
const isHtml = (el) => NAMESPACE.call(el) === HTML_NS;
const NODE_TYPE = getter(Node.prototype, 'nodeType');
const contains = (a, b) => CONTAINS.call(a, b);
const attr = (el, name) => GET_ATTRIBUTE.call(el, name);
/** Whether a box is laid out somewhere other than where it sits in the page's tree: in or as a shadow root's slot. */
const reslotted = (el) => !!(SHADOW_ROOT && SHADOW_ROOT.call(el)) || !!(ASSIGNED_SLOT && ASSIGNED_SLOT.call(el));

const px = (v) => {
  const x = Number.parseFloat(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Reads the page through a cache for one report: each element's computed style once, and the walk's budget, so one
 * run stays small however the page is built. A walk past its budget says nothing rather than guess.
 */
function reader() {
  const styles = new Map();
  const flows = new Map();
  let nodes = 0;
  const r = {
    style: (el) => {
      let s = styles.get(el);
      if (!s) {
        styles.set(el, (s = getComputedStyle(el)));
        // Margin trimming takes margins away though the computed margins still say them, and a carousel's scroll
        // marker group and buttons are boxes the page never shows the walk: it says nothing near any of them.
        const trims = s.marginTrim && s.marginTrim !== 'none';
        const markers = s.scrollMarkerGroup && s.scrollMarkerGroup !== 'none';
        if (trims || markers || drawsScrollButtons(el)) r.unknown = true;
      }
      return s;
    },
    flows,
    /** Set when the walk met something it cannot read (its budget spent, a shadow tree): it then says nothing at all. */
    unknown: false,
    /** Count a node looked at; false once the budget is spent. */
    spend: () => {
      if (++nodes <= MOST_NODES) return true;
      r.unknown = true;
      return false;
    }
  };
  return r;
}

/** A fieldset lays out its legend apart from the rest, which scrolls on its own, and a details element its summary
 *  apart from the rest, in a box the page may style, whatever display they have: what they hold is left alone. */
const APART = new Set(['fieldset', 'details']);

/** The element that lays a box out, past any laid out as their own children; null where that cannot be told. */
function layoutParent(r, el) {
  let p = parentOf(el);
  for (let i = 0; p && r.style(p).display === 'contents'; i++) {
    if (i >= MOST_WRAPPERS || APART.has(LOCAL_NAME.call(p))) {
      r.unknown = true;
      return null;
    }
    p = parentOf(p);
  }
  if (p && reslotted(p)) {
    r.unknown = true;
    return null;
  }
  return p;
}

/** A content value that may replace the element itself with an image: any image function in it (text, counters and
 *  attributes leave the element as it is). */
const replacing = (c) => !!c && /(url|image|image-set|gradient|cross-fade|element|paint)\(/i.test(c.replace(/"(?:[^"\\]|\\.)*"/g, '""'));
/** The buttons a scroll container may draw beside itself (even one that cannot scroll at the moment), laid out in the
 *  flow where the walk cannot see them. */
const SCROLL_BUTTONS = ['block-start', 'block-end', 'inline-start', 'inline-end'];
function drawsScrollButtons(el) {
  return SCROLL_BUTTONS.some((b) => {
    const c = getComputedStyle(el, `::scroll-button(${b})`).content;
    return !!c && c !== 'none' && c !== 'normal';
  });
}

/** Whether a box's margins meet its children's, as far as what it is goes: no new block formatting context. */
function sharesContext(r, el) {
  if (el === document.documentElement || !isHtml(el) || OWN_LAYOUT.has(LOCAL_NAME.call(el))) return false;
  const s = r.style(el);
  // Replaced by an image of its own (content: url(…)), like an img: what it holds is never laid out. Text in content
  // does nothing on an element itself.
  if (replacing(s.content)) return false;
  if (OWN_CONTEXT.has(s.display) || !FLOW_CONTAINER.has(s.display)) return false;
  if (s.float !== 'none' || /^(absolute|fixed)$/.test(s.position)) return false;
  if (!/^(visible|clip)$/.test(s.overflowX) || !/^(visible|clip)$/.test(s.overflowY)) return false;
  if (s.contain && /layout|paint|content|strict/.test(s.contain)) return false;
  if (s.containerType && /size/.test(s.containerType)) return false;
  if (s.contentVisibility && s.contentVisibility !== 'visible') return false;
  if (s.columnCount !== 'auto' || s.columnWidth !== 'auto' || s.columnSpan === 'all') return false;
  if (s.alignContent && s.alignContent !== 'normal') return false;
  return s.writingMode === 'horizontal-tb';
}

/**
 * Whether a box is a block in its container's flow, set one under the next, so its vertical margins can collapse: not
 * a flex or grid item, a float, a box taken out of the flow, an inline box, or one set in vertical writing.
 */
function inFlowBlock(r, el) {
  if (!el || NODE_TYPE.call(el) !== 1 || el === document.documentElement || !isHtml(el)) return false;
  const s = r.style(el);
  // Laid out in a shadow tree's slot, scaled by a zoom of its own, or an anchor something else is placed by: what the
  // walk reads of it may not be what the page does with it.
  if (reslotted(el) || (s.zoom && s.zoom !== '1') || (s.anchorName && s.anchorName !== 'none')) {
    r.unknown = true;
    return false;
  }
  if (!BLOCK_LEVEL.has(s.display) || s.float !== 'none' || !/^(static|relative|sticky)$/.test(s.position)) return false;
  if (s.writingMode !== 'horizontal-tb') return false;
  const p = layoutParent(r, el);
  if (!p) return false;
  if (APART.has(LOCAL_NAME.call(p))) {
    r.unknown = true;
    return false;
  }
  const ps = r.style(p);
  return FLOW_CONTAINER.has(ps.display) && ps.writingMode === 'horizontal-tb';
}

/** Whether white space in an element's text is kept in any way (spaces or line breaks), so it may make a line. */
const keepsSpace = (s) => (s.whiteSpaceCollapse ? s.whiteSpaceCollapse !== 'collapse' : !/^(normal|nowrap)$/.test(s.whiteSpace));
/** Text that is more than white space the page collapses away (a no-break space is not). */
const VISIBLE_TEXT = /[^ \t\n\r\f]/;
/** Out of the flow, but placed by where the flow is: a float, or a box positioned from its place in the flow. */
function asideOf(s, el) {
  if (s.float !== 'none') return true;
  if (!/^(absolute|fixed)$/.test(s.position)) return false;
  // Its top and bottom as authored: the computed style gives a positioned box's used insets, never auto.
  try {
    const map = el && el.computedStyleMap && el.computedStyleMap();
    return !map || (String(map.get('top')) === 'auto' && String(map.get('bottom')) === 'auto');
  } catch {
    return true;
  }
}
/** Out of the flow altogether, and placed by vertical and horizontal insets of its own (a skip link parked off
 *  screen): it takes no part. A generated box, whose insets cannot be read as authored, is taken as placed by the flow. */
function placedAway(s, el) {
  if (!/^(absolute|fixed)$/.test(s.position) || asideOf(s, el)) return false;
  // Left and right both auto put it across from where the flow would have it, which the margins move.
  try {
    const map = el.computedStyleMap();
    return String(map.get('left')) !== 'auto' || String(map.get('right')) !== 'auto';
  } catch {
    return false;
  }
}

/**
 * What a box lays out inside it, in order, past any laid out as their own children: 'block' for a box in the flow,
 * 'content' for anything that makes a line (text, an inline box, a list marker, generated content), and 'aside' for a
 * float or positioned box (placed by where the margins put the flow, so moving with them), leaving out what takes no
 * part (white space that collapses away, comments, hidden boxes). Null past the budget, or for a shadow tree's host.
 */
function flowOf(r, box) {
  if (r.flows.has(box)) return r.flows.get(box);
  const out = [];
  // Generated content (a clearfix's ::before) is a box of its own at either end, standing between margins.
  const generated = (p, which) => {
    const g = getComputedStyle(p, which);
    if (g.display === 'none' || g.content === 'none' || g.content === 'normal') return;
    out.push({ kind: asideOf(g, null) ? 'aside' : 'content', node: null });
  };
  const walk = (p) => {
    if (reslotted(p)) {
      r.unknown = true;
      return false;
    }
    const ps = r.style(p);
    // A list item's marker (from its list style, or a ::marker of its own) can sit on a line beside the first box.
    if (p === box && /list-item/.test(ps.display)) {
      const m = getComputedStyle(p, '::marker').content;
      if (m !== 'none' && (m !== 'normal' || ps.listStyleType !== 'none' || ps.listStyleImage !== 'none'))
        out.push({ kind: 'content', node: null });
    }
    generated(p, '::before');
    for (const n of CHILD_NODES.call(p)) {
      if (!r.spend()) return false;
      const type = NODE_TYPE.call(n);
      if (type === 3) {
        if (VISIBLE_TEXT.test(n.data) || (n.data && keepsSpace(ps))) out.push({ kind: 'content', node: n });
        continue;
      }
      if (type !== 1) continue;
      const s = r.style(n);
      if (s.display === 'contents') {
        // A wrapper's zoom scales the margins inside it, which the walk reads unscaled; a fieldset or details lays its
        // children out apart.
        if ((s.zoom && s.zoom !== '1') || APART.has(LOCAL_NAME.call(n))) {
          r.unknown = true;
          return false;
        }
        if (!walk(n)) return false;
        continue;
      }
      if (s.display === 'none') continue;
      if (placedAway(s, n)) {
        out.placed = true;
        continue;
      }
      out.push({ kind: asideOf(s, n) ? 'aside' : BLOCK_LEVEL.has(s.display) ? 'block' : 'content', node: n });
    }
    generated(p, '::after');
    return true;
  };
  const flow = walk(box) ? out : null;
  r.flows.set(box, flow);
  return flow;
}

/**
 * Whether a box's own top and bottom margins meet through it: no new formatting context, no border or padding top or
 * bottom, nothing holding it open, and nothing in it but boxes as empty.
 */
function selfCollapses(r, el, depth = 0) {
  if (depth > 3 || !sharesContext(r, el)) return false;
  const s = r.style(el);
  if (s.clear !== 'none') return false;
  if (px(s.borderTopWidth) || px(s.borderBottomWidth) || px(s.paddingTop) || px(s.paddingBottom) || px(s.minHeight)) return false;
  // The height it takes in the flow, before any transform squashes what is drawn.
  if ((OFFSET_HEIGHT && el instanceof HTMLElement ? OFFSET_HEIGHT.call(el) : rect(el).height) > 0) return false;
  if (!autoHeight(r, el) && px(s.height) > 0) return false;
  const flow = flowOf(r, el);
  if (!flow || !flow.every((f) => f.kind === 'block' && selfCollapses(r, f.node, depth + 1))) return false;
  // A custom element may draw from a shadow tree the page keeps closed: what it holds cannot be read.
  if (LOCAL_NAME.call(el).includes('-')) {
    r.unknown = true;
    return false;
  }
  // An empty box still sits where the margins before it end, so whatever it draws (an outline, a shadow, a box placed
  // inside it) moves with them: the walk says nothing past one.
  const paints = (s.outlineStyle !== 'none' && px(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none') || flow.placed;
  if (paints) r.unknown = true;
  return !paints;
}

/** Whether a box's height is worked out from what it holds, as a parent's bottom margin needs to meet its last child's. */
function autoHeight(r, el) {
  const s = r.style(el);
  // An aspect ratio gives it a height of its own, as a set height does.
  if (px(s.minHeight) > 0 || s.maxHeight !== 'none' || (s.aspectRatio && s.aspectRatio !== 'auto')) return false;
  try {
    const v = el.computedStyleMap && el.computedStyleMap().get('height');
    return !!v && String(v) === 'auto';
  } catch {
    return false;
  }
}

/**
 * The box in flow just before or after `el` in its container, or where it stands when there is none: `edge` when it is
 * the first (or last) thing there, so its margin can meet its container's. A box whose margins collapse through it
 * passes the walk on (`through`). Null when a line or the budget stands between.
 */
function besideOf(r, el, dir) {
  const p = layoutParent(r, el);
  const flow = p && flowOf(r, p);
  if (!flow) return null;
  const at = flow.findIndex((f) => f.node === el);
  if (at < 0) {
    r.unknown = true;
    return null;
  }
  const next = flow[at + dir];
  if (!next) return { edge: p };
  if (next.kind === 'aside') r.unknown = true;
  return next.kind === 'block' ? { sibling: next.node } : null;
}

/** The first or last box in flow inside `el`, when nothing that makes a line, or a float, comes before (or after) it. */
function endChild(r, el, dir) {
  const flow = flowOf(r, el);
  if (!flow || !flow.length) return null;
  const f = dir > 0 ? flow[0] : flow[flow.length - 1];
  if (f.kind === 'aside') r.unknown = true;
  return f.kind === 'block' ? f.node : null;
}

/**
 * The margins one meets directly, each as [element, side]: across to the box beside it, out to its container's, in to
 * its first or last child's, and through to its own other side where it is empty.
 */
function meets(r, el, side) {
  const s = r.style(el);
  const out = [];
  const top = side === 'top';
  // Clearance (a box cleared past a float) can stand between margins that would otherwise meet, and a float or a
  // positioned box between them moves with them: the walk then says nothing, rather than name a winner from part of
  // the margins that meet. The selected box's own clearance only keeps it from what is above it.
  const open = (e) => {
    const ok = inFlowBlock(r, e) && r.style(e).clear === 'none';
    if (!ok) r.unknown = true;
    return ok;
  };
  if (top && s.clear !== 'none') return out;
  const by = besideOf(r, el, top ? -1 : 1);
  if (by?.sibling && open(by.sibling)) out.push([by.sibling, top ? 'bottom' : 'top']);
  else if (by?.edge && inFlowBlock(r, by.edge) && sharesContext(r, by.edge)) {
    const ps = r.style(by.edge);
    const meet = top
      ? !px(ps.borderTopWidth) && !px(ps.paddingTop)
      : !px(ps.borderBottomWidth) && !px(ps.paddingBottom) && autoHeight(r, by.edge);
    if (meet && open(by.edge)) out.push([by.edge, side]);
  }
  if (sharesContext(r, el)) {
    const meet = top ? !px(s.borderTopWidth) && !px(s.paddingTop) : !px(s.borderBottomWidth) && !px(s.paddingBottom) && autoHeight(r, el);
    const child = meet && endChild(r, el, top ? 1 : -1);
    if (child && open(child)) out.push([child, side]);
  }
  if (selfCollapses(r, el)) out.push([el, top ? 'bottom' : 'top']);
  return out;
}

const marginOf = (r, el, side) => px(side === 'top' ? r.style(el).marginTop : r.style(el).marginBottom);
function rect(el) {
  return Element.prototype.getBoundingClientRect.call(el);
}

/** Whether a box is drawn away from where the flow puts it (an offset, stuck, or transformed), so its edges on screen
 *  say nothing about its margins. */
function displaced(r, el) {
  const s = r.style(el);
  if (s.position === 'sticky') return true;
  if (s.position === 'relative' && ['top', 'right', 'bottom', 'left'].some((k) => s[k] !== 'auto' && px(s[k]) !== 0)) return true;
  if ([s.transform, s.translate, s.scale, s.rotate].some((v) => v && v !== 'none')) return true;
  // Drawn at another size than it is laid out: scaled by something the walk cannot see (a shadow tree's transform).
  if (!(el instanceof HTMLElement)) return false;
  const b = rect(el);
  return Math.abs(b.height - OFFSET_HEIGHT.call(el)) > 1 || Math.abs(b.width - OFFSET_WIDTH.call(el)) > 1;
}

/**
 * Whether the page lays the boxes out as the margins collapsing says it should, at the edge `el`'s own margin is on:
 * its neighbour as far off as the collapsed margin (not both margins together), or its first or last child flush with
 * it, or it flush with its container. Every edge measured must agree, so a rule this walk gets wrong never marks a
 * margin that still pushes something away.
 */
function laidOutCollapsed(r, el, side, direct, collapsed) {
  if (displaced(r, el)) return false;
  const own = rect(el);
  let checked = 0;
  for (const [first, oside] of direct) {
    let other = first;
    if (other === el) continue;
    // An empty box beside it has no edge of its own to measure from: measure from the first box past it.
    for (let i = 0; oside !== side && other && i < 4 && selfCollapses(r, other); i++)
      other = besideOf(r, other, side === 'top' ? -1 : 1)?.sibling ?? null;
    if (!other || selfCollapses(r, other)) continue;
    if (displaced(r, other)) return false;
    const o = rect(other);
    let ok;
    if (oside !== side) {
      // The box beside it: the space between them is the collapsed margin.
      const gap = side === 'top' ? own.top - o.bottom : o.top - own.bottom;
      ok = Math.abs(gap - collapsed) <= NEAR;
    } else if (contains(other, el)) {
      // Its container: flush, rather than pushed in by the margin.
      ok = side === 'top' ? Math.abs(own.top - o.top) <= NEAR : Math.abs(o.bottom - own.bottom) <= NEAR;
    } else {
      // Its first or last child: flush with it.
      ok = side === 'top' ? Math.abs(o.top - own.top) <= NEAR : Math.abs(own.bottom - o.bottom) <= NEAR;
    }
    if (!ok) return false;
    checked++;
  }
  return checked > 0;
}

/** How the margin that wins stands to the box: its own other side, its container (or one further out), its own
 *  child (or one further in), the box just above or below it, or one further off that way. */
function relationOf(r, el, other, side) {
  if (other === el) return 'self';
  if (contains(other, el)) return other === layoutParent(r, el) ? 'parent' : 'ancestor';
  // Its own first child's top margin, or last child's bottom one: any other inside it is further in.
  if (contains(el, other)) return endChild(r, el, side === 'top' ? 1 : -1) === other ? 'child' : 'descendant';
  const before = !!(COMPARE.call(el, other) & Node.DOCUMENT_POSITION_PRECEDING);
  const beside = besideOf(r, el, before ? -1 : 1)?.sibling === other;
  return before ? (beside ? 'previous' : 'above') : beside ? 'next' : 'below';
}

/**
 * Every margin that meets `el`'s margin on `side`, itself first, each as [element, side], with those it meets directly
 * (`direct`); null when the walk cannot tell.
 */
function adjoining(r, el, side) {
  const seen = new Map([[el, new Set([side])]]);
  const queue = [[el, side]];
  const all = [];
  let direct = null;
  while (queue.length) {
    const [e, sd] = queue.shift();
    all.push([e, sd]);
    if (all.length > MOST_MARGINS) return null;
    const next = meets(r, e, sd);
    if (r.unknown) return null;
    if (!direct) direct = next;
    for (const [n, ns] of next) {
      const sides = seen.get(n) ?? new Set();
      if (sides.has(ns)) continue;
      sides.add(ns);
      seen.set(n, sides);
      queue.push([n, ns]);
    }
  }
  return { all, direct };
}

/**
 * The margins that collapse into one with `el`'s margin on `side` (its own first), each as { el, side, px }, for saying
 * which one makes a space. Null for a box whose margins never collapse, `'unknown'` when the walk cannot tell.
 */
export function margins(el, side) {
  const r = reader();
  if (!inFlowBlock(r, el)) return r.unknown ? 'unknown' : null;
  const walked = adjoining(r, el, side);
  return walked ? walked.all.map(([e, sd]) => ({ el: e, side: sd, px: marginOf(r, e, sd) })) : 'unknown';
}

/**
 * The larger margin one of `el`'s own vertical margins collapses into (CSS 2.1 §8.3.1), or null when it does not:
 * all the margins that meet it, through its neighbours, containers and children in turn, collapse into one as big as
 * the largest, so a smaller one there changes nothing on the page. Only a positive margin of a block in its
 * container's flow is ever marked, and only when the page lays the boxes out that way. The winner is named by how it
 * stands to the box, its size and side, and the element the editor knows it as, when it is one.
 */
function collapsedInto(r, el, side) {
  const own = marginOf(r, el, side);
  if (own <= NEAR) return null;
  const walked = adjoining(r, el, side);
  if (!walked) return null;
  const { all, direct } = walked;
  // The largest of the others, the nearest on a tie; it wins only when larger than this one by more than rounding.
  let winner = null;
  let most = -Infinity;
  let least = 0;
  for (const [e, sd] of all) {
    const m = marginOf(r, e, sd);
    least = Math.min(least, m);
    if (e === el && sd === side) continue;
    if (m > most) {
      most = m;
      winner = [e, sd];
    }
  }
  if (!winner || most <= own + NEAR) return null;
  const positive = Math.max(own, ...all.map(([e, sd]) => marginOf(r, e, sd)));
  if (!laidOutCollapsed(r, el, side, direct, positive + least)) return null;
  const [w, wside] = winner;
  const relation = relationOf(r, el, w, wside);
  if (r.unknown) return null;
  const ctx = attr(w, 'data-so-ctx');
  const node = attr(w, 'data-so-node');
  return {
    px: Math.round(most * 100) / 100,
    side: wside,
    relation,
    ...(ctx && node ? { ctx, node, items: attr(w, 'data-so-items') || '' } : {})
  };
}

/**
 * The selected box's top and bottom margins that collapse into a larger margin, each as collapsedInto reports it, or
 * null when neither does (and for anything but a block in its container's flow: a flex or grid item, a float, a box
 * taken out of the flow). Read in the measuring pass, after layout: it reads styles and boxes, and changes nothing.
 */
export function marginCollapse(el) {
  const r = reader();
  if (!inFlowBlock(r, el)) return null;
  // Inside columns, a break can fall between margins that would otherwise meet: nothing is said there.
  for (let a = parentOf(el), i = 0; a; a = parentOf(a), i++) {
    const s = r.style(a);
    if (i > 64 || s.columnCount !== 'auto' || s.columnWidth !== 'auto') return null;
  }
  const top = collapsedInto(r, el, 'top');
  const bottom = collapsedInto(reader(), el, 'bottom');
  return top || bottom ? { top, bottom } : null;
}
