/**
 * CSS colours as the editor's picker needs them. A site can save any colour `validateStyleValue` accepts
 * (short hex, hex with alpha, rgb(), hsl(), oklch(), ...), and the picker works in hue, saturation, brightness and
 * opacity. These helpers turn a saved value into what the picker starts from, and a picked colour back into a
 * saved value, keeping the notation (and, unless the pick changes it, the opacity) the original carried.
 *
 * Values the parser cannot resolve on its own (`currentcolor`, `var()`, `color-mix()`, relative colours)
 * give null: callers must never mistake that for black.
 */
import { namedColorHex, normalizeColorText } from './color-names';
import { isSafeCssValue, validateStyleValue } from './styles';

/** A colour in sRGB: channels 0-255 (not rounded), alpha 0-1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
// A decimal point needs a digit after it (CSS reads `5.` as invalid).
const NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i;
const ANGLE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i;

/** A channel's number, or its percentage of `full`; `none` is zero. Null when it is neither. */
function channel(s: string, full: number): number | null {
  if (s.toLowerCase() === 'none') return 0;
  if (s.endsWith('%')) {
    const n = s.slice(0, -1);
    if (!NUMBER.test(n)) return null;
    // Multiply first, so 50% of 255 is exactly 127.5; a huge percentage would overflow that way, so it scales the other way round.
    const scaled = (Number(n) * full) / 100;
    return Number.isFinite(scaled) ? scaled : Number(n) * (full / 100);
  }
  return NUMBER.test(s) ? Number(s) : null;
}

/** Alpha as 0-1 from a number or a percentage; `none` is zero. */
function alphaOf(s: string | undefined): number | null {
  if (s === undefined) return 1;
  const v = channel(s, 1);
  return v === null ? null : clamp(v, 0, 1);
}

/** An angle in degrees (a bare number is degrees); `none` is zero. */
function hueOf(s: string): number | null {
  if (s.toLowerCase() === 'none') return 0;
  const m = ANGLE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'deg').toLowerCase();
  return unit === 'deg' ? n : unit === 'grad' ? n * 0.9 : unit === 'rad' ? (n * 180) / Math.PI : n * 360;
}

const toSrgb = (v: number) => {
  const c = clamp(v, 0, 1);
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
};

/** OKLab to linear-light sRGB, unclipped: a channel below 0 or above 1 says the colour is outside the sRGB gamut. */
export function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
}

/** OKLab to sRGB channels (0-255), each clipped to the sRGB gamut. */
export function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const [r, g, bl] = oklabToLinearRgb(L, a, b);
  return [toSrgb(r), toSrgb(g), toSrgb(bl)];
}

