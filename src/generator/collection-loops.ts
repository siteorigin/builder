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
import type {
  Collection,
  ComponentDefinition,
  Condition,
  EntryDoc,
  GraphNode,
  InstanceNode,
  ListFieldSchema,
  ListItem,
  ListProp,
  NodeTree,
  ProjectState,
  PropSchema,
  RepeatNode
} from '@shared/types';
import { conditionHolds, conditionRef, isBinding, isBindingRef, isEntryListLoop, isRowLoop } from '@shared/types';
import { ENTRY_CONTENT_FIELDS, entryFieldPresent, entryFieldValue, entryValuePresent, isEntryDateField } from '@shared/entry-fields';
import { asType } from '@shared/collection-rows';
import { CURRENT_COLLECTION, queryCollection, todayDates, todayPlan, type DaySelection, type QueryPlace } from '@shared/collection-query';
import { connectedItems, normalizeConnection, projectField, rowFieldSchema, rowFieldValue } from '@shared/collection-rows';
import { generationDay, queriedEntries } from './collection-query';
import { isSubItem, menuGroups, shownUnder } from '@engine/tree';
import { emptyFor } from './entry-template';
import { defaultListMap, entryListField as entryListSchema, listBindingItems } from '@shared/entry-list-binding';
import { AUTHORS_FIELD } from '@shared/authors';
import { resolveLink, resolveValue, type ResolveContext } from './index';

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

/** The places of an element that can show an entry's field, as the element takes each. */
const CONTENT = ['text', 'datetime', 'image', 'fallbackAlt', 'link', 'label', 'ariaLabel'] as const;
/** The places that are the layout's own, the same in every row: one bound to an entry falls back to an empty value. */
const STRUCTURE = ['tag', 'action', 'appearance', 'icon', 'iconPosition'] as const;

