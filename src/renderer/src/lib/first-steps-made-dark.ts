import { useMemo } from 'react';
import { madeDarkPalette } from '@engine/apply-site';
import { siteTheme } from '@catalogue/index';
import type { DarkColorValue, ProjectState } from '@shared/types';

/**
 * The dark palette Studio would make from the site's light colours now, from the theme release the site has, for Get
 * started to tell the dark colours it made from ones someone chose (firstStepsDone, #6758). Made only for a site that
 * has dark colours, since making one weighs every colour pair; undefined otherwise, or when the site's theme can't make
 * one, and the list then goes by the one its starter's release would have made.
 */
export function useMadeDark(state: ProjectState | undefined): Record<string, DarkColorValue> | undefined {
  const tokens = state?.tokens;
  const dark = !!tokens?.darkOverrides && typeof tokens.darkOverrides === 'object';
  // The release the palette is made with: an update or a catalogue reload changes it without touching the tokens.
  const theme = (() => {
    try {
      return state && dark ? siteTheme(state) : undefined;
    } catch {
      return undefined;
    }
  })();
  return useMemo(() => {
    if (!state || !theme) return undefined;
    try {
      return madeDarkPalette(state);
    } catch {
      return undefined;
    }
    // Only the tokens and the theme release decide the palette, not every change to the pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens, theme]);
}
