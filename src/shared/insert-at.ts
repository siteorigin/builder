/**
 * Where Insert puts something new, worked out on a project's state alone: a click on a tile, the Insert panel's line
 * saying where it goes, and a drop on the canvas all read it from here, so they agree on the place.
 */
import type {
  ComponentDefinition,
  ElementNode,
  ElementRef,
  GraphNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  SlotPrimitive
} from '@shared/types';
import { slotChildren } from '@shared/types';
import { childLists, findParent } from '@engine/tree';
import { restrictsKinds, shownOnceIn, shownOnceSlots, slotAccepts, slotDecl, slotFill, takesComponent } from '@engine/slots';
import { ownerLabel, refLabel, treeFor } from '@shared/model';
import type { InsertSpec, Primitive } from '@shared/insert-search';
import { catalogueRole, definitionRole, themeCatalogueComponent, themeCatalogueDependencies, type InsertRole } from '@engine/insert-role';
import { inlineHolder, insertsInline, placementInline } from '@engine/semantic-tags';
import { shownSlots, slotLabel, slotTargetHolds, type SlotTarget } from '@shared/slot-target';

import type { InsertAt } from './insert-ops';

export { CONTAINER_PRESETS, LAYOUT_STARTERS, insertOps, insertSelection, type InsertAt } from './insert-ops';

/** How a new thing is placed (as one of a page's sections, or as an element inside a layout), and how a component is. */
export { catalogueRole, definitionRole, type InsertRole };

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** The kind of element each basic element is, as a slot's contract names the kinds it takes. */
/** A slot placeholder is left out: what it brings depends on its own contract, which the insert itself checks. */
const PRIMITIVE_KINDS: Record<Exclude<Primitive, 'slot'>, SlotPrimitive> = {
  container: 'element',
  stack: 'element',
  row: 'element',
  grid: 'element',
  badge: 'element',
  figure: 'element',
  carousel: 'element',
  expandable: 'element',
  heading: 'text',
  paragraph: 'text',
  richtext: 'text',
  image: 'image',
  button: 'link',
  icon: 'icon',
  divider: 'divider'
};

/**
 * Why the slot `at` puts something into refuses `spec` by its contract alone, or null: a component it neither names nor
 * takes by category, an element of a kind it does not list, or anything once it holds as many as it can. Cheap enough
 * for a whole list of tiles; the insert itself checks the rest (what saving needs).
 */
export function slotRefusal(state: ProjectState, at: InsertAt | null, spec: InsertSpec): string | null {
  const tree = at ? treeFor(state, at.owner) : undefined;
  const parent = at?.parentId ? own(tree?.nodes, at.parentId) : undefined;
  if (!tree || parent?.kind !== 'instance') return null;
  const slot = at!.slot ?? slotFor(state, parent.definitionId);
  const decl = slot === undefined ? undefined : slotDecl(state, parent, slot);
  if (!decl) return null;
  const where = `The “${decl.label}” slot of “${own(state.components, parent.definitionId)?.name ?? 'this component'}”`;
  if (decl.max !== undefined) {
    const design = at!.owner.kind === 'component' ? own(state.components, at!.owner.id) : undefined;
    if (slotFill(state, tree, slotChildren(parent, slot!), decl, design).count >= decl.max)
      return decl.max === 0 ? `${where} takes no content.` : `${where} holds at most ${decl.max === 1 ? 'one item' : `${decl.max} items`}.`;
  }
  if (!restrictsKinds(decl)) return null;
  const takes = `${where} takes ${slotAccepts(decl, state)}.`;
  if (spec.primitive === 'slot') return null;
  if (spec.primitive) return (decl.primitives ?? []).includes(PRIMITIVE_KINDS[spec.primitive]) ? null : takes;
  // A theme component goes in as the site's theme has it (installing it, or using the copy installed from it).
  const themed = !spec.definitionId && spec.componentId ? themeCatalogueComponent(state, spec.componentId, spec.packId) : undefined;
  const def: ComponentDefinition | undefined = spec.definitionId
    ? own(state.components, spec.definitionId)
    : themed
      ? (own(state.components, themed.id) ?? themed)
      : undefined;
  return def && !takesComponent(decl, def) ? takes : null;
}

