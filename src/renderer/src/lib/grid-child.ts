/**
 * Whether what the Inspector styles sits directly in a grid or stack, and the style rows that follow from it: a grid
 * item's Column start, Column span and Row span show in the Layout group itself rather than behind its "more" toggle,
 * and an item of a grid or stack offers Order.
 */
import { SCREEN_SIZES, TABLET_AND_UP, scopeAppliesAt, type ResponsiveScope, type ScreenSize } from '@shared/responsive-scopes';
import type {
  Binding,
  ComponentDefinition,
  ElementNode,
  ElementRef,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  StyleScope
} from '@shared/types';
import { CONTAINER_SCOPES, isBinding, isContainerScope } from '@shared/types';
import { propBindingSchema, propBindingValue } from '@shared/bindings';
import { cascadeStyles, styleWinnerInRange, wideOnlyStyle, type StyleLayer, type StylePropDef } from '@shared/styles';
import { designLayers, startingVariants } from '@shared/variants';
import { itemStylesOf } from '@shared/item-styles';
import { findParent } from '@engine/tree';
import { rendersAsShipped } from '@engine/shipped-copy';
import { isCardLink, isCarouselTrack } from '@engine/card-links';
import { refLabel, treeFor } from '@shared/model';
import { gridAreaNames } from '@shared/grid-areas';

/** The styles that place an item in its parent grid. */
export const GRID_CHILD_PROPS: readonly string[] = ['gridArea', 'columnStart', 'columnSpan', 'rowSpan'];

/** The layouts whose items `order` moves: a grid, and a vertical or horizontal stack. */
const ORDERED_LAYOUTS: readonly string[] = ['grid', 'stack', 'row'];
const GRID_LAYOUTS: readonly string[] = ['grid'];

/**
 * Foundation's Section is written in code, so no tree shows the box around its content: a vertical stack, which the
 * placement's Container styles arrange. Only the Section as the app ships it is known to draw that.
 */
function sectionContent(walk: Walk, node: InstanceNode, slot: string | undefined): StyleLayer[] | null {
  const def = Object.hasOwn(walk.state.components, node.definitionId) ? walk.state.components[node.definitionId] : undefined;
  if (def?.kind !== 'code' || def.componentId !== 'layout.section' || slot !== 'content' || !rendersAsShipped(def)) return null;
  return [
    { styles: { base: { layout: 'stack' } }, strength: 1 },
    { styles: node.overrides?.container, strength: 3, wideColumns: true }
  ];
}

/** One tree on the way to the styled element: its owner's own, or a design as one placement shows it. */
interface Frame {
  tree: NodeTree;
  /** The managed design this tree belongs to. */
  def?: ComponentDefinition;
  /** The placement showing the design, in `outer`'s tree. */
  placement?: InstanceNode;
  outer?: Frame;
}

/** A design edited on its own: the look being styled, and no placement. */
export type EditedLook = { axis: string; variant: string };

interface Walk {
  state: ProjectState;
  look?: EditedLook;
  /** The selected list item, whose own part styles apply to the boxes around it. */
  itemId?: string;
}

const MAX_DEPTH = 64;

const nodeOf = (tree: NodeTree, id: string): GraphNode | undefined => (Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);

function inside(walk: Walk, outer: Frame, placement: InstanceNode): Frame | null {
  const def = Object.hasOwn(walk.state.components, placement.definitionId) ? walk.state.components[placement.definitionId] : undefined;
  // A code component's markup is its source: what surrounds anything inside it is unknown.
  return def?.kind === 'managed' && def.tree ? { tree: def.tree, def, placement, outer } : null;
}

/**
 * What a binding on a frame's placement reads from a property of the design around it. A list item's or a collection
 * entry's field differs wherever it renders, so it is not told here and reads as undefined.
 */
function boundIn(walk: Walk, frame: Frame, binding: Binding, depth: number): unknown {
  return '$prop' in binding && frame.outer ? propIn(walk, frame.outer, binding, depth + 1) : undefined;
}

/** What a property of a design holds here: the placement's value, bound or its own, or the property's default. */
function propIn(walk: Walk, frame: Frame, binding: { $prop: string; field?: string }, depth = 0): unknown {
  const { def, placement } = frame;
  if (!def || depth > MAX_DEPTH) return undefined;
  const own = placement && Object.hasOwn(placement.props, binding.$prop) ? placement.props[binding.$prop] : undefined;
  const value = isBinding(own) ? boundIn(walk, frame, own, depth) : own;
  return propBindingValue(value, binding) ?? propBindingSchema(def.properties, binding)?.default;
}

