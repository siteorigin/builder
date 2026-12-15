/** Read-only helpers over the project state for the editor UI. */
import type {
  ComponentDefinition,
  ElementRef,
  GraphNode,
  InstanceNode,
  ListProp,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema
} from '@shared/types';
import { propBindingValue } from '@shared/bindings';
import { choosesEntries, ENTRY_QUERY_PROPS, entryQuery, feedLimit, feedRows, placedQuery, rowsShownAbove } from '@shared/entry-feed';
import { isBinding, isEntryBinding, refKey } from '@shared/types';
import { displayName, enclosingRepeatProp, findParent, isEmptyLayout } from '@engine/tree';
import { definitionRole } from '@engine/insert-role';
import { contentModeOn } from '@shared/content-mode';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { ownerLabel } from './owner-label';
import { effectiveItem, followsPage, inheritedValue } from '@shared/page-teasers';
import type { InspectionDesc, InspectionRef } from '@shared/inspection';
import { placementItems, repeatedPartList } from '@shared/item-styles';
import { isShellPart, pagesShowing, partsShown, shellCollections, showsPart } from '@shared/page-shell';
import { isDraftPage } from '@engine/published-state';
import { entryNeighbours, materializeTemplate } from '@generator/entry-template';
import { connectedListItems } from '@generator/collection-loops';
import { normalizeConnection } from '@shared/collection-rows';
import { PREVIEW_NODE_ID, previewCtx } from '@shared/component-preview';
import { layerLabel } from '@shared/layers';
import { keepTemplateValid, type TemplateMode } from '@shared/template-view';
import type { DefinitionMode } from '@shared/studio';
import { codeTextField, codeTextValue, parseCodeText } from '@shared/code-text';
import { codePartIsLink } from '@generator/checks';

export interface BridgeDesc {
  ctx: string;
  node: string;
  items: string;
  tag?: string;
  text?: string;
  code?: boolean;
  /**
   * A part a code component's author marked (`data-so-part`): its declared ID. The rest of the descriptor names the
   * code placement it belongs to.
   */
  part?: string;
  /**
   * The one item (encoded as `items` is) of the list a code placement's part repeats over that the part was picked in
   * or is looked for in; `items` still names the items the placement itself is shown for.
   */
  partItem?: string;
  /**
   * One slot of a placement, by the box the page shows while it is empty (#652): the rest of the descriptor names the
   * placement, in the context it is placed in (never through its definition's root, as the placement itself is).
   */
  slot?: string;
  /**
   * Text a code component's author marked as showing one of its properties, or one list item's field (`data-so-text`,
   * see shared/code-text.ts): the marker's value. The rest of the descriptor names the code placement it belongs to.
   */
  bind?: string;
}

/**
 * Text of a code placement the canvas types over: the placement's property, one field of its object property, or one
 * field of one item of its list property, as its code marked it (see shared/code-text.ts). `rich` when the property
 * is rich text. A field with no `itemId` is the object's.
 */
export interface CodeTextTarget {
  owner: OwnerRef;
  /** The code placement, in the owner's own tree. */
  nodeId: string;
  prop: string;
  field?: string;
  itemId?: string;
  rich: boolean;
  /** Plain text whose field keeps its line breaks (#6329): the canvas types and saves its lines as they show. */
  multiline?: true;
  /** What History calls the property or field. */
  label: string;
}

/**
 * The entries a list connected to a collection may show in a collection's layout beyond those it shows there with no
 * entry current (#3018). A list leaving out the entry whose page it is on ("the other team members") shows what
 * depends on that entry, which the project does not hold: whichever it is, the list shows a window of its entries at
 * most one further on. None for any other list, whose entries do not depend on the entry, nor outside a layout.
 */
function layoutMayShow(state: ProjectState, owner: OwnerRef, def: ComponentDefinition, inst: InstanceNode, list: string): string[] {
  if (owner.kind !== 'template') return [];
  const raw = own(inst.listSources ?? {}, list);
  const connection = raw === undefined ? null : normalizeConnection(raw);
  if (!connection?.query.excludeCurrent) return [];
  const { excludeCurrent: _, ...query } = connection.query;
  // One further on, under the query's own limit and the component's, which show none of it when they show nothing.
  const schema = own(def.properties, list);
  const caps = schema?.type === 'list' ? { max: schema.max, maxTopLevel: schema.maxTopLevel } : {};
  if (query.limit === 0 || caps.max === 0 || caps.maxTopLevel === 0) return [];
  const one = (n: number | undefined) => (typeof n === 'number' ? n + 1 : n);
  const wider = { ...connection, query: { ...query, ...(query.limit !== undefined ? { limit: query.limit + 1 } : {}) } };
  const widerDef =
    schema?.type === 'list'
      ? { ...def, properties: { ...def.properties, [list]: { ...schema, max: one(schema.max), maxTopLevel: one(schema.maxTopLevel) } } }
      : def;
  return (
    connectedListItems(state, widerDef, { ...inst, listSources: { ...inst.listSources, [list]: wider } }, list, layoutPlace(owner)) ?? []
  ).map((r) => r.id as string);
}

/** Where a placement in `owner`'s tree runs its collection queries: a layout's own collection is the current one. */
const layoutPlace = (owner: OwnerRef, entryId: string | null = null) =>
  owner.kind === 'template' || owner.kind === 'archive'
    ? { entry: { collectionId: owner.id, entryId: owner.kind === 'template' ? (entryId ?? '') : '' } }
    : {};

export function treeFor(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  // Own keys only: ids can come from the preview, and "toString" must not find Object.prototype's.
  if (owner.kind === 'page') return Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
  if (owner.kind === 'shell') return owner.id === 'header' || owner.id === 'footer' ? state.site.shell[owner.id] : undefined;
  if (owner.kind === 'template')
    return Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id]?.settings?.template : undefined;
  if (owner.kind === 'archive')
    return Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id]?.settings?.archiveTemplate : undefined;
  return Object.hasOwn(state.components, owner.id) ? state.components[owner.id]?.tree : undefined;
}

export function parseCtx(ctx: string): { owner: OwnerRef; path: string[] } | null {
  const [head, ...path] = ctx.split('|');
  const m = head.match(/^(page|shell|component|template|archive):(.+)$/);
  if (!m) return null;
  return { owner: { kind: m[1] as OwnerRef['kind'], id: m[2] }, path };
}

export function ctxOf(ref: ElementRef): string {
  return [`${ref.owner.kind}:${ref.owner.id}`, ...ref.instancePath].join('|');
}

/** Descriptor the bridge uses to find the DOM element(s) for a reference. */
export function descOf(state: ProjectState, ref: ElementRef): BridgeDesc {
  // A declared part of a code placement is found by its author's marker inside that placement.
  // One item's part is found by the item it is shown for (see codeItemMarks in the generator).
  if (isCodePart(state, ref)) {
    const placement = ref.instancePath[ref.instancePath.length - 1];
    const desc: BridgeDesc = {
      ctx: ctxOf({ ...ref, instancePath: ref.instancePath.slice(0, -1) }),
      node: placement,
      items: '',
      part: ref.partId
    };
    if (ref.itemPath?.length) desc.partItem = ref.itemPath.map(encodeItemId).join(',');
    return desc;
  }
  const items = (ref.itemPath ?? []).map(encodeItemId).join(',');
  // A slot of a placement is found by its empty box, which names the placement where it is placed, whatever renders it.
  if (ref.slot !== undefined) return { ctx: ctxOf(ref), node: ref.nodeId, items, slot: ref.slot };
  // A managed instance boundary is rendered by its definition root (through any component that root places), which
  // carries the items the placement sits in.
  let ctx = ctxOf(ref);
  let nodeId = ref.nodeId;
  // A definition that places itself at its root (refused by validation) stops at the second visit.
  const seen = new Set<string>();
  for (let n = nodeAt(state, ref); n?.kind === 'instance';) {
    const def = own(state.components, n.definitionId);
    const root = def?.kind === 'managed' ? def.tree?.rootIds[0] : undefined;
    if (!def?.tree || !root || seen.has(def.id)) break;
    seen.add(def.id);
    ctx = `${ctx}|${nodeId}`;
    nodeId = root;
    n = own(def.tree.nodes, root);
  }
  // Escaped as the preview writes them, so an item ID with a comma stays one item.
  return { ctx, node: nodeId, items };
}

/**
 * The context a placement's own design renders in, where its nodes (a list's rows among them) are found on the page:
 * the placement's, whichever component renders its outer element.
 */
export function designCtx(state: ProjectState, ref: ElementRef): string {
  const n = nodeAt(state, ref);
  const def = n?.kind === 'instance' ? state.components[n.definitionId] : undefined;
  return def?.kind === 'managed' && def.tree ? `${ctxOf(ref)}|${ref.nodeId}` : ctxOf(ref);
}

const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/** Resolve the definition and node a reference points at. */
export function resolveRef(
  state: ProjectState,
  ref: ElementRef
): { tree?: NodeTree; node?: GraphNode; def?: ComponentDefinition; instance?: InstanceNode } {
  const ownerTree = treeFor(state, ref.owner);
  if (!ownerTree) return {};
  if (!ref.instancePath.length) return { tree: ownerTree, node: own(ownerTree.nodes, ref.nodeId) };
  let tree: NodeTree | undefined = ownerTree;
  let inst: InstanceNode | undefined;
  let def: ComponentDefinition | undefined;
  for (const id of ref.instancePath) {
    const n: GraphNode | undefined = tree && own(tree.nodes, id);
    if (n?.kind !== 'instance') return {};
    inst = n;
    def = own(state.components, n.definitionId);
    tree = def?.tree;
  }
  return { tree, node: tree && own(tree.nodes, ref.nodeId), def, instance: inst };
}

/**
 * The rows a computed list holds where a placement on `owner` shows it (see shared/entry-feed.ts): a page's articles or
 * itself, or for an entry feed the entries the placement's own `properties` values chose. A collection's layout is
 * shown on each of its entries' pages without that entry, so there an entry feed holds the rows any of them can show:
 * the collection's, one more than it lists, none left out.
 */
