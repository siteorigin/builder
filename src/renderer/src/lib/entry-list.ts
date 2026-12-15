/**
 * The Content workspace's own list of a collection's entries, in the writer's place while none is open: what it shows
 * for a find and a status filter, and what it says. Plain functions over the collection, tested without a renderer; the
 * rows and counts are the Content sidebar's own (lib/posts postRows, postCounts), so both lists find the same entries.
 */
import type { Collection, ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID, collectionKind } from '@shared/collections';
import { postCounts, postRows, rowCounts, type PostGrouping, type PostRow, type PostSort, type PostStatus } from './posts';
import { entriesCount, entryNounLower, isArticleCollection, isReadOnlyCollection, pluralNoun } from '@shared/content';
import { sourceOfCollection } from '@shared/sources';
import { importOffer } from '@pipeline/content-import';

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
  /** How many entries the find matches in the whole collection, whatever the status and term (all of them unfound). */
  found: number;
}

/** The list's order: an article collection's newest first, as a blog reads; a record collection's own order. */
export const entryListSort = (collection: Collection): PostSort => (isArticleCollection(collection) ? 'newest' : 'order');

/**
 * The collection's entries that match `query` (their title, address, byline, excerpt, text, groupings or fields, as the
 * sidebar's find reads them), `status` and the terms chosen in `groupings`, all of them (the working set, #5910, #6199).
 * `collections` are the project's, for the entries a reference field names, and `directory` its author directory, for
 * the names a byline credits.
 */
export function entryListView(
  collection: Collection,
  query: string,
  status: PostStatus,
  collections: Record<string, Collection> = {},
  directory: Pick<ProjectState, 'authors'> = {},
  groupings: readonly PostGrouping[] = [],
  // Records keep their own order, but under Scheduled the next release leads, as in a collection of articles (#6009).
  sort: PostSort = status === 'scheduled' ? 'newest' : entryListSort(collection)
): EntryListView {
  const finding = !!query.trim();
  const totals = postCounts(collection);
  const filed = groupings.length > 0;
  // What the words and the terms leave, whatever the status: what each status filter counts.
  const kept = finding || filed ? postRows(collection, query, sort, { groupings }, collections, directory) : null;
  const counts = kept ? rowCounts(kept) : totals;
  const rows = kept && status === 'all' ? kept : postRows(collection, query, sort, { status, groupings }, collections, directory);
  const showStatus = totals.drafts > 0 || totals.scheduled > 0 || status !== 'all';
  // How many the find matches in the whole collection, whatever the status and terms: whether a no-match is the find's.
  const found = !finding ? totals.all : filed ? postRows(collection, query, sort, {}, collections, directory).length : kept!.length;
  return { rows, counts, totals, showStatus, filtered: finding || status !== 'all' || filed, found };
}

/** The line under the list's heading: how many entries, and how many of them are drafts ("12 team members, including 3 drafts"). */
export function entryListCountLine(collection: Collection, totals: Record<PostStatus, number>): string {
  const all = entriesCount(collection, totals.all);
  if (!totals.drafts || !totals.all) return all;
  return totals.drafts === totals.all
    ? `${all}, ${totals.all === 1 ? 'a draft' : 'all drafts'}`
    : `${all}, including ${totals.drafts} ${totals.drafts === 1 ? 'draft' : 'drafts'}`;
}

/**
 * The entries a status filter keeps, in the collection's own noun ("draft team members", "ready posts"): Ready, as the
 * filter names it, since out of drafts is not yet on the website.
 */
function statusKind(collection: Collection, status: PostStatus, n = 2): string {
  const noun = entryNounLower(collection);
  const kind = n === 1 ? noun : pluralNoun(noun);
  return status === 'drafts'
    ? `draft ${kind}`
    : status === 'published'
      ? `ready ${kind}`
      : status === 'scheduled'
        ? `scheduled ${kind}`
        : kind;
}

/**
 * What the list says when its find and filters leave nothing, and the one way back it offers: a find that matches
 * nothing anywhere is cleared (the filters stay); a category or tag (`term`, by name, #5910) that leaves nothing is let
 * go of; a find with matches under another status shows them all (the find stays); a filter alone shows the whole
 * collection, or all of the term's. `counts` are each status filter's, of what the find and term leave; `found`, how many
 * the find matches in the whole collection (every status, every term).
 */
export function entryListNoMatch(
  collection: Collection,
  query: string,
  status: PostStatus,
  counts: Record<PostStatus, number>,
  term?: string,
  found?: number
): { text: string; action: { label: string; to: 'all' | 'unfind' | 'unfile' } } {
  const plural = pluralNoun(entryNounLower(collection));
  const q = query.trim();
  if (q && found === 0) return { text: `No ${plural} match “${q}”.`, action: { label: 'Clear find', to: 'unfind' } };
  const under = term ? ` filed under ${term}` : '';
  if (term && !counts.all)
    return {
      text: q ? `No ${plural}${under} match “${q}”.` : `No ${plural}${under}.`,
      action: { label: `Show ${plural} in every category and tag`, to: 'unfile' }
    };
  // No drafts is not something still to come: only ready entries are "yet".
  if (!q)
    return term
      ? { text: `No ${statusKind(collection, status)}${under}.`, action: { label: `Show all ${plural} in ${term}`, to: 'all' } }
      : {
          text: `No ${statusKind(collection, status)}${status === 'drafts' ? '' : ' yet'}.`,
          action: { label: `Show all ${plural}`, to: 'all' }
        };
  if (status !== 'all' && counts.all > 0) {
    // Said with where they are, so the find is never taken for one that failed: the other status with the most.
    const others = (['published', 'scheduled', 'drafts'] as const).filter((s) => s !== status);
    const other: PostStatus = others.reduce((a, b) => (counts[b] > counts[a] ? b : a));
    const n = counts[other];
    return {
      text: `No ${statusKind(collection, status)}${under} match “${q}”, but ${n} ${statusKind(collection, other, n)} ${n === 1 ? 'does' : 'do'}.`,
      action: { label: 'Show all matches', to: 'all' }
    };
  }
  return { text: `No ${plural}${under} match “${q}”.`, action: { label: 'Clear find', to: 'unfind' } };
}

