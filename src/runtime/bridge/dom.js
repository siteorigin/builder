// ---------------------------------------------------------------------------
// The page's elements as the editor names them (descriptors, parts, list items and text bindings), messages to the
// editor, and the room an empty page keeps for its first section
// ---------------------------------------------------------------------------

import { hasCommandModifier } from '../../shared/shortcuts';
import { bridge, parentWin, PROTOCOL, sessionId } from './state.js';
import { shownPath } from './navigation.js';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
/** Whether a key press holds this computer's command modifier: Command on a Mac, whose Control keys edit text. */
export const commandHeld = (e) => hasCommandModifier({ meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey }, MAC);

/** Tells the editor `type`, handing it `transfer` (a port) with it. */
export function send(type, payload = {}, transfer = []) {
  if (!sessionId || parentWin === window) return;
  parentWin.postMessage(
    { protocolVersion: PROTOCOL, sessionId, navigationId: bridge.navigationId, revision: bridge.revision, type, payload },
    '*',
    transfer
  );
}

export function descOf(el) {
  return {
    ctx: el.getAttribute('data-so-ctx') || '',
    node: el.getAttribute('data-so-node') || '',
    items: el.getAttribute('data-so-items') || ''
  };
}
export function sameDesc(a, b) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.ctx === b.ctx &&
      a.node === b.node &&
      a.items === b.items &&
      (a.part || '') === (b.part || '') &&
      (a.partItem || '') === (b.partItem || '') &&
      a.slot === b.slot &&
      (a.bind || '') === (b.bind || ''))
  );
}
/**
 * The slot an empty slot's placeholder stands for, as the editor names it: its placement's descriptor and the slot's
 * name. Null for anything else, and for a placeholder that names no placement (one in a component's design).
 */
function slotDescOf(el) {
  if (!el.hasAttribute('data-so-slot-empty') || !el.hasAttribute('data-so-slot-node')) return null;
  return {
    ctx: el.getAttribute('data-so-slot-ctx') || '',
    node: el.getAttribute('data-so-slot-node') || '',
    items: el.getAttribute('data-so-slot-items') || '',
    slot: el.getAttribute('data-so-slot-empty') || ''
  };
}
/** The innermost of the editor's elements at `target` (itself or the nearest one around it), or null. */
export function innermost(target) {
  let el = target instanceof Element ? target : target?.parentElement;
  while (el && el !== document.documentElement) {
    if (HAS_ATTRIBUTE.call(el, 'data-so-node')) return el;
    el = PARENT.call(el);
  }
  return null;
}
/**
 * The code placement a marked part belongs to: the nearest of the editor's elements around it, when that is a code
 * component's. A mark inside content placed in a slot (an element of the page's own), or in no placement at all,
 * names no part.
 */
export function partOwner(el) {
  const at = innermost(PARENT.call(el));
  return at && at.hasAttribute('data-so-code') ? at : null;
}
/** The class the editor gives a code placement's declared part through the hook its styles take (see the generator). */
export const PART_CLASS = 'so-part--';
/** The class the editor gives a code placement's root through the hook its root styles take (CODE_ROOT_CLASS). */
export const CODE_ROOT_CLASS = 'so-code-root';
/**
 * The part a code component's element is: the one its author marked with `data-so-part`, or the one whose class the
 * placement gave it (`so-part--total`). Only attributes are read.
 */
function partIdOf(el) {
  if (HAS_ATTRIBUTE.call(el, 'data-so-part')) return GET_ATTRIBUTE.call(el, 'data-so-part') || '';
  // The placement's class comes after any the code writes itself, so the last one is the part's.
  let part = '';
  for (const c of CLASS_LIST.call(el)) if (c.startsWith(PART_CLASS) && c.length > PART_CLASS.length) part = c.slice(PART_CLASS.length);
  return part;
}
/**
 * Whether a code component's element is `part`: by its author's marker, or, without one, by any part class the
 * placement gave it. One element can take two parts' classes (a header's current page link is one of its menu links
 * too), and is found as either, while a click on it names the last (partIdOf).
 */
function marksPart(el, part) {
  if (HAS_ATTRIBUTE.call(el, 'data-so-part')) return GET_ATTRIBUTE.call(el, 'data-so-part') === part;
  return CLASS_LIST.call(el).contains(PART_CLASS + part);
}
/** The attribute a code component's author marks text with, through the hook only the preview gives it (#1074). */
export const TEXT_ATTR = 'data-so-text';
/**
 * The text a code component's author marked at `target`, as the editor names it: its placement's descriptor and the
 * marker (the property, or a list's field and the item, it shows). Null when the nearest marker is not inside that
 * placement's own markup (it is in content placed in a slot, or there is none before the editor's own element).
 */
export function textBindAt(target) {
  const el = markedAt(target);
  const owner = el && partOwner(el);
  return owner ? { ...descOf(owner), bind: el.getAttribute(TEXT_ATTR) } : null;
}
/** The marked text `target` is in, before any of the editor's own elements around it; null when there is none. */
function markedAt(target) {
  for (let el = target instanceof Element ? target : target?.parentElement; el && el !== document.documentElement; el = el.parentElement) {
    if (el.hasAttribute('data-so-node') || el.hasAttribute('data-so-slot-empty')) return null;
    if (el.getAttribute(TEXT_ATTR)) return el;
  }
  return null;
}
/**
 * Whether marked text being edited now shows something else: a list shown without keys gives its row to another item,
 * whose marker Svelte writes in place. What the page writes there then is that item's, never what was typed.
 */
