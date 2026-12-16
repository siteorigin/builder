/**
 * Collections shown in lists (#677): placed sections whose list property is connected to a collection
 * (`InstanceNode.listSources`), collection loops (repeats over `{ $query }` or `{ $archive }`), repeats over a list
 * field of the entry a collection's layout shows (`{ $entry }`, #2937), and what the elements inside each read of its
 * rows (`{ $item: field }`). What can be wrong with each, said the same way by validation,
 * by the edits that make them, and by the check that refuses any batch leaving one of them broken (a collection
 * removed, a field retyped, a list property renamed), whichever operation did it.
 */
import type {
  ChoiceConnection,
  Collection,
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  ListFieldSchema,
  ListItem,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  RepeatNode
} from '@shared/types';
import {
  conditionRef,
  isBinding,
  isBindingRef,
  isCollectionLoop,
  isComparison,
  isEntryBinding,
  isEntryListLoop,
  isRowLoop
} from '@shared/types';
import { CURRENT_COLLECTION, ENTRY_ORDER_FIELD, TODAY, normalizeCollectionQuery, type CollectionQuery } from '@shared/collection-query';
import { isDateFieldValue } from '@shared/dates';
import { fieldFitProblem, listEmptyMessage, normalizeConnection, rowFieldSchema } from '@shared/collection-rows';
import { TEXT_LIMITS, tooLongMessage } from '@shared/text-limits';
import {
  ENTRY_CONTENT_FIELDS,
  entryChoiceProblem,
  entryComparisonProblem,
  entryFieldLabel,
  entryRowsBindingProblem,
  isEntryDateField,
  isShownOnly
} from '@shared/entry-fields';
import { galleryFitProblem } from '@shared/gallery-field';
import { entryListField as entryListSchema, rowListFitProblem, rowListSchema } from '@shared/entry-list-binding';
import { acceptedTypes, bindingProblem, bindingSlots } from './schema';
import { requiredGap, requiredKindFits } from '@shared/required';
import { formDestinationLookup, type FormDestinationLookup } from './form-destinations';
import { RECORD_CARD_FACTS, chosenCardFields, isFactField, termNamed } from '@shared/entry-feed';
import { resolveArchivePreset } from '@shared/archive-presets';
import { collectionKind } from '@shared/collections';
import { collectionDirection, collectionLanguage } from '@shared/languages';
import { visitorTextPiece } from '@shared/visitor-text';
import { allTrees, childLists, displayName, fail, getNode } from './tree';
import { newId } from '@shared/ids';
import {
  CHOICE_SOURCE_TYPES,
  DEFAULT_CHOICE_LABEL_FIELD,
  FORM_FIELDS_PROP,
  choiceConnectionProblem,
  choiceLabelProblem,
  normalizeChoiceConnection,
  takesChoiceSources
} from '@shared/form-choice-sources';
import { normalizeChoices } from './values';
import { placedDefaultItems, placedItemIndex } from './install';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/** One problem: where it is, a key that names it across states, and what to say (it follows the node's name). */
export interface SourceProblem {
  owner: OwnerRef;
  /** The tree's name ("Home", "Team layout"). */
  label: string;
  node: GraphNode;
  nodeId: string;
  key: string;
  message: string;
  /** It lets an entry's text decide where a contact form sends what visitors write (formDestinationProblems). */
  destination?: true;
}

/** What follows a problem's own words when an entry would decide where a form sends: why it cannot. */
const NEVER_FROM_ENTRY = "a form's destination is set on the form, never read from an entry.";

/** A placed component's property by its label, quoted, for a message. */
const propLabel = (state: ProjectState, n: InstanceNode, prop: string) =>
  `“${own(own(state.components, n.definitionId)?.properties, prop)?.label ?? prop}”`;

/** The fields a query filters and sorts by that are not an entry's (see shared/collection-query.ts). */
const QUERY_ONLY = new Set(['id', 'slug']);
/**
 * A row's fields no query reads: a link to the entry's page is the row's, not a value to filter or sort by, and a card's
 * picture is worked out from several fields, which the site's own filtering cannot do.
 */
const UNQUERIED = new Set(['entryLink', 'cardImage']);
/** Whether `field` reads a list field's rows, which no query filters or sorts by. */
const listRows = (collection: Collection, field: string) =>
  field.startsWith('field.') && own(collection.settings.fields, field.slice(6))?.type === 'list';
/** Whether a query can read `field` of `collection`'s entries. */
const queryable = (collection: Collection, field: string) =>
  QUERY_ONLY.has(field) ||
  (!UNQUERIED.has(field) && !isShownOnly(field) && !listRows(collection, field) && !!rowFieldSchema(collection, field));

/** Which collection a query reads where it is placed: the one it names, or for `$current` the one whose layout it is in. */
export function queryCollectionOf(
  state: ProjectState,
  owner: OwnerRef,
  query: Pick<CollectionQuery, 'collectionId'>
): Collection | undefined {
  const id =
    query.collectionId === CURRENT_COLLECTION
      ? owner.kind === 'template' || owner.kind === 'archive'
        ? owner.id
        : undefined
      : query.collectionId;
  return id !== undefined ? own(state.collections, id) : undefined;
}

/** What is wrong with a query placed in `owner`'s tree, or null. */
export function queryProblem(state: ProjectState, owner: OwnerRef, raw: unknown): string | null {
  const query = normalizeCollectionQuery(raw);
  if (!query)
    return 'reads a collection by a query that cannot be read: name its collection, and give each filter a field, an operator and a value.';
  if (query.collectionId === CURRENT_COLLECTION && owner.kind !== 'template' && owner.kind !== 'archive')
    return owner.kind === 'component'
      ? "reads the collection of the page it is on, which a component's design, shown on every page that places it, cannot: name the collection."
      : "reads the collection of the page it is on, which only a collection's layout or archive layout has: name the collection.";
  if (query.excludeCurrent && owner.kind !== 'template')
    return "leaves out the entry whose page it is on, which only a collection's layout has.";
  const collection = queryCollectionOf(state, owner, query);
  if (!collection) return `reads the collection “${query.collectionId}”, which the project does not have.`;
  const name = collection.settings.name;
  for (const c of query.where ?? []) {
    if (listRows(collection, c.field))
      return `filters by "${c.field.slice(0, 60)}", a list of rows, which a query does not filter by: test whether it has any rows with a condition instead.`;
    if (!queryable(collection, c.field)) return `filters by "${c.field.slice(0, 60)}", which entries of ${name} do not have.`;
    // A custom date compares with a date it can hold (a day, or a day and time when it includes one), or today: any
    // other text would be compared letter by letter and pick entries by accident (#4228).
    const date = c.field.startsWith('field.') ? own(collection.settings.fields, c.field.slice(6)) : undefined;
    if (date?.type === 'date' && c.op !== 'exists' && c.op !== 'contains') {
      const values = Array.isArray(c.value) ? c.value : [c.value];
      const odd = values.find((v) => v !== '' && !(v === TODAY && c.op !== 'in') && !isDateFieldValue(v, date.time));
      if (odd !== undefined)
        return `filters ${date.label} by ${JSON.stringify(odd)?.slice(0, 40)}, which is not ${date.time ? 'a date written YYYY-MM-DD or a date and time written YYYY-MM-DDTHH:MM' : 'a date written YYYY-MM-DD'}.`;
    }
    // A grouping's terms are named by ID or label: one it no longer has would leave the list empty.
    const taxonomy = filterTaxonomy(c.field);
    if (taxonomy === undefined || c.op === 'exists') continue;
    const values = Array.isArray(c.value) ? c.value : [c.value];
    const named = values.filter((v) => typeof v === 'string' && termNamed(collection, taxonomy, v.trim()) !== undefined);
    if (c.op === 'in' ? !named.length : named.length !== values.length)
      return `filters by a term of “${rowFieldSchema(collection, c.field)?.label ?? taxonomy}” that it does not have (${values
        .map((v) => JSON.stringify(v))
        .join(', ')
        .slice(0, 80)}).`;
  }
  for (const s of query.sort ?? [])
    if (listRows(collection, s.field)) return `sorts by "${s.field.slice(0, 60)}", a list of rows, which a query does not sort by.`;
  for (const s of query.sort ?? [])
    if (s.field !== ENTRY_ORDER_FIELD && !queryable(collection, s.field))
      return `sorts by "${s.field.slice(0, 60)}", which entries of ${name} do not have.`;
  return null;
}

