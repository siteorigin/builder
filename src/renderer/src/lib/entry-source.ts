/**
 * Where a section's lists and their items come from when they show a collection (#3018): the collection a connected
 * list or a collection loop shows, and the entry one of its items (a card picked on the canvas, a row of a loop) is
 * shown for, so the author can go from the section to Content's list of that collection or to the entry in its writer,
 * and Content's Back can find the same card again. Pure, over the project; lib/collection-jumps makes the jumps.
 */
import type { Collection, ComponentDefinition, ElementRef, EntryDoc, InstanceNode, NodeTree, OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import { isCollectionLoop, repeatProp } from '@shared/types';
import { normalizeConnection } from '@shared/collection-rows';
import { repeatedPartList } from '@shared/item-styles';
import { loopCollection, queryCollectionOf } from '@engine/collection-sources';
import { parentMap } from '@engine/locks';
import { connectedListItems, loopEntries, type LoopPlace } from '@generator/collection-loops';
import { resolveRef, treeFor } from './model';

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

/** What a jump asks of Content's list once it shows the collection: the new-entry form, or the collection's drafts. */
export interface ContentRequest {
  opening: string;
  collectionId: string;
  kind: 'add' | 'drafts';
  seq: number;
}

/** One entry an item is shown for, with its collection, and what shows it: a list of a placement, or a loop. */
export interface EntryAt {
  collection: Collection;
  entry: EntryDoc;
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** Where a placement in `owner`'s tree runs its queries: a layout's own collection is the current one, on `sample`. */
function placeOf(owner: OwnerRef, sample: string | null = null): LoopPlace {
  return owner.kind === 'template' || owner.kind === 'archive' ? { entry: { collectionId: owner.id, entryId: owner.kind === 'template' ? (sample ?? '') : '' } } : {};
}

/**
 * The collection a placement's list shows when it is connected to one, as a placement in `owner`'s tree reads it ("This
 * collection" is a layout's own). Undefined while the list shows its own items, or shows a collection the project no
 * longer has (its source problem says so).
 */
export function listSourceCollection(state: ProjectState, owner: OwnerRef, node: Pick<InstanceNode, 'listSources'>, prop: string): Collection | undefined {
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
  const itemId = ref?.itemPath?.[ref.itemPath.length - 1];
  if (!ref || itemId === undefined || ref.slot !== undefined) return null;
  const place = placeOf(ref.owner, sample);
  const found = (collection: Collection | undefined, shown: (id: string) => boolean): EntryAt | null => {
    const entry = collection ? own(collection.entries, itemId) : undefined;
    return collection && entry && shown(itemId) ? { collection, entry } : null;
  };
  /** One of a placement's lists, by its property: its entries, when it is connected. */
  const listed = (at: { node: InstanceNode; def: ComponentDefinition }, prop: string | undefined): EntryAt | null => {
    if (!prop || !Object.hasOwn(at.node.listSources ?? {}, prop)) return null;
    const rows = connectedListItems(state, at.def, at.node, prop, place);
    return found(listSourceCollection(state, ref.owner, at.node, prop), (id) => !!rows?.some((r) => r.id === id));
  };
  /** A repeat around the element: a placement's list, a collection loop, or neither. */
  const repeated = (loop: RepeatNode, at: { node: InstanceNode; def: ComponentDefinition } | undefined): EntryAt | null => {
    if (!isCollectionLoop(loop)) return at ? listed(at, repeatProp(loop)) : null;
    const list = loop.list as Record<string, unknown>;
    // An archive page's loop lists the entries of the page shown, which the editor does not keep: any of the collection's.
    if (Object.hasOwn(list, '$archive')) return found(loopCollection(state, ref.owner, loop), () => true);
    return found(loopCollection(state, ref.owner, loop), (id) => loopEntries(state, loop, place).entries.some((e) => e.id === id));
  };
  // A code component has no tree: its part names the list it repeats over.
  const r = resolveRef(state, ref);
  if (!r.node && r.def?.kind === 'code' && r.instance && ref.partId && ref.instancePath.length === 1) return listed({ node: r.instance, def: r.def }, repeatedPartList(r.def, ref.partId));
  // From the element outwards, through each placement around it: the first repeat met is the one its item is of.
  let nodeId = ref.nodeId;
  for (let k = ref.instancePath.length; k >= 0; k--) {
    const at = k > 0 ? placementAt(state, ref, k - 1) : undefined;
    if (k > 0 && !at) return null;
    const tree = k > 0 ? at!.def.tree : treeFor(state, ref.owner);
    const loop = repeatAround(tree, nodeId);
    if (loop) return repeated(loop, at);
    if (k > 0) nodeId = ref.instancePath[k - 1];
  }
  return null;
}