/** Whether the slot `at` puts something into refuses `spec` by its contract alone (see slotRefusal). */
export const slotRefuses = (state: ProjectState, at: InsertAt | null, spec: InsertSpec): boolean => slotRefusal(state, at, spec) !== null;

/** The slot an element put inside a component goes in: the first one its design shows (a declared slot can be left out
 *  of the design, and what is put in it is then never seen), else the first declared. None when it has no slots. */
export function slotFor(state: ProjectState, definitionId: string): string | undefined {
  const def = own(state.components, definitionId);
  const names = Object.keys(def?.slots ?? {});
  const nodes = Object.values(def?.tree?.nodes ?? {});
  return names.find((name) => nodes.some((n) => n.kind === 'slot' && n.slot === name)) ?? names[0];
}

/**
 * How `spec` is placed: a basic element as an element, a theme component as the theme ships it (a section, or a block
 * that goes inside a layout), a project component as it was made.
 */
export function insertRole(state: ProjectState, spec: InsertSpec): InsertRole {
  if (spec.primitive) return 'element';
  if (spec.definitionId) return definitionRole(state, spec.definitionId);
  if (spec.componentId) return catalogueRole(state, spec.componentId, spec.packId);
  return 'section';
}

/**
 * What Insert reads a selection as. A part of a placed component, or anything inside its design, counts as the
 * placement, so what is inserted goes into its slot or beside it, as with the placement itself selected: a card
 * inserted with a Section's Container picked in Layers goes into that Section, not the page's last one.
 */
export const placementOf = (ref: ElementRef | null): ElementRef | null =>
  ref?.instancePath.length ? { owner: ref.owner, instancePath: [], nodeId: ref.instancePath[0] } : ref;

/**
 * The slot of a placement that a part picked inside it holds (a Section's Container holds its Content), so what is
 * inserted goes there rather than into the placement's first slot. Only a slot the part shows once, through its own
 * elements, counts: not one inside a repeat (shown once per item, or never) or handed to a component placed in it
 * (which may not show it). Of several, the first the component declares, as for the placement itself (slotFor). None
 * for the placement's own root, for a part that holds no slot, or for anything inside a component placed in its
 * design, whose slots the page does not fill.
 */
export function heldSlot(state: ProjectState, ref: ElementRef | null): string | undefined {
  return heldSlots(state, ref)[0];
}

/** Every slot of its placement that a part holds, as heldSlot counts them, in the order the component declares them. */
export function heldSlots(state: ProjectState, ref: ElementRef | null): string[] {
  if (ref?.instancePath.length !== 1) return [];
  const inst = own(treeFor(state, ref.owner)?.nodes, ref.instancePath[0]);
  const def = inst?.kind === 'instance' ? own(state.components, inst.definitionId) : undefined;
  const tree = def?.tree;
  if (!def || !tree || ref.nodeId === tree.rootIds[0]) return [];
  const held = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    const n = own(tree.nodes, id);
    if (!n || seen.has(id)) return;
    seen.add(id);
    if (n.kind === 'slot') held.add(n.slot);
    else if (n.kind === 'element') n.children.forEach(walk);
  };
  walk(ref.nodeId);
  return Object.keys(def.slots ?? {}).filter((name) => held.has(name));
}

/**
 * Inside a figure whose caption ends it, new content goes before the caption, which must stay its first or last child.
 * Anywhere else, at the end (no index).
 */
function beforeCaption(tree: NodeTree, node: ElementNode): { index?: number } {
  const index = captionSafe(tree, node.id, node.children.length);
  return index === node.children.length ? {} : { index };
}

/** A place among `parentId`'s children, moved before a figure's trailing caption when it would follow it. */
function captionSafe(tree: NodeTree, parentId: string | null | undefined, index: number): number {
  const parent = parentId ? own(tree.nodes, parentId) : undefined;
  if (parent?.kind !== 'element' || parent.tag !== 'figure' || !parent.children.length) return index;
  const end = parent.children.length;
  const last = own(tree.nodes, parent.children[end - 1]);
  return last?.kind === 'text' && last.tag === 'figcaption' && index >= end ? end - 1 : index;
}