export const markMoved = (e) => !!e.desc.bind && e.el.getAttribute(TEXT_ATTR) !== e.desc.bind;
/**
 * What was typed over marked text, as the last input left it: kept for an edit whose element the page reuses. Its
 * words are read while the element is still laid out, as a commit reads them (a copy's would run lines together).
 */
export function keepTyped() {
  if (bridge.editing && bridge.editing.desc.bind && !markMoved(bridge.editing))
    bridge.editing.typed = { el: bridge.editing.el.cloneNode(true), text: plainText(bridge.editing.el) };
}
/** Whether `el` is the text `desc` names: its marker, inside the markup of the code placement `desc` names. */
export function marksText(el, desc) {
  if (el.getAttribute(TEXT_ATTR) !== desc.bind) return false;
  const owner = partOwner(el);
  return !!owner && sameDesc(descOf(owner), { ctx: desc.ctx, node: desc.node, items: desc.items });
}
/**
 * The marked text the selection shows that an edit can begin on without a double-click (#2263): the editor's Edit
 * text, from its chip and menu, the keyboard's way in. Each is named as a double-click names it (textBindAt), with
 * whether it is rich text: the selected element itself when it is marked, else each marked element inside it, that
 * belongs to the selection's own code placement (not to content placed in its slot) and that beginTextEdit would type
 * into (HTML, holding no other of the editor's elements or marked text). Text in a heading comes first, the highest
 * heading first, then the rest in the order the page shows them: a section's Edit text begins on its heading, not on
 * the eyebrow above it (#4948). At most 20; the editor takes the first its project lets be typed over.
 */
export function selectedTexts(el) {
  // The element each entry names, so an edit begun on it is of that copy (beginTextEdit), whatever the page shows first.
  const offered = (bridge.offeredTexts = new Map());
  if (!el || bridge.mode !== 'edit') return [];
  const owner = el.hasAttribute('data-so-code') ? el : partOwner(el);
  if (!owner) return [];
  // Through the prototype: a form's control named "querySelectorAll" would hide the form's own.
  const marked = byHeading(
    [el, ...Element.prototype.querySelectorAll.call(el, `[${TEXT_ATTR}]`)].filter((t) => t.hasAttribute(TEXT_ATTR)),
    el
  );
  const out = [];
  // One per property or field: the editor takes or refuses a list's items together (one filled from a collection, say),
  // so a long list's rows never crowd out the text after it.
  const paths = new Set();
  for (const t of marked) {
    if (out.length >= 20) break;
    const bind = t.getAttribute(TEXT_ATTR);
    if (!bind || bind.length > 600 || !(t instanceof HTMLElement) || partOwner(t) !== owner) continue;
    const rich = t.classList.contains('so-rich');
    const path = `${bind.split('#')[0]} ${rich}`;
    if (paths.has(path) || !typeableText(t)) continue;
    paths.add(path);
    offered.set(`${bind} ${rich}`, t);
    out.push({ ...descOf(owner), bind, rich });
  }
  return out;
}
/**
 * Elements in page order, reordered so those in a heading (h1 to h6) inside `within` come first, the highest heading
 * first: what an Edit text on a section begins on (#4948).
 */
function byHeading(els, within) {
  const level = (t) => {
    const h = Element.prototype.closest.call(t, 'h1, h2, h3, h4, h5, h6');
    return h && Node.prototype.contains.call(within, h) ? Number(h.tagName[1]) : 7;
  };
  return els
    .map((t, i) => ({ t, i, level: level(t) }))
    .sort((a, b) => a.level - b.level || a.i - b.i)
    .map(({ t }) => t);
}
/** Whether text shows at this width, where an edit begun on it could take the keyboard's focus. */
export function shownText(el) {
  return !!rectOf(el) && getComputedStyle(el).visibility !== 'hidden';
}
/**
 * Whether marked text can be typed over where it shows: HTML holding no other of the editor's elements or marked
 * text, as beginTextEdit requires. Through the prototype: a form's control named "querySelector" would hide the form's own.
 */
export function typeableText(el) {
  return (
    el instanceof HTMLElement &&
    !Element.prototype.querySelector.call(el, `[data-so-node], [data-so-slot-empty], [${TEXT_ATTR}]`) &&
    shownText(el)
  );
}
/**
 * Whether the marked text at `target` (textBindAt) is shown as rich text, as an edit of it must match the property it
 * shows; null where beginTextEdit would refuse it, so the editor never says a double-click types there (#6366).
 */
export function typeableRichAt(target) {
  const el = target instanceof Element ? Element.prototype.closest.call(target, `[${TEXT_ATTR}]:not([${TEXT_ATTR}=""])`) : null;
  return el && typeableText(el) ? el.classList.contains('so-rich') : null;
}
/** The class prefix an item's own styles take, which the preview gives every item of a code placement's repeated parts. */
const ITEM_CLASS = 'so-oi-';
const partItemMaps = new WeakMap();
/**
 * Which item of which repeated part each item class names, in a code placement (`data-so-part-items`, written by the
 * generator): read once per value of the attribute, since the pointer reads it on every move.
 */
