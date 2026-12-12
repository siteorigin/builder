/**
 * An author's own color schemes (#5601): every color of a site's theme as the site has them, kept in the personal style
 * library (shared/style-preset.ts SavedColorScheme) and shown among the theme's style variations. Choosing one is
 * `token.applyColorScheme`: a whole palette, like a variation's, recorded as the look the site's styles start from
 * (`TokensDoc.variation`), so a color changed since shows as changed and its reset goes back to the scheme's.
 */
import type { ProjectState, TokenDef, TokenValue } from '@shared/types';
import type { SchemeColors } from '@shared/style-preset';
import { recordedVariation } from '@shared/style-variation';
import { linkOf } from '@shared/styles';
import { sameValue } from '@shared/same';
import { siteTheme } from '@catalogue/index';
import { effectiveTokens } from './effective-tokens';
import { assertNoTokenCycles, tokenSet } from './apply-site';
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
 * The color scheme `state`'s light palette makes now: each of its theme's colors, as a value, or a link to another of
 * the theme's colors. A color following one of the site's own is saved as the color it leads to, since another site's
 * own colors are its own.
 */
export function captureColorScheme(state: ProjectState): SchemeColors {
  const ids = new Set(colorIds(siteTheme(state).tokens));
  const tokens = effectiveTokens(state);
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const follow = resolver(tokens);
  const out: SchemeColors = {};
  for (const id of ids) {
    const value = byId.get(id)?.value;
    const to = linkOf(value, 'color');
    if (to && ids.has(to)) {
      out[id] = { token: to };
      continue;
    }
    const end = to ? follow(id) : value;
    if (typeof end === 'string' && end.trim()) out[id] = end;
  }
  return out;
}

/**
 * Whether `state`'s light colors are the scheme's: every color of its theme leads to the same value, a color the scheme
 * leaves out to its theme's own. The site's other styles (its fonts, its own colors) don't count.
 */
export function colorSchemeMatches(state: ProjectState, colors: SchemeColors): boolean {
  const theme = siteTheme(state).tokens;
  const site = resolver(effectiveTokens(state));
  const scheme = resolver(theme.map((t) => (t.group === 'color' && Object.hasOwn(colors, t.id) ? { ...t, value: colors[t.id] } : t)));
  return colorIds(theme).every((id) => sameValue(site(id), scheme(id)));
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
  // Every color starts from the theme's own, which never loops; the values go in next, and the links last, so none of
  // them passes through a loop the old colors and the new would make between them.
  for (const id of own.keys()) delete overrides[id];
  const recorded: Record<string, TokenValue> = {};
  const links: [string, string][] = [];
  for (const [id, def] of own) {
    const value = Object.hasOwn(scheme.colors, id) ? scheme.colors[id] : undefined;
    if (value === undefined || sameValue(value, def.value)) continue;
    const to = linkOf(value, 'color');
    if (to) links.push([id, to]);
    else {
      tokenSet(state, { type: 'token.set', tokenId: id, value });
      recorded[id] = overrides[id];
    }
  }
  for (const [id, to] of links) recorded[id] = overrides[id] = { token: to };
  assertNoTokenCycles(state);
  state.tokens.variation = { id: scheme.id, name: scheme.name, tokens: structuredClone(recorded) };
}
