/**
 * Where a section's lists and their items come from when they show a collection (#3018): the collection a connected
 * list or a collection loop shows, and the entry one of its items (a card picked on the canvas, a row of a loop) is
 * shown for, so the author can go from the section to Content's list of that collection or to the entry in its writer,
 * and Content's Back can find the same card again. Pure, over the project; lib/collection-jumps makes the jumps.
 */
import type {
  Collection,
  ComponentDefinition,
  ElementRef,
  EntryDoc,
  InstanceNode,
  ListProp,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  RepeatNode
} from '@shared/types';
import { isBinding, isCollectionLoop, repeatProp } from '@shared/types';
import { findEntry } from '@shared/collections';
import { archivePages, isIndexArchive } from '@shared/archives';
import { todayDate } from '@shared/dates';
import { CARD_IMAGE_FIELD, ENTRY_LINK_FIELD, normalizeConnection, rowFieldSchema, titleFills } from '@shared/collection-rows';
import { codePartListFields, codePartShowsList, parseCodeText } from '@shared/code-text';
import { cardPicture, customFieldName, entryFieldSchema } from '@shared/entry-fields';
import { codePartItemFields } from '@generator/checks';
import { entryQuery, feedCollection, listsEntries } from '@shared/entry-feed';
import { repeatedPartList } from '@shared/item-styles';
import { loopCollection, queryCollectionOf } from '@engine/collection-sources';
import { parentMap } from '@engine/locks';
import { connectedListItems, loopEntries, type LoopPlace } from '@generator/collection-loops';
import { listPropFor, parseCtx, placedFeedRows, refExists, resolveRef, sampleQuery, treeFor, type BridgeDesc } from '@shared/model';
import { ruleHiddenProps } from '@shared/prop-rules';

/**
 * Where a jump from a section to Content began, for Content's Back (#3018): the page, or the collection's layout and
 * the entry it was shown on, with the section (or loop) the jump came from and, when it began on one item, that item
 * and the entry it showed. Kept in the store while Content shows, for the opening it was made in.
 */
export interface ContentReturn {
  opening: string;
  view: { kind: 'page'; pageId: string } | { kind: 'layout'; collectionId: string; entryId: string | null; archive: boolean };
  /** Selected again when the item is gone, or showing another entry now. */
  section: ElementRef;
  item?: { ref: ElementRef; entryId: string };
}

/** What a jump asks of Content's list once it shows the collection: its drafts or its scheduled entries (a new entry is begun as one, lib/new-entry). */
export interface ContentRequest {
  opening: string;
  collectionId: string;
  kind: 'drafts' | 'scheduled';
  seq: number;
}