/**
 * What the list's status region says as its find and filter change: what is shown, for what was asked ("3 draft team
 * members match “arch”"), what the no-match block says (`counts`: each filter's, of what the find leaves), or the whole
 * collection again once neither narrows it (`was`: one did before).
 */
export function entryListAnnouncement(
  collection: Collection,
  query: string,
  status: PostStatus,
  counts: Record<PostStatus, number>,
  shown: number,
  total: number,
  was: boolean,
  term?: string,
  found?: number
): string {
  const q = query.trim();
  if (!total) return was ? emptyCollectionTitle(collection) : '';
  // Under a category or tag (#5910): how many of the collection it leaves, by its name.
  if (term) {
    if (!shown) return entryListNoMatch(collection, query, status, counts, term, found).text;
    const kind = statusKind(collection, status, shown);
    return `${shown} ${kind} in ${term}${q ? ` ${shown === 1 ? 'matches' : 'match'} “${q}”` : ''}`;
  }
  if (!q && status === 'all')
    return was
      ? total === 1
        ? `The 1 ${entryNounLower(collection)} shown`
        : `All ${total} ${statusKind(collection, 'all', total)} shown`
      : '';
  if (!shown) return entryListNoMatch(collection, query, status, counts, undefined, found).text;
  const kind = statusKind(collection, status, shown);
  return q ? `${shown} ${kind} ${shown === 1 ? 'matches' : 'match'} “${q}”` : `${shown} ${kind}`;
}

/** The heading of an empty collection's list ("No team members yet"). */
export const emptyCollectionTitle = (collection: Collection) => `No ${pluralNoun(entryNounLower(collection))} yet`;

/** An empty collection's first-entry action, as the sidebar words it ("Add the first team member", "Write the first post"). */
export const firstEntryLabel = (collection: Collection) =>
  `${collection.settings.id === POSTS_COLLECTION_ID ? 'Write' : 'Add'} the first ${entryNounLower(collection)}`;

/**
 * Whether an empty collection is one whose entries are made of fields it doesn't have yet: a records collection (not an
 * article one) with no custom fields, that this person can add entries to and whose entries are made here rather than
 * synced from a source. Its empty list then says so and offers Collection settings at its Fields beside adding one.
 */
export const emptyNeedsFields = (collection: Collection, canAdd: boolean, fromSource: boolean) =>
  canAdd && !fromSource && !isArticleCollection(collection) && Object.keys(collection.settings.fields ?? {}).length === 0;

/**
 * An empty collection's own actions in the main list, while it can take focus: never a new entry's form shown there
 * (another collection's, too), nor the list while the writer is inert (an entry opening).
 */
export const EMPTY_LIST_ACTIONS = '.post-writer .post-hold:not([inert]) .entry-list-empty > .btn:not(:disabled)';

/** What an empty collection that has no fields yet says about them. */
export const NO_FIELDS_NOTE = 'Its entries are made of fields, and it has none yet. Add the fields first, or start with a title alone.';

/**
 * What an empty collection's list says under its heading, or nothing where its first-entry action says it all: the
 * blog's line about what a post is (the sidebar's); for a synced collection or one connected to a source (`fromSource`:
 * before its first sync, too), that its entries come from there, by name (`source`); to a person who can't add one
 * (`canAdd`: a live session's viewer, a project open read-only), that they show once added.
 */
export function emptyCollectionNote(
  collection: Collection,
  canAdd = true,
  fromSource = isReadOnlyCollection(collection),
  source?: string,
  canDesign = true
): string | null {
  const plural = pluralNoun(entryNounLower(collection));
  if (fromSource)
    return source
      ? `${plural.replace(/^./, (c) => c.toUpperCase())} come in from ${source} with its first sync.`
      : `These ${plural} come from an outside source, and show here once it syncs.`;
  if (!canAdd) return `${plural.replace(/^./, (c) => c.toUpperCase())} show here once they are added.`;
  if (canDesign && emptyNeedsFields(collection, canAdd, fromSource)) return NO_FIELDS_NOTE;
  return collection.settings.id === POSTS_COLLECTION_ID
    ? `Write articles, news and updates. Each ${entryNounLower(collection)} gets a page of its own on the site.`
    : null;
}

/**
 * Whether an empty collection offers Import… among its first steps, in the sidebar's empty state and the main list's
 * alike: only where something can come in. Never for a guest or a project open read-only (the files are this
 * computer's), nor for a collection a source fills; one that takes nothing says why in its options instead.
 */
export function offersEmptyImport(
  state: ProjectState,
  collection: Collection,
  { guest, readOnlyProject }: { guest: boolean; readOnlyProject: boolean }
): boolean {
  const id = collection.settings.id;
  return (
    !guest &&
    !readOnlyProject &&
    !isReadOnlyCollection(collection) &&
    !sourceOfCollection(state, id) &&
    !importOffer(state, { collectionId: id }).refused
  );
}

/** What Import takes into a collection (#3695), as its button and menu item say: articles' formats, or records'. */
export const importHint = (c: Collection | null | undefined) =>
  collectionKind(c?.settings) === 'structured'
    ? 'A one-time copy from a spreadsheet (.csv) or JSON file.'
    : 'A one-time copy from a WordPress export, database dump or backup, or a folder of Markdown posts.';
