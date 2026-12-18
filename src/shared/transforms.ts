/**
 * The `transform` style value (#4600): CSS transform functions as an ordered stack of layers (Move, Scale, Rotate and
 * Skew, each in two or three dimensions), each of which can be hidden without being lost, after an optional self
 * `perspective()` that is always written first. A hidden layer writes nothing; a stack with nothing showing writes
 * `transform: none`, so a state or a size can turn off a stack showing through from elsewhere.
 *
 * Each axis is CSS text, so a unit (rem, %, turn) and an expression (calc(), var()) are kept as written. The origins
 * (`transformOrigin`, `perspectiveOrigin`) are two percentages across and down the element's own box.
 */
import type { TransformLayer, TransformValue } from './types';

export const TRANSFORM_KINDS = ['move', 'scale', 'rotate', 'skew'] as const;
export type TransformKind = (typeof TRANSFORM_KINDS)[number];

export const TRANSFORM_NAMES: Record<TransformKind, string> = { move: 'Move', scale: 'Scale', rotate: 'Rotate', skew: 'Skew' };

export const MAX_TRANSFORM_LAYERS = 12;
/** The longest one axis may be written: an expression such as calc(100% - var(--so-space-lg)) fits well inside it. */
export const MAX_OPERAND_LENGTH = 120;
/** The largest number any axis may hold, whatever its unit. */
const MAX_MAGNITUDE = 10000;

export type Axis = 'x' | 'y' | 'z';
/**
 * What one axis takes: a shift across or down (`length`, which may be a percentage of the element's own box), a shift
 * towards the viewer (`depth`, which may not), a distance to the viewer (`perspective`, never negative), an angle, or a
 * factor (1 is its own size).
 */
export type AxisGrammar = 'length' | 'depth' | 'perspective' | 'angle' | 'factor';

/** The units each grammar takes, the first being the one a bare number is given on a slider. */
export const AXIS_UNITS: Record<AxisGrammar, readonly string[]> = {
  length: ['px', 'rem', 'em', '%', 'vw', 'vh', 'svh', 'dvh'],
  depth: ['px', 'rem', 'em', 'vw', 'vh'],
  perspective: ['px', 'rem', 'em', 'vw', 'vh'],
  angle: ['deg', 'turn', 'rad', 'grad'],
  factor: ['']
};

/** The axes a layer of a kind holds. */
export function axesOf(kind: TransformKind): Axis[] {
  return kind === 'skew' ? ['x', 'y'] : ['x', 'y', 'z'];
}

/** What an axis of a layer takes. */
export function axisGrammar(kind: TransformKind, axis: Axis): AxisGrammar {
  if (kind === 'move') return axis === 'z' ? 'depth' : 'length';
  if (kind === 'scale') return 'factor';
  return 'angle';
}

const NUMBER = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))([a-z%]*)$/;

/** A literal axis as its number and unit ('' for a bare number), or null when it is not one the grammar takes. */
export function parseLiteral(text: unknown, grammar: AxisGrammar): { n: number; unit: string } | null {
  if (typeof text !== 'string') return null;
  const m = NUMBER.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MAGNITUDE) return null;
  if (grammar === 'perspective' && n < 0) return null;
  // A length or an angle without a unit is only ever zero.
  if (unit === '') return grammar === 'factor' || n === 0 ? { n, unit } : null;
  return AXIS_UNITS[grammar].includes(unit) ? { n, unit } : null;
}

const EXPRESSION = /^(calc|var|min|max|clamp)\(/i;
const EXPRESSION_CHARS = /^[a-zA-Z0-9 %.,()+\-*/_]+$/;

/**
 * Whether text is one calc(), var(), min(), max() or clamp() expression and nothing after it, in the characters a
 * stylesheet value is written in. Its arithmetic is the browser's to check.
 */
export function isExpression(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const s = text.trim();
  if (!s || s.length > MAX_OPERAND_LENGTH || !EXPRESSION.test(s) || !EXPRESSION_CHARS.test(s)) return false;
  // The first bracket closes at the very end: nothing follows the expression.
  let depth = 0;
  for (let i = s.indexOf('('); i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0 && i !== s.length - 1) return false;
    if (depth < 0) return false;
  }
  if (depth !== 0) return false;
  // No comment: the stylesheet's own check drops a declaration that holds one, and every layer with it.
  if (s.includes('/*') || s.includes('*/')) return false;
  // Every var() names a custom property.
  return !/var\((?!\s*--[A-Za-z0-9_-]+\s*[,)])/i.test(s);
}