const toLinear = (v: number) => {
  const c = clamp(v, 0, 255) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** sRGB channels (0-255) to OKLab: perceptual lightness 0-1 and the two opponent axes. */
export function rgbToOklab(c: Pick<Rgba, 'r' | 'g' | 'b'>): [L: number, a: number, b: number] {
  const [r, g, b] = [toLinear(c.r), toLinear(c.g), toLinear(c.b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

/** CIE Lab (D50, as CSS defines it) to sRGB. */
function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const x = (fx ** 3 > eps ? fx ** 3 : (116 * fx - 16) / kappa) * 0.96422;
  const y = L > kappa * eps ? fy ** 3 : L / kappa;
  const z = (fz ** 3 > eps ? fz ** 3 : (116 * fz - 16) / kappa) * 0.82521;
  return [
    toSrgb(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
    toSrgb(-0.9787684 * x + 1.9161415 * y + 0.033454 * z),
    toSrgb(0.0719453 * x - 0.2289914 * y + 1.4052427 * z)
  ];
}

/** HSL to sRGB. The legacy comma syntax clamps saturation and lightness to 100%; the modern one lets them run past it and clips the channels. */
function hslToRgb(h: number, s: number, l: number, legacy: boolean): [number, number, number] {
  const sat = (legacy ? clamp(s, 0, 100) : Math.max(0, s)) / 100;
  const light = (legacy ? clamp(l, 0, 100) : Math.max(0, l)) / 100;
  const f = (n: number) => {
    const k = (n + (((h % 360) + 360) % 360) / 30) % 12;
    return clamp(255 * (light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))), 0, 255);
  };
  return [f(0), f(8), f(4)];
}

/**
 * The components of `fn(a b c / d)` (modern: spaces, an optional slash alpha) or `fn(a, b, c)` / `fn(a, b, c, d)`
 * (legacy: commas only). Mixed separators, empty fields and stray text are not CSS, so they give null.
 */
function args(inner: string): { parts: string[]; alpha: string | undefined; legacy: boolean } | null {
  if (/[()]/.test(inner) || /\bfrom\b/i.test(inner)) return null;
  if (inner.includes(',')) {
    if (inner.includes('/')) return null;
    const parts = inner.split(',').map((x) => x.trim());
    if (parts.length < 3 || parts.length > 4 || parts.some((x) => !x || /\s/.test(x))) return null;
    return { parts: parts.slice(0, 3), alpha: parts[3], legacy: true };
  }
  const slash = inner.split('/');
  if (slash.length > 2) return null;
  const parts = slash[0].trim().split(/\s+/);
  const alpha = slash[1]?.trim();
  if (parts.length !== 3 || parts.some((x) => !x) || (alpha !== undefined && (!alpha || /\s/.test(alpha)))) return null;
  return { parts, alpha, legacy: false };
}

/** The colour, unless a part was unreadable or the maths overflowed (a huge hue or chroma): nothing the picker can start from. */
const done = (rgb: [number, number, number], a: number | null): Rgba | null =>
  a === null || !rgb.every(Number.isFinite) ? null : { r: rgb[0], g: rgb[1], b: rgb[2], a };

/** A CSS colour as sRGB, or null when it is not one the parser can resolve on its own. */
export function parseColor(value: string): Rgba | null {
  const s = value.trim().toLowerCase();
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const named = namedColorHex(value);
  if (named || s.startsWith('#')) {
    const h = (named ?? s).slice(1);
    if (!/^[0-9a-f]+$/.test(h) || ![3, 4, 6, 8].includes(h.length)) return null;
    const wide = h.length <= 4;
    const byte = (i: number) => parseInt(wide ? h[i] + h[i] : h.slice(i * 2, i * 2 + 2), 16);
    return { r: byte(0), g: byte(1), b: byte(2), a: h.length === 4 || h.length === 8 ? byte(3) / 255 : 1 };
  }
  const m = /^([a-z]+)\((.*)\)$/s.exec(s);
  if (!m) return null;
  const parsed = args(m[2]);
  if (!parsed) return null;
  const [p0, p1, p2] = parsed.parts;
  const legacy = parsed.legacy;
  // The comma syntax exists only for rgb() and hsl(), takes no `none`, and has its own channel rules.
  if (legacy && (!/^(rgba?|hsla?)$/.test(m[1]) || [...parsed.parts, parsed.alpha ?? ''].some((x) => x.toLowerCase() === 'none')))
    return null;
  const a = alphaOf(parsed.alpha);
  switch (m[1]) {
    case 'rgb':
    case 'rgba': {
      // Legacy channels are all numbers or all percentages.
      if (legacy && new Set(parsed.parts.map((x) => x.endsWith('%'))).size > 1) return null;
      const [r, g, b] = [channel(p0, 255), channel(p1, 255), channel(p2, 255)];
      return r === null || g === null || b === null ? null : done([clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)], a);
    }
    case 'hsl':
    case 'hsla': {
      // Legacy saturation and lightness are percentages.
      if (legacy && !(p1.endsWith('%') && p2.endsWith('%'))) return null;
      const [h, sat, light] = [hueOf(p0), channel(p1, 100), channel(p2, 100)];
      return h === null || sat === null || light === null ? null : done(hslToRgb(h, sat, light, legacy), a);
    }
    case 'oklab': {
      const [L, x, y] = [channel(p0, 1), channel(p1, 0.4), channel(p2, 0.4)];
      return L === null || x === null || y === null ? null : done(oklabToRgb(clamp(L, 0, 1), x, y), a);
    }
    case 'oklch': {
      const [L, c, h] = [channel(p0, 1), channel(p1, 0.4), hueOf(p2)];
      if (L === null || c === null || h === null) return null;
      const rad = (h * Math.PI) / 180;
      return done(oklabToRgb(clamp(L, 0, 1), Math.max(0, c) * Math.cos(rad), Math.max(0, c) * Math.sin(rad)), a);
    }
    case 'lab': {
      const [L, x, y] = [channel(p0, 100), channel(p1, 125), channel(p2, 125)];
      return L === null || x === null || y === null ? null : done(labToRgb(clamp(L, 0, 100), x, y), a);
    }
    case 'lch': {
      const [L, c, h] = [channel(p0, 100), channel(p1, 150), hueOf(p2)];
      if (L === null || c === null || h === null) return null;
      const rad = (h * Math.PI) / 180;
      return done(labToRgb(clamp(L, 0, 100), Math.max(0, c) * Math.cos(rad), Math.max(0, c) * Math.sin(rad)), a);
    }
    default:
      return null;
  }
}

const hex2 = (n: number) =>
  Math.round(clamp(n, 0, 255))
    .toString(16)
    .padStart(2, '0');

/** The colour's #rrggbb, ignoring opacity: what a native colour input holds. */
export function toHex6(c: Rgba): string {
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
}

/** What the picker starts from for a saved value (#rrggbb, opacity left out), or null when it cannot be resolved. */
export function pickerHex(value: string): string | null {
  const c = parseColor(value);
  return c ? toHex6(c) : null;
}

/** The value's opacity, 0-1: 1 for an opaque colour and for one that cannot be resolved. */
export function opacityOf(value: string): number {
  return parseColor(value)?.a ?? 1;
}

/** An opacity as short CSS text (0.5, 0.35, 0.0004, 4e-7): ten significant digits, so a tiny alpha never becomes 0 or 1. */
const alphaText = (a: number) => String(Number(clamp(a, 0, 1).toPrecision(10)));

/**
 * The value to save when `picked` (#rrggbb) is chosen in the picker on top of `current`, at `alpha` (0-1) when the
 * pick sets the opacity, else at the opacity `current` carries. An opaque result is the plain #rrggbb. A see-through
 * one keeps the notation of a see-through original where it can: 8-digit hex stays hex (when a byte holds the
 * opacity asked for), legacy rgba() stays rgba();
 * anything else becomes rgb(r g b / a). The `transparent` keyword names no colour of its own, so a pick that does
 * not set the opacity replaces it with the opaque colour, as it does an unresolvable or empty value.
 * Picking what the picker already showed returns `current` untouched, so nothing is rewritten.
 * `resolved` is the colour a browser made of `current` when `parseColor` could not (a `color-mix()`).
 */
export function colorFromPicker(current: string, picked: string, resolved?: Rgba | null, alpha?: number): string {
  const next = parseColor(picked);
  if (!next) return current;
  const was = resolved ?? parseColor(current);
  const hex = toHex6(next);
  const text = current.trim().toLowerCase();
  const a = alpha === undefined ? (was && text !== 'transparent' ? was.a : 1) : clamp(alpha, 0, 1);
  if (was && toHex6(was) === hex && Math.abs(was.a - a) < 0.0005) return current;
  if (a >= 1) return hex;
  // Hex keeps an opacity the pick did not set, and one a byte holds exactly; 55.5% is no byte, so it is written out.
  const byte = Math.round(a * 255);
  if (text.startsWith('#') && was && was.a < 1 && (alpha === undefined || Math.abs(byte / 255 - a) < 0.0005))
    return `${hex}${byte.toString(16).padStart(2, '0')}`;
  const [r, g, b] = [Math.round(next.r), Math.round(next.g), Math.round(next.b)];
  if (text.startsWith('rgba(') && text.includes(',')) return `rgba(${r}, ${g}, ${b}, ${alphaText(a)})`;
  return `rgb(${r} ${g} ${b} / ${alphaText(a)})`;
}

/**
 * `current` at opacity `alpha` (0-1), its colour written exactly as it was: `oklch(70% 0.3 145)` at 0.5 is
 * `oklch(70% 0.3 145 / 0.5)`, and back at 1 it is `oklch(70% 0.3 145)` again, never clipped to sRGB or rounded.
 * `color(display-p3 1 0 0)` keeps its own space. Hex takes the alpha as a byte when one holds it exactly. Null when
 * the text is not a colour function or hex this can rewrite (a name, `transparent`, `color-mix()`, `var()`): the picker
 * then writes the colour out itself.
 */
export function colorWithAlpha(current: string, alpha: number): string | null {
  const a = clamp(alpha, 0, 1);
  const text = current.trim();
  if (text.startsWith('#')) {
    const c = parseColor(text);
    if (!c) return null;
    const six = toHex6(c);
    if (a >= 1) return six;
    const byte = Math.round(a * 255);
    return Math.abs(byte / 255 - a) < 0.0005 ? `${six}${byte.toString(16).padStart(2, '0')}` : null;
  }
  // Only a colour function of plain channels: color-mix(), var() and relative colours are left to the picker.
  const m = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)$/i.exec(text);
  if (!m) return null;
  const inner = m[2].trim();
  if (inner.includes(',')) {
    // Legacy commas: rgb()/hsl() take a fourth value (and rgba()/hsla() keep their names).
    const parts = inner.split(',').map((x) => x.trim());
    if (!/^(rgba?|hsla?)$/i.test(m[1]) || parts.length < 3 || parts.length > 4) return null;
    return a >= 1 ? `${m[1]}(${parts.slice(0, 3).join(', ')})` : `${m[1]}(${[...parts.slice(0, 3), alphaText(a)].join(', ')})`;
  }
  const channels = inner.split('/')[0].trim();
  return a >= 1 ? `${m[1]}(${channels})` : `${m[1]}(${channels} / ${alphaText(a)})`;
}

