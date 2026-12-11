/**
 * What each page and collection entry says to search engines and link previews, with every fallback applied, and
 * which of the website's outputs it belongs in (see shared/seo.ts). One answer for the generator, the editor's
 * previews, the SEO audit and the AI tools, so none of them works out drafts, noindex or a missing public URL on its own.
 *
 * A page reads its title, description and sharing image through `pageSharing`, as the Inspector's Search & sharing
 * preview does; an entry reads its own search settings, then its title, excerpt and featured image. Each generated
 * page writes its `<head>` from `pageMetadata` or `entryMetadata`, which read only that document and the site's
 * settings. Whether a document is on the website is judged on the website as it is exported (`publishedState`), so a
 * draft that holds an address never hides the published entry that gets it.
 */
import { entryByline } from '@shared/authors';
import type { AssetRecord, Collection, EntryDoc, EntrySeo, PageDoc, PageSeo, ProjectState } from '@shared/types';
import { storedCanonical, type ArchiveSeo, type EffectiveSeo, type SeoImageSource, type SeoSubject, type SeoVisibility } from '@shared/seo';
import { pageSharing } from '@shared/sharing';
import { libraryAlt } from '@shared/asset-alt';
import { cardPicture } from '@shared/entry-fields';
import { publicUrl } from '@shared/public-url';
import { crawlerPathClosed, crawlerRules } from '@shared/crawler-policy';
import { routeUrl } from '@shared/routes';
import { collectionLanguage, pageLanguage } from '@shared/languages';
import { siteDescriptionIn, siteNameIn } from '@shared/site-text';
import { isCalendarDate } from '@shared/dates';
import { entryRoute, isDraftEntry, siteEntries } from '@shared/collections';
import { entryTermLabels } from '@shared/entry-fields';
import { archiveNoindex, archiveWords, isIndexArchive, type ArchivePage } from '@shared/archives';
import { isDraftPage } from '@engine/published-state';
import { entryProtected, pageProtected } from '@shared/route-protection';
import { publishedState } from '@engine/published-state';

/** One document's metadata, without where it is published: what its own page's `<head>` says. */
export type SeoMetadata = Omit<EffectiveSeo, 'visibility'>;

/** Resolves the documents of one project as it is; build another for a changed project. */
export interface SeoResolver {
  /** One document's metadata, drafts included (an editor previews them). Null for one the project does not have. */
  resolve(subject: SeoSubject): EffectiveSeo | null;
  /** Every document the website has a page for: the pages in site order, then the collection entries in site order. */
  published(): readonly EffectiveSeo[];
}

const own = <T>(record: Record<string, T> | undefined, key: unknown): T | undefined =>
  record && typeof record === 'object' && typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined;
const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** Text the author set, when there is any beyond spaces; else nothing, so the fallback is used. */
const set = (v: unknown) => (typeof v === 'string' && v.trim() ? v : '');
const day = (v: unknown) => (isCalendarDate(v) ? (v as string) : null);

/** The public URL of a library file, as the generated pages write it; none for a record without a file (hand-edited). */
const fileUrl = (base: string, asset: AssetRecord) =>
  typeof asset.file === 'string' && asset.file ? `${base}/${asset.file.replace(/^static\//, '')}` : null;

/** A document's public URL, written as its generated page writes it (its canonical link and og:url). */
const urlOf = (base: string | null, route: string) => (base ? base + routeUrl(route) : null);

/**
 * Whether robots.txt closes an address to every crawler (a path Crawlers closes matches it). The sitemap and the files
 * for AI agents leave what is there out, rather than send crawlers where robots.txt forbids them to go (#2322).
 */
export const routeClosed = (state: ProjectState, route: string) => crawlerPathClosed(crawlerRules(state.site), routeUrl(route));