function partItemsOf(owner) {
  const raw = owner.getAttribute('data-so-part-items') || '';
  const cached = partItemMaps.get(owner);
  if (cached && cached.raw === raw) return cached.map;
  let map = null;
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed;
  } catch {
    map = null;
  }
  partItemMaps.set(owner, { raw, map });
  return map;
}
/** An item ID as the editor's item paths write it: "%" and "," escaped, so one ID stays one item. */
function encodeItem(id) {
  return String(id).replaceAll('%', '%25').replaceAll(',', '%2C');
}
/** The item (encoded) a code placement's repeated part is shown for, by the item class it carries; '' for none. */
export function partItemOf(el, owner, part) {
  const map = partItemsOf(owner);
  if (!map) return '';
  for (const c of CLASS_LIST.call(el)) {
    if (!c.startsWith(ITEM_CLASS) || !Object.hasOwn(map, c)) continue;
    const entry = map[c];
    if (Array.isArray(entry) && entry[0] === part && typeof entry[1] === 'string') return encodeItem(entry[1]);
  }
  return '';
}
/**
 * A marked part of a code placement: its placement's descriptor and the part's ID, or null for anything else. A part
 * shown once per item of a list names its item (`partItem`, apart from the items the placement itself is shown for),
 * so one card is picked rather than all of them.
 */
export function partDesc(el) {
  // A form control named “hasAttribute” can shadow the method on its form.
  if (HAS_ATTRIBUTE.call(el, 'data-so-node')) return null;
  const part = partIdOf(el);
  const owner = part ? partOwner(el) : null;
  if (!owner) return null;
  const item = partItemOf(el, owner, part);
  return { ...descOf(owner), part, ...(item ? { partItem: item } : {}) };
}
const FRAME_TAGS = new Set(['IFRAME', 'EMBED', 'OBJECT']);
// The elements' own accessors: a form control named like one ("children") shadows it on its form.
const CHILDREN = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
const RECT = Element.prototype.getBoundingClientRect;
/**
 * The embedded frames (iframes, embeds and objects) shown as `el`'s own content: its children, and the children of a
 * code placement's wrapper among them, which has no box of its own (`display: contents`, see the generator). Only
 * attributes and tag names are read.
 */
function ownFrames(el, out) {
  for (const child of CHILDREN.call(el)) {
    if (FRAME_TAGS.has(child.tagName)) out.push(child);
    else if (HAS_ATTRIBUTE.call(child, 'data-so-code') && HAS_ATTRIBUTE.call(child, 'data-so-node')) ownFrames(child, out);
  }
  return out;
}
/**
 * What is at (x, y), given the element the browser found there: that element, or the embedded frame shown as its own
 * content at the point. Edit takes the pointer from every frame (bridge.client.js), so the browser finds the box
 * behind one, which need not be the frame's own placement: a code component whose root is the frame has a wrapper
 * with no box. A frame inside another box of its own would have had that box found, and is not looked for; only the
 * frames found are measured, and one that is hidden (`visibility`, a closed disclosure) is not there.
 */
export function frameAt(target, x, y) {
  if (!(target instanceof Element)) return target;
  let hit = null;
  for (const frame of ownFrames(target, [])) {
    const r = RECT.call(frame);
    if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
    if (typeof frame.checkVisibility === 'function' && !frame.checkVisibility({ visibilityProperty: true })) continue;
    hit = frame;
  }
  return hit || target;
}
/** The picture an element is, or is part of. One settling in is its frame (SoImage's), which holds still while the image inside it scales. */
export function pictureAround(el) {
  return el.closest('.so-img-frame') || el.closest('.so-img, img, picture');
}
/**
 * The picture under a point where what is there was hit through something laid over it: a card's title link stretched
 * over the whole card by its pseudo-element, or an empty overlay. Only a picture inside what that is positioned in (its
 * offset parent) counts, and nothing behind an opaque fill. Read through the prototypes: a form's controls can be named
 * like any of these.
 */
