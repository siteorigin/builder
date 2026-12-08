/**
 * The `clipPath` style value (#4523): a CSS `clip-path` basic shape, stored as the CSS text itself and read by a narrow
 * grammar the Inspector's shape editor can draw and drag. Every position and size is a percentage of the element's own
 * box, so a shape keeps its look as the element changes size. `none` turns off a shape showing through from another
 * size or state.
 */

export type ClipShape =
  | { kind: 'none' }
  /** Distances in from each edge, and the corners' radii (top left, top right, bottom right, bottom left), all 0 when square. */
  | { kind: 'inset'; top: number; right: number; bottom: number; left: number; round: [number, number, number, number] }
  /** A radius of `closest-side` is the largest circle that fits around the center. */
  | { kind: 'circle'; r: number | 'closest-side'; x: number; y: number }
  | { kind: 'ellipse'; rx: number; ry: number; x: number; y: number }
  | { kind: 'polygon'; points: Array<[number, number]> };

export type ClipShapeKind = ClipShape['kind'];

export const CLIP_SHAPE_NAMES: Record<ClipShapeKind, string> = {
  none: 'None',
  inset: 'Inset',
  circle: 'Circle',
  ellipse: 'Ellipse',
  polygon: 'Polygon'
};

export const MIN_POLYGON_POINTS = 3;
export const MAX_POLYGON_POINTS = 24;
/** A corner can be rounded as far as half the side, which draws a semicircle (or half an ellipse). */
export const MAX_ROUND = 50;
/** The longest value read: 24 points written out at length, with room to spare. */
const MAX_TEXT = 600;

const EXAMPLE =
  'none, inset(10% 10% 10% 10% round 8%), circle(50% at 50% 50%), ellipse(50% 40% at 50% 50%) or polygon(50% 0%, 100% 100%, 0% 100%)';
/** At most two decimals, as the editor writes them. */
const PERCENT = /^(\d+(?:\.\d{1,2})?|\.\d{1,2})%$/;

/** A percentage from 0 to `max` (a bare 0 reads as 0%), or null. */
function percent(text: string, max = 100): number | null {
  if (text === '0') return 0;
  const m = PERCENT.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= max ? n : null;
}

/** A number as the canonical text writes it: at most two decimals, no trailing zeros, no negative zero. */
export const clipNumber = (n: number): number => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};
const pct = (n: number) => `${clipNumber(n)}%`;

/**
 * A `clip-path` value read into its shape, or why it cannot be. Takes CSS's own shorthands (one to four inset distances
 * and radii, a circle or ellipse with no center) and reads them into the full shape.
 */