/**
 * Where something placed as `role` goes in `owner`, relative to `sel` (a node of the owner's own tree, see
 * structuralTarget). An element goes inside a selected container, repeat or placed component's slot, else just after the
 * selection, in its own list; with nothing selected on a page it goes into the last section that holds content. A
 * section goes after the top-level section that holds the selection. `definitionId`: the component being inserted,
 * whose own selected placement asks for another beside it (a second card), never one inside it. `held`: the slot of
 * the selected placement that the selection picked (see heldSlot), in place of its first. A slot picked on the canvas
 * (ElementRef.slot) is where anything goes, as one picked in Layers is (see insertAt): a section too (#6417), and
 * nowhere when its placement no longer shows it, or it is in the shared header or footer, which Insert doesn't add to.
 */
export function placeFor(
  state: ProjectState,
  owner: OwnerRef,
  role: InsertRole,
  sel: ElementRef | null,
  definitionId?: string,
  held?: string
): InsertAt | null {
  const tree = treeFor(state, owner);
  if (!tree) return null;
  if (sel?.slot !== undefined) return slotPlace(state, owner, { owner: sel.owner, parentId: sel.nodeId, slot: sel.slot });
  if (sel && sel.owner.kind === owner.kind && sel.owner.id === owner.id) {
    const node = own(tree.nodes, sel.nodeId);
    const same = node?.kind === 'instance' && !!definitionId && node.definitionId === definitionId;
    if (role === 'element' && node && !same) {
      if (node.kind === 'element') return { owner, parentId: node.id, ...beforeCaption(tree, node) };
      // A repeat: into the loop, at the end of what each item shows.
      if (node.kind === 'repeat') return { owner, parentId: node.id };
      // A design's slot outlet: into its fallback, shown while a placement leaves the slot empty.
      if (node.kind === 'slot' && owner.kind === 'component') return { owner, parentId: node.id };
      const slot = node.kind === 'instance' ? (held ?? slotFor(state, node.definitionId)) : undefined;
      if (slot) return { owner, parentId: node.id, slot };
    }
    const info = findParent(tree, sel.nodeId);
    if (info) {
      if (role === 'section' && info.parentId) {
        // After the top-level section holding the selection.
        let top = sel.nodeId;
        const seen = new Set<string>();
        for (let p = findParent(tree, top); p?.parentId && !seen.has(p.parentId); p = findParent(tree, top)) {
          seen.add(p.parentId);
          top = p.parentId;
        }
        return { owner, parentId: null, index: tree.rootIds.indexOf(top) + 1 };
      }
      // Just after the selection; after a figure's caption, before it instead.
      return { owner, parentId: info.parentId, slot: info.slot, index: captionSafe(tree, info.parentId, info.index + 1) };
    }
  }
  if (role === 'element' && owner.kind === 'page') {
    // Loose elements go inside the last section that holds content, when there is one.
    const last = [...tree.rootIds]
      .reverse()
      .map((id) => own(tree.nodes, id))
      .find((n) => n?.kind === 'instance' && slotFor(state, n.definitionId));
    if (last?.kind === 'instance') return { owner, parentId: last.id, slot: slotFor(state, last.definitionId) };
  }
  return { owner, parentId: null };
}

/** The basic elements that sit in a line of text: text (inserted there as inline text), a button, an icon, a badge. */
const INLINE_PRIMITIVES: ReadonlySet<Primitive> = new Set<Primitive>(['heading', 'paragraph', 'button', 'icon', 'badge']);

/**
 * Whether what `spec` inserts renders only inline content, so a paragraph or span container can hold it: an inline
 * basic element, or a component whose design is all inline (see placementInline). A list, a layout, and anything not
 * known to be inline is a block.
 */
