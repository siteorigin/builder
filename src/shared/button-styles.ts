/**
 * Site styles > Buttons (#1475). A theme opts in by declaring `radius.button` (the corners of every button it draws)
 * and `text.button` (their label: font, size, weight, case, letter spacing). They are ordinary corner and text styles,
 * edited, linked, written out and exported as any other; Buttons is the one place the panel shows them.
 *
 * A theme may also style its secondary (outlined) button site-wide (#4184): `color.button-secondary` (its text),
 * `color.button-secondary-edge` (its edge) and `space.button-secondary-edge` (the edge's width). The two colours are
 * ordinary colours, listed in Colors with the rest and shown again in Buttons; the width is edited in Buttons only.
 */
import type { TokenDef, TokenGroup } from './types';
import { linkOf } from './styles';

export const BUTTON_RADIUS = 'radius.button';
export const BUTTON_TEXT = 'text.button';
export const BUTTON_SECONDARY = 'color.button-secondary';
export const BUTTON_SECONDARY_EDGE = 'color.button-secondary-edge';
export const BUTTON_SECONDARY_EDGE_WIDTH = 'space.button-secondary-edge';

export interface ButtonStyleIds {
  radius: string | null;
  text: string | null;
  /** The secondary button's text colour. */
  secondary: string | null;
  /** The secondary button's edge colour. */
  secondaryEdge: string | null;
  /** The secondary button's edge width. */
  secondaryEdgeWidth: string | null;
}

/** The button styles a theme declares, each only when it is of its own kind. */
export function buttonStyleIds(themeTokens: readonly TokenDef[]): ButtonStyleIds {
  const has = (id: string, group: TokenGroup) => (themeTokens.some((t) => t.id === id && t.group === group) ? id : null);
  return {
    radius: has(BUTTON_RADIUS, 'radius'),
    text: has(BUTTON_TEXT, 'text'),
    secondary: has(BUTTON_SECONDARY, 'color'),
    secondaryEdge: has(BUTTON_SECONDARY_EDGE, 'color'),
    secondaryEdgeWidth: has(BUTTON_SECONDARY_EDGE_WIDTH, 'space')
  };
}

/** Whether the theme declares any button style, and so has a Buttons section in Site styles. */
export const hasButtonStyles = (ids: ButtonStyleIds): boolean => Object.values(ids).some((id) => !!id);

/**
 * The button styles that are edited in Buttons alone, and so left out of the lists of their own kind (Text styles,
 * Layout): every one but the colours, which Colors lists too.
 */
export const buttonOnlyIds = (ids: ButtonStyleIds): string[] =>
  [ids.radius, ids.text, ids.secondaryEdgeWidth].filter((id): id is string => !!id);

/** The styles of a group that follow `id`, directly or through others of the group: a link from `id` to any of them would loop. */
export function tokenFollowers(tokens: readonly TokenDef[], id: string, group: TokenGroup): Set<string> {
  const out = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tokens) {
      if (t.group !== group || out.has(t.id)) continue;
      const to = linkOf(t.value, group);
      if (to && (to === id || out.has(to))) (out.add(t.id), (grew = true));
    }
  }
  return out;
}
