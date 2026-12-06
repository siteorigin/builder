/**
 * The order a collection's index and its term archives list its published entries in (#3116): the collection's own
 * order (`entryOrder` when set, otherwise newest first), or, when it chooses an archive sort, by one of its fields,
 * either way. The fields it can sort by are those visitor browsing can sort by (shared/collection-browse.ts): the title,
 * the publication date, and its text, number and date fields. Entries without a value go last either way; entries that
 * tie keep the collection's own order. The sort decides which entries each page lists, so it holds whichever layout
 * the index shows, ready-made or its own.
 */
import type { ArchiveSort, Collection, CollectionDoc, EntryDoc, ProjectState } from './types';
import { browseSortKind, type BrowseSortKind } from './collection-browse';
import { entryFieldValue } from './entry-fields';
import { publishedEntries } from './entry-feed';
import { collectionLanguage } from './languages';

export const ARCHIVE_SORT_DIRECTIONS = ['asc', 'desc'] as const;

type Shape = Pick<CollectionDoc, 'fields' | 'taxonomies'> & { archiveSort?: unknown };

/** A collection's archive sort and the kind of value it compares, while its fields can still give it; undefined otherwise. */
export function archiveSortOf(settings: Shape): (ArchiveSort & { kind: BrowseSortKind }) | undefined {
  const s = settings.archiveSort as Partial<ArchiveSort> | undefined;
  if (!s || typeof s !== 'object' || Object.keys(s).length !== 2 || !(ARCHIVE_SORT_DIRECTIONS as readonly unknown[]).includes(s.direction))
    return undefined;
  const kind = browseSortKind(settings, s.field);
  return kind ? { field: s.field!, direction: s.direction!, kind } : undefined;
}

/** What is wrong with a collection's archive sort as a hand edit leaves it, or null. */
export function archiveSortProblem(settings: Shape): string | null {
  const s = settings.archiveSort;
  if (s === undefined) return null;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'the order of its index is damaged.';
  const { field, direction, ...rest } = s as Record<string, unknown>;
  if (Object.keys(rest).length || !(ARCHIVE_SORT_DIRECTIONS as readonly unknown[]).includes(direction))
    return 'the order of its index is damaged.';
  if (typeof field !== 'string') return 'the order of its index is damaged.';
  if (!browseSortKind(settings, field))
    return `its index cannot be sorted by "${field.slice(0, 80)}", so it lists entries in the collection's own order.`;
  return null;
}

/**
 * How text sorts in the collection's language, as visitor sorting sorts it (generator/collection-browse.ts): by the
 * runtime's own when it does not know that one (a code the language setting takes but Intl refuses, such as "zh-yue").
 */
function textCollator(locale: string): Intl.Collator {
  const options = { numeric: true, sensitivity: 'base' } as const;
  try {
    return new Intl.Collator(locale || undefined, options);
  } catch {
    return new Intl.Collator(undefined, options);
  }
}

/**
 * A collection's published entries (given in its own order) as its index lists them: by its archive sort when it has
 * one, otherwise as given.
 */
export function sortArchiveEntries(state: ProjectState, collection: Collection, entries: EntryDoc[]): EntryDoc[] {
  const sort = archiveSortOf(collection.settings);
  if (!sort) return entries;
  const collator = sort.kind === 'text' ? textCollator(collectionLanguage(state, collection.settings)) : null;
  const read = (entry: EntryDoc): string | number | undefined => {
    const v = entryFieldValue({ state, collection, entry, neighbours: {} }, sort.field, 'raw');
    if (sort.kind === 'number') return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    // A date is a calendar date or nothing (entryFieldValue reads anything else as ''); text blank however many spaces it holds.
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const sign = sort.direction === 'desc' ? -1 : 1;
  const rows = entries.map((entry, i) => ({ entry, i, v: read(entry) }));
  rows.sort((a, b) => {
    if (a.v === undefined || b.v === undefined) return a.v === b.v ? a.i - b.i : a.v === undefined ? 1 : -1;
    const c =
      sort.kind === 'number'
        ? (a.v as number) - (b.v as number)
        : collator
          ? collator.compare(a.v as string, b.v as string)
          : a.v < b.v
            ? -1
            : a.v > b.v
              ? 1
              : 0;
    return c * sign || a.i - b.i;
  });
  return rows.map((r) => r.entry);
}

/** A collection's published entries in the order its index and term archives list them. */
export function archiveEntries(state: ProjectState, collection: Collection): EntryDoc[] {
  return sortArchiveEntries(state, collection, publishedEntries(state, collection));
}
