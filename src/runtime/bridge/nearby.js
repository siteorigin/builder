// ---------------------------------------------------------------------------
// The text and pictures just above and below the hovered element, so the editor's name for it keeps off them (#4940)
// ---------------------------------------------------------------------------

/** How far above and below the element is looked, in the page's pixels: the name's height at the canvas's smallest zooms. */
const REACH = 120;
/** The most nodes looked at and boxes reported, since this runs on every frame of a hover. */
const MAX_NODES = 120;
const MAX_BOXES = 24;
const PICTURES = new Set(['img', 'video', 'canvas', 'svg', 'iframe']);

// Read through the prototype: a form's control named "childNodes" or "parentNode" would hide the form's own.
const read = (name) => Object.getOwnPropertyDescriptor(Node.prototype, name).get;
let readers = null;

/**
 * The boxes of the lines of text and the pictures around `el` (whose box is `box`) that show above or below it, nearest
 * first as far as the page's tree goes: its siblings, then its ancestors'. Never its own content.
 */
export function nearbyBoxes(el, box) {
  readers ??= {
    parent: read('parentNode'),
    children: read('childNodes'),
    previous: read('previousSibling'),
    next: read('nextSibling')
  };
  const end = box.y + box.height;
  const from = box.y - REACH;
  const to = end + REACH;
  const out = [];
  let left = MAX_NODES;
  const full = () => left <= 0 || out.length >= MAX_BOXES;
  const add = (r) => {
    // In reach, and past the element's own rows: what sits only beside it is not where its name goes.
    if (r.width <= 1 || r.height <= 1 || r.bottom <= from || r.top >= to || (r.top >= box.y && r.bottom <= end)) return;
    if (r.right <= 0 || r.left >= innerWidth || out.length >= MAX_BOXES) return;
    out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
  };
  const range = document.createRange();
  const visit = (node, backwards) => {
    if (full()) return;
    left--;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.data.trim()) return;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) add(r);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') return;
    if (style.display !== 'contents') {
      const r = Element.prototype.getBoundingClientRect.call(node);
      if (PICTURES.has(node.localName)) return add(r);
      // Text kept for screen readers alone, clipped to a pixel.
      if (r.width <= 1 && r.height <= 1 && style.overflow !== 'visible') return;
      if (r.height && (r.bottom <= from || r.top >= to)) return;
    }
    const children = readers.children.call(node);
    for (let i = 0; i < children.length && !full(); i++) visit(children[backwards ? children.length - 1 - i : i], backwards);
  };
  for (let at = el; at && at !== document.body && !full(); at = readers.parent.call(at)) {
    // One step each way in turn, so a long run of siblings on one side never takes the whole budget.
    let before = readers.previous.call(at);
    let after = readers.next.call(at);
    while ((before || after) && !full()) {
      if (before) {
        visit(before, true);
        before = readers.previous.call(before);
      }
      if (after) {
        visit(after, false);
        after = readers.next.call(after);
      }
    }
  }
  return out;
}
