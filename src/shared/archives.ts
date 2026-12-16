/**
 * Collection archives: the pages that list a collection's published entries in the collection's order (`entryOrder`
 * when set, otherwise newest first), or by the field its archive sort chooses (shared/archive-sort.ts), a page size at a time:
 * all of them, or only those its archive dates keep on the day the website is generated (#4227), so its page count and
 * which term and author archives it has follow them too.
 * Each collection has an index at its own address (`/blog/`, then `/blog/page/2/`, `/blog/page/3/`...) and, unless it
 * says otherwise, each term of its groupings with a published entry has an archive (`/blog/category/news/`, then
 * `/blog/category/news/page/2/`...; `/blog/tag/nitrogen/`...; `/routes/massif/valais/` for a grouping of its own, in
 * a folder named after it), and each author of the site's directory credited on a published entry has one too
 * (`/blog/author/ana/`, #4333). They are static pages the generator writes from these lists: nothing is looked up
 * in the visitor's browser. Which pages exist is decided here, once, so every file, Previous/Next link and sitemap
 * line agrees about it.
 */
import type { Collection, EntryDoc, LinkValue, ProjectState } from './types';
import type { SeoDescriptionSource } from './seo';
import { STOREFRONT_LINK_PREFIX, type RichRoutes } from './richtext';
import { isLinkedFileKind } from './document-files';
import { formerPage } from './former-pages';
import { isShopifyConnection } from './shopify/connection';
import {
  ARCHIVE_FOLDERS,
  AUTHOR_ARCHIVE_FOLDER,
  archivePageSize,
  findEntry,
  groupingFolder,
  hasArchivePages,
  hasAuthorArchives,
  hasTermArchives,
  isArchiveGrouping,
  isDraftEntry,
  isTermId,
  siteEntries
} from './collections';
import { entryTermIds } from './entry-feed';
import { archiveEntries, datedArchiveEntries } from './archive-sort';
import { addressKey, validateRoute, validateSegment } from './routes';
import { entryAuthorIds, projectAuthors } from './authors';
import { collectionLanguage } from './languages';
import { builtInVisitorText, visitorTextFor, type VisitorText } from './visitor-text';
import { siteDescriptionIn, siteNameIn } from './site-text';

/** Whether a collection's archive pages show its own layout (`archiveTemplate`) in place of the ready-made cards. */
export function hasArchiveLayout(settings: { archiveTemplate?: unknown }): boolean {
  const t = settings.archiveTemplate as { rootIds?: unknown; nodes?: unknown } | undefined;
  return !!t && typeof t === 'object' && Array.isArray(t.rootIds) && !!t.nodes && typeof t.nodes === 'object';
}

/** A term whose archive a page is of: its grouping (categories, tags, or one of the collection's own) and its ID there. */
export interface ArchiveTerm {
  taxonomy: string;
  id: string;
}

/** Whether two archive pages are of the same series: both the index (no term), or both of one term of one grouping. */
export const sameTerm = (a: ArchiveTerm | undefined, b: ArchiveTerm | undefined): boolean =>
  a && b ? a.taxonomy === b.taxonomy && a.id === b.id : !a && !b;

/**
 * Which of a collection's archives a page is of: its index (neither), one term's (`term`) or one author's (`authorId`,
 * an author of the site's directory, #4333). Never both.
 */
export interface ArchiveSeries {
  term?: ArchiveTerm;
  authorId?: string;
}

/** Whether an archive page is of the collection's index: of no term and no author. */
export const isIndexArchive = (archive: ArchiveSeries): boolean => !archive.term && !archive.authorId;

/**
 * What an archive page is a version of in another language (#4333): the first page of a collection's index is the
 * collection's (`collection:<id>`), the first page of an author's archive the author's in that collection
 * (`author:<collection ID>:<author ID>`). Later pages and terms' archives are none: they list other entries than any
 * page of another version would.
 */
export function archiveVersionKey(archive: Pick<ArchivePage, 'collectionId' | 'term' | 'authorId' | 'page'>): string | undefined {
  if (archive.page !== 1) return undefined;
  if (isIndexArchive(archive)) return `collection:${archive.collectionId}`;
  return archive.authorId ? `author:${archive.collectionId}:${archive.authorId}` : undefined;
}

/** Whether two archive pages are of the same series of one collection: its index, one term's or one author's. */
export const sameArchiveSeries = (a: ArchiveSeries, b: ArchiveSeries): boolean =>
  a.authorId || b.authorId ? a.authorId === b.authorId : sameTerm(a.term, b.term);

