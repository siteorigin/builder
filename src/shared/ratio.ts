/**
 * An aspect ratio as the `aspectRatio` style stores it: "W/H", two positive decimals, such as "16/9" or "2.39/1". It
 * reaches the exported site as `aspect-ratio`.
 */

export interface RatioPair {
  w: number;
  h: number;
}

/** The largest number one side takes when typed. */
export const MAX_RATIO_SIDE = 10000;

/** What a stored side may be: outside this a number is written with an exponent, which the grammar does not take. */
const writable = (n: number) => n >= 0.0001 && n <= 1e9;

const PAIR_RE = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/;

/** The two sides of a stored ratio; null for auto, a zero on either side or anything else. */
export function parseRatioPair(value: unknown): RatioPair | null {
  const m = typeof value === 'string' ? PAIR_RE.exec(value) : null;
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return writable(w) && writable(h) ? { w, h } : null;
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** What is typed for one side ("16", "2.39", ".5"), rounded as it is stored; null for zero or anything else. */
export function readRatioSide(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d*)?|\.\d+)\s*$/.exec(text);
  if (!m) return null;
  const n = round4(Number(m[1]));
  return n > 0 && n <= MAX_RATIO_SIDE ? n : null;
}

/** The value to store for two sides. */
export const formatRatioPair = ({ w, h }: RatioPair): string => `${w}/${h}`;

/**
 * The number an arrow key steps a side to, from what the field shows (typed or saved), else from `shown`. A step that
 * would leave the range goes nowhere, so a side never reaches zero.
 */
export function stepRatioSide(text: string, shown: number, delta: number): number {
  const from = readRatioSide(text) ?? shown;
  const next = round4(from + delta);
  return next > 0 && next <= MAX_RATIO_SIDE ? next : from;
}

/** The preset a stored value is, however it is spaced: the same two numbers, not merely the same shape. */
export function ratioPreset(value: unknown, presets: ReadonlyArray<{ value: string }>): string | undefined {
  if (value === 'auto') return presets.find((o) => o.value === 'auto')?.value;
  const pair = parseRatioPair(value);
  if (!pair) return undefined;
  return presets.find((o) => {
    const p = parseRatioPair(o.value);
    return p?.w === pair.w && p.h === pair.h;
  })?.value;
}
