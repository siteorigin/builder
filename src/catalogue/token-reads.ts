/**
 * How a component reads the theme's CSS variables (the theme contract, docs/themes.md "The theme contract"): one rule,
 * held the same way by `npm run build:packs`, by placing a theme's component on any site, by the code check of a
 * project's own components, and by studio-themes through its pinned SiteOrigin Studio. Pure, so studio-themes can import it.
 *
 * - A core token (CORE_TOKEN_IDS), a variable the component sets itself and one the generated site sets (RUNTIME_VARS)
 *   may always be read without a fallback.
 * - A theme's component may sit on a site of any theme, so it reads every other variable with a fallback
 *   (`var(--so-x, <fallback>)`), its own theme's extra tokens included. A project's own component sits on its site
 *   alone, so it may also read what the site's theme defines without one.
 * - A fallback does not excuse a misspelt core token: a name one slip from a core token's (one character added, dropped,
 *   changed or swapped with its neighbour) is refused with or without one. A step of a scale is no slip: a name that
 *   differs from a core token's only by a digit or a size step (`--so-text-h4`, `--so-space-4xl`, `--so-space-3xs`)
 *   reads another theme's token.
 */
import { tokenVarNames } from '@shared/styles';
import { CORE_TOKEN_IDS } from './pack';

/** The CSS variables of the core tokens, a text style as one variable per metric (`--so-text-h1-size`). */
export const CORE_TOKEN_VARS: ReadonlySet<string> = tokenVarNames(
  CORE_TOKEN_IDS.map((id) => ({ id, group: id.slice(0, id.indexOf('.')) }))
);

/**
 * Variables the generated site sets itself, beside the theme's tokens: the colours drawn on a dark or brand section,
 * a button's colours, the header's measurements, a form's line colour, the pictures behind a section, the site's
 * motion speed and an element's scroll progress (the motion helpers', runtime/motion.js). Every site has them, so
 * none of them are typos.
 */
export const RUNTIME_VARS =
  /^--so-(?:surface-ink(?:-text|-hover)?|btn-(?:bg|fg)(?:-hover)?|header-(?:offset|notice)|form-line|bg-(?:image|size|position|repeat)|bgf-.+|appear-(?:duration|step)|scroll-progress)$/;

/** Strings and comments in a stylesheet neither set nor read variables. Preserve source offsets. */
export const cssTokens = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g, (m) => m.replace(/[^\n]/g, ' '));

/** The `--so-…` variables a stylesheet sets. */
const declaredVars = (css: string): string[] => [...cssTokens(css).matchAll(/(?:^|[^\w-])(--so-[\w-]+)\s*:/g)].map((m) => m[1]);

/** The CSS variables a theme's tokens and base stylesheet define. */
export const themeTokenVars = (tokens: ReadonlyArray<{ id: string; group: string }>, baseCss: string): Set<string> =>
  new Set([...tokenVarNames(tokens), ...declaredVars(baseCss)]);

/** One site's scoped declarations and global stylesheet can use its own tokens.
 * The stylesheet being replaced must never supply its replacement's missing variables. */
export function styleTokenProblem(
  css: string,
  tokens: ReadonlyArray<{ id: string; group: string }>,
  baseCss: string
): TokenReadProblem | undefined {
  if (!/--so-/i.test(css)) return;
  return tokenReadProblems(cssTokens(css), { vars: themeTokenVars(tokens, baseCss), portable: false })[0];
}

/** Text with its comments blanked out (same length, so offsets still point into the source). */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));

/** The edit distance between two names. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The defined variable closest to a name, when one is close enough to be what was meant: a hint, never a rule. */
export function nearestVar(name: string, known: Iterable<string>): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const k of known) {
    const d = distance(name, k);
    if (d < bestDistance) ((best = k), (bestDistance = d));
  }
  return best !== null && bestDistance <= Math.max(3, Math.ceil(Math.max(name.length, best.length) / 2)) ? best : null;
}

const DIGIT = /\d/;

/** A step of a size scale, as one part of a name: `sm`, `md`, `lg`, `xs`, `xl`, `xxs`, `2xs`, `3xl`. */
const SIZE_STEP = /^(?:sm|md|lg|\d*x+[sl])$/;

/** The part of a name, between hyphens, that holds the character at `i`. */
const partAt = (name: string, i: number): string =>
  name.slice(name.lastIndexOf('-', i - 1) + 1, (name.indexOf('-', i) + 1 || name.length + 1) - 1);

/**
 * Whether `name` is one slip from `known`: one character added, dropped or changed, or two neighbours swapped. A step
 * of a scale is no slip: a digit added, dropped or changed for another (`--so-text-h4` beside `--so-text-h3`,
 * `--so-space-4xl` beside `--so-space-xl`), or one size step for another (`--so-space-3xs` beside `--so-space-3xl`,
 * `--so-space-xxs` beside `--so-space-xs`).
 */