/** One page of a collection's index or of one of its terms' or authors' archives. */
export interface ArchivePage extends ArchiveSeries {
  collectionId: string;
  /** The term the page lists; absent on the collection's index and an author's archive. */
  term?: ArchiveTerm;
  /** The author of the site's directory whose entries the page lists (#4333); absent on the index and a term's archive. */
  authorId?: string;
  /** Its number in its series, from 1. */
  page: number;
  /** How many pages its series has. */
  pages: number;
  route: string;
  /** The addresses of the pages before and after it in its series. */
  prev?: string;
  next?: string;
  /** The entries it lists, in the collection's order, by ID. */
  entryIds: string[];
}

/** The address of page `n` of a collection's index (no `term`) or of one term's archive. */
export function archiveRoute(prefix: string, term: ArchiveTerm | undefined, n: number): string {
  const first = term ? `${prefix}${groupingFolder(term.taxonomy)}/${term.id}/` : prefix;
  return n <= 1 ? first : `${first}page/${n}/`;
}

/** The address of page `n` of the archive of the author whose slug is `slug`, in a collection at `prefix` (#4333). */
export function authorArchiveRoute(prefix: string, slug: string, n: number): string {
  const first = `${prefix}${AUTHOR_ARCHIVE_FOLDER}/${slug}/`;
  return n <= 1 ? first : `${first}page/${n}/`;
}

