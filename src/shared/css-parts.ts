/**
 * A border or a shadow written as CSS, read into the parts the Inspector has controls for, and written back (#4178).
 * A value the parts cannot hold in full reads as null, so it is only ever edited as CSS and never loses anything.
 */
import { isColorText, isSafeCssValue, splitTop, wholeCall } from './styles';

export const BORDER_LINES = ['solid', 'dashed', 'dotted', 'double'] as const;
export type BorderLine = (typeof BORDER_LINES)[number];

export interface BorderParts {
  width: string;
  line: BorderLine;
  /** The colour as written. `currentcolor` is the text's own. */
  color: string;
}

export interface ShadowParts {
  /** Drawn inside the box rather than around it. */
  inset: boolean;
  x: string;
  y: string;
  blur: string;
  spread: string;
  color: string;
}

const LENGTH = /^-?(\d+(\.\d+)?|\.\d+)(px|rem|em)$/i;
const ZERO = /^-?0*\.?0+$|^0$/;
const SITE_COLOR = /^var\(\s*(--so-color-[a-z0-9-]+)\s*\)$/i;

/** The site colour variable a colour is (`--so-color-brand`), or null for any other colour. */
export function siteColorVar(color: string): string | null {
  return SITE_COLOR.exec(color)?.[1] ?? null;
}

/** A length the controls take: px, rem or em, or a bare zero, written as it will be saved. */
export function partLength(text: string, negative: boolean): string | null {
  const s = text.trim();
  const length = ZERO.test(s) ? '0px' : LENGTH.test(s) ? s : null;
  if (length === null) return null;
  return !negative && length.startsWith('-') && /[1-9]/.test(length) ? null : length;
}

// A colour function is one whole call: two run together are not a colour.
const isColor = (s: string) => siteColorVar(s) !== null || (isColorText(s) && (!s.includes('(') || wholeCall(s)));
const words = (value: string) => splitTop(value.trim(), (ch) => /[ \t\n\r\f]/.test(ch));
/** A zero may be written without a unit; anything else needs one. */
const lengthWord = (s: string) => ZERO.test(s) || LENGTH.test(s);

export function parseBorder(value: string): BorderParts | null {
  if (!isSafeCssValue(value)) return null;
  let width: string | undefined;
  let line: BorderLine | undefined;
  let color: string | undefined;
  for (const word of words(value)) {
    const lower = word.toLowerCase();
    if (width === undefined && lengthWord(word)) {
      const w = partLength(word, false);
      if (w === null) return null;
      width = w;
    } else if (line === undefined && (BORDER_LINES as readonly string[]).includes(lower)) line = lower as BorderLine;
    else if (color === undefined && isColor(word)) color = word;
    else return null;
  }
  // Without a line style CSS draws no border, and without a width a keyword's: neither is what the fields would say.
  return width === undefined || line === undefined ? null : { width, line, color: color ?? 'currentcolor' };
}

export function formatBorder({ width, line, color }: BorderParts): string {
  return `${width} ${line} ${color}`;
}

export function parseShadow(value: string): ShadowParts | null {
  // Several shadows have no controls. A comma left over makes a word below that is neither a length nor a colour.
  if (!isSafeCssValue(value) || splitTop(value, (ch) => ch === ',').length !== 1) return null;
  const all = words(value);
  const isInset = (w: string) => w.toLowerCase() === 'inset';
  const insets = all.filter(isInset).length;
  const colors = all.filter(isColor);
  if (insets > 1 || colors.length > 1) return null;
  const lengths = all.filter((w) => !isColor(w) && !isInset(w));
  if (lengths.length < 2 || lengths.length > 4 || !lengths.every(lengthWord)) return null;
  // The lengths stand together: a colour or `inset` goes before or after them, never among them.
  const first = all.indexOf(lengths[0]);
  if (!lengths.every((w, i) => all[first + i] === w)) return null;
  const [x, y, blur = '0px', spread = '0px'] = lengths;
  const parts = {
    inset: insets === 1,
    x: partLength(x, true),
    y: partLength(y, true),
    blur: partLength(blur, false),
    spread: partLength(spread, true),
    color: colors[0] ?? 'currentcolor'
  };
  return parts.x === null || parts.y === null || parts.blur === null || parts.spread === null ? null : (parts as ShadowParts);
}

export function formatShadow({ inset, x, y, blur, spread, color }: ShadowParts): string {
  return `${inset ? 'inset ' : ''}${x} ${y} ${blur} ${spread} ${color}`;
}