/** The options a frame's design is shown with: a placement's choices, those it binds read as the page first shows them. */
function chosenIn(walk: Walk, frame: Frame): InstanceNode['variants'] {
  const { placement, outer } = frame;
  if (!placement) return walk.look ? { [walk.look.axis]: walk.look.variant } : undefined;
  const chosen = startingVariants(placement.variants, outer?.def);
  if (!chosen) return chosen;
  return Object.fromEntries(
    Object.entries(chosen).map(([axis, v]) => {
      const bound = isBinding(v) ? boundIn(walk, frame, v, 0) : undefined;
      return [axis, typeof bound === 'string' ? bound : v];
    })
  );
}

/**
 * Where a design's block comes in the components' stylesheet, which writes each in turn by ID: between rules of one
 * weight from two designs the later block wins at every size. Less than the step between weights.
 */
function blockOrder(state: ProjectState, defId: string): number {
  const ids = Object.keys(state.components).sort((a, b) => a.localeCompare(b));
  return ids.indexOf(defId) / (ids.length + 1) / 10;
}

/** What a placement's own changes add to one node of its design. */
function placementLayers(walk: Walk, frame: Frame, nodeId: string): StyleLayer[] {
  const { def, placement, outer } = frame;
  if (!def || !placement) return [];
  // A placement inside a design is written in that design's block. One on a page is written after every design's, and
  // two classes heavier on a part that is itself a placed component, so it beats that placement's own changes.
  const within = outer?.def;
  const base = within ? 3 + blockOrder(walk.state, within.id) : def.tree?.nodes[nodeId]?.kind === 'instance' ? 4 : 3;
  const out: StyleLayer[] = [];
  for (const [partId, styles] of Object.entries(placement.overrides ?? {})) {
    const target = partId === 'root' ? def.tree?.rootIds[0] : def.parts[partId]?.nodeId;
    if (target === nodeId) out.push({ styles, strength: base, wideColumns: true });
  }
  if (walk.itemId) {
    for (const [partId, part] of Object.entries(def.parts)) {
      const styles = part.nodeId === nodeId ? itemStylesOf(def, placement, partId, walk.itemId) : undefined;
      if (styles) out.push({ styles, strength: base + 1, wideColumns: true });
    }
  }
  return out;
}

/** The style rules on one element of a frame's tree. */
function boxLayers(walk: Walk, frame: Frame, node: GraphNode): StyleLayer[] {
  const { def, outer } = frame;
  if (!def) return [{ styles: node.styles, strength: 1 }];
  const order = blockOrder(walk.state, def.id);
  const design = designLayers(def, node.id, chosenIn(walk, frame)).map((l) => ({ ...l, strength: l.strength + order }));
  const own = placementLayers(walk, frame, node.id);
  // A design's root also carries what the tree around it gives the placement: that design's rules for it, and its
  // own placement's changes to it.
  const placed = def.tree?.rootIds[0] === node.id && frame.placement && outer?.def ? nodeOf(outer.tree, frame.placement.id) : undefined;
  return placed ? [...boxLayers(walk, outer!, placed), ...design, ...own] : [...design, ...own];
}

/** Whether a query container (`containerType: inline-size`) renders around a node, so its container width rules can apply. */
function inQueryContainer(walk: Walk, frame: Frame, nodeId: string, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  const parent = findParent(frame.tree, nodeId);
  if (!parent) return false;
  // A design's root renders where its placement sits.
  if (parent.parentId === null)
    return !!frame.outer && !!frame.placement && inQueryContainer(walk, frame.outer, frame.placement.id, depth + 1);
  const node = nodeOf(frame.tree, parent.parentId);
  if (!node) return false;
  if (node.kind === 'element') {
    const styles = cascadeStyles(boxLayers(walk, frame, node));
    if (SCREEN_SIZES.some((size) => styles[size]?.containerType === 'inline-size')) return true;
  }
  // Content in a placement's slot renders inside whatever the placement's design puts around that slot.
  const design = node.kind === 'instance' ? inside(walk, frame, node) : null;
  if (
    design &&
    Object.values(design.tree.nodes).some(
      (n) => n.kind === 'slot' && n.slot === parent.slot && inQueryContainer(walk, design, n.id, depth + 1)
    )
  )
    return true;
  return inQueryContainer(walk, frame, node.id, depth + 1);
}