/** The grouping a query's filter field reads terms of ("categories", "terms.tags"), or undefined. */
const filterTaxonomy = (field: string) => (field === 'categories' ? 'categories' : field.startsWith('terms.') ? field.slice(6) : undefined);

/** One term named in a query's filter: its words, where the list is, which query, and how to write other words. */
export interface QueryTermSlot {
  value: string;
  /** Where the list is, for a refusal (read only then: a node elsewhere that cannot be named never blocks a change). */
  where: () => string;
  query: object;
  /** The filter it is in: an `in` filter's other terms list the same entries whatever this one names of theirs. */
  clause: object;
  store: (value: string) => void;
}

/**
 * Every term a filter names (by ID or label) of one grouping, in every query reading its collection: collection loops
 * and connected lists, in every tree but a theme's designs (fixed theme data). Read before a term changes, each slot's
 * `store` can then name by ID what it named before, so the list keeps listing what it did.
 */
export function queryTermSlots(state: ProjectState, collectionId: string, taxonomyId: string): QueryTermSlot[] {
  const out: QueryTermSlot[] = [];
  const visit = (owner: OwnerRef, where: () => string, query: unknown) => {
    if (!query || typeof query !== 'object' || queryCollectionOf(state, owner, query as CollectionQuery)?.settings.id !== collectionId)
      return;
    const clauses = (query as CollectionQuery).where;
    if (!Array.isArray(clauses)) return;
    for (const c of clauses) {
      if (!c || typeof c.field !== 'string' || filterTaxonomy(c.field) !== taxonomyId || c.op === 'exists') continue;
      if (Array.isArray(c.value)) {
        const values = c.value;
        values.forEach((v, i) => typeof v === 'string' && out.push({ value: v, where, query, clause: c, store: (w) => (values[i] = w) }));
      } else if (typeof c.value === 'string') out.push({ value: c.value, where, query, clause: c, store: (w) => (c.value = w) });
    }
  };
  for (const { owner, tree, label } of allTrees(state)) {
    if (owner.kind === 'component' && own(state.components, owner.id)?.owner === 'theme') continue;
    for (const n of Object.values(tree?.nodes ?? {})) {
      if (!n || typeof n !== 'object') continue;
      const where = () => `“${displayName(state, n)}” in ${label}`;
      if (n.kind === 'instance' && n.listSources && typeof n.listSources === 'object')
        for (const raw of Object.values(n.listSources)) visit(owner, where, (raw as { query?: unknown } | undefined)?.query);
      if (n.kind === 'instance' && n.choiceSources && typeof n.choiceSources === 'object')
        for (const raw of Object.values(n.choiceSources)) visit(owner, where, (raw as { query?: unknown } | undefined)?.query);
      if (n.kind === 'repeat' && isCollectionLoop(n)) visit(owner, where, (n.list as { $query?: unknown }).$query);
    }
  }
  return out;
}

/** What is wrong with a list source's empty-state message (#2870), or null: it is text, one line's worth, or left out. */
function emptyProblem(raw: unknown): string | null {
  const empty = raw && typeof raw === 'object' ? (raw as { empty?: unknown }).empty : undefined;
  if (empty === undefined) return null;
  if (typeof empty !== 'string') return 'a message for when nothing matches that is not text.';
  if (empty.length > TEXT_LIMITS.listEmpty)
    return `a message for when nothing matches that is too long: ${tooLongMessage(empty.length, TEXT_LIMITS.listEmpty)}`;
  return null;
}

/** What is wrong with one list property's connection to a collection, or null. */
export function connectionProblem(state: ProjectState, owner: OwnerRef, node: InstanceNode, prop: string, raw: unknown): string | null {
  const def = own(state.components, node.definitionId);
  if (!def) return null;
  const schema = own(def.properties, prop);
  // A list that fills itself (posts, pages) shows the collection instead while connected.
  if (schema?.type !== 'list') return `connects "${prop.slice(0, 60)}" to a collection, but ${def.name} has no list of that name.`;
  if (isBinding(own(node.props, prop)))
    return `connects “${schema.label}” to a collection while it is passed down from the design around it. Unbind it first.`;
  const browse = raw && typeof raw === 'object' ? (raw as { browse?: unknown }).browse : undefined;
  if (browse !== undefined && browse !== true)
    return `connects “${schema.label}” with visitor browsing that is not on: leave it out to turn it off.`;
  const empty = emptyProblem(raw);
  if (empty) return `connects “${schema.label}” with ${empty}`;
  const connection = normalizeConnection(raw);
  if (!connection)
    return `connects “${schema.label}” to a collection in a form that cannot be read: a query, and which entry field fills each item field.`;
  const query = queryProblem(state, owner, connection.query);
  if (query) return `connects “${schema.label}”, but ${query.replace(/^reads a collection/, 'reads its collection')}`;
  const collection = queryCollectionOf(state, owner, connection.query)!;
  for (const [field, source] of Object.entries(connection.fields)) {
    const target = own(schema.fields, field);
    if (!target) return `fills "${field.slice(0, 60)}" of “${schema.label}”, which its items do not have.`;
    const from = rowFieldSchema(collection, source);
    if (!from)
      return `fills “${target.label}” of “${schema.label}” from "${source.slice(0, 60)}", which entries of ${collection.settings.name} do not have.`;
    const fit = fieldFitProblem(from, target);
    if (fit) return `fills “${target.label}” of “${schema.label}”, but ${fit}`;
  }
  // Every item shows an entry: one an item must have is filled from it, never left at its sample value, and from a
  // field every entry has (an entry's title), never one that can be empty.
  const unfilled = Object.entries(schema.fields).find(([field, f]) => f.required && !Object.hasOwn(connection.fields, field));
  if (unfilled)
    return `leaves “${unfilled[1].label}” of “${schema.label}” unfilled, which every item needs: choose the entry field that fills it.`;
  for (const [field, source] of Object.entries(connection.fields)) {
    const target = schema.fields[field];
    const from = rowFieldSchema(collection, source)!;
    // Of a kind that shows as its own too (requiredKindFits): a number shown as text (a reading time of none) can be blank.
    const gap = target.required
      ? !requiredKindFits(from.type, target.type)
        ? `“${target.label}” is required, but “${from.label}” is a ${from.type}, which can show as nothing`
        : requiredGap(from, target)
      : null;
    if (gap) return `fills “${target.label}” of “${schema.label}”, but ${gap}: fill it from a field every entry has, such as the title.`;
  }
  return null;
}

