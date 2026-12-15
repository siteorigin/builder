/** Prepare the tree and resolve its collection rows for the Svelte file being written. */
import type {
  Collection,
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
import { projectField, rowFieldSchema, rowFieldValue } from '@shared/collection-rows';
import { emptyFor } from './entry-template';
import { defaultListMap, entryListField as entryListSchema, listBindingItems } from '@shared/entry-list-binding';
import { AUTHORS_FIELD } from '@shared/authors';
import { resolveLink, resolveValue, type ResolveContext } from './resolve';
import { loopRowsEntries, type LoopPlace, type LoopRows } from './collection-loops';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/** The places of an element that can show an entry's field, as the element takes each. */
const CONTENT = ['text', 'datetime', 'image', 'fallbackAlt', 'link', 'label', 'ariaLabel'] as const;
/** The places that are the layout's own, the same in every row: one bound to an entry falls back to an empty value. */
const STRUCTURE = ['tag', 'action', 'appearance', 'icon', 'iconPosition'] as const;

/** The item field a place reads, or undefined when it reads none. */
const itemField = (v: unknown): string | undefined => (isBinding(v) && '$item' in v && typeof v.$item === 'string' ? v.$item : undefined);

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
