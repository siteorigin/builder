// ---------------------------------------------------------------------------
// A placement's surroundings (#4533): what the page around it gives it, for Component Studio to show it on
// ---------------------------------------------------------------------------

import { colorReader, NONE, over, pm } from './colors.js';
import { findAll, rectOf } from './dom.js';

/**
 * The inherited properties of type and colour the element around a placement hands it, as the editor's preview sets
 * them (SURROUND_TEXT in src/shared/component-preview.ts, which checks them again).
 */
const TEXT = [
  'color',
  'color-scheme',
  'font-family',
  'font-feature-settings',
  'font-size',
  'font-stretch',
  'font-style',
  'font-variant',
  'font-variation-settings',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
  'text-transform',
  'word-spacing'
];
/** The longhands of a picture or gradient behind a placement that the preview sets with it (SURROUND_SURFACE). */
const PICTURE = ['background-image', 'background-position', 'background-repeat', 'background-size'];
/**
 * The most custom properties taken, the longest value, and the most text in all, as the editor's preview takes them
 * (SURROUND_MAX_VARS, SURROUND_MAX_CHARS): the surface and type first, then the custom properties the page changes
 * around the placement. A value longer than that (an inline picture's address, say) is left out, so the answer always
 * fits the editor's message.
 */
const MAX_VARS = 400;
const MAX_VALUE = 8000;
const MAX_CHARS = 64000;
const MAX_NAME = 122;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** An element's parent as the DOM has it: a form's control named `parentElement` never stands in for it. */
const parentGet = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;
const parentOf = (el) => parentGet.call(el);
const closestOf = (el, selector) => Element.prototype.closest.call(el, selector);

/**
 * A line height as the element hands it down: a plain number stays one (1.5 is 1.5 times each child's own size), where
 * the resolved value getComputedStyle gives (27px) would be one size for every child.
 */
function lineHeightOf(el, cs) {
  try {
    const v = el.computedStyleMap?.().get('line-height');
    if (v && v.unit === 'number' && Number.isFinite(v.value)) return String(v.value);
  } catch {
    // Read as resolved below.
  }
  return cs.getPropertyValue('line-height');
}

