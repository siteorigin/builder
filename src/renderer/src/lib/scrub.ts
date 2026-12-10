/**
 * Dragging a numeric style field (or its row's name) sideways to change it (#5204): where a drag starts from, how far
 * each pixel moves it, and the value it reaches, kept inside the property's bounds and the project's own check. Plain
 * functions, tested without a renderer; lib/use-scrub runs the gesture.
 */
import type { StyleValue } from '@shared/types';
import { validateStyleValue, type StylePropDef } from '@shared/styles';
import type { AxisGrammar } from '@shared/transforms';
import { readStyleNumber } from './style-source';
import { SLIDER, readAxis, sliderReading } from './transform-fields';

/** How far the pointer moves, in CSS pixels, before a press becomes a drag rather than a click. */
export const SCRUB_THRESHOLD = 3;
/** How far the pointer moves, in CSS pixels, for one step. */
export const SCRUB_PX = 2;

/** A drag's start: the value it starts at, the unit it keeps, one step, and what it may reach. */
export interface ScrubSpec {
  seed: number;
  /** Written after the number ('px', 'rem', '%'); empty for a bare number. */
  unit: string;
  step: number;
  min?: number;
  max?: number;
  /** Whole numbers only (an order, a count of columns): Alt never makes the steps finer. */
  integer?: boolean;
  /** Whether the property takes this text, as the project checks it. */
  takes?: (text: string) => boolean;
}

/** The modifier keys held: Shift moves ten steps at a time, Alt (Option) a tenth of one where decimals are allowed. */
export function scrubFactor(spec: Pick<ScrubSpec, 'integer'>, keys: { shiftKey: boolean; altKey: boolean }): number {
  if (keys.shiftKey) return 10;
  if (keys.altKey && !spec.integer) return 0.1;
  return 1;
}

const decimalsOf = (n: number) => {
  const s = String(n);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
};

const round = (n: number, decimals: number) => {
  const f = 10 ** Math.min(decimals, 6);
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

/** The text a value is written as: the number, then its unit. */
export const scrubText = (spec: ScrubSpec, n: number) => `${n}${spec.unit}`;

/**
 * The value a drag reaches once the pointer has moved it to `raw`, at the precision of the step it is moving by
 * (`factor`), inside the bounds; null when the property refuses it there, so the drag stays at the last it took. A drag
 * that crosses zero into values the property refuses (a negative padding) stops at zero.
 */
export function scrubValue(spec: ScrubSpec, raw: number, factor: number, last: number): number | null {
  let n = raw;
  if (spec.min !== undefined) n = Math.max(spec.min, n);
  if (spec.max !== undefined) n = Math.min(spec.max, n);
  n = spec.integer ? Math.round(n) : round(n, decimalsOf(spec.step * Math.min(factor, 1)));
  if (spec.min !== undefined) n = Math.max(spec.min, n);
  if (spec.max !== undefined) n = Math.min(spec.max, n);
  if (!spec.takes || spec.takes(scrubText(spec, n))) return n;
  if (Math.sign(n) !== Math.sign(last) && spec.takes(scrubText(spec, 0))) return 0;
  return null;
}

/** One step of a length by its unit: a pixel or a percent, a tenth of a rem or an em, a twentieth of a bare number. */
function unitStep(unit: string): number {
  switch (unit) {
    case 'rem':
    case 'em':
      return 0.1;
    case 'ch':
    case 'ex':
    case 'lh':
      return 0.5;
    case '':
      return 0.05;
    default:
      return 1;
  }
}

const LITERAL = /^(-?(?:\d+(?:\.\d*)?|\.\d+))([a-z%]*)$/i;

/**
 * Where a length field's drag starts: its own text, else the value showing through. Only one plain number, with or
 * without a unit, can be dragged: math, a site style or several values are only ever typed. With `autoAtZero`, `auto`
 * (a Position side freed from an offset) starts at 0px, as its arrow keys do. A bare number other than zero is only taken where the
 * property takes it (a line height); a bare zero is dragged in pixels.
 */
export function lengthScrub(
  def: Pick<StylePropDef, 'id'>,
  own: StyleValue | undefined,
  under: StyleValue | undefined,
  { autoAtZero = false }: { autoAtZero?: boolean } = {}
): ScrubSpec | null {
  const from = own !== undefined ? own : under;
  if (typeof from !== 'string' && typeof from !== 'number') return null;
  const text = String(from).trim();
  const read = LITERAL.exec(autoAtZero && text === 'auto' ? '0' : text);
  if (!read) return null;
  const seed = Number(read[1]);
  if (!Number.isFinite(seed)) return null;
  const takes = (t: string) => validateStyleValue(def.id, t) === null;
  let unit = read[2].toLowerCase();
  // A bare number the property takes only as zero (a padding of 0) is dragged in pixels.
  if (!unit && !takes(`${seed || 1}`)) {
    if (seed !== 0) return null;
    unit = 'px';
  }
  if (!takes(`${seed}${unit}`)) return null;
  return { seed, unit, step: unitStep(unit), takes };
}

/** What CSS starts a number at, where that is a number: a field with nothing set or showing through is dragged from it. */
const CSS_START: Readonly<Record<string, number>> = { opacity: 1, scale: 1, rotate: 0, flexGrow: 0, flexShrink: 1, order: 0 };

/**
 * Where a number field's drag starts: its own value, else the one showing through, else what CSS starts it at; null
 * when that is not a number (a z-index of auto). Its bounds and step are the property's own. A count of columns is whole.
 */
export function numberScrub(
  def: Pick<StylePropDef, 'id' | 'min' | 'max' | 'step' | 'integer' | 'unit' | 'group'>,
  own: StyleValue | undefined,
  under: StyleValue | undefined
): ScrubSpec | null {
  const from = own !== undefined ? own : under !== undefined ? under : Object.hasOwn(CSS_START, def.id) ? CSS_START[def.id] : undefined;
  const seed = typeof from === 'number' ? from : typeof from === 'string' ? readStyleNumber(def, from) : null;
  if (seed === null || !Number.isFinite(seed)) return null;
  return {
    seed,
    unit: '',
    step: def.step ?? 1,
    min: def.min,
    max: def.max,
    integer: !!def.integer || def.id === 'columns',
    takes: (t) => validateStyleValue(def.id, Number(t)) === null
  };
}

/**
 * Where a transform axis's drag starts (lib/transform-fields): its number and the unit it keeps, a step of its slider at
 * a time, and as far as the axis takes, past the slider's ends (a perspective of 2500px goes on from there).
 */
export function axisScrub(text: string, grammar: AxisGrammar): ScrubSpec | null {
  const reading = sliderReading(text, grammar);
  if (!reading) return null;
  return {
    seed: reading.n,
    unit: reading.unit,
    step: SLIDER[grammar][reading.unit]?.step ?? 0.01,
    takes: (t) => readAxis(t, grammar) === t
  };
}