export function specInline(state: ProjectState, spec: InsertSpec): boolean {
  if (spec.loop !== undefined || spec.rows !== undefined) return false;
  if (spec.primitive) return INLINE_PRIMITIVES.has(spec.primitive);
  if (spec.definitionId) {
    const def = own(state.components, spec.definitionId);
    return !!def && placementInline(state, def);
  }
  // A theme component as the site's theme has it (the copy installed from it, else the theme's own, read with what
  // installing it brings along), as slotRefusal reads it.
  const themed = spec.componentId ? themeCatalogueComponent(state, spec.componentId, spec.packId) : undefined;
  if (!themed) return false;
  const installed = own(state.components, themed.id);
  return installed
    ? placementInline(state, installed)
    : placementInline(state, themed, themeCatalogueDependencies(state, spec.componentId!, spec.packId));
}

/**
 * Where `spec` goes for `at`. A list (a collection's, or an entry's rows) never goes inside another, so one put into a
 * selected repeat, or anywhere inside one, goes just after that repeat, in its own list, instead. A block never goes inside a paragraph or span
 * container, which holds only inline content (a selected Badge), so one goes just after the outermost such container
 * around the place instead, beside it. Never out of a design's one root, nor out of a placed component's slot: what
 * is still refused there is said by placeRefusal. Anything else, and anywhere else, at itself.
 */
export function specPlace(state: ProjectState, at: InsertAt | null, spec: InsertSpec): InsertAt | null {
  const list = spec.loop !== undefined || spec.rows !== undefined;
  let inline: boolean | undefined;
  const seen = new Set<string>();
  for (let place = list ? beyondEntryList(state, at) : at; ;) {
    const tree = place?.parentId ? treeFor(state, place.owner) : undefined;
    const parent = place?.parentId && tree ? own(tree.nodes, place.parentId) : undefined;
    if (!place || !tree || !parent || seen.has(parent.id)) return place;
    seen.add(parent.id);
    const out =
      (list && (parent.kind === 'repeat' || inRepeat(tree, parent.id))) ||
      (parent.kind === 'element' && insertsInline(state, place.owner, parent.id) && !(inline ??= specInline(state, spec)));
    const info = out ? findParent(tree, parent.id) : null;
    // A component has one top-level element: nothing goes beside its root.
    if (!info || (info.parentId === null && place.owner.kind === 'component')) return place;
    place = { owner: place.owner, parentId: info.parentId, slot: info.slot, index: captionSafe(tree, info.parentId, info.index + 1) };
  }
}

/**
 * `at`, or just after the block an entry's list was inserted as when `at` is anywhere in one: the outermost element
 * around `at` that is shown only while one of the entry's lists has rows (`when` on that list's field) and holds that
 * list's repeat (Insert's band, reading column, heading and list). A list put there would be hidden whenever the
 * first one is empty, or sit inside its `ul`, so a second list inserted with any part of the first selected (its row
 * after an insert, its heading, the whole block) goes beside it instead.
 */
function beyondEntryList(state: ProjectState, at: InsertAt | null): InsertAt | null {
  const tree = at?.parentId ? treeFor(state, at.owner) : undefined;
  if (!at?.parentId || !tree) return at;
  const seen = new Set<string>();
  let block: string | undefined;
  for (let id: string | null = at.parentId; id && !seen.has(id); id = findParent(tree, id)?.parentId ?? null) {
    seen.add(id);
    const node = own(tree.nodes, id);
    if (!node) break;
    const field = (node.when as { $entry?: unknown } | undefined)?.$entry;
    if (typeof field === 'string' && holdsEntryList(tree, id, field)) block = id;
  }
  const info = block ? findParent(tree, block) : null;
  if (!info || (info.parentId === null && at.owner.kind === 'component')) return at;
  return { owner: at.owner, parentId: info.parentId, slot: info.slot, index: captionSafe(tree, info.parentId, info.index + 1) };
}

/** Whether `id` holds, however deep, a repeat over the entry's list `field`. */
function holdsEntryList(tree: NodeTree, id: string, field: string): boolean {
  const seen = new Set<string>();
  const walk = (nodeId: string): boolean => {
    if (seen.has(nodeId)) return false;
    seen.add(nodeId);
    const node = own(tree.nodes, nodeId);
    if (!node) return false;
    if (node.kind === 'repeat' && (node.list as { $entry?: unknown }).$entry === field) return true;
    return childLists(node).some(({ ids }) => ids.some(walk));
  };
  return walk(id);
}