/** The row loop (a collection loop, or an entry's list) each node of a tree is repeated by. */
function enclosingLoops(tree: NodeTree): Map<string, RepeatNode> {
  const out = new Map<string, RepeatNode>();
  const visit = (id: string, loop: RepeatNode | undefined, depth: number) => {
    const n = own(tree.nodes, id);
    if (!n || depth > 200) return;
    if (loop) out.set(id, loop);
    const inner = n.kind === 'repeat' ? (isRowLoop(n) ? n : undefined) : loop;
    for (const cl of childLists(n)) for (const c of cl.ids) visit(c, inner, depth + 1);
  };
  for (const id of Array.isArray(tree.rootIds) ? tree.rootIds : []) visit(id, undefined, 0);
  return out;
}

/** The collection a loop shows, where it is placed. */
export function loopCollection(state: ProjectState, owner: OwnerRef, loop: Pick<RepeatNode, 'list'>): Collection | undefined {
  const list = loop.list as Record<string, unknown>;
  if (Object.hasOwn(list, '$archive')) return owner.kind === 'archive' ? own(state.collections, owner.id) : undefined;
  const q = normalizeCollectionQuery(list.$query);
  return q ? queryCollectionOf(state, owner, q) : undefined;
}

/**
 * What the elements a row loop repeats read of each row (`{ $item: field }`): the fields of a collection's entries, or
 * the cells of the list field whose rows it shows.
 */
export interface RowScope {
  /** The rows, as a message names them: "entries of Projects", "rows of “FAQs”". */
  rows: string;
  /** The collection whose entries are the rows; absent for a list field's rows. */
  collection?: Collection;
  /** The list field whose rows they are, by its schema. */
  list?: ListFieldSchema;
  /** A field each row has, by its schema, or undefined. */
  field(name: string): PropSchema | undefined;
  /** Whether a field is a date (YYYY-MM-DD), which a `<time>` can state. */
  date(name: string): boolean;
  /** Why a condition cannot compare a field with one value, or null. */
  comparison(name: string): string | null;
}

/** The list field a repeat over an entry's list shows the rows of, with its schema, in a collection's layout. */
export function entryListField(
  state: ProjectState,
  owner: OwnerRef,
  loop: Pick<RepeatNode, 'list'>
): { collection: Collection; name: string; schema: ListFieldSchema } | undefined {
  const read = (loop.list as { $entry?: unknown }).$entry;
  const collection = owner.kind === 'template' ? own(state.collections, owner.id) : undefined;
  // A list field's rows, or an entry's credits (`authors`, #4338), which read as one.
  const schema = collection ? entryListSchema(collection, read) : undefined;
  if (!collection || !schema || typeof read !== 'string') return undefined;
  return { collection, name: read.startsWith('field.') ? read.slice(6) : read, schema };
}

/** What each row of a loop placed in `owner`'s tree holds, or undefined when its rows cannot be read. */
export function loopScope(state: ProjectState, owner: OwnerRef, loop: Pick<RepeatNode, 'kind' | 'list'>): RowScope | undefined {
  if (isEntryListLoop(loop)) {
    const at = entryListField(state, owner, loop);
    if (!at) return undefined;
    const cells = at.schema.fields && typeof at.schema.fields === 'object' ? at.schema.fields : {};
    const label = typeof at.schema.label === 'string' && at.schema.label ? at.schema.label : at.name;
    return {
      rows: `rows of “${label}”`,
      list: at.schema,
      field: (name) => own(cells, name) as PropSchema | undefined,
      date: () => false,
      comparison: () => null
    };
  }
  const collection = loopCollection(state, owner, loop);
  if (!collection) return undefined;
  return {
    rows: `entries of ${collection.settings.name}`,
    collection,
    field: (name) => rowFieldSchema(collection, name),
    date: (name) => isEntryDateField(collection, name),
    comparison: (name) => entryComparisonProblem(collection, name)
  };
}

/** What is wrong with a repeat over a list field of the entry shown, placed in `owner`'s tree, or null. */
function entryListProblem(state: ProjectState, owner: OwnerRef, list: Record<string, unknown>): string | null {
  if (owner.kind !== 'template') return "repeats the rows of an entry's list field, which only a collection's layout has.";
  if (Object.keys(list).length !== 1) return "repeats an entry's list field together with something else; repeat one of them.";
  const collection = own(state.collections, owner.id);
  if (!collection) return null;
  const read = list.$entry;
  if (entryListSchema(collection, read)) return null;
  const f = typeof read === 'string' && read.startsWith('field.') ? own(collection.settings.fields, read.slice(6)) : undefined;
  if (!f || typeof f !== 'object')
    return `repeats "${String(read).slice(0, 60)}", which entries of ${collection.settings.name} do not have. Repeat one of its list fields ("field.<name>"), or its authors ("authors").`;
  if (f.type !== 'list') return `repeats “${f.label}”, which is not a list field: only a list field's rows can be repeated.`;
  return null;
}