export function parseClipPath(value: unknown): ClipShape | string {
  if (typeof value !== 'string') return `Clip shape must be text: ${EXAMPLE}.`;
  const s = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (s === 'none') return { kind: 'none' };
  if (s.length > MAX_TEXT) return `Clip shape is too long: a polygon takes at most ${MAX_POLYGON_POINTS} points.`;
  const m = /^(inset|circle|ellipse|polygon) ?\((.*)\)$/.exec(s);
  if (!m || m[2].includes('(') || m[2].includes(')'))
    return `"${shorten(value.trim())}" is not a clip shape. Use ${EXAMPLE}, every size and position a percentage of the element.`;
  const [, fn, body] = m;
  const args = body.trim();
  const units =
    'Every size and position in a clip shape is a percentage from 0% to 100% of the element, with at most two decimals, such as 25%.';
  switch (fn) {
    case 'inset': {
      const [sides, radii, extra] = args.split(/ ?\bround\b ?/);
      if (extra !== undefined) return 'An inset clip shape takes "round" once, before its corner radii.';
      const d = splitWords(sides);
      if (d.length < 1 || d.length > 4) return 'An inset clip shape takes one to four distances in from the edges, such as inset(10% 5%).';
      const ns = d.map((t) => percent(t));
      if (ns.some((n) => n === null)) return units;
      const [top, right = top, bottom = top, left = right] = ns as number[];
      if (top + bottom >= 100 || left + right >= 100)
        return 'An inset clip shape must leave something showing: its top and bottom distances, and its left and right, add up to less than 100%.';
      let round: [number, number, number, number] = [0, 0, 0, 0];
      if (radii !== undefined) {
        const r = splitWords(radii);
        if (r.length < 1 || r.length > 4 || radii.includes('/'))
          return 'An inset clip shape rounds its corners with one to four radii after "round", such as round 8% or round 50% 50% 0% 0%.';
        const rs = r.map((t) => percent(t, MAX_ROUND));
        if (rs.some((n) => n === null))
          return `A clip shape's corner radius is a percentage from 0% to ${MAX_ROUND}% of the element, such as 8%.`;
        const [a, b = a, c = a, e = b] = rs as number[];
        round = [a, b, c, e];
      }
      return { kind: 'inset', top, right, bottom, left, round };
    }
    case 'circle':
    case 'ellipse': {
      const [size, at, extra] = args.split(/ ?\bat\b ?/);
      if (extra !== undefined) return `A ${fn} clip shape takes "at" once, before its center.`;
      const center = at === undefined ? [50, 50] : splitWords(at).map((t) => percent(t));
      if (center.length !== 2 || center.some((n) => n === null))
        return `A ${fn} clip shape's center is two percentages across and down, such as at 50% 50%.`;
      const [x, y] = center as number[];
      const radii = splitWords(size);
      if (fn === 'circle') {
        if (radii.length === 0 || (radii.length === 1 && radii[0] === 'closest-side'))
          // On an edge, the circle that fits has no size at all, and nothing would show.
          return x === 0 || x === 100 || y === 0 || y === 100
            ? 'A circle clip shape that fits its box (closest-side) needs its center inside the box, not on an edge. Give it a radius, such as circle(40% at 50% 0%).'
            : { kind: 'circle', r: 'closest-side', x, y };
        const r = radii.length === 1 ? percent(radii[0]) : null;
        if (r === null || r === 0)
          return 'A circle clip shape takes one radius, a percentage above 0% such as 50%, or closest-side for the largest circle that fits.';
        return { kind: 'circle', r, x, y };
      }
      // With no radii CSS fits the ellipse to the nearest sides, which is half the box only around its middle.
      if (radii.length === 0 && (x !== 50 || y !== 50))
        return 'An ellipse clip shape away from the middle takes its two radii, across and down, such as ellipse(30% 20% at 20% 30%).';
      const rs = radii.length === 0 ? [50, 50] : radii.length === 2 ? radii.map((t) => percent(t)) : [];
      if (rs.length !== 2 || rs.some((n) => n === null || n === 0))
        return 'An ellipse clip shape takes two radii, across and down, each a percentage above 0% such as ellipse(50% 35% at 50% 50%).';
      return { kind: 'ellipse', rx: rs[0]!, ry: rs[1]!, x, y };
    }
    default: {
      const pairs = args.split(',').map((p) => splitWords(p));
      if (pairs.length < MIN_POLYGON_POINTS || pairs.length > MAX_POLYGON_POINTS)
        return `A polygon clip shape takes ${MIN_POLYGON_POINTS} to ${MAX_POLYGON_POINTS} points, each across and down, separated by commas.`;
      const points: Array<[number, number]> = [];
      for (const p of pairs) {
        const xy = p.map((t) => percent(t));
        if (xy.length !== 2) return 'Each polygon point is two percentages, across and down, such as 50% 0%.';
        if (xy.some((n) => n === null)) return units;
        points.push([xy[0]!, xy[1]!]);
      }
      return { kind: 'polygon', points };
    }
  }
}

const splitWords = (s: string) => s.trim().split(' ').filter(Boolean);
const shorten = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