/**
 * Whether two absolute URLs name the same page of the site: the same origin and query, and the same path once escapes
 * of ordinary characters are decoded and one trailing slash is let go ("/%73ervices" is "/services/"), since the site
 * answers both at one page. An escaped "/" or "?" ("%2F") stays escaped: it is part of a segment, not a separator.
 */
export function sameAddress(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    const [x, y] = [new URL(a), new URL(b)];
    const path = (u: URL) =>
      decodeURI(u.pathname)
        .replace(/%[0-9a-f]{2}/gi, (e) => e.toUpperCase())
        .replace(/\/$/, '');
    return x.origin === y.origin && x.search === y.search && path(x) === path(y);
  } catch {
    return false;
  }
}

/** The taxonomy an entry's section is read from, and the one its tags are. */
const SECTION_TAXONOMY = 'categories';
const TAG_TAXONOMY = 'tags';

/** A page's metadata, drafts included. Null for a page the project does not have (or one damaged by hand). */
export function pageMetadata(state: ProjectState, pageOrId: PageDoc | string): SeoMetadata | null {
  const site = state.site;
  const page: PageDoc | undefined = typeof pageOrId === 'string' ? own(state.pages, pageOrId) : pageOrId;
  if (!page || typeof page !== 'object' || typeof page.route !== 'string') return null;
  const pageId = page.id;
  const seo: PageSeo = page.seo && typeof page.seo === 'object' ? page.seo : {};
  const base = publicUrl(site) ?? null;
  const sharing = pageSharing(state, page);
  const url = urlOf(base, page.route);
  return {
    subject: { kind: 'page', pageId },
    route: page.route,
    url,
    canonical: storedCanonical(seo.canonical) ?? url,
    title: text(sharing.title),
    socialTitle: text(sharing.title),
    description: text(sharing.description),
    descriptionSource: sharing.descriptionSource === 'page' ? 'own' : 'site',
    language: pageLanguage(site, page),
    imageId: sharing.imageId,
    image: sharing.image,
    imageSource: sharing.source === 'page' ? 'own' : sharing.source,
    imageUrl: base && sharing.image ? fileUrl(base, sharing.image) : null,
    imageAlt: libraryAlt(sharing.image),
    published: null,
    modified: day(page.updatedAt),
    author: '',
    section: '',
    tags: [],
    draft: isDraftPage(state, page),
    // A password protected page (#5515) is never listed, nor found by the site's own search.
    noindex: !!seo.noindex || pageProtected(state, page),
    searchHidden: !!seo.searchHidden || pageProtected(state, page)
  };
}

/**
 * An entry's metadata, drafts included, at `route` (its own address unless given another, as the website has it).
 * Null for an entry the project does not have, or one whose address cannot be told.
 */