/** What is wrong with a row loop (a collection loop, or a repeat over an entry's list) placed in `owner`'s tree, or null. */
export function loopProblem(
  state: ProjectState,
  owner: OwnerRef,
  tree: NodeTree,
  node: RepeatNode,
  parentsOf?: Map<string, GraphNode>
): string | null {
  const list = node.list as Record<string, unknown>;
  if (Object.hasOwn(list, '$entry')) {
    const problem = entryListProblem(state, owner, list);
    if (problem) return problem;
  } else if (Object.hasOwn(list, '$archive')) {
    if (owner.kind === 'archive' && list.$archive === true && Object.hasOwn(list, 'browse') && Object.keys(list).length === 2)
      return "has visitor browsing of its own, but it repeats the index page's entries, which visitors browse by the collection's browse setting. Leave it out.";
    if (owner.kind !== 'archive' || list.$archive !== true || Object.keys(list).length !== 1)
      return "repeats the entries of the archive page it is on, which only a collection's archive layout has.";
  } else if (Object.keys(list).some((k) => k !== '$query' && k !== 'browse' && k !== 'empty'))
    return 'repeats a collection by a query together with something else; repeat one of them.';
  else if (Object.hasOwn(list, 'browse') && list.browse !== true)
    return 'has visitor browsing that is not on: leave it out to turn it off.';
  else if (emptyProblem(list)) return `has ${emptyProblem(list)}`;
  else {
    const problem = queryProblem(state, owner, list.$query);
    if (problem) return problem;
  }
  // One list at a time: each row's elements read its entry, never a row of another list around or inside it.
  const parents = parentsOf ?? parentNodes(tree);
  for (let at = parents.get(node.id), hops = 0; at && hops < 200; at = parents.get(at.id), hops++)
    if (at.kind === 'repeat') return 'is inside another list. Show a collection in a list of its own.';
  const inside = new Set<string>();
  const visit = (id: string) => {
    const n = own(tree.nodes, id);
    if (!n || inside.has(id)) return;
    inside.add(id);
    for (const cl of childLists(n)) cl.ids.forEach(visit);
  };
  node.children.forEach(visit);
  if ([...inside].some((id) => tree.nodes[id]?.kind === 'repeat'))
    return 'holds another list inside it. Show one list at a time: each item reads its own entry.';
  return null;
}

/** Each node's parent in a tree. */
function parentNodes(tree: NodeTree): Map<string, GraphNode> {
  const parents = new Map<string, GraphNode>();
  for (const p of Object.values(tree.nodes))
    if (p && typeof p === 'object') for (const cl of childLists(p)) for (const c of cl.ids) parents.set(c, p);
  return parents;
}

/**
 * What is wrong with what one element inside a loop reads of its entries: each a message that follows its name, with
 * the place it is about (a field, or a section's property), which names it apart from its wording.
 */
export function loopBindingProblems(
  state: ProjectState,
  scope: RowScope,
  n: GraphNode,
  destination: FormDestinationLookup = formDestinationLookup(state),
  routesOnly = false
): Array<{ place: string; message: string; destination?: true }> {
  const found: Array<{ place: string; message: string; destination?: true }> = [];
  for (const slot of bindingSlots(n)) {
    const out = {
      push: (message: string, routes?: true) =>
        found.push({ place: `${slot.field}:${slot.prop ?? ''}`, message, ...(routes ? { destination: routes } : {}) })
    };
    const condition = slot.field === 'when' || slot.field === 'unless';
    const b = condition ? conditionRef(slot.value) : isBindingRef(slot.value) ? slot.value : undefined;
    if (!b || !isBinding(b) || !('$item' in b)) continue;
    const field = b.$item;
    const schema = typeof field === 'string' ? scope.field(field) : undefined;
    if (!schema) {
      if (!routesOnly) out.push(`shows "${String(field).slice(0, 60)}", which ${scope.rows} do not have.`);
      continue;
    }
    // Where a form sends what visitors write is the site's own, never an entry's: its service, its setting, or a
    // design's property that passes one of them on. Said before anything else about the field (a choice field damaged
    // by hand still hands the entry's value on), so the export always sees it.
    if (slot.field === 'prop' && n.kind === 'instance' && slot.prop !== undefined && destination(n.definitionId, slot.prop)) {
      out.push(
        `takes where it sends what visitors write (${propLabel(state, n, slot.prop)}) from “${schema.label}”; ${NEVER_FROM_ENTRY}`,
        true
      );
      continue;
    }
    // A theme's design is checked for nothing else (collectionSourceProblems).
    if (routesOnly) continue;
    if (schema.type === 'enum' && !Array.isArray((schema as { options?: unknown }).options)) continue;
    if (!ENTRY_CONTENT_FIELDS.has(slot.field)) {
      out.push(
        `takes its ${slot.field} from “${schema.label}”; that is the list's own, the same for every entry. Only content can show an entry's field.`
      );
      continue;
    }
    if (slot.field === 'datetime' && !scope.date(field)) {
      out.push(`states “${schema.label}” as its date, which is not a date.`);
      continue;
    }
    const nested = slot.field === 'prop' && n.kind === 'instance' ? state.components[n.definitionId]?.properties : undefined;
    if (slot.field === 'prop' && !(nested && slot.prop !== undefined && Object.hasOwn(nested, slot.prop))) {
      out.push(`shows “${schema.label}” in "${slot.prop}", which the placed component does not have.`);
      continue;
    }
    const ok = acceptedTypes(n, slot.field, nested?.[slot.prop!]);
    if (ok && !ok.includes(schema.type)) {
      out.push(
        `shows “${schema.label}” (${schema.type === 'string' ? 'text' : schema.type}) as its ${slot.field === 'prop' ? `"${slot.prop}"` : slot.field}, which needs ${ok.map((t) => (t === 'string' ? 'text' : t)).join(' or ')}.`
      );
      continue;
    }
    const choice = slot.field === 'prop' ? entryChoiceProblem(schema, nested?.[slot.prop!]) : null;
    if (choice) {
      out.push(`shows “${schema.label}” in "${slot.prop}", but it ${choice}`);
      continue;
    }
    // A gallery's photos fill a list of pictures, as in a collection's layout (see shared/gallery-field.ts).
    const fit =
      slot.field === 'prop' && schema.type === 'list'
        ? scope.collection
          ? (entryRowsBindingProblem(scope.collection, field) ?? rowListFitProblem(field, schema, nested?.[slot.prop!]))
          : galleryFitProblem(schema, nested?.[slot.prop!])
        : null;
    if (fit) {
      out.push(`shows “${schema.label}” in "${slot.prop}", but ${fit}`);
      continue;
    }
    const comparison = condition && isComparison(slot.value) ? slot.value : undefined;
    const compared = comparison ? scope.comparison(field) : null;
    if (compared) {
      out.push(`compares ${compared}`);
      continue;
    }
    const problem = bindingProblem(
      state,
      { node: n, field: slot.field, prop: slot.prop, comparison },
      scope.collection && slot.field === 'prop' ? rowListSchema(field, schema, nested?.[slot.prop!]) : schema
    );
    if (problem) out.push(problem);
  }
  return found;
}

/**
 * Why a list of a placement would fill where a contact form sends what visitors write from entries or pages, or null:
 * connected to a collection, a list that fills itself (a feed), or a page list whose items take what they leave empty
 * from the pages they link to, when its items pass a field on to a form's service or setting.
 */