/** Why a value is not a clip shape the builder writes, or null when it is. */
export function clipPathError(value: unknown): string | null {
  const shape = parseClipPath(value);
  return typeof shape === 'string' ? shape : null;
}

/** A shape as its canonical CSS text: every distance, radius and center written out, as the editor draws it. */
export function clipPathCss(shape: ClipShape): string {
  switch (shape.kind) {
    case 'none':
      return 'none';
    case 'inset': {
      const sides = [shape.top, shape.right, shape.bottom, shape.left].map(pct).join(' ');
      const r = shape.round.map(clipNumber);
      if (r.every((n) => n === 0)) return `inset(${sides})`;
      return `inset(${sides} round ${r.every((n) => n === r[0]) ? pct(r[0]) : r.map(pct).join(' ')})`;
    }
    case 'circle':
      return `circle(${shape.r === 'closest-side' ? 'closest-side' : pct(shape.r)} at ${pct(shape.x)} ${pct(shape.y)})`;
    case 'ellipse':
      return `ellipse(${pct(shape.rx)} ${pct(shape.ry)} at ${pct(shape.x)} ${pct(shape.y)})`;
    case 'polygon':
      return `polygon(${shape.points.map(([x, y]) => `${pct(x)} ${pct(y)}`).join(', ')})`;
  }
}

/** A clip shape as it is stored, or null when the text is no clip shape. */
export function canonicalClipPath(value: unknown): string | null {
  const shape = parseClipPath(value);
  return typeof shape === 'string' ? null : clipPathCss(shape);
}

/** The shapes the editor offers to start from, each a canonical value. */
export const CLIP_PRESETS: ReadonlyArray<{ id: string; label: string; value: string }> = [
  { id: 'circle', label: 'Circle', value: 'circle(closest-side at 50% 50%)' },
  { id: 'ellipse', label: 'Ellipse', value: 'ellipse(50% 50% at 50% 50%)' },
  { id: 'rounded', label: 'Rounded inset', value: 'inset(5% 5% 5% 5% round 10%)' },
  { id: 'arch', label: 'Arch', value: 'inset(0% 0% 0% 0% round 50% 50% 0% 0%)' },
  { id: 'diagonal', label: 'Diagonal', value: 'polygon(0% 0%, 100% 0%, 100% 85%, 0% 100%)' },
  { id: 'triangle', label: 'Triangle', value: 'polygon(50% 0%, 100% 100%, 0% 100%)' },
  { id: 'diamond', label: 'Diamond', value: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)' },
  { id: 'hexagon', label: 'Hexagon', value: 'polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)' }
];

/** A shape of a kind, starting where it can be seen: what choosing that kind in the editor writes. */
export function startingClipShape(kind: ClipShapeKind): ClipShape {
  switch (kind) {
    case 'none':
      return { kind };
    case 'inset':
      return { kind, top: 10, right: 10, bottom: 10, left: 10, round: [0, 0, 0, 0] };
    case 'circle':
      return { kind, r: 'closest-side', x: 50, y: 50 };
    case 'ellipse':
      return { kind, rx: 50, ry: 40, x: 50, y: 50 };
    case 'polygon':
      return {
        kind,
        points: [
          [50, 0],
          [100, 100],
          [0, 100]
        ]
      };
  }
}

/** The preset a stored value is, if any. */
export function clipPreset(value: unknown): (typeof CLIP_PRESETS)[number] | undefined {
  const css = canonicalClipPath(value);
  return css === null ? undefined : CLIP_PRESETS.find((p) => p.value === css);
}

/** A stored value in words for the panel: its shape's name, and the preset it is when it is one ("Inset, Arch"). */
export function describeClipPath(value: unknown): string {
  const shape = parseClipPath(value);
  if (typeof shape === 'string') return 'Unreadable shape';
  const preset = clipPreset(value);
  const name = CLIP_SHAPE_NAMES[shape.kind];
  return preset && preset.label !== name ? `${name}, ${preset.label}` : name;
}
