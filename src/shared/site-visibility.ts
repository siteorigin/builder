/**
 * Who can see the site (Site styles › Site visibility, #2616): Public, or one of the two holding modes, Coming soon and
 * Maintenance, in which the website holds only its holding page (generator/holding.ts). The holding page's title and
 * message are the author's, shared by both modes, with defaults that suit the mode while they are left empty.
 *
 * Plain data, read alike by the editor, the generator, the export and the AI tools.
 */
import type { SiteDoc } from './types';

/** The two modes in which visitors see only the holding page. */
export const HOLDING_MODES = ['coming-soon', 'maintenance'] as const;
export type HoldingMode = (typeof HOLDING_MODES)[number];
/** Who can see the site, as the section and the site.update operation name it. */
export type SiteVisibilityMode = 'public' | HoldingMode;
export const SITE_VISIBILITY_MODES: readonly SiteVisibilityMode[] = ['public', ...HOLDING_MODES];

/** Each mode's name, as the section, its closed heading and the export's status line say it. */
export const SITE_VISIBILITY_LABELS: Record<SiteVisibilityMode, string> = { public: 'Public', 'coming-soon': 'Coming soon', maintenance: 'Maintenance' };

/** The longest holding page title and message the section and the operation take. */
export const HOLDING_TITLE_MAX = 120;
export const HOLDING_MESSAGE_MAX = 600;

/** What the holding page says while the author has not written its title or message, by mode. */
export const HOLDING_DEFAULTS: Record<HoldingMode, { title: string; message: string }> = {
  'coming-soon': { title: 'Something new is on the way', message: 'We’re getting the site ready. Please check back soon.' },
  maintenance: { title: 'We’ll be back soon', message: 'The site is down for maintenance. Please check back shortly.' }
};

type VisibilityFields = Pick<SiteDoc, 'visibility' | 'holdingPage'>;

/** Who can see the site: Public unless a holding mode is stored. */
export function siteVisibility(site: Partial<VisibilityFields> | undefined): SiteVisibilityMode {
  const mode = site?.visibility;
  return mode === 'coming-soon' || mode === 'maintenance' ? mode : 'public';
}

/** The holding mode the site is in, or null while it is Public. */
export function holdingMode(site: Partial<VisibilityFields> | undefined): HoldingMode | null {
  const mode = siteVisibility(site);
  return mode === 'public' ? null : mode;
}

/** The author's own holding page text ('' while left to the default). */
export function ownHoldingText(site: Partial<VisibilityFields> | undefined): { title: string; message: string } {
  const page = site?.holdingPage;
  return { title: typeof page?.title === 'string' ? page.title : '', message: typeof page?.message === 'string' ? page.message : '' };
}

/** What the holding page says in `mode` (the site's own mode by default): the author's words, or the mode's defaults. */
export function holdingText(site: Partial<VisibilityFields> | undefined, mode: HoldingMode = holdingMode(site) ?? 'coming-soon'): { title: string; message: string } {
  const own = ownHoldingText(site);
  const fallback = HOLDING_DEFAULTS[mode];
  return { title: own.title.trim() || fallback.title, message: own.message.trim() || fallback.message };
}

/**
 * Whether the site, in a holding mode, asks search engines not to list it: on unless the author turned it off for the
 * holding modes (holdingPage.noindex false). The Public setting (SiteDoc.noindex) is kept apart, so returning to Public
 * gives back the site as it was listed.
 */
export function holdingNoindex(site: Partial<VisibilityFields> | undefined): boolean {
  return site?.holdingPage?.noindex !== false;
}

/**
 * Hide from search engines as the section shows and sets it: the holding modes' own setting while the site is held,
 * else Public's (SiteDoc.noindex, shared/seo.ts siteNoindex).
 */
export function visibilityNoindex(site: Partial<Pick<SiteDoc, 'noindex' | 'visibility' | 'holdingPage'>> | undefined): boolean {
  return holdingMode(site) ? holdingNoindex(site) : site?.noindex === true;
}

/** The status line the Export and Publish tabs show while the site is not Public. */
export function holdingStatus(site: Partial<VisibilityFields> | undefined): string | null {
  const mode = holdingMode(site);
  return mode ? `${SITE_VISIBILITY_LABELS[mode]} is on: visitors see one page.` : null;
}