export function listDestinationProblem(
  state: ProjectState,
  node: InstanceNode,
  prop: string,
  destination: FormDestinationLookup
): string | null {
  const def = own(state.components, node.definitionId);
  const schema = def ? own(def.properties, prop) : undefined;
  if (!def || schema?.type !== 'list') return null;
  const connected = !!node.listSources && Object.hasOwn(node.listSources, prop);
  // Asked last: a list filled by hand never needs the walk over the project's designs.
  if ((!connected && !schema.feed && !schema.pageTeaser) || !destination(def.id, prop)) return null;
  const pages = !connected && !schema.feed;
  // A page list's items take what they leave empty from the pages they link to (shared/page-teasers.ts).
  const from = connected ? "a collection's entries" : schema.feed ? "the site's entries" : 'the pages its items link to';
  return `fills where it sends what visitors write (“${schema.label}”) from ${from}; ${pages ? "a form's destination is set on the form, never read from a page." : NEVER_FROM_ENTRY}`;
}

/**
 * What lets an entry decide where a placement's contact form sends what visitors write, outside a collection loop
 * (loopBindingProblems says it there): in a collection's layout, a form's service or setting (or a design's property
 * that passes one on) read from the entry; and anywhere, a list that passes its items on to them filled from a
 * collection or a feed. Each with the place it is about.
 */
function destinationProblems(
  state: ProjectState,
  owner: OwnerRef,
  n: GraphNode,
  destination: FormDestinationLookup
): Array<{ place: string; message: string }> {
  if (n.kind !== 'instance') return [];
  const out: Array<{ place: string; message: string }> = [];
  const collection = owner.kind === 'template' ? own(state.collections, owner.id) : undefined;
  if (collection && n.props && typeof n.props === 'object')
    for (const [prop, v] of Object.entries(n.props))
      if (isEntryBinding(v) && destination(n.definitionId, prop))
        out.push({
          place: `entry:${prop}`,
          message: `takes where it sends what visitors write (${propLabel(state, n, prop)}) from the entry's “${entryFieldLabel(collection, String(v.$entry))}”; ${NEVER_FROM_ENTRY}`
        });
  const def = own(state.components, n.definitionId);
  for (const prop of Object.keys(def?.properties ?? {})) {
    const problem = listDestinationProblem(state, n, prop, destination);
    if (problem) out.push({ place: `list:${prop}`, message: problem });
  }
  return out;
}

/** Whether a node reads an item field (`{ $item }`) in any of its binding places. */
export const readsItem = (n: GraphNode): boolean =>
  bindingSlots(n).some((sl) => {
    const b = sl.field === 'when' || sl.field === 'unless' ? conditionRef(sl.value) : sl.value;
    return isBinding(b) && '$item' in b;
  });

/** The nodes of a tree a collection loop repeats, each with its loop. */
export function loopMembers(tree: NodeTree): ReadonlyMap<string, RepeatNode> {
  return enclosingLoops(tree);
}

/** A page group can disappear with its list or with a nested group that follows the list. */
export function holdsRowLoop(tree: NodeTree, node: GraphNode): boolean {
  return (
    node.kind === 'element' &&
    node.children.some((id) => {
      const child = tree.nodes[id];
      return child && (isRowLoop(child) || (child.kind === 'element' && child.collapseEmpty));
    })
  );
}

/**
 * Every problem with the project's connected lists, collection loops and what their elements read, and every place an
 * entry would decide where a contact form sends (destinationProblems), in every tree but a theme's designs (fixed
 * theme data, checked when the theme is built).
 */
export function collectionSourceProblems(
  state: ProjectState,
  trees: Array<{ owner: OwnerRef; tree: NodeTree; label: string }> = allTrees(state),
  destination: FormDestinationLookup = formDestinationLookup(state)
): SourceProblem[] {
  const out: SourceProblem[] = [];
  for (const { owner, tree, label } of trees) {
    const def: ComponentDefinition | undefined = owner.kind === 'component' ? state.components[owner.id] : undefined;
    if (!tree?.nodes || typeof tree.nodes !== 'object') continue;
    // A theme's design is fixed theme data, checked when the theme is built, but read from the project's files like any
    // other: whether an entry decides where its form sends is still checked, since the website shows what it says.
    const themed = def?.owner === 'theme';
    const loops = enclosingLoops(tree);
    let parents: Map<string, GraphNode> | undefined;
    for (const n of Object.values(tree.nodes)) {
      if (!n || typeof n !== 'object') continue;
      if (!themed && n.kind === 'instance' && n.listSources && typeof n.listSources === 'object')
        for (const [prop, raw] of Object.entries(n.listSources)) {
          const problem = connectionProblem(state, owner, n, prop, raw);
          if (problem)
            out.push({ owner, label, node: n, nodeId: n.id, key: `${owner.kind}:${owner.id}:${n.id}:list:${prop}`, message: problem });
        }
      if (!themed && n.kind === 'instance' && n.choiceSources && typeof n.choiceSources === 'object')
        for (const { itemId, question, problem } of choiceSourceProblems(state, owner, n))
          out.push({
            owner,
            label,
            node: n,
            nodeId: n.id,
            key: `${owner.kind}:${owner.id}:${n.id}:choices:${itemId}`,
            message: `has a question, “${question}”, that ${problem}`
          });
      if (!themed && isRowLoop(n) && n.kind === 'repeat') {
        const problem = loopProblem(state, owner, tree, n, (parents ??= parentNodes(tree)));
        if (problem) out.push({ owner, label, node: n, nodeId: n.id, key: `${owner.kind}:${owner.id}:${n.id}:loop`, message: problem });
      }
      const loop = loops.get(n.id);
      const scope = loop ? loopScope(state, owner, loop) : undefined;
      if (scope)
        for (const problem of loopBindingProblems(state, scope, n, destination, themed))
          out.push({
            owner,
            label,
            node: n,
            nodeId: n.id,
            key: `${owner.kind}:${owner.id}:${n.id}:item:${problem.place}${problem.destination ? ':destination' : ''}`,
            message: problem.message,
            ...(problem.destination ? { destination: true as const } : {})
          });
      for (const problem of destinationProblems(state, owner, n, destination))
        out.push({
          owner,
          label,
          node: n,
          nodeId: n.id,
          key: `${owner.kind}:${owner.id}:${n.id}:destination:${problem.place}`,
          message: problem.message,
          destination: true
        });
    }
  }
  return out;
}

/**
 * The places an entry's text (or a page's) would decide where a contact form sends what visitors write: a layout's
 * form reading its service or setting from the entry, a loop's from each row, or a list filled from entries or pages
 * that passes them on. Export refuses a project that has one, as edits refuse making one.
 */
