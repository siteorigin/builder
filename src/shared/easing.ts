/**
 * The `transitionEasing` style value (#4524): one of the named easings, or a curve of the author's own written as CSS's
 * `cubic-bezier(x1, y1, x2, y2)`. The two control points' times (x1 and x2) are kept inside 0 to 1, as CSS requires; their
 * progress (y1 and y2) may run past either end, for a curve that overshoots or pulls back first.
 */

/** A curve's two control points, x1, y1, x2 and y2: the curve itself runs from (0, 0) to (1, 1). */
export type Bezier = [number, number, number, number];

export type Easing = { kind: 'keyword'; name: string } | { kind: 'curve'; points: Bezier };

/** The named easings and the curve each draws: CSS's own keywords, and two of the Builder's. */
export const EASING_KEYWORDS: Record<string, Bezier> = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
  linear: [0, 0, 1, 1],
  smooth: [0.2, 0, 0, 1],
  overshoot: [0.34, 1.56, 0.64, 1],
  // The springs' own motion is `linear()` samples (SPRINGS); these curves stand in for a browser without `linear()`.
  'spring-snappy': [0.3, 1.2, 0.5, 1],
  'spring-bouncy': [0.3, 1.8, 0.5, 1]
};

/** A damped spring settled by the end of its run: ζ (damping ratio, under 1 overshoots) and ω (rad per run). */
const SPRINGS: Record<string, { zeta: number; omega: number }> = {
  'spring-snappy': { zeta: 0.75, omega: 14 },
  'spring-bouncy': { zeta: 0.3, omega: 17 }
};
/** How many steps a spring's `linear()` is sampled at: enough to look smooth, few enough to stay small. */
const SPRING_STEPS = 40;

/** A spring's progress at time t (0 to 1): 0 at the start, exactly 1 at the end, deterministic. */
function springAt(name: string, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const { zeta, omega } = SPRINGS[name];
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
}

/** A named spring's progress sampled evenly from 0 to 1 (both ends included); null for any other easing. */
export function springSamples(name: string): number[] | null {
  if (!Object.hasOwn(SPRINGS, name)) return null;
  return Array.from({ length: SPRING_STEPS + 1 }, (_, i) => easingNumber(springAt(name, i / SPRING_STEPS)));
}

/** How far a control point's progress may run past either end: well beyond any curve worth drawing. */
export const EASING_Y_LIMIT = 5;
const MAX_TEXT = 120;
const EXAMPLE =
  'ease, ease-in, ease-out, ease-in-out, linear, smooth, overshoot, spring-snappy, spring-bouncy, or a curve such as cubic-bezier(0.25, 0.1, 0.25, 1)';
const NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;

/** A number as the canonical text writes it: at most three decimals, no trailing zeros, no negative zero. */
export const easingNumber = (n: number): number => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};
const clampTime = (n: number) => Math.min(1, Math.max(0, n));

/** The vertical range a curve is drawn in: 0 to 1, widened to take in control points past either end. */
export function easingRange(points: Bezier, margin = 0.1): { low: number; high: number } {
  return { low: Math.min(0, points[1], points[3]) - margin, high: Math.max(1, points[1], points[3]) + margin };
}

/** The CSS for a curve, its times kept inside 0 to 1 and every number rounded as the editor writes it. */
export function bezierCss(points: Bezier): string {
  const [x1, y1, x2, y2] = points;
  return `cubic-bezier(${[clampTime(x1), y1, clampTime(x2), y2].map(easingNumber).join(', ')})`;
}

/**
 * An easing read from a style value, or why it cannot be. A curve's times must be 0 to 1, as CSS requires; with `clamp`,
 * as an edit is made, times outside are brought inside instead.
 */
export function parseEasing(value: unknown, clamp = false): Easing | string {
  if (typeof value !== 'string') return `Easing must be text: ${EXAMPLE}.`;
  const s = value.trim().toLowerCase();
  if (Object.hasOwn(EASING_KEYWORDS, s)) return { kind: 'keyword', name: s };
  if (s.length > MAX_TEXT) return `Easing is too long. Use ${EXAMPLE}.`;
  const m = /^cubic-bezier\s*\(([\s\S]*)\)$/.exec(s);
  if (!m) return `"${value.trim()}" is not an easing. Use ${EXAMPLE}.`;
  const parts = m[1].split(',').map((p) => p.trim());
  if (parts.length !== 4 || parts.some((p) => !NUMBER.test(p)))
    return 'A cubic-bezier() easing takes four numbers separated by commas, such as cubic-bezier(0.25, 0.1, 0.25, 1).';
  const [x1, y1, x2, y2] = parts.map(Number);
  if (Math.abs(y1) > EASING_Y_LIMIT || Math.abs(y2) > EASING_Y_LIMIT)
    return `A cubic-bezier() easing's second and fourth numbers must be between -${EASING_Y_LIMIT} and ${EASING_Y_LIMIT}.`;
  if (!clamp && (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1)) return "A cubic-bezier() easing's first and third numbers are times, from 0 to 1.";
  return { kind: 'curve', points: [clampTime(x1), y1, clampTime(x2), y2] };
}

