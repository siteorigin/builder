// ---------------------------------------------------------------------------
// The text and pictures just above and below the hovered element, so the editor's name for it keeps off them (#4940)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';

/** How far above and below the element is looked, in the editor's pixels: the name, and the room the outline keeps. */
const REACH = 30;
/** How far past the selection a margin handle's press target can reach, in the editor's pixels, with little or no margin:
 *  the padding grip just past its edge, the margin grip STACK beyond that, and half its target (SpacingHandles). */
const HANDLE_REACH = 12 + 26 + 12 + 2;
/** The most nodes looked at and boxes reported, since this runs on every frame of a hover. */
const MAX_NODES = 200;
const MAX_BOXES = 24;
const PICTURES = new Set(['img', 'video', 'canvas', 'svg', 'iframe']);

// Read through the prototype: a form's control named "childNodes" or "nodeType" would hide the form's own.
const read = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
let readers = null;

/**
 * The lines of text a selected box's margin handles keep off (#6725): around `el`, the element the handles are drawn
 * on (a code placement's root, which its wrapper may be larger than, and beside its other roots), whose box is `box`,
 * on each side as far out as its margin handle there reaches: at least HANDLE_REACH, and otherwise past its margin's
 * outer edge (`margin`, in page pixels, as the spacing report measured it). Nearest lines first, so a long paragraph
 * never fills the budget with its far ones. The outline and the grip read selNearby, measured as before, not these.
 */
export function marginNearby(el, box, margin) {
  const reach = (px) => Math.max(REACH, HANDLE_REACH, Math.max(0, px) * bridge.chromeScale + 12 + 2);
  return nearbyBoxes(el, box, false, { above: reach(margin.top), below: reach(margin.bottom) }, true);
}

/**
 * The boxes of the lines of text and the pictures around `el` (whose box is `box`) that show above or below it: from its
 * siblings and its ancestors' siblings, and what those hold. Never its own content. Without `pictures`, the text alone.
 * `far`: how far above and below it is looked, in the editor's pixels, the same both ways or `{ above, below }`.
 * `nearFirst`: each text's lines are read from the one nearest the element.
 */
export function nearbyBoxes(el, box, pictures = true, far = REACH, nearFirst = false) {
  readers ??= {
    type: read(Node.prototype, 'nodeType'),
    name: read(Element.prototype, 'localName'),
    parent: read(Node.prototype, 'parentNode'),
    first: read(Node.prototype, 'firstChild'),
    last: read(Node.prototype, 'lastChild'),
    previous: read(Node.prototype, 'previousSibling'),
    next: read(Node.prototype, 'nextSibling')
  };
  const end = box.y + box.height;
  const above = (typeof far === 'number' ? far : far.above) / bridge.chromeScale;
  const below = (typeof far === 'number' ? far : far.below) / bridge.chromeScale;
  const from = Math.max(0, box.y - above);
  const to = Math.min(innerHeight, end + below);
  const out = [];
  let left = MAX_NODES;
  const full = () => left <= 0 || out.length >= MAX_BOXES;
  /** A box as far as `clip` (what the boxes around it show) lets it show, where that is in reach. */
  const add = (r, clip) => {
    const x1 = Math.max(r.left, clip.left);
    const x2 = Math.min(r.right, clip.right);
    const y1 = Math.max(r.top, clip.top);
    const y2 = Math.min(r.bottom, clip.bottom);
    // In reach, and past the element's own rows: what sits only beside it is not where its name goes.
    if (x2 - x1 <= 1 || y2 - y1 <= 1 || y2 <= from || y1 >= to || (y1 >= box.y && y2 <= end)) return;
    out.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
  };
  // The runs of siblings still to read, each from the end nearest the element outwards. They take turns, one node each,
  // so a long run (a post's body) never takes the whole budget from another (the eyebrow above).
  const runs = [];
  const run = (node, step, clip) => node && runs.push({ node, step, clip });
  const page = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let at = el; at && at !== document.body; at = readers.parent.call(at)) {
    run(readers.previous.call(at), 'previous', page);
    run(readers.next.call(at), 'next', page);
  }
  const range = document.createRange();
  for (let i = 0; i < runs.length && !full(); i++) {
    const { node, step, clip } = runs[i];
    const following = readers[step].call(node);
    left--;
    const type = readers.type.call(node);
    if (type === Node.TEXT_NODE) {
      if (node.data.trim()) {
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        for (const r of nearFirst && step === 'previous' ? lines.reverse() : lines) {
          if (out.length >= MAX_BOXES) break;
          add(r, clip);
        }
      }
      run(following, step, clip);
      continue;
    }
    run(following, step, clip);
    if (type !== Node.ELEMENT_NODE) continue;
    // Most siblings on a long page are beyond the name's reach. Look up their styles only if they can matter.
    // A box with no height (including display:contents) can still have a child in reach.
    const r = Element.prototype.getBoundingClientRect.call(node);
    if (r.height && (r.bottom <= from || r.top >= to)) continue;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') continue;
    // A box placed out of the flow is not clipped by one that holds it only in the flow (not positioned itself).
    const placed = style.position === 'absolute' || style.position === 'fixed';
    let inner = placed && !clip.holds ? page : clip;
    if (style.display !== 'contents') {
      if (PICTURES.has(readers.name.call(node))) {
        if (pictures) add(r, inner);
        continue;
      }
      // Text kept for screen readers alone, clipped to a pixel.
      if (r.width <= 1 && r.height <= 1 && style.overflow !== 'visible') continue;
      // A box that clips what it holds (a carousel's track) shows none of what is past its edges.
      const x = style.overflowX !== 'visible';
      const y = style.overflowY !== 'visible';
      if (x || y)
        inner = {
          left: x ? Math.max(inner.left, r.left) : inner.left,
          right: x ? Math.min(inner.right, r.right) : inner.right,
          top: y ? Math.max(inner.top, r.top) : inner.top,
          bottom: y ? Math.min(inner.bottom, r.bottom) : inner.bottom,
          holds: style.position !== 'static'
        };
    }
    run(step === 'previous' ? readers.last.call(node) : readers.first.call(node), step, inner);
  }
  return out;
}