/** The slug and page number an address of an author's archive under `prefix` names (`author/ana/page/2/`), or null for any other. */
export function authorArchiveTail(prefix: string, route: string): { slug: string; page: number } | null {
  if (!route.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  // A later page as the archive numbers one: from 2, written without leading zeros, and a number it can reach.
  const m = /^author\/([^/]+)\/(?:page\/([2-9]|[1-9]\d{1,8})\/)?$/.exec(route.slice(prefix.length).toLowerCase());
  return m && !validateSegment(m[1]) ? { slug: m[1], page: m[2] ? Number(m[2]) : 1 } : null;
}

/**
 * The slugs a kept old address still names as an author's archive in one of the site's collections
 * (`author/ana/`, or a later page of it): a link someone has to whoever had it. A new author given no address is
 * never given one of these (freeAuthorSlug, #6513); one asked for by name is.
 */
export function redirectedAuthorSlugs(state: Pick<ProjectState, 'site' | 'collections'>): Set<string> {
  const slugs = new Set<string>();
  const prefixes = Object.values(state.collections).flatMap((c) =>
    typeof c?.settings.route === 'string' ? [addressKey(c.settings.route)] : []
  );
  for (const r of state.site.redirects ?? []) {
    if (typeof r?.from !== 'string') continue;
    for (const prefix of prefixes) {
      const at = authorArchiveTail(prefix, addressKey(r.from));
      if (at) slugs.add(at.slug);
    }
  }
  return slugs;
}

/**
 * The term ID and page number an address of a term's archive in grouping `taxonomy` under `prefix` names
 * (`tag/reading/page/2/`), or null for any other (#5734). Only a later page as an archive numbers one.
 */
export function termArchiveTail(prefix: string, route: string, taxonomy: string): { id: string; page: number } | null {
  if (!route.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const tail = route.slice(prefix.length).toLowerCase();
  const folder = `${groupingFolder(taxonomy)}/`;
  if (!tail.startsWith(folder)) return null;
  const m = /^([^/]+)\/(?:page\/([2-9]|[1-9]\d{1,8})\/)?$/.exec(tail.slice(folder.length));
  // A term may be called `page`: the folder before it says it is a term's (`tag/page/page/2/`).
  return m && isTermId(m[1]) ? { id: m[1], page: m[2] ? Number(m[2]) : 1 } : null;
}

/**
 * Whether `route` is the address of a term's archive page, of any grouping folder a collection at `prefix` with these
 * archive `folders` has: not its index's, a later page of it or an author's (#5734).
 */
export function isTermArchiveAddress(prefix: string, route: string, folders: readonly string[]): boolean {
  const tail = archivePathTail(prefix, route, folders);
  if (tail === null) return false;
  const folder = /^([a-z0-9-]+)\//.exec(tail.toLowerCase())?.[1];
  return folder !== undefined && folder !== 'page' && folder !== AUTHOR_ARCHIVE_FOLDER;
}

/**
 * Whether `route` is a later page (from 2, as the archive numbers one) of the index or of an author's archive of a
 * collection at `prefix`: one a series gives up when the collection lists more entries a page, and has again when it
 * lists fewer (#6384).
 */
export function isLaterArchivePage(prefix: string, route: string): boolean {
  return isLaterIndexPage(prefix, route) || (authorArchiveTail(prefix, route)?.page ?? 1) > 1;
}

/** Whether `route` is a later page (from 2, as the archive numbers one) of the index of a collection at `prefix`. */
export function isLaterIndexPage(prefix: string, route: string): boolean {
  return (
    route.toLowerCase().startsWith(prefix.toLowerCase()) &&
    /^page\/(?:[2-9]|[1-9]\d{1,8})\/$/.test(route.slice(prefix.length).toLowerCase())
  );
}

/**
 * Whether `route` is an address of a collection at `prefix` with these archive `folders` that its archive may give up
 * and an owner may keep working by hand while no archive page is there: a term's archive page, or a later page of the
 * index or an author's archive (#5734, #6384).
 */
export function isRetiringArchiveAddress(prefix: string, route: string, folders: readonly string[]): boolean {
  return (
    isTermArchiveAddress(prefix, route, folders) || (archivePathTail(prefix, route, folders) !== null && isLaterArchivePage(prefix, route))
  );
}

/**
 * The path after the collection's prefix in a possible generated archive address, for a collection with these archive
 * `folders` (archiveFolders of its settings; the built-in ones unless given). An author's slug may be in any script
 * an address part can be (`author/ана/`), as validateSegment has it.
 */
export function archivePathTail(prefix: string, route: string, folders: readonly string[] = ARCHIVE_FOLDERS): string | null {
  if (!route.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const tail = route.slice(prefix.length).toLowerCase();
  if (/^(?:page\/\d+\/)?$/.test(tail)) return route.slice(prefix.length);
  // An author's, read one way whatever script its slug is in.
  if (tail.startsWith(`${AUTHOR_ARCHIVE_FOLDER}/`))
    return folders.includes(AUTHOR_ARCHIVE_FOLDER) && authorArchiveTail(prefix, route) ? route.slice(prefix.length) : null;
  const m = /^([a-z0-9-]+)\/([^/]+)\/(?:page\/\d+\/)?$/.exec(tail);
  return m && m[1] !== 'page' && folders.includes(m[1]) && isTermId(m[2]) ? route.slice(prefix.length) : null;
}

/** The terms of one of a collection's groupings, by ID, in the order they are offered: only those a valid address can name. */
export function archiveTerms(collection: Collection, taxonomy: string): Array<{ id: string; label: string }> {
  const taxonomies = collection.settings?.taxonomies;
  const terms = taxonomies && Object.hasOwn(taxonomies, taxonomy) ? taxonomies[taxonomy]?.terms : undefined;
  if (!terms || typeof terms !== 'object') return [];
  return Object.keys(terms)
    .filter((id) => isTermId(id))
    .map((id) => ({ id, label: typeof terms[id]?.label === 'string' && terms[id].label.trim() ? terms[id].label.trim() : id }));
}

/**
 * The groupings of a collection whose terms can have archives, in the order their archives come: categories, tags,
 * then its own in the order it has them (see isArchiveGrouping).
 */
export function archiveGroupings(collection: Collection): string[] {
  const taxonomies = collection.settings?.taxonomies;
  if (!taxonomies || typeof taxonomies !== 'object') return [];
  const ids = Object.keys(taxonomies).filter((id) => isArchiveGrouping(id) && !!taxonomies[id] && typeof taxonomies[id] === 'object');
  return [
    ...ids.filter((id) => id === 'categories'),
    ...ids.filter((id) => id === 'tags'),
    ...ids.filter((id) => id !== 'categories' && id !== 'tags')
  ];
}

/** What a grouping is called: its own name, else its ID. */
export const groupingName = (collection: Collection | undefined, taxonomy: string): string => {
  const t =
    collection?.settings?.taxonomies && Object.hasOwn(collection.settings.taxonomies, taxonomy)
      ? collection.settings.taxonomies[taxonomy]
      : undefined;
  return typeof t?.label === 'string' && t.label.trim() ? t.label.trim() : taxonomy;
};

/**
 * Every archive page of the site, collections by ID, each one's index first, then its categories, its tags and its
 * other groupings' terms (archiveGroupings), each in the order they are offered, then its authors' by ID (#4333). A
 * collection's index always has its first page, even with nothing to list yet; a term's archive exists only while it
 * has a published entry, and an author's only while the author is in the site's directory, with a slug an address can
 * have, and a published entry of the collection credits them (a name written out in a byline has none). An entry
 * crediting several authors is listed in each one's archive, once. An archive page never takes an address something the website
 * has holds (a page, an entry, an old address kept working, another collection's own address, another archive page,
 * as a project made before archives or edited by hand may have): its series stops before it, so no Previous or Next
 * link leads somewhere else. A draft holds nothing here: the website leaves it out, and its archive page shows there.
 * Entries a collection's archive dates leave out on `today` (absent: the date the website is generated on) are listed
 * on none of its archive pages, while their own pages keep their addresses.
 */
export function archivePages(state: ProjectState, today?: string): ArchivePage[] {
  // Only what the website has holds an address: a draft (or an old address leading to one) is left out of it, so the
  // series is the same whether drafts are in the state or not, and an archive page shows where a draft is kept back.
  const homeId = state.site?.homePageId;
  const draftPage = (id: unknown) =>
    typeof id === 'string' && Object.hasOwn(state.pages ?? {}, id) && state.pages[id].draft === true && id !== homeId;
  const held = new Set<string>();
  for (const p of Object.values(state.pages ?? {})) if (typeof p?.route === 'string' && !draftPage(p.id)) held.add(p.route.toLowerCase());
  for (const e of siteEntries(state)) if (!isDraftEntry(e.entry)) held.add(e.route.toLowerCase());
  const kept: unknown = state.site?.redirects;
  for (const r of Array.isArray(kept) ? (kept as Array<{ from?: unknown; pageId?: unknown; entryId?: unknown }>) : []) {
    if (typeof r?.from !== 'string') continue;
    // Only an old address the website keeps: one leading to a published page or entry (not a draft, nor one that is gone).
    const page = typeof r.pageId === 'string' && Object.hasOwn(state.pages ?? {}, r.pageId) && !draftPage(r.pageId);
    const entry = typeof r.entryId === 'string' ? findEntry(state, r.entryId) : undefined;
    // One leading to another address holds nothing here: where it ends can be an archive page, and an archive page
    // takes its address instead (see shared/redirects.ts), so the series is the same with drafts or without.
    if (page || (entry && !isDraftEntry(entry.entry))) held.add(r.from.toLowerCase());
  }
  // Each collection's own address is its index's, whichever collection's series comes first.
  const indexes = new Set(
    Object.values(state.collections ?? {})
      .filter((c) => hasArchivePages(c?.settings))
      .map((c) => c?.settings?.route)
      .filter((r): r is string => typeof r === 'string')
      .map((r) => r.toLowerCase())
  );
  const out: ArchivePage[] = [];
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[id];
    const prefix: unknown = collection?.settings?.route;
    if (
      !collection?.entries ||
      collection.settings?.id !== id ||
      !hasArchivePages(collection.settings) ||
      typeof prefix !== 'string' ||
      prefix === '/' ||
      validateRoute(prefix)
    )
      continue;
    const size = archivePageSize(collection.settings);
    const all = archiveEntries(state, collection, today);
    const series = (which: ArchiveSeries, at: (n: number) => string, entries: EntryDoc[]) => {
      const wanted = Math.max(1, Math.ceil(entries.length / size));
      // The series ends before the first address something else holds.
      let pages = 0;
      const free = (route: string) =>
        !held.has(route.toLowerCase()) && (!indexes.has(route.toLowerCase()) || route.toLowerCase() === prefix.toLowerCase());
      while (pages < wanted && free(at(pages + 1))) pages++;
      for (let n = 1; n <= pages; n++) {
        const route = at(n);
        held.add(route.toLowerCase());
        out.push({
          collectionId: id,
          ...(which.term ? { term: which.term } : {}),
          ...(which.authorId ? { authorId: which.authorId } : {}),
          page: n,
          pages,
          route,
          ...(n > 1 ? { prev: at(n - 1) } : {}),
          ...(n < pages ? { next: at(n + 1) } : {}),
          entryIds: entries.slice((n - 1) * size, n * size).map((e) => e.id)
        });
      }
    };
    series({}, (n) => archiveRoute(prefix, undefined, n), all);
    if (hasTermArchives(collection.settings))
      for (const taxonomy of archiveGroupings(collection)) {
        // Group in one walk of the published entries, preserving the order of both terms and
        // entries. A repeated ID on an entry still lists it only once in that archive.
        const groups = new Map<string, EntryDoc[]>();
        for (const { id } of archiveTerms(collection, taxonomy)) groups.set(id, []);
        if (!groups.size) continue;
        for (const entry of all) {
          const ids = entryTermIds(entry, taxonomy);
          for (const id of ids.length > 1 ? new Set(ids) : ids) groups.get(id)?.push(entry);
        }
        for (const [term, listed] of groups) {
          const which = { taxonomy, id: term };
          if (listed.length) series({ term: which }, (n) => archiveRoute(prefix, which, n), listed);
        }
      }
    if (hasAuthorArchives(collection.settings)) {
      // Each author's entries in the collection's order, an entry once however often its byline names them.
      const authors = projectAuthors(state);
      const credited = new Map<string, EntryDoc[]>();
      for (const e of all)
        for (const authorId of new Set(entryAuthorIds(e))) {
          const slug: unknown = Object.hasOwn(authors, authorId) ? authors[authorId]?.slug : undefined;
          if (typeof slug !== 'string' || validateSegment(slug)) continue;
          const list = credited.get(authorId);
          if (list) list.push(e);
          else credited.set(authorId, [e]);
        }
      for (const authorId of [...credited.keys()].sort()) {
        const slug = authors[authorId].slug;
        series({ authorId }, (n) => authorArchiveRoute(prefix, slug, n), credited.get(authorId)!);
      }
    }
  }
  return out;
}

/**
 * Finds the term of a collection whose archive's first page is at an address (lowercase, without a query or section)
 * while no published entry its archives list (#4227: those its archive dates keep today) is filed under it, so the
 * archive is not there yet: it will be once one is (#2784). None
 * when the collection, its term archives, the grouping or the term is gone, when a published entry is filed under it
 * (whatever keeps its archive away then is a fault), or for any other address. Each collection's published terms are
 * worked out once, the first time it is asked about, so a long list of old addresses walks its entries once. A later
 * page waits too for an old address `from` of the same later page (`…/page/2/`, a renamed term's, #5734): the archive
 * had it before and will again; any other old address leading to one the archive may never have does not wait.
 */
export function termArchiveAwaiter(state: ProjectState): (collectionId: string, path: string, from?: string) => ArchiveTerm | undefined {
  const published = new Map<string, Set<string>>();
  const filed = (collection: Collection) => {
    let terms = published.get(collection.settings.id);
    if (terms) return terms;
    terms = new Set<string>();
    const kept = Object.values(collection.entries).filter((e) => !!e && typeof e === 'object' && !isDraftEntry(e));
    for (const e of datedArchiveEntries(state, collection, kept)) {
      if (!e.terms || typeof e.terms !== 'object') continue;
      // Only a term ID as hasTerm matches it: a hand-edited value of any other kind files the entry under nothing.
      for (const [taxonomy, ids] of Object.entries(e.terms))
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') terms.add(`${taxonomy}\n${id}`);
    }
    published.set(collection.settings.id, terms);
    return terms;
  };
  return (collectionId, path, from) => {
    const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
    const prefix: unknown = collection?.settings?.route;
    if (
      !collection?.entries ||
      typeof collection.entries !== 'object' ||
      collection.settings?.id !== collectionId ||
      !hasArchivePages(collection.settings) ||
      !hasTermArchives(collection.settings)
    )
      return undefined;
    if (typeof prefix !== 'string' || prefix === '/' || validateRoute(prefix)) return undefined;
    const later = from === undefined ? undefined : /\/page\/([2-9]|[1-9]\d{1,8})\/$/.exec(from.toLowerCase())?.[1];
    for (const taxonomy of archiveGroupings(collection)) {
      const at = termArchiveTail(prefix, path, taxonomy);
      if (!at || (at.page > 1 && String(at.page) !== later)) continue;
      const term = archiveTerms(collection, taxonomy).find(({ id }) => id === at.id);
      if (term) return filed(collection).has(`${taxonomy}\n${term.id}`) ? undefined : { taxonomy, id: term.id };
    }
    return undefined;
  };
}

/**
 * Finds the author of the site's directory whose archive in a collection has its first page at an address (lowercase,
 * without a query or section) while no published entry of the collection credits them, so the archive is not there
 * yet: it will be once one does (#4339), as a term's is (termArchiveAwaiter). None when the collection, its author
 * archives or the author is gone, when a published entry credits them, or for any other address.
 */
export function authorArchiveAwaiter(state: ProjectState): (collectionId: string, path: string) => string | undefined {
  const authors = projectAuthors(state);
  const published = new Map<string, Set<string>>();
  const credited = (collection: Collection) => {
    let ids = published.get(collection.settings.id);
    if (ids) return ids;
    ids = new Set<string>();
    for (const e of Object.values(collection.entries))
      if (e && typeof e === 'object' && !isDraftEntry(e)) for (const id of entryAuthorIds(e)) ids.add(id);
    published.set(collection.settings.id, ids);
    return ids;
  };
  return (collectionId, path) => {
    const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
    const prefix: unknown = collection?.settings?.route;
    if (
      !collection?.entries ||
      typeof collection.entries !== 'object' ||
      collection.settings?.id !== collectionId ||
      !hasAuthorArchives(collection.settings) ||
      typeof prefix !== 'string' ||
      prefix === '/' ||
      validateRoute(prefix)
    )
      return undefined;
    const at = authorArchiveTail(prefix, path);
    if (!at || at.page !== 1) return undefined;
    const author = Object.values(authors).find((a) => typeof a?.slug === 'string' && a.slug.toLowerCase() === at.slug);
    return author && !credited(collection).has(author.id) ? author.id : undefined;
  };
}

/** The key a term's archive is known by in termArchiveRoutes: its collection, grouping and ID. */
export const termArchiveKey = (collectionId: string, term: ArchiveTerm): string => `${collectionId}\n${term.taxonomy}\n${term.id}`;

/**
 * The address of the first page of every term's archive the website has, by termArchiveKey: a plain
 * record, so a cached run sees the same addresses as the same value.
 */
export function termArchiveRoutes(pages: readonly ArchivePage[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pages) if (p.term && p.page === 1) out[termArchiveKey(p.collectionId, p.term)] = p.route;
  return out;
}

/** The key an author's archive is known by in authorArchiveRoutes: its collection and the author's ID. */
export const authorArchiveKey = (collectionId: string, authorId: string): string => `${collectionId}\n${authorId}`;

/**
 * The address of the first page of every author's archive the website has (#4338), by authorArchiveKey: a plain record,
 * so a cached run sees the same addresses as the same value.
 */
export function authorArchiveRoutes(pages: readonly ArchivePage[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pages) if (p.authorId && p.page === 1) out[authorArchiveKey(p.collectionId, p.authorId)] = p.route;
  return out;
}

/** Wording with each `{name}` it has a value for filled in, in one pass, so a value is written as it is ("{site}", "$&"). */
export const fillWords = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : m));

