import { useMemo } from 'react';
import { madeDarkPalette } from '@engine/apply-site';
import type { DarkColorValue, ProjectState } from '@shared/types';

/**
 * The dark palette Studio would make from the site's light colours now, from the theme release the site has, for Get
 * started to tell the dark colours it made from ones someone chose (firstStepsDone, #6758). Made only for a site that
 * has dark colours, since making one weighs every colour pair; undefined otherwise, or when the site's theme can't make
 * one, and the list then goes by the one its starter's release would have made.
 */
export function useMadeDark(state: ProjectState | undefined): Record<string, DarkColorValue> | undefined {
  const tokens = state?.tokens;
  const site = state?.site;
  return useMemo(() => {
    if (!state || !tokens?.darkOverrides || typeof tokens.darkOverrides !== 'object') return undefined;
    try {
      return madeDarkPalette(state);
    } catch {
      return undefined;
    }
    // Only the tokens and the site's theme decide the palette, not every change to the pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens, site]);
}
