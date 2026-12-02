/**
 * The Content workspace's own list of a collection's entries, in the writer's place while none is open: what it shows
 * for a find and a status filter, and what it says. Plain functions over the collection, tested without a renderer; the
 * rows and counts are the Content sidebar's own (lib/posts postRows, postCounts), so both lists find the same entries.
 */
import type { Collection } from '@shared/types';
import { POSTS_COLLECTION_ID } from '@shared/collections';
import { postCounts, postRows, type PostRow, type PostSort, type PostStatus } from './posts';
import { entriesCount, entryNounLower, isArticleCollection, isReadOnlyCollection, pluralNoun } from './content';

/** What the list shows for a find and a status filter. */
export interface EntryListView {
  /** The entries found and kept by the filter, in the list's order. */
  rows: PostRow[];
  /** Each status filter's count, of the entries the find leaves (so a filter never promises more than it shows). */
  counts: Record<PostStatus, number>;
  /** The whole collection's counts, whatever is found. */
  totals: Record<PostStatus, number>;
  /** Whether the status filter is offered: the collection has drafts, or one is chosen. */
  showStatus: boolean;
  /** Whether a find or a filter narrows the list. */
  filtered: boolean;
}

/** The list's order: an article collection's newest first, as a blog reads; a record collection's own order. */
export const entryListSort = (collection: Collection): PostSort => (isArticleCollection(collection) ? 'newest' : 'order');

/**
 * The collection's entries that match `query` (their title, address, byline, excerpt, text, groupings or fields, as the
 * sidebar's find reads them) and `status`. `collections` are the project's, for the entries a reference field names.
 */
export function entryListView(collection: Collection, query: string, status: PostStatus, collections: Record<string, Collection> = {}): EntryListView {
  const sort = entryListSort(collection);
  const finding = !!query.trim();
  const totals = postCounts(collection);
  const kept = finding ? postRows(collection, query, sort, {}, collections) : null;
  const counts = kept
    ? (() => {
        const drafts = kept.filter((r) => r.draft).length;
        return { all: kept.length, published: kept.length - drafts, drafts };
      })()
    : totals;
  const rows = kept && status === 'all' ? kept : postRows(collection, query, sort, { status }, collections);
  return { rows, counts, totals, showStatus: totals.drafts > 0 || status !== 'all', filtered: finding || status !== 'all' };
}

/** The line under the list's heading: how many entries, and how many of them are drafts ("12 team members · 3 drafts"). */
export function entryListCountLine(collection: Collection, totals: Record<PostStatus, number>): string {
  const all = entriesCount(collection, totals.all);
  if (!totals.drafts || !totals.all) return all;
  return totals.drafts === totals.all ? `${all} · ${totals.all === 1 ? 'a draft' : 'all drafts'}` : `${all} · ${totals.drafts} ${totals.drafts === 1 ? 'draft' : 'drafts'}`;
}

/** What the list says when its find and filter leave nothing, naming what was asked for. */
export function entryListNoMatch(collection: Collection, query: string, status: PostStatus): string {
  const plural = pluralNoun(entryNounLower(collection));
  const q = query.trim();
  const kind = status === 'drafts' ? `draft ${plural}` : status === 'published' ? `published ${plural}` : plural;
  return q ? `No ${kind} match “${q}”.` : `No ${kind} yet.`;
}

/** The heading of an empty collection's list ("No team members yet"). */
export const emptyCollectionTitle = (collection: Collection) => `No ${pluralNoun(entryNounLower(collection))} yet`;

/**
 * What an empty collection's list says under its heading: its first entry (with the verb its own button uses), to come
 * from its source when it is synced or connected to one (`fromSource`: before its first sync, too), or to come from someone else to a person who can't add one (`canAdd`: a live
 * session's viewer, a project open read-only).
 */
export function emptyCollectionNote(collection: Collection, canAdd = true, fromSource = isReadOnlyCollection(collection)): string {
  const noun = entryNounLower(collection);
  if (fromSource) return `These ${pluralNoun(noun)} come from an outside source, and show here once it syncs.`;
  if (!canAdd) return `${pluralNoun(noun).replace(/^./, (c) => c.toUpperCase())} show here once they are added.`;
  return `${collection.settings.id === POSTS_COLLECTION_ID ? 'Write' : 'Add'} the first ${noun}, and it shows here.`;
}
