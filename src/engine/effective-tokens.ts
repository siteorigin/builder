import type { ProjectState, TokenDef, TokensDoc } from '@shared/types';
import { getTheme, siteTheme } from '@catalogue/index';
import { withDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { tokenVar } from '@shared/styles';

/**
 * The site's tokens: the theme's and the project's own, with the project's values. The theme's are those of the
 * release the project adopted (siteTheme, #5351), not a newer one installed since. The dark palette (see
 * shared/color-scheme.ts) lays its own colours over them, whether or not visitors can see it.
 */
export function effectiveTokens(state: ProjectState, scheme: PaletteScheme = 'light'): TokenDef[] {
  return siteTokens(state.site.themeId, state.tokens, scheme, siteTheme(state).tokens);
}

/**
 * The tokens of a site on theme `themeId` with tokens document `tokens` (see effectiveTokens). `themeTokens`: the
 * theme's own tokens as a release gave them (a stored design state's), in place of the installed pack's.
 */
export function siteTokens(
  themeId: string,
  tokens: TokensDoc,
  scheme: PaletteScheme = 'light',
  themeTokens: readonly TokenDef[] = getTheme(themeId).tokens
): TokenDef[] {
  const list: TokenDef[] = [...themeTokens, ...tokens.custom];
  const light = list.map((t) => (t.id in tokens.overrides ? { ...t, value: tokens.overrides[t.id] } : t));
  return scheme === 'dark' ? withDarkPalette(light, tokens.darkOverrides) : light;
}

/**
 * The variables of the site's colours, which a background image's scrim may follow (`--so-color-background`). One
 * whose value a browser can't paint leaves the scrim transparent, never the picture gone (see SCRIM_PROPERTY_CSS).
 */
export function scrimColorVars(state: ProjectState): ReadonlySet<string> {
  return new Set(effectiveTokens(state).flatMap((t) => (t.group === 'color' ? [tokenVar(t.id)] : [])));
}