/** Text the author set, when there is any beyond spaces. */
const ownText = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');

/**
 * What an index (no `term`) or a term's archive says of itself when the author has not said: an index the site's
 * description, else a sentence naming the collection and the site; a term a sentence naming it (and its grouping, for
 * one of the collection's own), the collection and the site, in the collection's language (the site's name and
 * description in it too, shared/site-text.ts).
 */
export function defaultArchiveDescription(
  state: Pick<ProjectState, 'site' | 'pages' | 'collections' | 'authors'>,
  collectionId: string,
  term?: ArchiveTerm,
  authorId?: string
): string {
  const site = state.site;
  const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  const language = collectionLanguage(state, collection?.settings);
  const words = visitorTextFor(site, language);
  const fills = { collection: ownText(collection?.settings?.name) || collectionId, site: siteNameIn(site, language) };
  if (authorId) return fillWords(words.archiveAuthorDescription, { ...fills, author: archiveAuthorName(state, authorId) });
  if (!term) return ownText(siteDescriptionIn(site, language)) || fillWords(words.archiveDescription, fills);
  const found = collection ? archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id) : undefined;
  const label = found?.label ?? term.id;
  if (term.taxonomy === 'tags') return fillWords(words.archiveTagDescription, { ...fills, tag: label });
  if (term.taxonomy === 'categories') return fillWords(words.archiveCategoryDescription, { ...fills, category: label });
  return fillWords(words.archiveTermDescription, { ...fills, term: label, grouping: groupingName(collection, term.taxonomy) });
}

