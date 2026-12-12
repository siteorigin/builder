/**
 * An author's own color schemes (#5601): every color of a site's theme as the site has them, kept in the personal style
 * library (shared/style-preset.ts SavedColorScheme) and shown among the theme's style variations. Choosing one is
 * `token.applyColorScheme`: a whole palette, like a variation's, recorded as the look the site's styles start from
 * (`TokensDoc.variation`), so a color changed since shows as changed and its reset goes back to the scheme's.
 */
import type { ProjectState, TokenDef, TokenValue } from '@shared/types';
import { SCHEME_VALUE_MAX, type SchemeColors } from '@shared/style-preset';
import { recordedVariation } from '@shared/style-variation';
import { linkOf, tokenVar, validateStyleValue } from '@shared/styles';
import { normalizeColorText } from '@shared/color-names';
import { sameValue } from '@shared/same';
import { siteTheme } from '@catalogue/index';
import { effectiveTokens } from './effective-tokens';
import { assertNoTokenCycles } from './apply-site';
import { fail } from './tree';

/** A color scheme as it is chosen: the library entry's ID and name, and its colors. */
export interface ColorSchemeLook {
  id: string;
  name: string;
  colors: SchemeColors;
}

const colorIds = (tokens: readonly TokenDef[]) => tokens.filter((t) => t.group === 'color').map((t) => t.id);

/** Follows each style's links to the value at their end, over one list of styles (undefined: a loop, or none). */
function resolver(tokens: readonly TokenDef[]): (id: string) => TokenValue | undefined {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  return (id) => {
    const seen = new Set<string>();
    for (let cur: string | null = id; cur && !seen.has(cur);) {
      seen.add(cur);
      const t = byId.get(cur);
      const next = linkOf(t?.value, t?.group);
      if (!next) return t?.value;
      cur = next;
    }
    return undefined;
  };
}

/**
 * A variable color text reads, with or without a fallback after its name. `var` is matched in any case, as CSS does; the
 * property's name is case-sensitive, as CSS's custom properties are.
 */
