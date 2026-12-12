/**
 * The SEO view (#700): a workspace opened from the rail that takes the canvas's place, as the post writer does, where
 * the author chooses one of the site's documents (a page, a collection entry, or a collection's index or a term's
 * archive) to work on how it reads in search results and link previews. Plain functions over the project,
 * tested without a renderer; the view and its list call them.
 */
import type { SeoSubject } from '@shared/seo';
import type { Collection, EntryDoc, ProjectState } from '@shared/types';
import { entryRoute, isScheduledEntry, orderedEntries } from '@shared/collections';
import { archivePages, archiveWords, groupingName, sameTerm, type ArchivePage, type ArchiveTerm } from '@shared/archives';
import { eachStateDay } from '@shared/generation-day';
import { publishedState } from '@engine/published-state';
import { readableState } from '@engine/readable-state';
import { readablePath } from '@shared/routes';
import { fold } from '@shared/fold';
import { walkTimed } from '@shared/perf-walks';

/**
 * A collection's index, or a term's archive (shared/archives.ts), as the view lists it: one row for its
 * whole series, by its first page. It has no settings of its own: its words come from its collection or term.
 */
export type ArchiveViewSubject = { kind: 'archive'; collectionId: string; term?: ArchiveTerm };

/** What the view can have chosen: a page or an entry (a document with settings of its own), or an archive. */
export type SeoViewSubject = SeoSubject | ArchiveViewSubject;

/** One document the view lists: what it is, its title and the address it is published at. */
export interface SeoDocument {
  subject: SeoViewSubject;
  /** Tells documents apart in a list (seoSubjectKey). */
  key: string;
  title: string;
  /** `/` for the home page, a page's route, or an entry's collection address and slug. */
  address: string;
  /** Left out of the website: a draft page (never Home) or a draft entry. */
  draft: boolean;
  /**
   * Out of drafts but left out of the website until its scheduled time (#5504): an entry only. Said as Scheduled, never
   * as Hidden, which is for a document asked to be left out of search.
   */
  scheduled?: boolean;
  /** A scheduled entry's stored time (`publishAt`), so what it says of it names the moment the writer does. */
  publishAt?: string;
  home: boolean;
  /** An archive's first page, as the website publishes it; absent for a page or an entry. */
  archive?: ArchivePage;
  /** What an archive is of, in a word or two: "Index", "Category", "Tag", or the name of another grouping. */
  archiveKind?: string;
}

/** What an archive is of, in a word or two: a collection's index, a category's or a tag's, or another grouping's term's (its name). */
export function archiveKind(state: Pick<ProjectState, 'collections'>, subject: ArchiveViewSubject): string {
  const term = subject.term;
  if (!term) return 'Index';
  if (term.taxonomy === 'categories') return 'Category';
  if (term.taxonomy === 'tags') return 'Tag';
  return groupingName(own(state.collections, subject.collectionId), term.taxonomy);
}

/** The site's pages, or one collection's entries, as the view lists them. */
export interface SeoDocumentGroup {
  /** `pages`, or `collection-` and the collection's ID (a collection may be called "pages"). */
  id: string;
  label: string;
  documents: SeoDocument[];
}

/** A stable key for a document, unique across pages, entries and archives. */
export const seoSubjectKey = (s: SeoViewSubject): string =>
  s.kind === 'page'
    ? `page:${s.pageId}`
    : s.kind === 'entry'
      ? `entry:${s.collectionId}:${s.entryId}`
      : `archive:${s.collectionId}${s.term ? `:${s.term.taxonomy}:${s.term.id}` : ''}`;

export const sameSubject = (a: SeoViewSubject | null | undefined, b: SeoViewSubject | null | undefined): boolean =>
  !!a && !!b && seoSubjectKey(a) === seoSubjectKey(b);

const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined =>
  record && Object.hasOwn(record, id) ? record[id] : undefined;

const titled = (title: unknown, fallback: string) => (typeof title === 'string' && title.trim() ? title : fallback);

function pageDocument(state: ProjectState, pageId: string): SeoDocument | undefined {
  const page = own(state.pages, pageId);
  if (!page || typeof page !== 'object') return undefined;
  const home = pageId === state.site.homePageId;
  return {
    subject: { kind: 'page', pageId },
    key: `page:${pageId}`,
    title: titled(page.title, 'Untitled page'),
    address: home ? '/' : page.route,
    draft: page.draft === true && !home,
    home
  };
}