/** Whether a repeat holds `id`, however deep, in its own tree: a list inside it would be one list inside another. */
function inRepeat(tree: NodeTree, id: string): boolean {
  const seen = new Set<string>();
  for (let p = findParent(tree, id); p?.parentId && !seen.has(p.parentId); p = findParent(tree, p.parentId)) {
    if (own(tree.nodes, p.parentId)?.kind === 'repeat') return true;
    seen.add(p.parentId);
  }
  return false;
}

/**
 * Why `at` refuses `spec` because it holds only inline content and `spec` is a block (see specPlace), or null: a design
 * whose root is a span container, or a placed component's slot that its design shows inside one.
 */
export function inlineRefusal(state: ProjectState, at: InsertAt | null, spec: InsertSpec): string | null {
  const tree = at?.parentId ? treeFor(state, at.owner) : undefined;
  const parent = at?.parentId ? own(tree?.nodes, at.parentId) : undefined;
  // A basic element is known inline or not without reading where the place renders, which every tile asks.
  if (!at || !parent || spec.primitive === 'slot' || (spec.primitive && INLINE_PRIMITIVES.has(spec.primitive))) return null;
  const slot = parent.kind === 'instance' ? (at.slot ?? slotFor(state, parent.definitionId)) : undefined;
  const holder = inlineHolder(state, at.owner, parent.id, slot);
  if (!holder || specInline(state, spec)) return null;
  return `It would be inside a ${holder === 'p' ? 'paragraph' : 'span'} container, which holds only inline text, buttons, links and icons.`;
}

/** Why `at` refuses `spec` by what it takes alone: its slot's contract (slotRefusal), or only inline content (inlineRefusal). */
export const placeRefusal = (state: ProjectState, at: InsertAt | null, spec: InsertSpec): string | null =>
  slotRefusal(state, at, spec) ?? inlineRefusal(state, at, spec);

/**
 * A component has one top-level element, the component itself: what would go beside it goes at the end of it, and
 * nothing can be inserted into one that holds nothing (a paragraph). A design from an older version without its one
 * root keeps the top level, where an element can be inserted to hold the others.
 */
export function insideComponent(state: ProjectState, at: InsertAt | null): InsertAt | null {
  if (!at || at.owner.kind !== 'component' || at.parentId) return at;
  const tree = treeFor(state, at.owner);
  if (tree?.rootIds.length !== 1) return at;
  const node = own(tree.nodes, tree.rootIds[0]);
  if (node?.kind === 'element') return { owner: at.owner, parentId: node.id, ...beforeCaption(tree, node) };
  const slot = node?.kind === 'instance' ? slotFor(state, node.definitionId) : undefined;
  if (slot) return { owner: at.owner, parentId: node!.id, slot };
  return node?.kind === 'repeat' || node?.kind === 'slot' ? at : null;
}

/**
 * Where a slot's placeholder goes in the design of `definitionId`: inside what `sel` picks of that design, else inside
 * the design's root. A container takes it among its children; a component placed in the design takes it in the first
 * slot it shows once, which passes the new slot's content on to it. Only somewhere that shows once wherever the design
 * shows: never in a repeat (once per item, or not at all), nor in a placed component's slot it does not show once,
 * nor in a paragraph or span container, which holds only inline content. Null when neither the pick nor the root is
 * such a place.
 */
