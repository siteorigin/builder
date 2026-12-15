/**
 * What a style row with nothing set for it says of the look it inherits, where the Inspector cannot read the rule that
 * gives it (a code component's own stylesheet, a theme's): the value the browser computes for the selected element on
 * the canvas, read through the same bridge as the Style provenance popover (lib/computed-style). Only properties whose
 * computed value is the value the row would set are measured: a width or height computes to the box's used size, not
 * the rule that sizes it, so those keep saying where their look comes from.
 */
import { parseColor, toHex6, type Rgba } from '@shared/color';
import type { StylePropDef } from '@shared/styles';
import type { ResponsiveStyles } from '@shared/types';

/** Each measured style property, by the CSS property the page computes for it. */
export const MEASURED_DEFAULTS: Readonly<Record<string, string>> = {
  fontFamily: 'font-family',
  fontSize: 'font-size',
  fontWeight: 'font-weight',
  lineHeight: 'line-height',
  letterSpacing: 'letter-spacing',
  textTransform: 'text-transform',
  textAlign: 'text-align',
  color: 'color',
  background: 'background-color'
};

/** What the page paints over the background colour: a fill is only its colour where this is `none`. */
const FILL_IMAGE = 'background-image';

/**
 * The CSS properties one measurement asks for, with the element's writing direction, which says where Left is. The page
 * answers at most 12 (bridge/computed.js).
 */
export const MEASURED_NAMES = [...new Set([...Object.values(MEASURED_DEFAULTS), FILL_IMAGE, 'direction'])];

/** The properties a text style sets, which a text style chosen here or under the row computes into instead. */
export const TEXT_STYLE_SETS = new Set(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textTransform']);

/** Whether any of `rules` sets `id`, at any size or state. */
export const setsStyle = (rules: ReadonlyArray<ResponsiveStyles | undefined>, id: string) =>
  rules.some((r) => Object.values(r ?? {}).some((at) => at?.[id] !== undefined));

/**
 * Whether `rules` set measured type or a text colour (or a text style, which sets type), so a reading of the page includes
 * them. A fill of their own is left out: it says nothing of the type (see `over` in StyleControls for the fill's row).
 */
export const setsMeasured = (rules: ResponsiveStyles | undefined) =>
  !!rules && [...Object.keys(MEASURED_DEFAULTS), 'textStyle'].some((id) => id !== 'background' && setsStyle([rules], id));

/**
 * Whether a reading the canvas answered while showing revision `shown` is of the project at `wanted`: one answered by
 * a page still drawing an earlier revision is not. A canvas that cannot say what it shows (null) is taken at its word.
 */
export const readingShows = (shown: number | null, wanted: number | null) => shown === null || wanted === null || shown >= wanted;

/**
 * A reading without its fill. A button changes its fill under the pointer, which rests on the one just clicked, so a
 * reading taken there says the hovered look and never stands for the one at rest.
 */
export function withoutFill(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter(([name]) => name !== MEASURED_DEFAULTS.background && name !== FILL_IMAGE));
}

/** A pixel length as a person reads it: 32px, 38.4px, never 38.400001px. */
const px = (v: string) => {
  const m = /^(-?\d*\.?\d+)px$/.exec(v);
  return m ? `${Number(Number(m[1]).toFixed(2))}px` : v;
};

/** A colour as a browser computes it, where a mixed one is written `color(srgb 0.1 0.2 0.3 / 0.5)`. */
function computedColor(value: string): Rgba | null {
  const m = /^color\(srgb ([-+\d.e]+) ([-+\d.e]+) ([-+\d.e]+)(?: \/ ([-+\d.e]+))?\)$/.exec(value);
  if (!m) return parseColor(value);
  const [r, g, b, a] = [m[1], m[2], m[3], m[4] ?? '1'].map((n) => Math.min(1, Math.max(0, Number(n))));
  return [r, g, b, a].every(Number.isFinite) ? { r: r * 255, g: g * 255, b: b * 255, a } : null;
}

/** A computed colour as its hex, with its opacity where it has one. */
function colorText(value: string): string | undefined {
  const c = computedColor(value);
  if (!c) return undefined;
  return c.a < 1 ? `${toHex6(c)} at ${Math.round(c.a * 100)}%` : toHex6(c);
}

/**
 * The computed value of `def`'s CSS property as the row's placeholder names it, or undefined where it says nothing a
 * person can use (an empty answer, a font stack with no family). An option of the row's own list is named as the list
 * names it (Bold, Center); a colour as its hex, with its opacity where it has one.
 */
