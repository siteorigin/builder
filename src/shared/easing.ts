/**
 * The `transitionEasing` style value (#4524): one of the named easings, a curve of the author's own written as CSS's
 * `cubic-bezier(x1, y1, x2, y2)`, or a spring of the author's own written `spring(damping, frequency)` (#5374). The two
 * control points' times (x1 and x2) are kept inside 0 to 1, as CSS requires; their progress (y1 and y2) may run past
 * either end, for a curve that overshoots or pulls back first. A spring is written as CSS `linear()` samples after a
 * `cubic-bezier()` that stands in for it, so the exported site needs no script to move it.
 */

/** A curve's two control points, x1, y1, x2 and y2: the curve itself runs from (0, 0) to (1, 1). */
export type Bezier = [number, number, number, number];

/** A damped spring: ζ, its damping ratio (under 1 overshoots, 1 is critical, over 1 creeps in), and ω, rad per run. */
export interface Spring {
  zeta: number;
  omega: number;
}

export type Easing = { kind: 'keyword'; name: string } | { kind: 'curve'; points: Bezier } | { kind: 'spring'; spring: Spring };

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

/** The named springs, each settled by the end of its run. */
const SPRINGS: Record<string, Spring> = {
  'spring-snappy': { zeta: 0.75, omega: 14 },
  'spring-bouncy': { zeta: 0.3, omega: 17 }
};
/** How many steps a named spring's `linear()` is sampled at: enough to look smooth, few enough to stay small. */
const SPRING_STEPS = 40;
/**
 * The most steps a spring of the author's own is sampled at: a fast one gets 2.5 per rad, so a straight line between two
 * samples is never more than about 2% off its swing, and a list of them stays a size Custom CSS takes.
 */
const MAX_SPRING_STEPS = 100;

/**
 * The range a spring of the author's own may take: damping from lightly bouncing to well past critical, and frequency in
 * rad per run from the slowest that can settle in a run to one fast enough to snap into place.
 */
export const SPRING_LIMITS = { zeta: { min: 0.1, max: 2 }, omega: { min: 4, max: 40 } } as const;
/**
 * How far from rest a spring may still be in the last stretch of its run, or swing past it afterwards. A spring further
 * out would visibly jump to rest as the run ends. Both named springs settle inside it.
 */
export const SPRING_SETTLE = 0.01;
/** Where in its run a spring must have settled by, and from where what is left is eased away to finish at rest. */
const SETTLE_FROM = 0.95;
/** Below this, ω·√|1 − ζ²| over a run is taken as critical damping, where the general solution divides by zero. */
const NEAR_CRITICAL = 1e-6;

/** A spring's damped frequency, ω·√|1 − ζ²|, and whether it swings (under critical damping). */
function damped({ zeta, omega }: Spring): { w: number; swings: boolean } {
  const k = zeta * zeta - 1;
  const w = omega * Math.sqrt(Math.abs(k));
  return { w, swings: k < 0 && w >= NEAR_CRITICAL };
}

/**
 * A spring's progress at time t, in runs, released from rest at 0 toward 1: the closed-form step response, under, at
 * and over critical damping. Not clamped: past the end of the run it carries on.
 */
function springPosition(spring: Spring, t: number): number {
  if (t <= 0) return 0;
  const a = spring.zeta * spring.omega;
  const { w, swings } = damped(spring);
  const decay = Math.exp(-a * t);
  // Near critical damping cos and sin(wt)/w tend to 1 and t; the error there is far below the samples' rounding.
  if (w < NEAR_CRITICAL) return 1 - decay * (1 + a * t);
  if (swings) return 1 - decay * (Math.cos(w * t) + (a / w) * Math.sin(w * t));
  // Over critical damping, e^(−at)·cosh and sinh written as their two decaying parts, which never overflow.
  const slow = Math.exp(-(a - w) * t);
  const fast = Math.exp(-(a + w) * t);
  return 1 - (slow + fast) / 2 - (a / (2 * w)) * (slow - fast);
}

/**
 * How far a spring is from rest at any time from `from` (in runs) on, exactly. Under critical damping it swings, and its
 * turning points are at nπ/w, each |1 − x| = e^(−ζω·nπ/w), shrinking; between them it moves one way, so from `from` on the
 * furthest out is `from` itself or the first turning point after it. At or over critical damping it only creeps toward
 * rest, so `from` is furthest.
 */
