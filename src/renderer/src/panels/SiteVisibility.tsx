import type { SiteDoc } from '@shared/types';
import { siteNoindex } from '@shared/seo';
import { SwitchRow } from '../components/ui';

/** The section's closed heading: the site's state while it is anything but open to search engines. */
export function siteVisibilityScope(site: SiteDoc): string | undefined {
  return siteNoindex(site) ? 'Hidden from search engines' : undefined;
}

/** What the switch says under its label: what it does, and what it never does (keep visitors out). */
export const SITE_NOINDEX_HINT = 'Search engines are asked not to list any page of the site. Anyone with its address can still open it.';

/**
 * Site styles' Site visibility section (shared/seo.ts siteNoindex): the site-wide Hide from search engines, for a
 * staging site or an intranet. It asks; it never restricts who can open the site, and the section says so.
 */
export function SiteVisibilityFields({ site, onChange }: { site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown }) {
  const on = siteNoindex(site);
  return (
    <SwitchRow
      id="site-noindex"
      checked={on}
      onChange={(v) => onChange({ noindex: v }, v ? 'Hide the site from search engines' : 'Let search engines list the site')}
      label="Hide from search engines"
      hint={SITE_NOINDEX_HINT}
      infoLabel="Hide from search engines"
      info="Every page, entry and archive asks search engines not to list it, and the sitemap, llms.txt, llms-full.txt and Markdown copies are left out. On a static host that reads _headers or vercel.json, files such as PDFs are covered too; a Node.js server needs that header set at the server or proxy. Crawlers keeps its rules: crawlers it lets in read this, and any it keeps out can’t. Each page’s own Hide from search engines setting is kept for when this is turned off. This doesn’t keep anyone out: for a private site, such as an intranet, limit who can reach it at your host or on your network."
    />
  );
}