export function entryMetadata(state: ProjectState, collectionId: string, entryId: string, route?: string): SeoMetadata | null {
  const site = state.site;
  const collection: Collection | undefined = own(state.collections, collectionId);
  const entry: EntryDoc | undefined = own(collection?.entries, entryId);
  if (!collection?.settings || !entry || typeof entry !== 'object' || entry.id !== entryId) return null;
  const at = route ?? (typeof entry.slug === 'string' ? (entryRoute(collection, entry) ?? null) : null);
  if (at === null) return null;
  const seo: EntrySeo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  const base = publicUrl(site) ?? null;
  // The library is read only for an image the entry or the site names, so an entry's page is made again for a change
  // to the library only when it shows a picture from it.
  const picture = (id: unknown) => {
    if (typeof id !== 'string' || !id) return undefined;
    const a = own(state.assets?.assets, id);
    return a?.kind === 'image' ? a : undefined;
  };
  // The entry's own sharing image stands even when the library has since lost it, as a page's does: it is not quietly
  // given another. Else the picture its cards show: its featured image, or a record's photo in a field of its own
  // (#4124); one that is no picture leaves the choice to the site's, as the generated page does.
  const chosen = set(seo.socialImage) || null;
  const card = cardPicture(state, collection, entry);
  const featured = picture(card.picture.assetId);
  const siteImage = text(site.socialImage) || null;
  const [imageId, image, imageSource]: [string | null, AssetRecord | undefined, SeoImageSource] = chosen
    ? [chosen, picture(chosen), 'own']
    : featured
      ? [featured.id, featured, card.field ? 'field' : 'featured']
      : siteImage
        ? [siteImage, picture(siteImage), 'site']
        : [null, undefined, 'none'];
  const url = urlOf(base, at);
  const title = text(entry.title);
  const ownTitle = set(seo.title);
  const language = collectionLanguage(state, collection.settings);
  const tags = [...new Set(entryTermLabels(collection, entry, TAG_TAXONOMY))];
  return {
    subject: { kind: 'entry', collectionId, entryId },
    route: at,
    url,
    canonical: storedCanonical(seo.canonical) ?? url,
    // The author's SEO title is the whole title, as a page's is: no site name is added to it.
    // The site's name and description are the ones for the entry's language (shared/site-text.ts).
    title: ownTitle || `${title} · ${siteNameIn(site, language)}`,
    socialTitle: ownTitle || title,
    description: set(seo.description) || text(entry.excerpt) || siteDescriptionIn(site, language),
    descriptionSource: set(seo.description) ? 'own' : text(entry.excerpt) ? 'excerpt' : 'site',
    language,
    imageId,
    image,
    imageSource,
    imageUrl: base && image ? fileUrl(base, image) : null,
    // The card picture is shared with the words the entry's page shows it with; an image chosen for sharing, even the
    // same file, with the library's.
    imageAlt: imageSource === 'featured' || imageSource === 'field' ? card.picture.alt : libraryAlt(image),
    published: day(entry.publishedAt),
    modified: day(entry.updatedAt),
    author: entryByline(state, entry),
    section: entryTermLabels(collection, entry, SECTION_TAXONOMY)[0] ?? '',
    tags,
    draft: isDraftEntry(entry),
    // An entry of a password protected collection (#5515) is never listed, nor found by the site's own search.
    noindex: !!seo.noindex || entryProtected(state, collectionId),
    searchHidden: !!seo.searchHidden || entryProtected(state, collectionId)
  };
}

/**
 * What one page of a collection's index or of a category's or tag's archive says of itself (see shared/archives.ts for its words): its
 * own address as its canonical one, the site's sharing image, and the same place on the website as a page: listed by
 * search engines, and given structured data once the site has a public URL. Site search and the files for AI agents
 * list documents with text of their own, and an archive page has none.
 */
export function archiveMetadata(state: ProjectState, archive: ArchivePage): ArchiveSeo {
  const site = state.site;
  const base = publicUrl(site) ?? null;
  const { title, description, descriptionSource } = archiveWords(state, archive);
  // A password protected collection's index and archives (#5515) are never listed, nor found by the site's own search.
  const locked = entryProtected(state, archive.collectionId);
  const noindex = archiveNoindex(state, archive) || locked;
  const siteImage = text(site.socialImage) || null;
  const found = siteImage ? own(state.assets?.assets, siteImage) : undefined;
  const image = found?.kind === 'image' ? found : undefined;
  const url = urlOf(base, archive.route);
  return {
    subject: {
      kind: 'archive',
      collectionId: archive.collectionId,
      ...(archive.term ? { term: archive.term } : {}),
      ...(archive.authorId ? { authorId: archive.authorId } : {}),
      page: archive.page,
      pages: archive.pages,
      route: archive.route
    },
    route: archive.route,
    url,
    canonical: url,
    title,
    socialTitle: title,
    description,
    descriptionSource,
    language: collectionLanguage(state, own(state.collections, archive.collectionId)?.settings),
    imageId: siteImage,
    image,
    imageSource: siteImage ? 'site' : 'none',
    imageUrl: base && image ? fileUrl(base, image) : null,
    imageAlt: libraryAlt(image),
    published: null,
    modified: null,
    author: '',
    section: '',
    tags: [],
    draft: false,
    noindex,
    searchHidden: locked,
    // Site search finds a collection's landing page, never its later pages or a category's or tag's archive. The files for
    // AI agents list only a collection's index (generator/llms.ts), as long as robots.txt lets crawlers there.
    visibility: {
      website: true,
      indexable: !noindex,
      sitemap: !!base && !noindex && !routeClosed(state, archive.route),
      siteSearch: !locked && isIndexArchive(archive) && archive.page === 1,
      jsonLd: !!base && !noindex,
      llms: !noindex && !routeClosed(state, archive.route)
    }
  };
}