/**
 * What a term's or an author's archive is called in search results and browser tabs when the author has not said, before
 * the site's name: a phrase naming its collection too ("Episodes tagged Ada Renner"), from the `words` of its language, so
 * it is told apart from an entry of that name and from another collection's archive of the same term (#5949). An index
 * is called by its collection's name.
 */
function defaultArchiveTitle(
  words: VisitorText,
  collection: Collection | undefined,
  { collectionId, term, authorId }: Pick<ArchivePage, 'collectionId' | 'term' | 'authorId'>,
  heading: string
): string {
  const fills = { collection: ownText(collection?.settings?.name) || collectionId };
  if (authorId) return fillWords(words.archiveAuthorTitle, { ...fills, author: heading });
  if (!term) return heading;
  if (term.taxonomy === 'tags') return fillWords(words.archiveTagTitle, { ...fills, tag: heading });
  if (term.taxonomy === 'categories') return fillWords(words.archiveCategoryTitle, { ...fills, category: heading });
  return fillWords(words.archiveTermTitle, { ...fills, term: heading, grouping: groupingName(collection, term.taxonomy) });
}

/**
 * The search title an index (no `term`) or a term's archive has of its own, trimmed; empty when it has none and the
 * website writes one for it. An author's archive has none.
 */
export function ownArchiveTitle(state: Pick<ProjectState, 'collections'>, collectionId: string, term?: ArchiveTerm): string {
  const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  if (!collection) return '';
  if (!term) return ownText(collection.settings?.seoTitle);
  const found = archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id);
  return found ? ownText(collection.settings.taxonomies[term.taxonomy].terms[found.id]?.seoTitle) : '';
}