const QUANTITY = /(\d*\.?\d+)([a-z%]*)/gi;

/**
 * Whether an expression's numbers are in units the grammar takes (a bare number may scale one), and it names nothing
 * else but its functions and variables. A unit the function cannot take (a percentage towards the viewer, a length in
 * a scale) makes the browser drop the whole declaration, every other layer with it.
 */
function expressionFits(text: string, grammar: AxisGrammar): boolean {
  const s = text.replace(/var\(\s*--[A-Za-z0-9_-]+/gi, '(').replace(/\b(calc|min|max|clamp)\(/gi, '(');
  for (const [, , unit] of s.matchAll(QUANTITY)) {
    if (unit && !AXIS_UNITS[grammar].includes(unit.toLowerCase())) return false;
  }
  return !/[a-z]/i.test(s.replace(QUANTITY, '0'));
}

/** Whether an axis is one the grammar takes: a literal, or one expression in its units. */
export function isOperand(text: unknown, grammar: AxisGrammar): boolean {
  return (
    typeof text === 'string' &&
    text.trim().length <= MAX_OPERAND_LENGTH &&
    (parseLiteral(text, grammar) !== null || (isExpression(text) && expressionFits(text, grammar)))
  );
}

/** Whether an axis is a literal zero: a move or turn that does nothing, or a perspective that is off. */
export function isZero(text: unknown, grammar: AxisGrammar): boolean {
  return parseLiteral(text, grammar)?.n === 0;
}

/** The words for what an axis takes, after "must be". */
const WANTS: Record<AxisGrammar, string> = {
  length: 'a length such as 12px, 0.5rem or 10% of its own size, or one calc() or var()',
  depth: 'a length such as 40px or 2rem (not a percentage), or one calc() or var()',
  perspective: 'a length above zero such as 800px or 50rem, 0 for none, or one calc() or var()',
  angle: 'an angle such as 15deg, -0.25turn or 1rad, or one calc() or var()',
  factor: 'a number such as 1.2, where 1 is its own size, or one calc() or var()'
};

/** Why an axis is not one the grammar takes, or null when it is. */
export function operandError(text: unknown, grammar: AxisGrammar, name: string): string | null {
  return isOperand(text, grammar) ? null : `${name} must be ${WANTS[grammar]}.`;
}

/** Whether a stored style value is shaped as a transform stack. */
export function isTransformValue(v: unknown): v is TransformValue {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Array.isArray((v as { transforms?: unknown }).transforms) &&
    !('token' in v) &&
    !('layers' in v)
  );
}

const keysOf = (kind: TransformKind) => ['kind', ...axesOf(kind), 'hidden'];
const AXIS_NAMES: Record<Axis, string> = { x: 'X', y: 'Y', z: 'Z' };

/** Why one layer is not a transform the builder writes, or null when it is. */
export function transformLayerError(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each transform must be an object naming its "kind".';
  const layer = v as Record<string, unknown>;
  const kind = layer.kind as TransformKind;
  if (!(TRANSFORM_KINDS as readonly unknown[]).includes(kind)) return `A transform's "kind" must be one of: ${TRANSFORM_KINDS.join(', ')}.`;
  const name = TRANSFORM_NAMES[kind];
  const extra = Object.keys(layer).find((k) => !keysOf(kind).includes(k));
  if (extra !== undefined) return `${name} holds ${keysOf(kind).join(', ')} only, not "${extra.slice(0, 40)}".`;
  if (layer.hidden !== undefined && typeof layer.hidden !== 'boolean') return `${name} "hidden" must be true or false.`;
  for (const axis of axesOf(kind)) {
    const error = operandError(layer[axis], axisGrammar(kind, axis), `${name} "${axis}"`);
    if (error) return error;
  }
  return null;
}

/** Why a value is not a transform stack, or null when it is. Hidden layers are checked too: they can be shown again. */
export function transformError(v: unknown): string | null {
  if (!isTransformValue(v) || Object.keys(v).some((k) => k !== 'transforms' && k !== 'perspective'))
    return 'Transform must be { "transforms": [...] } with an optional "perspective", such as { "transforms": [{ "kind": "rotate", "x": "0deg", "y": "30deg", "z": "0deg" }] }.';
  if (v.transforms.length > MAX_TRANSFORM_LAYERS) return `Transform holds at most ${MAX_TRANSFORM_LAYERS} layers.`;
  if (v.perspective !== undefined) {
    const error = operandError(v.perspective, 'perspective', 'Transform "perspective"');
    if (error) return error;
  }
  for (const layer of v.transforms) {
    const error = transformLayerError(layer);
    if (error) return error;
  }
  return null;
}

/** Every axis text a stored stack holds, hidden layers and its perspective too: what may name a site style's variable. */
export function transformTexts(v: unknown): string[] {
  if (!isTransformValue(v)) return [];
  const texts = typeof v.perspective === 'string' ? [v.perspective] : [];
  for (const layer of v.transforms) {
    if (!layer || typeof layer !== 'object') continue;
    for (const axis of ['x', 'y', 'z'] as const) {
      const text = (layer as Record<string, unknown>)[axis];
      if (typeof text === 'string') texts.push(text);
    }
  }
  return texts;
}

/**
 * A stack as stored: axes trimmed, keys in one order, `hidden` only when true, and a perspective only when it is not
 * zero (zero is none). Assumes it passed `transformError`.
 */
export function canonicalTransform(v: TransformValue): TransformValue {
  const perspective = v.perspective === undefined || isZero(v.perspective, 'perspective') ? {} : { perspective: v.perspective.trim() };
  return {
    transforms: v.transforms.map((l): TransformLayer => {
      const hidden = l.hidden ? { hidden: true } : {};
      if (l.kind === 'skew') return { kind: l.kind, x: l.x.trim(), y: l.y.trim(), ...hidden };
      return { kind: l.kind, x: l.x.trim(), y: l.y.trim(), z: l.z.trim(), ...hidden };
    }),
    ...perspective
  };
}

/** One layer as CSS: the plain 2D function where it is flat, the 3D one where it is not. */
function layerCss(l: TransformLayer): string {
  switch (l.kind) {
    case 'move':
      return isZero(l.z, 'depth') ? `translate(${l.x}, ${l.y})` : `translate3d(${l.x}, ${l.y}, ${l.z})`;
    case 'scale':
      return parseLiteral(l.z, 'factor')?.n === 1 ? `scale(${l.x}, ${l.y})` : `scale3d(${l.x}, ${l.y}, ${l.z})`;
    case 'rotate': {
      // Tilted about X, then turned about Y, then spun flat: the axes that turn it at all.
      const turns = [
        isZero(l.x, 'angle') ? '' : `rotateX(${l.x})`,
        isZero(l.y, 'angle') ? '' : `rotateY(${l.y})`,
        isZero(l.z, 'angle') ? '' : `rotate(${l.z})`
      ].filter(Boolean);
      return turns.length ? turns.join(' ') : `rotate(${l.z})`;
    }
    case 'skew':
      return `skew(${l.x}, ${l.y})`;
  }
}

/** The CSS `transform` value of a stack that passed `transformError`: its perspective first, then each layer showing. */
export function transformCss(v: TransformValue): string {
  const c = canonicalTransform(v);
  const parts = [
    c.perspective === undefined ? '' : `perspective(${c.perspective})`,
    ...c.transforms.filter((l) => !l.hidden).map(layerCss)
  ];
  return parts.filter(Boolean).join(' ') || 'none';
}

/** A layer in words, as its line says it (#6844): "Move Y −8px", "Scale X and Y 1.1", "Rotate Y 30° Z −4°". */
export function describeTransformLayer(l: TransformLayer): string {
  const parts = layerChanges(l);
  return `${TRANSFORM_NAMES[l.kind]} ${parts.length ? parts.join(' ') : '(no change)'}`;
}

/** An axis as a person reads it: degrees as °, a minus as a minus sign; an expression as written. */
function shownAxis(text: string, grammar: AxisGrammar): string {
  const literal = parseLiteral(text, grammar);
  if (!literal) return text.trim();
  const sign = literal.n < 0 ? '\u2212' : '';
  const n = String(Math.abs(literal.n));
  return literal.unit === 'deg' ? `${sign}${n}°` : `${sign}${n}${literal.unit}`;
}

/** The axes of a layer that change anything, each named: "Y 6°", "Z −4°"; a scale's X and Y alike as one. */
function layerChanges(l: TransformLayer): string[] {
  if (l.kind === 'scale') {
    const flat = parseLiteral(l.z, 'factor')?.n === 1;
    if (flat && l.x.trim() === l.y.trim()) return parseLiteral(l.x, 'factor')?.n === 1 ? [] : [`X and Y ${shownAxis(l.x, 'factor')}`];
    return axesOf(l.kind)
      .filter((a) => parseLiteral(l[a], 'factor')?.n !== 1)
      .map((a) => `${AXIS_NAMES[a]} ${shownAxis(l[a], 'factor')}`);
  }
  return axesOf(l.kind)
    .filter((a) => !isZero(l[a as 'x'], axisGrammar(l.kind, a)))
    .map((a) => `${AXIS_NAMES[a]} ${shownAxis(l[a as 'x'], axisGrammar(l.kind, a))}`);
}

/**
 * What a layer does, in one line under its name (#6844): only the axes that change anything, each named, so the
 * values that belong together read as one: "Y 6°, Z −4°", "Y −8px", "X and Y 1.05". "No change" where every axis is
 * at rest.
 */
export function transformLayerSummary(l: TransformLayer): string {
  return layerChanges(l).join(', ') || 'No change';
}

/** A stack in words, for the panel: "Perspective 800px, Rotate Y 30°, Move Y −8px (hidden)". */
export function describeTransform(v: unknown): string {
  if (!isTransformValue(v)) return 'No transform';
  const perspective = typeof v.perspective === 'string' && !isZero(v.perspective, 'perspective') ? [`Perspective ${v.perspective}`] : [];
  const layers = v.transforms.map((l) =>
    transformLayerError(l) ? 'Unreadable transform' : `${describeTransformLayer(l)}${l.hidden ? ' (hidden)' : ''}`
  );
  return [...perspective, ...layers].join(', ') || 'No transform';
}

/** A new layer of a kind, starting somewhere it can be seen. */
export function startingTransformLayer(kind: TransformKind): TransformLayer {
  switch (kind) {
    case 'move':
      return { kind, x: '0px', y: '-8px', z: '0px' };
    case 'scale':
      return { kind, x: '1.1', y: '1.1', z: '1' };
    case 'rotate':
      return { kind, x: '0deg', y: '0deg', z: '15deg' };
    case 'skew':
      return { kind, x: '10deg', y: '0deg' };
  }
}

/** A point on an element's own box, in percent across from its left edge and down from its top. */
export interface OriginPoint {
  x: number;
  y: number;
}
/** Where CSS puts an origin no rule sets: the middle of the box. */
export const ORIGIN_CENTER = '50% 50%';
/** Two percentages, whole or with one decimal place, apart by CSS whitespace, and nothing else. */
const ORIGIN_RE = /^(\d{1,3}(?:\.\d)?)%[ \t\n\r\f]+(\d{1,3}(?:\.\d)?)%$/;

/** The point an origin names, or null when it is not two percentages from 0 to 100. */
export function parseOrigin(value: unknown): OriginPoint | null {
  if (typeof value !== 'string') return null;
  const m = ORIGIN_RE.exec(value.trim());
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  return x <= 100 && y <= 100 ? { x, y } : null;
}

/** Whether text is an origin: "X% Y%", each from 0 to 100 with at most one decimal. */
export function isOriginValue(value: unknown): boolean {
  return parseOrigin(value) !== null;
}

/** The value stored for a point, held to the box and rounded to a tenth of a percent. */
export function formatOrigin(p: OriginPoint): string {
  const r = (n: number) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
  return `${r(p.x)}% ${r(p.y)}%`;
}

const ROWS = ['Top', '', 'Bottom'];
const COLUMNS = ['left', '', 'right'];
/** The name of one of the nine points the pad offers ("Top left", "Center", "Right"), or null for any other point. */
export function originName(p: OriginPoint): string | null {
  const row = [0, 50, 100].indexOf(p.y);
  const column = [0, 50, 100].indexOf(p.x);
  if (row < 0 || column < 0) return null;
  const words = [ROWS[row], COLUMNS[column]].filter(Boolean).join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Center';
}

/** An origin in words, for the panel: "Top left", "Center", or "Left 20%, top 75%". */
export function describeOrigin(value: unknown): string {
  const p = parseOrigin(value);
  if (!p) return String(value ?? '');
  return originName(p) ?? `Left ${p.x}%, top ${p.y}%`;
}
