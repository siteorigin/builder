/**
 * Collection loops in a generated file (#677): a repeat over a collection query (`{ $query }`), or over the entries an
 * archive page lists (`{ $archive: true }`), written as a plain `{#each}` over rows that the file holds. Before a tree
 * is written, every place inside a loop that reads an entry field (`{ $item: field }`) is given a key of its own, and
 * each row holds, under that key, the value that place shows for its entry, in the form the place takes: a date
 * written out for reading, and as YYYY-MM-DD for a `<time>`; a picture; a link to the entry's page; rich text. A
 * condition on an entry field is decided once per row, so the row says whether it holds. The tree keeps its node IDs,
 * so the editor's preview selects an element in any row as it does in a component's list. Nothing reads a
 * collection in the visitor's browser.
 *
 * In a collection's layout, a repeat over a list field of the entry shown (`{ $entry: 'field.<name>' }`, #2937) is
 * written the same way, its rows being the entry's rows of that field, in their order, each keyed by its own ID.
 *
 * A query comparing a date with `today` (#2266) is the one exception to a list fixed when the site is generated: its
 * rows are those it could list on some date, each with the dates it is compared by (`today`), and the page picks
 * those listed on the visitor's date (see ./today.ts).
 */
import { collectionProtected, entryProtected, routeProtectionApplies } from '@shared/route-protection';
import type { Collection, ComponentDefinition, EntryDoc, InstanceNode, ListProp, ProjectState, RepeatNode } from '@shared/types';
import { CURRENT_COLLECTION, queryCollection, todayDates, todayPlan, type DaySelection, type QueryPlace } from '@shared/collection-query';
import { connectedItems, normalizeConnection } from '@shared/collection-rows';
import { generationDay, queriedEntries } from './collection-query';
import { isSubItem, menuGroups, shownUnder } from '@engine/tree';

/** The rows of one loop, and the list they are items of, whose fields name each place's key, with the entries they show. */
export interface LoopRows {
  rows: Array<Record<string, unknown>>;
  schema: ListProp;
  collection?: Collection;
  entries: EntryDoc[];
  /** For a query comparing a date with today: the rows and entries are those it could list on some date, picked by this. */
  today?: OnDay;
}

/**
 * How a list whose query compares a date with today picks its rows on one date (see ./today.ts): the dates each row
 * is compared by, in the list's order, what the list takes of those that pass, and the date the generator lists on.
 */
export interface OnDay {
  dates: Array<Array<string | null>>;
  sel: DaySelection;
  day: string;
}

/** Where a tree with loops is written: an entry's page, an archive page (the entries it lists), or anywhere else. */
export interface LoopPlace {
  entry?: { collectionId: string; entryId: string };
  archive?: { collectionId: string; entryIds: readonly string[] };
  /** The page it is on asks for the password (#5515): see keptBack. */
  private?: true;
}

/**
 * Whether a list written at `place` leaves out `collection`'s entries (#5515): those of a password protected
 * collection are shown only where visitors need the password too, on a protected page or on the collection's own pages
 * (or another protected collection's), so a public page, the header and footer, and what is made of them (site search,
 * the files for AI agents) never give one away.
 */