export function slotInsertAt(state: ProjectState, definitionId: string, sel: ElementRef | null): InsertAt | null {
  const def = own(state.components, definitionId);
  const tree = def?.kind === 'managed' ? def.tree : undefined;
  if (!def || !tree) return null;
  const owner: OwnerRef = { kind: 'component', id: def.id };
  const holder = (node: GraphNode | undefined): InsertAt | null => {
    if (!node || !shownOnceIn(state, tree, node.id)) return null;
    if (node.kind === 'element')
      return insertsInline(state, owner, node.id) ? null : { owner, parentId: node.id, ...beforeCaption(tree, node) };
    if (node.kind !== 'instance') return null;
    // A new slot takes anything, any number: only a slot of the placed component that does too can pass it on.
    const inner = own(state.components, node.definitionId)?.slots ?? {};
    const slot = shownOnceSlots(state, node.definitionId).find((name) => {
      const d = own(inner, name);
      return (
        !!d &&
        d.categories === undefined &&
        d.primitives === undefined &&
        d.max === undefined &&
        !insertsInline(state, owner, node.id, name)
      );
    });
    return slot ? { owner, parentId: node.id, slot } : null;
  };
  const picked =
    sel && sel.owner.kind === 'component' && sel.owner.id === def.id && !sel.instancePath.length ? own(tree.nodes, sel.nodeId) : undefined;
  return holder(picked) ?? (tree.rootIds.length === 1 ? holder(own(tree.nodes, tree.rootIds[0])) : null);
}

/**
 * Where something placed as `role` goes in `owner`, for the selection as the editor holds it: a part of a placed
 * component counts as the placement (placementOf), and one that holds a slot of it picks that slot (heldSlot). A slot
 * picked as the target (`target`, see lib/slot-target) is where anything goes, at its end, whatever it is: the slot's
 * contract says what it takes. One that has gone, or is in another tree, is nowhere: what was clicked for it never goes
 * somewhere else.
 */
export const insertAt = (
  state: ProjectState,
  owner: OwnerRef,
  role: InsertRole,
  from: ElementRef | null,
  definitionId?: string,
  target?: SlotTarget | null
): InsertAt | null =>
  target
    ? slotPlace(state, owner, target)
    : insideComponent(state, placeFor(state, owner, role, placementOf(from), definitionId, heldSlot(state, from)));

/** The end of the slot `target` picks, when it is one of `owner`'s that its placement still shows. */
export function slotPlace(state: ProjectState, owner: OwnerRef, target: SlotTarget): InsertAt | null {
  if (target.owner.kind !== owner.kind || target.owner.id !== owner.id || !slotTargetHolds(state, target)) return null;
  return { owner, parentId: target.parentId, slot: target.slot };
}

/** Where what goes into a picked slot lands, in words: "inside Sidebar in Split". */
export function slotWhere(st: ProjectState, target: SlotTarget): Where {
  return { lead: 'inside', target: slotLabel(st, target), node: true, within: nodeLabel(st, target.owner, target.parentId) };
}

/** Where an insert lands, in words: "after" + "Split hero". `node`: the target is an element, not the page itself.
 *  `within`: the container it goes into beside `target`, named so the place is plain ("after Card" in "Grid"). */
export type Where = { lead: string; target: string; node?: boolean; within?: string } | null;

/** The node just before an insertion index, in the list that index counts in. */
export function nodeBefore(
  st: ProjectState,
  owner: OwnerRef,
  parentId: string | null,
  slot: string | undefined,
  index: number | undefined
): string | null {
  if (!index) return null;
  const tree = treeFor(st, owner);
  if (!tree) return null;
  if (!parentId) return tree.rootIds[index - 1] ?? null;
  const parent = own(tree.nodes, parentId);
  if (!parent) return null;
  const lists = childLists(parent);
  return ((slot ? lists.find((l) => l.slot === slot) : lists[0])?.ids ?? [])[index - 1] ?? null;
}

export const nodeLabel = (st: ProjectState, owner: OwnerRef, nodeId: string) => refLabel(st, { owner, instancePath: [], nodeId });

/**
 * Why nothing new goes inside the top-level section `nodeId` of `owner`, or null where something can: a placed component
 * that shows no slot (a theme's hero) keeps its own parts, so an element aimed at it lands outside it (#6365).
 */
export function closedSection(st: ProjectState, owner: OwnerRef, nodeId: string): string | null {
  const tree = treeFor(st, owner);
  const node = tree?.rootIds.includes(nodeId) ? own(tree.nodes, nodeId) : undefined;
  if (node?.kind !== 'instance' || !own(st.components, node.definitionId) || shownSlots(st, node.definitionId).length) return null;
  return `${nodeLabel(st, owner, nodeId)} has no place for extra content`;
}