export function springResidual(spring: Spring, from = SETTLE_FROM): number {
  const at = Math.abs(1 - springPosition(spring, from));
  const { w, swings } = damped(spring);
  if (!swings) return at;
  const turn = (Math.max(1, Math.ceil((w * from) / Math.PI)) * Math.PI) / w;
  return Math.max(at, Math.exp(-spring.zeta * spring.omega * turn));
}

/** Why a spring cannot be used (out of range, or still moving as its run ends), or null when it can. */
export function springError(spring: Spring): string | null {
  const { zeta, omega } = spring;
  const { zeta: z, omega: o } = SPRING_LIMITS;
  if (!(zeta >= z.min && zeta <= z.max && omega >= o.min && omega <= o.max))
    return `A spring() easing's damping must be from ${z.min} to ${z.max}, and its frequency from ${o.min} to ${o.max}.`;
  if (springResidual(spring) > SPRING_SETTLE)
    return `${springText(spring)} is still moving as its run ends, so it would jump to rest. ${
      // Over critical damping, more damping only slows it further.
      zeta > 1 ? 'Lower its damping toward 1, or raise its frequency.' : 'Raise its damping or its frequency.'
    }`;
  return null;
}

/** How many steps a spring is sampled at: a named one's fixed count, more for a fast one of the author's own. */
const stepsFor = (spring: Spring, named: boolean) =>
  named ? SPRING_STEPS : Math.min(MAX_SPRING_STEPS, Math.max(SPRING_STEPS, Math.ceil(2.5 * spring.omega)));

/**
 * A spring's progress sampled evenly from 0 to 1, both ends included, rounded as the editor writes numbers. One that
 * settles has its distance from rest faded out over the last stretch, so it comes to rest exactly at 1, still, with no
 * jump; one that does not (a draft being tuned) is drawn as it is, ending wherever it has got to.
 */
export function sampleSpring(spring: Spring, steps = stepsFor(spring, false)): number[] {
  const settles = springError(spring) === null;
  return Array.from({ length: steps + 1 }, (_, i) => {
    if (i === 0) return 0;
    if (i === steps && settles) return 1;
    const t = i / steps;
    const u = settles ? Math.min(1, Math.max(0, (t - SETTLE_FROM) / (1 - SETTLE_FROM))) : 0;
    return easingNumber(1 + (springPosition(spring, t) - 1) * (1 - u * u * (3 - 2 * u)));
  });
}

/** A named spring's progress sampled evenly from 0 to 1 (both ends included); null for any other easing. */
export function springSamples(name: string): number[] | null {
  return Object.hasOwn(SPRINGS, name) ? sampleSpring(SPRINGS[name], stepsFor(SPRINGS[name], true)) : null;
}

/** A spring as the canonical text writes it, its numbers rounded as the editor writes them. */
export function springText(spring: Spring): string {
  return `spring(${easingNumber(spring.zeta)}, ${easingNumber(spring.omega)})`;
}

