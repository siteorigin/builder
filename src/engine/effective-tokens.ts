import type { ProjectState, TokenDef } from '@shared/types';
import { getTheme } from '@catalogue/index';
import { withDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { tokenVar } from '@shared/styles';

/**
 * The site's tokens: the theme's and the project's own, with the project's values. The dark palette (see
 * shared/color-scheme.ts) lays its own colours over them, whether or not visitors can see it.
 */
export function effectiveTokens(state: ProjectState, scheme: PaletteScheme = 'light'): TokenDef[] {
  const theme = getTheme(state.site.themeId);
  const list: TokenDef[] = [...theme.tokens, ...state.tokens.custom];
  const light = list.map((t) => (t.id in state.tokens.overrides ? { ...t, value: state.tokens.overrides[t.id] } : t));
  return scheme === 'dark' ? withDarkPalette(light, state.tokens.darkOverrides) : light;
}

/**
 * The variables of the site's colours, which a background image's scrim may follow (`--so-color-background`). One
 * whose value a browser can't paint leaves the scrim transparent, never the picture gone (see SCRIM_PROPERTY_CSS).
 */
export function scrimColorVars(state: ProjectState): ReadonlySet<string> {
  return new Set(effectiveTokens(state).flatMap((t) => (t.group === 'color' ? [tokenVar(t.id)] : [])));
}