/** The name an author's archive is headed with (#4333): the author's as the directory has it, else their ID. */
export function archiveAuthorName(state: Pick<ProjectState, 'authors'>, authorId: string): string {
  const authors = projectAuthors(state);
  return (Object.hasOwn(authors, authorId) && ownText(authors[authorId]?.name).replace(/\s+/g, ' ')) || authorId;
}

/** Whether an archive asks search engines not to list it, by its term's own setting. An index has no such setting. */
export function archiveNoindex(state: Pick<ProjectState, 'collections'>, archive: Pick<ArchivePage, 'collectionId' | 'term'>): boolean {
  const term = archive.term;
  if (!term) return false;
  const collection = Object.hasOwn(state.collections ?? {}, archive.collectionId) ? state.collections[archive.collectionId] : undefined;
  const found = collection ? archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id) : undefined;
  const stored = found ? collection!.settings.taxonomies?.[term.taxonomy]?.terms?.[found.id] : undefined;
  return stored?.noindex === true;
}

/**
 * What one archive page is called and says of itself, in the site's language: its heading (the collection's name, the
 * term's or the author's), its name in a trail (the heading, then its page number after the first), its browser title (its
 * own whole, as a page's is, else the default naming its collection and the site's name, defaultArchiveTitle; either with
 * the page number after the first), and its description for search engines and link previews: the collection's or the
 * term's own, else the default (defaultArchiveDescription), with where it comes from. Every page of a series says the
 * same.
 */