/** Undefined for an entry with no page of its own (see pagesPrefix): nothing of it reaches search results. */
function entryDocument(collection: Collection, entry: EntryDoc): SeoDocument | undefined {
  const address = entryRoute(collection, entry);
  if (address === undefined) return undefined;
  const subject: SeoSubject = { kind: 'entry', collectionId: collection.settings.id, entryId: entry.id };
  return {
    subject,
    key: seoSubjectKey(subject),
    title: titled(entry.title, 'Untitled'),
    address,
    draft: entry.draft !== false,
    scheduled: isScheduledEntry(entry),
    ...(isScheduledEntry(entry) ? { publishAt: entry.publishAt } : {}),
    home: false
  };
}

/**
 * Kept for each state, day and scheduled moment (eachStateDay): an index listing entries by date (#4227) has other
 * archives on another day, and a category's archive starts once its first scheduled entry's time has come (#5504).
 */
const archivesByState = eachStateDay<ArchivePage[]>();

/**
 * The first page of every archive series the website publishes (each collection's index, each term's archive), in the website's order, worked out once per saved state: drafts are left out as the website leaves them out.
 * An author's archive (#4333) says what its author's profile says, which the view has no settings for, and is not listed.
 */
function publishedArchives(state: ProjectState): ArchivePage[] {
  return archivesByState(state, () => {
    try {
      // Read as the overview and the audit read it: a record too damaged to read (a page with no address) never hides the rest.
      return archivePages(publishedState(readableState(state))).filter((p) => p.page === 1 && !p.authorId);
    } catch {
      // A project too damaged to work out its archives (written by hand) lists its pages and entries still.
      return [];
    }
  });
}

function archiveDocument(state: ProjectState, archive: ArchivePage): SeoDocument {
  const subject: ArchiveViewSubject = {
    kind: 'archive',
    collectionId: archive.collectionId,
    ...(archive.term ? { term: archive.term } : {})
  };
  return {
    subject,
    key: seoSubjectKey(subject),
    title: archiveWords(state, archive).heading,
    address: archive.route,
    draft: false,
    home: false,
    archive,
    archiveKind: archiveKind(state, subject)
  };
}

/**
 * The description an archive's collection (its index) or term (a term's archive) has of its own, which
 * search results and link previews show for it; empty when it has none and the website writes one for it.
 */
export function archiveOwnDescription(state: ProjectState, subject: ArchiveViewSubject): string {
  const settings = own(state.collections, subject.collectionId)?.settings;
  const value = subject.term
    ? own(own(settings?.taxonomies, subject.term.taxonomy)?.terms, subject.term.id)?.description
    : settings?.description;
  return typeof value === 'string' ? value.trim() : '';
}

/** The collections whose entries the view lists, by ID: each one's settings name its own ID. */
function listedCollections(state: ProjectState): Collection[] {
  const all = state.collections ?? {};
  return Object.keys(all)
    .sort()
    .flatMap((id) => {
      const c = all[id];
      return c && c.entries && typeof c.entries === 'object' && c.settings?.id === id ? [c] : [];
    });
}

/**
 * Every document of the site the view lists: the pages first, in the site's page order, then each collection's
 * published index and term archives, then its entries in the collection's own order, drafts included. A
 * collection with no index, no archives and no entries with pages of their own is left out.
 */
export function seoDocuments(state: ProjectState): SeoDocumentGroup[] {
  return walkTimed('seoDocuments', () => documentsOf(state));
}

function documentsOf(state: ProjectState): SeoDocumentGroup[] {
  const pages = state.site.pageOrder.flatMap((id) => pageDocument(state, id) ?? []);
  const groups: SeoDocumentGroup[] = [{ id: 'pages', label: 'Pages', documents: pages }];
  const archives = publishedArchives(state);
  for (const c of listedCollections(state)) {
    const documents = [
      ...archives.filter((a) => a.collectionId === c.settings.id).map((a) => archiveDocument(state, a)),
      ...orderedEntries(c)
        .filter((e) => !!e && typeof e === 'object')
        .flatMap((e) => entryDocument(c, e) ?? [])
    ];
    if (documents.length) groups.push({ id: `collection-${c.settings.id}`, label: titled(c.settings.name, c.settings.id), documents });
  }
  return groups;
}

