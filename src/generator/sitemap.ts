/**
 * robots.txt and sitemap.xml.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { ProjectState } from '@shared/types';
import { routeUrl } from '@shared/routes';
import { translationGroup } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { siteArchives } from './archive';
import { archiveNoindex } from '@shared/archives';
import { siteRobotsTxt } from '@shared/crawler-policy';
import { createSeoResolver, routeClosed } from './seo-metadata';
import { siteNoindex, type EffectiveSeo } from '@shared/seo';
import { listsStorefront, STOREFRONT_SITEMAP } from './storefront';
import { collectionAlternates, pageAlternates } from './route-languages';

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * The site's robots.txt, from its crawler policy (shared/crawler-policy.ts): the crawlers it keeps out and the paths
 * the author closed. Hidden pages are never disallowed here: they carry a noindex meta tag and are left out of the
 * sitemap, and disallowing them would stop crawlers from ever reading that tag. Drafts are not pages of the website at all.
 */
export function generateRobots(state: ProjectState): string {
  const robots = siteRobotsTxt(state.site);
  // The storefront's addresses are the store's, so its own sitemap lists them (./storefront).
  return listsStorefront(state) ? `${robots.trimEnd()}\nSitemap: ${publicUrl(state.site)}/${STOREFRONT_SITEMAP}\n` : robots;
}

export function generateSitemap(state: ProjectState): string | null {
  const base = publicUrl(state.site);
  // A site hidden from search engines as a whole has no sitemap: it would list nothing.
  if (!base || siteNoindex(state.site)) return null;
  // The pages and entries the sitemap lists by the shared visibility rule: published, not hidden from search engines,
  // and their own canonical address. Pages come first in site order, then entries. Each says the day it last changed when that is known: its
  // revision date, or else the day it was published (an entry's).
  const listed = createSeoResolver(state)
    .published()
    .filter((meta): meta is EffectiveSeo & { url: string } => meta.visibility.sitemap && !!meta.url);
  const alternates = sitemapAlternates(state, listed);
  // A linked entry's and a linked collection's index's, as their heads name them.
  const fullLinks = (key: string) => collectionAlternates(state, key).map((a) => ({ language: a.language, url: base + routeUrl(a.route) }));
  const entryLinks = (entryId: string) => fullLinks(`entry:${entryId}`);
  let linked = alternates.size > 0;
  const urls: string[] = [];
  for (const meta of listed) {
    const changed = meta.modified ?? meta.published;
    const links =
      (meta.subject.kind === 'page'
        ? alternates.get(meta.subject.pageId)
        : meta.subject.kind === 'entry'
          ? entryLinks(meta.subject.entryId)
          : undefined) || [];
    if (links.length) linked = true;
    const inner = [
      `<loc>${escapeHtmlAttr(meta.url)}</loc>`,
      changed ? `<lastmod>${changed}</lastmod>` : '',
      ...links.map((l) => `\n\t\t<xhtml:link rel="alternate" hreflang="${escapeHtmlAttr(l.language)}" href="${escapeHtmlAttr(l.url)}"/>`)
    ];
    urls.push(`\t<url>${inner.join('')}${links.length ? '\n\t' : ''}</url>`);
  }
  // Then each collection's index and category archives, every page of each.
  for (const archive of siteArchives(state)) {
    if (archiveNoindex(state, archive) || routeClosed(state, archive.route)) continue;
    const { route } = archive;
    const links = !archive.term && archive.page === 1 ? fullLinks(`collection:${archive.collectionId}`) : [];
    if (links.length) linked = true;
    const inner = links
      .map((l) => `\n\t\t<xhtml:link rel="alternate" hreflang="${escapeHtmlAttr(l.language)}" href="${escapeHtmlAttr(l.url)}"/>`)
      .join('');
    urls.push(`\t<url><loc>${escapeHtmlAttr(base + routeUrl(route))}</loc>${inner}${links.length ? '\n\t' : ''}</url>`);
  }
  const xhtml = linked ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * The alternate-language links each listed page carries in the sitemap, by page ID: the ones its head carries
 * (see pageAlternates), at their full addresses, so the two never disagree. Every listed version of a set names the
 * same links, so they are worked out once per set.
 */
function sitemapAlternates(
  state: ProjectState,
  listed: Array<EffectiveSeo & { url: string }>
): Map<string, Array<{ language: string; url: string }>> {
  const base = publicUrl(state.site);
  const out = new Map<string, Array<{ language: string; url: string }>>();
  if (!base) return out;
  const sets = new Map<string, Array<{ language: string; url: string }>>();
  for (const meta of listed) {
    if (meta.subject.kind !== 'page') continue;
    const page = state.pages[meta.subject.pageId];
    const group = translationGroup(page);
    if (!group) continue;
    if (!sets.has(group))
      sets.set(
        group,
        pageAlternates(state, page).map((a) => ({ language: a.language, url: base + routeUrl(a.route) }))
      );
    const links = sets.get(group)!;
    if (links.length) out.set(meta.subject.pageId, links);
  }
  return out;
}
