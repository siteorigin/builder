// ---------------------------------------------------------------------------
// Vertical margins that collapse into a larger one (#4513)
// ---------------------------------------------------------------------------

import { CHILD_NODES, parentOf } from './readability.js';

/** The most margins one walk takes in, and the most nodes it looks at among a box's children: past that it says nothing. */
const MOST_MARGINS = 24;
const MOST_NODES = 200;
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
  const style = (el) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };
  return {
    style,
    flows,
    /** Count a node looked at; false once the budget is spent. */
    spend: () => ++nodes <= MOST_NODES
  };
}

/** The element that lays a box out, past any laid out as their own children. */
function layoutParent(r, el) {
  let p = parentOf(el);
  while (p && r.style(p).display === 'contents') p = parentOf(p);
  return p;
}

/** Whether a box's margins meet its children's, as far as what it is goes: no new block formatting context. */
function sharesContext(r, el) {
  if (el === document.documentElement) return false;
  const s = r.style(el);
  if (OWN_CONTEXT.has(s.display) || !FLOW_CONTAINER.has(s.display)) return false;
  if (s.float !== 'none' || /^(absolute|fixed)$/.test(s.position)) return false;
  if (!/^(visible|clip)$/.test(s.overflowX) || !/^(visible|clip)$/.test(s.overflowY)) return false;
  if (s.contain && /layout|paint|content|strict/.test(s.contain)) return false;
  if (s.containerType && s.containerType !== 'normal') return false;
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
  if (!el || el.nodeType !== 1 || el === document.documentElement) return false;
  const s = r.style(el);
  if (!BLOCK_LEVEL.has(s.display) || s.float !== 'none' || !/^(static|relative|sticky)$/.test(s.position)) return false;
  if (s.writingMode !== 'horizontal-tb') return false;
  const p = layoutParent(r, el);
  if (!p) return false;
  const ps = r.style(p);
  return FLOW_CONTAINER.has(ps.display) && ps.writingMode === 'horizontal-tb';
}

/** Whether white space in an element's text lays out as it is written, making line boxes of its own. */
const keepsSpace = (s) =>
  s.whiteSpaceCollapse
    ? !/^(collapse|preserve-breaks)$/.test(s.whiteSpaceCollapse)
    : /^pre/.test(s.whiteSpace) || s.whiteSpace === 'break-spaces';

/**
 * What a box lays out inside it, in order, past any laid out as their own children: 'block' for a box in the flow,
 * 'content' for anything that makes a line (text, an inline box), leaving out what takes no part (white space that
 * collapses away, comments, hidden or floated boxes, boxes taken out of the flow). Null past the budget.
 */