export function placedFeedRows(
  state: ProjectState,
  schema: ListProp,
  owner: OwnerRef | undefined,
  properties: Record<string, PropSchema>,
  props: Record<string, unknown>,
  sample?: { entryId: string | null; nodeId: string },
  nodeId?: string
): Array<Record<string, unknown>> {
  const query = entryQuery(properties, props);
  if (schema.feed === 'entries' && owner?.kind === 'template') {
    const entry = { collectionId: owner.id, entryId: '' };
    // On the entry the canvas shows the layout on (`sample`, the placement's node there): exactly that page's rows,
    // what the placement reads of the entry read for it, less what the feeds above it list there when it asks to.
    const shown = sample?.entryId ? sampleQuery(state, owner.id, sample.entryId, sample.nodeId, properties) : undefined;
    if (shown) {
      const here = { ...entry, entryId: sample!.entryId! };
      // As the page reads it: a choice to leave out what is above it may itself be read from the entry.
      const tree = shown.skipShown ? sampleTree(state, owner.id, here.entryId) : undefined;
      return feedRows(state, schema, { entry: here, query: placedQuery(state, tree, sample!.nodeId, shown, { entry: here }) });
    }
    // A filter read from each entry can show any of the collection's entries on one page or another (and a collection
    // read from each entry, any collection's).
    // Only a setting the feed chooses its entries with (a text field that happens to be called leaveOut is not one).
    const bound = (k: string) => choosesEntries(properties, k) && isEntryBinding(props[k]);
    if (ENTRY_QUERY_PROPS.some(bound)) {
      // A pin read from each entry can be any of its entries, whatever the category and tag.
      const pinRead = bound('entry');
      const widened = {
        category: bound('category') || pinRead ? '' : query.category,
        tag: bound('tag') || pinRead ? '' : query.tag,
        // A pin read from each entry can be any of its entries, its default among them.
        ...(query.entry && !pinRead ? { entry: query.entry } : {}),
        // An entry left out on every page stays out; one read from each entry may be any (#6717).
        ...(query.leaveOut && !bound('leaveOut') && !pinRead ? { leaveOut: query.leaveOut } : {})
      };
      const ids = bound('collection') ? Object.keys(state.collections ?? {}).sort() : [query.collection];
      return ids.flatMap((collection) => feedRows(state, { feed: 'entries' }, { entry, query: { collection, ...widened } }));
    }
    // One more, and as many again as the feeds above it list where it leaves those out: what any page can reach.
    // As many again as the feeds above it can hold: on each page they may list different entries.
    const tree = query.skipShown && nodeId ? treeFor(state, owner) : undefined;
    const above = tree ? rowsShownAbove(state, tree, nodeId!, { entry }) : 0;
    const limit = Math.min(feedLimit(schema), query.count ?? Infinity) + 1 + above;
    return feedRows(state, { feed: 'entries' }, { entry, query: { ...query, count: Number.isFinite(limit) ? limit : undefined } });
  }
  // On a page, less what the feeds placed above it there list when it asks to (#5748).
  const tree = query.skipShown && owner && owner.kind !== 'component' ? treeFor(state, owner) : undefined;
  return feedRows(state, schema, { query: placedQuery(state, tree, nodeId, query) });
}

/** A collection's layout as it is shown on entry `entryId`: its reads of the entry read for it. */
export function sampleTree(state: ProjectState, collectionId: string, entryId: string): NodeTree | undefined {
  const collection = own(state.collections ?? {}, collectionId);
  const entry = collection ? own(collection.entries, entryId) : undefined;
  return collection && entry ? materializeTemplate(state, collection, entry, entryNeighbours(state, collectionId, entryId)) : undefined;
}

/** What a layout's placement `nodeId` chose, as the layout is shown on entry `entryId`: its reads of the entry read for it. */
export function sampleQuery(
  state: ProjectState,
  collectionId: string,
  entryId: string,
  nodeId: string,
  properties: Record<string, PropSchema>
) {
  const tree = sampleTree(state, collectionId, entryId);
  const n = tree ? own(tree.nodes, nodeId) : undefined;
  return n?.kind === 'instance' ? entryQuery(properties, n.props as Record<string, unknown>) : undefined;
}

export function nodeAt(state: ProjectState, ref: ElementRef): GraphNode | undefined {
  return resolveRef(state, ref).node;
}

export function partIdFor(def: ComponentDefinition | undefined, nodeId: string): string | undefined {
  if (!def) return undefined;
  return Object.entries(def.parts).find(([, p]) => p.nodeId === nodeId)?.[0];
}

/** One item ID as the preview writes it in an item path: "%" and "," escaped, everything else as it is. */
export function encodeItemId(id: string): string {
  return id.replaceAll('%', '%25').replaceAll(',', '%2C');
}

/** One item ID from the preview's item path. */
export function decodeItemId(segment: string): string {
  return segment.replace(/%(25|2C)/g, (_, c: string) => (c === '25' ? '%' : ','));
}

/** The element a preview descriptor names, exactly (no step out to an ancestor, as a pick makes); null when none. */
export function refFromDesc(state: ProjectState, d: BridgeDesc): ElementRef | null {
  const p = parseCtx(d.ctx);
  if (!p) return null;
  if (d.part !== undefined)
    return codePartRef(state, p.owner, p.path, d.node, d.part, d.partItem ? d.partItem.split(',').map(decodeItemId) : []);
  const ref: ElementRef = { owner: p.owner, instancePath: p.path, nodeId: d.node };
  if (d.items) ref.itemPath = d.items.split(',').map(decodeItemId);
  if (d.slot !== undefined) {
    ref.slot = d.slot;
    return placedSlot(state, ref) ? ref : null;
  }
  const r = resolveRef(state, ref);
  if (r.def) ref.partId = partIdFor(r.def, d.node);
  return ref;
}

/**
 * Whether the element a click landed on (the innermost of its chain) is still in `state`, inside what the page showed
 * around it. A click held while a save reached the page is taken again only then: one on an element the save removed
 * (or one repeated item of several it removed) selects nothing, rather than whatever around it survived, and nor does
 * one on an element the save moved elsewhere, whose old surroundings would be selected.
 */
export function clickTargetIn(state: ProjectState, chain: BridgeDesc[]): boolean {
  const refs = chain.map((d) => refFromDesc(state, d));
  const target = refs[0];
  if (!target || !refExists(state, target)) return false;
  // One repeated item of a list further in than a placement's own, whose items refExists does not read: it may be one
  // the save removed.
  if (target.itemPath?.length && (target.owner.kind === 'component' ? target.instancePath.length > 0 : target.instancePath.length !== 1))
    return false;
  const around = ancestry(state, target);
  const bare = (owner: OwnerRef, instancePath: string[], nodeId: string) => refKey({ owner, instancePath, nodeId });
  // An empty slot's box is inside its own placement, whose parts the chain goes on through.
  around.add(bare(target.owner, target.instancePath, target.nodeId));
  return refs.slice(1).every((r) => {
    // What names nothing now (a wrapper the save removed) or belongs to another owner (the shell around the page) is
    // passed over, as a click passes over it.
    if (!r || r.owner.kind !== target.owner.kind || r.owner.id !== target.owner.id || !refExists(state, r)) return true;
    if (around.has(bare(r.owner, r.instancePath, r.nodeId))) return true;
    // A part of a component around the element (the Section's own container around its slot) is around it while that
    // component's placement is.
    return r.instancePath.length > 0 && around.has(bare(r.owner, r.instancePath.slice(0, -1), r.instancePath[r.instancePath.length - 1]));
  });
}

/**
 * The slot a reference names (see ElementRef.slot): one its placement's component declares, on a placement in the
 * owner's own tree, with the label the slot is shown by. Null for any other reference.
 */
export function placedSlot(
  state: ProjectState,
  ref: ElementRef | null | undefined
): { instance: InstanceNode; def: ComponentDefinition; slot: string; label: string } | null {
  if (!ref || ref.slot === undefined || ref.instancePath.length || ref.partId) return null;
  const node = own(treeFor(state, ref.owner)?.nodes ?? {}, ref.nodeId);
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  const decl = def?.slots && Object.hasOwn(def.slots, ref.slot) ? def.slots[ref.slot] : undefined;
  if (node?.kind !== 'instance' || !def || !decl) return null;
  const label = typeof decl.label === 'string' && decl.label.trim() ? decl.label.trim() : ref.slot;
  return { instance: node, def, slot: ref.slot, label };
}

/** The placement a slot reference belongs to (see ElementRef.slot); any other reference as it is. */
export function withoutSlot(ref: ElementRef): ElementRef {
  if (ref.slot === undefined) return ref;
  const { slot: _slot, ...placement } = ref;
  return placement;
}

/**
 * A part a code component's author marked, as the editor names it: the part its contract declares under that ID, on
 * a code placement in the owner's own tree, and for a part it shows once per item of a list, the one item it was
 * picked in. Null for anything else: a part it does not declare, its root (the placement itself), a code component
 * placed inside another component's design, whose parts that placement styles, or an item its list no longer shows.
 */
function codePartRef(
  state: ProjectState,
  owner: OwnerRef,
  path: string[],
  placementId: string,
  partId: string,
  items: string[] = []
): ElementRef | null {
  if (path.length || partId === 'root') return null;
  const placement = own(treeFor(state, owner)?.nodes ?? {}, placementId);
  const def = placement?.kind === 'instance' ? own(state.components, placement.definitionId) : undefined;
  const part = def?.kind === 'code' ? own(def.parts, partId) : undefined;
  if (!part || typeof part.nodeId !== 'string') return null;
  const ref: ElementRef = { owner, instancePath: [placementId], nodeId: part.nodeId, partId };
  if (!items.length) return ref;
  ref.itemPath = items;
  return isCodePart(state, ref) ? ref : null;
}

/**
 * The text a code placement's marked element shows, as the canvas types over it (see shared/code-text.ts): a text
 * property of a code placement in the owner's own tree, or one field of an item its list property stores. Null for
 * anything the page cannot be typed into there: a marker naming nothing the component declares (or no longer
 * declares), a value the placement reads from a collection entry, a list that fills itself or is filled
 * from a collection, an item the placement does not have, or a placement inside another component's design.
 */
export function codeTextTarget(state: ProjectState, d: Pick<BridgeDesc, 'ctx' | 'node' | 'bind'>): CodeTextTarget | null {
  const p = typeof d.bind === 'string' ? parseCtx(d.ctx) : null;
  const marked = p && !p.path.length ? parseCodeText(d.bind!) : null;
  if (!p || !marked) return null;
  const placement = own(treeFor(state, p.owner)?.nodes ?? {}, d.node);
  const def = placement?.kind === 'instance' ? own(state.components, placement.definitionId) : undefined;
  if (placement?.kind !== 'instance' || def?.kind !== 'code') return null;
  const field = codeTextField(def.properties, marked);
  if ('problem' in field) return null;
  const props = (placement.props ?? {}) as Record<string, unknown>;
  const placed = Object.hasOwn(props, marked.prop) ? props[marked.prop] : undefined;
  // A value read from somewhere else (an entry's field) is changed there.
  if (isBinding(placed) || isEntryBinding(placed)) return null;
  const target: CodeTextTarget = {
    owner: p.owner,
    nodeId: placement.id,
    prop: marked.prop,
    rich: field.rich,
    ...(field.multiline ? { multiline: true as const } : {}),
    label: field.label
  };
  if (marked.field === undefined) return target;
  // An object's field names no item; a list's names the one it is.
  if (field.object) return marked.itemId === undefined ? { ...target, field: marked.field } : null;
  if (marked.itemId === undefined || Object.hasOwn(placement.listSources ?? {}, marked.prop)) return null;
  const items = placed === undefined ? field.list!.default : placed;
  if (!Array.isArray(items) || !items.some((it) => (it as { id?: unknown } | null)?.id === marked.itemId)) return null;
  return { ...target, field: marked.field, itemId: marked.itemId };
}