export function archiveWords(
  state: Pick<ProjectState, 'site' | 'pages' | 'collections' | 'authors'>,
  archive: Pick<ArchivePage, 'collectionId' | 'term' | 'authorId' | 'page' | 'pages'>
): {
  heading: string;
  name: string;
  title: string;
  description: string;
  descriptionSource: SeoDescriptionSource;
} {
  const site = state.site;
  const collection = Object.hasOwn(state.collections ?? {}, archive.collectionId) ? state.collections[archive.collectionId] : undefined;
  const language = collectionLanguage(state, collection?.settings);
  const words = visitorTextFor(site, language);
  const settings = collection?.settings;
  const term = archive.term;
  const authorId = archive.authorId;
  const found = term && collection ? archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id) : undefined;
  const heading = authorId
    ? archiveAuthorName(state, authorId)
    : term
      ? (found?.label ?? term.id)
      : ownText(settings?.name) || archive.collectionId;
  // The author's wording for the page number tells the pages apart only while it says the number; else the built-in one does.
  const pageOf = words.archivePageOf.includes('{page}') ? words.archivePageOf : builtInVisitorText(language).archivePageOf;
  const numbered = archive.page > 1 ? ` – ${fillWords(pageOf, { page: archive.page, count: archive.pages })}` : '';
  const ownTitle = authorId ? '' : ownArchiveTitle(state, archive.collectionId, term);
  // An author's archive says what the default does: the author's bio is on the page itself.
  const own = authorId
    ? ''
    : term
      ? found
        ? ownText(settings!.taxonomies[term.taxonomy].terms[found.id]?.description)
        : ''
      : ownText(settings?.description);
  return {
    heading,
    name: `${heading}${numbered}`,
    title: ownTitle
      ? `${ownTitle}${numbered}`
      : `${defaultArchiveTitle(words, collection, archive, heading)}${numbered} · ${siteNameIn(site, language)}`,
    description: own || defaultArchiveDescription(state, archive.collectionId, term, authorId),
    // As defaultArchiveDescription chooses: an index shows the site's description when there is one.
    descriptionSource: own ? 'own' : !term && !authorId && ownText(siteDescriptionIn(site, language)) ? 'site' : 'written'
  };
}