export function measuredText(def: StylePropDef, computed: string | undefined): string | undefined {
  const v = computed?.trim();
  if (!v) return undefined;
  if (def.id === 'fontFamily') {
    const first = v
      .split(',')[0]
      ?.trim()
      .replace(/^["']|["']$/g, '');
    return first || undefined;
  }
  if (def.id === 'color' || def.id === 'background') return colorText(v);
  // The browser writes a logical alignment as it was set (start) or as the side it lands on (left): both are named as
  // the row's own choices are.
  const value = def.id === 'textAlign' ? (({ left: 'start', right: 'end' } as Record<string, string>)[v] ?? v) : v;
  const option = def.options?.find((o) => o.value === value);
  if (option) return option.label;
  // A keyword (normal, justify) reads as a choice does, capitalised; a length as its pixels.
  if (/^[a-z][a-z-]*$/.test(value)) return value.charAt(0).toUpperCase() + value.slice(1);
  return px(value);
}

/** A measured value as a row shows it: its words, and for a colour the computed colour its swatch paints. */
export interface Measured {
  text: string;
  color?: string;
}

/**
 * An element's fill: its solid colour, Transparent where it paints none, and where a picture or a gradient covers the
 * colour, which of them does and any colour under it. Undefined where either half was not read, so a colour is never
 * called the fill while something unknown may cover it.
 */
function measuredFill(values: Record<string, string>): Measured | undefined {
  const color = values[MEASURED_DEFAULTS.background]?.trim();
  const image = values[FILL_IMAGE]?.trim();
  if (!color || !image) return undefined;
  const solid = computedColor(color);
  if (!solid) return undefined;
  // A picture's address may hold any words, a gradient's included.
  const layers = image.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
  if (/^none(\s*,\s*none)*$/.test(layers)) return solid.a === 0 ? { text: 'Transparent' } : { text: colorText(color)!, color };
  const gradient = /gradient\(/i.test(layers);
  const picture = /\b(?:url|image|image-set|cross-fade|element|paint)\(/i.test(layers);
  const cover = picture ? (gradient ? 'Image and gradient' : 'Image') : 'Gradient';
  return { text: solid.a === 0 ? cover : `${cover} over ${colorText(color)}` };
}

/** What `values`, one reading of the page, say of `def`, with the colour a swatch paints beside it for a colour. */
export function measured(def: StylePropDef, values: Record<string, string>): Measured | undefined {
  if (def.id === 'background') return measuredFill(values);
  const computed = values[MEASURED_DEFAULTS[def.id]];
  const text = measuredText(def, computed);
  if (!text) return undefined;
  return def.id === 'color' && computed ? { text, color: computed.trim() } : { text };
}

/**
 * Where one reading of the page holds: the selected element, the size previewed and the preview's actual width (a
 * fluid size computes differently at another width), the palette the website is shown in (a site with a dark palette
 * colours its text differently in each), and the project revision it was taken at. A reading taken
 * before a change (an override still in place) never stands for the page after it.
 */
export const measuredAt = (target: string, width: number, scheme = '') => `${target}|${width}|${scheme}`;
export const sampleKey = (at: string, revision: number | null) => `${at}|${revision ?? ''}`;

/** One reading of the page: what it computed, and where it holds (sampleKey). */
export interface MeasuredSample {
  key: string;
  values: Record<string, string>;
}

/**
 * The theme's own value of `def` for a row, or undefined where none is known. A reading counts only where it was taken
 * at the current revision (`current`, a sampleKey) and nothing here or under the row sets the property (`theirs`):
 * then it is also kept in `baseline`, by where it was measured (`at`, a measuredAt), as the value a reset brings back.
 * Otherwise (a value set here, a change still to be read, a reading that failed) the kept baseline answers, if any.
 * An alignment on a right-to-left page is never named: its choices are named Left and Right, which there are the
 * other way round, so the row says its plain default.
 */
export function measuredDefault(
  def: StylePropDef,
  opts: { at: string; current: string; sample: MeasuredSample | null; theirs: boolean; baseline: Map<string, Measured> }
): Measured | undefined {
  if (!MEASURED_DEFAULTS[def.id]) return undefined;
  if (def.id === 'textAlign' && opts.sample?.values.direction === 'rtl') return undefined;
  const key = `${opts.at}|${def.id}`;
  const fresh = opts.theirs && opts.sample?.key === opts.current;
  const now = fresh ? measured(def, opts.sample!.values) : undefined;
  // A fill the page can no longer name (covered by something unread, or under the pointer) is not the one kept before.
  if (fresh && !now && def.id === 'background') opts.baseline.delete(key);
  if (now) opts.baseline.set(key, now);
  return now ?? opts.baseline.get(key);
}
