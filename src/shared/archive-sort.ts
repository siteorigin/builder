/**
 * The order a collection's index and its term archives list its published entries in (#3116): the collection's own
 * order (`entryOrder` when set, otherwise newest first), or, when it chooses an archive sort, by one of its fields,
 * either way. The fields it can sort by are those visitor browsing can sort by (shared/collection-browse.ts): the title,
 * the publication date, and its text, number and date fields. Entries without a value go last either way; entries that
 * tie keep the collection's own order. The sort decides which entries each page lists, so it holds whichever layout
 * the index shows, ready-made or its own.
 *
 * Which of them it lists (#4227): every published entry, or, when it chooses archive dates, only those whose date field
 * is today or later (`upcoming`), or only those before today (`past`). A date with a time is compared by the day it
 * falls on, as a list comparing with today compares it (shared/collection-query.ts); an entry with no date there is
 * listed by neither. Today is the date the website is generated on (generator/collection-query.ts generationDay), so
 * an exported website's index, its later pages, its page count, which term and author archives it has and the sitemap
 * lines for them are all fixed when it is built: an entry whose date passes after that stays listed until the website
 * is built again (a list placed on a page picks by each visitor's date instead, generator/today.ts). An entry left out
 * keeps its own page, its place in feeds and in every other list.
 */
import type { ArchiveDates, ArchiveSort, Collection, CollectionDoc, EntryDoc, ProjectState } from './types';
import { browseSortKind, type BrowseSortKind } from './collection-browse';
import { entryFieldPresent, entryFieldValue } from './entry-fields';
import { publishedEntries } from './entry-feed';
import { collectionLanguage } from './languages';
import { calendarDayOf, isCalendarDate } from './dates';
import { generationDay } from '@shared/generation-day';

export const ARCHIVE_SORT_DIRECTIONS = ['asc', 'desc'] as const;
/** Which entries archive dates keep: those dated today or later, or those dated before today. */
export const ARCHIVE_DATES_SHOWN = ['upcoming', 'past'] as const;

type Shape = Pick<CollectionDoc, 'fields' | 'taxonomies'> & { archiveSort?: unknown; archiveDates?: unknown };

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
    const ctx = { state, collection, entry, neighbours: {} };
    const v = entryFieldValue(ctx, sort.field, 'raw');
    // A number never filled in is no value, not zero (#6412), as visitor sorting reads it.
    if (sort.kind === 'number') return typeof v === 'number' && Number.isFinite(v) && entryFieldPresent(ctx, sort.field, v) ? v : undefined;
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

/** The date fields a collection's archive dates can read: its own date fields (`field.<name>`), in their order. */
export function archiveDateFields(settings: Pick<CollectionDoc, 'fields'>): string[] {
  const fields = settings.fields && typeof settings.fields === 'object' ? settings.fields : {};
  return Object.keys(fields).flatMap((name) => {
    const f: unknown = fields[name];
    return f && typeof f === 'object' && (f as { type?: unknown }).type === 'date' ? [`field.${name}`] : [];
  });
}

/** A collection's archive dates while its fields can still give them; undefined otherwise. */
export function archiveDatesOf(settings: Shape): ArchiveDates | undefined {
  const d = settings.archiveDates as Partial<ArchiveDates> | undefined;
  if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length !== 2) return undefined;
  if (!(ARCHIVE_DATES_SHOWN as readonly unknown[]).includes(d.show) || typeof d.field !== 'string') return undefined;
  return archiveDateFields(settings).includes(d.field) ? { field: d.field, show: d.show! } : undefined;
}

/** What is wrong with a collection's archive dates as a hand edit leaves them, or null. */
export function archiveDatesProblem(settings: Shape): string | null {
  const d = settings.archiveDates;
  if (d === undefined) return null;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'which entries its index lists is damaged.';
  const { field, show, ...rest } = d as Record<string, unknown>;
  if (Object.keys(rest).length || !(ARCHIVE_DATES_SHOWN as readonly unknown[]).includes(show) || typeof field !== 'string')
    return 'which entries its index lists is damaged.';
  if (!archiveDateFields(settings).includes(field))
    return `its index cannot pick entries by "${field.slice(0, 80)}", which is not one of its date fields, so it lists every published entry.`;
  return null;
}

/**
 * Of a collection's entries, those its archive dates keep on `today` (YYYY-MM-DD; absent, the date the website is
 * generated on), in the order given: all of them when it has none.
 */
export function datedArchiveEntries(state: ProjectState, collection: Collection, entries: EntryDoc[], today?: string): EntryDoc[] {
  const dates = archiveDatesOf(collection.settings);
  if (!dates) return entries;
  const day = today ?? generationDay(state);
  return entries.filter((entry) => {
    const v = entryFieldValue({ state, collection, entry, neighbours: {} }, dates.field, 'raw');
    const on = typeof v === 'string' ? calendarDayOf(v.trim()) : '';
    if (!isCalendarDate(on)) return false;
    return dates.show === 'upcoming' ? on >= day : on < day;
  });
}

/**
 * A collection's published entries as its index and term archives list them: those its archive dates keep on `today`
 * (absent, the date the website is generated on), in the order its archive sort gives.
 */
export function archiveEntries(state: ProjectState, collection: Collection, today?: string): EntryDoc[] {
  return sortArchiveEntries(state, collection, datedArchiveEntries(state, collection, publishedEntries(state, collection), today));
}