/**
 * The address of each collection's index (the first page of its list of entries), by collection ID, for the
 * collections whose index the website has: a link to a collection (`{ type: 'collection' }`) goes there, and a link
 * to one without an index (data only, entry pages alone, or its address held by something else) shows its words alone.
 */
export function collectionIndexRoutes(state: ProjectState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of archivePages(state)) if (isIndexArchive(p) && p.page === 1) out[p.collectionId] = p.route;
  return out;
}

/**
 * Where a link shown on a page goes when it goes to an entry's page, a term's archive or a library file it downloads,
 * by that address in lowercase: how text edited on the page reads those links back (see linkFromTarget). A page or an
 * index at the same address is read as that first.
 */
export function linkRoutes(state: ProjectState): RichRoutes {
  const out: RichRoutes = {};
  // A download (#3876) as the site writes it (generator resolveLink): its file under /assets/, read as linkFromTarget
  // reads a path, with a closing slash.
  for (const a of Object.values(state.assets?.assets ?? {})) {
    if (isLinkedFileKind(a?.kind) && typeof a.file === 'string' && a.file.startsWith('static/assets/'))
      out[`/${a.file.slice('static/'.length)}/`.toLowerCase()] = { type: 'document', target: a.id };
  }
  for (const e of siteEntries(state)) out[e.route.toLowerCase()] = { type: 'entry', target: e.entry.id };
  for (const p of archivePages(state)) {
    const at = p.route.toLowerCase();
    if (p.term && p.page === 1 && !Object.hasOwn(out, at)) out[at] = { type: 'collection', target: p.collectionId, term: { ...p.term } };
    // An author's (#4339), read back the same way.
    else if (p.authorId && p.page === 1 && !Object.hasOwn(out, at))
      out[at] = { type: 'collection', target: p.collectionId, authorId: p.authorId };
  }
  if (isShopifyConnection(state.site.shopify)) out[STOREFRONT_LINK_PREFIX] = { type: 'storefront', target: 'shop' };
  return out;
}

/**
 * Whether a page shows a link as one, reading it back by its address (see linkRoutes): false for a link to an entry
 * with no page of its own, to a page a redesign left behind (shared/former-pages.ts), to a term's archive the website has not got, to a storefront without a store, or to a feed it has not got (as `hasFeed` says: generator/rss.ts siteFeedGap), which the page shows as words alone.
 */
export function linkShown(state: ProjectState, hasFeed: () => boolean = () => true): (link: LinkValue) => boolean {
  const routes = Object.values(linkRoutes(state));
  const entries = new Set(routes.flatMap((l) => (l.type === 'entry' ? [l.target] : [])));
  const terms = new Set(
    routes.flatMap((l) => (l.term ? [termArchiveKey(l.target, l.term)] : l.authorId ? [authorArchiveKey(l.target, l.authorId)] : []))
  );
  // And a link to the site's feed while the site has none (#3139).
  let feed: boolean | undefined;
  return (l) =>
    l.type === 'entry'
      ? entries.has(l.target)
      : l.type === 'collection' && l.term
        ? terms.has(termArchiveKey(l.target, l.term))
        : l.type === 'collection' && l.authorId
          ? terms.has(authorArchiveKey(l.target, l.authorId))
          : l.type === 'feed'
            ? (feed ??= hasFeed())
            : l.type === 'storefront'
              ? isShopifyConnection(state.site.shopify)
              : l.type !== 'page' || !formerPage(state, l.target);
}

/** The collections a link can go to the index of, by ID, each with its name and its index's address. */
export function linkableIndexes(state: ProjectState): Array<{ id: string; name: string; route: string }> {
  const routes = collectionIndexRoutes(state);
  return Object.keys(routes)
    .sort()
    .map((id) => ({
      id,
      name:
        typeof state.collections[id]?.settings?.name === 'string' && state.collections[id].settings.name.trim()
          ? state.collections[id].settings.name.trim()
          : id,
      route: routes[id]
    }));
}

/** The archive pages an export of `live` (the published project) delivers, by address and collection, for its record (#3093). */
export function deliveredArchives(live: ProjectState, today?: string): Array<{ collectionId: string; route: string; authorId?: string }> {
  return archivePages(live, today).map((p) => ({
    collectionId: p.collectionId,
    route: p.route,
    ...(p.authorId ? { authorId: p.authorId } : {})
  }));
}
