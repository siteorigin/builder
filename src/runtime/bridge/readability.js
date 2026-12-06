// ---------------------------------------------------------------------------
// Readability checks: contrast, overlapping boxes, clipped text and tap targets. Computed styles and geometry
// only: nothing here reads a pixel, so a colour only a picture decides (text over a photo) is reported as unverified.
// ---------------------------------------------------------------------------

import { descOf, HAS_ATTRIBUTE, partDesc, rectOf, textPreview } from './dom.js';
import {
  backgroundOf,
  clamp,
  colorReader,
  contrastOf,
  fade,
  hexOf,
  luminance,
  NONE,
  onCanvas,
  over,
  pm,
  ratioText,
  topLevel
} from './colors.js';
import { scopeTag, textsUnder } from './inspect.js';

/** Text this size or larger (CSS px), or this size and bold, needs only the lower ratio (WCAG 2.2 AA, 1.4.3). */
const LARGE_TEXT_PX = 24;
const LARGE_BOLD_TEXT_PX = 18.66;
/** Below this width a measurement is a phone's (as the editor's phone styles are, see @shared/styles scopeForWidth). */
export const PHONE_MAX_WIDTH = 768;
/** The smallest comfortable touch target in CSS px (WCAG 2.5.5, enhanced). */
const TAP_TARGET_PX = 44;
/** How much of the page one inspection measures: text elements, sibling pairs and text nodes inside one box. */
const MAX_TEXT_ELEMENTS = 3000;
const MAX_PAIRS = 5000;
const MAX_SIBLINGS = 60;
const MAX_CLIP_TEXT_NODES = 400;
/** Gradient colour combinations one text element is measured against. */
const MAX_COMBINATIONS = 400;
/** The findings a report lists; each kind present keeps at least one, and the counts in `checks` are never capped. */
export const MAX_ISSUES = 40;

/** The nearest element (itself or around it) that makes a box: a wrapper with display: contents makes none. */
export function boxed(el) {
  let e = el;
  while (e && parentOf(e) && getComputedStyle(e).display === 'contents') e = parentOf(e);
  return e;
}

