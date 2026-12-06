// ---------------------------------------------------------------------------
// Colours as the readability checks read them: computed colours in sRGB, contrast, and what is painted behind text
// ---------------------------------------------------------------------------

import { bridge } from './state.js';

const RGB = /^rgba?\(\s*([-+\d.e]+)[\s,]+([-+\d.e]+)[\s,]+([-+\d.e]+)(?:\s*[,/]\s*([-+\d.e]+%?))?\s*\)$/i;
const SRGB = /^color\(srgb ([-+\d.e]+) ([-+\d.e]+) ([-+\d.e]+)(?: \/ ([-+\d.e]+%?))?\)$/i;
const alphaOf = (s) => (s === undefined ? 1 : s.endsWith('%') ? parseFloat(s) / 100 : Number(s));
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * Reads a computed colour as sRGB (channels 0-255, alpha 0-1), or null when the browser cannot say. Computed colours
 * keep the space they were written in (oklch, lab, color()), so those go through relative colour syntax, which hands
 * back sRGB channels (as the editor's colour reader does). One reader per inspection: `dispose` removes its probe.
 */
export function colorReader() {
  const cache = new Map();
  let probe = null;
  const channels = (m, scale) => ({ r: +m[1] * scale, g: +m[2] * scale, b: +m[3] * scale, a: alphaOf(m[4]) });
  const read = (css) => {
    css = String(css || '').trim();
    if (!css) return null;
    if (cache.has(css)) return cache.get(css);
    let out = null;
    let m = RGB.exec(css);
    if (m) out = channels(m, 1);
    else if (/^transparent$/i.test(css)) out = { r: 0, g: 0, b: 0, a: 0 };
    else if (!/currentcolor|var\(/i.test(css)) {
      // An element no stylesheet names, with an important inline colour, so the page's own rules cannot change it.
      if (!probe) {
        probe = document.createElement('so-color-probe');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.setProperty('display', 'none', 'important');
        document.documentElement.appendChild(probe);
      }
      probe.style.removeProperty('color');
      probe.style.setProperty('color', `color(from ${css} srgb r g b / alpha)`, 'important');
      const got = probe.style.getPropertyValue('color') ? getComputedStyle(probe).color : '';
      if ((m = SRGB.exec(got))) out = channels(m, 255);
      else if ((m = RGB.exec(got))) out = channels(m, 1);
    }
    if (out && ![out.r, out.g, out.b, out.a].every(Number.isFinite)) out = null;
    if (out) out = { r: clamp(out.r, 0, 255), g: clamp(out.g, 0, 255), b: clamp(out.b, 0, 255), a: clamp(out.a, 0, 1) };
    cache.set(css, out);
    return out;
  };
  read.dispose = () => probe?.remove();
  return read;
}

// WCAG relative luminance and contrast, as @shared/contrast computes them.
const lin = (v) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
export const contrastOf = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** A ratio as shown: cut, never rounded, so a failing one never reads as the minimum (see @shared/contrast). */
export const ratioText = (r) => (Math.floor(r * 100 + 1e-11) / 100).toFixed(2);
export const hexOf = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// Premultiplied colour arithmetic (channels 0-1): `top` over `under`, and a group faded to `alpha`.
export const NONE = { r: 0, g: 0, b: 0, a: 0 };
export const pm = (c) => ({ r: (c.r / 255) * c.a, g: (c.g / 255) * c.a, b: (c.b / 255) * c.a, a: c.a });
export const over = (top, under) => ({
  r: top.r + under.r * (1 - top.a),
  g: top.g + under.g * (1 - top.a),
  b: top.b + under.b * (1 - top.a),
  a: top.a + under.a * (1 - top.a)
});
export const fade = (c, alpha) => ({ r: c.r * alpha, g: c.g * alpha, b: c.b * alpha, a: c.a * alpha });
function canvasColor() {
  if (bridge.canvasMemo) return bridge.canvasMemo;
  const used = String(getComputedStyle(document.documentElement).colorScheme || '').split(/\s+/);
  const dark = used.includes('dark') && (!used.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
  const v = dark ? 18 / 255 : 1;
  // Read once per measurement (inspect clears it): the palette does not change while the page is measured.
  return (bridge.canvasMemo = { r: v, g: v, b: v, a: 1 });
}
/** A premultiplied colour shown on the canvas, as opaque sRGB. */
export const onCanvas = (p) => {
  const c = over(p, canvasColor());
  return { r: c.r * 255, g: c.g * 255, b: c.b * 255, a: 1 };
};

/** Splits a list at its top-level commas: a colour function's own commas stay inside it. */
export function topLevel(list) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter(Boolean);
}

/** Straight colour `t` of the way from `a` to `b`, mixed premultiplied as the browser mixes gradient stops. */
function mix(a, b, t) {
  const alpha = a.a * (1 - t) + b.a * t;
  if (!alpha) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (k) => (a[k] * a.a * (1 - t) + b[k] * b.a * t) / alpha;
  return { r: ch('r'), g: ch('g'), b: ch('b'), a: alpha };
}

/** A gradient's colours: each stop, and points between neighbouring stops (a mix can be darker than either end). */
const GRADIENT_SAMPLES = [1, 2, 3, 4, 5, 6, 7].map((n) => n / 8);
const MAX_STOPS = 12;

/** Whether one background layer is a picture: something only its pixels could tell. */
const isPictureLayer = (layer) => /url\(|image-set\(|element\(|cross-fade\(|paint\(/i.test(layer);

/**
 * Whether the top background layer is laid over the whole box as the builder writes a scrim: stretched over it
 * (100% 100%, or a gradient's own auto size), blended normally, so its colours are what the picture is seen through.
 */
function scrimCovers(s) {
  if (!s) return false;
  const first = (v, d) => topLevel(v || d)[0] || d;
  // Stretched over the box, so a position in percentages moves it nowhere; one in lengths could move it off the text.
  const size = first(s.backgroundSize, 'auto');
  const at = first(s.backgroundPosition, '0% 0%');
  const clip = first(s.backgroundClip, 'border-box');
  // Sized to the padding box or the border box: one sized to the content box leaves the padding uncovered.
  const origin = first(s.backgroundOrigin, 'padding-box');
  return (
    /^(100% 100%|auto|auto auto)$/.test(size) &&
    /^-?[\d.]+% -?[\d.]+%$/.test(at) &&
    /^(border-box|padding-box)$/.test(clip) &&
    /^(border-box|padding-box)$/.test(origin) &&
    first(s.backgroundBlendMode, 'normal') === 'normal'
  );
}

/**
 * What a computed background-image paints: 'none'; the colours one gradient passes through; 'scrim' for a colour or
 * gradient laid over one picture (a background image with a scrim: its colours over whatever the picture has);
 * 'picture' when an image decides it (url(), image-set()); 'layers' for several images over each other; 'unknown' for
 * a colour that cannot be read. All but 'none', 'gradient' and 'scrim' only pixels could tell.
 */
export function backgroundOf(image, read, s) {
  if (!image || image === 'none') return { kind: 'none' };
  const layers = topLevel(image);
  // A gradient blended in a colour space of its own (`in hsl longer hue`) passes through colours its stops do not show.
  if (
    layers.length === 2 &&
    isPictureLayer(layers[1]) &&
    !isPictureLayer(layers[0]) &&
    !/\bin\s+[a-z]/i.test(layers[0]) &&
    scrimCovers(s)
  ) {
    const top = gradientOf(layers[0], read);
    // Sized to, or cut at, the padding box: the border around it is not under the scrim.
    const first = (v, d) => topLevel(v || d)[0] || d;
    const inner = first(s.backgroundOrigin, 'padding-box') === 'padding-box' || first(s.backgroundClip, 'border-box') === 'padding-box';
    return top.kind === 'gradient' ? { kind: 'scrim', stops: top.stops, inner } : { kind: 'picture' };
  }
  if (isPictureLayer(image)) return { kind: 'picture' };
  if (layers.length > 1) return { kind: 'layers' };
  return gradientOf(layers[0], read);
}

/** The colours one gradient layer passes through, or what else it is ('picture', 'layers', 'unknown'). */
function gradientOf(layer, read) {
  const m = /^(?:repeating-)?(?:linear|radial|conic)-gradient\((.*)\)$/is.exec(layer || '');
  if (!m) return { kind: 'picture' };
  // Each stop's colour and where it starts and ends, fixed up as the browser does (a stop placed before the one
  // ahead of it moves up to it), so a hard edge is told from a blend. Positions in other units are not compared.
  const length = (v) => {
    const m2 = /^(-?[\d.]+)(%|px|deg|turn|rad|grad)$/.exec(v || '');
    return m2 ? { n: Number(m2[1]), unit: m2[2] } : null;
  };
  const stops = [];
  let hint = null;
  let last = null;
  for (const part of topLevel(m[1])) {
    const color = /^((?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|transparent|[a-z]+(?=\s|$)|#[0-9a-f]{3,8})/i.exec(part);
    if (!color || /^(to|at|from|in|circle|ellipse|closest|farthest)$/i.test(color[1])) {
      // A colour hint: a lone position between two stops, where the blend between them reaches half way.
      if (stops.length && length(part.trim())) hint = length(part.trim());
      continue;
    }
    const c = read(color[1]);
    if (!c) return { kind: 'unknown' };
    const at = part.slice(color[1].length).trim().split(/\s+/).filter(Boolean);
    let from = length(at[0]);
    let to = length(at[1] || at[0]);
    if (from && last && from.unit === last.unit && from.n < last.n) from = { ...last };
    if (to && from && to.unit === from.unit && to.n < from.n) to = { ...from };
    const prev = stops[stops.length - 1];
    const meets = (a, b) => !!a && !!b && a.unit === b.unit && b.n <= a.n;
    // Meeting at one place, or with the half-way point of their blend placed on either of them: a hard edge.
    const edge =
      !!prev && (meets(prev.to, from) || meets(prev.to, hint) || (!!hint && !!from && hint.unit === from.unit && hint.n >= from.n));
    stops.push({ c, to, edge });
    if (to) last = to;
    hint = null;
  }
  if (!stops.length || stops.length > MAX_STOPS) return { kind: stops.length ? 'layers' : 'picture' };
  const colors = [stops[0].c];
  for (let i = 1; i < stops.length; i++) {
    // Nothing is painted between two stops meeting at a hard edge.
    if (!stops[i].edge) colors.push(...GRADIENT_SAMPLES.map((t) => mix(stops[i - 1].c, stops[i].c, t)));
    colors.push(stops[i].c);
  }
  return { kind: 'gradient', stops: colors };
}