/**
 * Calls `visit` with the rules of each element that renders directly around a node (a slot can show in more than one
 * place of a design), until one returns true. Repeats and slot outlets render no element of their own, so the walk goes
 * on past them; a design's root renders where its placement sits.
 */
function someParentBox(
  walk: Walk,
  frame: Frame,
  nodeId: string,
  visit: (layers: StyleLayer[], frame: Frame, node: GraphNode) => boolean,
  depth = 0
): boolean {
  if (depth > MAX_DEPTH) return false;
  const parent = findParent(frame.tree, nodeId);
  if (!parent) return false;
  if (parent.parentId === null)
    return !!frame.outer && !!frame.placement && someParentBox(walk, frame.outer, frame.placement.id, visit, depth + 1);
  const node = nodeOf(frame.tree, parent.parentId);
  if (!node) return false;
  const section = node.kind === 'instance' ? sectionContent(walk, node, parent.slot) : null;
  if (node.kind === 'element' || section) return visit(section ?? boxLayers(walk, frame, node), frame, node);
  if (node.kind === 'repeat' || node.kind === 'slot') return someParentBox(walk, frame, node.id, visit, depth + 1);
  if (node.kind !== 'instance') return false;
  // Content in a placement's slot renders where the placement's design shows that slot.
  const design = inside(walk, frame, node);
  return (
    !!design &&
    Object.values(design.tree.nodes).some(
      (n) => n.kind === 'slot' && n.slot === parent.slot && someParentBox(walk, design, n.id, visit, depth + 1)
    )
  );
}

/** Whether the element that renders directly around a node has one of `wanted` layouts at any of `sizes`. */
function parentLayoutIs(
  walk: Walk,
  frame: Frame,
  nodeId: string,
  wanted: readonly string[],
  sizes: ReadonlyArray<ScreenSize>,
  ranged = false
): boolean {
  return someParentBox(walk, frame, nodeId, (layers, at, node) => {
    const styles = cascadeStyles(layers);
    const is = (layout: unknown) => typeof layout === 'string' && wanted.includes(layout);
    if (sizes.some((size) => is(styles[size]?.layout))) return true;
    // A parent arranged only in some container width may be arranged so where this one's width holds. A grid's spans
    // are offered for that only while editing a width, inside a query container. Order is offered at every size: it does
    // nothing until the parent stacks, and which widths a screen size reaches cannot be told here.
    return (
      sizes.some((size) => CONTAINER_SCOPES.some((c) => is(styleWinnerInRange(layers, size, c, 'layout')?.value))) &&
      (wanted === ORDERED_LAYOUTS || (ranged && inQueryContainer(walk, at, node.id)))
    );
  });
}

/** Whether an element holds a picture its own action could open: one of its images, outside lists and components. */
function holdsImage(tree: NodeTree, node: ElementNode, depth = 0): boolean {
  return node.children.some((id) => {
    const child = nodeOf(tree, id);
    return child?.kind === 'image' || (child?.kind === 'element' && depth < MAX_DEPTH && holdsImage(tree, child, depth + 1));
  });
}

/**
 * Whether the element a node renders is wrapped in another of the runtime's own (a card's action link, a carousel's
 * frame), which is then the grid's item: a span on the element would do nothing.
 */
function wrapped(state: ProjectState, tree: NodeTree, node: GraphNode, depth = 0): boolean {
  if (node.kind === 'instance') {
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    const root = def?.kind === 'managed' && def.tree ? nodeOf(def.tree, def.tree.rootIds[0]) : undefined;
    return !!root && depth < MAX_DEPTH && wrapped(state, def!.tree!, root, depth + 1);
  }
  if (isCarouselTrack(node)) return true;
  if (node.kind !== 'element' || node.action === undefined || node.action === null || !isCardLink(node)) return false;
  // With no picture to open, an image action adds no link around the element.
  return node.action !== 'image' || holdsImage(tree, node);
}

/**
 * Whether the element `ref` styles is a direct item of a box with one of `wanted` layouts at the size being edited: the
 * box around it as the site renders it, whatever repeats and slots lie between. Under All sizes or a container width,
 * any screen size counts. `look` is the look a design's own node is styled in. False where it cannot be told, as inside
 * a code component.
 */
