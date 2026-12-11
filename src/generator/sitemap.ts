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
import { entryProtected, pageProtected } from '@shared/route-protection';
import type { EntryDoc, ProjectState } from '@shared/types';
import { routeUrl } from '@shared/routes';
import { translationGroup } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { siteArchives } from './archive';
import { archiveNoindex, archiveVersionKey, archiveWords, type ArchivePage } from '@shared/archives';
import { siteRobotsTxt } from '@shared/crawler-policy';
import { createSeoResolver, routeClosed, sameAddress, type SeoResolver } from './seo-metadata';
import { siteNoindex, type ArchiveSubject, type EffectiveSeo, type SeoSubject } from '@shared/seo';
import { entryRoute, isDraftEntry, isEntryPath, orderedEntries } from '@shared/collections';
import { isDraftPage } from '@engine/published-state';
import { listsStorefront, STOREFRONT_SITEMAP } from './storefront';
import { collectionAlternates, collectionVersionsOf, pageAlternates, type CollectionVersion } from './route-languages';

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
  return sitemapXml(sitemapUrls(state, base, createSeoResolver(state), siteArchives(state)));
}

/** One `<url>` of the sitemap: its address, the day it last changed when that is known, and its alternate-language links. */
interface SitemapUrl {
  /** The coverage row it lists (sitemapRowKey). */
  key: string;
  loc: string;
  lastmod: string | null;
  links: Array<{ language: string; url: string }>;
}

/** The key a document's or an archive page's coverage row and its `<url>` share. */
const pageKey = (pageId: string) => `page\n${pageId}`;
const entryKey = (collectionId: string, entryId: string) => `entry\n${collectionId}\n${entryId}`;
const archiveKey = (route: string) => `archive\n${route}`;

/** Whether the sitemap lists an archive page, the site having a public URL and being open to search engines. */
const archiveListed = (state: ProjectState, archive: ArchivePage) =>
  !archiveNoindex(state, archive) && !entryProtected(state, archive.collectionId) && !routeClosed(state, archive.route);

/** Whether a document asks visitors for the site's password (#5515). */
const subjectProtected = (state: ProjectState, subject: SeoSubject): boolean =>
  subject.kind === 'page'
    ? pageProtected(state, Object.hasOwn(state.pages ?? {}, subject.pageId) ? state.pages[subject.pageId] : undefined)
    : entryProtected(state, subject.collectionId);

/**
 * The sitemap's addresses, in its order: the pages and entries it lists by the shared visibility rule (published, not
 * hidden from search engines, and their own canonical address), pages first in site order, then entries; then each
 * collection's index and category archives, every page of each. Each page and entry says the day it last changed when
 * that is known: its revision date, or else the day it was published (an entry's).
 */
function sitemapUrls(state: ProjectState, base: string, resolver: SeoResolver, archives: readonly ArchivePage[]): SitemapUrl[] {
  const listed = resolver.published().filter((meta): meta is EffectiveSeo & { url: string } => meta.visibility.sitemap && !!meta.url);
  const alternates = sitemapAlternates(state, listed);
  // The site's translation sets, worked out once for every entry and index rather than once for each (outside a cached
  // generator run, as in the editor's Sitemap tab, nothing else keeps them).
  let versions: Record<string, CollectionVersion[]> | undefined;
  const versionsOf = () => (versions ??= collectionVersionsOf(state));
  // A linked entry's and a linked collection's index's, as their heads name them.
  const fullLinks = (key: string) =>
    collectionAlternates(state, key, versionsOf).map((a) => ({ language: a.language, url: base + routeUrl(a.route) }));
  const urls: SitemapUrl[] = [];
  for (const meta of listed) {
    const { subject } = meta;
    urls.push({
      key: subject.kind === 'page' ? pageKey(subject.pageId) : entryKey(subject.collectionId, subject.entryId),
      loc: meta.url,
      lastmod: meta.modified ?? meta.published,
      links: (subject.kind === 'page' ? alternates.get(subject.pageId) : fullLinks(`entry:${subject.entryId}`)) || []
    });
  }
  for (const archive of archives) {
    if (!archiveListed(state, archive)) continue;
    const key = archiveVersionKey(archive);
    urls.push({ key: archiveKey(archive.route), loc: base + routeUrl(archive.route), lastmod: null, links: key ? fullLinks(key) : [] });
  }
  return urls;
}