export function slipOf(name: string, known: string): boolean {
  if (name === known || Math.abs(name.length - known.length) > 1) return false;
  let i = 0;
  while (i < name.length && i < known.length && name[i] === known[i]) i++;
  let slip: boolean;
  if (name.length === known.length) {
    const changed = name.slice(i + 1) === known.slice(i + 1);
    if (changed && DIGIT.test(name[i]) && DIGIT.test(known[i])) return false;
    slip =
      changed || (i + 1 < name.length && name[i] === known[i + 1] && name[i + 1] === known[i] && name.slice(i + 2) === known.slice(i + 2));
  } else {
    const [long, short] = name.length > known.length ? [name, known] : [known, name];
    if (long.slice(i + 1) !== short.slice(i) || DIGIT.test(long[i])) return false;
    slip = true;
  }
  // A hyphen added or dropped (`--so-space-lg-`, `--so-space-s-m`) is a slip, whatever the parts around it.
  const sameParts = name.split('-').length === known.split('-').length;
  return slip && !(sameParts && SIZE_STEP.test(partAt(name, i)) && SIZE_STEP.test(partAt(known, i)));
}

/** The first of `known` a name is one slip from, if any. */
const slipFrom = (name: string, known: Iterable<string>): string | null => {
  for (const k of known) if (slipOf(name, k)) return k;
  return null;
};

export interface TokenReadProblem {
  message: string;
  /** Where the `var(` starts in the source. */
  offset: number;
  line: number;
}

/**
 * Every `var(--so-…)` in a component's source (styles, inline styles and script strings alike, comments aside) that the
 * theme contract refuses, checked against the variables `vars` the theme defines (its tokens and base stylesheet,
 * themeTokenVars; the core tokens when not given). `portable` is for a theme's component, which may sit on a site of
 * any theme: everything outside the core then needs a fallback, even what `vars` defines. A project's own component
 * (`portable: false`) sits on its site alone: it may read what the site's theme defines without a fallback. Either way
 * only a slip of a core token is a misspelling: a name one slip from a site's extra token may be another theme's.
 */
export function tokenReadProblems(source: string, opts: { vars?: ReadonlySet<string>; portable?: boolean } = {}): TokenReadProblem[] {
  const vars = opts.vars ?? CORE_TOKEN_VARS;
  const portable = opts.portable ?? true;
  const text = withoutComments(source);
  // A variable the component sets itself (`--so-gap: 1rem`, `style:--so-gap`, `setProperty('--so-gap', …)`) is its own to read.
  const own = new Set<string>();
  for (const m of text.matchAll(/(?:^|[^\w-])(--so-[\w-]+)\s*:|style:(--so-[\w-]+)|setProperty\s*\(\s*['"`](--so-[\w-]+)['"`]/g))
    own.add(m[1] ?? m[2] ?? m[3]);
  // What may be read without a fallback.
  const bare: ReadonlySet<string> = portable ? CORE_TOKEN_VARS : vars;
  const out: TokenReadProblem[] = [];
  // Matched only up to the comma or the closing parenthesis, so a var() nested in a fallback is read on its own. A name
  // followed by anything else (`var(--so-space-${step})`) is put together as the code runs, and is not judged here.
  for (const m of text.matchAll(/(?<![\w-])var\(\s*(--so-[\w-]+)\s*([,)])/gi)) {
    const [, name, next] = m;
    if (own.has(name) || RUNTIME_VARS.test(name) || bare.has(name)) continue;
    const offset = m.index ?? 0;
    const at = { offset, line: text.slice(0, offset).split('\n').length };
    const slip = CORE_TOKEN_VARS.has(name) ? null : slipFrom(name, CORE_TOKEN_VARS);
    if (slip && vars.has(name))
      out.push({
        ...at,
        message: `${name} is one slip from the core token ${slip}, so it reads as a misspelling of it. Did you mean ${slip}? Otherwise name the token so that it is not.`
      });
    else if (slip) out.push({ ...at, message: `${name} is not a token of this theme. Did you mean ${slip}?` });
    else if (next === ',') continue;
    else if (vars.has(name))
      out.push({
        ...at,
        message: `${name} is not a core token, so a site of another theme may lack it. Read it with a fallback: var(${name}, …).`
      });
    else {
      const near = nearestVar(name, [...bare, ...own]);
      out.push({
        ...at,
        message: `${name} is not a token of this theme.${near ? ` Did you mean ${near}?` : ''} A token only some themes define is read with a fallback: var(${name}, …).`
      });
    }
  }
  return out;
}