/** Why an element placed at `at` for the selection `from` lands after the section that holds it rather than inside
 *  (see closedSection), or null where it goes in, or somewhere the selection does not say. */
export function besideClosed(st: ProjectState, at: InsertAt | null, role: InsertRole, from: ElementRef | null): string | null {
  const placed = placementOf(from);
  if (!at || !placed || role !== 'element' || at.parentId !== null) return null;
  if (placed.owner.kind !== at.owner.kind || placed.owner.id !== at.owner.id) return null;
  return nodeBefore(st, at.owner, null, undefined, at.index) === placed.nodeId ? closedSection(st, at.owner, placed.nodeId) : null;
}

/** Where an element inserted at `at` goes. On a page with nowhere to put it, insertOps wraps it in a new section. */
export function elementWhere(st: ProjectState, at: InsertAt | null): Where {
  if (!at) return null;
  const before = nodeBefore(st, at.owner, at.parentId, at.slot, at.index);
  if (at.owner.kind === 'page' && !at.parentId)
    return before
      ? { lead: 'in a new section after', target: nodeLabel(st, at.owner, before), node: true }
      : { lead: at.index === 0 ? 'in a new section at the top of' : 'in a new section at the end of', target: ownerLabel(st, at.owner) };
  if (before)
    return {
      lead: 'after',
      target: nodeLabel(st, at.owner, before),
      node: true,
      ...(at.parentId ? { within: nodeLabel(st, at.owner, at.parentId) } : {})
    };
  // One of several slots is named by its label, in its component: "inside Sidebar in Split".
  const slot = at.parentId && at.slot ? namedSlot(st, at.owner, at.parentId, at.slot) : undefined;
  if (slot) return { lead: 'inside', target: slot, node: true, within: nodeLabel(st, at.owner, at.parentId!) };
  if (at.parentId) return { lead: 'inside', target: nodeLabel(st, at.owner, at.parentId), node: true };
  return { lead: 'at the end of', target: ownerLabel(st, at.owner) };
}

/** The label of a placement's slot, when its component declares more than one: one alone is the placement's content. */
function namedSlot(st: ProjectState, owner: OwnerRef, parentId: string, slot: string): string | undefined {
  const node = own(treeFor(st, owner)?.nodes, parentId);
  const slots = node?.kind === 'instance' ? own(st.components, node.definitionId)?.slots : undefined;
  if (!slots || Object.keys(slots).length < 2) return undefined;
  const label = own(slots, slot)?.label;
  return typeof label === 'string' && label.trim() ? label.trim() : slot;
}

/** Where a section inserted at `at` goes: after the section before it, inside the slot it fills, named as a picked one
 *  is (see slotWhere), else at the top or end of the page. */
export function sectionWhere(st: ProjectState, at: InsertAt | null): Where {
  if (!at) return null;
  const before = nodeBefore(st, at.owner, at.parentId, at.slot, at.index);
  if (before)
    return {
      lead: 'after',
      target: nodeLabel(st, at.owner, before),
      ...(at.parentId ? { within: nodeLabel(st, at.owner, at.parentId) } : {})
    };
  if (at.parentId && at.slot !== undefined) return slotWhere(st, { owner: at.owner, parentId: at.parentId, slot: at.slot });
  if (at.parentId) return { lead: 'inside', target: nodeLabel(st, at.owner, at.parentId) };
  return { lead: at.index === 0 ? 'at the top of' : 'at the end of', target: ownerLabel(st, at.owner) };
}

/** A place in words, after what goes there: "after Card in Grid", "in a new section at the top of Home". */
export const whereText = (w: NonNullable<Where>): string => `${w.lead} ${w.within ? `${w.target} in ${w.within}` : w.target}`;

/** Where something placed as `role` at `at` goes, in words. */
export const whereFor = (st: ProjectState, at: InsertAt | null, role: InsertRole): Where =>
  role === 'element' ? elementWhere(st, at) : sectionWhere(st, at);