/** Why a style value is not an easing, or null when it is one. */
export function easingError(value: unknown): string | null {
  const e = parseEasing(value);
  return typeof e === 'string' ? e : null;
}

/**
 * An easing as it is stored: a named easing by its name, a curve as rounded `cubic-bezier()` with its times brought
 * inside 0 to 1; null when it is not one.
 */
export function canonicalEasing(value: unknown): string | null {
  const e = parseEasing(value, true);
  if (typeof e === 'string') return null;
  return e.kind === 'keyword' ? e.name : bezierCss(e.points);
}

/** The curve an easing draws, a named one's included, or null for a value that is not an easing. */
export function easingCurve(value: unknown): Bezier | null {
  const e = parseEasing(value);
  if (typeof e === 'string') return null;
  return e.kind === 'keyword' ? EASING_KEYWORDS[e.name] : e.points;
}

/** The samples a spring easing draws, or null for any other easing. */
export function easingSamples(value: unknown): number[] | null {
  const e = parseEasing(value);
  return typeof e === 'string' || e.kind !== 'keyword' ? null : springSamples(e.name);
}

/**
 * CSS's own timing function for an easing: its keyword, or the curve the Builder's names stand for, or for a spring its
 * `linear()` samples; null when unreadable.
 */
export function easingCss(value: unknown): string | null {
  const e = parseEasing(value);
  if (typeof e === 'string') return null;
  if (e.kind === 'curve') return bezierCss(e.points);
  const samples = springSamples(e.name);
  if (samples) return `linear(${samples.join(', ')})`;
  return e.name === 'smooth' || e.name === 'overshoot' ? bezierCss(EASING_KEYWORDS[e.name]) : e.name;
}

/** The `cubic-bezier()` a spring is written as first, for a browser without `linear()`; null for any other easing. */
export function easingFallbackCss(value: unknown): string | null {
  const e = parseEasing(value);
  return typeof e === 'string' || e.kind !== 'keyword' || !springSamples(e.name) ? null : bezierCss(EASING_KEYWORDS[e.name]);
}

export interface EasingPreset {
  /** What is stored: a named easing, or a curve's canonical CSS. */
  value: string;
  label: string;
}

/**
 * The editor's presets, by family: CSS's default, and the common curves that ease in (start slow), ease out (end slow) or
 * both. Each family's gentlest is CSS's own keyword; the rest are the standard curves of each strength, stored as CSS.
 */
export const EASING_PRESET_GROUPS: Array<{ id: string; label: string; presets: EasingPreset[] }> = [
  {
    id: 'default',
    label: 'Default',
    presets: [
      { value: 'ease', label: 'Ease' },
      { value: 'linear', label: 'Linear' },
      { value: 'smooth', label: 'Smooth' }
    ]
  },
  {
    id: 'in',
    label: 'Ease in',
    presets: [
      { value: 'ease-in', label: 'Ease in' },
      { value: 'cubic-bezier(0.32, 0, 0.67, 0)', label: 'Cubic in' },
      { value: 'cubic-bezier(0.5, 0, 0.75, 0)', label: 'Quart in' },
      { value: 'cubic-bezier(0.7, 0, 0.84, 0)', label: 'Expo in' },
      { value: 'cubic-bezier(0.36, 0, 0.66, -0.56)', label: 'Back in' }
    ]
  },
  {
    id: 'out',
    label: 'Ease out',
    presets: [
      { value: 'ease-out', label: 'Ease out' },
      { value: 'cubic-bezier(0.33, 1, 0.68, 1)', label: 'Cubic out' },
      { value: 'cubic-bezier(0.25, 1, 0.5, 1)', label: 'Quart out' },
      { value: 'cubic-bezier(0.16, 1, 0.3, 1)', label: 'Expo out' },
      { value: 'overshoot', label: 'Overshoot' }
    ]
  },
  {
    id: 'spring',
    label: 'Spring',
    presets: [
      { value: 'spring-snappy', label: 'Snappy spring' },
      { value: 'spring-bouncy', label: 'Bouncy spring' }
    ]
  },
  {
    id: 'in-out',
    label: 'Ease in and out',
    presets: [
      { value: 'ease-in-out', label: 'Ease in and out' },
      { value: 'cubic-bezier(0.65, 0, 0.35, 1)', label: 'Cubic in and out' },
      { value: 'cubic-bezier(0.76, 0, 0.24, 1)', label: 'Quart in and out' },
      { value: 'cubic-bezier(0.87, 0, 0.13, 1)', label: 'Expo in and out' },
      { value: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)', label: 'Back in and out' }
    ]
  }
];

export const EASING_PRESETS: EasingPreset[] = EASING_PRESET_GROUPS.flatMap((g) => g.presets);

/** The preset an easing is, or undefined for a curve of the author's own. Compared as stored, so a typed spelling matches. */
export function easingPreset(value: unknown): EasingPreset | undefined {
  const css = canonicalEasing(value);
  return css === null ? undefined : EASING_PRESETS.find((p) => p.value === css);
}

/** An easing in words: a preset's name, or the curve's own CSS (the text itself when it is not an easing). */
export function describeEasing(value: unknown): string {
  return easingPreset(value)?.label ?? canonicalEasing(value) ?? String(value);
}