function isChildOf(wanted: readonly string[], state: ProjectState, ref: ElementRef, scope: StyleScope, look?: EditedLook): boolean {
  const at = styledNode(state, ref, look);
  // A container width applies at whichever screen size the element sits in a container that wide, so any counts.
  return (
    !!at &&
    parentLayoutIs(
      at.walk,
      at.frame,
      at.node.id,
      wanted,
      scope === 'base' || isContainerScope(scope) ? SCREEN_SIZES : SCREEN_SIZES.filter((z) => scopeAppliesAt(scope as ResponsiveScope, z)),
      isContainerScope(scope)
    )
  );
}

/** The node `ref` styles, in the tree that holds it; null where it renders no box of its own or cannot be told. */
function styledNode(state: ProjectState, ref: ElementRef, look?: EditedLook): { walk: Walk; frame: Frame; node: GraphNode } | null {
  const tree = treeFor(state, ref.owner);
  if (!tree) return null;
  const walk: Walk = { state, look, itemId: ref.itemPath?.[ref.itemPath.length - 1] };
  const owner =
    ref.owner.kind === 'component' && Object.hasOwn(state.components, ref.owner.id) ? state.components[ref.owner.id] : undefined;
  let frame: Frame = { tree, def: owner };
  for (const id of ref.instancePath) {
    const placement = nodeOf(frame.tree, id);
    const next = placement?.kind === 'instance' ? inside(walk, frame, placement) : null;
    if (!next) return null;
    frame = next;
  }
  const node = nodeOf(frame.tree, ref.nodeId);
  if (!node || node.kind === 'repeat' || node.kind === 'slot' || wrapped(state, frame.tree, node)) return null;
  return { walk, frame, node };
}

/**
 * The named areas of the grid the element `ref` styles sits directly in, at the sizes an edit at `scope` reaches: All
 * sizes reaches tablet and up only, as a Grid area set there applies from tablet up (and so do areas). Names come
 * in the order the grid first gives them, each once.
 */
export function gridAreasAround(state: ProjectState, ref: ElementRef, scope: StyleScope, look?: EditedLook): string[] {
  const at = styledNode(state, ref, look);
  if (!at) return [];
  const range = isContainerScope(scope) ? scope : undefined;
  const sizes = scope === 'base' ? TABLET_AND_UP.sizes : range ? SIZES : SIZES.filter((z) => scopeAppliesAt(scope as ResponsiveScope, z));
  const names = new Set<string>();
  someParentBox(at.walk, at.frame, at.node.id, (layers) => {
    const styles = cascadeStyles(layers);
    for (const size of sizes) {
      // A container width's own rules win wherever that width holds, and the item's rule for it reads the same container,
      // unless the grid is a query container itself: then the item reads the grid's width, and the grid's own rules
      // a container further out, so neither tells the other's.
      const own =
        range && (styleWinnerInRange(layers, size, range, 'containerType')?.value ?? styles[size]?.containerType) !== 'inline-size';
      const read = (prop: string) => (own ? styleWinnerInRange(layers, size, range, prop)?.value : undefined) ?? styles[size]?.[prop];
      // Areas for all sizes are kept off phones by the stylesheet: a phone has only areas of its own to offer.
      const areas = read('gridTemplateAreas');
      const keptOff = size === 'phone' && !own && areas === styles.base?.gridTemplateAreas && wideOnlyStyle('gridTemplateAreas', areas);
      if (read('layout') === 'grid' && !keptOff) for (const name of gridAreaNames(areas)) names.add(name);
    }
    return false;
  });
  return [...names];
}

const SIZES = SCREEN_SIZES;

/** What a grid's diagram draws at one screen size: its column and row sizes, its column count and its named areas. */
export interface GridShape {
  layout: unknown;
  columns: unknown;
  gridTemplate: unknown;
  gridTemplateRows: unknown;
  gridAutoRows: unknown;
  gridTemplateAreas: unknown;
}

/** The grid an item sits directly in, as its placement diagram draws it (#5940). */
export interface GridAround {
  /** The grid's name, as Layers gives it. */
  name: string;
  /** The grid itself, where it is an element of the same tree as the item, so the item's Inspector can select it. */
  ref: ElementRef | null;
  /** Its styles at each screen size, cascaded. */
  sizes: Partial<Record<ScreenSize, GridShape>>;
  /** At each size, the grid's other items placed in each named area, by name: so placing one says who is there. */
  occupants: Partial<Record<ScreenSize, Record<string, string[]>>>;
}