/**
 * The value a code placement's marked text shows in `state`: the placement's own, or the property's default; for a
 * list item's field, the item's (or the linked page's, for a page card left empty), or the field's default when the
 * item has none. Undefined when the target names nothing there now.
 */
export function codeTextShown(state: ProjectState, t: CodeTextTarget): unknown {
  const placement = own(treeFor(state, t.owner)?.nodes ?? {}, t.nodeId);
  const def = placement?.kind === 'instance' ? own(state.components, placement.definitionId) : undefined;
  const schema = def?.kind === 'code' ? own(def.properties, t.prop) : undefined;
  if (placement?.kind !== 'instance' || !schema) return undefined;
  const props = (placement.props ?? {}) as Record<string, unknown>;
  const value = Object.hasOwn(props, t.prop) ? props[t.prop] : schema.default;
  if (t.field === undefined) return value;
  // An object's field: the placement's own, or else the object's default for it, or else the field's, as the site fills it in.
  if (schema.type === 'object' && t.itemId === undefined) {
    if (!Object.hasOwn(schema.fields, t.field)) return undefined;
    const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const d = (schema.default ?? {}) as Record<string, unknown>;
    return Object.hasOwn(obj, t.field) ? obj[t.field] : Object.hasOwn(d, t.field) ? d[t.field] : schema.fields[t.field].default;
  }
  if (schema.type !== 'list' || !Array.isArray(value)) return undefined;
  const item = value.find((it) => (it as { id?: unknown } | null)?.id === t.itemId) as Record<string, unknown> | undefined;
  if (!item || typeof item !== 'object') return undefined;
  const shown = effectiveItem(state, schema, item);
  return Object.hasOwn(shown, t.field) ? shown[t.field] : (own(schema.fields, t.field) as { default?: unknown } | undefined)?.default;
}

/** Whether a code placement's marked list field is a page card's empty field, showing its page's value instead. */
export function codeTextFollowsPage(state: ProjectState, t: CodeTextTarget): boolean {
  if (t.field === undefined) return false;
  const placement = own(treeFor(state, t.owner)?.nodes ?? {}, t.nodeId);
  const def = placement?.kind === 'instance' ? own(state.components, placement.definitionId) : undefined;
  const schema = def?.kind === 'code' ? own(def.properties, t.prop) : undefined;
  if (placement?.kind !== 'instance' || schema?.type !== 'list' || !schema.pageTeaser) return false;
  const props = (placement.props ?? {}) as Record<string, unknown>;
  const items = Object.hasOwn(props, t.prop) ? props[t.prop] : schema.default;
  const item = Array.isArray(items)
    ? (items.find((it) => (it as { id?: unknown } | null)?.id === t.itemId) as Record<string, unknown> | undefined)
    : undefined;
  return !!item && followsPage(item[t.field]) && inheritedValue(state, schema, item, t.field) !== undefined;
}

/** The descriptor the page finds a code placement's marked text by again. */
export function codeTextDesc(t: CodeTextTarget): BridgeDesc {
  return {
    ctx: `${t.owner.kind}:${t.owner.id}`,
    node: t.nodeId,
    items: '',
    bind: codeTextValue(t.field === undefined ? t.prop : `${t.prop}.${t.field}`, t.itemId)
  };
}

/**
 * Whether a reference is a declared part of a code placement in its owner's own tree (see codePartRef). A code
 * component has no tree of its own, so such a part is named by its contract alone: all of its items, or one item of
 * the list it declares it repeats over (PartDef.list) that the placement shows now.
 */
export function isCodePart(state: ProjectState, ref: ElementRef | null | undefined): ref is ElementRef & { partId: string } {
  if (!ref || ref.instancePath.length !== 1 || !ref.partId || ref.partId === 'root') return false;
  const r = resolveRef(state, ref);
  if (r.node || !r.instance || r.def?.kind !== 'code' || own(r.def.parts, ref.partId)?.nodeId !== ref.nodeId) return false;
  return !ref.itemPath?.length || codeItemShown(state, ref.owner, r.def, r.instance, ref.partId, ref.itemPath);
}

/**
 * Whether a code placement's part is shown for the one item `itemPath` names: the part repeats over a list that has it.
 * A list connected to a collection shows entries, each named by its entry's ID (#3018).
 */
function codeItemShown(
  state: ProjectState,
  owner: OwnerRef,
  def: ComponentDefinition,
  inst: InstanceNode,
  partId: string,
  itemPath: string[]
): boolean {
  const list = itemPath.length === 1 ? repeatedPartList(def, partId) : undefined;
  if (!list) return false;
  if (!Object.hasOwn(inst.listSources ?? {}, list)) return placementItems(def, inst, list).some((i) => i.id === itemPath[0]);
  return (
    (connectedListItems(state, def, inst, list, layoutPlace(owner)) ?? []).some((i) => i.id === itemPath[0]) ||
    layoutMayShow(state, owner, def, inst, list).includes(itemPath[0])
  );
}

/**
 * If the reference is the root element of an instance, return the instance boundary instead (the outermost one, when
 * a definition's root is itself a component). A root's items are those its placement sits in, and a placement inside
 * a design is named as the design's part when it is one.
 */
export function boundaryOf(state: ProjectState, ref: ElementRef): ElementRef {
  let b = ref;
  while (b.instancePath.length && resolveRef(state, b).def?.tree?.rootIds[0] === b.nodeId) {
    const next: ElementRef = {
      owner: b.owner,
      instancePath: b.instancePath.slice(0, -1),
      nodeId: b.instancePath[b.instancePath.length - 1]
    };
    if (ref.itemPath?.length) next.itemPath = ref.itemPath;
    const partId = next.instancePath.length ? partIdFor(resolveRef(state, next).def, next.nodeId) : undefined;
    if (partId) next.partId = partId;
    b = next;
  }
  return b;
}

/**
 * What Create component… turns into a component, if anything: one element or basic element of a page, or of a
 * project component being edited everywhere (not its root, which is the component itself), a placed section whose
 * slots hold content, which goes into the component together with that content, or a theme's configured section
 * (configuredThemeSection). Never a slot or a repeat, the shared header or footer, a part inside a placed component,
 * any other plain or empty placement (nothing of its own to package), or anything while the project is read-only or
 * in Content mode.
 * Canvas, Layers and the inspector all ask this, so the command is offered on the same things everywhere.
 */
export function createComponentTarget(
  snap: { state: ProjectState; readOnly?: unknown; workspaceKey?: string | null } | null | undefined,
  ref: ElementRef | null
): ElementRef | null {
  if (!snap || !ref || snap.readOnly || ref.instancePath.length || ref.slot !== undefined || ref.owner.kind === 'shell') return null;
  // Content mode (#2403) protects how the site is built: the project would refuse the change, so it is not offered.
  if (contentModeOn(snap.state) && !isRemoteOpening(snap.workspaceKey)) return null;
  const { state } = snap;
  const tree = treeFor(state, ref.owner);
  if (!tree) return null;
  if (ref.owner.kind === 'component') {
    const def = own(state.components, ref.owner.id);
    if (def?.owner !== 'project' || def.kind !== 'managed' || def.tree?.rootIds[0] === ref.nodeId) return null;
  }
  const node = own(tree.nodes, ref.nodeId);
  if (!node || node.kind === 'slot' || node.kind === 'repeat' || !findParent(tree, node.id)) return null;
  if (node.kind === 'instance') {
    const def = own(state.components, node.definitionId);
    const declared = def?.slots ?? {};
    if (
      !configuredThemeSection(state, def) &&
      !Object.entries(node.slots ?? {}).some(([slot, ids]) => Object.hasOwn(declared, slot) && ids.length > 0)
    )
      return null;
  }
  return { owner: ref.owner, instancePath: [], nodeId: node.id };
}

/**
 * Whether a placement of `def` is a theme's section written as code with no slots (Foundation's Call to action,
 * Services grid, FAQ): all it shows is the placement's own configuration (its copy, list items, design choices and
 * styles), which Create component… packages as a project component around it, the theme's code used as it is. So it
 * needs no Developer mode, unlike Make unique, which copies the code (#2148). A project's own component is a component
 * already, a theme's design can be made unique, and a theme's block goes inside a layout, not on its own.
 */
export function configuredThemeSection(state: ProjectState, def: ComponentDefinition | undefined): boolean {
  return (
    !!def &&
    def.owner === 'theme' &&
    def.kind === 'code' &&
    def.category !== 'shell' &&
    !Object.keys(def.slots ?? {}).length &&
    definitionRole(state, def.id) === 'section'
  );
}

/**
 * The element a layout inspection's finding is about, as operations address it: a node of the owner's own tree
 * and, inside a component placement, the declared part (the element's own, or the nearest one around it) and the
 * one list item that part is shown for. Null when the address names nothing in the project (a stale load, or markup
 * that is not the editor's): a finding never names an element that is not there.
 */