/** The document a subject names, while the project still has it; undefined once it is gone (deleted, undone away). */
export function seoDocument(state: ProjectState | null | undefined, subject: SeoViewSubject | null | undefined): SeoDocument | undefined {
  if (!state || !subject) return undefined;
  if (subject.kind === 'page') return pageDocument(state, subject.pageId);
  if (subject.kind === 'archive') {
    const archive = publishedArchives(state).find((a) => a.collectionId === subject.collectionId && sameTerm(a.term, subject.term));
    return archive ? archiveDocument(state, archive) : undefined;
  }
  const c = own(state.collections, subject.collectionId);
  const e = c && c.settings?.id === subject.collectionId ? own(c.entries, subject.entryId) : undefined;
  return c && e && typeof e === 'object' ? entryDocument(c, e) : undefined;
}

/**
 * The SEO view's choice kept valid with a new copy of the project, in the same update as the snapshot: a document that
 * went (deleted, undone away, removed outside the app) is let go, so the view falls back to none chosen and a Redo that
 * brings it back never chooses it again on its own.
 */
export function keepSeoSubject(state: ProjectState, subject: SeoViewSubject | null): { seoSubject?: null } {
  return subject && !seoDocument(state, subject) ? { seoSubject: null } : {};
}

/**
 * What the SEO view's list and overview are narrowed to: words of a title or address, and a kind of document or one
 * collection (`collection:<id>`). Kept with the opening it was typed in (`workspaceKey`), so another project starts
 * with everything listed.
 */
export interface SeoFilter {
  workspaceKey: string;
  query: string;
  scope: string;
}

/** The kinds a list can be narrowed to, beside "all" and each collection. */
export const SEO_KIND_SCOPES = [
  { value: 'pages', label: 'Pages' },
  { value: 'entries', label: 'Entries' },
  { value: 'indexes', label: 'Collection indexes' },
  { value: 'terms', label: 'Term archives' }
] as const;

const COLLECTION_SCOPE = 'collection:';

/** The collections a list can be narrowed to: those with a document in it, as the list groups them. */
export function seoCollectionScopes(groups: readonly SeoDocumentGroup[]): Array<{ value: string; label: string }> {
  return groups.flatMap((g) => {
    const first = g.documents[0]?.subject;
    return first && first.kind !== 'page' ? [{ value: `${COLLECTION_SCOPE}${first.collectionId}`, label: g.label }] : [];
  });
}

/**
 * The filter as it applies to this opening of this project, whose documents the list groups as `groups` (null while
 * they are worked out): a collection gone since it was chosen narrows nothing.
 */
export function seoFilterFor(
  filter: SeoFilter | null,
  workspaceKey: string | undefined,
  groups: readonly SeoDocumentGroup[] | null
): { query: string; scope: string } {
  if (!filter || filter.workspaceKey !== workspaceKey) return { query: '', scope: 'all' };
  const gone = !!groups && filter.scope.startsWith(COLLECTION_SCOPE) && !seoCollectionScopes(groups).some((c) => c.value === filter.scope);
  return { query: filter.query, scope: gone ? 'all' : filter.scope };
}

export const seoFiltering = (f: { query: string; scope: string }) => !!f.query.trim() || f.scope !== 'all';

/** Whether a document is among what the filter shows: its kind or collection, and every word typed in its title or address. */
export function seoMatches(doc: { subject: SeoViewSubject; title: string; address: string }, f: { query: string; scope: string }): boolean {
  const s = doc.subject;
  if (f.scope === 'pages' && s.kind !== 'page') return false;
  if (f.scope === 'entries' && s.kind !== 'entry') return false;
  if (f.scope === 'indexes' && !(s.kind === 'archive' && !s.term)) return false;
  if (f.scope === 'terms' && !(s.kind === 'archive' && s.term)) return false;
  if (f.scope.startsWith(COLLECTION_SCOPE) && !(s.kind !== 'page' && `${COLLECTION_SCOPE}${s.collectionId}` === f.scope)) return false;
  // An address copied from a browser may be percent-encoded: both sides are read as they are written.
  const hay = fold(`${doc.title} ${readablePath(doc.address)}`);
  return fold(readablePath(f.query))
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** What the view calls its documents: pages and posts once the site has a collection, pages while it has none (#4111). */
export const docWords = (state: Pick<ProjectState, 'collections'>) =>
  Object.keys(state.collections).length
    ? { one: 'page or post', many: 'pages and posts', any: 'pages or posts' }
    : { one: 'page', many: 'pages', any: 'pages' };
