/**
 * One CSS gradient as the visual gradient editor reads and writes it (#4520): its kind, whether it repeats, its
 * direction or centre, and its colour stops, each at a percentage of the gradient line (or of the turn, for a conic
 * one). Plain functions, so the editor's model is tested without a renderer.
 *
 * Reading is lossless in what a browser paints: a gradient the model can't hold exactly (several layers, a stop placed
 * in pixels or with calc(), a colour hint, a radial size in lengths, a stop past either end) reads as null, and the
 * editor offers its CSS instead of rewriting it. Writing keeps what an edit didn't touch as it was written: a stop's
 * place (`0.104%`, `90deg`, or none at all) until the stop is moved, and the direction, shape or centre until one of
 * them is changed. Places are spelled out only where leaving them out would put a stop somewhere else.
 */
import type { StyleValue } from './types';
import { isBackgroundImageValue } from './background-image';
import { oklabToRgb, rgbToOklab, type Rgba } from './color';
import { isColorText, isGradient, splitTop } from './styles';

export type GradientKind = 'linear' | 'radial' | 'conic';
export const GRADIENT_KINDS: ReadonlyArray<{ value: GradientKind; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'radial', label: 'Radial' },
  { value: 'conic', label: 'Conic' }
];

/** How far a radial gradient reaches: to the box's nearest or farthest side or corner. */
export const RADIAL_SIZES = [
  { value: 'farthest-corner', label: 'Farthest corner' },
  { value: 'farthest-side', label: 'Farthest side' },
  { value: 'closest-corner', label: 'Closest corner' },
  { value: 'closest-side', label: 'Closest side' }
] as const;
export type RadialSize = (typeof RADIAL_SIZES)[number]['value'];

/** The fewest stops a gradient keeps: it needs two colours to run between. */
export const MIN_STOPS = 2;

/** A colour stop: the colour as written (a site colour's variable stays one), at a percentage from 0 to 100. */
export interface GradientStop {
  color: string;
  at: number;
  /**
   * As read: where it was (`at` then), its place as written there (null: none, the browser placed it), and which of
   * the gradient's arguments it came from (a stop at two places is two stops from one).
   */
  read?: { at: number; written: string | null; part: number };
}

export interface Gradient {
  kind: GradientKind;
  repeating: boolean;
  /** Linear only: the direction it runs, in degrees (180, top to bottom, is the default). */
  angle: number;
  /** Conic only: where the turn starts, in degrees clockwise from straight up. */
  from: number;
  /** A linear gradient toward a corner (`to top right`), kept as written until the angle is changed. */
  corner: string | null;
  /** Radial only. */
  shape: 'circle' | 'ellipse';
  /** Radial only. */
  size: RadialSize;
  /** The centre of a radial or conic gradient, as percentages across and down. */
  at: { x: number; y: number };
  /** A colour space it is mixed in (`in oklch`), kept as written. */
  interpolation: string | null;
  stops: GradientStop[];
  /** As read: its lead as written, kept while its kind and the geometry it states are unchanged. */
  lead?: { text: string; key: string };
}

const NUM = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const ANGLE_RE = new RegExp(`^(${NUM})(deg|turn|rad|grad)$`, 'i');
const PCT_RE = new RegExp(`^(${NUM})%$`);
const FN_RE = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is;
const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };
const CORNER_RE = /^to (top|bottom) (left|right)$|^to (left|right) (top|bottom)$/i;
const ACROSS: Record<string, number> = { left: 0, center: 50, right: 100 };
const DOWN: Record<string, number> = { top: 0, center: 50, bottom: 100 };
const INTERPOLATION_RE =
  /^in (srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|lab|oklab|xyz|xyz-d50|xyz-d65|((hsl|hwb|lch|oklch)( (shorter|longer|increasing|decreasing) hue)?))$/i;

/** Rounded the way the editor writes numbers: at most two decimals, never "-0". */
export const round2 = (n: number) => Math.round(n * 100) / 100 + 0;