export function formDestinationProblems(state: ProjectState): SourceProblem[] {
  return collectionSourceProblems(state).filter((p) => p.destination);
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

/** An empty-state message as a source keeps it: trimmed, and left out when blank (a non-text one is kept for loopProblem to refuse). */
const emptyOf = (raw: unknown): { empty?: unknown } =>
  raw === undefined ? {} : typeof raw === 'string' ? (listEmptyMessage(raw) ? { empty: listEmptyMessage(raw) } : {}) : { empty: raw };

/** instance.setListSource: connect a placed section's list property to a collection, or disconnect it (`null`). */
export function instanceSetListSource(
  state: ProjectState,
  tree: NodeTree,
  op: {
    owner: OwnerRef;
    nodeId: string;
    prop: string;
    source: { query: Record<string, unknown>; fields: Record<string, string>; browse?: true; empty?: string } | null;
  }
): Record<string, never> {
  const node = getNode(tree, op.nodeId);
  if (node.kind !== 'instance') fail(`${displayName(state, node)} is not a placed section, so it has no list to connect.`);
  if (op.source === null) {
    // Its own items, kept all along, show again.
    if (node.listSources && Object.hasOwn(node.listSources, op.prop)) delete node.listSources[op.prop];
    if (node.listSources && !Object.keys(node.listSources).length) delete node.listSources;
    return {};
  }
  const connection = normalizeConnection(op.source);
  const problem = connectionProblem(state, op.owner, node, op.prop, connection ?? op.source);
  if (problem) fail(`${displayName(state, node)} ${problem}`);
  node.listSources = { ...(node.listSources ?? {}), [op.prop]: connection! };
  const routes = listDestinationProblem(state, node, op.prop, formDestinationLookup(state));
  if (routes) {
    delete node.listSources[op.prop];
    if (!Object.keys(node.listSources).length) delete node.listSources;
    fail(`${displayName(state, node)} ${routes}`);
  }
  return {};
}

/** The questions of a placed form, by row: its own list, or the definition's while it holds none. */
function formQuestions(def: ComponentDefinition, node: InstanceNode): ListItem[] {
  const value = Object.hasOwn(node.props ?? {}, FORM_FIELDS_PROP)
    ? node.props[FORM_FIELDS_PROP]
    : def.properties[FORM_FIELDS_PROP]?.default;
  return Array.isArray(value) ? (value as ListItem[]).filter((it) => !!it && typeof it === 'object' && typeof it.id === 'string') : [];
}

/** A question's name for a message: its label, else its position. */
const questionName = (items: readonly ListItem[], at: number) => {
  const label = items[at]?.label;
  return typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : `question ${at + 1}`;
};

/**
 * What is wrong with each form question of a placement that takes its choices from a collection: a collection, label
 * field or filter it reads that the project no longer has (see shared/form-choice-sources.ts).
 */
export function choiceSourceProblems(
  state: ProjectState,
  owner: OwnerRef,
  node: InstanceNode
): Array<{ itemId: string; question: string; problem: string }> {
  const def = own(state.components, node.definitionId);
  if (!def || !takesChoiceSources(def) || !node.choiceSources || typeof node.choiceSources !== 'object') return [];
  // A list bound from outside is only known where it is placed.
  if (isBinding(node.props?.[FORM_FIELDS_PROP])) return [];
  const items = formQuestions(def, node);
  const out: Array<{ itemId: string; question: string; problem: string }> = [];
  for (const [itemId, raw] of Object.entries(node.choiceSources)) {
    const at = items.findIndex((it) => it.id === itemId);
    if (at < 0 || !CHOICE_SOURCE_TYPES.includes(items[at].type as string)) continue;
    const problem = choiceConnectionProblem(state, raw) ?? queryProblem(state, owner, (raw as { query?: unknown }).query);
    if (problem) out.push({ itemId, question: questionName(items, at), problem });
  }
  return out;
}

/**
 * instance.setChoiceSource: give one question of a placed contact form the entries of a collection as its choices, or
 * (`null`) its own choices again, which it kept all along. `extras` are its own choices offered after the entries,
 * checked as a question's choices are, keeping the values earlier answers to them were sent as.
 */
export function instanceSetChoiceSource(
  state: ProjectState,
  tree: NodeTree,
  op: {
    owner: OwnerRef;
    nodeId: string;
    itemId: string;
    source: { query?: Record<string, unknown>; labelField?: string; extras?: unknown[] } | null;
  }
): Record<string, never> {
  const node = getNode(tree, op.nodeId);
  const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  if (node.kind !== 'instance' || !def || !takesChoiceSources(def))
    fail(`${displayName(state, node)} is not a contact form, so it has no questions to take choices from a collection.`);
  if (isBinding(node.props?.[FORM_FIELDS_PROP]))
    fail(`${displayName(state, node)} shows questions given to it from outside, which are changed where they come from.`);
  // A placement showing the form's own questions takes its copy of them first, each under the ID it then keeps.
  if (!Object.hasOwn(node.props ?? {}, FORM_FIELDS_PROP))
    node.props[FORM_FIELDS_PROP] = placedDefaultItems(op.owner, node, def.properties[FORM_FIELDS_PROP]?.default);
  if (!Array.isArray(node.props[FORM_FIELDS_PROP]))
    fail(`${displayName(state, node)} has questions that cannot be read. Change one of its fields first.`);
  const items = node.props[FORM_FIELDS_PROP] as ListItem[];
  const at = placedItemIndex(items, op.owner, node.id, op.itemId);
  if (at < 0) fail(`${displayName(state, node)} has no question "${op.itemId.slice(0, 60)}".`);
  const itemId = items[at].id;
  const name = questionName(items, at);
  if (op.source === null) {
    if (node.choiceSources && Object.hasOwn(node.choiceSources, itemId)) delete node.choiceSources[itemId];
    pruneChoiceSources(node, items);
    return {};
  }
  if (!CHOICE_SOURCE_TYPES.includes(items[at].type as string))
    fail(
      `“${name}” in ${displayName(state, node)} is not a dropdown or a single choice question, so it has no choices to take from a collection. Change its type first.`
    );
  // What the edit leaves out stays as the question has it: its query, the field that labels its choices, its extras.
  // Each saved part read on its own, so an edit repairing one that cannot be read keeps the others.
  const saved = (node.choiceSources && Object.hasOwn(node.choiceSources, itemId) ? node.choiceSources[itemId] : undefined) as
    Partial<Record<'query' | 'labelField' | 'extras', unknown>> | undefined;
  const wasQuery = saved && typeof saved === 'object' ? normalizeCollectionQuery(saved.query) : null;
  const wasLabel =
    saved && typeof saved === 'object' && typeof saved.labelField === 'string' && saved.labelField ? saved.labelField : undefined;
  const wasExtras =
    saved && typeof saved === 'object' && Array.isArray(saved.extras)
      ? (normalizeChoiceConnection({ query: { collectionId: '-' }, labelField: '-', extras: saved.extras })?.extras ?? [])
      : [];
  if (op.source.query === undefined && !wasQuery)
    fail(
      `“${name}” in ${displayName(state, node)} ${saved ? 'has a query that cannot be read' : 'takes no choices from a collection yet'}: name the collection in its query.`
    );
  const rawQuery = op.source.query ?? wasQuery!;
  const query = normalizeCollectionQuery(rawQuery);
  const extras = op.source.extras === undefined ? wasExtras : normalizeChoices(op.source.extras, `“${name}” → Extra choices`, wasExtras);
  // Another collection that lacks the field its choices were labelled with, chosen without naming another, labels them
  // by title; the same collection keeps its field, so one it no longer has is refused rather than quietly replaced.
  const target = query ? queryCollectionOf(state, op.owner, query) : undefined;
  const moved = !!query && query.collectionId !== wasQuery?.collectionId;
  const kept =
    wasLabel && target && !choiceLabelProblem(target, wasLabel)
      ? wasLabel
      : moved && wasLabel && target
        ? DEFAULT_CHOICE_LABEL_FIELD
        : wasLabel;
  const connection: ChoiceConnection = {
    query: query ?? (rawQuery as unknown as CollectionQuery),
    labelField: op.source.labelField ?? kept ?? DEFAULT_CHOICE_LABEL_FIELD,
    ...(extras.length ? { extras } : {})
  };
  const problem = choiceConnectionProblem(state, connection) ?? queryProblem(state, op.owner, connection.query);
  if (problem) fail(`“${name}” in ${displayName(state, node)} ${problem}`);
  node.choiceSources = { ...(node.choiceSources ?? {}), [itemId]: normalizeChoiceConnection(connection)! };
  pruneChoiceSources(node, items);
  return {};
}

/**
 * Drop the connections of questions a placed form no longer has, or no longer asks as a dropdown or single choice: a
 * connection left behind would come back to life, unchecked in the meantime, when the question did.
 */
export function pruneChoiceSources(node: InstanceNode, items: readonly unknown[]): void {
  if (!node.choiceSources) return;
  const ids = new Set(
    items.flatMap((it) =>
      it &&
      typeof it === 'object' &&
      typeof (it as ListItem).id === 'string' &&
      CHOICE_SOURCE_TYPES.includes((it as ListItem).type as string)
        ? [(it as ListItem).id]
        : []
    )
  );
  for (const id of Object.keys(node.choiceSources)) if (!ids.has(id)) delete node.choiceSources[id];
  if (!Object.keys(node.choiceSources).length) delete node.choiceSources;
}

/**
 * A new row loop, for node.insert: a repeat over a query's entries, (`archive`) the archive page's, or (`entryList`)
 * the rows of a list field of the entry a collection's layout shows.
 */
export function loopNode(
  state: ProjectState,
  owner: OwnerRef,
  source: { query?: Record<string, unknown>; archive?: true; entryList?: string }
): RepeatNode {
  if ([source.query !== undefined, !!source.archive, source.entryList !== undefined].filter(Boolean).length > 1)
    fail("A repeat repeats a query's entries, the archive page's, or an entry's list field: one of them.");
  const list: RepeatNode['list'] =
    source.entryList !== undefined
      ? { $entry: source.entryList }
      : source.archive
        ? { $archive: true }
        : {
            $query:
              normalizeCollectionQuery(source.query) ??
              fail('That query cannot be read: name its collection, and give each filter a field, an operator and a value.')
          };
  // A repeat renders no element of its own, so it has no styles: the container around it lays out its rows.
  const node: RepeatNode = { id: newId('n'), kind: 'repeat', list, children: [] };
  const problem = loopProblem(state, owner, { rootIds: [node.id], nodes: { [node.id]: node } }, node);
  if (problem) fail(`${source.entryList !== undefined ? 'A repeated list' : 'A collection loop'} here ${problem}`);
  return node;
}

/**
 * node.setRepeatSource: which entries a collection loop repeats, or which list field of the entry a repeat in a
 * collection's layout repeats the rows of. Its rows' elements keep what they show; the batch is refused when one reads
 * what the new rows do not have.
 */
export function nodeSetRepeatSource(
  state: ProjectState,
  tree: NodeTree,
  op: {
    owner: OwnerRef;
    nodeId: string;
    source: { $query: Record<string, unknown>; browse?: true; empty?: string } | { $archive: true } | { $entry: string };
  }
): Record<string, never> {
  const node = getNode(tree, op.nodeId);
  if (node.kind !== 'repeat' || !isRowLoop(node))
    fail(`${displayName(state, node)} is not a collection loop. A component's list repeats one of its properties.`);
  if ('$entry' in op.source && Object.keys(op.source).length !== 1)
    fail(`${displayName(state, node)} repeats an entry's list field together with something else; repeat one of them.`);
  const list =
    '$entry' in op.source
      ? { $entry: op.source.$entry }
      : '$archive' in op.source
        ? ({ $archive: true } as const)
        : {
            $query:
              normalizeCollectionQuery(op.source.$query) ??
              fail('That query cannot be read: name its collection, and give each filter a field, an operator and a value.'),
            ...(op.source.browse === true ? { browse: true as const } : {}),
            ...emptyOf(op.source.empty)
          };
  const was = node.list;
  // A message that is not text is kept for loopProblem to refuse, and put back with the rest.
  node.list = list as RepeatNode['list'];
  const problem = loopProblem(state, op.owner, tree, node);
  if (problem) {
    node.list = was;
    fail(`${displayName(state, node)} ${problem}`);
  }
  return {};
}

/** The page width the index's heading sits in, centred. */
const WIDTH = { maxWidth: { token: 'container.content' }, marginInline: 'auto', width: 'fill' } as const;

/**
 * A collection's first archive layout (#3095): a section whose collection loop shows each entry the page lists as a
 * card, seeded from the ready-made layout the collection has chosen, so designing the index starts from what it already
 * shows: its columns, its picture cropped to the shape chosen (none for Text only), and the parts it shows (Full post
 * as its summary). Featured first, Masonry and Alternating start as their nearest even grid or row. A record's
 * card shows its facts (the ones its cards are set to show) where an article's shows its date and author. The author
 * designs from there.
 */
export function starterArchiveLayout(state: ProjectState, collection: Collection): NodeTree {
  const preset = resolveArchivePreset(collection.settings);
  const nodes: Record<string, GraphNode> = {};
  const add = (n: Record<string, unknown>): string => {
    const id = newId('n');
    nodes[id] = { ...n, id } as unknown as GraphNode;
    return id;
  };
  const has = (f: string) => !!rowFieldSchema(collection, f);
  const muted = { base: { color: { token: 'color.muted' } } };
  const records = collectionKind(collection.settings) === 'structured';
  const { layout, show } = preset;
  // A record's card shows its card picture, which is its own photo field while it has no featured image (#4124).
  const picture = records ? 'cardImage' : 'featuredImage';
  const pictured = layout !== 'text' && has(picture);
  // Beside the text from tablets; on a phone the picture stays on top. Alternating starts each where reading starts.
  const side = pictured && (layout === 'image-left' || layout === 'image-right' || layout === 'alternating');
  const atEnd =
    side && layout !== 'alternating' && (layout === 'image-right') !== (collectionDirection(state, collection.settings) === 'rtl');

  const text: string[] = [];
  // Each linked to its archive while it has one, as the ready-made card's are.
  if (show.categories && own(collection.settings.taxonomies, 'categories'))
    text.push(
      add({
        kind: 'text',
        tag: 'div',
        name: 'Categories',
        rich: true,
        text: { $item: 'categories.links' },
        when: { $item: 'categories' },
        styles: { base: { textStyle: { token: 'text.small' }, color: { token: 'color.muted' } } }
      })
    );
  // A heading whose words link to the entry, as the ready-made card's title is (#5040): readers move from entry to entry
  // by heading, and the theme's heading link styles reach it.
  text.push(
    add({
      kind: 'text',
      tag: 'h2',
      name: 'Title',
      text: { $item: 'title' },
      link: { $item: 'entryLink' },
      styles: { base: { textStyle: { token: 'text.h3' } } }
    })
  );
  if (show.date && has('publishedAt'))
    text.push(
      add({
        kind: 'text',
        tag: 'p',
        name: 'Date',
        text: { $item: 'publishedAt' },
        datetime: { $item: 'publishedAt' },
        when: { $item: 'publishedAt' },
        styles: muted
      })
    );
  if (show.author && has('author'))
    text.push(add({ kind: 'text', tag: 'p', name: 'Author', text: { $item: 'author' }, when: { $item: 'author' }, styles: muted }));
  if (records) {
    const facts = recordFactFields(collection).map((name) => {
      const f = collection.settings.fields![name];
      const label = typeof f.label === 'string' && f.label.trim() ? f.label.trim() : name;
      const bound = { $item: `field.${name}` };
      const term = add({ kind: 'text', tag: 'dt', name: `${label} label`, text: label, styles: muted });
      const value = add({
        kind: 'text',
        tag: 'dd',
        name: label,
        text: bound,
        ...(f.type === 'date' ? { datetime: bound } : {}),
        styles: { base: { marginInline: '0' } }
      });
      return add({ kind: 'element', tag: 'div', name: label, children: [term, value], when: bound });
    });
    if (facts.length)
      text.push(
        add({
          kind: 'element',
          tag: 'dl',
          name: 'Facts',
          children: facts,
          collapseEmpty: true,
          styles: { base: { layout: 'stack', gap: { token: 'space.xs' } } }
        })
      );
  }
  // Full post starts from its summary: a whole post's text shown in a loop would keep its links to the post's own
  // sections on the index, where they lead nowhere. Its excerpt says what each post is about.
  if ((show.excerpt || layout === 'full') && has('excerpt'))
    text.push(add({ kind: 'text', tag: 'p', name: 'Excerpt', text: { $item: 'excerpt' }, when: { $item: 'excerpt' } }));
  if (show.readMore)
    text.push(
      add({
        kind: 'link',
        name: 'Read more',
        link: { $item: 'entryLink' },
        label: visitorTextPiece(state.site, collectionLanguage(state, collection.settings), 'archiveReadMore'),
        appearance: 'link'
      })
    );

  const image = pictured
    ? add({
        kind: 'image',
        name: records ? 'Picture' : 'Featured image',
        image: { $item: picture },
        when: { $item: picture },
        // Masonry and Full post leave each picture its own shape.
        styles: {
          base: { width: 'fill', ...(preset.shape && layout !== 'masonry' ? { aspectRatio: preset.shape, objectFit: 'cover' } : {}) }
        }
      })
    : undefined;
  let card: string;
  if (side) {
    const media = add({
      kind: 'element',
      tag: 'div',
      name: 'Picture',
      children: [image!],
      when: { $item: picture },
      styles: { base: { width: '40%', flexShrink: 0, ...(atEnd ? { order: 1 } : {}) }, phone: { width: 'fill', order: 0 } }
    });
    const words = add({
      kind: 'element',
      tag: 'div',
      name: 'Text',
      children: text,
      styles: { base: { layout: 'stack', gap: { token: 'space.xs' }, flexGrow: 1, minWidth: '0' } }
    });
    card = add({
      kind: 'element',
      tag: 'article',
      name: 'Entry',
      children: [media, words],
      styles: {
        base: { layout: 'row', align: 'start', gap: { token: 'space.lg' } },
        phone: { layout: 'stack', gap: { token: 'space.sm' } }
      }
    });
  } else {
    card = add({
      kind: 'element',
      tag: 'article',
      name: 'Entry',
      children: [...(image ? [image] : []), ...text],
      styles: { base: { layout: 'stack', gap: { token: 'space.xs' } } }
    });
  }
  // The loop renders no element of its own: the section around it lays out the entries, in columns or one under another.
  const loop = add({ kind: 'repeat', name: `${collection.settings.name} on this page`, list: { $archive: true }, children: [card] });
  // The section keeps the page's gutter and a row inside it holds the entries to the page width the index's heading sits
  // in (a page width and its gutter cannot be added in one style), so both line up with the heading at every width.
  const columns = layout === 'grid' || layout === 'masonry' || layout === 'featured';
  const rowStyles = columns
    ? {
        base: { layout: 'grid', columns: preset.columns, gap: { token: 'space.xl' }, ...WIDTH },
        ...(preset.columns > 2 ? { tablet: { columns: 2 } } : {}),
        phone: { columns: 1 }
      }
    : { base: { layout: 'stack', gap: { token: 'space.xl' }, ...WIDTH } };
  const row = add({ kind: 'element', tag: 'div', name: 'Entries list', children: [loop], styles: rowStyles });
  const section = add({
    kind: 'element',
    tag: 'section',
    name: 'Entries',
    children: [row],
    styles: { base: { paddingBlock: { token: 'space.2xl' }, paddingInline: { token: 'container.gutter' } } }
  });
  return { rootIds: [section], nodes };
}

/**
 * The fields a record's card shows its facts from, as its ready-made card does: those its cards are set to show, or
 * the collection's first few facts.
 */
function recordFactFields(collection: Collection): string[] {
  const { fields, cardFields } = collection.settings;
  const chosen =
    cardFields === undefined
      ? Object.keys(fields ?? {}).filter((name) => isFactField(fields![name]))
      : chosenCardFields(fields, cardFields);
  return chosen.slice(0, RECORD_CARD_FACTS);
}

/**
 * Whether a placement shows a collection's entries anywhere it renders: a list connected to one, or a collection loop
 * in its design or in the designs placed inside it.
 */
export function showsCollection(state: ProjectState, def: ComponentDefinition, node?: InstanceNode, seen = new Set<string>()): boolean {
  if (node?.listSources && Object.keys(node.listSources).length) return true;
  // A form whose questions offer a collection's entries shows them too.
  if (node?.choiceSources && Object.keys(node.choiceSources).length) return true;
  if (seen.has(def.id) || !def.tree) return false;
  seen.add(def.id);
  return Object.values(def.tree.nodes).some(
    (n) =>
      isCollectionLoop(n) ||
      (n.kind === 'instance' &&
        (!!(n.listSources && Object.keys(n.listSources).length) ||
          !!(n.choiceSources && Object.keys(n.choiceSources).length) ||
          (!!own(state.components, n.definitionId) && showsCollection(state, state.components[n.definitionId], undefined, seen))))
  );
}