export function keptBack(
  state: ProjectState,
  collection: Pick<Collection, 'settings'> | undefined,
  place: Pick<LoopPlace, 'entry' | 'archive' | 'private'>
): boolean {
  // Only while the site is Public: Password protected asks for the password everywhere (routeProtectionApplies).
  if (!collection || !collectionProtected(collection.settings) || place.private || !routeProtectionApplies(state.site)) return false;
  const at = place.entry?.collectionId ?? place.archive?.collectionId;
  return !(at !== undefined && entryProtected(state, at));
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/** The query place of a tree written for `place`: an archive page's queries read its collection as `$current`. */
function queryPlace(place: LoopPlace): QueryPlace {
  return place.entry ? { entry: place.entry } : place.archive ? { entry: { collectionId: place.archive.collectionId, entryId: '' } } : {};
}

/**
 * A placement's items for one list property connected to a collection (`listSources`): the entries its query finds
 * where it is written, each as an item, at most as many as the list takes. Undefined while the list is not connected
 * (or its connection cannot be read, as validation reports): the placement's own items show.
 */
export function connectedListItems(
  state: ProjectState,
  def: ComponentDefinition,
  node: Pick<InstanceNode, 'listSources'>,
  prop: string,
  place: LoopPlace = {}
): Array<Record<string, unknown>> | undefined {
  return connectedList(state, def, node, prop, place)?.items;
}

/**
 * A connected list as connectedListItems reads it, with the collection and the entries its items show, one for each
 * item in order, whether visitors browse them, and what it says while it shows none (#2870).
 */
export function connectedList(
  state: ProjectState,
  def: ComponentDefinition,
  node: Pick<InstanceNode, 'listSources'>,
  prop: string,
  place: LoopPlace = {},
  opts: { onDay?: boolean } = {}
):
  | { items: Array<Record<string, unknown>>; collection?: Collection; entries: EntryDoc[]; browse: boolean; today?: OnDay; empty?: string }
  | undefined {
  const raw = own(node.listSources, prop);
  if (raw === undefined) return undefined;
  const schema = own(def.properties, prop);
  const connection = normalizeConnection(raw);
  if (schema?.type !== 'list' || !connection) return undefined;
  const here = queryPlace(place);
  const collection = queryCollection(state, connection.query, here);
  if (keptBack(state, collection, place))
    return { items: [], collection, entries: [], browse: false, ...(connection.empty ? { empty: connection.empty } : {}) };
  const max = typeof schema.max === 'number' && Number.isInteger(schema.max) && schema.max >= 0 ? schema.max : undefined;
  const most =
    typeof schema.maxTopLevel === 'number' && Number.isInteger(schema.maxTopLevel) && schema.maxTopLevel >= 0
      ? schema.maxTopLevel
      : undefined;
  // Asked for the rows the website picks from on the visitor's date: every entry the list could show on some date.
  const plan = opts.onDay && collection ? todayPlan(state, connection.query, here) : undefined;
  if (plan) {
    const entries = queriedEntries(state, plan.candidates, here);
    const items = connectedItems(state, schema.fields, connection, collection, entries, schema.titleField);
    const groups = most !== undefined && menuGroups(schema);
    const sel: DaySelection = {
      ops: plan.clauses.map((c) => c.op),
      ...(plan.offset ? { offset: plan.offset } : {}),
      ...(plan.limit !== undefined ? { limit: plan.limit } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(most !== undefined ? { top: most } : {}),
      ...(groups ? { sub: items.map(isSubItem) } : {})
    };
    return {
      items,
      collection,
      entries,
      browse: connection.browse === true,
      today: { dates: todayDates(state, plan, entries, here), sel, day: generationDay(state) },
      ...(connection.empty ? { empty: connection.empty } : {})
    };
  }
  const found = collection ? queriedEntries(state, connection.query, here) : [];
  let entries = max === undefined ? found : found.slice(0, max);
  let items = connectedItems(state, schema.fields, connection, collection, entries, schema.titleField);
  // A menu shows no more entries at its top level than it takes there (#1931): the rows stop before the one too many.
  if (most !== undefined) {
    const under = menuGroups(schema) ? shownUnder(items) : items.map(() => false);
    let top = 0;
    const end = under.findIndex((u) => !u && ++top > most);
    if (end >= 0) {
      items = items.slice(0, end);
      entries = entries.slice(0, end);
    }
  }
  return { items, collection, entries, browse: connection.browse === true, ...(connection.empty ? { empty: connection.empty } : {}) };
}

/** The collection and entries a loop shows where it is written. */
export function loopEntries(
  state: ProjectState,
  node: Pick<RepeatNode, 'list'>,
  place: LoopPlace
): { collection?: Collection; entries: EntryDoc[] } {
  const list = node.list as Record<string, unknown>;
  if (Object.hasOwn(list, '$archive')) {
    const a = place.archive;
    const collection = a ? own(state.collections, a.collectionId) : undefined;
    if (!collection) return { entries: [] };
    return { collection, entries: a!.entryIds.flatMap((id) => (Object.hasOwn(collection.entries, id) ? [collection.entries[id]] : [])) };
  }
  // A query on an archive page reads its collection as the one whose pages they are.
  const here = queryPlace(place);
  const query = list.$query as { collectionId?: unknown } | undefined;
  const collection = query
    ? queryCollection(state, { collectionId: typeof query.collectionId === 'string' ? query.collectionId : '' }, here)
    : undefined;
  if (!collection) return { entries: [] };
  if (keptBack(state, collection, place)) return { collection, entries: [] };
  return { collection, entries: queriedEntries(state, query, here) };
}

/**
 * The entries a loop's rows are made from where it is written: as loopEntries, but for a query comparing a date with
 * today every entry it could list on some date, with how the page picks those listed on one.
 */
export function loopRowsEntries(
  state: ProjectState,
  node: Pick<RepeatNode, 'list'>,
  place: LoopPlace
): { collection?: Collection; entries: EntryDoc[]; today?: OnDay } {
  const list = node.list as Record<string, unknown>;
  if (!Object.hasOwn(list, '$archive') && Object.hasOwn(list, '$query')) {
    const here = queryPlace(place);
    const plan = todayPlan(state, list.$query, here);
    if (plan) {
      const collection = queryCollection(state, plan.candidates, here);
      if (!collection) return { entries: [] };
      if (keptBack(state, collection, place)) return { collection, entries: [] };
      const entries = queriedEntries(state, plan.candidates, here);
      const sel: DaySelection = {
        ops: plan.clauses.map((c) => c.op),
        ...(plan.offset ? { offset: plan.offset } : {}),
        ...(plan.limit !== undefined ? { limit: plan.limit } : {})
      };
      return { collection, entries, today: { dates: todayDates(state, plan, entries, here), sel, day: generationDay(state) } };
    }
  }
  return loopEntries(state, node, place);
}

/** Whether visitors browse what a collection query's loop shows (see RepeatSource). */
export function loopBrowses(node: Pick<RepeatNode, 'list'>): boolean {
  const list = node.list as { $query?: unknown; browse?: unknown };
  return Object.hasOwn(list, '$query') && list.browse === true;
}

/** Whether a loop's query reads the entry whose page it is on. */
export function readsCurrent(node: Pick<RepeatNode, 'list'>): boolean {
  const q = (node.list as { $query?: { collectionId?: unknown; excludeCurrent?: unknown } }).$query;
  return !!q && (q.collectionId === CURRENT_COLLECTION || q.excludeCurrent === true);
}