export function pictureUnder(hit, x, y) {
  if (!(hit instanceof HTMLElement)) return null;
  const within = (r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get;
  if (Array.prototype.some.call(Element.prototype.getClientRects.call(hit), within) && text.call(hit).trim()) return null;
  const card = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent').get.call(hit);
  if (!card) return null;
  const holds = (outer, el) => Node.prototype.contains.call(outer, el);
  for (const el of document.elementsFromPoint(x, y)) {
    const pic = holds(card, el) ? pictureAround(el) : null;
    if (pic && holds(card, pic)) return pic;
    if (!holds(el, hit) && !/rgba|\/|transparent/.test(getComputedStyle(el).backgroundColor)) return null;
  }
  return null;
}
/**
 * A link or button a theme stretches over its card (`a::after { position: absolute; inset: 0 }`, a whole-card tap)
 * takes no pointer in Edit beyond its own box, marked `so-stretched-link` or not (#6448): the browser would report the
 * link over the card's picture, and a double-click there would edit the title. So the picture and the card's text stay
 * pickable, and the title is picked by its own words. Preview, which sets nothing, keeps the whole-card link. Important,
 * so a theme's own rule for the layer cannot hand it the pointer back in Edit. A sheet of its own, so a press can look
 * past it for a moment (layerOwner).
 */
let layersPass = null;
/** The style holding that rule, made the first time it is asked for: bridge.client.js adds it to the page. */
export function layersPassStyle() {
  if (!layersPass) {
    layersPass = document.createElement('style');
    layersPass.textContent =
      'html[data-so-editing] :is(a, button, .so-stretched-link)::before, html[data-so-editing] :is(a, button, .so-stretched-link)::after { pointer-events: none !important; }';
  }
  return layersPass;
}
const PRESSES = new Set(['click', 'dblclick', 'contextmenu']);
/**
 * The link or button a press at (x, y) was on through a layer it draws past its own box, when only that link's own
 * surroundings are under the layer: an icon a link draws with its `::after` (layersPassStyle lets the press through to
 * the box around the link). A layer laid over something else (a card's picture) leaves the press with that. Only a
 * press looks, and only on a box with a link inside: the sheet is set aside for one hit test, and no element's box is
 * read.
 */
function layerOwner(target, x, y) {
  const sheet = layersPass?.sheet;
  if (!sheet || !(target instanceof Element) || !QUERY.call(target, 'a, button, .so-stretched-link')) return target;
  let hit;
  sheet.disabled = true;
  try {
    hit = document.elementFromPoint(x, y);
  } finally {
    sheet.disabled = false;
  }
  const owner = hit instanceof Element ? hit.closest('a, button, .so-stretched-link') : null;
  return owner && owner !== target && CONTAINS.call(target, owner) && drawsIcon(owner) ? hit : target;
}
const CONTAINS = Node.prototype.contains;
const QUERY = Element.prototype.querySelector;
/** Whether what `el` lays out of the flow is drawn (an icon), with no clear layer stretched over what is around it. */
function drawsIcon(el) {
  const layers = ['::before', '::after']
    .map((pseudo) => getComputedStyle(el, pseudo))
    .filter((s) => s.content !== 'none' && (s.position === 'absolute' || s.position === 'fixed'));
  const drawn = (s) => s.content !== '""' || s.backgroundImage !== 'none' || s.backgroundColor !== 'rgba(0, 0, 0, 0)';
  return layers.length > 0 && layers.every(drawn);
}
/**
 * Whether letters of the marked text `el` that show are laid out at (x, y): its lines' own boxes, never the room around
 * them, nor the letters of other text or content placed inside it.
 */
function lettersAt(el, x, y) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.data.trim()) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects())
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
        if (markedAt(n) === el && n.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
  }
  return false;
}
const DRAWN = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'EMBED', 'OBJECT']);
/**
 * Whether `el` hides what is behind it: a picture, an icon or a frame, or a fill over its whole box that lets nothing
 * through. A background drawn in part of the box (a link's underline) or see-through hides nothing.
 */
function hides(el) {
  if (DRAWN.has(el.tagName) || el instanceof SVGElement) return true;
  const s = getComputedStyle(el);
  const clear = /rgba|transparent| \/ /;
  if (!clear.test(s.backgroundColor)) return true;
  return s.backgroundImage !== 'none' && !clear.test(s.backgroundImage) && /^(auto|cover|100%|100% 100%)$/.test(s.backgroundSize);
}
/**
 * The marked text whose own letters are at (x, y) under `over`, marked text of the same code placement whose letters are
 * not there; null when there is none, or something hides it.
 */
function textUnder(over, x, y) {
  const owner = partOwner(over);
  if (!owner) return null;
  const stack = document.elementsFromPoint(x, y);
  const texts = stack.map(markedAt);
  const at = texts.findIndex((t) => t && t !== over && !CONTAINS.call(t, over) && !CONTAINS.call(over, t) && partOwner(t) === owner);
  if (at < 0 || !lettersAt(texts[at], x, y) || lettersAt(over, x, y) || stack.slice(0, at).some(hides)) return null;
  return texts[at];
}
/** The marked text letting the pointer through to the text under it (reachCovered), and its style as the page had it. */
let passing = null;
/** Gives marked text that lets the pointer through its pointer back, unless the page has styled it since. */
export function endPassing() {
  if (!passing) return;
  const { over, value, priority, styled } = passing;
  passing = null;
  const now = [over.style.getPropertyValue('pointer-events'), over.style.getPropertyPriority('pointer-events')];
  if (now[0] !== 'none' || now[1] !== 'important') return;
  if (value) over.style.setProperty('pointer-events', value, priority);
  else over.style.removeProperty('pointer-events');
  if (!styled && !over.getAttribute('style')) over.removeAttribute('style');
}
/**
 * What is at (x, y) in Edit, where the browser found `target`, once marked text laid over another's letters lets the
 * pointer through to them (#6849). A theme gives a small link a fingertip's room with padding its margins take back, so
 * the link covers the label beside it: what the website wants, while in Edit the label's letters are the label's. The
 * link takes no pointer for as long as the pointer is on those letters (endPassing), so the browser itself finds the
 * label there for a hover, a press, a caret and a drag, while it is edited too.
 */
export function reachCovered(target, x, y) {
  if (passing) {
    const { over, under } = passing;
    if (over.isConnected && markedAt(target) === under && lettersAt(under, x, y) && !lettersAt(over, x, y)) return target;
    endPassing();
    target = document.elementFromPoint(x, y) ?? target;
  }
  const over = markedAt(target);
  const under = over && textUnder(over, x, y);
  if (!under) return target;
  const { style } = over;
  passing = {
    over,
    under,
    value: style.getPropertyValue('pointer-events'),
    priority: style.getPropertyPriority('pointer-events'),
    styled: over.hasAttribute('style')
  };
  style.setProperty('pointer-events', 'none', 'important');
  const hit = document.elementFromPoint(x, y);
  if (hit && markedAt(hit) === under) return hit;
  endPassing();
  return target;
}
/** Where the pointer was last, with no button held, and what it was on; null while one is, and off the page. */
let pointer = null;
/**
 * The pointer is at `e`: what it is on there, in Edit through what covers it (reachCovered). Not with a button held: words dragged over keep to
 * the text the drag began in, until it is let go. The browser looks once for a move and the `mouseover` it sends before
 * it, so what that one found, with the pointer let through or given back, is what the move is on.
 */
