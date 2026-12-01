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

/**
 * Where a held website is answered (#2617): a Node.js server (an export, `node`), a full site on a host's own server
 * code (`vercel`, `netlify` or `cloudflare`, a Worker there), or plain files (`static`, any static host).
 */
export type HoldingServer = 'static' | 'node' | 'vercel' | 'netlify' | 'cloudflare';

/** How long a site in Maintenance asks search engines to wait before they come back (Retry-After, in seconds). */
export const MAINTENANCE_RETRY_AFTER = 3600;

/**
 * Whether the website, answered by `server`, tells search engines it is coming back (HTTP 503 with Retry-After, #2617):
 * only in Maintenance, and only where code runs in front of the site's files: a Node.js server, and a full site on a
 * Cloudflare Worker, which runs before its assets. Static hosts and Cloudflare Pages serve files as they are, Vercel's
 * and Netlify's full sites serve their files before any function runs, and Netlify's redirect rules are not shown to
 * send a 503: there visitors see the holding page, and search engines a page like any other.
 */
export function answersUnavailable(site: Partial<VisibilityFields> | undefined, server: HoldingServer): boolean {
  return holdingMode(site) === 'maintenance' && (server === 'node' || server === 'cloudflare');
}

/**
 * What Site visibility says about search engines in Maintenance (#2617), by how the site is built
 * (SiteDoc.deployTarget, `node` for a full site): whether its host can tell them the site is coming back. Null while
 * the site is not in Maintenance.
 */
export function maintenanceSignalNote(site: Partial<VisibilityFields & Pick<SiteDoc, 'deployTarget'>> | undefined): string | null {
  if (holdingMode(site) !== 'maintenance') return null;
  if (site?.deployTarget !== 'node')
    return 'Visitors see the holding page, but search engines get no “come back later” signal: a static site can’t answer HTTP 503, so they see the holding page as the site. Choose Full site under Deployment and export it as a Node.js server, or publish it to Cloudflare Workers, to send one.';
  return 'Exported as a Node.js server or published to Cloudflare Workers, every address answers HTTP 503 with Retry-After, which asks search engines to come back later rather than drop the site’s listings. Published to Vercel or Netlify, visitors see the holding page, but search engines get no “come back later” signal.';
}
