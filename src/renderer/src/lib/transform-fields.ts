/**
 * How the transform stack's fields read and write an axis (#4600): a slider over the range its unit suits, and the text
 * beside it. The slider keeps the text's unit and reads only a plain number; typed text takes a bare number in the
 * grammar's first unit, and never has a unit added to a word.
 */
import { AXIS_UNITS, isOperand, parseLiteral, type AxisGrammar } from '@shared/transforms';
import { ORIGIN_CENTER, formatOrigin, parseOrigin, type OriginPoint } from '@shared/transforms';
import type { StyleValue } from '@shared/types';

/** How far each slider reaches, by grammar and unit: the text field takes more, and a value past the end pins it there. */
export const SLIDER: Record<AxisGrammar, Record<string, { min: number; max: number; step: number }>> = {
  length: {
    px: { min: -500, max: 500, step: 1 },
    rem: { min: -32, max: 32, step: 0.05 },
    em: { min: -32, max: 32, step: 0.05 },
    '%': { min: -100, max: 100, step: 1 },
    vw: { min: -100, max: 100, step: 1 },
    vh: { min: -100, max: 100, step: 1 },
    svh: { min: -100, max: 100, step: 1 },
    dvh: { min: -100, max: 100, step: 1 }
  },
  depth: {
    px: { min: -1000, max: 1000, step: 1 },
    rem: { min: -64, max: 64, step: 0.05 },
    em: { min: -64, max: 64, step: 0.05 },
    vw: { min: -100, max: 100, step: 1 },
    vh: { min: -100, max: 100, step: 1 }
  },
  perspective: {
    px: { min: 0, max: 2000, step: 10 },
    rem: { min: 0, max: 125, step: 0.5 },
    em: { min: 0, max: 125, step: 0.5 },
    vw: { min: 0, max: 200, step: 1 },
    vh: { min: 0, max: 200, step: 1 }
  },
  angle: {
    deg: { min: -180, max: 180, step: 1 },
    turn: { min: -1, max: 1, step: 0.01 },
    rad: { min: -3.14, max: 3.14, step: 0.01 },
    grad: { min: -200, max: 200, step: 1 }
  },
  factor: { '': { min: 0, max: 3, step: 0.01 } }
};

/**
 * A skew's slider (#6844): a slant past 60° either way is nearly flat, and a slant of 90° is none at all, so its rail
 * spends its length on the slants people set. Its text still takes any angle, and the thumb pins at an end past one.
 */
export const SKEW_SLIDER: Record<string, { min: number; max: number; step: number }> = {
  deg: { min: -60, max: 60, step: 1 },
  turn: { min: -0.17, max: 0.17, step: 0.01 },
  rad: { min: -1.05, max: 1.05, step: 0.01 },
  grad: { min: -67, max: 67, step: 1 }
};

/** Where an axis left empty goes back to: nothing moved, turned or scaled. */
export const NEUTRAL: Record<AxisGrammar, string> = { length: '0px', depth: '0px', perspective: '0px', angle: '0deg', factor: '1' };

/** A number as a slider writes it: no more decimals than its step has, and never "-0". */
export function written(n: number, step: number): string {
  const places = (String(step).split('.')[1] ?? '').length;
  const r = Number(n.toFixed(places));
  return String(Object.is(r, -0) ? 0 : r);
}

/**
 * What a slider reads from an axis: its number and the unit a moved value keeps, the field's own, or for a bare zero
 * the grammar's first. Null for an expression or anything else it cannot read, which leaves the slider off.
 */
export function sliderReading(text: string, grammar: AxisGrammar): { n: number; unit: string } | null {
  const literal = parseLiteral(text, grammar);
  if (!literal) return null;
  return { n: literal.n, unit: literal.unit || AXIS_UNITS[grammar][0] };
}

/** The text a slider at `n` writes for an axis now `text`: the same unit, never one added to a word such as none. */
export function sliderText(text: string, grammar: AxisGrammar, n: number): string | null {
  const reading = sliderReading(text, grammar);
  if (!reading) return null;
  const range = SLIDER[grammar][reading.unit] ?? { step: 0.01 };
  return `${written(n, range.step)}${reading.unit}`;
}

/** Text typed into an axis as it is stored: a bare number takes the grammar's first unit; null when it cannot be one. */
export function readAxis(text: string, grammar: AxisGrammar): string | null {
  const s = text.trim();
  if (!s) return NEUTRAL[grammar];
  const bare = /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s);
  const next = bare && grammar !== 'factor' ? `${s}${AXIS_UNITS[grammar][0]}` : s;
  return isOperand(next, grammar) ? next : null;
}

export const AXIS_WANTS: Record<AxisGrammar, string> = {
  length: 'Use a length such as 12px, 0.5rem or 10%, or one calc() or var().',
  depth: 'Use a length such as 40px or 2rem, or one calc() or var(). A percentage cannot move it towards you.',
  perspective: 'Use a length such as 800px or 50rem, 0 for none, or one calc() or var().',
  angle: 'Use an angle such as 15deg, 0.25turn or 1rad, or one calc() or var().',
  factor: 'Use a number such as 1.2, where 1 is its own size, or one calc() or var().'
};

/** "30", "30%" or "12.5 %" as a percentage from 0 to 100 with at most one decimal; null for anything else. */
export function readPercent(text: string): number | null {
  const m = /^\s*(\d{1,3}(?:\.\d)?)\s*%?\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= 100 ? n : null;
}

/**
 * What choosing an origin saves: nothing of its own where the middle is what CSS gives anyway, so the property is
 * cleared; the point where it is not, which the middle is too while something under it sets another point.
 */
export function originToSave(p: OriginPoint, under: StyleValue | undefined): string | null {
  const center = parseOrigin(ORIGIN_CENTER)!;
  const below = parseOrigin(under);
  const middle = p.x === center.x && p.y === center.y;
  return middle && (!below || (below.x === center.x && below.y === center.y)) ? null : formatOrigin(p);
}