export function inspectionRef(state: ProjectState, d: InspectionDesc): InspectionRef | null {
  if (!d || typeof d.ctx !== 'string' || typeof d.node !== 'string') return null;
  const p = parseCtx(d.ctx);
  if (!p) return null;
  const items = typeof d.items === 'string' && d.items ? d.items.split(',').map(decodeItemId) : [];
  let ref: ElementRef = { owner: p.owner, instancePath: p.path, nodeId: d.node };
  if (!resolveRef(state, ref).node) return null;
  // A definition's root stands for its placement, through any chain of roots.
  ref = boundaryOf(state, ref);
  const ownerTree = treeFor(state, ref.owner);
  if (!ref.instancePath.length) {
    const node = ownerTree && own(ownerTree.nodes, ref.nodeId);
    // A placement's root takes its styles through the part declared on it, which need not be called "root".
    const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
    if (def?.kind === 'code' && typeof d.part === 'string') {
      const itemPath = d.partItem ? d.partItem.split(',').map(decodeItemId) : [];
      const codeRef = codePartRef(state, ref.owner, [], ref.nodeId, d.part, itemPath);
      if (codeRef)
        return {
          owner: ref.owner,
          nodeId: ref.nodeId,
          partId: d.part,
          ...(itemPath.length ? { itemId: itemPath.at(-1) } : {}),
          ...(d.inside ? { match: 'nearest-part' } : {})
        };
    }
    const rootPart = def?.kind === 'managed' && def.tree ? partIdFor(def, def.tree.rootIds[0]) : undefined;
    const alias = rootPart && rootPart !== 'root' ? { partId: rootPart } : {};
    // Markup inside a code component is the placement's as a whole; inside a design's root, that root part's; inside
    // another node (a link in rich text), that node's.
    if (d.inside)
      return {
        owner: ref.owner,
        nodeId: ref.nodeId,
        ...alias,
        match: node?.kind !== 'instance' ? 'container' : def?.kind === 'managed' ? 'nearest-part' : 'placement'
      };
    return { owner: ref.owner, nodeId: ref.nodeId, ...alias };
  }
  const placementId = ref.instancePath[0];
  const placement = ownerTree && own(ownerTree.nodes, placementId);
  const def = placement?.kind === 'instance' ? own(state.components, placement.definitionId) : undefined;
  if (!def?.tree || placement?.kind !== 'instance') return null;
  // The node of the placement's definition the element is in: itself, or the component placed there that renders it.
  const direct = ref.instancePath.length === 1;
  const inner = direct ? ref.nodeId : ref.instancePath[1];
  const partId = nearestPart(def, inner);
  const nearest = !direct || !!d.inside || partId !== partIdFor(def, inner);
  // A component placed in a project component's design, or an element of it: named there too, by its own part, where
  // a change reaches every placement of that design. It is offered beside the placement's part, never instead of it.
  const projectDesign = def.owner === 'project' && def.kind === 'managed';
  const placedThere = direct ? own(def.tree.nodes, inner) : undefined;
  let definition: InspectionRef | undefined;
  if (projectDesign && !direct && ref.instancePath.length === 2) {
    const innerDef = resolveRef(state, ref).def;
    const innerPart = innerDef?.tree ? nearestPart(innerDef, ref.nodeId) : undefined;
    if (innerPart)
      definition = {
        owner: { kind: 'component', id: def.id },
        nodeId: inner,
        partId: innerPart,
        ...(innerPart !== partIdFor(innerDef, ref.nodeId) || d.inside ? { match: 'nearest-part' as const } : {})
      };
  } else if (projectDesign && placedThere?.kind === 'instance' && partId !== partIdFor(def, inner)) {
    // The root of a component placed there (its boundary), which the design does not expose as a part of its own.
    const placedDef = own(state.components, placedThere.definitionId);
    const rootPart = placedDef?.kind === 'managed' && placedDef.tree ? partIdFor(placedDef, placedDef.tree.rootIds[0]) : undefined;
    definition = {
      owner: { kind: 'component', id: def.id },
      nodeId: inner,
      ...(rootPart && rootPart !== 'root' ? { partId: rootPart } : {}),
      ...(d.inside ? { match: 'placement' as const } : {})
    };
  }
  if (!partId) return { owner: ref.owner, nodeId: placementId, match: 'placement', ...(definition ? { definition } : {}) };
  const out: InspectionRef = {
    owner: ref.owner,
    nodeId: placementId,
    partId,
    ...(nearest ? { match: 'nearest-part' as const } : {}),
    ...(definition ? { definition } : {})
  };
  // The list item the part is shown for. Only an element of the placement's own design carries that design's items
  // (one inside a component placed there carries that component's own), outermost first; a part styled one item at
  // a time sits inside exactly one list, so its item is the first. A part outside every list, or inside several,
  // has none. An element outside every list that carries items, or an item the list no longer has, means the
  // measured page was out of date: nothing is named.
  if (direct && items.length && !inRepeat(def, ref.nodeId)) return null;
  const list = direct && ref.owner.kind !== 'component' ? repeatedPartList(def, partId) : undefined;
  if (list && items.length) {
    if (!placementItems(def, placement, list).some((i) => i.id === items[0])) return null;
    out.itemId = items[0];
  }
  return out;
}

/** Whether a definition's node is rendered inside one of its repeats. */
function inRepeat(def: ComponentDefinition, nodeId: string): boolean {
  // Each node once: a hand-edited design can leave detached nodes holding each other.
  const seen = new Set<string>();
  for (let at = def.tree && findParent(def.tree, nodeId); at?.parentId && !seen.has(at.parentId); at = findParent(def.tree!, at.parentId)) {
    seen.add(at.parentId);
    if (own(def.tree!.nodes, at.parentId)?.kind === 'repeat') return true;
  }
  return false;
}

/** The part declared on a definition's node, or on the nearest node around it that has one. */
function nearestPart(def: ComponentDefinition, nodeId: string): string | undefined {
  let partId = partIdFor(def, nodeId);
  const seen = new Set<string>();
  for (
    let at = def.tree && findParent(def.tree, nodeId);
    !partId && at?.parentId && !seen.has(at.parentId);
    at = findParent(def.tree!, at.parentId)
  ) {
    seen.add(at.parentId);
    partId = partIdFor(def, at.parentId);
  }
  return partId;
}

/** Is this reference a useful selection target (a primitive, a declared part or bound content)? */
function selectable(state: ProjectState, ref: ElementRef): boolean {
  if (!ref.instancePath.length || isCodePart(state, ref)) return true;
  const r = resolveRef(state, ref);
  if (!r.node) return false;
  if (ref.partId) return true;
  const n = r.node;
  if (n.kind === 'text') return isBinding(n.text) || (!n.rich && isBinding(n.link));
  if (n.kind === 'image') return isBinding(n.image);
  if (n.kind === 'link') return isBinding(n.label) || isBinding(n.link);
  return false;
}

/** Whether a code component's part is a link of its own, read from its source once per definition and source (a hover asks too). */
const linkParts = new WeakMap<ComponentDefinition, { source: string | undefined; parts: Map<string, boolean> }>();
function codeLinkPart(def: ComponentDefinition, partId: string): boolean {
  let read = linkParts.get(def);
  if (!read || read.source !== def.source) linkParts.set(def, (read = { source: def.source, parts: new Map() }));
  let is = read.parts.get(partId);
  if (is === undefined) read.parts.set(partId, (is = codePartIsLink(def, partId)));
  return is;
}

/** Whether a reference is a part of a placed component's design that only lays out other parts: an element
 *  that is neither the design's root nor one repeated item of a list. Containers on the page itself are the
 *  author's own structure and never count. A code placement has no design to read: any part its code marks counts
 *  (a hero's Container and Actions around its button, #3761) except one shown per item of a list and one that is a
 *  link of its own (a card's link around its picture), since a click selects it only when it is the innermost part
 *  under the pointer. */
function layoutPart(state: ProjectState, ref: ElementRef): boolean {
  if (!ref.instancePath.length || !ref.partId) return false;
  if (isCodePart(state, ref)) {
    const def = resolveRef(state, ref).def!;
    return !repeatedPartList(def, ref.partId) && !codeLinkPart(def, ref.partId);
  }
  const { tree, node } = resolveRef(state, ref);
  if (!tree || node?.kind !== 'element' || tree.rootIds[0] === node.id) return false;
  const parentId = findParent(tree, node.id)?.parentId;
  return !parentId || own(tree.nodes, parentId)?.kind !== 'repeat';
}

/** Everything a reference sits inside: the components on its instance path and the containers and sections
 *  above it in its owner's tree, as reference keys (the reference's own key included). */
function ancestry(state: ProjectState, ref: ElementRef): Set<string> {
  const keys = new Set([refKey(ref)]);
  // Containers are keyed both for the selection's repeated item and for none, so a part inside one card and
  // the parts around the whole list are both found.
  const add = (instancePath: string[], nodeId: string) => {
    keys.add(refKey({ owner: ref.owner, instancePath, nodeId }));
    if (ref.itemPath?.length) keys.add(refKey({ owner: ref.owner, instancePath, nodeId, itemPath: ref.itemPath }));
  };
  for (let i = 0; i < ref.instancePath.length; i++) {
    const path = ref.instancePath.slice(0, i);
    add(path, ref.instancePath[i]);
    // Inside a component, the containers between its root and the next component (or the target) count too.
    const tree =
      i === 0 ? treeFor(state, ref.owner) : resolveRef(state, { owner: ref.owner, instancePath: path, nodeId: ref.instancePath[i] }).tree;
    if (tree) for (let p = findParent(tree, ref.instancePath[i]); p?.parentId; p = findParent(tree, p.parentId)) add(path, p.parentId);
  }
  const inner = resolveRef(state, ref).tree;
  if (inner) for (let p = findParent(inner, ref.nodeId); p?.parentId; p = findParent(inner, p.parentId)) add(ref.instancePath, p.parentId);
  return keys;
}

/**
 * Decide what a click selects. What sits under the pointer forms levels, outermost first: the section, any
 * container or component placed in its slot, then that component's editable parts. The first click selects
 * the outermost level; each further click steps in one level from the selection (Section, then the Card in
 * it, then the Card's heading). A click elsewhere inside something already selected or worked in selects the
 * level just inside it there, so moving between a component's parts stays at the parts. `deep` (a modifier,
 * a double-click) goes straight to the innermost level, and so does a click on the frame of an empty container of
 * the page's own (a Grid inserted a moment ago): the frame names that container, and Insert then fills it. One in a
 * placed component's design is stepped to as any part is: Insert cannot put anything there from the page.
 */
export function selectionFromChain(state: ProjectState, chain: BridgeDesc[], current: ElementRef | null, deep: boolean): ElementRef | null {
  // An empty slot's box picks that slot of its placement, on the first click: Insert then fills it (#652).
  const slot = chain[0]?.slot !== undefined ? refFromDesc(state, chain[0]) : null;
  if (slot) return slot;
  // Descriptors that name nothing in the project (stale, or not the editor's) are ignored; so is a slot's box that
  // does (one of a placement inside another component's design is not the page's to fill).
  chain = chain.filter((d) => d.slot === undefined);
  const chainRefs = chain.map((d) => refFromDesc(state, d));
  const refs = chainRefs.filter((r): r is ElementRef => !!r && (!!resolveRef(state, r).node || isCodePart(state, r)));
  if (!refs.length) return null;
  let levels: ElementRef[] = [];
  const seen = new Set<string>();
  // The chain is innermost first; levels are collected outermost first.
  for (const r of [...refs].reverse()) {
    const b = boundaryOf(state, r);
    const k = refKey(b);
    if (seen.has(k) || !selectable(state, b)) continue;
    seen.add(k);
    levels.push(b);
  }
  // A component's part that wraps content placed in its slot (a Section's inner container around a Card) is
  // not a step of its own: the click goes from the Section to what was placed in it.
  levels = levels.filter(
    (l, i) =>
      !levels
        .slice(i + 1)
        .some((m) => m.owner.kind === l.owner.kind && m.owner.id === l.owner.id && m.instancePath.length < l.instancePath.length)
  );
  // Nor is a component's layout part (a hero's Container, a Grid, a row of Actions) around what was clicked: the
  // click goes on to the content in it. A click on the part's own space, with nothing inside it under the
  // pointer, still selects it, and each repeated item (a Card) stays a step of its own.
  levels = levels.filter((l, i) => i === levels.length - 1 || !layoutPart(state, l));
  if (!levels.length) return boundaryOf(state, refs[0]);
  // The pointer on an empty container's frame: the innermost element under it is that container, on the page itself.
  const onFrame =
    refs[0] === chainRefs[0] &&
    refs[0].owner.kind === 'page' &&
    !refs[0].instancePath.length &&
    isEmptyLayout(resolveRef(state, refs[0]).node);
  if (deep || onFrame) return levels[levels.length - 1];
  if (current) {
    const around = ancestry(state, current);
    let j = -1;
    levels.forEach((l, i) => around.has(refKey(l)) && (j = i));
    if (j >= 0) return levels[Math.min(j + 1, levels.length - 1)];
  }
  return levels[0];
}