/** The value halfway between `low` and `high` where `below` turns false, by halving a fixed number of times. */
function halve(low: number, high: number, below: (v: number) => boolean): number {
  for (let i = 0; i < 48; i++) {
    const mid = (low + high) / 2;
    if (below(mid)) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/**
 * The `cubic-bezier(x, y1, x, 1)` that stands in for a spring where `linear()` is not supported, found by halving, so it is
 * deterministic: y1 makes it overshoot as far as the spring's samples do (not at all for one at or over critical
 * damping), and x makes it reach halfway when the spring first does, so a fast spring's stand-in is fast too.
 */
function springFallback(spring: Spring): Bezier {
  const overshoot = Math.max(1, ...sampleSpring(spring)) - 1;
  // With y2 1, a y1 above 1 peaks at s = y1 / (3·y1 − 2), the higher the higher y1 is; up to there it only rises.
  const top = (y1: number) => (y1 <= 1 ? 1 : y1 / (3 * y1 - 2));
  const progress = (y1: number, s: number) => 3 * s * (1 - s) ** 2 * y1 + 3 * s * s * (1 - s) + s ** 3;
  const y1 = overshoot > 0 ? halve(1, EASING_Y_LIMIT, (y) => progress(y, top(y)) < 1 + overshoot) : 1;
  // When the spring first reaches halfway: the first of a fine grid past it, then halved down to it.
  let past = 1;
  for (let i = 1; i <= 400; i++)
    if (springPosition(spring, i / 400) >= 0.5) {
      past = i / 400;
      break;
    }
  const half = halve(past - 1 / 400, past, (t) => springPosition(spring, t) < 0.5);
  // Where along the curve it reaches halfway, and the x that puts that point at the spring's own time.
  const s = halve(0, top(y1), (v) => progress(y1, v) < 0.5);
  const x = Math.min(1, Math.max(0, (half - s ** 3) / (3 * s * (1 - s))));
  return [easingNumber(x), easingNumber(y1), easingNumber(x), 1];
}

/** The spring an easing moves with: a spring of the author's own, or a named one's own; null for any other easing. */
export function easingSpring(value: unknown): Spring | null {
  const e = parseEasing(value);
  if (typeof e === 'string') return null;
  if (e.kind === 'spring') return e.spring;
  return e.kind === 'keyword' && Object.hasOwn(SPRINGS, e.name) ? { ...SPRINGS[e.name] } : null;
}

/** How far a control point's progress may run past either end: well beyond any curve worth drawing. */
export const EASING_Y_LIMIT = 5;
const MAX_TEXT = 120;
const EXAMPLE =
  'ease, ease-in, ease-out, ease-in-out, linear, smooth, overshoot, spring-snappy, spring-bouncy, a curve such as cubic-bezier(0.25, 0.1, 0.25, 1), or a spring such as spring(0.5, 12)';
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
 * as an edit is made, times outside are brought inside instead. A spring's numbers are rounded as they are stored before
 * they are checked, so what is stored is what passed; one out of range or still moving at the end is refused either way.
 */
export function parseEasing(value: unknown, clamp = false): Easing | string {
  if (typeof value !== 'string') return `Easing must be text: ${EXAMPLE}.`;
  const s = value.trim().toLowerCase();
  if (Object.hasOwn(EASING_KEYWORDS, s)) return { kind: 'keyword', name: s };
  if (s.length > MAX_TEXT) return `Easing is too long. Use ${EXAMPLE}.`;
  const sp = /^spring\s*\(([\s\S]*)\)$/.exec(s);
  if (sp) {
    const parts = sp[1].split(',').map((p) => p.trim());
    if (parts.length !== 2 || parts.some((p) => !NUMBER.test(p)))
      return 'A spring() easing takes two numbers separated by a comma, its damping and its frequency, such as spring(0.5, 12).';
    const spring = { zeta: easingNumber(Number(parts[0])), omega: easingNumber(Number(parts[1])) };
    return springError(spring) ?? { kind: 'spring', spring };
  }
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
 * inside 0 to 1, a spring as rounded `spring()`; null when it is not one.
 */
export function canonicalEasing(value: unknown): string | null {
  const e = parseEasing(value, true);
  if (typeof e === 'string') return null;
  return e.kind === 'keyword' ? e.name : e.kind === 'spring' ? springText(e.spring) : bezierCss(e.points);
}

/**
 * The curve an easing draws, a named one's included, or null for a value that is not an easing. For a spring it is the
 * `cubic-bezier()` standing in for it.
 */
export function easingCurve(value: unknown): Bezier | null {
  const e = parseEasing(value);
  if (typeof e === 'string') return null;
  return e.kind === 'keyword' ? EASING_KEYWORDS[e.name] : e.kind === 'spring' ? springFallback(e.spring) : e.points;
}

/** The samples a spring easing draws, named or the author's own, or null for any other easing. */
export function easingSamples(value: unknown): number[] | null {
  const e = parseEasing(value);
  if (typeof e === 'string' || e.kind === 'curve') return null;
  return e.kind === 'spring' ? sampleSpring(e.spring) : springSamples(e.name);
}

/**
 * CSS's own timing function for an easing: its keyword, or the curve the Builder's names stand for, or for a spring its
 * `linear()` samples; null when unreadable.
 */
export function easingCss(value: unknown): string | null {
  const e = parseEasing(value);
  if (typeof e === 'string') return null;
  if (e.kind === 'curve') return bezierCss(e.points);
  const samples = e.kind === 'spring' ? sampleSpring(e.spring) : springSamples(e.name);
  if (samples) return `linear(${samples.join(', ')})`;
  if (e.kind === 'spring') return null;
  return e.name === 'smooth' || e.name === 'overshoot' ? bezierCss(EASING_KEYWORDS[e.name]) : e.name;
}

/** The `cubic-bezier()` a spring is written as first, for a browser without `linear()`; null for any other easing. */
export function easingFallbackCss(value: unknown): string | null {
  const e = parseEasing(value);
  if (typeof e === 'string' || e.kind === 'curve') return null;
  if (e.kind === 'spring') return bezierCss(springFallback(e.spring));
  return Object.hasOwn(SPRINGS, e.name) ? bezierCss(EASING_KEYWORDS[e.name]) : null;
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