/** An angle in degrees, or null for anything else (a bare 0 is an angle too). */
function degrees(word: string): number | null {
  if (word === '0') return 0;
  const m = ANGLE_RE.exec(word);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  return unit === 'deg' ? n : unit === 'turn' ? n * 360 : unit === 'rad' ? (n * 180) / Math.PI : n * 0.9;
}

/** A centre (`at …`): one or two keywords or percentages; null for lengths and anything else. */
function position(words: string[]): { x: number; y: number } | null {
  const w = words.map((x) => x.toLowerCase());
  const pct = (x: string) => (PCT_RE.test(x) ? Number(PCT_RE.exec(x)![1]) : x === '0' ? 0 : null);
  if (w.length === 1) {
    const [a] = w;
    if (a === 'top' || a === 'bottom') return { x: 50, y: DOWN[a] };
    if (a in ACROSS) return { x: ACROSS[a], y: 50 };
    const p = pct(a);
    return p === null ? null : { x: p, y: 50 };
  }
  if (w.length !== 2) return null;
  const [a, b] = w;
  // Keywords may come down first (`top left`, `center left`), as long as the other says which way it goes.
  if (a in DOWN && a !== 'center' && b in ACROSS) return { x: ACROSS[b], y: DOWN[a] };
  if (a === 'center' && b in ACROSS && b !== 'center') return { x: ACROSS[b], y: 50 };
  const x = a in ACROSS ? ACROSS[a] : pct(a);
  const y = b in DOWN ? DOWN[b] : pct(b);
  return x === null || y === null ? null : { x, y };
}

/** A stop's place, as a percentage of the line (or the turn, for a conic gradient); null for anything else. */
function place(word: string, conic: boolean): number | null {
  if (word === '0') return 0;
  const m = PCT_RE.exec(word);
  if (m) return Number(m[1]);
  const deg = conic ? degrees(word) : null;
  return deg === null ? null : (deg / 360) * 100;
}

/** One colour as a stop takes it: a colour, a site colour's variable, or a color-mix() of colours. */
export const isStopColor = (c: string) => isColorText(c) || /^var\(\s*--so-[a-z0-9-]+\s*\)$/i.test(c) || /^color-mix\(.*\)$/is.test(c);

/** Places the browser gives stops written without one: the first at 0, the last at 100, the rest evenly between. */
function fixUp(places: Array<number | null>): number[] {
  const out = places.slice();
  if (out[0] === null) out[0] = 0;
  if (out[out.length - 1] === null) out[out.length - 1] = Math.max(100, ...out.filter((n): n is number => n !== null));
  // A stop before an earlier one is drawn at the earlier one's place.
  let max = -Infinity;
  for (let i = 0; i < out.length; i++) if (out[i] !== null) out[i] = max = Math.max(max, out[i]!);
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== null) continue;
    let j = i;
    while (out[j] === null) j++;
    const from = out[i - 1]!;
    const to = out[j]!;
    for (let k = i; k < j; k++) out[k] = from + ((to - from) * (k - i + 1)) / (j - i + 1);
  }
  return out as number[];
}