/**
 * The item of a placement's own list that a click selecting the whole placement was made in (a Team member's card, a
 * contact method, an FAQ question): the innermost element under the pointer that one item of the placement's list
 * shows (#4045). The section's Inspector opens that item's row in the list, so the author lands on what they clicked.
 * Null when the selection is not a placement, the click was outside every item, or the list's items are not the
 * placement's to edit there (filled from a collection's entries, or worked out from them).
 */
export function clickedListItem(
  state: ProjectState,
  chain: BridgeDesc[],
  selected: ElementRef | null
): { list: string; itemId: string } | null {
  if (!selected || selected.instancePath.length || selected.partId || selected.slot !== undefined) return null;
  const inst = nodeAt(state, selected);
  if (inst?.kind !== 'instance') return null;
  const def = own(state.components, inst.definitionId);
  if (!def) return null;
  for (const d of chain) {
    if (d.slot !== undefined) continue;
    const r = refFromDesc(state, d);
    if (!r || r.owner.kind !== selected.owner.kind || r.owner.id !== selected.owner.id) continue;
    if (r.instancePath.length !== 1 || r.instancePath[0] !== selected.nodeId || r.itemPath?.length !== 1) continue;
    const list = r.partId && def.kind === 'code' ? repeatedPartList(def, r.partId) : listPropFor(def, r.nodeId);
    const schema = list ? own(def.properties, list) : undefined;
    // An element no list of the placement repeats: the item may be named further out.
    if (!list || schema?.type !== 'list') continue;
    // The placement's own items only: not a list passed down from further out, nor one a collection fills.
    const placed = own(inst.props as Record<string, unknown>, list);
    if (schema.feed || Object.hasOwn(inst.listSources ?? {}, list) || (placed !== undefined && !Array.isArray(placed))) return null;
    const itemId = r.itemPath[0];
    return placementItems(def, inst, list).some((x) => x.id === itemId) ? { list, itemId } : null;
  }
  return null;
}

export function refLabel(state: ProjectState, ref: ElementRef): string {
  const slot = placedSlot(state, ref);
  if (slot) return slot.label;
  const r = resolveRef(state, ref);
  if (r.def && ref.partId) return r.def.parts[ref.partId]?.label ?? 'Part';
  if (!r.node) return 'Element';
  // A node of a component's own design names its slot by the design's label, as one inside a placement does.
  return displayName(
    state,
    r.node,
    r.def ?? (ref.owner.kind === 'component' && !ref.instancePath.length ? own(state.components, ref.owner.id) : undefined)
  );
}

/**
 * The page shown, and the page that editing everywhere returns to, kept to pages the project still has: an Undo or
 * the AI may remove either, and both fall back to Home.
 */
export function keepPagesValid(state: ProjectState, pageId: string | null, definitionMode: DefinitionMode) {
  const valid = (id: string | null | undefined): id is string => !!id && Object.hasOwn(state.pages, id);
  return {
    pageId: valid(pageId) ? pageId : state.site.homePageId,
    definitionMode:
      definitionMode && !valid(definitionMode.returnPageId) ? { ...definitionMode, returnPageId: state.site.homePageId } : definitionMode
  };
}

/**
 * The IDs of a list's items as the preview names them (each `id` made a string, so a hand-edited 42 is "42"), or
 * undefined when the value is not a list (one passed down from further out).
 */
function idsOf(items: unknown): string[] | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.flatMap((i) => (i === null || i === undefined ? [] : [String((i as { id?: unknown }).id)]));
}

/** The placement a reference is inside when that is placed on its owner's tree itself, not inside a design: its node ID. */
const topPlacement = (ref: ElementRef): string | undefined => (ref.instancePath.length === 1 ? ref.instancePath[0] : undefined);

/** The trees components are placed in: every page, the shared header and footer, and every component's design. */
function allTrees(state: ProjectState): NodeTree[] {
  const shell = [state.site.shell.header, state.site.shell.footer];
  return [...Object.values(state.pages), ...shell, ...Object.values(state.components).map((d) => d.tree)].filter((t): t is NodeTree => !!t);
}

/**
 * The IDs of the items a repeated element can be selected in, where they can be told. Through a placement: that
 * placement's own list (or the design's defaults while it has none), or for a News list, the articles it lists where
 * it is placed (a shared header or footer lists them for no page in particular). In a design edited everywhere, an
 * element picked on the canvas is named by an item of the placement it was picked through, so there: the design's
 * defaults and every placement's own items. Undefined for an element outside every list, and wherever the items come
 * from further out (a component placed in another, a list passed down from the component around it).
 */
function selectableItemIds(state: ProjectState, ref: ElementRef, r: ReturnType<typeof resolveRef>): string[] | undefined {
  const design = ref.owner.kind === 'component';
  const def = design
    ? ref.instancePath.length
      ? undefined
      : own(state.components, ref.owner.id)
    : ref.instancePath.length === 1
      ? r.def
      : undefined;
  if (!def || (!design && !r.instance)) return undefined;
  const list = listPropFor(def, ref.nodeId);
  const schema = list ? own(def.properties, list) : undefined;
  if (!list || schema?.type !== 'list') return undefined;
  // A list connected to a collection shows its entries, by their IDs.
  const connected = !design && r.instance ? connectedListItems(state, def, r.instance, list, layoutPlace(ref.owner)) : undefined;
  if (connected) return [...connected.map((row) => row.id as string), ...layoutMayShow(state, ref.owner, def, r.instance!, list)];
  if (schema.feed) {
    if (design) return undefined;
    return placedFeedRows(
      state,
      schema,
      ref.owner,
      def.properties,
      r.instance!.props as Record<string, unknown>,
      undefined,
      topPlacement(ref)
    ).map((row) => row.id as string);
  }
  const stored = (n: InstanceNode) => {
    const v = own(n.props as Record<string, unknown>, list);
    return v === undefined ? schema.default : v;
  };
  if (!design) return idsOf(stored(r.instance!));
  const ids = new Set(idsOf(schema.default) ?? []);
  for (const tree of allTrees(state))
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance' || n.definitionId !== def.id) continue;
      const placed = idsOf(stored(n));
      if (!placed) return undefined;
      placed.forEach((id) => ids.add(id));
    }
  return [...ids];
}

/**
 * Whether a reference still names something the project has: its page, shared header or footer, or component, each
 * component on its path, its element, the part it names and, for an element of a list, its item. An Undo, a Redo, the
 * AI or the files changing on disk can take any of them away while it stays selected.
 */
export function refExists(state: ProjectState, ref: ElementRef): boolean {
  // A slot holds while its placement is there and still declares it, whatever is put in it or taken out.
  if (ref.slot !== undefined && !placedSlot(state, ref)) return false;
  const r = resolveRef(state, ref);
  // A code component has no tree: its parts are the ones its contract declares, and one item of a list it declares a
  // part repeats over.
  if (!r.node)
    return (
      !!r.instance &&
      r.def?.kind === 'code' &&
      !!ref.partId &&
      own(r.def.parts, ref.partId)?.nodeId === ref.nodeId &&
      (!ref.itemPath?.length || codeItemShown(state, ref.owner, r.def, r.instance, ref.partId, ref.itemPath))
    );
  if (r.node.kind === 'instance' && !own(state.components, r.node.definitionId)) return false;
  // A part is named by the component it belongs to: the one placed, or the one edited everywhere.
  const partOf = ref.instancePath.length ? r.def : ref.owner.kind === 'component' ? own(state.components, ref.owner.id) : undefined;
  if (ref.partId && partOf && own(partOf.parts, ref.partId)?.nodeId !== ref.nodeId) return false;
  // Every reader of an item path names the item by its last ID: the item of the innermost list around the element.
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  const items = itemId === undefined ? undefined : selectableItemIds(state, ref, r);
  return !items || items.includes(itemId!);
}

/**
 * For a part picked in one repeated item (one card of three): which item it is ("2 of 3") in the innermost list
 * repeating it, read as the placement shows it (its own items, the design's while it has none, a list passed down from
 * the component around it, or the pages a computed list shows; `sample` is the entry a collection's layout is shown on),
 * and the same part in every item of that list, which the selection chip's Previous and Next item step through (see
 * stepItem). Items further out stay as they are. Naming another item never changes the list.
 */
export function itemStep(
  state: ProjectState,
  ref: ElementRef,
  sample?: { entryId: string | null }
): { n: number; count: number; parts: Array<ElementRef | null> } | null {
  const path = ref.itemPath ?? [];
  const itemId = path[path.length - 1];
  if (!itemId || !ref.instancePath.length) return null;
  // The placements on the way to the part, outermost first, with the designs they place.
  const placed: Array<{ props: Record<string, unknown>; def: ComponentDefinition; node: InstanceNode }> = [];
  for (let k = 0; k < ref.instancePath.length; k++) {
    const node = resolveRef(state, { owner: ref.owner, instancePath: ref.instancePath.slice(0, k), nodeId: ref.instancePath[k] }).node;
    const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
    if (!def || node?.kind !== 'instance') return null;
    placed.push({ props: (node.props ?? {}) as Record<string, unknown>, def, node });
  }
  // The innermost repeat around the part is in the deepest design on the way that repeats it (or the component holding it).
  let k = placed.length - 1;
  let key: string | undefined;
  for (; k >= 0 && !key; k--) key = listPropFor(placed[k].def, k + 1 < placed.length ? ref.instancePath[k + 1] : ref.nodeId);
  if (!key) return null;
  k++;
  const schema = own(placed[k].def.properties ?? {}, key) as ListProp;
  let list: unknown;
  // A list connected to a collection steps through the entries it shows (on the page itself, where it is placed).
  const connected =
    k === 0 ? connectedListItems(state, placed[0].def, placed[0].node, key, layoutPlace(ref.owner, sample?.entryId)) : undefined;
  if (connected) list = connected;
  else if (schema.feed) {
    // A computed list's rows are the pages it shows where it is placed: known only for a placement on the page itself.
    if (k > 0) return null;
    list = placedFeedRows(
      state,
      schema,
      ref.owner,
      placed[0].def.properties,
      placed[0].props,
      ref.owner.kind === 'template' && sample ? { entryId: sample.entryId, nodeId: ref.instancePath[0] } : undefined,
      ref.instancePath[0]
    );
  } else {
    // A list passed down from the component around it is read where it is set.
    let at = k;
    let name = key;
    let value = placed[at].props[name];
    while (isBinding(value) && '$prop' in value && at > 0) {
      const from = value;
      at--;
      name = from.$prop;
      const outer = placed[at].props[name] ?? (own(placed[at].def.properties ?? {}, name) as { default?: unknown } | undefined)?.default;
      value = propBindingValue(outer, from);
    }
    list = value === undefined || value === null ? (at === k ? schema.default : undefined) : value;
  }
  if (!Array.isArray(list)) return null;
  // An item's ID as the preview names it (a hand-edited 42 is "42"); one without an ID can't be selected.
  const idAt = (i: number) => {
    const id = (list as Array<{ id?: unknown } | null>)[i]?.id;
    return (typeof id === 'string' && id) || typeof id === 'number' ? String(id) : null;
  };
  const n = list.findIndex((_, i) => idAt(i) === itemId);
  if (n < 0) return null;
  const parts = list.map((_, i) => {
    const id = idAt(i);
    return id ? { ...ref, itemPath: [...path.slice(0, -1), id] } : null;
  });
  return { n: n + 1, count: list.length, parts };
}