/**
 * The grid around the element `ref` styles, at every screen size, for the diagram at the head of a grid item's
 * placement: null where its parent is not a grid at any size, or cannot be told.
 */
export function gridAround(state: ProjectState, ref: ElementRef, look?: EditedLook): GridAround | null {
  const at = styledNode(state, ref, look);
  if (!at) return null;
  let found: GridAround | null = null;
  someParentBox(at.walk, at.frame, at.node.id, (layers, frame, node) => {
    const styles = cascadeStyles(layers);
    const sizes: Partial<Record<ScreenSize, GridShape>> = {};
    for (const size of SIZES) {
      const s = styles[size] ?? {};
      // A value for all sizes that the stylesheet keeps off phones (uneven columns, areas) is not the phone's.
      const read = (prop: string) =>
        size === 'phone' && s[prop] === styles.base?.[prop] && wideOnlyStyle(prop, s[prop]) ? undefined : s[prop];
      sizes[size] = {
        layout: s.layout,
        columns: s.columns,
        gridTemplate: read('gridTemplate'),
        gridTemplateRows: s.gridTemplateRows,
        gridAutoRows: s.gridAutoRows,
        gridTemplateAreas: read('gridTemplateAreas')
      };
    }
    // Not a grid: a slot shown in more than one place goes on to the next.
    if (!SIZES.some((z) => sizes[z]?.layout === 'grid')) return false;
    // Selectable from the item where it is in the same tree, not a design's box seen through a placement.
    const own = frame.tree === at.frame.tree && node.kind === 'element';
    const parentRef: ElementRef | null = own ? { owner: ref.owner, instancePath: ref.instancePath, nodeId: node.id } : null;
    const named = node.kind === 'element' && typeof node.name === 'string' && node.name.trim() ? node.name.trim() : null;
    let name = named ?? 'Grid';
    if (!named && parentRef) {
      try {
        name = refLabel(state, parentRef);
      } catch {
        name = 'Grid';
      }
    }
    // The grid's other items in the same tree placed by name, as Layers names them.
    const occupants: Partial<Record<ScreenSize, Record<string, string[]>>> = {};
    if (own && node.kind === 'element') {
      for (const id of node.children) {
        const child = frame.tree.nodes[id];
        // Any styled box (text, an image, an element), not a repeat or slot, which render none of their own, nor a placed
        // component, whose placement rules a design reads.
        if (!child || id === at.node.id || child.kind === 'repeat' || child.kind === 'slot' || child.kind === 'instance') continue;
        const childStyles = cascadeStyles(boxLayers(at.walk, frame, child));
        let label = 'Another element';
        try {
          label = refLabel(state, { owner: ref.owner, instancePath: ref.instancePath, nodeId: id });
        } catch {
          // Unnamed: the generic name stands.
        }
        for (const size of SIZES) {
          const v = childStyles[size]?.gridArea;
          // An area for all sizes is kept off phones, as the grid's own areas are.
          const kept = size === 'phone' && v === childStyles.base?.gridArea && wideOnlyStyle('gridArea', v);
          if (typeof v !== 'string' || v.trim() === 'auto' || kept) continue;
          const at_ = (occupants[size] ??= {});
          (at_[v.trim()] ??= []).push(label);
        }
      }
    }
    found = { name, ref: parentRef, sizes, occupants };
    return true;
  });
  return found;
}

/** Whether the element `ref` styles is a direct item of a grid, so its column and row placement does something. */
export function isGridChild(state: ProjectState, ref: ElementRef, scope: StyleScope, look?: EditedLook): boolean {
  return isChildOf(GRID_LAYOUTS, state, ref, scope, look);
}

/** Whether the element `ref` styles is a direct item of a grid or stack, so Order moves it among its neighbours. */
export function isOrderedChild(state: ProjectState, ref: ElementRef, scope: StyleScope, look?: EditedLook): boolean {
  return isChildOf(ORDERED_LAYOUTS, state, ref, scope, look);
}

/**
 * What to ask `isGridChild` about for a node of a design being edited. Edited through a placement on the canvas, it
 * is the box that placement shows; in Component Studio, or in a look (shown on its own), the design's.
 */
export function designGridRef(selection: ElementRef | null, design: OwnerRef, nodeId: string, standalone: boolean): ElementRef {
  if (!standalone && selection?.nodeId === nodeId && selection.instancePath.length === 1) return selection;
  return { owner: design, instancePath: [], nodeId };
}

