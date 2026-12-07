/**
 * What New project's theme switcher says and draws about each theme (#3756): its colours and display face as a small
 * sample, how many site kits and style variations it comes with, and the line under the switcher about the chosen one.
 * Read from the pack alone, so every theme is drawn at once without loading any of its files.
 */
import type { ThemePack } from '@catalogue/index';
import { followedText } from '@shared/styles';

/** A theme's look in miniature: its page and text colours, the colours it sets apart, and its display face. */
export interface ThemeCue {
  background?: string;
  text?: string;
  display?: string;
  /** Brand, accent and inverse, in that order, each only when the theme sets it. */
  swatches: string[];
}

const SWATCHES = ['color.brand', 'color.accent', 'color.inverse'];

/** A token's value as CSS text, a token it links to followed to the end; undefined when it has none. */
function token(theme: Pick<ThemePack, 'tokens'>, id: string): string | undefined {
  return followedText(theme.tokens, id).trim() || undefined;
}

export function themeCue(theme: Pick<ThemePack, 'tokens'>): ThemeCue {
  return {
    background: token(theme, 'color.background'),
    text: token(theme, 'color.text'),
    display: token(theme, 'font.display') ?? token(theme, 'font.body'),
    swatches: SWATCHES.flatMap((id) => token(theme, id) ?? [])
  };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The card's line under the name: what the theme starts a site from, and its style variations. */
export function themeMeta(theme: Pick<ThemePack, 'siteKits' | 'styleVariations'>): string {
  const kits = theme.siteKits?.length ?? 0;
  const styles = theme.styleVariations?.length ?? 0;
  // Each fact kept whole, so a narrow card breaks the line only after a comma.
  return [
    kits ? count(kits, 'site kit', 'site kits') : 'Blank site only',
    styles ? count(styles, 'style', 'styles') : 'no style variations'
  ]
    .map((f) => f.replace(/ /g, '\u00a0'))
    .join(', ');
}

/** What comes later for the chosen theme: its style variations only when it has some, and Redesign either way. */
export function themeLater(theme: Pick<ThemePack, 'styleVariations'>): string {
  return (theme.styleVariations?.length ?? 0) > 0
    ? 'You can switch between its style variations in Site styles at any time, and Redesign moves your content to another theme later.'
    : 'It has no style variations. Redesign moves your content to another theme later.';
}