/** Whether `el` is drawn: laid out, not hidden or inside a closed disclosure, and not faded out. */
export function drawn(el) {
  if (!el.isConnected) return false;
  // Text directly in a wrapper that makes no box is drawn where the box around it is.
  if (getComputedStyle(el).display === 'contents') {
    const host = boxed(el);
    return host !== el && getComputedStyle(el).visibility === 'visible' && drawn(host);
  }
  // Through the prototype: a form's control named like either method would hide the form's own.
  if (!Element.prototype.getClientRects.call(el).length) return false;
  if (Element.prototype.checkVisibility)
    return Element.prototype.checkVisibility.call(el, { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  for (let e = el; e && e.nodeType === 1; e = parentOf(e)) {
    const s = getComputedStyle(e);
    if (s.display === 'none' || Number(s.opacity) === 0) return false;
  }
  return getComputedStyle(el).visibility === 'visible';
}

/** Hidden on purpose but read out (the "screen readers only" pattern): a box of a pixel or less, or clipped away. */
export function visuallyHidden(el, s = getComputedStyle(el)) {
  const r = boxRect(el);
  if (r.width <= 1 || r.height <= 1) return true;
  if (/rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(s.clip)) return true;
  return /inset\(\s*50%/.test(s.clipPath);
}

/**
 * Whether `el` shows only through an ancestor that clips to a pixel or less, as the visually hidden pattern does (a
 * form's spam trap, a screen-reader-only label): whatever its own size, nothing of it is there to see or tap.
 */
function clippedAway(el) {
  // Which ancestors clip the box being walked up from: all of them while it is in flow; for an absolute box, its
  // containing block (positioned, transformed, filtered or contained) and what is above it; for a fixed one, only a
  // transformed, filtered or contained containing block and what is above that, or none (the viewport holds it).
  let placed = getComputedStyle(el).position === 'fixed' ? 'fixed' : getComputedStyle(el).position === 'absolute' ? 'absolute' : 'flow';
  for (let e = parentOf(el); e && e.nodeType === 1 && e !== document.body; e = parentOf(e)) {
    const s = getComputedStyle(e);
    // A box that makes no box of its own (display: contents) neither clips nor holds anything.
    if (s.display === 'contents') continue;
    const holdsFixed =
      s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || /paint|layout|strict|content/.test(s.contain || '');
    const holds = placed === 'flow' || (placed === 'absolute' ? s.position !== 'static' || holdsFixed : holdsFixed);
    if (holds && (s.overflowX !== 'visible' || s.overflowY !== 'visible')) {
      // Only an axis that clips can hide what it holds.
      const r = boxRect(e);
      if ((s.overflowX !== 'visible' && r.width <= 1) || (s.overflowY !== 'visible' && r.height <= 1)) return true;
    }
    if (s.position === 'fixed' || s.position === 'absolute') placed = s.position;
    else if (holds) placed = 'flow';
  }
  return false;
}

export const boxOf = (r) => ({ x: r.left, y: r.top, width: r.width, height: r.height });
/** How far two boxes cross on each axis (negative when they do not). */
export const crossing = (a, b) => ({
  w: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  h: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
});

// A form's controls are also its properties by name (an input named "children" hides form.children): read through
// the prototypes.
const CHILDREN = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
export const CHILD_NODES = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get;
const PARENT = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;
export const childrenOf = (el) => CHILDREN.call(el);
export const boxRect = (el) => Element.prototype.getBoundingClientRect.call(el);
/** The element around a node; a form's control named "parentElement" would otherwise lead back into the form. */
export const parentOf = (node) => PARENT.call(node);

/** The rectangles the text nodes directly inside `el` cover. */
function textRects(el) {
  const out = [];
  for (const child of CHILD_NODES.call(el)) {
    if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(child);
    for (const r of range.getClientRects()) if (r.width && r.height) out.push(boxOf(r));
  }
  return out;
}

/** The nearest element (itself or around it) the editor knows, which a finding about `el` is reported on. */
function editorElement(el) {
  for (let e = el; e && e !== document.documentElement; e = parentOf(e)) if (HAS_ATTRIBUTE.call(e, 'data-so-node')) return e;
  return null;
}

/** The editor's address for a finding about `el`, saying when it is about something inside the element it names. */
export function findingDesc(el) {
  try {
    for (let e = el; e && e !== document.documentElement; e = parentOf(e)) {
      const part = partDesc(e);
      if (part) return { ...part, ...(e !== el ? { inside: true } : {}) };
      if (HAS_ATTRIBUTE.call(e, 'data-so-node')) break;
    }
    const at = editorElement(el);
    if (!at) return null;
    const d = descOf(at);
    // About something inside the element named (a link in rich text, a code component's markup), which the editor
    // does not address on its own.
    if (at !== el) d.inside = true;
    return d;
  } catch {
    // Markup whose own properties are hidden (a form's named controls) is reported without an address.
    return null;
  }
}

/**
 * The findings of one kind, one per editor element: the same element repeated in list items is one finding that
 * counts them, and the worst measurement among them is the one shown.
 */
function findingList(kind, worse, within = null) {
  const byKey = new Map();
  return {
    kind,
    /** `about`: the element the finding is about when that is not `el` (text a box around it cuts off), or both boxes of an overlap. */
    add(el, measured, message, extra, about = el) {
      const desc = findingDesc(el);
      // Narrowed, the elements asked for that it is inside are part of what it is: one per element asked for.
      const targets = Array.isArray(about) ? scopeTag(about[0], within, about[1]) : scopeTag(about, within);
      const key = desc ? `${desc.ctx}\u0000${desc.node}\u0000${desc.inside ? 1 : 0}\u0000${targets.targets || ''}` : `?${byKey.size}`;
      const found = byKey.get(key);
      if (found) {
        found.count++;
        if (worse && worse(measured, found.measured)) Object.assign(found, { desc, measured, message, extra, text: textPreview(el) });
        return;
      }
      byKey.set(key, { desc, count: 1, measured, message, extra, text: textPreview(el), targets });
    },
    list() {
      return [...byKey.values()].map((f) => ({
        kind,
        ...(f.desc ? { desc: f.desc } : {}),
        ...f.targets,
        ...(f.text ? { text: f.text } : {}),
        ...(f.count > 1 ? { count: f.count } : {}),
        ...f.measured,
        ...(f.extra || {}),
        message: f.message
      }));
    }
  };
}

/**
 * A box whose background picture drifts as the page scrolls (parallax, generator/parallax.ts) paints neither the picture
 * nor its scrim itself while they move: a layer, its first child, paints the picture (::before) under the scrim
 * (::after). What that layer paints, read as the box's own background, or null where the box paints its own.
 */
function movingPicture(el) {
  // Through Element's own methods: a form's controls can shadow its properties (a field named classList).
  if (!Element.prototype.matches.call(el, '.so-px')) return null;
  const layer = Element.prototype.querySelector.call(el, ':scope > .so-px-layer:first-child');
  if (!layer || getComputedStyle(layer).display === 'none') return null;
  const picture = getComputedStyle(layer, '::before');
  const scrim = getComputedStyle(layer, '::after');
  const image = [scrim.backgroundImage, picture.backgroundImage].filter((v) => v && v !== 'none').join(', ');
  return image ? { image, s: scrim } : null;
}

/**
 * Each element's part in what is painted behind text: its background colour and image, its opacity, and the boxes
 * of the layers its ::before and ::after paint out of the flow (a tint over a hero photo), which can lie under text
 * or over it. Cached for one inspection.
 */
export function layerCache(read) {
  const cache = new Map();
  const px = (v) => (/px$/.test(v) ? parseFloat(v) : NaN);
  return (el) => {
    let layer = cache.get(el);
    if (layer) return layer;
    const s = getComputedStyle(el);
    if (s.display === 'contents') layer = { bg: NONE, image: { kind: 'none' }, opacity: 1, overlays: [] };
    else {
      const moving = movingPicture(el);
      layer = {
        bg: read(s.backgroundColor) || NONE,
        image: moving ? backgroundOf(moving.image, read, moving.s) : backgroundOf(s.backgroundImage, read, s),
        opacity: clamp(Number(s.opacity), 0, 1),
        overlays: []
      };
      // A background painted only inside the content box (or only on the glyphs) does not cover what is under the box.
      // A picture under a scrim stands for any colour at all (see textContrast), so nothing under it matters either.
      // The colour is painted with the last layer's clip; a scrim (checked by scrimCovers) with the first's.
      const clips = topLevel(s.backgroundClip || 'border-box');
      layer.covers =
        (layer.bg.a >= 1 && /^(border-box|padding-box)$/.test(clips[clips.length - 1] || 'border-box')) || layer.image.kind === 'scrim';
      const r = boxRect(el);
      for (const which of ['::before', '::after']) {
        const p = getComputedStyle(el, which);
        if (p.content === 'none' || p.display === 'none' || Number(p.opacity) === 0) continue;
        if ((read(p.backgroundColor)?.a ?? 0) === 0 && (!p.backgroundImage || p.backgroundImage === 'none')) continue;
        // A layer in the flow takes a place of its own; one taken out of it can lie anywhere over the box.
        if (p.position !== 'absolute' && p.position !== 'fixed') continue;
        const w = parseFloat(p.width);
        const h = parseFloat(p.height);
        // Placed against this box only when the box is positioned; otherwise it is somewhere further out.
        if (!(w > 0 && h > 0) || p.position === 'fixed' || s.position === 'static') {
          layer.overlays.push(boxOf(r));
          continue;
        }
        let x = px(p.left);
        if (Number.isNaN(x)) x = el.clientWidth - px(p.right) - w;
        let y = px(p.top);
        if (Number.isNaN(y)) y = el.clientHeight - px(p.bottom) - h;
        // With neither side set it sits where it would have been in the flow, which computed styles do not give.
        if (Number.isNaN(x) || Number.isNaN(y)) layer.overlays.push(boxOf(r));
        else
          layer.overlays.push({
            x: r.left + el.clientLeft + x + (px(p.marginLeft) || 0) - el.scrollLeft,
            y: r.top + el.clientTop + y + (px(p.marginTop) || 0) - el.scrollTop,
            width: w,
            height: h
          });
      }
    }
    cache.set(el, layer);
    return layer;
  };
}

/**
 * The contrast of the text directly inside `el` against everything painted under it: every background from the
 * canvas up to the text (colours composited with their alpha, gradients at each stop) and every fade on the way, as
 * the browser composites them. Returns the ratio (the worst a gradient gives), or why it cannot be known without
 * pixels: { unknown: 'image' | 'overlay' | 'gradient' | 'fill' | 'color' }.
 */
function textContrast(el, read, layerOf, pictures) {
  const s = getComputedStyle(el);
  const fill = read(s.webkitTextFillColor || s.color);
  if (!fill) return { unknown: 'color' };
  // Text filled with its own background (gradient text) or with nothing: a picture's colours.
  if (fill.a === 0) return { unknown: 'fill' };
  const rects = textRects(el);
  if (!rects.length) return null;
  const meets = (box) =>
    rects.some((r) => {
      const c = crossing(r, box);
      return c.w > 1 && c.h > 1;
    });
  const chain = [];
  for (let e = el; e && e.nodeType === 1; e = parentOf(e)) chain.unshift(e);
  const layers = chain.map(layerOf);
  // The innermost opaque surface hides everything painted under it, unless it, or a box around it, is faded: then
  // what is under the faded box shows through.
  let cover = -1;
  for (let i = layers.length - 1; i >= 0 && cover < 0; i--) if (layers[i].covers) cover = i;
  // A box faded at or around the cover lets what is under that box show through, down to the next opaque surface
  // beneath it (which a fade further out can open in turn); what is inside the faded box under the cover stays hidden.
  const visible = new Set();
  for (let start = Math.max(cover, 0); start > 0;) {
    let fadedAt = -1;
    for (let j = start; j >= 0 && fadedAt < 0; j--) if (layers[j].opacity < 1) fadedAt = j;
    if (fadedAt <= 0) break;
    let below = fadedAt - 1;
    while (below > 0 && !layers[below].covers) below--;
    for (let i = below; i < fadedAt; i++) visible.add(i);
    start = below;
  }
  const shows = (i) => i >= cover || visible.has(i);
  for (let i = 0; i < layers.length; i++) {
    if (!shows(i)) continue;
    const kind = layers[i].image.kind;
    if (kind === 'picture') return { unknown: 'image' };
    if (kind === 'layers') return { unknown: 'layers' };
    if (kind === 'unknown') return { unknown: 'color' };
    if (layers[i].overlays.some(meets)) return { unknown: 'overlay' };
  }
  // A picture under the text (a hero photo, a video, an image placed behind a link's words), unless an opaque
  // surface in the text's own branch, below where the picture sits and not faded, hides it.
  for (const p of pictures) {
    if (!meets(p.rect) || p.el.contains(el)) continue;
    const shared = chain.findLastIndex((e) => e.contains(p.el));
    let hidden = false;
    for (let i = shared + 1; i < layers.length && !hidden; i++) {
      if (layers[i].opacity < 1) break;
      hidden = !!layers[i].covers;
    }
    if (!hidden) return { unknown: 'image' };
  }
  // Every combination of gradient colours: each layer's colour, its gradient's colour over it, then what is inside it.
  // A scrim's own colours (one colour, or its gradient's) lie over its picture.
  const distinct = (stops) => [...new Map(stops.map((c) => [`${c.r},${c.g},${c.b},${c.a}`, c])).values()];
  const options = layers.map((l, i) =>
    !shows(i) ? [NONE] : l.image.kind === 'gradient' ? l.image.stops : l.image.kind === 'scrim' ? distinct(l.image.stops) : [NONE]
  );
  // More combinations than are worth working through: a definite answer could miss the one that fails.
  if (options.reduce((n, o) => n * o.length, 1) > MAX_COMBINATIONS) return { unknown: 'gradient' };
  const results = [];
  const picks = [];
  // A picture under a scrim could be any colour: each colour channel of what is painted grows with the picture's, and
  // luminance with each channel, so the darkest and lightest the background can be are the picture taken as black and
  // as white. See-through text over one is colours of the picture too.
  const scrimmed = layers.some((l, i) => shows(i) && l.image.kind === 'scrim');
  if (scrimmed && fill.a < 1) return { unknown: 'image' };
  // A scrim covers its own box: text moved or overflowing out of it sits on whatever is there instead.
  for (let i = 0; i < layers.length; i++) {
    if (!shows(i) || layers[i].image.kind !== 'scrim') continue;
    const box = boxOf(boxRect(chain[i]));
    const e = chain[i];
    const b = layers[i].image.inner
      ? { x: box.x + e.clientLeft, y: box.y + e.clientTop, width: e.clientWidth, height: e.clientHeight }
      : box;
    if (
      rects.some((r) => r.x < b.x - 0.5 || r.y < b.y - 0.5 || r.x + r.width > b.x + b.width + 0.5 || r.y + r.height > b.y + b.height + 0.5)
    )
      return { unknown: 'image' };
  }
  const BLACK = { r: 0, g: 0, b: 0, a: 1 };
  const WHITE = { r: 1, g: 1, b: 1, a: 1 };
  const paint = (withText, picture = BLACK) => {
    let p = withText ? pm(fill) : NONE;
    for (let i = layers.length - 1; i >= 0; i--) {
      p = over(p, over(pm(picks[i]), layers[i].image.kind === 'scrim' && shows(i) ? picture : pm(layers[i].bg)));
      if (layers[i].opacity < 1) p = fade(p, layers[i].opacity);
    }
    return onCanvas(p);
  };
  const walk = (i) => {
    if (i === layers.length) {
      const fg = paint(true);
      if (!scrimmed) {
        const bg = paint(false);
        results.push({ ratio: contrastOf(fg, bg), fg, bg });
        return;
      }
      // Text in a faded box over the picture shows the picture through it: its colour is the picture's too.
      const fgLight = paint(true, WHITE);
      if (Math.abs(luminance(fgLight) - luminance(fg)) > 1e-9) {
        results.push({ ratio: 1, fg, bg: fg, unknown: true });
        return;
      }
      const dark = paint(false, BLACK);
      const light = paint(false, WHITE);
      const l = luminance(fg);
      // A scrim that hides the picture paints one colour, whatever the picture has.
      if (luminance(dark) === luminance(light)) results.push({ ratio: contrastOf(fg, dark), fg, bg: dark });
      // Text as light as some colour the background can take could sit on exactly that colour.
      else if (l >= luminance(dark) && l <= luminance(light))
        results.push({ ratio: 1, fg, bg: l - luminance(dark) < luminance(light) - l ? dark : light, open: true });
      else {
        const bg = l > luminance(light) ? light : dark;
        results.push({ ratio: contrastOf(fg, bg), fg, bg, open: true });
      }
      return;
    }
    for (const stop of options[i]) {
      picks[i] = stop;
      walk(i + 1);
    }
  };
  walk(0);
  const size = parseFloat(s.fontSize) || 16;
  const required = size >= LARGE_TEXT_PX || (size >= LARGE_BOLD_TEXT_PX && (parseInt(s.fontWeight, 10) || 400) >= 700) ? 3 : 4.5;
  const worst = results.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  // Over a picture, readable however dark or light it is: the scrim keeps it readable. Short of that, only a scrim
  // opaque enough to hide the picture says the text fails; anything less, only the picture's pixels could tell.
  if (results.some((r) => r.unknown)) return { unknown: 'image' };
  if (scrimmed && worst.ratio >= required)
    return { ratio: worst.ratio, required, fg: hexOf(worst.fg), bg: hexOf(worst.bg), gradient: results.length > 1 };
  if (scrimmed && results.some((r) => r.open)) return { unknown: 'scrim' };
  if (results.length > 1) {
    const failing = results.filter((r) => r.ratio < required).length;
    // A gradient that is readable at some of its colours and not at others may or may not fail under the text: only
    // its pixels could say.
    if (failing && failing < results.length) return { unknown: 'gradient' };
  }
  return { ratio: worst.ratio, required, fg: hexOf(worst.fg), bg: hexOf(worst.bg), gradient: results.length > 1 };
}

const UNKNOWN_CONTRAST = {
  image: 'it is shown over an image, whose colors only pixels could tell',
  scrim:
    'it is shown over a background image whose scrim is too light to keep it readable over every color the image could have. A stronger scrim fixes it',
  overlay: 'a decorative layer (a ::before or ::after) lies over its background',
  gradient: 'its gradient background is readable at some points and not at others',
  layers: 'its background is several images or gradients over each other',
  fill: 'its text is painted with a background or an image',
  color: 'its color could not be read'
};

/** Elements that take a press or a tap. */
const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]';

/**
 * Whether a link is in a sentence, and so can be as small as its text (WCAG 2.5.8's inline exception): an inline
 * link in a block that has words of its own outside its links and controls (a separator such as "|" is not one).
 * Each block is read once per inspection.
 */
function sentences() {
  const prose = new Map();
  return (el, s) => {
    if (el.tagName !== 'A' || s.display !== 'inline') return false;
    let block = parentOf(el);
    while (block && getComputedStyle(block).display === 'inline') block = parentOf(block);
    if (!block) return false;
    if (!prose.has(block)) {
      let words = false;
      const tw = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let t = tw.nextNode(), n = 0; t && !words && n < 2000; t = tw.nextNode(), n++) {
        if (!/[\p{L}\p{N}]/u.test(t.textContent)) continue;
        const control = parentOf(t)?.closest(INTERACTIVE);
        words = !(control && block.contains(control));
      }
      prose.set(block, words);
    }
    return prose.get(block);
  };
}

/**
 * Whether two boxes may overlap on purpose: positioned, moved, floated or layered boxes do, as do grid items placed
 * on a line of their own choosing and boxes pulled over a neighbour with a negative margin.
 */
function layered(s) {
  if (s.position !== 'static' && s.position !== 'relative') return true;
  if (s.position === 'relative' && ['top', 'right', 'bottom', 'left'].some((k) => s[k] !== 'auto' && parseFloat(s[k]) !== 0)) return true;
  if (s.transform !== 'none' || s.translate !== 'none' || s.float !== 'none' || s.zIndex !== 'auto') return true;
  if (['marginTop', 'marginRight', 'marginBottom', 'marginLeft'].some((k) => parseFloat(s[k]) < 0)) return true;
  return s.gridRowStart !== 'auto' || s.gridColumnStart !== 'auto' || s.gridRowEnd !== 'auto' || s.gridColumnEnd !== 'auto';
}

/** The children of `el` that make boxes, looking through wrappers that make none (display: contents). */
export function boxChildren(el, out = []) {
  for (const c of childrenOf(el)) {
    if (getComputedStyle(c).display === 'contents') boxChildren(c, out);
    else out.push(c);
  }
  return out;
}

/**
 * The readability checks: text contrast against its painted background, sibling boxes that overlap, text a box cuts
 * off, and (at phone width) controls too small to tap. Returns the totals and the findings, worst first. Each
 * candidate is measured on its own: one that cannot be (odd markup) or that the time left does not reach marks its
 * check incomplete instead of losing the report.
 */
export function readability(vw, deadline, within = null) {
  // `within`: only elements inside the ones asked for are checked; what is around them still counts as what they sit on.
  const read = colorReader();
  const count = () => ({ checked: 0, failed: 0, unverified: 0 });
  const checks = { contrast: count(), overlaps: count(), clippedText: count(), tapTargets: count() };
  if (vw >= PHONE_MAX_WIDTH) checks.tapTargets.skipped = `Tap targets are checked below ${PHONE_MAX_WIDTH}px (phone widths).`;
  const lowContrast = findingList('low-contrast', (a, b) => a.ratio < b.ratio, within);
  const unknownContrast = findingList('contrast-unverified', null, within);
  const clipped = findingList('clipped-text', null, within);
  const overlaps = findingList('overlap', (a, b) => a.overlap.width * a.overlap.height > b.overlap.width * b.overlap.height, within);
  const small = findingList('small-tap-target', (a, b) => a.size.width * a.size.height < b.size.width * b.size.height, within);
  /** Runs one candidate of `check`; false once time is up (the check is then incomplete). */
  const each = (check, fn) => {
    if (Date.now() > deadline) {
      check.incomplete = true;
      return false;
    }
    try {
      fn();
    } catch {
      check.incomplete = true;
    }
    return true;
  };
  try {
    const layerOf = layerCache(read);
    const pictures = [];
    for (const p of document.querySelectorAll('img, video, canvas, iframe, object, embed, svg image')) {
      const going = each(checks.contrast, () => {
        const r = boxRect(p);
        if (r.width > 1 && r.height > 1 && drawn(p)) pictures.push({ el: p, rect: boxOf(r) });
      });
      if (!going) break;
    }
    // Contrast: every element with text of its own.
    const seen = new Set();
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = parentOf(t);
      if (!el || seen.has(el) || !t.textContent.trim() || (within && !within(el))) continue;
      if (seen.size >= MAX_TEXT_ELEMENTS) {
        checks.contrast.incomplete = true;
        break;
      }
      seen.add(el);
      const going = each(checks.contrast, () => {
        if (
          /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION|OPTGROUP|SELECT|TITLE|TEMPLATE)$/.test(el.tagName) ||
          el.closest('svg, .so-link-editor')
        )
          return;
        const host = boxed(el);
        if (!drawn(el) || visuallyHidden(host) || el.closest(':disabled, [aria-disabled="true"]')) return;
        const result = textContrast(el, read, layerOf, pictures);
        if (!result) return;
        checks.contrast.checked++;
        if (result.unknown) {
          checks.contrast.unverified++;
          unknownContrast.add(
            el,
            { reason: result.unknown },
            `Contrast could not be measured: ${UNKNOWN_CONTRAST[result.unknown]}. Make sure the text stays readable on it.`
          );
        } else if (result.ratio < result.required) {
          checks.contrast.failed++;
          const shown = ratioText(result.ratio);
          lowContrast.add(
            el,
            { ratio: Number(shown), required: result.required, foreground: result.fg, background: result.bg },
            `Text contrast is ${shown}:1 (${result.fg} on ${result.bg}${result.gradient ? ' at every point of its gradient' : ''}); text this size needs at least ${result.required}:1.`
          );
        }
      });
      if (!going) break;
    }
    // Clipped text: a box that hides what does not fit (overflow hidden or clip) with text cut off at its edge: lines
    // hidden below or above it, or a line running out of its side. Text wholly to one side is off-screen on purpose
    // (the next slide of a carousel); text shortened on purpose (an ellipsis, a line clamp) and the visually hidden
    // pattern are left alone.
    // Narrowed, a box around an element asked for can cut its text off too: only the text inside the elements counts there.
    const around = within ? (el) => within.ancestors.has(el) : null;
    for (const el of document.querySelectorAll('body *')) {
      const inside = !within || within(el);
      if (!inside && !around(el)) continue;
      const going = each(checks.clippedText, () => {
        if (el.scrollHeight <= el.clientHeight + 2 && el.scrollWidth <= el.clientWidth + 2) return;
        const s = getComputedStyle(el);
        const hidesX = (s.overflowX === 'hidden' || s.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2;
        const hidesY = (s.overflowY === 'hidden' || s.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2;
        if ((!hidesX && !hidesY) || !el.textContent.trim() || !drawn(el) || visuallyHidden(el, s)) return;
        checks.clippedText.checked++;
        const box = boxRect(el);
        const clip = {
          left: box.left + el.clientLeft,
          top: box.top + el.clientTop,
          right: box.left + el.clientLeft + el.clientWidth,
          bottom: box.top + el.clientTop + el.clientHeight
        };
        const clamped = (st) => st.webkitLineClamp && st.webkitLineClamp !== 'none';
        let cut = null;
        let n = 0;
        // Around the elements asked for, only the text inside them is read: the rest is never walked.
        // Only the outermost of them, so text inside two nested ones is read once.
        const under = inside ? [] : within.roots.filter((r) => Node.prototype.contains.call(el, r));
        const sources = inside ? [el] : under.filter((r) => !under.some((o) => o !== r && Node.prototype.contains.call(o, r)));
        for (const t of textsUnder(sources)) {
          if (cut) break;
          const holder = parentOf(t);
          if (++n > MAX_CLIP_TEXT_NODES) {
            checks.clippedText.incomplete = true;
            break;
          }
          if (!t.textContent.trim() || !holder || !drawn(holder)) continue;
          const hs = holder === el ? s : getComputedStyle(holder);
          // An ellipsis shortens a line on purpose; a line clamp, the lines after it.
          const ellipsis = hs.textOverflow === 'ellipsis' || s.textOverflow === 'ellipsis';
          const clamp = clamped(hs) || clamped(s);
          const range = document.createRange();
          range.selectNodeContents(t);
          // Text wholly to one side is lost from a line the box cuts, unless the block holding it lies wholly outside
          // too (the next slide of a carousel, waiting off screen).
          let block = holder;
          while (block !== el && parentOf(block) && /^(inline|contents)$/.test(getComputedStyle(block).display)) block = parentOf(block);
          const br = boxRect(block);
          const offScreen = block !== el && (br.left >= clip.right - 1 || br.right <= clip.left + 1);
          for (const r of range.getClientRects()) {
            if (!r.width || !r.height) continue;
            // More than a quarter of a line outside the box: tight line heights let glyphs reach a little past it.
            const outY = hidesY && !clamp ? Math.max(0, r.bottom - clip.bottom) + Math.max(0, clip.top - r.top) : 0;
            const outX = hidesX && !ellipsis && !offScreen ? Math.max(0, r.right - clip.right) + Math.max(0, clip.left - r.left) : 0;
            if (outY > Math.max(2, r.height / 4)) cut = { holder, axis: 'vertical' };
            else if (outX > Math.max(2, r.height / 2)) cut = { holder, axis: 'horizontal' };
            if (cut) break;
          }
        }
        if (!cut) return;
        checks.clippedText.failed++;
        const vertical = cut.axis === 'vertical';
        clipped.add(
          el,
          {
            axis: cut.axis,
            box: { width: el.clientWidth, height: el.clientHeight },
            content: { width: el.scrollWidth, height: el.scrollHeight }
          },
          vertical
            ? `Text is cut off: the box is ${el.clientHeight}px tall, hides what does not fit, and its content needs ${el.scrollHeight}px.`
            : `Text is cut off: the box is ${el.clientWidth}px wide, hides what does not fit, and its content needs ${el.scrollWidth}px.`,
          { cutText: textPreview(cut.holder) },
          cut.holder
        );
      });
      if (!going) break;
    }
    // Overlapping boxes: block-level siblings in the normal flow whose boxes cross by more than rounding. (Inline
    // siblings flow as text: their outer rectangles cross without their lines doing so.)
    const parents = new Set();
    // Narrowed, the elements asked for are seeded too: a code component's marked part carries no editor address of its own.
    for (const el of within
      ? [...within.roots, ...document.querySelectorAll('[data-so-node]')]
      : document.querySelectorAll('[data-so-node]')) {
      if (within && !within(el)) continue;
      const going = each(checks.overlaps, () => {
        let p = parentOf(el);
        while (p && p !== document.documentElement && getComputedStyle(p).display === 'contents') p = parentOf(p);
        if (p) parents.add(p);
      });
      if (!going) break;
    }
    let pairs = 0;
    overlap: for (const p of parents) {
      let boxes = [];
      const going = each(checks.overlaps, () => {
        let kids = boxChildren(p).filter((c) => {
          const cs = getComputedStyle(c);
          return cs.display !== 'inline' && editorElement(c) && drawn(c) && !layered(cs);
        });
        if (kids.length > MAX_SIBLINGS) {
          kids = kids.slice(0, MAX_SIBLINGS);
          checks.overlaps.incomplete = true;
        }
        boxes = kids.map((c) => ({ el: c, rect: boxOf(boxRect(c)) })).filter((k) => k.rect.width > 2 && k.rect.height > 2);
      });
      if (!going) break;
      // Every pair is checked: sweeping down the page, a box only meets those that start above its bottom, and the
      // rest are apart. A sweep cut short counts only the pairs it compared.
      let compared = 0;
      // Narrowed, only pairs with a box inside the elements asked for count: each two of those, and each with one outside.
      const inside = within ? boxes.filter((b) => within(b.el)).length : boxes.length;
      const all = (inside * (inside - 1)) / 2 + inside * (boxes.length - inside);
      boxes.sort((a, b) => a.rect.y - b.rect.y);
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i];
        for (let j = i + 1; j < boxes.length && boxes[j].rect.y < a.rect.y + a.rect.height; j++) {
          if (within && !within(a.el) && !within(boxes[j].el)) continue;
          if (++pairs > MAX_PAIRS) {
            checks.overlaps.incomplete = true;
            checks.overlaps.checked += compared;
            break overlap;
          }
          compared++;
          // The box inside the elements asked for is the one the finding is about.
          const [one, b] = within && !within(a.el) ? [boxes[j], a] : [a, boxes[j]];
          const c = crossing(one.rect, b.rect);
          if (c.w <= 2 || c.h <= 2) continue;
          const going = each(checks.overlaps, () => {
            const other = findingDesc(b.el);
            overlaps.add(
              one.el,
              { overlap: { width: Math.round(c.w), height: Math.round(c.h) } },
              `Overlaps a neighboring box by ${Math.round(c.w)}×${Math.round(c.h)}px.`,
              { with: { ...(other ? { desc: other } : {}), text: textPreview(b.el) } },
              [one.el, b.el]
            );
            checks.overlaps.failed++;
          });
          if (!going) {
            checks.overlaps.checked += compared;
            break overlap;
          }
        }
      }
      checks.overlaps.checked += all;
    }
    // Tap targets, at phone width: every control smaller than a fingertip, measured on its own box (a checkbox or
    // radio button also counts the label around it that labels it), except a link inside a sentence.
    if (vw < PHONE_MAX_WIDTH) {
      const inSentence = sentences();
      for (const el of document.querySelectorAll(INTERACTIVE)) {
        if (within && !within(el)) continue;
        const going = each(checks.tapTargets, () => {
          if (!drawn(el) || el.closest(':disabled, [aria-disabled="true"]')) return;
          const s = getComputedStyle(el);
          if (visuallyHidden(el, s) || clippedAway(el) || inSentence(el, s)) return;
          let r = rectOf(el);
          if (!r) return;
          if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
            const label = el.closest('label');
            const lr = label && label.control === el ? boxRect(label) : null;
            if (lr && lr.width && lr.height) {
              const x1 = Math.min(r.x, lr.left);
              const y1 = Math.min(r.y, lr.top);
              r = { x: x1, y: y1, width: Math.max(r.x + r.width, lr.right) - x1, height: Math.max(r.y + r.height, lr.bottom) - y1 };
            }
          }
          checks.tapTargets.checked++;
          // Measured sizes can fall a fraction short of a whole pixel.
          if (r.width >= TAP_TARGET_PX - 0.5 && r.height >= TAP_TARGET_PX - 0.5) return;
          checks.tapTargets.failed++;
          const size = { width: Math.round(r.width), height: Math.round(r.height) };
          const what = el.tagName === 'A' || el.getAttribute('role') === 'link' ? 'link' : 'control';
          small.add(
            el,
            { size, minimum: TAP_TARGET_PX },
            `This ${what} is ${size.width}×${size.height}px; at phone width a tap target should be at least ${TAP_TARGET_PX}×${TAP_TARGET_PX}px.`
          );
        });
        if (!going) break;
      }
    }
  } finally {
    read.dispose();
  }
  return { checks, findings: [lowContrast, clipped, overlaps, small, unknownContrast].map((f) => f.list()) };
}