/**
 * The part a Previous (-1) or Next (1) item step from item `n` (1-based) selects: the same part in the nearest item that
 * way the page shows it in. `shown` says whether the page shows the part in an item (undefined while unknown, which
 * counts as shown): a rule can hide it in some (a button whose link is left empty). Null at either end: never wraps.
 */
export function stepItem(
  parts: Array<ElementRef | null>,
  n: number,
  dir: -1 | 1,
  shown?: ReadonlyArray<boolean | undefined>
): ElementRef | null {
  for (let i = n - 1 + dir; i >= 0 && i < parts.length; i += dir) if (parts[i] && shown?.[i] !== false) return parts[i];
  return null;
}

type View = { pageId: string | null; selection: ElementRef | null; definitionMode: DefinitionMode; templateMode?: TemplateMode | null };

/**
 * The page shown, the selection and Edit everywhere kept to what the project still has after it changes (an Undo, a
 * Redo, the AI, a theme refresh, the files changing on disk). A selection naming something that has gone is let go,
 * never moved to what held it, so neither the Inspector nor the AI acts on a target the author did not pick. A
 * component edited everywhere that has gone (its copy undone) ends that mode, back on the page it was entered from.
 * `selection` is in the result only when it changes, so a selection that still holds is kept as it is.
 */
export function keepViewValid(
  state: ProjectState,
  view: View
): { pageId: string; definitionMode: DefinitionMode; selection?: null; templateMode?: TemplateMode | null } {
  // A collection's layout whose collection went closes, and one whose entry went is shown on another. While one is
  // open, `templateMode` is always in the result, so the page shown changing under it (an Undo took the page away and
  // Home is shown) never closes it.
  if (view.templateMode) {
    const tm = keepTemplateValid(state, view.templateMode);
    const rest = keepViewValid(state, { ...view, templateMode: undefined });
    return { ...rest, templateMode: tm, ...(!tm && view.selection?.owner.kind === 'template' ? { selection: null } : {}) };
  }
  const dm = view.definitionMode;
  if (dm && !own(state.components, dm.definitionId)) {
    const pageId = keepPagesValid(state, dm.returnPageId, null).pageId;
    return view.selection ? { pageId, definitionMode: null, selection: null } : { pageId, definitionMode: null };
  }
  const pages = keepPagesValid(state, view.pageId, dm);
  return view.selection && !refExists(state, view.selection) ? { ...pages, selection: null } : pages;
}

/** The collection layout on screen, when a layout rather than a page is: its entry layout, or its index layout. */
export interface ShellLayout {
  collectionId: string;
  archive?: boolean;
}

/** The collections whose pages show a shared header or footer: kept in @shared/page-shell, beside pagesShowing. */
export { shellCollections } from '@shared/page-shell';

/** What a collection's pages are called in the note: "the Events index and its 4 entries". */
export function collectionReachText(c: { name: string; index: boolean; entries: number }): string {
  const entries = c.entries === 1 ? '1 entry' : `${c.entries} entries`;
  if (!c.index) return `the ${c.entries === 1 ? '1' : c.entries} ${c.name} ${c.entries === 1 ? 'entry' : 'entries'}`;
  return c.entries === 0 ? `the ${c.name} index` : `the ${c.name} index and its ${entries}`;
}

/**
 * Where a selected shared header or footer shows: on how many pages, and whether the page on screen is one. An Undo
 * or the AI can hide it on that page while it stays selected, and edits to it still reach the pages that show it.
 * `layout`: a collection's layout on screen in place of a page; its pages always show the part (when they exist).
 */
export function shellReach(
  state: ProjectState,
  part: string,
  pageId: string | null,
  nodeId?: string,
  layout?: ShellLayout | null
): { pages: number; here: boolean } {
  // A node of a language's own version shows on that language's pages alone (shared/shell-languages.ts).
  if (nodeId !== undefined && isShellPart(part)) {
    const pages = pagesShowing(state, part, nodeId);
    const here = layout
      ? shellCollections(state, part, nodeId).some((c) => c.id === layout.collectionId && (!layout.archive || c.index))
      : !!pageId && pages.some((p) => p.id === pageId);
    return { pages: pages.length, here };
  }
  const here = layout
    ? shellCollections(state, part).some((c) => c.id === layout.collectionId && (!layout.archive || c.index))
    : !!pageId && Object.hasOwn(state.pages, pageId) && isShellPart(part) && showsPart(state.pages[pageId], part);
  return { pages: pagesUsingShell(state, part), here };
}

/** "a", "a and b", "a, b and c". */
const inWords = (items: string[]) =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** The pages a shared part reaches, as the Inspector's note says them: "the 1 page that uses it", "all 4 pages that use it". */
export function sharedPagesPhrase(n: number): string {
  return n === 1 ? 'the 1 page that uses it' : `all ${n} pages that use it`;
}

/**
 * The pages a shared header or footer shows on, by name in site order: `text` names up to `max` of them and counts
 * the rest ("Home, About and 4 more"), and `all` names every one, for a tooltip. A draft is marked, since the
 * website leaves it out; a page without a title goes by its address.
 */