/** The item field a place reads, or undefined when it reads none. */
const itemField = (v: unknown): string | undefined => (isBinding(v) && '$item' in v && typeof v.$item === 'string' ? v.$item : undefined);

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
function loopRowsEntries(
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

/** The schema of the value a place takes, for the list whose rows hold it. */
function placeSchema(node: GraphNode, field: (typeof CONTENT)[number]): PropSchema {
  if (field === 'image') return { type: 'image', label: 'Image', default: { assetId: null, alt: '' } };
  if (field === 'link') return { type: 'link', label: 'Link', default: { type: 'none', target: '' } };
  if (field === 'text' && node.kind === 'text' && node.rich) return { type: 'richtext', label: 'Text', default: [] };
  return { type: 'string', label: field, default: '' };
}

/**
 * A tree ready to write: each collection loop's places keyed and its rows worked out, with the tree they key. The
 * tree is the one given when it has no loop; otherwise a copy, which keeps every node ID.
 */
export function prepareLoops(
  state: ProjectState,
  tree: NodeTree,
  rctx: ResolveContext,
  inDesign = false
): { tree: NodeTree; loops: Map<string, LoopRows> } {
  const place: LoopPlace = {
    ...(rctx.entry ? { entry: rctx.entry } : {}),
    ...(rctx.archive ? { archive: rctx.archive } : {}),
    ...(rctx.private ? { private: true as const } : {})
  };
  const loops = new Map<string, LoopRows>();
  const nodes = tree.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  if (!Object.values(nodes).some((n) => isRowLoop(n as GraphNode))) return { tree, loops };
  // Copied through plain reads: in a cached run the documents are views that record what is read (see ./cache), which
  // structuredClone cannot copy. Documents are JSON, so nothing is lost.
  const copy: Record<string, GraphNode> = JSON.parse(JSON.stringify(nodes));
  for (const loop of Object.values(copy)) {
    if (!isRowLoop(loop) || loop.kind !== 'repeat') continue;
    const list = isEntryListLoop(loop) ? entryListRows(state, loop, place) : undefined;
    const { collection, entries, today } = list
      ? { collection: undefined, entries: [] as EntryDoc[], today: undefined }
      : loopRowsEntries(state, loop, place);
    // What each row is read from: an entry of the loop's collection, or a row of the entry's list field.
    const source: RowSource | undefined = list ? listSource(list.schema, rctx) : collection ? entrySource(state, collection) : undefined;
    const units: Array<{ id: string; unit: unknown }> = list
      ? list.rows.map((r) => ({ id: r.id, unit: r }))
      : entries.map((e) => ({ id: e.id, unit: e }));
    const fields: Record<string, PropSchema> = {};
    /** How each key's value is read for one row. */
    const readers: Array<[string, (unit: unknown) => unknown]> = [];
    // Each place's key is its place in the loop (`f0`, `f1`...): the site's rows name no editor node.
    const keyed = (_place: string, schema: PropSchema, read: (unit: unknown) => unknown) => {
      const key = `f${readers.length}`;
      fields[key] = schema;
      readers.push([key, read]);
      return { $item: key };
    };
    // Every node the loop repeats, down to (not into) a repeat inside it, which has items of its own.
    const seen = new Set<string>();
    const visit = (id: string) => {
      const n = own(copy, id);
      if (!n || seen.has(id)) return;
      seen.add(id);
      const r = n as unknown as Record<string, unknown>;
      for (const key of ['when', 'unless'] as const) {
        const c = r[key];
        if (c === undefined) continue;
        const ref = conditionRef(c);
        const field = itemField(ref);
        // A design's own property or UI state decides it as anywhere in the design.
        if (field === undefined && inDesign) continue;
        // Inside a loop a condition reads a row's field; anything else (a page has no properties) always holds.
        if (field === undefined || !source?.schema(field)) {
          delete r[key];
          continue;
        }
        r[key] = {
          ref: keyed(`${n.id}|${key}`, { type: 'boolean', label: key, default: false }, (u) => source.holds(u, field, c as Condition)),
          eq: true
        };
      }
      if (n.kind === 'instance') {
        const def = own(state.components, n.definitionId);
        for (const [prop, v] of Object.entries(n.props ?? {})) {
          if (!isBindingRef(v)) continue;
          const field = itemField(v);
          const nested = own(def?.properties, prop);
          if (field === undefined && inDesign) continue;
          if (field === undefined || !nested || !source?.schema(field)) {
            // What a loop's section cannot read shows the section's own default.
            delete (n.props as Record<string, unknown>)[prop];
            continue;
          }
          const pctx = def?.kind === 'code' ? { ...rctx, forCode: true } : rctx;
          (n.props as Record<string, unknown>)[prop] = keyed(`${n.id}|prop|${prop}`, nested, (u) =>
            resolveValue(nested, source.project(u, field, nested), pctx)
          );
        }
        // A placement's variant is its own, the same in every row (or, in a design, the design's to choose).
        if (!inDesign)
          for (const [axis, v] of Object.entries((n as InstanceNode).variants ?? {}))
            if (isBindingRef(v)) delete (n as InstanceNode).variants![axis];
        for (const ids of Object.values(n.slots ?? {})) if (Array.isArray(ids)) ids.forEach(visit);
        return;
      }
      for (const key of STRUCTURE) {
        if (!isBindingRef(r[key]) || (inDesign && itemField(r[key]) === undefined)) continue;
        const empty = emptyFor(n, key);
        if (empty === undefined) delete r[key];
        else r[key] = empty;
      }
      for (const key of CONTENT) {
        const v = r[key];
        if (!isBindingRef(v)) continue;
        const field = itemField(v);
        if (field === undefined && inDesign) continue;
        if (field === undefined || !source?.schema(field) || !ENTRY_CONTENT_FIELDS.has(key)) {
          const empty = emptyFor(n, key);
          if (empty === undefined) delete r[key];
          else r[key] = empty;
          continue;
        }
        const schema = placeSchema(n, key);
        r[key] = keyed(`${n.id}|${key}`, schema, (u) => {
          // A `<time>` states a date as YYYY-MM-DD, and only a date.
          if (key === 'datetime') return source.date(u, field);
          return resolveValue(schema, source.project(u, field, schema), rctx);
        });
      }
      if (n.kind === 'element' && Array.isArray(n.children)) n.children.forEach(visit);
      if (n.kind === 'slot' && Array.isArray(n.children)) n.children.forEach(visit);
    };
    if (Array.isArray(loop.children)) loop.children.forEach(visit);
    const rows = units.map(({ id, unit }) => Object.fromEntries([['id', id], ...readers.map(([key, read]) => [key, read(unit)])]));
    const schema: ListProp = list
      ? {
          type: 'list',
          label: list.schema.label,
          itemLabel: list.schema.itemLabel || 'Item',
          fields: fields as ListProp['fields'],
          default: []
        }
      : { type: 'list', label: 'Entries', itemLabel: 'Entry', fields: fields as ListProp['fields'], default: [] };
    loops.set(loop.id, { rows, schema, collection, entries, ...(today ? { today } : {}) });
  }
  return { tree: { ...tree, nodes: copy }, loops };
}

/** How a loop's places read one of its rows: the field's schema, a condition on it, its value as a place takes it, a date. */
interface RowSource {
  schema(field: string): PropSchema | undefined;
  holds(unit: unknown, field: string, c: Condition): boolean;
  project(unit: unknown, field: string, target: PropSchema): unknown;
  date(unit: unknown, field: string): string;
}

/** A collection loop's rows: each an entry of `collection`, read as any entry field is. */
function entrySource(state: ProjectState, collection: Collection): RowSource {
  return {
    schema: (field) => rowFieldSchema(collection, field),
    holds: (e, field, c) =>
      conditionHolds(c, rowFieldValue(state, collection, e as EntryDoc, field, 'raw'), (v) =>
        entryFieldPresent({ collection, entry: e as EntryDoc }, field, v)
      ),
    project: (e, field, target) => {
      // Each entry's credits (`authors`, #4338) fill a section's list as a list field's rows would, each item field
      // from the cell of its own name: a loop's binding names no map.
      const list = field === AUTHORS_FIELD && target.type === 'list' ? entryListSchema(collection, field) : undefined;
      if (!list) return projectField(state, collection, e as EntryDoc, field, target);
      const rows = rowFieldValue(state, collection, e as EntryDoc, field);
      return listBindingItems(list, target, defaultListMap(list, target), Array.isArray(rows) ? (rows as ListItem[]) : [], String);
    },
    date: (e, field) =>
      isEntryDateField(collection, field) ? (rowFieldValue(state, collection, e as EntryDoc, field, 'raw') as string) : ''
  };
}

/**
 * The rows of the list field a repeat in a collection's layout shows, for the entry whose page is written: as the
 * layout reads them (see shared/entry-fields.ts), each with its ID. None outside an entry's page, or for a field
 * the collection does not have as a list (which validation reports).
 */
function entryListRows(
  state: ProjectState,
  loop: Pick<RepeatNode, 'list'>,
  place: LoopPlace
): { schema: ListFieldSchema; rows: ListItem[] } | undefined {
  const read = (loop.list as { $entry?: unknown }).$entry;
  const at = place.entry;
  const collection = at ? own(state.collections, at.collectionId) : undefined;
  const entry = collection && at ? own(collection.entries, at.entryId) : undefined;
  // A list field's rows, or an entry's credits (`authors`, #4338), which read as one.
  const schema = collection ? entryListSchema(collection, read) : undefined;
  if (!schema) return undefined;
  if (!collection || !entry) return { schema, rows: [] };
  const rows = entryFieldValue({ state, collection, entry, neighbours: {} }, read as string, 'shown');
  return { schema, rows: Array.isArray(rows) ? (rows as ListItem[]) : [] };
}

/**
 * A list field's rows: each a row of cells, as the entry's layout reads them. A cell holds something while the site
 * would show it: a link that goes somewhere (a document since removed goes nowhere), a picture, text that is not blank,
 * any number. A choice shown as words shows its option's label.
 */
function listSource(list: ListFieldSchema, rctx: ResolveContext): RowSource {
  const cells = list.fields && typeof list.fields === 'object' ? list.fields : {};
  const cellOf = (field: string) => own(cells, field);
  const value = (unit: unknown, field: string) => {
    const row = unit as Record<string, unknown>;
    return Object.hasOwn(row, field) ? row[field] : cellOf(field)?.default;
  };
  const present = (field: string, v: unknown) => {
    const cell = cellOf(field);
    if (cell?.type === 'link') return resolveLink(v as never, rctx) !== null;
    if (cell?.type === 'number') return typeof v === 'number' && Number.isFinite(v);
    return entryValuePresent(v);
  };
  return {
    schema: (field) => cellOf(field) as PropSchema | undefined,
    holds: (u, field, c) => conditionHolds(c, value(u, field), (v) => present(field, v)),
    project: (u, field, target) => {
      const cell = cellOf(field);
      const v = value(u, field);
      if (cell?.type === 'enum' && target.type === 'string') return asType('string', cell.options?.find((o) => o?.value === v)?.label ?? v);
      return asType(target.type, v);
    },
    date: () => ''
  };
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