export function followPointer(e) {
  const { clientX: x, clientY: y } = e;
  const told = e.type === 'mousemove' && pointer && pointer.x === x && pointer.y === y && pointer.on.isConnected;
  const from = told ? pointer.on : e.target;
  if (e.buttons) pointer = null;
  else pointer = { x, y, on: bridge.mode === 'edit' ? reachCovered(from, x, y) : from };
  return pointer ? pointer.on : e.target;
}
/** What is under a pointer that stayed put, found again: the page moved under it, or another point was asked about. */
export function reachAgain() {
  if (!pointer || bridge.mode !== 'edit') return;
  const target = document.elementFromPoint(pointer.x, pointer.y);
  if (target) pointer.on = reachCovered(target, pointer.x, pointer.y);
}
/** The pointer left the page. */
export function pointerLeft() {
  pointer = null;
  endPassing();
}
/**
 * What a pointer event in Edit is on (see layerOwner and frameAt). A click with no pointer (Enter or Space on a
 * control, or one the page's own code made) has no point: it is on its target.
 */
export function eventTarget(e) {
  if (e.type === 'click' && !e.pointerType) return e.target;
  const target = frameAt(e.target, e.clientX, e.clientY);
  return target === e.target && PRESSES.has(e.type) ? layerOwner(target, e.clientX, e.clientY) : target;
}
/**
 * What the pointer is on, as the editor names it: the innermost marked part of a code placement or editor element
 * at `target`, with its descriptor; null when there is none.
 */
export function pointedAt(target) {
  for (let el = target instanceof Element ? target : target?.parentElement; el && el !== document.documentElement; el = el.parentElement) {
    if (el.hasAttribute('data-so-node')) return { el, desc: descOf(el) };
    const slot = slotDescOf(el);
    if (slot) return { el, desc: slot };
    const desc = partDesc(el);
    if (desc) return { el, desc };
  }
  return null;
}
/**
 * The editor's elements at `target`, innermost first. Only attributes and tag names are read: anything that makes
 * the browser lay the page out (an element's text, its box) would do so on every move of the pointer. With `parts`,
 * the parts a code component's author marked are named too, each just inside the placement it belongs to. `els`, when
 * given, gets the element each descriptor names, in the same order.
 */
export function chainFrom(target, parts = false, els = null) {
  const chain = [];
  for (
    let el = parts ? (target instanceof Element ? target : target?.parentElement) : innermost(target);
    el && el !== document.documentElement;
    el = el.parentElement
  ) {
    if (el.hasAttribute('data-so-node')) {
      chain.push({ ...descOf(el), tag: el.tagName.toLowerCase(), code: el.hasAttribute('data-so-code') });
      if (els) els.push(el);
    } else if (parts) {
      // An empty slot's placeholder names that slot of its placement, innermost.
      const desc = slotDescOf(el) || partDesc(el);
      if (desc) {
        chain.push({ ...desc, tag: el.tagName.toLowerCase() });
        if (els) els.push(el);
      }
    }
  }
  return chain;
}

/**
 * What a comment pin dropped at `target` lands on (#4547): the editor's elements there, innermost first, with each one's
 * box, for the editor to choose the element and place the pin in it. Read on a click or a drop, never on a move.
 */
export function pinChain(target) {
  const els = [];
  const chain = chainFrom(target, true, els);
  // Which of the elements its descriptor finds each one is, in the page's order: a part a code component shows several
  // times, with nothing in the model to tell the copies apart (a header's links), is told apart by it. Counted as the
  // editor looks for it again (descOf): a code part among every copy of its placement, whatever list item it is in.
  const counted = (d) => (d.part !== undefined ? { ...d, items: '' } : d);
  return { chain, rects: els.map(rectOf), nths: els.map((el, i) => Math.max(0, findAll(counted(chain[i])).indexOf(el))) };
}
let plainSheet = null;
/**
 * The text of `el` as its words are, laid out (lines run apart as they show) but not as a style shows them: `innerText`
 * applies `text-transform`, so an element shown in capitals would read, and be saved, in capitals (#4057). The reading
 * is made with a constructed style sheet that sets the transform aside for the page, taken off straight after: nothing
 * in the page's own markup is touched, so no observer of it hears of the reading. What the site shows beside the words
 * (a payment link's price, marked `data-so-aside`) is left out of them.
 */