/** A colour as the picker holds it: hue 0-360, saturation and brightness (HSV value) 0-1, alpha 0-1. */
export interface Hsva {
  h: number;
  s: number;
  v: number;
  a: number;
}

/** sRGB to hue, saturation and brightness. A grey has hue 0 and a black saturation 0: the picker keeps its own. */
export function rgbToHsv(c: Rgba): Hsva {
  const [r, g, b] = [clamp(c.r, 0, 255) / 255, clamp(c.g, 0, 255) / 255, clamp(c.b, 0, 255) / 255];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max, a: c.a };
}

/** Hue, saturation and brightness back to sRGB (channels 0-255, not rounded). */
export function hsvToRgb({ h, s, v, a }: Hsva): Rgba {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return { r: f(5), g: f(3), b: f(1), a };
}

/**
 * Whether a swatch may paint this text as a CSS background. Text still being typed has not been through the
 * color check, so anything that could load a resource or escape its declaration stays unpainted; `currentcolor`
 * would paint the panel's own text color.
 */
export function paintableColor(value: string): boolean {
  return !!value.trim() && !/currentcolor/i.test(value) && isSafeCssValue(value);
}

/** A color a swatch sent for saving: one object per send, so two sends of the same text stay apart. */
export interface SentPick {
  text: string;
}

/**
 * The picks still waiting on a save once `saved` is the value on record. Picks go out oldest first and come
 * back in that order, so the one that matches retires itself and every pick before it. A value that matches
 * none (an undo, an edit elsewhere) retires nothing: the picks are still on their way and will land after it.
 */
export function retirePicks(inflight: SentPick[], saved: string): SentPick[] {
  const at = inflight.findIndex((p) => p.text === saved);
  return at >= 0 ? inflight.slice(at + 1) : inflight;
}

/**
 * Why text typed in a colour field can't be saved as `propId` (a site colour is checked as 'color'), or null when it
 * can, written as `normalizeColorText` saves it. Empty text is the field's own to handle (it puts the value back).
 * Refused text is never sent, so it stays in the field with this reason beside it, and nothing is left over the canvas.
 */
export function colorFieldProblem(text: string, propId = 'color'): { message: string } | null {
  if (!text.trim()) return null;
  const err = validateStyleValue(propId, normalizeColorText(text));
  return err ? { message: err } : null;
}