/** How far down from the top of the element's shown part its own content is looked at, in the editor's pixels: the
 *  name inside a tall container stands there, below any header the container's top has scrolled under. */
const OWN_TOP = 140;
/** And how far up from the foot of its shown part, where the name goes when the top is taken. */
const OWN_FOOT = 30;

/**
 * The boxes of the lines of text and the pictures inside `el` (whose box is `box`) near the top and the foot of the part
 * of it the page shows, so the name a tall container carries inside it keeps off its own words and pictures. Only what
 * reaches those bands is looked into; a box that clips what it holds shows none of what is past its edges. Without
 * `pictures`, the text alone.
 */
export function ownBoxes(el, box, pictures = true) {
  readers ??= {
    type: read(Node.prototype, 'nodeType'),
    name: read(Element.prototype, 'localName'),
    parent: read(Node.prototype, 'parentNode'),
    first: read(Node.prototype, 'firstChild'),
    last: read(Node.prototype, 'lastChild'),
    previous: read(Node.prototype, 'previousSibling'),
    next: read(Node.prototype, 'nextSibling')
  };
  const top = Math.max(0, box.y);
  const foot = Math.min(innerHeight, box.y + box.height);
  if (foot <= top) return [];
  const bands = [
    [top, Math.min(foot, top + OWN_TOP / bridge.chromeScale)],
    [Math.max(top, foot - OWN_FOOT / bridge.chromeScale), foot]
  ];
  const inBand = (y1, y2) => bands.some(([a, b]) => y2 > a && y1 < b);
  const out = [];
  let left = MAX_NODES;
  const clipped = (r, clip) => ({
    x1: Math.max(r.left, clip.left),
    x2: Math.min(r.right, clip.right),
    y1: Math.max(r.top, clip.top),
    y2: Math.min(r.bottom, clip.bottom)
  });
  const add = (r, clip) => {
    const { x1, x2, y1, y2 } = clipped(r, clip);
    if (x2 - x1 <= 1 || y2 - y1 <= 1 || !inBand(y1, y2)) return;
    out.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
  };
  const range = document.createRange();
  const page = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  // Depth first, in the page's order, from the element's first child.
  const stack = [{ node: readers.first.call(el), clip: page }];
  while (stack.length && left > 0 && out.length < MAX_BOXES) {
    const item = stack.pop();
    const { node, clip } = item;
    if (!node) continue;
    left--;
    const following = readers.next.call(node);
    if (following) stack.push({ node: following, clip });
    const type = readers.type.call(node);
    if (type === Node.TEXT_NODE) {
      if (node.data.trim()) {
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (out.length >= MAX_BOXES) break;
          add(r, clip);
        }
      }
      continue;
    }
    if (type !== Node.ELEMENT_NODE) continue;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') continue;
    let inner = clip;
    if (style.display !== 'contents') {
      const r = Element.prototype.getBoundingClientRect.call(node);
      if (PICTURES.has(readers.name.call(node))) {
        if (pictures) add(r, clip);
        continue;
      }
      // Text kept for screen readers alone, clipped to a pixel.
      if (r.width <= 1 && r.height <= 1 && style.overflow !== 'visible') continue;
      // Nothing of it reaches either band: what it holds in the flow doesn't either.
      if (r.height && !inBand(r.top, r.bottom) && style.position !== 'absolute' && style.position !== 'fixed') continue;
      const x = style.overflowX !== 'visible';
      const y = style.overflowY !== 'visible';
      if (x || y)
        inner = {
          left: x ? Math.max(clip.left, r.left) : clip.left,
          right: x ? Math.min(clip.right, r.right) : clip.right,
          top: y ? Math.max(clip.top, r.top) : clip.top,
          bottom: y ? Math.min(clip.bottom, r.bottom) : clip.bottom
        };
    }
    stack.push({ node: readers.first.call(node), clip: inner });
  }
  return out;
}