/** The sitemap's XML for its addresses, with the XHTML namespace only when an address carries alternate links. */
function sitemapXml(urls: readonly SitemapUrl[]): string {
  const lines = urls.map(({ loc, lastmod, links }) => {
    const inner = [
      `<loc>${escapeHtmlAttr(loc)}</loc>`,
      lastmod ? `<lastmod>${lastmod}</lastmod>` : '',
      ...links.map((l) => `\n\t\t<xhtml:link rel="alternate" hreflang="${escapeHtmlAttr(l.language)}" href="${escapeHtmlAttr(l.url)}"/>`)
    ];
    return `\t<url>${inner.join('')}${links.length ? '\n\t' : ''}</url>`;
  });
  const xhtml = urls.some((u) => u.links.length) ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>\n${lines.join('\n')}\n</urlset>\n`;
}

/** Why the sitemap leaves a page, an entry or an archive page out. */
export type SitemapExclusion =
  /** Not published yet. */
  | 'draft'
  /** It asks search engines not to list it, or Site visibility hides the whole site. */
  | 'hidden'
  /** robots.txt closes its address to every crawler. */
  | 'closed'
  /** It asks visitors for the site's password (#5515), so search engines are never sent to it. */
  | 'protected'
  /** It has no public address: the site has no public URL, or the entry no page of its own. */
  | 'no-url'
  /** Its canonical URL names another address, which the sitemap leaves to that one. */
  | 'canonical';

type SitemapRowKind = 'page' | 'entry' | 'archive';

/** One page, entry or archive page of the project, and whether the sitemap lists it. */
export interface SitemapRow {
  key: string;
  kind: SitemapRowKind;
  subject: SeoSubject | ArchiveSubject;
  /** Its name: a page's or an entry's title, an archive's heading. */
  label: string;
  /** Its address within the site ("/about/"), as a URL path; null for an entry with no page of its own. */
  path: string | null;
  /** The address search engines are told is its own (its canonical URL), when it has one. */
  url: string | null;
  /** The day it last changed, as the sitemap's `<lastmod>` gives it; null for archives and when unknown. */
  lastmod: string | null;
  /** Why the sitemap leaves it out; null when it lists it. */
  excluded: SitemapExclusion | null;
  /**
   * For a row left out as hidden from search engines, what would still leave it out once its own setting no longer
   * asks that (robots.txt, a canonical URL elsewhere, Site visibility); null when nothing would, and for any other row.
   */
  whenShown: SitemapExclusion | null;
}

/** Every page, entry and archive page of the project with whether the sitemap lists it, and the sitemap itself. */
interface SitemapCoverage {
  /** The generated sitemap.xml, byte for byte; null when the website has none. */
  xml: string | null;
  /** Why the website has no sitemap at all: Site visibility hides the site, or it has no public URL. */
  blocked: 'site-hidden' | 'no-url' | null;
  /** Pages in site order, then each collection's entries in its order, then archive pages in sitemap order. */
  rows: SitemapRow[];
}

/**
 * What the sitemap lists and leaves out (#4550), worked out with the sitemap itself, so a row says it is listed exactly
 * when its address is in the XML. An excluded row names the first reason that applies, in the order an author would
 * fix them: a draft, a document with no page of its own, one hidden from search engines, the site's missing public
 * URL, a path robots.txt closes, a canonical URL naming another address.
 */
export function sitemapCoverage(state: ProjectState): SitemapCoverage {
  const base = publicUrl(state.site);
  const hidden = siteNoindex(state.site);
  const blocked = hidden ? 'site-hidden' : !base ? 'no-url' : null;
  const resolver = createSeoResolver(state);
  const archives = siteArchives(state);
  const urls = blocked ? [] : sitemapUrls(state, base!, resolver, archives);
  const listed = new Map(urls.map((u) => [u.key, u]));
  // A draft never on the website may hold a value damaged by hand the resolver can't read: its row says it is a draft.
  const resolve = (subject: SeoSubject): EffectiveSeo | null => {
    try {
      return resolver.resolve(subject);
    } catch {
      return null;
    }
  };
  /** The first reason that leaves a document out, its own noindex read as `ownNoindex`; null when none does. */
  const reason = (meta: EffectiveSeo | null, draft: boolean, ownNoindex = meta?.noindex): SitemapExclusion | null => {
    if (draft) return 'draft';
    if (!meta?.visibility.website) return 'no-url';
    if (subjectProtected(state, meta.subject)) return 'protected';
    if (ownNoindex || hidden) return 'hidden';
    if (!meta.url) return 'no-url';
    if (routeClosed(state, meta.route)) return 'closed';
    if (!sameAddress(meta.canonical, meta.url)) return 'canonical';
    return null;
  };
  const rows: SitemapRow[] = [];
  /** A route as a URL path; null for one damaged by hand that can't be written as one. */
  const pathOf = (route: string | null) => {
    try {
      return route === null ? null : routeUrl(route);
    } catch {
      return null;
    }
  };
  const documentRow = (key: string, kind: 'page' | 'entry', subject: SeoSubject, label: string, route: string | null, draft: boolean) => {
    const meta = resolve(subject);
    const url = listed.get(key);
    // A row the XML leaves out never shows as listed, even should no reason above apply (not while the rule is the resolver's).
    const excluded = url ? null : (reason(meta, draft) ?? 'no-url');
    const shown = excluded === 'hidden' ? reason(meta, draft, false) : null;
    rows.push({
      key,
      kind,
      subject,
      label,
      path: pathOf(meta?.route ?? route),
      // A listed one's is the address the sitemap gives; one with no public address has none to copy.
      url: url ? url.loc : excluded === 'no-url' ? null : (meta?.canonical ?? meta?.url ?? null),
      lastmod: url ? url.lastmod : meta ? (meta.modified ?? meta.published) : null,
      excluded,
      whenShown: shown
    });
  };
  const seenPages = new Set<string>();
  // Pages in site order, then any page the order leaves out (damaged by hand), which the website leaves out too.
  const pageIds = [...(Array.isArray(state.site.pageOrder) ? state.site.pageOrder : []), ...Object.keys(state.pages ?? {})];
  for (const pageId of pageIds) {
    if (typeof pageId !== 'string' || seenPages.has(pageId) || !Object.hasOwn(state.pages, pageId)) continue;
    seenPages.add(pageId);
    const page = state.pages[pageId];
    if (!page || typeof page !== 'object') continue;
    const label = (typeof page.title === 'string' && page.title.trim()) || page.route;
    documentRow(pageKey(pageId), 'page', { kind: 'page', pageId }, label, page.route, isDraftPage(state, page));
  }
  for (const collectionId of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[collectionId];
    if (!collection?.entries || typeof collection.entries !== 'object' || collection.settings?.id !== collectionId) continue;
    // Entries a hand edit left damaged are left out of the order rather than taking the whole list with them.
    let ordered: unknown[];
    try {
      ordered = orderedEntries(collection);
    } catch {
      ordered = Object.values(collection.entries);
    }
    for (const entry of ordered as Array<EntryDoc | null | undefined>) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue;
      const label = (typeof entry.title === 'string' && entry.title.trim()) || 'Untitled';
      const route = isEntryPath(collection, entry) ? (entryRoute(collection, entry) ?? null) : null;
      documentRow(
        entryKey(collectionId, entry.id),
        'entry',
        { kind: 'entry', collectionId, entryId: entry.id },
        label,
        route,
        isDraftEntry(entry)
      );
    }
  }
  for (const archive of archives) {
    const key = archiveKey(archive.route);
    const { collectionId, term, authorId, page, pages, route } = archive;
    rows.push({
      key,
      kind: 'archive',
      subject: { kind: 'archive', collectionId, ...(term ? { term } : {}), ...(authorId ? { authorId } : {}), page, pages, route },
      label: archiveWords(state, archive).heading,
      path: routeUrl(route),
      url: base ? base + routeUrl(route) : null,
      lastmod: null,
      // Listed unless hidden, without a public URL, or closed by robots.txt (archiveListed).
      excluded: listed.has(key)
        ? null
        : entryProtected(state, collectionId)
          ? 'protected'
          : hidden || archiveNoindex(state, archive)
            ? 'hidden'
            : !base
              ? 'no-url'
              : 'closed',
      whenShown:
        listed.has(key) || entryProtected(state, collectionId) || !archiveNoindex(state, archive)
          ? null
          : hidden
            ? 'hidden'
            : !base
              ? 'no-url'
              : routeClosed(state, archive.route)
                ? 'closed'
                : null
    });
  }
  return { xml: blocked ? null : sitemapXml(urls), blocked, rows };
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
