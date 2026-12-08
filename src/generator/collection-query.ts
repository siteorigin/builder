/**
 * Collection queries in a generator run (#674): the entries a query finds, worked out once per state and named by the
 * query's key, so a file that lists them depends on which entries they are, not on every document the query looked
 * at. An edit that changes no query's result regenerates nothing that reads it. A query comparing a date with `today`
 * reads the run's date too (generationDay), so its files are made again once the date changes. A run reads the date
 * once, as it starts (generateProject), so every file it makes lists entries on the same day, even one running past
 * midnight.
 */
import type { EntryDoc, ProjectState } from '@shared/types';
import {
  CURRENT_COLLECTION,
  collectionQueryKey,
  mayReadToday,
  normalizeCollectionQuery,
  normalizePlace,
  queryCollection,
  queryEntries,
  type CollectionQuery,
  type QueryPlace
} from '@shared/collection-query';
import { todayDate } from '@shared/dates';
import { derived } from './cache';

/** A query read once, the place it reads (none when it reads none), the date `today` names in it, and the key all are named by. */
interface Detached {
  q: CollectionQuery;
  here: QueryPlace;
  day?: string;
  key: string;
}

/** The day the generator run in progress lists entries on (inGenerationDay); null outside one. */
let runDay: string | null = null;

/** Runs `generate` as a generator run listing entries on `day`, unless it is inside one already, which keeps its own. */
export function inGenerationDay<T>(day: string, generate: () => T): T {
  if (runDay !== null) return generate();
  runDay = day;
  try {
    return generate();
  } finally {
    runDay = null;
  }
}

/** Where the day comes from outside a generator run while the process pins one (readDaysFrom). */
let pinnedDay: (() => string | undefined) | null = null;

/**
 * Have the day outside a generator run come from `read` when it names one: the main process names the day of the
 * export in progress (main/export-day.ts), so what an export checks and records of its archives is what it built.
 */
export function readDaysFrom(read: (() => string | undefined) | null): void {
  pinnedDay = read;
}

const thisDay = (): string => runDay ?? pinnedDay?.() ?? todayDate();

/**
 * The date a generator run lists entries on, where a query compares a date with `today` or an index lists entries by
 * date (#4227): the run's (GenerateOptions.today, else this computer's as it starts), worked out once for each state,
 * so a file reading it is made again for a state on a later day. Outside a run, the day of the export in progress
 * (readDaysFrom), else this computer's.
 */
export function generationDay(state: ProjectState): string {
  return derived(state, 'today', thisDay, { opaque: true });
}

/**
 * One value for each state, worked out once for the day it is listed on (generationDay) and again on another, when an
 * index listing entries by date (#4227) lists other entries: for what reads a state's archive pages or lists.
 */
export function eachStateDay<V>(): (state: ProjectState, compute: () => V) => V {
  const known = new WeakMap<ProjectState, { day: string; value: V }>();
  return (state, compute) => {
    const day = generationDay(state);
    let hit = known.get(state);
    if (hit?.day !== day) known.set(state, (hit = { day, value: compute() }));
    return hit.value;
  };
}

/**
 * A query and its place, each read once into a detached plain copy, the place kept only when the query reads it: a
 * run keeps the first way it was given to work out a key, so the key and that way must be made from the same copy,
 * which nothing edited afterwards (or a getter answering differently) can change.
 */
function detached(state: ProjectState, query: unknown, place: unknown): Detached | null {
  const q = normalizeCollectionQuery(query);
  if (!q) return null;
  const here = q.collectionId === CURRENT_COLLECTION || q.excludeCurrent ? normalizePlace(place) : {};
  const key = collectionQueryKey(q, here);
  if (key === null) return null;
  if (!mayReadToday(q)) return { q, here, key };
  const day = generationDay(state);
  return { q, here, day, key: `${key}@${day}` };
}

// One for each place a query excluding it is shown (every entry's page of a layout), each reading the whole collection:
// worked out for every state.
const idsOf = (state: ProjectState, d: Detached): readonly string[] =>
  derived(state, `collectionQuery:${d.key}`, (s) => queryEntries(s, d.q, d.here, d.day ? { today: d.day } : {}).map((e) => e.id), {
    opaque: true
  });

/** The IDs of the entries a query finds where it runs, in its order: the derived value a file depends on. */
export function queriedEntryIds(state: ProjectState, query: unknown, place: QueryPlace = {}): readonly string[] {
  const d = detached(state, query, place);
  return d ? idsOf(state, d) : [];
}

/** The entries a query finds where it runs, in its order, read from the state the file is made from. */
export function queriedEntries(state: ProjectState, query: unknown, place: QueryPlace = {}): EntryDoc[] {
  const d = detached(state, query, place);
  if (!d) return [];
  const ids = idsOf(state, d);
  if (!ids.length) return [];
  const collection = queryCollection(state, d.q, d.here);
  return collection ? ids.flatMap((id) => (Object.hasOwn(collection.entries, id) ? [collection.entries[id]] : [])) : [];
}