/** Read one gradient into the editor's model, or null when the model can't hold it exactly. */
export function parseGradient(raw: string): Gradient | null {
  const m = FN_RE.exec(raw.trim());
  if (!m) return null;
  const kind = m[2].toLowerCase() as GradientKind;
  const parts = splitTop(m[3], (ch) => ch === ',');
  // An empty argument (two commas together, or one at either end) is no gradient a browser draws.
  if (/(^|,)\s*(,|$)/.test(m[3]) || !parts.length) return null;
  const words = (p: string) => splitTop(p, (ch) => /\s/.test(ch));
  const g: Gradient = {
    kind,
    repeating: !!m[1],
    angle: 180,
    from: 0,
    corner: null,
    shape: 'ellipse',
    size: 'farthest-corner',
    at: { x: 50, y: 50 },
    interpolation: null,
    stops: []
  };
  // The lead, when the first argument is not a stop: its colour space, then (or before) its direction or shape.
  let leadText: string | null = null;
  if (!isStopColor(words(parts[0])[0] ?? '')) {
    let lead = (leadText = words(parts.shift()!).join(' '));
    const space = /(?:^|\s)(in \S+(?: \S+ hue)?)$/i.exec(lead) ?? /^(in \S+(?: \S+ hue)?)(?:\s|$)/i.exec(lead);
    if (space && INTERPOLATION_RE.test(space[1])) {
      g.interpolation = space[1];
      lead = lead.replace(space[1], '').trim();
    }
    if (lead && !readLead(g, lead)) return null;
  }
  const places: Array<number | null> = [];
  for (const [part, p] of parts.entries()) {
    const [color, ...at] = words(p);
    // A colour hint (a place alone) or a stop at three places is more than the editor shows.
    if (!color || !isStopColor(color) || at.length > 2) return null;
    const read = at.map((x) => place(x, kind === 'conic'));
    if (read.some((n) => n === null || n < 0 || n > 100)) return null;
    // A stop at two places is two stops of one colour.
    if (!read.length) read.push(null);
    for (let i = 0; i < read.length; i++) {
      g.stops.push({ color, at: 0, read: { at: 0, written: at[i] ?? null, part } });
      places.push(read[i]);
    }
  }
  if (g.stops.length < MIN_STOPS) return null;
  const fixed = fixUp(places);
  // A last stop the browser would place past the end (`red 120%` before it) is past what the bar shows.
  if (fixed.some((n) => n > 100)) return null;
  g.stops.forEach((s, i) => (s.at = s.read!.at = fixed[i]));
  if (leadText !== null) g.lead = { text: leadText, key: leadKey(g) };
  return g;
}

/** Read a direction, shape or centre into `g`; false for one the editor doesn't hold. */
function readLead(g: Gradient, lead: string): boolean {
  const lower = lead.toLowerCase();
  const w = lower.split(' ');
  if (g.kind === 'linear') {
    if (w.length === 1) {
      const deg = degrees(lower);
      if (deg === null) return false;
      g.angle = deg;
      return true;
    }
    if (w.length === 2 && w[0] === 'to' && w[1] in SIDES) {
      g.angle = SIDES[w[1]];
      return true;
    }
    if (CORNER_RE.test(lower)) {
      g.corner = lower;
      // As it runs in a square box, for the dial; the corner stays as written until the angle is changed.
      g.angle = cornerAngle(lower);
      return true;
    }
    return false;
  }
  const atIndex = w.indexOf('at');
  const before = atIndex < 0 ? w : w.slice(0, atIndex);
  if (atIndex >= 0) {
    const at = position(w.slice(atIndex + 1));
    if (!at || at.x < 0 || at.x > 100 || at.y < 0 || at.y > 100) return false;
    g.at = at;
  }
  if (g.kind === 'conic') {
    if (!before.length) return atIndex >= 0;
    if (before.length !== 2 || before[0] !== 'from') return false;
    const deg = degrees(before[1]);
    if (deg === null) return false;
    g.from = deg;
    return true;
  }
  // Radial: a shape and a size keyword, each at most once and in either order.
  if (before.length > 2) return false;
  let shape = false;
  let size = false;
  for (const x of before) {
    if ((x === 'circle' || x === 'ellipse') && !shape) {
      g.shape = x;
      shape = true;
    } else if (RADIAL_SIZES.some((s) => s.value === x) && !size) {
      g.size = x as RadialSize;
      size = true;
    } else return false;
  }
  return before.length > 0 || atIndex >= 0;
}

/** The angle a corner direction runs at in a square box. */
function cornerAngle(corner: string): number {
  const top = corner.includes('top');
  const right = corner.includes('right');
  return top ? (right ? 45 : 315) : right ? 135 : 225;
}

const pct = (n: number) => `${round2(n)}%`;
/** A place written as precisely as the editor holds it, so the browser draws the stop exactly where the bar shows it. */
const exact = (n: number) => `${Math.round(n * 10000) / 10000 + 0}%`;
const ANGLE_UNIT_RE = /(deg|turn|rad|grad)$/i;

