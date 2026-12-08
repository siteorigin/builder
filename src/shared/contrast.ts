/**
 * WCAG contrast for the colours a theme pairs on purpose: text on its button, on a card, on a dark section.
 * A theme declares those pairs by token id (`ThemePack.contrastPairs`); this module reads the project's
 * effective tokens, follows their references, and says which pairs are readable, with a foreground to offer
 * when one is not. It is pure: the caller passes the colour reader (the plain parser, or the renderer's, which
 * also asks the browser about colours the parser leaves alone).
 *
 * Ratios are never rounded before they are compared with the minimum, and are shown cut (never rounded) to two
 * decimals, so a pair that reads "4.50:1" passes and one that fails never reads as the minimum.
 */
import type { TokenDef } from './types';
import { parseColor, toHex6, type Rgba } from './color';

/** The minimum ratio for text of ordinary size (WCAG 2.2 AA, 1.4.3). */
export const TEXT_CONTRAST = 4.5;

/** A readable choice for text, in the order a brand prefers them: white, then the site's ink, then pure black. */
export const READABLE_TEXT_COLORS = ['#ffffff', '#14181a', '#000000'] as const;

/** A colour as the evaluator reads it: sRGB, or null when it cannot be known (a `var()`, `currentcolor`). */
export type ColorReader = (css: string) => Rgba | null;

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance of an sRGB colour (channels 0-255; alpha is not part of it). */
export function relativeLuminance(c: Pick<Rgba, 'r' | 'g' | 'b'>): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** The ratio between two opaque colours, 1 to 21. */
export function contrastBetween(a: Pick<Rgba, 'r' | 'g' | 'b'>, b: Pick<Rgba, 'r' | 'g' | 'b'>): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` painted over an opaque `under`. */
export function compositeOver(top: Rgba, under: Rgba): Rgba {
  const a = top.a;
  return { r: top.r * a + under.r * (1 - a), g: top.g * a + under.g * (1 - a), b: top.b * a + under.b * (1 - a), a: 1 };
}

/**
 * A ratio as shown: cut to two decimals, so it never reads as more than it is (a pair that fails never shows the
 * minimum). The tiny allowance is for the representation of the hundredths, so 4.52 does not read 4.51; no colour
 * pair is within it of a minimum without being on it.
 */
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100 + 1e-11) / 100).toFixed(2);
}

/**
 * One end of a pair: a colour token, or what `color-mix(in srgb, A p%, B)` makes of two of them (premultiplied,
 * as the browser mixes), for a hover colour that is itself a mix.
 */
export type PairColor = string | { mix: [a: string, aPercent: number, b: string] };

export interface ContrastPair {
  id: string;
  /** What the pair colours, in an author's words ("Button text on hover"). */
  use: string;
  /** The text (or icon) colour: a token id. This is the token a fix changes. */
  fg: string;
  bg: PairColor;
  /** A hover state is only fixed by a colour that keeps its resting state readable too. */
  state: 'rest' | 'hover';
  /** The background sits on grounds that differ from place to place (a light button on a brand panel or a dark one), so a translucent colour in it cannot be measured. */
  varyingGround?: boolean;
  /** Pairs that colour one thing in its different states, or one text colour on its different grounds. */
  group: string;
  /** False when the foreground is itself the colour the author is choosing (brand text on the page), so changing it is no fix. */
  fixable?: boolean;
  /** Defaults to the text minimum. */
  min?: number;
  /** The foreground is drawn at this opacity (an element's own, not its colour's), so it is seen as the colour it makes over the ground. */
  opacity?: number;
}

/** A pair that could be measured: the ratio, the minimum it needed, and both colours as the site shows them (#rrggbb). */
interface Measured {
  pair: ContrastPair;
  ratio: number;
  min: number;
  fg: string;
  bg: string;
}
export type FailingPair = Measured & { status: 'fail' };
/** `unknown`: a colour that cannot be known here (a `var()`, `currentcolor`, a token that is missing or circular). */
export type PairResult = (Measured & { status: 'pass' }) | FailingPair | { status: 'unknown'; pair: ContrastPair };

export const isFailing = (r: PairResult): r is FailingPair => r.status === 'fail';

/** Where translucent colours land: the page background, itself painted over white. */
const BACKDROP = 'color.background';

/**
 * What `currentColor` stands for in a theme's secondary button styles (shared/button-styles.ts, #4184), as its contrast
 * pairs measure them on the theme's light grounds: the button's text is the text around it (Primary text there), and
 * its edge a shade of the button's text. So an untouched button is measured as it is drawn (its label at rest only
 * repeats the text's own pairs, and is left out), and its edge keeps being measured once the site colours its text.
 */
const CURRENT_COLOR_INK: Record<string, string> = {
  'color.button-secondary': 'color.text',
  'color.button-secondary-edge': 'color.button-secondary'
};

/** The two colours of a `color-mix(in srgb, A [p%], B [q%])` and their shares; null for anything else. */
function mixParts(css: string): { a: string; b: string; pa: number; pb: number } | null {
  const m = /^color-mix\(\s*in\s+srgb\s*,([\s\S]*)\)$/i.exec(css.trim());
  if (!m) return null;
  // The comma between the two colours is the one outside any brackets.
  let depth = 0;
  let at = -1;
  for (let i = 0; i < m[1].length; i++) {
    const c = m[1][i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      if (at >= 0) return null;
      at = i;
    }
  }
  if (at < 0) return null;
  const side = (t: string) => {
    const p = /^([\s\S]*\S)\s+(\d*\.?\d+)%$/.exec(t.trim());
    return p ? { color: p[1], p: parseFloat(p[2]) } : { color: t.trim(), p: null };
  };
  const [a, b] = [side(m[1].slice(0, at)), side(m[1].slice(at + 1))];
  // A share outside 0-100% is one the browser refuses, so the colour is not one it draws.
  if ([a.p, b.p].some((p) => p !== null && p > 100)) return null;
  const pa = a.p ?? (b.p === null ? 50 : 100 - b.p);
  const pb = b.p ?? 100 - pa;
  return pa < 0 || pb < 0 || pa + pb <= 0 ? null : { a: a.color, b: b.color, pa, pb };
}

/**
 * A colour as the browser makes it: what `read` makes of it, or a `color-mix()` in sRGB of colours it can read,
 * premultiplied as the browser mixes, its alpha scaled down when the shares add up to less than 100%.
 */
function readColor(css: string, read: ColorReader, depth = 0): Rgba | null {
  const direct = read(css);
  if (direct || depth > 4) return direct;
  const mix = mixParts(css);
  if (!mix) return null;
  const [a, b] = [readColor(mix.a, read, depth + 1), readColor(mix.b, read, depth + 1)];
  if (!a || !b) return null;
  const sum = mix.pa + mix.pb;
  const [wa, wb] = [mix.pa / sum, mix.pb / sum];
  const alpha = a.a * wa + b.a * wb;
  const scale = Math.min(1, sum / 100);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (k: 'r' | 'g' | 'b') => (a[k] * a.a * wa + b[k] * b.a * wb) / alpha;
  return { r: ch('r'), g: ch('g'), b: ch('b'), a: alpha * scale };
}

/** The token graph: ids to values, with `overrides` standing in for tokens being tried. */
function tokenGraph(tokens: TokenDef[], overrides: Record<string, string> = {}) {
  const byId = new Map<string, unknown>(tokens.map((t) => [t.id, t.value]));
  for (const [id, v] of Object.entries(overrides)) byId.set(id, v);
  /** A colour token's CSS, references followed; null for a dangling or circular chain, or a value that is not text. */
  const css = (id: string): string | null => {
    const seen = new Set<string>();
    let cur = id;
    for (;;) {
      if (seen.has(cur) || !byId.has(cur)) return null;
      seen.add(cur);
      const v = byId.get(cur);
      if (v && typeof v === 'object' && 'token' in v && typeof (v as { token: unknown }).token === 'string')
        cur = (v as { token: string }).token;
      else return typeof v === 'string' && v.trim() ? v.trim() : null;
    }
  };
  /** A colour token's CSS with `currentColor` filled in where a button style says what it stands for (CURRENT_COLOR_INK). */
  const painted = (id: string, seen: Set<string> = new Set()): string | null => {
    const v = css(id);
    const ink = Object.hasOwn(CURRENT_COLOR_INK, id) ? CURRENT_COLOR_INK[id] : undefined;
    if (!v || !ink || seen.has(id) || !/\bcurrentcolor\b/i.test(v)) return v;
    const under = painted(ink, new Set(seen).add(id));
    return under ? v.replace(/\bcurrentcolor\b/gi, under) : v;
  };
  return { css: painted, own: css, has: (id: string) => byId.has(id) };
}

/**
 * A colour that follows the text around it (`currentColor`, or a mix of it) where nothing says what that text is
 * (CURRENT_COLOR_INK): it has no colour of its own to measure, and the pairs of the text it follows check that text.
 */
const followsText = (css: string | null) => !!css && /\bcurrentcolor\b/i.test(css);
/**
 * A pair that only repeats one of Primary text's: a colour that is exactly the text around it, at rest on a plain ground.
 * Over a hover tint, or as an edge (3:1, not 4.5:1), it says something of its own and is measured.
 */
const repeatsText = (pair: ContrastPair, own: string | null) =>
  pair.state === 'rest' &&
  typeof pair.bg === 'string' &&
  CURRENT_COLOR_INK[pair.fg] === 'color.text' &&
  !!own &&
  /^currentcolor$/i.test(own.trim());

/**
 * The pairs' results for these tokens. `overrides` evaluates the pairs as if those tokens had those values. A pair whose
 * foreground follows the text around it, with nothing to say what that text is, or is that text exactly, is left out: there is nothing of its own to check.
 */
export function evaluatePairs(
  tokens: TokenDef[],
  pairs: readonly ContrastPair[],
  read: ColorReader = parseColor,
  overrides: Record<string, string> = {}
): PairResult[] {
  const graph = tokenGraph(tokens, overrides);
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const pageCss = graph.css(BACKDROP);
  const pageColor = pageCss ? readColor(pageCss, read) : null;
  // A theme with no page colour paints on white; one whose page colour cannot be known leaves every translucent colour unknown.
  const page = pageColor ? compositeOver(pageColor, white) : graph.has(BACKDROP) ? null : white;
  /** A token's colour as the site shows it: opaque, a translucent one painted over `under`; null when that cannot be known. */
  const solid = (id: string, under: Rgba | null): Rgba | null => {
    if (id === BACKDROP) return page;
    const css = graph.css(id);
    const c = css ? readColor(css, read) : null;
    return !c ? null : c.a >= 1 ? c : under ? compositeOver(c, under) : null;
  };
  return pairs
    .filter((pair) => !repeatsText(pair, graph.own(pair.fg)) && !followsText(graph.css(pair.fg)))
    .map((pair): PairResult => {
      const under = pair.varyingGround ? null : page;
      const colorOf = (c: PairColor): Rgba | null => {
        if (typeof c === 'string') return solid(c, under);
        const [a, pa, b] = [solid(c.mix[0], under), c.mix[1] / 100, solid(c.mix[2], under)];
        // The two ends are opaque once painted over the page, so the mix is a plain weighted average.
        return a && b ? { r: a.r * pa + b.r * (1 - pa), g: a.g * pa + b.g * (1 - pa), b: a.b * pa + b.b * (1 - pa), a: 1 } : null;
      };
      const fg = graph.css(pair.fg);
      const fgRead = fg ? readColor(fg, read) : null;
      const bg = colorOf(pair.bg);
      if (!fgRead || !bg) return { status: 'unknown', pair };
      // Text with opacity, its colour's or its own, is seen as the colour it makes over its ground.
      const shown = compositeOver(pair.opacity === undefined ? fgRead : { ...fgRead, a: fgRead.a * pair.opacity }, bg);
      const ratio = contrastBetween(shown, bg);
      const min = pair.min ?? TEXT_CONTRAST;
      const measured = { pair, ratio, min, fg: toHex6(shown), bg: toHex6(bg) };
      return ratio >= min ? { status: 'pass', ...measured } : { status: 'fail', ...measured };
    });
}

/** A foreground the author can choose for a failing pair, and what it would leave hard to read. */
export interface ForegroundSuggestion {
  token: string;
  value: string;
  /** The pair's group with the suggestion applied. */
  after: PairResult[];
  /** True when every pair of the group is readable with it; false when a resting state is fixed at the cost of another (a hover colour). */
  everyState: boolean;
  /** Pairs that fail with it and did not before, anywhere in the theme (a light button on the same colour, a ground that follows it), worst first. */
  breaks: FailingPair[];
}

/**
 * A white, ink or black foreground that makes `failing` readable. One that keeps every pair of its group readable
 * wins, and among those the one that spoils the fewest other pairs (white, then ink, then black on a tie). Failing
 * that, a group with a single resting state still gets one that fixes it, saying what it costs (`everyState: false`).
 * A hover state gets none, and neither does a text color on several grounds with no choice for all of them: fixing
 * one ground would only undo another, and the offers would trade places. Null for a pair whose foreground is not
 * the author's to change, and when no choice helps.
 */
export function suggestForeground(
  tokens: TokenDef[],
  pairs: readonly ContrastPair[],
  failing: FailingPair,
  read: ColorReader = parseColor
): ForegroundSuggestion | null {
  const { pair } = failing;
  if (pair.fixable === false) return null;
  const group = pairs.filter((p) => p.group === pair.group && p.fg === pair.fg);
  const before = new Map(evaluatePairs(tokens, pairs, read).map((r) => [r.pair.id, r.status]));
  const tries = READABLE_TEXT_COLORS.map((value) => {
    const overrides = { [pair.fg]: value };
    const after = evaluatePairs(tokens, group, read, overrides);
    const breaks = evaluatePairs(tokens, pairs, read, overrides)
      .filter(isFailing)
      .filter((r) => before.get(r.pair.id) !== 'fail')
      .sort((a, b) => a.ratio - b.ratio);
    // What read well and would not weighs most; a pair that only becomes measurable, and fails, breaks a tie.
    const spoiled = breaks.filter((r) => before.get(r.pair.id) === 'pass').length;
    return {
      value,
      after,
      breaks,
      spoiled,
      fixed: after.find((r) => r.pair.id === pair.id)?.status === 'pass',
      everyState: after.every((r) => r.status === 'pass')
    };
  });
  const fewest = <T extends { breaks: unknown[]; spoiled: number }>(list: T[]): T | undefined =>
    list.reduce<T | undefined>(
      (best, t) => (!best || t.spoiled < best.spoiled || (t.spoiled === best.spoiled && t.breaks.length < best.breaks.length) ? t : best),
      undefined
    );
  const lone = pair.state === 'rest' && group.filter((p) => p.state === 'rest').length === 1;
  const best = fewest(tries.filter((t) => t.everyState)) ?? (lone ? fewest(tries.filter((t) => t.fixed)) : undefined);
  return best ? { token: pair.fg, value: best.value, after: best.after, everyState: best.everyState, breaks: best.breaks } : null;
}

/**
 * The pairs that involve a token, as foreground or background, hover mixes included. Given the project's tokens, also
 * the pairs whose colours follow it (Brand set to follow Accent: changing Accent changes the button), and those whose
 * colour is the text it is drawn in (a secondary button's, CURRENT_COLOR_INK).
 */
export function pairsOf(
  pairs: readonly ContrastPair[],
  tokenId: string,
  tokens: readonly TokenDef[] = [],
  { owned = false }: { owned?: boolean } = {}
): ContrastPair[] {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const refOf = (v: unknown) => (v && typeof v === 'object' && 'token' in v ? String((v as { token: unknown }).token) : null);
  /** A token's value with its links followed. */
  const valueOf = (id: string): unknown => {
    const seen = new Set<string>();
    let v = byId.get(id)?.value;
    for (let ref = refOf(v); ref && !seen.has(ref); ref = refOf(v)) (seen.add(ref), (v = byId.get(ref)?.value));
    return v;
  };
  /** The tokens that change with `tokenId`: by following it, and with `ink`, by drawing the text it is (CURRENT_COLOR_INK). */
  const closure = (ink: boolean) => {
    const out = new Set([tokenId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const t of tokens) {
        const v = valueOf(t.id);
        const via =
          ink && typeof v === 'string' && /\bcurrentcolor\b/i.test(v) && Object.hasOwn(CURRENT_COLOR_INK, t.id)
            ? CURRENT_COLOR_INK[t.id]
            : null;
        if (!out.has(t.id) && [refOf(t.value), via].some((from) => from && out.has(from))) (out.add(t.id), (grew = true));
      }
    }
    return out;
  };
  const [linked, drawn] = [closure(false), closure(true)];
  const ends = (p: ContrastPair) => [p.fg, ...(typeof p.bg === 'string' ? [p.bg] : [p.bg.mix[0], p.bg.mix[2]])];
  // `owned`: the pairs this colour's row speaks for and its shade answers. One that only draws this colour's text (a
  // secondary button's edge) and no shade of it may fix (fixable: false) is left to its own row; a palette made anew
  // still keeps it readable.
  return pairs.filter(
    (p) => ends(p).some((id) => linked.has(id)) || ((!owned || p.fixable !== false) && ends(p).some((id) => drawn.has(id)))
  );
}