function flowOf(r, box) {
  if (r.flows.has(box)) return r.flows.get(box);
  const out = [];
  // Generated content (a clearfix's ::before) is a box of its own at either end, standing between margins.
  const generated = (p, which) => {
    const g = getComputedStyle(p, which);
    return g.display !== 'none' && g.content !== 'none' && g.content !== 'normal';
  };
  const walk = (p) => {
    if (generated(p, '::before')) out.push({ kind: 'content', node: null });
    for (const n of CHILD_NODES.call(p)) {
      if (!r.spend()) return false;
      if (n.nodeType === 3) {
        if (n.data.trim() || (n.data && keepsSpace(r.style(p)))) out.push({ kind: 'content', node: n });
        continue;
      }
      if (n.nodeType !== 1) continue;
      const s = r.style(n);
      if (s.display === 'contents') {
        if (!walk(n)) return false;
        continue;
      }
      if (s.display === 'none' || s.float !== 'none' || /^(absolute|fixed)$/.test(s.position)) continue;
      out.push({ kind: BLOCK_LEVEL.has(s.display) ? 'block' : 'content', node: n });
    }
    if (generated(p, '::after')) out.push({ kind: 'content', node: null });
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
  if (px(s.borderTopWidth) || px(s.borderBottomWidth) || px(s.paddingTop) || px(s.paddingBottom) || px(s.minHeight)) return false;
  if (Element.prototype.getBoundingClientRect.call(el).height > 0) return false;
  const flow = flowOf(r, el);
  return !!flow && flow.every((f) => f.kind === 'block' && selfCollapses(r, f.node, depth + 1));
}

/** Whether a box's height is worked out from what it holds, as a parent's bottom margin needs to meet its last child's. */
function autoHeight(r, el) {
  const s = r.style(el);
  if (px(s.minHeight) > 0 || s.maxHeight !== 'none') return false;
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
  if (at < 0) return null;
  const next = flow[at + dir];
  if (!next) return { edge: p };
  return next.kind === 'block' ? { sibling: next.node } : null;
}

/** The first or last box in flow inside `el`, when nothing that makes a line comes before (or after) it. */
function endChild(r, el, dir) {
  const flow = flowOf(r, el);
  if (!flow || !flow.length) return null;
  const f = dir > 0 ? flow[0] : flow[flow.length - 1];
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
  // A box cleared past a float may stand off from what is above it: the walk says nothing past it.
  const cleared = s.clear !== 'none';
  if (!(top && cleared)) {
    const by = besideOf(r, el, top ? -1 : 1);
    if (by?.sibling && inFlowBlock(r, by.sibling) && (top || r.style(by.sibling).clear === 'none'))
      out.push([by.sibling, top ? 'bottom' : 'top']);
    else if (by?.edge && inFlowBlock(r, by.edge) && sharesContext(r, by.edge)) {
      const ps = r.style(by.edge);
      const open = top
        ? !px(ps.borderTopWidth) && !px(ps.paddingTop) && ps.clear === 'none'
        : !px(ps.borderBottomWidth) && !px(ps.paddingBottom) && autoHeight(r, by.edge);
      if (open) out.push([by.edge, side]);
    }
  }
  if (sharesContext(r, el)) {
    const open = top ? !px(s.borderTopWidth) && !px(s.paddingTop) : !px(s.borderBottomWidth) && !px(s.paddingBottom) && autoHeight(r, el);
    const child = open && endChild(r, el, top ? 1 : -1);
    if (child && inFlowBlock(r, child) && (!top || r.style(child).clear === 'none')) out.push([child, side]);
  }
  if (selfCollapses(r, el)) out.push([el, top ? 'bottom' : 'top']);
  return out;
}

const marginOf = (r, el, side) => px(side === 'top' ? r.style(el).marginTop : r.style(el).marginBottom);
const rect = (el) => Element.prototype.getBoundingClientRect.call(el);

/**
 * Whether the page lays the boxes out as the margins collapsing says it should, at the edge `el`'s own margin is on:
 * its neighbour as far off as the collapsed margin (not both margins together), or its first or last child flush with
 * it, or it flush with its container. Every edge measured must agree, so a rule this walk gets wrong never marks a
 * margin that still pushes something away.
 */
function laidOutCollapsed(r, el, side, direct, collapsed) {
  const own = rect(el);
  let checked = 0;
  for (const [first, oside] of direct) {
    let other = first;
    if (other === el) continue;
    // An empty box beside it has no edge of its own to measure from: measure from the first box past it.
    for (let i = 0; oside !== side && other && i < 4 && selfCollapses(r, other); i++)
      other = besideOf(r, other, side === 'top' ? -1 : 1)?.sibling ?? null;
    if (!other || selfCollapses(r, other)) continue;
    const o = rect(other);
    let ok;
    if (oside !== side) {
      // The box beside it: the space between them is the collapsed margin.
      const gap = side === 'top' ? own.top - o.bottom : o.top - own.bottom;
      ok = Math.abs(gap - collapsed) <= NEAR;
    } else if (other.contains(el)) {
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
function relationOf(r, el, other) {
  if (other === el) return 'self';
  if (other.contains(el)) return other === layoutParent(r, el) ? 'parent' : 'ancestor';
  if (el.contains(other)) return layoutParent(r, other) === el ? 'child' : 'descendant';
  const before = !!(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_PRECEDING);
  const beside = besideOf(r, el, before ? -1 : 1)?.sibling === other;
  return before ? (beside ? 'previous' : 'above') : beside ? 'next' : 'below';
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
  const seen = new Map([[el, new Set([side])]]);
  const queue = [[el, side]];
  const all = [];
  let direct = null;
  while (queue.length) {
    const [e, sd] = queue.shift();
    all.push([e, sd]);
    if (all.length > MOST_MARGINS) return null;
    const next = meets(r, e, sd);
    if (!direct) direct = next;
    for (const [n, ns] of next) {
      const sides = seen.get(n) ?? new Set();
      if (sides.has(ns)) continue;
      sides.add(ns);
      seen.set(n, sides);
      queue.push([n, ns]);
    }
  }
  let winner = null;
  let most = own;
  let least = 0;
  for (const [e, sd] of all) {
    const m = marginOf(r, e, sd);
    least = Math.min(least, m);
    if (e === el && sd === side) continue;
    if (m > most + NEAR) {
      most = m;
      winner = [e, sd];
    }
  }
  if (!winner) return null;
  const positive = Math.max(own, ...all.map(([e, sd]) => marginOf(r, e, sd)));
  if (!laidOutCollapsed(r, el, side, direct, positive + least)) return null;
  const [w, wside] = winner;
  const named = w.hasAttribute('data-so-ctx') && w.hasAttribute('data-so-node');
  return {
    px: Math.round(most * 100) / 100,
    side: wside,
    relation: relationOf(r, el, w),
    ...(named
      ? { ctx: w.getAttribute('data-so-ctx'), node: w.getAttribute('data-so-node'), items: w.getAttribute('data-so-items') || '' }
      : {})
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
  const top = collapsedInto(r, el, 'top');
  const bottom = collapsedInto(reader(), el, 'bottom');
  return top || bottom ? { top, bottom } : null;
}