/** The geometry a lead states, for telling whether an edit changed it. */
const leadKey = (g: Gradient) =>
  JSON.stringify([
    g.kind,
    g.interpolation,
    ...(g.kind === 'linear' ? [g.angle, g.corner] : g.kind === 'radial' ? [g.shape, g.size, g.at] : [g.from, g.at])
  ]);

/**
 * The gradient as CSS: its stops in order, each at its place as written while it hasn't moved, and its lead as written
 * while its geometry is unchanged, or else only what differs from the defaults.
 */
export function gradientCss(g: Gradient): string {
  const kind = `${g.repeating ? 'repeating-' : ''}${g.kind}-gradient`;
  const lead = g.lead && g.lead.key === leadKey(g) ? g.lead.text : newLead(g);
  return `${kind}(${[lead, ...stopTexts(g)].filter(Boolean).join(', ')})`;
}

function stopTexts(g: Gradient): string[] {
  const sorted = sortedStops(g.stops);
  const conic = g.kind === 'conic';
  // A place stays as written while its stop is where it was read, in a unit the kind takes (an angle only goes round a
  // conic gradient: one changed to linear or radial has its places as percentages of the line).
  const kept = (s: GradientStop) =>
    !!s.read && s.read.at === s.at && (conic || s.read.written === null || !ANGLE_UNIT_RE.test(s.read.written));
  const places = sorted.map((s) => (kept(s) ? s.read!.written : pct(s.at)));
  // The browser places a stop left without one between its neighbours, and draws one written before an earlier stop
  // at that stop's place: once a stop has moved, either can land somewhere other than the bar shows, and is then
  // spelled out where it shows. Each pass settles the stops beside the last ones settled.
  for (let pass = 0; pass <= sorted.length; pass++) {
    const drawn = fixUp(places.map((t) => (t === null ? null : place(t, conic))));
    // Within what a place written to two decimals carries; a stop drawn further off is written where the bar has it.
    const off = drawn.map((n, i) => Math.abs(n - sorted[i].at) > 0.006);
    if (!off.includes(true)) break;
    off.forEach((o, i) => o && (places[i] = exact(sorted[i].at)));
  }
  const write = (pairs: boolean) => {
    const out: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      const next = sorted[i + 1];
      // A stop read at two places is written at two places again, while its halves still sit side by side.
      const pair =
        pairs &&
        next &&
        s.read &&
        next.read?.part === s.read.part &&
        next.color === s.color &&
        places[i] !== null &&
        places[i + 1] !== null;
      if (pair) out.push(`${s.color} ${places[i]} ${places[++i]}`);
      else out.push(places[i] === null ? s.color : `${s.color} ${places[i]}`);
    }
    return out;
  };
  // A gradient left with one entry (a pair, its other stops removed) is written as two: some readers count entries.
  const out = write(true);
  return out.length >= MIN_STOPS ? out : write(false);
}

/** The space a gradient mixes its colours in, as far as the editor follows it: sRGB, linear sRGB or OKLab. */
export type MixSpace = 'srgb' | 'srgb-linear' | 'oklab';

/**
 * The space `g` mixes in: the one it names, or (naming none) sRGB for colours written the old way (hex, rgb(), hsl(),
 * names) and OKLab once any of its stops is written in a newer form, across the whole gradient, as browsers do. A space the editor doesn't follow is
 * taken as sRGB.
 */