export function plainText(el) {
  // An element no longer in the page (one an update replaced mid-edit) is read as its text, which no style sheet
  // reaches: what the site shows beside its words is taken out of a copy first.
  if (!el.isConnected && el.querySelector && el.querySelector('[data-so-aside]')) {
    const copy = el.cloneNode(true);
    for (const aside of copy.querySelectorAll('[data-so-aside]')) aside.remove();
    return copy.textContent || '';
  }
  const doc = el.ownerDocument;
  try {
    plainSheet ??= new CSSStyleSheet();
    // What the site shows beside an element's own words (a payment link's price, `data-so-aside`) is no part of them.
    plainSheet.replaceSync(
      '*, *::before, *::after, *::first-line, *::first-letter { text-transform: none !important; } [data-so-aside] { display: none !important; }'
    );
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, plainSheet];
  } catch {
    return el.innerText || '';
  }
  try {
    return el.innerText || '';
  } finally {
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((x) => x !== plainSheet);
  }
}
export function textPreview(el) {
  const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
  return t.length > 80 ? t.slice(0, 77) + '…' : t;
}
export function cssEscape(s) {
  return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}
/**
 * On the page's own elements a move dropped on the canvas hides until the page shows it (move-preview.js): the moved
 * element where it was, and an empty slot's placeholder where it lands.
 */
export const MOVE_HIDDEN = 'data-so-move-hidden';
/** Elements the page shows: not ones a move hides meanwhile, whose copy stands where the move puts them. */
const notMoved = (els) => (bridge.moving ? els.filter((el) => !Element.prototype.closest.call(el, `[${MOVE_HIDDEN}]`)) : els);
export function findAll(desc) {
  if (!desc) return [];
  // A placement's empty slot: its placeholder, wherever the placement's component shows the slot.
  if (typeof desc.slot === 'string') {
    const sel = `[data-so-slot-empty="${cssEscape(desc.slot)}"][data-so-slot-ctx="${cssEscape(desc.ctx)}"][data-so-slot-node="${cssEscape(desc.node)}"]`;
    return notMoved(
      [...document.querySelectorAll(sel)].filter((el) => !desc.items || (el.getAttribute('data-so-slot-items') || '') === desc.items)
    );
  }
  const sel = `[data-so-ctx="${cssEscape(desc.ctx)}"][data-so-node="${cssEscape(desc.node)}"]`;
  const els = notMoved(
    [...document.querySelectorAll(sel)].filter((el) => !desc.items || (el.getAttribute('data-so-items') || '') === desc.items)
  );
  const part = typeof desc.part === 'string' && desc.part ? desc.part : '';
  // Text a code placement's author marked: every element of its own markup carrying that marker.
  if (typeof desc.bind === 'string' && desc.bind)
    return els
      .filter((el) => el.hasAttribute('data-so-code'))
      .flatMap((el) => [...el.querySelectorAll(`[${TEXT_ATTR}="${cssEscape(desc.bind)}"]`)].filter((t) => partOwner(t) === el));
  if (!part) return els;
  const item = typeof desc.partItem === 'string' ? desc.partItem : '';
  // A marked part of a code placement: every element of that placement's own markup carrying the marker (the
  // author's code can show one more than once), never one in another placement or in content placed in a slot. One
  // item's part is the elements of it shown for that item.
  const marked = `[data-so-part="${cssEscape(part)}"], .${cssEscape(PART_CLASS + part)}`;
  return els
    .filter((el) => el.hasAttribute('data-so-code'))
    .flatMap((el) =>
      [...el.querySelectorAll(marked)].filter(
        (p) =>
          !HAS_ATTRIBUTE.call(p, 'data-so-node') && marksPart(p, part) && partOwner(p) === el && (!item || partItemOf(p, el, part) === item)
      )
    );
}
/**
 * The CSS selector for every element `desc` names, as findAll finds them: a placement's own elements, or a code
 * placement's marked part (#4900), each element of that placement's own markup carrying the marker (an author's
 * `data-so-part` over any part class), never one in content placed in its slot. One item's part is the elements shown
 * for that item, by the item classes the placements' maps give it: none when no placement shows that item now.
 */
/**
 * The box a code placement's own handles measure and move: its root element, inside the placement's wrapper (which
 * lays out nothing of its own, display: contents). The element the placement gave its root's class, else the first
 * element of its markup the page shows (a closed dialog or a style element before it is not its root). Anything else is
 * itself.
 */
export function ownBoxOf(el) {
  if (!el || !el.hasAttribute || !el.hasAttribute('data-so-code') || getComputedStyle(el).display !== 'contents') return el;
  for (const c of el.children) if (c.classList.contains(CODE_ROOT_CLASS)) return c;
  for (const c of el.children) if (!NOT_BOXES.has(c.tagName) && getComputedStyle(c).display !== 'none') return c;
  return el;
}
const NOT_BOXES = new Set(['STYLE', 'SCRIPT', 'TEMPLATE', 'LINK', 'META']);

/** selectorOf for the box a placement's own handles move (ownBoxOf): a code placement's root, inside its wrapper. */
export function boxSelectorOf(desc) {
  const own = selectorOf(desc);
  if (typeof desc.part === 'string' && desc.part) return own;
  const first = findAll(desc)[0];
  const box = first && ownBoxOf(first);
  if (!box || box === first) return own;
  const wrap = `${own}[data-so-code]`;
  if (box.classList.contains(CODE_ROOT_CLASS)) return `${wrap} > .${cssEscape(CODE_ROOT_CLASS)}`;
  return `${wrap} > :nth-child(${[...first.children].indexOf(box) + 1})`;
}