/** The pages and entries on the website, and their addresses there. */
function website(state: ProjectState) {
  const live = publishedState(state);
  const pages = new Set<string>();
  for (const id of live.site.pageOrder) {
    const page = own(state.pages, id);
    if (page && typeof page === 'object' && typeof page.route === 'string') pages.add(id);
  }
  const entries = new Map<string, string>();
  for (const e of siteEntries(live)) entries.set(`${e.collection.settings.id}\n${e.entry.id}`, e.route);
  return { pages, entries };
}

export function createSeoResolver(state: ProjectState): SeoResolver {
  const base = publicUrl(state.site) ?? null;
  const rules = crawlerRules(state.site);
  let live: ReturnType<typeof website> | undefined;
  const onSite = () => (live ??= website(state));
  const cache = new Map<string, EffectiveSeo | null>();

  /** Where a document is published, and what that means for each output. */
  const visibility = (on: boolean, meta: SeoMetadata): SeoVisibility => {
    const indexable = on && !meta.noindex;
    // Listed at its public URL, so only once the site has one.
    const listed = indexable && !!base;
    // A copy whose canonical URL names another address leaves the sitemap to that one, as search engines ask, and
    // AI agents are told of that one too.
    const own = sameAddress(meta.canonical, meta.url);
    // robots.txt keeps every crawler off a closed path, so neither the sitemap nor the files for AI agents send them there.
    const open = !crawlerPathClosed(rules, routeUrl(meta.route));
    return {
      website: on,
      indexable,
      sitemap: listed && own && open,
      siteSearch: on && !meta.searchHidden,
      jsonLd: listed,
      llms: indexable && own && open
    };
  };

  const resolvePage = (pageId: string): EffectiveSeo | null => {
    const meta = pageMetadata(state, pageId);
    if (!meta) return null;
    return { ...meta, visibility: visibility(onSite().pages.has(pageId), meta) };
  };

  const resolveEntry = (collectionId: string, entryId: string): EffectiveSeo | null => {
    const key = `${collectionId}\n${entryId}`;
    const meta = entryMetadata(state, collectionId, entryId, onSite().entries.get(key));
    if (!meta) return null;
    return { ...meta, visibility: visibility(onSite().entries.has(key), meta) };
  };

  const resolve = (subject: SeoSubject): EffectiveSeo | null => {
    const key = subject.kind === 'page' ? `page\n${subject.pageId}` : `entry\n${subject.collectionId}\n${subject.entryId}`;
    if (!cache.has(key))
      cache.set(key, subject.kind === 'page' ? resolvePage(subject.pageId) : resolveEntry(subject.collectionId, subject.entryId));
    return cache.get(key)!;
  };

  let published: EffectiveSeo[] | undefined;
  return {
    resolve,
    published() {
      if (published) return published;
      const { pages, entries } = onSite();
      published = [];
      for (const pageId of pages) {
        const meta = resolve({ kind: 'page', pageId });
        if (meta?.visibility.website) published.push(meta);
      }
      for (const key of entries.keys()) {
        const [collectionId, entryId] = key.split('\n');
        const meta = resolve({ kind: 'entry', collectionId, entryId });
        if (meta?.visibility.website) published.push(meta);
      }
      return published;
    }
  };
}