export function mixSpace(g: Pick<Gradient, 'interpolation'>, colors: string[]): MixSpace {
  const named = /^in (\S+)/i.exec(g.interpolation ?? '')?.[1].toLowerCase();
  if (named) return named === 'oklab' || named === 'srgb-linear' ? named : 'srgb';
  return colors.some((c) => /^(oklch|oklab|lab|lch|color|hwb)\(/i.test(c.trim())) ? 'oklab' : 'srgb';
}

const linear = (v: number) => {
  const c = Math.min(255, Math.max(0, v)) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const gamma = (c: number) => {
  const v = Math.min(1, Math.max(0, c));
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
};

/** The colour a gradient paints `t` of the way from `a` to `b`: mixed in `space`, each weighed by its opacity, as browsers mix. */
export function mixStops(a: Rgba, b: Rgba, t: number, space: MixSpace): Rgba {
  const into = (c: Rgba): number[] =>
    space === 'oklab' ? rgbToOklab(c) : space === 'srgb-linear' ? [linear(c.r), linear(c.g), linear(c.b)] : [c.r, c.g, c.b];
  const alpha = a.a + (b.a - a.a) * t;
  const [x, y] = [into(a), into(b)];
  const mixed = x.map((v, i) => (alpha > 0 ? (v * a.a * (1 - t) + y[i] * b.a * t) / alpha : v + (y[i] - v) * t));
  const [r, g, bl] = space === 'oklab' ? oklabToRgb(mixed[0], mixed[1], mixed[2]) : space === 'srgb-linear' ? mixed.map(gamma) : mixed;
  return { r, g, b: bl, a: alpha };
}

function newLead(g: Gradient): string {
  const lead: string[] = [];
  if (g.kind === 'linear') {
    if (g.corner) lead.push(g.corner);
    else if (round2(g.angle) !== 180) lead.push(`${round2(g.angle)}deg`);
  } else if (g.kind === 'radial') {
    if (g.shape !== 'ellipse') lead.push(g.shape);
    if (g.size !== 'farthest-corner') lead.push(g.size);
  } else if (round2(g.from) !== 0) lead.push(`from ${round2(g.from)}deg`);
  if (g.kind !== 'linear' && (round2(g.at.x) !== 50 || round2(g.at.y) !== 50)) lead.push(`at ${pct(g.at.x)} ${pct(g.at.y)}`);
  if (g.interpolation) lead.push(g.interpolation);
  return lead.join(' ');
}

/** The stops in the order they are drawn: by place, and in the order given where two share one. */
export function sortedStops(stops: readonly GradientStop[]): GradientStop[] {
  return stops
    .map((s, i) => [s, i] as const)
    .sort((a, b) => a[0].at - b[0].at || a[1] - b[1])
    .map(([s]) => s);
}

/** A new gradient to start from when a colour is turned into one: from that colour to itself see-through. */
export function startGradient(color: string): Gradient {
  return {
    kind: 'linear',
    repeating: false,
    angle: 180,
    from: 0,
    corner: null,
    shape: 'ellipse',
    size: 'farthest-corner',
    at: { x: 50, y: 50 },
    interpolation: null,
    stops: [
      { color, at: 0 },
      { color: 'transparent', at: 100 }
    ]
  };
}

/** An angle kept within one turn, 0 up to 360. */
export const wrapAngle = (deg: number) => round2(((deg % 360) + 360) % 360);

/** The angle from a dial's centre to a point, clockwise from straight up, as CSS gradients measure it. */
export function dialAngle(dx: number, dy: number): number {
  return wrapAngle((Math.atan2(dx, -dy) * 180) / Math.PI);
}

/** The pair of stops a place falls between, for a stop added there: its neighbours on either side and how far along. */
export function between(stops: readonly GradientStop[], at: number): { before: GradientStop; after: GradientStop; t: number } {
  const sorted = sortedStops(stops);
  let before = sorted[0];
  let after = sorted[sorted.length - 1];
  for (const s of sorted) {
    if (s.at <= at) before = s;
    if (s.at >= at) {
      after = s;
      break;
    }
  }
  const span = after.at - before.at;
  return { before, after, t: span > 0 ? Math.min(1, Math.max(0, (at - before.at) / span)) : 0 };
}

/** Whether a style value is one the gradient editor saves: a background, or a background stack holding a gradient layer. */
export function paintsGradient(property: string, value: StyleValue | null | undefined): boolean {
  if (property === 'background') return typeof value === 'string' && isGradient(value);
  return property === 'backgroundImage' && isBackgroundImageValue(value) && value.layers.some((l) => l.type === 'gradient');
}
