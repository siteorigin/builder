/**
 * The motion style a site shows: its own (TokensDoc `motion`, set in Site styles or by the AI), else the one its theme
 * was designed with (the pack's `defaults.motion`). Every reader of the site's motion style asks this, so the engine's
 * entrances, the generated site, Site styles and the AI never disagree about it. A site turns its theme's motion off
 * with a style of its own whose entrance is `none`, and follows its theme again once its own is removed.
 */
import { siteMotion } from '@shared/motion';
import type { ProjectState, SiteMotion } from '@shared/types';
import { findSiteTheme, findTheme } from './index';

export interface ResolvedSiteMotion {
  motion: SiteMotion;
  /** The site's own style, or its theme's default. */
  source: 'site' | 'theme';
}

/** A site, as far as which release of its theme it is on (findSiteTheme). */
type OnTheme = Pick<ProjectState, 'site'> & Partial<Pick<ProjectState, 'themeLock'>>;

/**
 * The motion style a theme declares, when it is installed and declares one the editor knows: the theme by its ID, or a
 * site's, as the release the project adopted declares it (#5351), not a newer one installed since.
 */
export function themeMotion(theme: string | OnTheme): SiteMotion | undefined {
  return siteMotion({ motion: (typeof theme === 'string' ? findTheme(theme) : findSiteTheme(theme))?.defaults?.motion });
}

/** The site's motion style and where it comes from, or undefined when neither the site nor its theme has one. */
export function resolveSiteMotion(state: OnTheme & Pick<ProjectState, 'tokens'>): ResolvedSiteMotion | undefined {
  const own = siteMotion(state.tokens);
  if (own) return { motion: own, source: 'site' };
  const theme = themeMotion(state);
  return theme ? { motion: theme, source: 'theme' } : undefined;
}

/** The motion style the site shows, its own or its theme's. */
export const effectiveMotion = (state: OnTheme & Pick<ProjectState, 'tokens'>): SiteMotion | undefined => resolveSiteMotion(state)?.motion;
