/**
 * The canvas's own Add buttons (#387): a + on the top and bottom edges of a selected or hovered section, for a section
 * above or below it, and one inside a selected container or placed component's slot (or a hovered empty one), for an
 * element in it. Each opens a short searchable list of what fits there, and what is chosen goes exactly there. Worked
 * out on a project's state alone; the canvas draws them on the outline of what they belong to.
 */
import type { ComponentDefinition, ElementRef, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { Diagnostic } from '@pipeline/validate';
import { childLists } from '@engine/tree';
import { shownOnceSlots, slotDecl } from '@engine/slots';
import { catalogueEntries, CATEGORY_LABELS, getTheme } from '@catalogue/index';
import { catalogueRole, definitionRole, heldSlots, insertOps, slotRefuses, type InsertAt, type InsertRole } from '@shared/insert-at';
import { dropRefusal, savingProblems } from './insert-drop';
import { BASICS, basicHay, basicSpec, projectInsertDefinitions, searchedAs, type InsertSpec } from '@shared/insert-search';
import { placedSlot, refLabel, treeFor, withoutSlot } from '@shared/model';

/** Which side of its node a + sits on: above or below a section of the page, or inside a container. */
export type AddSide = 'before' | 'after' | 'inside';

/**
 * A place the canvas offers a + for. It is kept by the node it belongs to, not by index, so the place is worked out
 * again from the project as it is when something is chosen (resolvePoint).
 */
export interface AddPoint {
  /** The place itself (its list and index), so two buttons for one gap (below one section, above the next) are one. */
  key: string;
  side: AddSide;
  /** What goes there: a section between the page's sections, an element inside a container. */
  role: InsertRole;
  owner: OwnerRef;
  /** The section it is above or below, or the container (or placed component) it goes into. */
  nodeId: string;
  /** The placed component's slot it goes into. */
  slot?: string;
  /** What the author sees it on, by name ("Hero", "Row", "Sidebar in Split"), for the button's name and the list's heading. */
  name: string;
  /** Drawn on its slot's own empty box, not on the box of what is selected: one of the empty slots a selected placement
   *  shows several of (#657). */
  onSlot?: boolean;
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

const sameOwner = (a: OwnerRef, b: OwnerRef) => a.kind === b.kind && a.id === b.id;

/** A place's key: its list and its index there (the end when none). */
const keyOf = (at: InsertAt) => JSON.stringify([at.parentId, at.slot ?? null, at.index ?? null]);

/**
 * The Add buttons for `ref`, selected or (`hovered`) under the pointer, on a page or a collection's layout. A section of
 * the page itself (not one placed inside another) gets one above and one below it. A container gets one inside, and so
 * does a placed component that shows one slot (once, not inside a repeat), or a part of a placement that holds exactly one of its slots (a
 * Section's Container holds its Content, #185); hovered, only while that list is empty, so moving over a filled page
 * does not scatter buttons over it. A placement whose component declares several slots gets one in each of them that
 * shows once and is empty, each on its slot's own box (onSlot), and only while selected (#657); a slot picked by its empty box gets one in it, selected
 * or hovered. Where the slot it would fill is not plain (a part holding two, a slot shown in a repeat), there is none:
 * what is chosen must go where the button is. Nothing for a repeated item, the shared header or footer, a component
 * being edited, or anything else.
 */
export function addPoints(state: ProjectState, owner: OwnerRef, ref: ElementRef | null, hovered = false): AddPoint[] {
  if (!ref || ref.itemPath?.length || !sameOwner(ref.owner, owner) || (owner.kind !== 'page' && owner.kind !== 'template')) return [];
  const tree = treeFor(state, owner);
  if (!tree) return [];
  // A slot picked by its empty box is not the placement: only the slot's own Add button goes on it.
  if (ref.slot !== undefined) return slotPoint(state, owner, ref, hovered);
  const points: AddPoint[] = [];
  const name = refLabel(state, ref);
  if (!ref.instancePath.length) {
    const i = tree.rootIds.indexOf(ref.nodeId);
    if (i >= 0)
      for (const side of ['before', 'after'] as const)
        points.push({
          key: keyOf({ owner, parentId: null, index: side === 'before' ? i : i + 1 }),
          side,
          role: 'section',
          owner,
          nodeId: ref.nodeId,
          name
        });
  }
  const inside = insideOf(state, tree, ref);
  if (!inside) return hovered ? points : [...points, ...emptySlotPoints(state, tree, owner, ref)];
  const node = own(tree.nodes, inside.nodeId);
  const list = node ? childLists(node).find((l) => (inside.slot ? l.slot === inside.slot : !l.slot)) : undefined;
  if (hovered && list?.ids.length) return points;
  const at: InsertAt = { owner, parentId: inside.nodeId, ...(inside.slot ? { slot: inside.slot } : {}) };
  points.push({
    key: keyOf(at),
    side: 'inside',
    role: 'element',
    owner,
    nodeId: inside.nodeId,
    ...(inside.slot ? { slot: inside.slot } : {}),
    name
  });
  return points;
}

/** What a placement's slot is called on its Add button: "Sidebar in Split" where the component declares several, the
 *  placement's own name where it has the one. */
function slotName(state: ProjectState, placement: ElementRef, def: ComponentDefinition, label: string): string {
  const name = refLabel(state, placement);
  return Object.keys(def.slots ?? {}).length > 1 ? `${label} in ${name}` : name;
}

/** The Add button of a slot picked by its empty box: in it, while its placement shows it once and, hovered, while it
 *  is empty. */
function slotPoint(state: ProjectState, owner: OwnerRef, ref: ElementRef, hovered: boolean): AddPoint[] {
  const placed = placedSlot(state, ref);
  if (!placed || !shownOnceSlots(state, placed.def.id).includes(placed.slot)) return [];
  if (hovered && own(placed.instance.slots, placed.slot)?.length) return [];
  const at: InsertAt = { owner, parentId: placed.instance.id, slot: placed.slot };
  return [
    {
      key: keyOf(at),
      side: 'inside',
      role: 'element',
      owner,
      nodeId: placed.instance.id,
      slot: placed.slot,
      name: slotName(state, withoutSlot(ref), placed.def, placed.label)
    }
  ];
}

/**
 * One Add button for each empty slot, shown once, of a selected placement whose component declares several (#657),
 * drawn on that slot's own box: a Split's Main and Sidebar. A slot closed to content (max 0) shows no box to draw one on.
 */
function emptySlotPoints(state: ProjectState, tree: NodeTree, owner: OwnerRef, ref: ElementRef): AddPoint[] {
  const node = ref.instancePath.length ? undefined : own(tree.nodes, ref.nodeId);
  const def = node?.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  if (node?.kind !== 'instance' || !def) return [];
  if (Object.keys(def.slots ?? {}).length < 2) return [];
  return shownOnceSlots(state, def.id).flatMap((slot): AddPoint[] => {
    const decl = own(def.slots, slot);
    if (!decl || decl.max === 0 || own(node.slots, slot)?.length) return [];
    const label = typeof decl.label === 'string' && decl.label.trim() ? decl.label.trim() : slot;
    const at: InsertAt = { owner, parentId: node.id, slot };
    return [
      {
        key: keyOf(at),
        side: 'inside',
        role: 'element',
        owner,
        nodeId: node.id,
        slot,
        name: slotName(state, ref, def, label),
        onSlot: true
      }
    ];
  });
}

/** The list an element goes into from inside `ref`, when there is exactly one: a container's children, the one slot a
 *  placement shows, or the one slot a part of it holds. */
function insideOf(state: ProjectState, tree: NodeTree, ref: ElementRef): { nodeId: string; slot?: string } | null {
  if (ref.instancePath.length > 1) return null;
  if (ref.instancePath.length === 1) {
    const held = heldSlots(state, ref);
    return held.length === 1 && own(tree.nodes, ref.instancePath[0]) ? { nodeId: ref.instancePath[0], slot: held[0] } : null;
  }
  const node = own(tree.nodes, ref.nodeId);
  if (node?.kind === 'element') return { nodeId: node.id };
  if (node?.kind !== 'instance') return null;
  // A component declaring several slots has each drawn on its own box (emptySlotPoints), even one that alone shows once.
  if (Object.keys(own(state.components, node.definitionId)?.slots ?? {}).length > 1) return null;
  const shown = shownOnceSlots(state, node.definitionId);
  return shown.length === 1 ? { nodeId: node.id, slot: shown[0] } : null;
}

/**
 * Where something chosen from a + goes, in the project as it is now: above or below its section wherever that section
 * is now, or at the end of its container. Null when the section or container has gone, has stopped being one of the
 * page's sections, or no longer has the slot.
 */
export function resolvePoint(state: ProjectState, p: AddPoint): InsertAt | null {
  const tree = treeFor(state, p.owner);
  const node = tree ? own(tree.nodes, p.nodeId) : undefined;
  if (!tree || !node) return null;
  if (p.side === 'inside') {
    if (p.slot)
      return node.kind === 'instance' && Object.hasOwn(own(state.components, node.definitionId)?.slots ?? {}, p.slot)
        ? { owner: p.owner, parentId: node.id, slot: p.slot }
        : null;
    return node.kind === 'element' ? { owner: p.owner, parentId: node.id } : null;
  }
  const i = tree.rootIds.indexOf(p.nodeId);
  return i < 0 ? null : { owner: p.owner, parentId: null, index: p.side === 'before' ? i : i + 1 };
}

/** What a + says it does, for its accessible name and tooltip, and the list's heading. */
export function pointLabel(p: AddPoint): string {
  if (p.side === 'inside') return `Add inside ${p.name}`;
  return `Add a section ${p.side === 'before' ? 'above' : 'below'} ${p.name}`;
}

/**
 * Something a +'s list offers: a section of the theme, one of its blocks (a feature card, a stat card), a basic element,
 * or one of the project's own components.
 */
export interface QuickItem {
  key: string;
  kind: 'section' | 'block' | 'element' | 'component';
  name: string;
  /** What search reads: the name, then its description, tags and kind. */
  hay: string;
  /** Its tags, and its category's name, which search ranks ahead of the rest of `hay` (see searchItems). */
  keys?: string;
  category?: string;
  /** Its group, the heading it is listed under: "Sections", "Column layouts", "Basic elements", "Blocks", "Your components". */
  group: string;
  spec: InsertSpec;
  /** A Lucide icon name. */
  icon?: string;
}

/**
 * What a + offers, in the order it lists them: between sections, the theme's sections and then the project's
 * components that go in as sections; inside a container, the basic elements, the theme's blocks and then the
 * project's components made from something inside a layout (a card), as Insert places each (insertRole). The shared
 * header and footer are not offered, nor code components outside Developer mode, as in the Insert panel.
 */
export function quickItems(state: ProjectState, role: InsertRole, dev = false): QuickItem[] {
  const mine = projectInsertDefinitions(state, dev)
    .filter((d) => definitionRole(state, d.id) === role)
    .map(componentItem);
  if (role === 'element') return [...basicItems(), ...themeItems(state, 'element'), ...mine];
  return [...themeItems(state, 'section'), ...mine];
}

/** The basic elements as + items. */
function basicItems(): QuickItem[] {
  return BASICS.map((b): QuickItem => ({
    key: `e:${b.id}`,
    kind: 'element',
    name: b.name,
    hay: basicHay(b),
    ...searchedAs(b.tags),
    group: b.layout ? 'Column layouts' : 'Basic elements',
    spec: basicSpec(b),
    icon: b.icon
  }));
}

/** A project component as a + item. */
function componentItem(d: ComponentDefinition): QuickItem {
  return {
    key: `c:${d.id}`,
    kind: 'component',
    name: d.name,
    hay: `${d.name} ${d.description ?? ''} ${d.kind === 'code' ? 'code ' : ''}component`.toLowerCase(),
    group: 'Your components',
    spec: { definitionId: d.id }
  };
}

/**
 * The theme's components as + items: those that go in as `role` (its sections, or its blocks), or those of either role
 * that `only` names.
 */
function themeItems(state: ProjectState, role: InsertRole | null, only?: readonly string[]): QuickItem[] {
  return catalogueEntries(state.site.themeId).flatMap((e): QuickItem[] => {
    const block = catalogueRole(state, e.componentId) === 'element';
    if ((only && !only.includes(e.componentId)) || (role && block !== (role === 'element'))) return [];
    return [
      {
        key: `s:${e.componentId}`,
        kind: block ? 'block' : 'section',
        name: e.name,
        hay: `${e.name} ${e.description} ${e.tags.join(' ')} ${CATEGORY_LABELS[e.category] ?? e.category} ${block ? 'block' : 'section'}`.toLowerCase(),
        ...searchedAs(e.tags, CATEGORY_LABELS[e.category] ?? e.category),
        group: block ? 'Blocks' : 'Sections',
        spec: { componentId: e.componentId },
        icon: e.icon
      }
    ];
  });
}

/** The components the slot at `at` names, by definition or contract ID. */
function namedIds(state: ProjectState, at: InsertAt): string[] {
  const parent = at.parentId ? treeFor(state, at.owner)?.nodes[at.parentId] : undefined;
  return parent?.kind === 'instance' && at.slot !== undefined ? (slotDecl(state, parent, at.slot)?.componentIds ?? []) : [];
}

/** The designs the slot at `at` names by definition ID that neither the project's own components nor the theme's list
 *  holds: one kept from a theme the site no longer uses, which goes in as the project has it. */
function keptDesignItems(state: ProjectState, at: InsertAt): QuickItem[] {
  const theme = getTheme(state.site.themeId).components;
  return namedIds(state, at).flatMap((id) => {
    const d = own(state.components, id);
    return d && d.owner === 'theme' && d.category !== 'shell' && !theme.some((c) => c.id === id)
      ? [{ ...componentItem(d), group: 'From the theme' }]
      : [];
  });
}

/**
 * The components a slot at `at` names (a Bento grid's cards): offered inside it however they are otherwise inserted,
 * a theme's by its contract (named by contract, or by the ID of the theme's design of it) and the project's own as
 * they are, so a slot that takes only those never offers nothing.
 */
function namedItems(state: ProjectState, at: InsertAt, dev: boolean): QuickItem[] {
  const ids = namedIds(state, at);
  if (!ids.length) return [];
  const theme = getTheme(state.site.themeId).components;
  const contracts = ids.map((id) => {
    const d = Object.hasOwn(state.components, id) ? state.components[id] : theme.find((c) => c.id === id);
    return d ? (d.owner === 'theme' ? d.componentId : undefined) : id;
  });
  const mine = projectInsertDefinitions(state, dev).filter((d) => ids.includes(d.id) || ids.includes(d.componentId));
  return [
    ...themeItems(
      state,
      null,
      contracts.filter((c): c is string => !!c)
    ),
    ...mine.map(componentItem)
  ];
}

/**
 * What a + offers at `at` (see quickItems), less what the place would refuse (see fitting). Between sections the
 * theme's own sections are not tried, since a page's top level takes any of them and trying each would check the whole
 * project some thirty times; the project's components are, since one can be made from something that cannot stand
 * there (a list item). Whatever is chosen is tried again as it is added.
 */
export function offeredAt(state: ProjectState, at: InsertAt, role: InsertRole, dev = false): QuickItem[] {
  const seen = new Set<string>();
  const items = [...quickItems(state, role, dev), ...(role === 'element' ? namedItems(state, at, dev) : [])].filter(
    (it) => !seen.has(it.key) && !!seen.add(it.key)
  );
  const tried = new Set(
    fitting(
      state,
      at,
      role,
      items.filter((it) => role === 'element' || it.kind === 'component')
    ).map((it) => it.key)
  );
  return items.filter((it) => (role === 'section' && it.kind !== 'component') || tried.has(it.key));
}

/**
 * What the Inspector's Add for a placement's slot at `at` offers (#654): everything its contract takes, however each
 * is otherwise inserted, since the author has named the slot: the basic elements, the project's components and then
 * the theme's sections, less what the place would refuse (see fitting). A slot of media components offers the theme's
 * media sections, which a canvas + inside a container leaves among the page's sections.
 */
export function slotItems(state: ProjectState, at: InsertAt, dev = false): QuickItem[] {
  const all = [
    ...basicItems(),
    ...projectInsertDefinitions(state, dev).map(componentItem),
    ...keptDesignItems(state, at),
    ...themeItems(state, null)
  ];
  // The contract alone rules most out, before anything is tried on a copy of the project.
  return fitting(
    state,
    at,
    'element',
    all.filter((it) => !slotRefuses(state, at, it.spec))
  );
}

/**
 * The items that can go at `at`, each tried once on a copy of the project against the problems it already has (see
 * dropRefusal): a Button is not offered inside a card that is itself a link, nor anything a slot does not take.
 */
export function fitting(state: ProjectState, at: InsertAt, role: InsertRole, items: QuickItem[]): QuickItem[] {
  let before: Diagnostic[] | null = null;
  return items.filter((it) => !dropRefusal(state, insertOps(at, it.spec, role), () => (before ??= savingProblems(state))));
}