export function shellPageNames(
  state: ProjectState,
  part: string,
  max = 5,
  nodeId?: string
): { text: string; all: string; listed: string[] } {
  const names = isShellPart(part)
    ? pagesShowing(state, part, nodeId).map((p) => `${p.title?.trim() || p.route}${isDraftPage(state, p) ? ' (draft)' : ''}`)
    : [];
  const listed = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} more`] : names;
  return { text: inWords(listed), all: inWords(names), listed };
}

export { ownerLabel };

export interface Crumb {
  /** The short name shown. */
  label: string;
  /** The name with its excerpt unshortened, for the breadcrumb to shorten to the width it has (LayerLabel's `long`). */
  long?: string;
  /** The whole description, for the tooltip and the accessible name. */
  full: string;
  /** What selecting the crumb selects; null for the page (or component) the path starts at. */
  ref: ElementRef | null;
  /** A placed component: one from the theme, or one made in this project. */
  component?: 'theme' | 'custom';
  /** A slot of a placement, on the way down to what it holds (#6066): choosing it picks the slot for Insert, as its row
   *  in Layers does, rather than selecting anything. */
  target?: { owner: OwnerRef; parentId: string; slot: string };
}

/**
 * The slot of a placement that the next layer down sits in, named as a crumb, when the placement lists more than one
 * (shown, or holding something): which side of a Split layout, say. A placement with one slot needs no words for it,
 * as its content's rows in Layers have none.
 */
function slotCrumb(state: ProjectState, tree: NodeTree, owner: OwnerRef, placementId: string, childId: string): Crumb | null {
  const n = own(tree.nodes, placementId);
  if (n?.kind !== 'instance') return null;
  const at = findParent(tree, childId);
  if (at?.parentId !== placementId || at.slot === undefined) return null;
  const def = own(state.components, n.definitionId);
  const placed =
    def?.kind === 'managed' && def.tree ? new Set(Object.values(def.tree.nodes).flatMap((x) => (x.kind === 'slot' ? [x.slot] : []))) : null;
  const listed = Object.keys(def?.slots ?? {}).filter((k) => !placed || placed.has(k) || (n.slots?.[k]?.length ?? 0) > 0);
  if (listed.length < 2) return null;
  return slotTargetCrumb(state, owner, placementId, at.slot);
}

/** A slot as a crumb: its name, and what it is a place for content in. */
function slotTargetCrumb(state: ProjectState, owner: OwnerRef, placementId: string, slot: string): Crumb {
  const placement: ElementRef = { owner, instancePath: [], nodeId: placementId };
  const p = placedSlot(state, { ...placement, slot });
  const label = p?.label ?? slot;
  const tree = treeFor(state, owner);
  const node = tree ? own(tree.nodes, placementId) : undefined;
  const name = node && tree ? layerLabel(state, tree, node, undefined).label : 'Component';
  return {
    label,
    full: `${label}, a place for content in ${name}`,
    ref: { ...placement, slot },
    target: { owner, parentId: placementId, slot }
  };
}

/**
 * The path to a slot picked in Layers as where Insert puts the next thing (#6066): the page, the layers holding the
 * placement, the placement, then the slot itself, so the destination is named outside Layers too.
 */
export function slotTargetPath(state: ProjectState, t: { owner: OwnerRef; parentId: string; slot: string }): Crumb[] {
  const placement: ElementRef = { owner: t.owner, instancePath: [], nodeId: t.parentId };
  const out = breadcrumb(state, placement);
  out.push(slotTargetCrumb(state, t.owner, t.parentId, t.slot));
  return out;
}

/** The nodes above `nodeId` in a tree, outermost first (the tree's roots included, `nodeId` not), each with how
 *  many repeats it sits outside of on the way down to `nodeId` (a repeat counts itself). */
function ancestorsIn(tree: NodeTree, nodeId: string): Array<{ id: string; outside: number }> {
  const out: Array<{ id: string; outside: number }> = [];
  const seen = new Set([nodeId]);
  let outside = 0;
  for (let p = findParent(tree, nodeId); p?.parentId && !seen.has(p.parentId); p = findParent(tree, p.parentId)) {
    seen.add(p.parentId);
    if (tree.nodes[p.parentId]?.kind === 'repeat') outside++;
    out.push({ id: p.parentId, outside });
  }
  return out.reverse();
}

/** The repeated items a layer above the selection is inside: the selection's own, less the repeats it is outside. */
function itemsFor(itemPath: string[] | undefined, outside: number): Pick<ElementRef, 'itemPath'> {
  const kept = itemPath?.slice(0, Math.max(0, itemPath.length - outside));
  return kept?.length ? { itemPath: kept } : {};
}

/**
 * Breadcrumb from the page (or the component being edited) to the selection: every selectable layer it sits
 * in, outermost first. That is each container and component above it in the page's own tree, then for a
 * selection inside a placed component, the component and the parts of it that hold the selection.
 */
export function breadcrumb(state: ProjectState, ref: ElementRef): Crumb[] {
  const out: Crumb[] = [];
  const ownerName = ownerLabel(state, ref.owner);
  out.push({ label: ownerName, full: ownerName, ref: null });
  const crumb = (r: ElementRef): Crumb => {
    const res = resolveRef(state, r);
    // A part is named by its component; anything else as Layers names it (in the component being edited
    // everywhere, within that component: the settings its text shows, say).
    const part = res.def && r.partId ? (res.def.parts[r.partId]?.label ?? 'Part') : undefined;
    const l: { label: string; full: string; long?: string } = part
      ? { label: part, full: `${part}, part of ${res.def!.name}` }
      : res.node
        ? layerLabel(state, res.tree!, res.node, res.def ?? (r.owner.kind === 'component' ? own(state.components, r.owner.id) : undefined))
        : { label: 'Element', full: 'Element' };
    // A placed component (also one that is a part of another) is marked as one.
    const def = res.node?.kind === 'instance' ? own(state.components, res.node.definitionId) : undefined;
    const long = l.long ? { long: l.long } : {};
    if (!def) return { label: l.label, ...long, full: l.full, ref: r };
    const custom = def.owner === 'project';
    return {
      label: l.label,
      ...long,
      full: `${l.full}, ${custom ? 'component made in this project' : 'component'}`,
      ref: r,
      component: custom ? 'custom' : 'theme'
    };
  };
  const ownerTree = treeFor(state, ref.owner);
  const anchor = ref.instancePath[0] ?? ref.nodeId;
  // While a component is edited everywhere, its first crumb is the component's overview and the next its root. A
  // placement with several slots is followed by the one the path goes down through (#6066).
  if (ownerTree) {
    const above = ancestorsIn(ownerTree, anchor);
    for (const [i, a] of above.entries()) {
      out.push(
        crumb({ owner: ref.owner, instancePath: [], nodeId: a.id, ...(ref.instancePath.length ? {} : itemsFor(ref.itemPath, a.outside)) })
      );
      const side = slotCrumb(state, ownerTree, ref.owner, a.id, above[i + 1]?.id ?? anchor);
      if (side) out.push(side);
    }
  }
  for (let i = 0; i < ref.instancePath.length; i++) {
    // A component placed inside another is reachable as that one's part, and only when it is one.
    const boundary: ElementRef = { owner: ref.owner, instancePath: ref.instancePath.slice(0, i), nodeId: ref.instancePath[i] };
    const outerPart = i > 0 ? partIdFor(resolveRef(state, boundary).def, boundary.nodeId) : undefined;
    if (outerPart) boundary.partId = outerPart;
    if (selectable(state, boundary)) out.push(crumb(boundary));
    // Inside the component: the parts that hold the next component or the selection (other nodes there are
    // not selectable on their own; the component's root is the placement itself).
    const res = resolveRef(state, { owner: ref.owner, instancePath: ref.instancePath.slice(0, i + 1), nodeId: ref.nodeId });
    const inner = res.def?.tree;
    if (!res.def || !inner) continue;
    const next = ref.instancePath[i + 1] ?? ref.nodeId;
    const last = i === ref.instancePath.length - 1;
    for (const a of ancestorsIn(inner, next)) {
      const partId = partIdFor(res.def, a.id);
      if (!partId || a.id === inner.rootIds[0]) continue;
      out.push(
        crumb({
          owner: ref.owner,
          instancePath: ref.instancePath.slice(0, i + 1),
          nodeId: a.id,
          partId,
          ...(last ? itemsFor(ref.itemPath, a.outside) : {})
        })
      );
    }
  }
  // A slot of a placement: the placement, then the slot in it.
  const slot = placedSlot(state, ref);
  if (slot) {
    out.push(crumb(withoutSlot(ref)));
    out.push({ label: slot.label, full: `${slot.label}, a place for content in ${out[out.length - 1].label}`, ref });
    return out;
  }
  out.push(crumb(ref));
  return out;
}

export function textPreview(v: unknown): string {
  if (Array.isArray(v)) return v.join(' ');
  if (typeof v === 'string') return v;
  return '';
}

/** How many pages show the shared header or the shared footer: each page chooses them separately. */
export function pagesUsingShell(state: ProjectState, part: string): number {
  return isShellPart(part) ? pagesShowing(state, part).length : 0;
}

export function assetUrl(devUrl: string | null, file: string): string | null {
  if (!devUrl) return null;
  return `${devUrl}/${file.replace(/^static\//, '')}`;
}

/*
 * Editing a component everywhere ("definition mode"). The selection then names the component's own nodes
 * ({ owner: component, instancePath: [], nodeId }), the same references Layers and the definition inspector
 * use and the ones edits apply to. The canvas shows them through one placement of the component on the page.
 */

/** Whether a reference is one of the edited component's own nodes. */
export function inDefinition(ref: ElementRef | null | undefined, definitionId: string): boolean {
  return !!ref && ref.owner.kind === 'component' && ref.owner.id === definitionId;
}

/**
 * What the Inspector shows for a selection while a component is edited everywhere: one of the design's own nodes, a
 * part of a component placed in the design (its row under that component in Layers), or the overview (nothing
 * selected, or something outside the design).
 */
export function definitionView(
  state: ProjectState,
  definitionId: string,
  ref: ElementRef | null
):
  | { kind: 'node'; node: GraphNode }
  | { kind: 'nested-part'; def: ComponentDefinition; instance: InstanceNode; node: GraphNode }
  | { kind: 'overview' } {
  if (!ref || !inDefinition(ref, definitionId)) return { kind: 'overview' };
  const r = resolveRef(state, ref);
  if (!r.node) return { kind: 'overview' };
  if (!ref.instancePath.length) return { kind: 'node', node: r.node };
  // One level in, through a managed component: deeper parts belong to that component's own design.
  if (ref.instancePath.length === 1 && r.instance && r.def?.kind === 'managed')
    return { kind: 'nested-part', def: r.def, instance: r.instance, node: r.node };
  return { kind: 'overview' };
}

/** The component's own reference for a reference made through one of its placements (and that placement);
 *  null when the reference is not inside a placement of the component. */
export function toDefinitionRef(
  state: ProjectState,
  definitionId: string,
  ref: ElementRef
): { ref: ElementRef; placement: ElementRef } | null {
  if (inDefinition(ref, definitionId)) return null;
  const isPlacement = (instancePath: string[], nodeId: string) => {
    const n = resolveRef(state, { owner: ref.owner, instancePath, nodeId }).node;
    return n?.kind === 'instance' && n.definitionId === definitionId;
  };
  const owner = { kind: 'component' as const, id: definitionId };
  const root = state.components[definitionId]?.tree?.rootIds[0];
  // The placement itself stands for the whole component.
  if (root && isPlacement(ref.instancePath, ref.nodeId))
    return {
      ref: { owner, instancePath: [], nodeId: root },
      placement: { owner: ref.owner, instancePath: ref.instancePath, nodeId: ref.nodeId }
    };
  for (let k = ref.instancePath.length - 1; k >= 0; k--) {
    if (!isPlacement(ref.instancePath.slice(0, k), ref.instancePath[k])) continue;
    // A component placed inside the edited one is one of its nodes too: it is picked whole.
    const nested = ref.instancePath[k + 1];
    let inner: ElementRef = nested ? { owner, instancePath: [], nodeId: nested } : { owner, instancePath: [], nodeId: ref.nodeId };
    if (!nested && ref.itemPath?.length) inner.itemPath = ref.itemPath;
    // Picked on its own root, a component inside the design keeps the items of the design it is repeated in.
    const b = nested ? boundaryOf(state, ref) : undefined;
    if (b?.itemPath?.length && b.instancePath.length === k + 1 && b.nodeId === nested) inner.itemPath = b.itemPath;
    const partId = partIdFor(state.components[definitionId], inner.nodeId);
    if (partId) inner = { ...inner, partId };
    return { ref: inner, placement: { owner: ref.owner, instancePath: ref.instancePath.slice(0, k), nodeId: ref.instancePath[k] } };
  }
  return null;
}

/** What a click on the canvas picks while editing a component everywhere: the innermost of the component's
 *  own nodes under the pointer (every node of the design can be picked), or null outside the component. */
export function definitionPick(
  state: ProjectState,
  definitionId: string,
  chain: BridgeDesc[]
): { ref: ElementRef; placement: ElementRef } | null {
  // A placement's slot is filled on its page, not in the design edited everywhere.
  chain = chain.filter((d) => d.slot === undefined);
  for (const [i, d] of chain.entries()) {
    const r = refFromDesc(state, d);
    const hit = r && toDefinitionRef(state, definitionId, r);
    if (!hit) continue;
    // A component inside the design, picked by something inside it: its own root, further out, says which item of
    // the design's lists it is in.
    if (!hit.ref.itemPath?.length && resolveRef(state, hit.ref).node?.kind === 'instance')
      for (const outer of chain.slice(i + 1)) {
        const o = refFromDesc(state, outer);
        const at = o && toDefinitionRef(state, definitionId, o);
        if (!at || at.ref.nodeId !== hit.ref.nodeId || refKey(at.placement) !== refKey(hit.placement)) break;
        if (at.ref.itemPath?.length) return { ...hit, ref: { ...hit.ref, itemPath: at.ref.itemPath } };
      }
    return hit;
  }
  return null;
}

/*
 * Component Studio: the component edited everywhere shown on its own, in the editor's isolated preview (see
 * @shared/component-preview), placed nowhere. Its design renders there inside the preview's one instance, so the
 * design's own nodes carry the context "preview:<id>|preview" where a placement's carry "<owner>|<placement>". The
 * selection still names the design's own nodes; only what the frame is told and what it reports are translated.
 */

/** The context the studio's preview renders a component's design in. */
export const studioCtx = (definitionId: string) => `${previewCtx(definitionId)}|${PREVIEW_NODE_ID}`;

/** A context that begins with `head` (as a whole segment), with it swapped for `to`; null for any other context. */
function swapHead(ctx: string, head: string, to: string): string | null {
  return ctx === head || ctx.startsWith(`${head}|`) ? to + ctx.slice(head.length) : null;
}

/** The descriptor the studio's preview finds one of the edited component's references by; null for anything else. */
export function studioDescOf(state: ProjectState, definitionId: string, ref: ElementRef | null | undefined): BridgeDesc | null {
  if (!ref || !inDefinition(ref, definitionId)) return null;
  const d = descOf(state, ref);
  const ctx = swapHead(d.ctx, `component:${definitionId}`, studioCtx(definitionId));
  return ctx === null ? null : { ...d, ctx };
}

/** The context the design around one of the edited component's references renders in, in the studio's preview (see designCtx). */
export function studioDesignCtx(state: ProjectState, definitionId: string, ref: ElementRef): string | null {
  return inDefinition(ref, definitionId) ? swapHead(designCtx(state, ref), `component:${definitionId}`, studioCtx(definitionId)) : null;
}

/**
 * One of the edited component's references as the studio's preview can show it: an item of a list is kept only when
 * it is one of the design's own starting items, the only ones every preview shows under the same ID (sample content
 * adds its own, and a placement's items are that placement's). An item of a list inside another list's item is let
 * go too, since the outer item may be one only a sample has: the node is then outlined in every item.
 */
export function studioRef(state: ProjectState, definitionId: string, ref: ElementRef): ElementRef {
  const itemId = ref.itemPath?.length === 1 ? ref.itemPath[0] : undefined;
  if (!ref.itemPath?.length) return ref;
  const def = own(state.components, definitionId);
  const list = def ? listPropFor(def, ref.nodeId) : undefined;
  const schema = def && list ? own(def.properties, list) : undefined;
  const shown =
    itemId !== undefined &&
    schema?.type === 'list' &&
    !schema.feed &&
    (idsOf(schema.default) ?? []).includes(itemId) &&
    refExists(state, ref);
  if (shown) return ref;
  const out = { ...ref };
  delete out.itemPath;
  return out;
}

/** The edited component's own node a descriptor of the studio's preview names, exactly; null for anything else. */
export function studioRefFromDesc(state: ProjectState, definitionId: string, d: BridgeDesc): ElementRef | null {
  const ctx = swapHead(d.ctx, studioCtx(definitionId), `component:${definitionId}`);
  const r = ctx === null ? null : refFromDesc(state, { ...d, ctx });
  return r && resolveRef(state, r).node ? r : null;
}

/**
 * What a pick in the studio's preview selects, as definitionPick does on a page: the innermost of the component's own
 * nodes under the pointer, a component placed in the design picked whole, or null outside it (the code component's
 * own wrapper among it: a code component has no nodes to pick). An item of a list is kept only when it is one of the
 * design's own (see studioRef), so a pick never names an item the next preview may not show.
 */
export function studioPick(state: ProjectState, definitionId: string, chain: BridgeDesc[]): ElementRef | null {
  const def = own(state.components, definitionId);
  if (!def?.tree) return null;
  chain = chain.filter((d) => d.slot === undefined);
  const owner: OwnerRef = { kind: 'component', id: definitionId };
  const inDesign = (d: BridgeDesc) => studioRefFromDesc(state, definitionId, d);
  for (const [i, d] of chain.entries()) {
    const r = inDesign(d);
    if (!r) continue;
    const nested = r.instancePath[0];
    let hit: ElementRef = { owner, instancePath: [], nodeId: nested ?? r.nodeId };
    if (!nested && r.itemPath?.length) hit.itemPath = r.itemPath;
    if (nested) {
      // Picked on its own root, a component inside the design keeps the items of the design it is repeated in; picked
      // by something inside it, its root further out says which.
      const b = boundaryOf(state, r);
      if (b.itemPath?.length && !b.instancePath.length && b.nodeId === nested) hit.itemPath = b.itemPath;
      else
        for (const outer of chain.slice(i + 1)) {
          const o = inDesign(outer);
          const ob = o && boundaryOf(state, o);
          if (!ob || (ob.instancePath.length ? ob.instancePath[0] : ob.nodeId) !== nested) break;
          if (!ob.instancePath.length && ob.itemPath?.length) {
            hit.itemPath = ob.itemPath;
            break;
          }
        }
    }
    const partId = partIdFor(def, hit.nodeId);
    if (partId) hit = { ...hit, partId };
    return studioRef(state, definitionId, hit);
  }
  return null;
}

/**
 * Whether editing a component everywhere has to show it in Component Studio: the page on screen no longer places it
 * (its last placement there removed or undone), so the canvas would show the page without it. Only a component of
 * the project's own: a theme's original is never edited.
 */
export function needsStudio(state: ProjectState, definitionMode: DefinitionMode, pageId: string | null): boolean {
  if (!definitionMode || definitionMode.studio) return false;
  const def = own(state.components, definitionMode.definitionId);
  return def?.owner === 'project' && !(pageId && placementsOn(state, def.id, pageId).length);
}

/** The component's placements on a page (its own content, then the shared header and footer it shows). */
export function placementsOn(state: ProjectState, definitionId: string, pageId: string): ElementRef[] {
  const page = state.pages[pageId];
  if (!page) return [];
  const owners: OwnerRef[] = [{ kind: 'page', id: pageId }, ...partsShown(page).map((part) => ({ kind: 'shell' as const, id: part }))];
  const out: ElementRef[] = [];
  for (const owner of owners) {
    const tree = treeFor(state, owner);
    for (const n of Object.values(tree?.nodes ?? {}))
      if (n.kind === 'instance' && n.definitionId === definitionId) out.push({ owner, instancePath: [], nodeId: n.id });
  }
  return out;
}

/** The list property a repeated part's content comes from: the enclosing repeat's list, which tells apart two
 *  lists whose items have fields of the same name (a footer's Links and Contact). */
export function listPropFor(def: ComponentDefinition, nodeId: string): string | undefined {
  // A code component's part names the list it repeats over itself.
  if (def.kind === 'code') {
    const partId = Object.keys(def.parts).find((pid) => pid !== 'root' && def.parts[pid]?.nodeId === nodeId);
    return partId ? repeatedPartList(def, partId) : undefined;
  }
  const prop = enclosingRepeatProp(def, nodeId);
  return prop && own(def.properties, prop)?.type === 'list' ? prop : undefined;
}

/** Whether a reference's bound field is a page list card's empty field, showing its page's value instead. */
export function followsPageAt(state: ProjectState, ref: ElementRef, bound: unknown): boolean {
  if (!isBinding(bound) || !('$item' in bound)) return false;
  const r = resolveRef(state, ref);
  const list = r.def ? listPropFor(r.def, ref.nodeId) : undefined;
  const schema = list ? r.def!.properties[list] : undefined;
  if (schema?.type !== 'list' || !schema.pageTeaser) return false;
  const props = (r.instance?.props ?? {}) as Record<string, unknown>;
  const items = Object.hasOwn(props, list!) ? props[list!] : schema.default;
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  const item = Array.isArray(items)
    ? (items.find((it) => (it as { id?: unknown } | null)?.id === itemId) as Record<string, unknown> | undefined)
    : undefined;
  return !!item && followsPage(item[bound.$item]) && inheritedValue(state, schema, item, bound.$item) !== undefined;
}

/** Whether a reference's bound field belongs to a computed list (news, an article header): its words come from a
 *  page's settings and are never typed where they show. */
export function computedAt(state: ProjectState, ref: ElementRef, bound: unknown): boolean {
  if (!isBinding(bound) || !('$item' in bound)) return false;
  const r = resolveRef(state, ref);
  const list = r.def ? listPropFor(r.def, ref.nodeId) : undefined;
  const schema = list ? r.def!.properties[list] : undefined;
  return schema?.type === 'list' && !!schema.feed;
}

/** The value a reference's inline-editable field shows in `state`: a bound field shows its placement's value,
 *  or the property's default when the placement has none. A page list's card shows its page's title (and so on)
 *  while it has none of its own, so leaving that text as it was writes nothing. */
export function shownValue(state: ProjectState, ref: ElementRef, bound: unknown): unknown {
  if (!isBinding(bound)) return bound;
  const r = resolveRef(state, ref);
  const props = (r.instance?.props ?? {}) as Record<string, unknown>;
  if ('$prop' in bound)
    return propBindingValue(props[bound.$prop] ?? (r.def?.properties[bound.$prop] as { default?: unknown } | undefined)?.default, bound);
  // An entry's field shows the entry previewed, which the canvas shows; it is never typed where it shows.
  if (!('$item' in bound)) return undefined;
  const list = r.def ? listPropFor(r.def, ref.nodeId) : undefined;
  const schema = list ? r.def!.properties[list] : undefined;
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  // A computed list shows the row of the entry the card is.
  if (schema?.type === 'list' && schema.feed) {
    const row = placedFeedRows(state, schema, ref.owner, r.def!.properties, props, undefined, topPlacement(ref)).find(
      (x) => x.id === itemId
    );
    return row?.[bound.$item];
  }
  const items = list ? (Object.hasOwn(props, list) ? props[list] : schema?.default) : undefined;
  const item = Array.isArray(items) ? items.find((it) => (it as { id?: unknown } | null)?.id === itemId) : undefined;
  if (!item || typeof item !== 'object') return undefined;
  return (schema?.type === 'list' ? effectiveItem(state, schema, item as Record<string, unknown>) : (item as Record<string, unknown>))[
    bound.$item
  ];
}

/**
 * A field as the page shows it (`shownValue`), and for a repeated item stored without that field, the field's
 * default, as the site shows it. Undefined when it can't be told.
 */
export function shownOrDefault(state: ProjectState, ref: ElementRef, bound: unknown): unknown {
  const v = shownValue(state, ref, bound);
  if (v !== undefined || !isBinding(bound) || !('$item' in bound)) return v;
  const r = resolveRef(state, ref);
  const list = r.def ? listPropFor(r.def, ref.nodeId) : undefined;
  const schema = list ? r.def!.properties[list] : undefined;
  if (schema?.type !== 'list') return undefined;
  const props = (r.instance?.props ?? {}) as Record<string, unknown>;
  const items = Object.hasOwn(props, list!) ? props[list!] : schema.default;
  const itemId = ref.itemPath?.[ref.itemPath.length - 1];
  const item = Array.isArray(items)
    ? (items.find((it) => (it as { id?: unknown } | null)?.id === itemId) as Record<string, unknown> | undefined)
    : undefined;
  return item && !Object.hasOwn(item, bound.$item) ? (schema.fields[bound.$item] as { default?: unknown } | undefined)?.default : undefined;
}

/** A component's own reference as the page shows it, through one placement. */
export function throughPlacement(ref: ElementRef, placement: ElementRef): ElementRef {
  return { ...ref, owner: placement.owner, instancePath: [...placement.instancePath, placement.nodeId, ...ref.instancePath] };
}