/**
 * The style controls an item of a grid or stack offers: a design's own list, with a grid item's placement controls and
 * Order added so the first value can be set.
 */
export function withChildProps(allowed: string[] | undefined, gridChild: boolean, orderedChild: boolean): string[] | undefined {
  if (!allowed?.length) return allowed;
  const wanted = [...(gridChild ? GRID_CHILD_PROPS : []), ...(orderedChild ? ['order'] : [])];
  const missing = wanted.filter((p) => !allowed.includes(p));
  return missing.length ? [...allowed, ...missing] : allowed;
}

export interface StyleRowGroup {
  g: StylePropDef['group'];
  /** Every row of the group that means something here. */
  rel: StylePropDef[];
  /** The rows shown while the group is closed. */
  visible: StylePropDef[];
  hidden: number;
}

/**
 * A text element's rows with Text color among its type rows, after Alignment: recolouring a heading is one of the most
 * common edits to text, so it shows at rest rather than tucked in Appearance (#6944). In a state that lists no
 * Alignment, it follows the last type row, or leads where there is none.
 */
export function withTextColor(props: StylePropDef[]): StylePropDef[] {
  const color = props.find((p) => p.id === 'color');
  if (!color) return props;
  const rest = props.filter((p) => p !== color);
  const align = rest.findIndex((p) => p.id === 'textAlign');
  const at = align >= 0 ? align : rest.findLastIndex((p) => p.group === 'typography');
  return rest.toSpliced(at + 1, 0, { ...color, group: 'typography' });
}

/**
 * The inspector's style rows by group, in the order the properties come. A long list shows the common rows of its
 * first two groups, a group of a single row and anything set at any size; the rest are tucked behind their group's own control. A grid
 * item's placement controls always show. Neither they nor Order make a list long or take another group's place among the first two.
 * Multi-column is an advanced group of its own: closed in a short list too until something in it is set, it comes
 * ahead of Appearance whatever order the list names it in.
 */
export function styleRowGroups(
  props: StylePropDef[],
  { relevant, setAnywhere, gridChild }: { relevant: (id: string) => boolean; setAnywhere: (id: string) => boolean; gridChild?: boolean }
): StyleRowGroup[] {
  const promoted = (id: string) => !!gridChild && GRID_CHILD_PROPS.includes(id);
  // What places an item in its parent says nothing about how long the element's own list is.
  const placing = (id: string) => promoted(id) || id === 'order';
  const aside = (p: StylePropDef) => placing(p.id) || p.group === 'multicol';
  const groups = new Map<StylePropDef['group'], StylePropDef[]>();
  for (const p of props) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
  const entries = [...groups.entries()];
  const multicol = entries.findIndex(([g]) => g === 'multicol');
  if (multicol >= 0) {
    const [entry] = entries.splice(multicol, 1);
    const appearance = entries.findIndex(([g]) => g === 'appearance');
    entries.splice(appearance < 0 ? entries.length : appearance, 0, entry);
  }
  const long = props.filter((p) => !aside(p) && relevant(p.id)).length > 10;
  const primary = new Set(
    entries
      .filter(([, list]) => list.some((p) => !aside(p)))
      .slice(0, 2)
      .map(([g]) => g)
  );
  // A list that held no layout control of its own leads with Layout, where its spans are.
  const added = entries.findIndex(([g, list]) => g === 'layout' && list.some((p) => promoted(p.id)) && list.every((p) => placing(p.id)));
  if (added > 0) entries.unshift(...entries.splice(added, 1));
  const tucked = (g: StylePropDef['group'], p: StylePropDef) =>
    (long || g === 'multicol') && !promoted(p.id) && !(primary.has(g) && !p.advanced) && !setAnywhere(p.id);
  return entries
    .map(([g, list]) => {
      const rel = list.filter((p) => relevant(p.id));
      // A group of one row shows it: a heading that hides a single control costs a click to save nothing. Custom CSS
      // stays tucked, its field being a block of code, and so does Multi-column, which few elements ever use.
      const visible = rel.length === 1 && g !== 'custom' && g !== 'multicol' ? rel : rel.filter((p) => !tucked(g, p));
      return { g, rel, visible, hidden: rel.length - visible.length };
    })
    .filter((x) => x.rel.length);
}