export function selectorOf(desc) {
  const items = desc.items ? `[data-so-items="${cssEscape(desc.items)}"]` : '';
  const own = `[data-so-ctx="${cssEscape(desc.ctx)}"][data-so-node="${cssEscape(desc.node)}"]${items}`;
  const part = typeof desc.part === 'string' ? desc.part : '';
  if (!part) return own;
  const wrap = `${own}[data-so-code]`;
  const marked = `:is([data-so-part="${cssEscape(part)}"], .${cssEscape(PART_CLASS + part)}:not([data-so-part]))`;
  const mine = `${wrap} ${marked}:not([data-so-node]):not(${wrap} [data-so-node] *)`;
  const item = typeof desc.partItem === 'string' ? desc.partItem : '';
  if (!item) return mine;
  const classes = new Set();
  for (const owner of document.querySelectorAll(wrap)) {
    const map = partItemsOf(owner);
    if (!map) continue;
    for (const [c, entry] of Object.entries(map))
      if (
        c.startsWith(ITEM_CLASS) &&
        Array.isArray(entry) &&
        entry[0] === part &&
        typeof entry[1] === 'string' &&
        encodeItem(entry[1]) === item
      )
        classes.add(c);
  }
  // No item class for it: a selector that matches nothing, rather than every item's.
  return classes.size ? `${mine}:is(${[...classes].map((c) => `.${cssEscape(c)}`).join(', ')})` : `${mine}:not(*)`;
}
/** The box an element is laid out as (with display: contents, its first child that shows), and whether its container
 *  lays its items out by CSS order: only a flex or grid container does. */