/**
 * The findings a report lists, at most `max`, from lists of one kind each: every kind present keeps one, and the
 * rest is shared out a finding of each kind at a time, so a long list never hides a kind after it.
 */
export function pickIssues(lists, max) {
  const taken = lists.map((l) => (l.length ? 1 : 0));
  let left = max - taken.reduce((a, b) => a + b, 0);
  for (let more = true; left > 0 && more;) {
    more = false;
    for (let i = 0; i < lists.length && left > 0; i++) {
      if (taken[i] >= lists[i].length) continue;
      taken[i]++;
      left--;
      more = true;
    }
  }
  return lists.flatMap((l, i) => l.slice(0, taken[i]));
}

/** Stacked pairs one inspection reports at most. */
const MAX_GAPS = 400;

/**
 * For the AI's component inspection: each two elements of the editor's markup that follow one another stacked in
 * their container, and the space between them, so a preview with content left empty can be compared with the same
 * preview with it shown. Each is named by where it rendered, the list items it is in, and which of the elements
 * rendered there it is (`n` of `of`, in document order). Only the containers of the editor's elements are looked
 * at, and only until `deadline`: `incomplete` then says the list stops short.
 */
export function stackGaps(deadline) {
  const gaps = [];
  let incomplete = false;
  const main = document.getElementById('main');
  if (!main) return { gaps, incomplete };
  const children = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
  const ends = new Map();
  const totals = new Map();
  const parents = new Set();
  try {
    for (const el of main.querySelectorAll('[data-so-node]')) {
      if (Date.now() > deadline) return { gaps, incomplete: true };
      const d = descOf(el);
      const base = `${d.ctx}\u0000${d.node}\u0000${d.items}`;
      const n = totals.get(base) || 0;
      totals.set(base, n + 1);
      ends.set(el, { ctx: d.ctx, node: d.node, items: d.items, n, base });
      // The container that lays it out, looking through wrappers that take no box.
      let p = el.parentElement;
      while (p && p !== main && getComputedStyle(p).display === 'contents') p = p.parentElement;
      if (p && (p === main || main.contains(p))) parents.add(p);
    }
    const end = (e) => ({ ctx: e.ctx, node: e.node, items: e.items, n: e.n, of: totals.get(e.base) });
    /** The boxes a container lays out in the flow, in order; `edge` when one can be measured from (shown, a box of its own, in place). */
    const laidOut = (parent) => {
      const out = [];
      for (const c of children.call(parent)) {
        const s = getComputedStyle(c);
        if (s.display === 'none') continue;
        if (s.display === 'contents') {
          out.push(...laidOut(c));
          continue;
        }
        if (s.position === 'absolute' || s.position === 'fixed') continue;
        const r = Element.prototype.getBoundingClientRect.call(c);
        // Inline text runs line up by chance; an inline block is a box like any other.
        if (r.width || r.height)
          out.push({ el: c, r, edge: s.visibility === 'visible' && s.display !== 'inline' && s.position !== 'sticky' });
      }
      return out;
    };
    for (const parent of parents) {
      if (gaps.length >= MAX_GAPS || Date.now() > deadline) {
        incomplete = true;
        break;
      }
      const boxes = laidOut(parent);
      for (let i = 1; i < boxes.length; i++) {
        // A list cut short says so: a pair left out could be the one that collapsed.
        if (gaps.length >= MAX_GAPS || Date.now() > deadline) {
          incomplete = true;
          break;
        }
        const a = boxes[i - 1];
        const b = boxes[i];
        const ea = ends.get(a.el);
        const eb = ends.get(b.el);
        // Stacked: the second below the first, sharing some of its width (not the next card of a row).
        if (!ea || !eb || !a.edge || !b.edge || b.r.top < a.r.bottom - 1 || b.r.left >= a.r.right || b.r.right <= a.r.left) continue;
        gaps.push({ a: end(ea), b: end(eb), gap: Math.round((b.r.top - a.r.bottom) * 2) / 2 });
      }
    }
  } catch {
    // Markup whose own properties are hidden (a form's named controls) ends the list early rather than the report.
    incomplete = true;
  }
  return { gaps, incomplete };
}