const READS_RE = /var\(\s*(--[A-Za-z0-9_-]+)/gi;
/** A variable read with nothing after its name: the only kind a color is written in for. */
const PLAIN_VAR_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/gi;

/**
 * The site's light colors as a scheme sees them: each theme color's value at the end of its links, with the site's own
 * colors it reads written in (`color-mix(… var(--so-color-custom-sea) …)` becomes `color-mix(… #0a7a8f …)`), since
 * another site's own colors are its own. One pass: an own color is written in only when its text reads nothing but the
 * theme's own styles (every site on the theme has them, so they stay), and the text never grows past
 * SCHEME_VALUE_MAX: how long it will be is worked out before any of it is written. `problem` says why a color can't
 * be kept: it reads one of the site's own colors some other way (with a fallback, or one reading anything but the
 * theme's colors), or is too long.
 */
function siteColors(state: ProjectState) {
  const theme = siteTheme(state).tokens;
  const defaults = new Map(theme.filter((t) => t.group === 'color').map((t) => [t.id, t]));
  const tokens = effectiveTokens(state);
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const follow = resolver(tokens);
  const ownVars = new Map(tokens.filter((t) => t.group === 'color' && !defaults.has(t.id)).map((t) => [tokenVar(t.id), t]));
  const readsOwn = (text: string) => {
    for (const m of text.matchAll(READS_RE)) {
      const own = ownVars.get(m[1]);
      if (own) return own;
    }
    return null;
  };
  // The variables every site on the theme has with the same meaning: its colors', each written as `tokenVar` names it.
  // Anything else is this project's, or nothing's.
  const themeVars = new Set([...defaults.keys()].map(tokenVar));
  const plainOf = new Map<string, string | null>();
  /** An own color's text, when it can be written in as it is: it reads only the theme's colors, and fits a scheme. */
  const plain = (id: string) => {
    if (plainOf.has(id)) return plainOf.get(id)!;
    const end = follow(id);
    let text = typeof end === 'string' ? end.trim() : '';
    if (!text || text.length > SCHEME_VALUE_MAX) text = '';
    for (const m of text.matchAll(READS_RE)) if (!themeVars.has(m[1])) text = '';
    plainOf.set(id, text || null);
    return text || null;
  };
  /** The text at the end of `id`'s links with the site's own colors written in, and what keeps it from a scheme. */
  const written = (id: string): { text: string | null; problem?: string } => {
    const end = follow(id);
    if (typeof end !== 'string' || !end.trim()) return { text: null };
    const label = defaults.get(id)?.label ?? id;
    // What each variable read plainly becomes, and so how long the text will be, before any of it is written.
    const colors = new Map<string, string>();
    let length = end.length;
    for (const m of end.matchAll(PLAIN_VAR_RE)) {
      const own = ownVars.get(m[1]);
      const color = own ? plain(own.id) : null;
      if (color === null) continue;
      colors.set(m[1], color);
      length += color.length - m[0].length;
    }
    if (length > SCHEME_VALUE_MAX) return { text: end, problem: `${label}'s color is too long to keep in a color scheme.` };
    const text = colors.size ? end.replace(PLAIN_VAR_RE, (whole, name: string) => colors.get(name) ?? whole) : end;
    const own = readsOwn(text);
    if (own)
      return {
        text,
        problem: `${label} reads your own color "${own.label}" in a way a color scheme can't keep. Give ${label} a color of its own, or link it to "${own.label}", and try again.`
      };
    return { text };
  };
  return { defaults, byId, written };
}

/**
 * The color scheme `state`'s light palette makes now: each of its theme's colors as the color it shows, so the scheme
 * looks the same wherever it is chosen. A link the theme itself gives a color (its own default) is kept as a link, and
 * goes on following as the theme meant; any other link is saved as the color it leads to, with the site's own colors
 * written in (siteColors). A color that can't be kept refuses the whole capture, saying which and why.
 */
export function captureColorScheme(state: ProjectState): SchemeColors {
  const { defaults, byId, written } = siteColors(state);
  const out: SchemeColors = {};
  for (const [id, def] of defaults) {
    const value = byId.get(id)?.value;
    if (linkOf(value, 'color') && sameValue(value, def.value)) {
      out[id] = structuredClone(value) as { token: string };
      continue;
    }
    const { text, problem } = written(id);
    if (problem) fail(problem);
    if (text) out[id] = text;
  }
  return out;
}

/**
 * Whether `state`'s light colors are the scheme's: every color of its theme leads to the same value (the site's own
 * colors written in, as a scheme saved from it has them), a color the scheme leaves out to its theme's own. The site's
 * other styles (its fonts, its own colors) don't count.
 */
export function colorSchemeMatches(state: ProjectState, colors: SchemeColors): boolean {
  const theme = siteTheme(state).tokens;
  const { written } = siteColors(state);
  const scheme = resolver(theme.map((t) => (t.group === 'color' && Object.hasOwn(colors, t.id) ? { ...t, value: colors[t.id] } : t)));
  return colorIds(theme).every((id) => sameValue(written(id).text ?? undefined, scheme(id) ?? undefined));
}

/**
 * Apply a color scheme: each of the theme's colors takes the scheme's value (its theme's own, for one the scheme leaves
 * out), and the site's styles record it as the look they start from. What the look before set that is still as it set it
 * (a variation's fonts) goes back to the theme's; what the author changed since is kept, as are every other style and
 * setting of the site. A scheme with none of the theme's colors is refused whole.
 */
export function applyColorScheme(state: ProjectState, scheme: ColorSchemeLook): void {
  const theme = siteTheme(state);
  const own = new Map(theme.tokens.filter((t) => t.group === 'color').map((t) => [t.id, t]));
  const ids = Object.keys(scheme.colors).filter((id) => own.has(id));
  if (!ids.length) fail(`The ${scheme.name} color scheme has none of ${theme.name}'s colors, so nothing was applied.`);
  for (const id of ids) {
    const to = linkOf(scheme.colors[id], 'color');
    if (to && !own.has(to)) fail(`The ${scheme.name} color scheme links a color to "${to}", which ${theme.name} doesn't have.`);
  }
  const overrides = state.tokens.overrides;
  const before = recordedVariation(state.tokens)?.tokens ?? {};
  for (const [id, value] of Object.entries(before))
    if (Object.hasOwn(overrides, id) && sameValue(overrides[id], value)) delete overrides[id];
  delete state.tokens.variation;
  // Every color starts from the theme's own, then takes the scheme's: values, then links.
  for (const id of own.keys()) delete overrides[id];
  const recorded: Record<string, TokenValue> = {};
  const links: [string, string][] = [];
  for (const [id, def] of own) {
    const value = Object.hasOwn(scheme.colors, id) ? scheme.colors[id] : undefined;
    if (value === undefined || sameValue(value, def.value)) continue;
    const to = linkOf(value, 'color');
    if (to) links.push([id, to]);
    else {
      // Checked as token.set checks a color, and checked for loops once, below, with every color in place: one at a
      // time, a loop the old colors and the theme's would make between them could refuse a palette that has none.
      const color = normalizeColorText(value as string);
      const problem = validateStyleValue('color', color);
      if (problem) fail(`The ${scheme.name} color scheme's ${def.label}: ${problem}`);
      recorded[id] = overrides[id] = color;
    }
  }
  for (const [id, to] of links) recorded[id] = overrides[id] = { token: to };
  assertNoTokenCycles(state);
  state.tokens.variation = { id: scheme.id, name: scheme.name, tokens: structuredClone(recorded) };
}