/** What shows through every background: white, or the browser's dark canvas in a dark scheme (premultiplied). */
function canvasNow() {
  const used = String(getComputedStyle(document.documentElement).colorScheme || '').split(/\s+/);
  const dark = used.includes('dark') && (!used.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
  const v = dark ? 18 / 255 : 1;
  return { r: v, g: v, b: v, a: 1 };
}

const channel = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
/** A premultiplied colour as CSS: opaque as rgb(), see-through as rgba(). */
function cssOf(c) {
  if (c.a >= 0.999) return `rgb(${channel(c.r)}, ${channel(c.g)}, ${channel(c.b)})`;
  const a = Math.max(c.a, 1e-6);
  return `rgba(${channel(c.r / a)}, ${channel(c.g / a)}, ${channel(c.b / a)}, ${Math.round(c.a * 1000) / 1000})`;
}

/**
 * The surroundings of the element `desc` finds (its first copy that shows), or null when the page does not have it:
 * - `vars`: every custom property its parent holds, those that differ from the page root's first, and one the parent
 *   leaves without a value (`initial`) where the root, the body or the page's main gives one, so theirs never shows
 *   through the preview's own;
 * - `text`: its parent's inherited type and colour;
 * - `surface`: the background seen behind it. Each see-through background on the way out is laid over the next: those
 *   nearer than the first picture or gradient as a layer drawn over it, the rest (and the canvas) as the opaque colour
 *   under it. An element with no box of its own (display: contents) paints nothing, though it still hands down its type;
 * - `scheme`: the palette the page measured them in (its prefers-color-scheme).
 */
export function surroundingsOf(desc) {
  const all = findAll(desc);
  // Where it first shows, as the canvas outlines it; a placement hidden at this width is still somewhere on the page.
  const el = all.find((e) => rectOf(e) && getComputedStyle(e).visibility === 'visible') ?? all[0];
  const parent = el ? parentOf(el) : null;
  if (!parent) return null;
  const cs = getComputedStyle(parent);
  const root = getComputedStyle(document.documentElement);
  let budget = MAX_CHARS;
  // A control character is never taken, in a name or a value, nor a name longer than the preview takes (it would leave
  // them out), so the answer's text, quoted as a message, is at most twice the budget.
  const fits = (name, value) => {
    if (!value || value.length > MAX_VALUE || name.length > MAX_NAME || CONTROL.test(name) || CONTROL.test(value)) return false;
    if (name.length + value.length > budget) return false;
    budget -= name.length + value.length;
    return true;
  };

  // The surface: what is behind it, out to the canvas.
  const read = colorReader();
  let above = NONE;
  let below = NONE;
  let picture = null;
  try {
    for (let n = parent, steps = 0; n && steps < 1000; n = parentOf(n), steps++) {
      const s = getComputedStyle(n);
      if (s.display === 'contents') continue;
      const c = read(s.backgroundColor);
      const layer = c && c.a > 0 ? pm(c) : null;
      if (!picture && s.backgroundImage && s.backgroundImage !== 'none') {
        picture = Object.fromEntries(PICTURE.map((p) => [p, s.getPropertyValue(p)]));
        // Its own colour is drawn under its picture.
        if (layer) below = over(below, layer);
      } else if (layer) {
        if (picture) below = over(below, layer);
        else above = over(above, layer);
      }
      if ((picture ? below : above).a >= 0.999) break;
    }
  } finally {
    read.dispose();
  }
  const canvas = canvasNow();
  const layered =
    picture && above.a > 0.001
      ? {
          'background-image': `linear-gradient(${cssOf(above)}, ${cssOf(above)}), ${picture['background-image']}`,
          'background-position': `0% 0%, ${picture['background-position']}`,
          'background-repeat': `repeat, ${picture['background-repeat']}`,
          'background-size': `auto, ${picture['background-size']}`
        }
      : picture;
  // A picture too long to carry is left out, and what was drawn over it and under it shows as one colour.
  const kept = layered && Object.values(layered).every((value) => value.length <= MAX_VALUE) ? layered : null;
  const surface = {};
  for (const [name, value] of [
    ['background-color', cssOf(over(kept ? below : over(above, below), canvas))],
    ...Object.entries(kept ?? { 'background-image': 'none' })
  ])
    if (fits(name, value)) surface[name] = value;

  const text = {};
  for (const prop of TEXT) {
    const v = (prop === 'line-height' ? lineHeightOf(parent, cs) : cs.getPropertyValue(prop)).trim();
    if (fits(prop, v)) text[prop] = v;
  }

  // Every custom property it is handed, and those the page's root, body or main would give the preview's main that it
  // is not.
  const own = new Map();
  for (let i = 0; i < cs.length; i++) {
    const name = cs[i];
    if (name.startsWith('--')) own.set(name, cs.getPropertyValue(name).trim());
  }
  const main = closestOf(parent, 'main') ?? document.getElementById('main');
  const around = [root, document.body && getComputedStyle(document.body), main && getComputedStyle(main)].filter(Boolean);
  const given = (name) => around.some((g) => g.getPropertyValue(name).trim() !== '');
  for (const g of around)
    for (let i = 0; i < g.length; i++) {
      const name = g[i];
      if (name.startsWith('--') && !own.has(name)) own.set(name, '');
    }
  const rootValue = (name) => root.getPropertyValue(name).trim();
  const changed = [];
  const same = [];
  for (const [name, value] of [...own].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Left without a value here: the one given further out would show through in the preview.
    const shown = value === '' ? (given(name) ? 'initial' : null) : value;
    if (shown === null) continue;
    (shown === rootValue(name) ? same : changed).push([name, shown]);
  }
  const vars = {};
  let count = 0;
  for (const [name, value] of [...changed, ...same]) {
    if (count >= MAX_VARS) break;
    if (!fits(name, value)) continue;
    vars[name] = value;
    count++;
  }

  return { vars, text, surface, scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' };
}
