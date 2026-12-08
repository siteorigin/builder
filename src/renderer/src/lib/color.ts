import { parseColor, type Rgba } from '@shared/color';
import { isNamedColor } from '@shared/color-names';

let probe: HTMLElement | null = null;
const SRGB = /^color\(srgb ([-+\d.e]+) ([-+\d.e]+) ([-+\d.e]+)(?: \/ ([-+\d.e]+%?))?\)$/i;

/** The words of a colour whose answer can only depend on the text: the functions, colour spaces, hue methods and channels. */
const LITERAL_WORDS = new Set(
  (
    'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix calc min max clamp in from none transparent alpha ' +
    'srgb srgb-linear display-p3 a98-rgb prophoto-rgb rec2020 xyz xyz-d50 xyz-d65 shorter longer increasing decreasing hue ' +
    'r g b h s l w c a x y z -'
  ).split(' ')
);
const HEX = /^#[0-9a-f]+$/;
/** A number, as a percentage or an angle at most: any other unit (`em`, `vw`) is measured against the page. */
const AMOUNT = /^-?(\d+(\.\d+)?|\.\d+)(e-?\d+)?(%|deg|grad|rad|turn)?$/;

/**
 * Whether every part of the text means the same wherever it is used. Anything not listed (system colours,
 * `light-dark()`, `currentcolor`, `var()`, `env()`, font and viewport units) is taken to depend on the page.
 */
function isLiteral(value: string): boolean {
  const words = value.toLowerCase().match(/[#a-z0-9_.%-]+|[^\s(),/*+]/g) ?? [];
  return words.every((w) => LITERAL_WORDS.has(w) || AMOUNT.test(w) || HEX.test(w) || isNamedColor(w));
}

/** The browser's answers for literal colours, least recently used first: asking again costs a style flush (#4305). */
const kept = new Map<string, Rgba | null>();
const KEPT_MAX = 500;

/** What the browser makes of a colour the parser leaves alone (a `color-mix()` of literals), as sRGB; null when it cannot say. */
function browserColor(value: string): Rgba | null {
  // `currentcolor` and `var()` depend on where the colour is used: there is nothing to start a picker from.
  if (typeof document === 'undefined' || /currentcolor|var\(/i.test(value)) return null;
  if (!probe) {
    probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.display = 'none';
    // Forced colours would otherwise answer with the system's text colour for every value.
    probe.style.setProperty('forced-color-adjust', 'none');
    document.body.appendChild(probe);
  }
  probe.style.color = '';
  // Relative colour syntax makes the browser hand back sRGB channels for any colour it can read.
  probe.style.color = `color(from ${value} srgb r g b / alpha)`;
  if (!probe.style.color) return null;
  const out = getComputedStyle(probe).color;
  const m = SRGB.exec(out);
  if (!m) return parseColor(out);
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
  const c = { r: Number(m[1]) * 255, g: Number(m[2]) * 255, b: Number(m[3]) * 255, a };
  return [c.r, c.g, c.b, c.a].every(Number.isFinite) ? { ...c, a: Math.min(1, Math.max(0, c.a)) } : null;
}

/** A saved CSS colour as sRGB: the pure parser first, then the browser; null when neither can resolve it. */
export function resolveCssColor(value: string): Rgba | null {
  const parsed = parseColor(value);
  if (parsed) return parsed;
  let answer = kept.get(value);
  if (answer !== undefined) kept.delete(value);
  else {
    answer = browserColor(value);
    if (typeof document === 'undefined' || !isLiteral(value)) return answer;
    if (kept.size >= KEPT_MAX) kept.delete(kept.keys().next().value!);
  }
  kept.set(value, answer);
  // A copy, so a caller that changes its colour leaves the kept one alone.
  return answer && { ...answer };
}