/** One entry an item is shown for, with its collection, and what shows it: a list of a placement, or a loop. */
export interface EntryAt {
  collection: Collection;
  entry: EntryDoc;
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/** Where a placement in `owner`'s tree runs its queries: a layout's own collection is the current one, on `sample`. */
function placeOf(owner: OwnerRef, sample: string | null = null): LoopPlace {
  return owner.kind === 'template' || owner.kind === 'archive'
    ? { entry: { collectionId: owner.id, entryId: owner.kind === 'template' ? (sample ?? '') : '' } }
    : {};
}

/**
 * The collection a placement's list shows when it is connected to one, as a placement in `owner`'s tree reads it ("This
 * collection" is a layout's own). Undefined while the list shows its own items, or shows a collection the project no
 * longer has (its source problem says so).
 */
export function listSourceCollection(
  state: ProjectState,
  owner: OwnerRef,
  node: Pick<InstanceNode, 'listSources'>,
  prop: string
): Collection | undefined {
  const raw = own(node.listSources, prop);
  const connection = raw === undefined ? null : normalizeConnection(raw);
  return connection ? queryCollectionOf(state, owner, connection.query) : undefined;
}

/** Each list of a placed section that shows a collection, in the order its properties are declared, with that collection. */
export function sectionSources(state: ProjectState, owner: OwnerRef, node: InstanceNode): Array<{ prop: string; collection: Collection }> {
  const def = own(state.components, node.definitionId);
  if (!def || !node.listSources) return [];
  return Object.entries(def.properties).flatMap(([prop, schema]) => {
    const collection = schema.type === 'list' ? listSourceCollection(state, owner, node, prop) : undefined;
    return collection ? [{ prop, collection }] : [];
  });
}

/** The entry `itemId` names in a placement's list connected to a collection, while the list shows it. */
function shownIn(
  state: ProjectState,
  owner: OwnerRef,
  at: { node: InstanceNode; def: ComponentDefinition },
  prop: string,
  itemId: string,
  place: LoopPlace
): EntryAt | null {
  const collection = listSourceCollection(state, owner, at.node, prop);
  const entry = collection ? own(collection.entries, itemId) : undefined;
  if (!collection || !entry) return null;
  return connectedListItems(state, at.def, at.node, prop, place)?.some((r) => r.id === itemId) ? { collection, entry } : null;
}

/**
 * The first page of a collection's index, as the editor shows its index layout: the entries an archive loop lists
 * there. Undefined outside an index layout.
 */
function firstIndexPage(state: ProjectState, owner: OwnerRef): readonly string[] | undefined {
  if (owner.kind !== 'archive') return undefined;
  // Worked out once for each state of the project and day (an index can list entries by date, #4227): every archive
  // page of the site is, to find the one.
  const day = todayDate();
  let kept = firstIndexPages.get(state);
  if (kept?.day !== day)
    firstIndexPages.set(
      state,
      (kept = {
        day,
        firsts: new Map(
          archivePages(state).flatMap((p) => (isIndexArchive(p) && p.page === 1 ? [[p.collectionId, p.entryIds] as const] : []))
        )
      })
    );
  return kept.firsts.get(owner.id);
}
const firstIndexPages = new WeakMap<ProjectState, { day: string; firsts: Map<string, readonly string[]> }>();

/** The repeat nearest around `nodeId` in `tree`, not the node itself. */
function repeatAround(tree: NodeTree | undefined, nodeId: string): RepeatNode | undefined {
  if (!tree) return undefined;
  const up = parentMap(tree);
  const seen = new Set<string>();
  for (let id = up.get(nodeId); id && !seen.has(id); id = up.get(id)) {
    seen.add(id);
    const n = own(tree.nodes, id);
    if (n?.kind === 'repeat') return n;
  }
  return undefined;
}

/** The placement at `instancePath[k]` and the design it places. */
function placementAt(state: ProjectState, ref: ElementRef, k: number): { node: InstanceNode; def: ComponentDefinition } | undefined {
  const node = resolveRef(state, { owner: ref.owner, instancePath: ref.instancePath.slice(0, k), nodeId: ref.instancePath[k] }).node;
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  return node?.kind === 'instance' && def ? { node, def } : undefined;
}

/**
 * The entry a selected element is shown for (#3018), when the item it was picked in is one entry of a collection: a
 * card of a placement's list connected to a collection (a design's card, or one a code component marks), or a row of a
 * collection loop (in a page, a layout, or a design). The item is the last of the selection's items, the one the
 * innermost repeat around the element shows. Null for anything else: an element outside every list, an item of a
 * list's own items, a row of an entry's list field, or an entry the list does not show now (`sample` is the entry a
 * collection's layout is shown on).
 */
export function entryAt(state: ProjectState, ref: ElementRef | null | undefined, sample: string | null = null): EntryAt | null {
  return entryVia(state, ref, sample)?.at ?? null;
}

/** What shows an item's entry: a collection loop, whose items are the entry's own fields, or a placement's connected list. */
type EntryVia = { kind: 'loop' } | { kind: 'list'; node: InstanceNode; def: ComponentDefinition; prop: string };

/** entryAt, with what shows the entry. */
function entryVia(
  state: ProjectState,
  ref: ElementRef | null | undefined,
  sample: string | null = null
): { at: EntryAt; via: EntryVia } | null {
  const itemId = ref?.itemPath?.[ref.itemPath.length - 1];
  if (!ref || itemId === undefined || ref.slot !== undefined) return null;
  const place = placeOf(ref.owner, sample);
  const found = (collection: Collection | undefined, shown: (id: string) => boolean): { at: EntryAt; via: EntryVia } | null => {
    const entry = collection ? own(collection.entries, itemId) : undefined;
    return collection && entry && shown(itemId) ? { at: { collection, entry }, via: { kind: 'loop' } } : null;
  };
  /**
   * One of the lists of the placement at `instancePath[k]`, by its property: its entries when it is connected, or, for
   * a list the placement is passed from the component around it (`{ $prop }`), that component's list, outwards.
   */
  const listed = (k: number, prop: string | undefined): { at: EntryAt; via: EntryVia } | null => {
    for (let j = k; j >= 0 && prop; j--) {
      const at = placementAt(state, ref, j);
      if (!at) return null;
      if (Object.hasOwn(at.node.listSources ?? {}, prop)) {
        const shown = shownIn(state, ref.owner, at, prop, itemId, place);
        return shown ? { at: shown, via: { kind: 'list', node: at.node, def: at.def, prop } } : null;
      }
      const passed = own(at.node.props as Record<string, unknown>, prop);
      prop = isBinding(passed) && '$prop' in passed && typeof passed.$prop === 'string' ? passed.$prop : undefined;
    }
    return null;
  };
  /** A repeat around the element, in the placement at `instancePath[k]` (or the owner's tree, at -1): a list, a collection loop, or neither. */
  const repeated = (loop: RepeatNode, k: number): { at: EntryAt; via: EntryVia } | null => {
    if (!isCollectionLoop(loop)) return k >= 0 ? listed(k, repeatProp(loop)) : null;
    const list = loop.list as Record<string, unknown>;
    // An index layout's loop lists the entries of the index page shown: the first, in the editor.
    if (Object.hasOwn(list, '$archive'))
      return found(loopCollection(state, ref.owner, loop), (id) => !!firstIndexPage(state, ref.owner)?.includes(id));
    return found(loopCollection(state, ref.owner, loop), (id) => loopEntries(state, loop, place).entries.some((e) => e.id === id));
  };
  // A code component has no tree: its part names the list it repeats over.
  const r = resolveRef(state, ref);
  if (!r.node && r.def?.kind === 'code' && r.instance && ref.partId && ref.instancePath.length)
    return listed(ref.instancePath.length - 1, repeatedPartList(r.def, ref.partId));
  // From the element outwards, through each placement around it: the first repeat met is the one its item is of.
  let nodeId = ref.nodeId;
  for (let k = ref.instancePath.length; k >= 0; k--) {
    const at = k > 0 ? placementAt(state, ref, k - 1) : undefined;
    if (k > 0 && !at) return null;
    const tree = k > 0 ? at!.def.tree : treeFor(state, ref.owner);
    const loop = repeatAround(tree, nodeId);
    if (loop) return repeated(loop, k - 1);
    if (k > 0) nodeId = ref.instancePath[k - 1];
  }
  return null;
}

/**
 * The entry a code placement's marked text shows (`bind` names a list's field and the item, "people.name" of one
 * person), when that list is connected to a collection and still shows it: for text the component marks without a part
 * of its own to select (#3018). Null otherwise.
 */
export function codeTextEntry(
  state: ProjectState,
  d: Pick<BridgeDesc, 'ctx' | 'node' | 'bind'>,
  sample: string | null = null
): EntryAt | null {
  const p = typeof d.bind === 'string' ? parseCtx(d.ctx) : null;
  const marked = p && !p.path.length ? parseCodeText(d.bind!) : null;
  if (!p || !marked || marked.itemId === undefined) return null;
  const node = own(treeFor(state, p.owner)?.nodes ?? {}, d.node);
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  if (node?.kind !== 'instance' || def?.kind !== 'code' || !Object.hasOwn(node.listSources ?? {}, marked.prop)) return null;
  return shownIn(state, p.owner, { node, def }, marked.prop, marked.itemId, placeOf(p.owner, sample));
}

/**
 * The collections shown around an element of the page: those the lists of its placement, and of each placement around
 * it, are connected to or list as a feed of entries (Blog posts), and those of the collection loops it sits in.
 */
export function collectionsShownAt(state: ProjectState, chain: readonly BridgeDesc[]): Collection[] {
  const out = new Set<Collection>();
  for (const d of chain) {
    const at = parseCtx(d.ctx);
    if (!at) continue;
    let tree: NodeTree | undefined = treeFor(state, at.owner);
    for (const nodeId of [...at.path, d.node]) {
      const node = own(tree?.nodes, nodeId);
      if (!tree || !node) break;
      const up = parentMap(tree);
      const seen = new Set<string>();
      for (let id = up.get(nodeId); id && !seen.has(id); id = up.get(id)) {
        seen.add(id);
        const around = own(tree.nodes, id);
        const collection = around?.kind === 'repeat' && isCollectionLoop(around) ? loopCollection(state, at.owner, around) : undefined;
        if (collection) out.add(collection);
      }
      if (node.kind !== 'instance') break;
      for (const s of sectionSources(state, at.owner, node)) out.add(s.collection);
      const def = own(state.components, node.definitionId);
      const feed = def && listsEntries(def) ? feedCollection(state, entryQuery(def.properties, node.props), placeOf(at.owner)) : undefined;
      if (feed) out.add(feed);
      tree = def?.tree;
    }
  }
  return [...out];
}

/** The entries a section's computed list shows, for a part of the section that shows them. */
export interface FeedAt {
  /** Every entry the list shows where the section is placed, in its order, with its date and byline as the list gives them. */
  entries: Array<EntryAt & { date?: string; byline?: string }>;
  /** The one the selection is: the card picked in a design's list, or the only entry the list shows. */
  one?: EntryAt;
}

/**
 * The entries a selected part of a post feed shows (#6428): the ones the section lists where it is placed, by its
 * filters, order, pin and limit. A code component's part stands for the same part of every card, so it names no one
 * entry unless the list shows only one; a design's card is one entry. Null for a part that shows none (the section's
 * own heading), a list its settings hide, one inside another design, and a layout with no entry to show it on, where
 * what it lists depends on that entry.
 */
export function feedAt(state: ProjectState, ref: ElementRef | null | undefined, sample: string | null = null): FeedAt | null {
  const list = feedList(state, ref);
  if (!ref || !list) return null;
  const { node, def, prop, schema } = list;
  const layout = ref.owner.kind === 'template';
  if (layout && !(sample && sampleQuery(state, ref.owner.id, sample, node.id, def.properties))) return null;
  const props = node.props as Record<string, unknown>;
  // Connected to a collection, it shows what the connection finds in place of its own feed.
  const rows =
    connectedListItems(state, def, node, prop, placeOf(ref.owner, sample)) ??
    placedFeedRows(state, schema, ref.owner, def.properties, props, layout ? { entryId: sample, nodeId: node.id } : undefined, node.id);
  const entries = rows.flatMap((row) => {
    const found = findEntry(state, String(row.id));
    return found ? [{ ...found, date: String(row.dateLabel ?? ''), byline: String(row.byline ?? '') }] : [];
  });
  if (!entries.length) return null;
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  const one = itemId !== undefined ? entries.find((e) => e.entry.id === itemId) : entries.length === 1 ? entries[0] : undefined;
  return { entries, ...(one ? { one } : {}) };
}

/** The post feed list of its section a selected part shows (feedAt), with the placement and the design. */
function feedList(
  state: ProjectState,
  ref: ElementRef | null | undefined
): { node: InstanceNode; def: ComponentDefinition; prop: string; schema: ListProp } | null {
  if (!ref || ref.slot !== undefined || ref.instancePath.length !== 1 || ref.owner.kind === 'component') return null;
  const at = placementAt(state, ref, 0);
  if (!at) return null;
  const { node, def } = at;
  const hidden = new Set(ruleHiddenProps(def, node.props, node.variants));
  const { partId } = ref;
  const prop =
    def.kind !== 'code'
      ? listPropFor(def, ref.nodeId)
      : Object.entries(def.properties).find(
          ([name, p]) =>
            p.type === 'list' &&
            p.feed &&
            !hidden.has(name) &&
            !!def.source &&
            !!partId &&
            partId !== 'root' &&
            codePartShowsList(def.source, partId, name, Object.keys(p.fields))
        )?.[0];
  const schema = prop && !hidden.has(prop) ? own(def.properties, prop) : undefined;
  if (schema?.type !== 'list' || schema.feed !== 'entries') return null;
  return { node, def, prop: prop!, schema };
}

/** The one entry a selected element shows: an item of a connected list or loop, or a feed's card (entryAt, feedAt). */
export const shownEntryAt = (state: ProjectState, ref: ElementRef | null | undefined, sample: string | null = null): EntryAt | null =>
  entryAt(state, ref, sample) ?? feedAt(state, ref, sample)?.one ?? null;

/**
 * The one field of one entry a selected element or part shows (#6933), for Edit to open the entry at: its title, its
 * excerpt, its featured image, or one of its custom fields (`field.<name>`), as the writer edits them. A card's picture
 * is the field that supplies it (cardPicture: a record's own picture field while it has no featured image). Null for
 * an element that shows the whole card, several fields, a field the writer has no control for (its date, its
 * categories), or no one entry.
 */
export function shownEntryField(
  state: ProjectState,
  ref: ElementRef | null | undefined,
  sample: string | null = null
): { at: EntryAt; field: string } | null {
  if (!ref) return null;
  const r = resolveRef(state, ref);
  let shown = entryVia(state, ref, sample);
  const feed = shown ? null : feedList(state, ref);
  const at = shown?.at ?? (feed ? feedAt(state, ref, sample)?.one : undefined);
  if (!at) return null;
  // The fields of its item the element shows: a part of a code component reads them in its markup, an element of a
  // design or a loop binds one, itself or through the placements it is passed down (`{ $prop }`).
  let read: string[] | null = null;
  let itemFields: Record<string, PropSchema> | undefined;
  if (!r.node && r.def?.kind === 'code' && ref.partId) {
    const listName = feed ? feed.prop : repeatedPartList(r.def, ref.partId);
    const list = own(r.def.properties, listName ?? '');
    if (r.def.source && listName && list?.type === 'list') {
      itemFields = list.fields ?? {};
      read = codePartListFields(r.def.source, ref.partId, listName, Object.keys(itemFields));
      if (read && !feed) read = [...new Set([...read, ...codePartItemFields(r.def, ref.partId)])];
    }
  } else {
    // A binding passed down from the placements around it (`{ $prop }`), as far as the one that binds it to the item;
    // `crossed` once it is passed out of a repeat of the design it is in, whose item is not the one around the placement.
    const walk = (bound: unknown): { bound: unknown; k: number; crossed: boolean } | null => {
      let k = ref.instancePath.length;
      let crossed = false;
      for (; k > 0 && isBinding(bound) && '$prop' in bound && typeof bound.$prop === 'string'; k--) {
        const placed = placementAt(state, ref, k - 1);
        if (!placed) return null;
        if (repeatAround(placed.def.tree, k === ref.instancePath.length ? ref.nodeId : ref.instancePath[k])) crossed = true;
        bound = own(placed.node.props as Record<string, unknown>, bound.$prop);
      }
      return { bound, k, crossed };
    };
    const item = (b: unknown) => (isBinding(b) && '$item' in b && typeof b.$item === 'string' ? b.$item : undefined);
    // A button shows its words and goes where its link says: both are the entry's when both are bound to the item.
    const binds =
      r.node?.kind === 'text'
        ? [r.node.text]
        : r.node?.kind === 'link'
          ? [r.node.label, ...(isBinding(r.node.link) ? [r.node.link] : [])]
          : r.node?.kind === 'image'
            ? [r.node.image]
            : [];
    const [shows, link] = binds.map(walk);
    const k = shows?.k;
    const words = shows && !shows.crossed ? item(shows.bound) : undefined;
    // A fixed address (handed down, or the design's own default) is none of the entry's; any other binding of the link
    // is another field, of this item only when it comes from the same place and no repeat between.
    const fixed = !!link && !isBinding(link.bound);
    const linked = link && !fixed ? (!link.crossed && link.k === k ? item(link.bound) : undefined) : null;
    read = words === undefined || linked === undefined ? null : [words, ...(linked ? [linked] : [])];
    if (read && k !== undefined && k < ref.instancePath.length) {
      // What the placement is handed comes from the item around it: that one entry, as the list or loop there shows it.
      const from = { owner: ref.owner, instancePath: ref.instancePath.slice(0, k), nodeId: ref.instancePath[k], itemPath: ref.itemPath };
      shown = feed ? null : entryVia(state, from, sample);
      if (!shown || shown.at.entry.id !== at.entry.id) return null;
    }
  }
  if (!read) return null;
  const list = shown?.via.kind === 'list' ? shown.via : feed;
  const schema = list ? own(list.def.properties, list.prop) : undefined;
  if (!itemFields && schema?.type === 'list') itemFields = schema.fields;
  // Each as the entry's own field: a connection's map says which, and a field it leaves out shows the item's own
  // default (its title field aside, connectedItems), which is no field of the entry. A link to the entry (or a link the
  // item keeps its own) is none of its words; any two others are more than one.
  const raw = list ? own(list.node.listSources, list.prop) : undefined;
  const connection = raw === undefined ? null : normalizeConnection(raw);
  const OWN = '\u0000own';
  const sourceOf = (f: string): string => {
    if (!connection || schema?.type !== 'list') return (feed ? own(FEED_ROW_FIELDS, f) : f) ?? `${OWN}${f}`;
    const mapped = own(connection.fields, f);
    const item = own(schema.fields, f);
    if (typeof mapped === 'string') return mapped;
    return f === schema.titleField && item?.sampleDefault && titleFills(at.collection, item) ? 'title' : `${OWN}${f}`;
  };
  const isLinkOwn = (f: string) => (itemFields ? own(itemFields, f)?.type : rowFieldSchema(at.collection, f)?.type) === 'link';
  // Two of the item's fields are two, even when both show one field of the entry (a card's heading and its caption).
  const sources = [...new Set(read)].flatMap((f) => {
    const source = sourceOf(f);
    return source === ENTRY_LINK_FIELD || source === 'id' || (source.startsWith(OWN) && isLinkOwn(f)) ? [] : [source];
  });
  if (sources.length !== 1 || sources[0].startsWith(OWN)) return null;
  const [source] = sources;
  const field = editedField(at, source === CARD_IMAGE_FIELD ? cardImageField(state, at) : source);
  return field ? { at, field } : null;
}

/** The field of `at` a selected element shows (shownEntryField), when it is that entry it shows. */
export function shownFieldOf(state: ProjectState, ref: ElementRef, at: EntryAt, sample: string | null = null): string | undefined {
  const shown = shownEntryField(state, ref, sample);
  return shown && shown.at.entry.id === at.entry.id && shown.at.collection.settings.id === at.collection.settings.id
    ? shown.field
    : undefined;
}

/** A feed's row fields (entry-feed ENTRY_ROW_FIELDS), each as the entry field it shows; its link is the entry's own. */
const FEED_ROW_FIELDS: Record<string, string> = {
  pageLink: ENTRY_LINK_FIELD,
  title: 'title',
  date: 'publishedAt',
  dateLabel: 'publishedAt',
  byline: 'author',
  excerpt: 'excerpt',
  image: CARD_IMAGE_FIELD,
  category: 'categories'
};

/** The field a card's picture comes from: a record's own picture field while it has no featured image (cardPicture), else that. */
function cardImageField(state: ProjectState, at: EntryAt): string {
  const { field } = cardPicture(state, at.collection, at.entry);
  return field ? `field.${field}` : 'featuredImage';
}

/** A field an entry's writer has a control for, by its name there: a custom field's linked form is the field itself. */
function editedField(at: EntryAt, field: string): string | null {
  const name = customFieldName(field);
  if (name !== undefined) return Object.hasOwn(at.collection.settings.fields ?? {}, name) ? `field.${name}` : null;
  return ['title', 'excerpt', 'featuredImage'].includes(field) && entryFieldSchema(at.collection, field) ? field : null;
}

/** What Back falls back to from an element that shows an entry: its section, or the part itself when it names no one item. */
export const jumpSection = (state: ProjectState, ref: ElementRef): ElementRef =>
  ref.partId && !ref.itemPath?.length ? ref : sectionOf(state, ref);

/** The section an element is in, in its owner's tree: the placement it is part of, or the tree's top-level node above it. */
export function sectionOf(state: ProjectState, ref: ElementRef): ElementRef {
  if (ref.instancePath.length) return { owner: ref.owner, instancePath: [], nodeId: ref.instancePath[0] };
  const tree: NodeTree | undefined = treeFor(state, ref.owner);
  if (!tree) return { owner: ref.owner, instancePath: [], nodeId: ref.nodeId };
  const up = parentMap(tree);
  let id = ref.nodeId;
  const seen = new Set<string>();
  for (let next = up.get(id); next && !seen.has(next); next = up.get(next)) seen.add((id = next));
  return { owner: ref.owner, instancePath: [], nodeId: id };
}

/**
 * What Content's Back selects (#3018): the card the jump began on while it still shows the same entry, else the
 * section, else nothing. `sample` is the entry the layout is shown on now, when Back returns to one.
 */
export function returnTarget(
  state: ProjectState,
  back: ContentReturn,
  sample: string | null = back.view.kind === 'layout' ? back.view.entryId : null
): ElementRef | null {
  if (back.item && refExists(state, back.item.ref) && shownEntryAt(state, back.item.ref, sample)?.entry.id === back.item.entryId)
    return back.item.ref;
  return refExists(state, back.section) ? back.section : null;
}
