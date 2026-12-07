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
 * The most custom properties taken, the longest value, and the most text in all (SURROUND_MAX_VARS,
 * SURROUND_MAX_CHARS): those the page changes around the placement first.
 */
const MAX_VARS = 400;
const MAX_VALUE = 8000;
const MAX_CHARS = 48000;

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

/**
 * The surroundings of the element `desc` finds (its first copy that shows), or null when the page does not have it:
 * - `vars`: every custom property its parent holds, those that differ from the page root's first, and one the parent
 *   leaves without a value (`initial`) where the root has one, so the root's never shows through;
 * - `text`: its parent's inherited type and colour;
 * - `surface`: the background seen behind it, as an opaque colour (each see-through background on the way out laid
 *   over the next, down to the canvas), with the nearest picture or gradient on the way and how it is laid out. An
 *   element with no box of its own (display: contents) paints nothing, though it still hands down its type.
 */
export function surroundingsOf(desc) {
  const all = findAll(desc);
  // Where it first shows, as the canvas outlines it; a placement hidden at this width is still somewhere on the page.
  const el = all.find((e) => rectOf(e)) ?? all[0];
  const parent = el?.parentElement;
  if (!parent) return null;
  const cs = getComputedStyle(parent);
  const root = getComputedStyle(document.documentElement);

  const own = new Map();
  for (let i = 0; i < cs.length; i++) {
    const name = cs[i];
    if (name.startsWith('--')) own.set(name, cs.getPropertyValue(name).trim());
  }
  const rootValue = (name) => root.getPropertyValue(name).trim();
  for (let i = 0; i < root.length; i++) {
    const name = root[i];
    if (name.startsWith('--') && !own.has(name)) own.set(name, '');
  }
  const changed = [];
  const same = [];
  for (const [name, value] of [...own].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Left without a value here: the root's would show through in the preview, which sets this on its own `main`.
    const shown = value === '' ? (rootValue(name) === '' ? null : 'initial') : value;
    if (shown === null) continue;
    (shown === rootValue(name) ? same : changed).push([name, shown]);
  }
  const vars = {};
  let chars = 0;
  let count = 0;
  for (const [name, value] of [...changed, ...same]) {
    if (count >= MAX_VARS) break;
    if (value.length > MAX_VALUE || chars + name.length + value.length > MAX_CHARS) continue;
    vars[name] = value;
    chars += name.length + value.length;
    count++;
  }

  const text = {};
  for (const prop of TEXT) {
    const v = prop === 'line-height' ? lineHeightOf(parent, cs) : cs.getPropertyValue(prop);
    if (v) text[prop] = v.trim();
  }

  const read = colorReader();
  let seen = NONE;
  let picture = null;
  try {
    for (let n = parent; n && seen.a < 0.999; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'contents') continue;
      if (!picture && s.backgroundImage && s.backgroundImage !== 'none')
        picture = Object.fromEntries(PICTURE.map((p) => [p, s.getPropertyValue(p)]));
      const c = read(s.backgroundColor);
      if (c && c.a > 0) seen = over(seen, pm(c));
    }
  } finally {
    read.dispose();
  }
  if (seen.a < 0.999) {
    // What shows through every background is the canvas: white, or the browser's dark canvas in a dark scheme.
    const used = String(root.colorScheme || '').split(/\s+/);
    const dark = used.includes('dark') && (!used.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
    const v = dark ? 18 / 255 : 1;
    seen = over(seen, { r: v, g: v, b: v, a: 1 });
  }
  const channel = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  const surface = {
    'background-color': `rgb(${channel(seen.r)}, ${channel(seen.g)}, ${channel(seen.b)})`,
    ...(picture ?? { 'background-image': 'none' })
  };
  return { vars, text, surface };
}