export function layoutItem(el) {
  const shows = (c) => {
    const position = getComputedStyle(c).position;
    if (position === 'absolute' || position === 'fixed') return false;
    const r = c.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  // The first child that lays out, through children that lay out no box either (an image's <picture>).
  const laid = (box) => {
    // Through the prototype: a form's control named "children" would hide the form's own.
    for (const c of Object.getOwnPropertyDescriptor(Element.prototype, 'children').get.call(box)) {
      if (getComputedStyle(c).display !== 'contents') {
        if (shows(c)) return c;
      } else {
        const inner = laid(c);
        if (inner) return inner;
      }
    }
    return null;
  };
  const item = getComputedStyle(el).display === 'contents' ? laid(el) || el : el;
  let parent = item.parentElement;
  while (parent && getComputedStyle(parent).display === 'contents') parent = parent.parentElement;
  return { item, ordered: !!parent && /(^|-)(flex|grid)$/.test(getComputedStyle(parent).display) };
}
/** The CSS order a layout item's own styles give it, whether or not its container lays items out by it: a flex or
 *  grid container it is moved into would. */
export function ownOrder(item) {
  const order = Number.parseInt(getComputedStyle(item).order, 10);
  return Number.isSafeInteger(order) ? order : 0;
}
/**
 * An element's box in the frame, or null with none. `shown`: only a box the page paints, so content laid out in a
 * closed disclosure's body (content-visibility: hidden), which sits where what follows the disclosure shows, has none
 * (#6423).
 */
export function rectOf(el, shown = false) {
  // Only `true`: `.map(rectOf)` passes each element's index here.
  shown = shown === true;
  // Through the prototype: a form's control named "getBoundingClientRect" would hide the form's own.
  let r = Element.prototype.getBoundingClientRect.call(el);
  if (getComputedStyle(el).display === 'contents') {
    let x1 = Infinity,
      y1 = Infinity,
      x2 = -Infinity,
      y2 = -Infinity;
    // A child that lays out no box either (an image's <picture>) is measured by what is inside it.
    for (const c of Object.getOwnPropertyDescriptor(Element.prototype, 'children').get.call(el)) {
      const cr = rectOf(c, shown);
      if (!cr) continue;
      x1 = Math.min(x1, cr.x);
      y1 = Math.min(y1, cr.y);
      x2 = Math.max(x2, cr.x + cr.width);
      y2 = Math.max(y2, cr.y + cr.height);
    }
    if (x1 === Infinity) return null;
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }
  if (!r.width && !r.height) return null;
  if (shown && Element.prototype.checkVisibility?.call(el) === false) return null;
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Whether the page lays an element out and paints it: one under display:none (on itself or around it) has no box, and
 *  one under content-visibility:hidden (hidden="until-found" included) is laid out but not shown. */
const laidOut = (el) => Element.prototype.getClientRects.call(el).length > 0 && Element.prototype.checkVisibility?.call(el) !== false;
/** Whether `el`, laid out as its children inside `host`, is in what `host` shows: not in a closed disclosure's body, nor
 *  in one whose content the page skips (content-visibility:hidden on `host` itself). */
function shownIn(el, host) {
  if (getComputedStyle(host).contentVisibility === 'hidden') return false;
  if (host.tagName !== 'DETAILS' || host.open) return true;
  // A closed one whose content the editor shows for the selection (hidden-reveal.js, the bridge's own styles).
  if (host.hasAttribute('data-so-shown') && document.documentElement.hasAttribute('data-so-editing')) return true;
  let child = el;
  while (child.parentElement !== host) child = child.parentElement;
  return child.tagName === 'SUMMARY' && child === host.querySelector(':scope > summary');
}
/** The box an element's content is laid out in: its nearest ancestor that is not laid out as its children. */
function boxHost(el) {
  let p = el.parentElement;
  while (p && getComputedStyle(p).display === 'contents') p = p.parentElement;
  return p;
}
/** How many siblings flowNeighbour looks through at each level: a long run of empty ones (copies of an empty part) is
 *  not searched to its end for every copy on every frame. */
const NEIGHBOUR_LOOK = 50;
/** The box beside `el` in the flow of `host`, before it (`dir` -1) or after it (1): the nearest sibling with a box that
 *  is not taken out of the flow, through the wrappers around `el` that are laid out as their children. */
function flowNeighbour(el, host, dir) {
  for (let n = el; n && n !== host; n = n.parentElement)
    for (
      let s = dir < 0 ? n.previousElementSibling : n.nextElementSibling, k = 0;
      s && k < NEIGHBOUR_LOOK;
      s = dir < 0 ? s.previousElementSibling : s.nextElementSibling, k++
    ) {
      const position = getComputedStyle(s).position;
      if (position === 'absolute' || position === 'fixed') continue;
      const r = rectOf(s);
      if (r) return r;
    }
  return null;
}
/**
 * Where a selected element with no size sits on the page (#4515), as a box of no height, no width or neither, or null
 * when the page does not lay it out (display:none on it or around it, or no longer on the page). An element of its
 * own box is where the page put it. A wrapper laid out as its children, with none that show, is where its content
 * would go: in a flow of blocks, across its box's content after what comes before it (or before what comes after it);
 * in a flex or grid layout, which could place its content anywhere, at the start of that layout's content.
 */
export function anchorOf(el) {
  // Through the prototypes: a form's control named "isConnected" or "clientWidth" would hide the form's own.
  if (!Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected').get.call(el)) return null;
  if (getComputedStyle(el).display !== 'contents') {
    if (!laidOut(el)) return null;
    const r = Element.prototype.getBoundingClientRect.call(el);
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
  const host = boxHost(el);
  if (!host || !laidOut(host) || !shownIn(el, host)) return null;
  // Text straight inside it shows, which the boxes of its children leave out.
  const range = document.createRange();
  range.selectNodeContents(el);
  const t = range.getBoundingClientRect();
  if (t.width || t.height) return { x: t.left, y: t.top, width: t.width, height: t.height };
  const hs = getComputedStyle(host);
  const px = (v) => Number.parseFloat(v) || 0;
  const hr = Element.prototype.getBoundingClientRect.call(host);
  const left = hr.left + px(hs.borderLeftWidth) + px(hs.paddingLeft);
  const top = hr.top + px(hs.borderTopWidth) + px(hs.paddingTop);
  const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth').get.call(host);
  const width = Math.max(0, inner - px(hs.paddingLeft) - px(hs.paddingRight));
  if (/(^|-)(flex|grid)$/.test(hs.display)) return { x: hs.direction === 'rtl' ? left + width : left, y: top, width: 0, height: 0 };
  const before = flowNeighbour(el, host, -1);
  const after = before ? null : flowNeighbour(el, host, 1);
  return { x: left, y: before ? before.y + before.height : after ? after.y : top, width, height: 0 };
}

let emptySpaceSheet = null;
export function setEmptySpace(next) {
  const height = next && Number.isFinite(next.height) ? Math.min(4000, Math.max(0, Math.ceil(next.height))) : 0;
  bridge.emptySpace =
    next && typeof next.key === 'string'
      ? { key: next.key, path: shownPath(), header: Array.isArray(next.header) ? next.header.slice(0, 50) : [] }
      : null;
  if (!emptySpaceSheet) {
    emptySpaceSheet = document.createElement('style');
    document.head.appendChild(emptySpaceSheet);
  }
  const css = bridge.emptySpace ? `html[data-so-editing] main#main:not(:has(> *)) { min-height: ${height}px; }` : '';
  if (emptySpaceSheet.textContent !== css) emptySpaceSheet.textContent = css;
}
/** Where that room is now, in the frame: the <main>'s top and height, and how far down the shared header reaches
 *  (a header that stays at the top while the page scrolls covers the start of it). */
export function emptyArea() {
  if (!bridge.emptySpace || bridge.mode !== 'edit') return null;
  const main = document.getElementById('main');
  // The first section is on the page before the editor hears that it shows.
  if (!main || main.querySelector(':scope > *')) return null;
  const r = Element.prototype.getBoundingClientRect.call(main);
  const headers = bridge.emptySpace.header.flatMap((desc) => findAll(desc).map(rectOf).filter(Boolean).slice(0, 1));
  return { key: bridge.emptySpace.key, top: r.top, height: r.height, headerBottom: Math.max(0, ...headers.map((h) => h.y + h.height)) };
}

/** The shared header's boxes in view, one for each thing it holds at its top level: the editor keeps its Add buttons
 *  off them. One scrolled away is left out, so scrolling on past it changes nothing the editor draws. */
export function headerBoxes() {
  if (bridge.mode !== 'edit') return [];
  const shell = '[data-so-ctx="shell:header"], [data-so-ctx^="shell:header|"]';
  return [...document.querySelectorAll(shell)]
    .filter((el) => !el.parentElement?.closest(shell))
    .map(rectOf)
    .filter((r) => r && r.width && r.height && r.y + r.height > 0 && r.y < innerHeight);
}

/** Read through the prototype, as the getters in readability.js are: a form's control named "hasAttribute" would hide it. */
export const HAS_ATTRIBUTE = Element.prototype.hasAttribute;
const GET_ATTRIBUTE = Element.prototype.getAttribute;
/** An element's parent and classes, read the same way: a control named "parentElement" would loop a walk up. */
export const PARENT = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;
const CLASS_LIST = Object.getOwnPropertyDescriptor(Element.prototype, 'classList').get;
