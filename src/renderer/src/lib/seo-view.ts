/**
 * The SEO view (#700): a workspace opened from the rail that takes the canvas's place, as the post writer does, where
 * the author chooses one of the site's documents (a page, a collection entry, or a collection's index or a term's
 * archive) to work on how it reads in search results and link previews. Plain functions over the project,
 * tested without a renderer; the view and its list call them.
 */
import type { SeoSubject } from '@shared/seo';
import type { Collection, EntryDoc, ProjectState } from '@shared/types';
import { entryRoute, orderedEntries } from '@shared/collections';
import { archivePages, archiveWords, groupingName, sameTerm, type ArchivePage, type ArchiveTerm } from '@shared/archives';
import { publishedState } from '@generator/index';
import { readableState } from '@engine/readable-state';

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
  s.kind === 'page' ? `page:${s.pageId}` : s.kind === 'entry' ? `entry:${s.collectionId}:${s.entryId}` : `archive:${s.collectionId}${s.term ? `:${s.term.taxonomy}:${s.term.id}` : ''}`;

export const sameSubject = (a: SeoViewSubject | null | undefined, b: SeoViewSubject | null | undefined): boolean => !!a && !!b && seoSubjectKey(a) === seoSubjectKey(b);

const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined => (record && Object.hasOwn(record, id) ? record[id] : undefined);

const titled = (title: unknown, fallback: string) => (typeof title === 'string' && title.trim() ? title : fallback);

function pageDocument(state: ProjectState, pageId: string): SeoDocument | undefined {
  const page = own(state.pages, pageId);
  if (!page || typeof page !== 'object') return undefined;
  const home = pageId === state.site.homePageId;
  return { subject: { kind: 'page', pageId }, key: `page:${pageId}`, title: titled(page.title, 'Untitled page'), address: home ? '/' : page.route, draft: page.draft === true && !home, home };
}

/** Undefined for an entry with no page of its own (see pagesPrefix): nothing of it reaches search results. */
function entryDocument(collection: Collection, entry: EntryDoc): SeoDocument | undefined {
  const address = entryRoute(collection, entry);
  if (address === undefined) return undefined;
  const subject: SeoSubject = { kind: 'entry', collectionId: collection.settings.id, entryId: entry.id };
  return { subject, key: seoSubjectKey(subject), title: titled(entry.title, 'Untitled'), address, draft: entry.draft !== false, home: false };
}

const archivesByState = new WeakMap<ProjectState, ArchivePage[]>();

/**
 * The first page of every archive series the website publishes (each collection's index, each term's archive), in the website's order, worked out once per saved state: drafts are left out as the website leaves them out.
 */
function publishedArchives(state: ProjectState): ArchivePage[] {
  let found = archivesByState.get(state);
  if (!found) {
    try {
      // Read as the overview and the audit read it: a record too damaged to read (a page with no address) never hides the rest.
      found = archivePages(publishedState(readableState(state))).filter((p) => p.page === 1);
    } catch {
      // A project too damaged to work out its archives (written by hand) lists its pages and entries still.
      found = [];
    }
    archivesByState.set(state, found);
  }
  return found;
}

function archiveDocument(state: ProjectState, archive: ArchivePage): SeoDocument {
  const subject: ArchiveViewSubject = { kind: 'archive', collectionId: archive.collectionId, ...(archive.term ? { term: archive.term } : {}) };
  return { subject, key: seoSubjectKey(subject), title: archiveWords(state, archive).heading, address: archive.route, draft: false, home: false, archive, archiveKind: archiveKind(state, subject) };
}

/**
 * The description an archive's collection (its index) or term (a term's archive) has of its own, which
 * search results and link previews show for it; empty when it has none and the website writes one for it.
 */
export function archiveOwnDescription(state: ProjectState, subject: ArchiveViewSubject): string {
  const settings = own(state.collections, subject.collectionId)?.settings;
  const value = subject.term ? own(own(settings?.taxonomies, subject.term.taxonomy)?.terms, subject.term.id)?.description : settings?.description;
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
