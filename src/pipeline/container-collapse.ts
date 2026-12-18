/**
 * The change that gives a squeezed query container its room (#6920): what Project health's Give it room makes for a
 * CONTAINER_COLLAPSE warning. The box keeps its Query container setting, so the container rules inside it still apply.
 */
import type { Diagnostic } from '@shared/api';
import { linkedPresets } from '@shared/element-presets';
import { treeFor } from '@shared/model';
import type { EditOperation } from '@shared/ops';
import { TABLET_AND_UP, responsiveScopesAt, type ResponsiveScope } from '@shared/responsive-scopes';
import {
  CONTAINER_SCOPES,
  SCREEN_SIZES,
  parseStyleScopeKey,
  type GraphNode,
  type OwnerRef,
  type ProjectState,
  type ResponsiveStyles,
  type ScreenSize
} from '@shared/types';
import { splitTop } from '@shared/styles';
import { lockedAt } from '@engine/locks';
import { childLists } from '@engine/tree';
import { layoutParent, parentNodes, queryContainerCollapse } from './validate';

type RoomProp = 'flexGrow' | 'alignSelf' | 'width' | 'minWidth';
/** The settings that give a box room. */
type Room = Partial<Record<RoomProp, string | number>>;

/** Each setting as it is with nothing set, for a size that must not take another's. */
const UNSET: Record<RoomProp, string | number> = { flexGrow: 0, alignSelf: 'auto', width: 'auto', minWidth: '0' };

/** The style settings that decide a box's width in its parent, and those of the parent that do. */
const PLACED = [
  'containerType',
  'width',
  'minWidth',
  'maxWidth',
  'flexGrow',
  'flexShrink',
  'alignSelf',
  'position',
  'marginInline',
  'marginInlineStart',
  'marginInlineEnd',
  'customCss'
];
const LAYS_OUT = ['layout', 'align', 'justify', 'wrap', 'columns', 'gridTemplate', 'width', 'customCss'];

/**
 * Room for a box its parent sizes by its content: a length of its own, since a share of the parent (100%) gives one
 * sized by the box nothing. Never most of the query container around it, or else of a phone's screen. (One that is
 * squeezed itself gives none, and keeps a warning of its own.)
 */
const OWN_ROOM = 'min(12rem, 40cqi)';

/** Column sizes that come from what is in the column. */
const CONTENT_SIZED = /(^|[\s(,])(auto|min-content|max-content|fit-content)(?![\w-])/;

/** A resting style's value on a screen of one size, as the stylesheet's order has it. */
function valueAt(styles: ResponsiveStyles | undefined, prop: string, size: ScreenSize): unknown {
  let value: unknown;
  for (const scope of responsiveScopesAt(size)) {
    // Column sizes for all sizes are written from tablet up (wideOnlyStyle).
    if (prop === 'gridTemplate' && scope === 'base' && !TABLET_AND_UP.sizes.includes(size)) continue;
    value = (styles?.[scope] as Record<string, unknown> | undefined)?.[prop] ?? value;
  }
  return value;
}

/** The style settings that put a grid's items in other columns than their order does. */
const ORDERED = ['gridArea', 'columnStart', 'columnSpan', 'rowSpan', 'order', 'position', 'hidden', 'customCss'];

/**
 * The size of the column a grid's item sits in, by its place among the items, or null where more than that decides it:
 * an item placed or spanning, a list or slot among them, columns repeated or flowing another way.
 */
function columnOf(grid: GraphNode, nodeId: string, nodes: Readonly<Record<string, GraphNode>>, size: ScreenSize): string | null {
  const styles = (grid as { styles?: ResponsiveStyles }).styles;
  const tracks = splitTop(String(valueAt(styles, 'gridTemplate', size) ?? '').trim(), (ch) => ch === ' ').filter(Boolean);
  const items = childLists(grid).flatMap((l) => l.ids);
  const plain = items.every((id) => {
    const item = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    return item && item.kind !== 'repeat' && item.kind !== 'slot' && !sets((item as { styles?: ResponsiveStyles }).styles, ORDERED);
  });
  if (
    !plain ||
    !items.includes(nodeId) ||
    tracks.some((t) => /^(repeat\(|\[|auto-)/.test(t)) ||
    sets(styles, ['gridAutoFlow', 'gridTemplateAreas'])
  )
    return null;
  return tracks[items.indexOf(nodeId) % tracks.length] ?? null;
}

/** Whether resting styles set any of these, at the scopes given or any. */
const sets = (styles: ResponsiveStyles | undefined, props: readonly string[], scopes?: readonly string[]): boolean =>
  Object.entries(styles ?? {}).some(
    ([key, rule]) =>
      !parseStyleScopeKey(key)?.state &&
      (!scopes || scopes.includes(key)) &&
      props.some((p) => (rule as Record<string, unknown>)?.[p] !== undefined)
  );

const SIZES_WIDTH =
  /(^|[;\s])(all|width|min-width|max-width|inline-size|min-inline-size|max-inline-size|flex|flex-grow|flex-basis|align-self|justify-self|place-self|margin[\w-]*|position|float|display|grid[\w-]*|contain|container|container-type)\s*:/i;
const SETS_LAYOUT =
  /(^|[;\s])(all|display|flex-direction|flex-flow|grid[\w-]*|flex-wrap|align-items|align-content|justify-content|place-items|place-content|justify-items|width|max-width|inline-size)\s*:/i;
/** Whether a box's own custom CSS, at any size, writes what the settings read here would. */
const writes = (styles: ResponsiveStyles | undefined, css: RegExp): boolean =>
  Object.values(styles ?? {}).some((rule) => css.test(String(rule?.customCss ?? '')));

/**
 * What gives the box room on one size of screen: null where it has room or is no query container there, and `unsure`
 * where no one setting is known to.
 */
function roomNeeded(
  own: ResponsiveStyles,
  around: ResponsiveStyles | undefined,
  size: ScreenSize,
  /** The column of a grid it sits in, when known. */ column?: string | null
): Room | null | 'unsure' {
  const mine = (prop: string) => valueAt(own, prop, size);
  const theirs = (prop: string) => valueAt(around, prop, size);
  if (mine('containerType') !== 'inline-size') return null;
  if (['absolute', 'fixed'].includes(String(mine('position')))) return 'unsure';
  if (!/^(auto|0|0px)$/.test(String(mine('minWidth') ?? 'auto').trim())) return null;
  const width = mine('width') ?? 'auto';
  if (width !== 'auto' && width !== 'fit') return null;
  const layout = theirs('layout');
  // Grow shares only what the others leave, which may be nothing: a width to start from, which it can shrink below.
  if (layout === 'row') {
    if (Number(mine('flexGrow') ?? 0) > 0) return null;
    return mine('flexShrink') !== undefined && Number(mine('flexShrink')) === 0 ? 'unsure' : { flexGrow: 1, width: OWN_ROOM };
  }
  const bounded = mine('maxWidth') !== undefined;
  if (layout === 'grid' && CONTENT_SIZED.test(String(theirs('gridTemplate') ?? ''))) {
    if (!column) return 'unsure';
    // An auto column stretches over the room left, unless a share (1fr) takes it or the grid places its columns instead.
    const spare = column === 'auto' && !/\dfr\b/.test(String(theirs('gridTemplate'))) && theirs('justify') === undefined;
    if (spare || !CONTENT_SIZED.test(column)) return width === 'fit' ? 'unsure' : null;
    // A minimum, so a column with more room still fills; with a widest width, a width, which that one still holds to.
    return bounded ? { width: OWN_ROOM } : { minWidth: OWN_ROOM };
  }
  const margins = ['marginInline', 'marginInlineStart', 'marginInlineEnd'].map((prop) => mine(prop) ?? '0');
  const pushed = margins.includes('auto') && layout !== undefined && layout !== 'block';
  const self = mine('alignSelf') ?? 'auto';
  const stretched = layout !== 'stack' || (self === 'auto' ? (theirs('align') ?? 'stretch') : self) === 'stretch';
  // Where its parent already stretches it, only fitting its content keeps it narrow.
  if (stretched && !pushed) return width === 'fit' ? { width: 'auto' } : null;
  // Stretched, a box with a widest width or pushed by its margins would lose its place: it fills from there instead.
  if (pushed || bounded || width === 'fit')
    // A whole width beside a margin of its own would reach past its parent.
    return margins.every((m) => ['auto', '0', '0px', 0].includes(m as string)) ? { width: 'fill' } : 'unsure';
  return { alignSelf: 'stretch' };
}

/**
 * The edits that let the box a CONTAINER_COLLAPSE warning is about take the room its parent gives it: Grow in a
 * horizontal stack, from a width it can shrink below, Stretch in a vertical one and a width in a grid, at the screen sizes the box needs it and no other.
 * Null when they can't be told to settle it, when it is locked, or when the box has its room by now. They can be told
 * only from the two boxes' own settings for screen sizes: not where a container width, custom CSS, a linked style
 * preset or a component's variation has a say in its width too, nor where another tree lays it out, or where it would fill a
 * parent that has no room of its own.
 */
export function containerCollapseFix(state: ProjectState, d: Diagnostic): EditOperation[] | null {
  if (d.code !== 'CONTAINER_COLLAPSE' || !d.owner || !d.nodeId) return null;
  const owner = d.owner as OwnerRef;
  const tree = treeFor(state, owner);
  const node = tree && Object.hasOwn(tree.nodes, d.nodeId) ? tree.nodes[d.nodeId] : undefined;
  if (!tree || node?.kind !== 'element' || lockedAt(tree, node.id)) return null;
  const parentOf = parentNodes(tree);
  if (!queryContainerCollapse(node, parentOf)) return null;
  const parent = layoutParent(node, parentOf);
  // In a component's slot, or at the top of its design, what lays the box out is in another tree.
  if (parent ? parent.kind !== 'element' : owner.kind === 'component') return null;
  const around = parent?.kind === 'element' ? parent.styles : undefined;
  if (writes(node.styles, SIZES_WIDTH) || writes(around, SETS_LAYOUT)) return null;
  const axes = owner.kind === 'component' ? Object.values(state.components[owner.id]?.variantAxes ?? {}) : [];
  const options = axes.flatMap((axis) => Object.values(axis.options));
  for (const [box, props] of [
    [node, PLACED],
    [parent, LAYS_OUT]
  ] as const) {
    if (!box) continue;
    if (sets((box as { styles?: ResponsiveStyles }).styles, props, CONTAINER_SCOPES)) return null;
    if (linkedPresets(state.tokens, box).some((p) => sets({ base: p.preset.styles }, props))) return null;
    if (options.some((o) => sets(o.styles?.[box.id], props))) return null;
  }

  const styles: ResponsiveStyles = structuredClone(node.styles ?? {});
  const changed = new Map<string, EditOperation>();
  const set = (scope: ResponsiveScope, property: RoomProp, value: string | number | null) => {
    const { [property]: _was, ...rest } = (styles[scope] ?? {}) as Record<string, unknown>;
    styles[scope] = (value === null ? rest : { ...rest, [property]: value }) as ResponsiveStyles[ResponsiveScope];
    changed.set(`${scope}|${property}`, { type: 'node.setStyle', owner, nodeId: node.id, scope, property, value });
  };
  const shownAt = (size: ScreenSize, prop: RoomProp) => (valueAt(styles, prop, size) as string | number | undefined) ?? UNSET[prop];

  const needAt = (size: ScreenSize) => roomNeeded(styles, around, size, parent && columnOf(parent, node.id, tree.nodes, size));
  const needs: (Room | null)[] = [];
  for (const size of SCREEN_SIZES) {
    const need = needAt(size);
    if (need === 'unsure') return null;
    needs.push(need);
  }
  if (needs.every((n) => n === null)) return null;
  // Filling a parent is room only where it, or what it fills, is wider than its content.
  const narrow = (n: GraphNode | undefined, size: ScreenSize, hops = 0): boolean => {
    if (n?.kind !== 'element' || hops > 50) return false;
    const above = layoutParent(n, parentOf);
    const aboveStyles = above?.kind === 'element' ? above.styles : undefined;
    if (roomNeeded({ ...n.styles, base: { ...n.styles?.base, containerType: 'inline-size' } }, aboveStyles, size) !== null) return true;
    const width = valueAt(n.styles, 'width', size) ?? 'auto';
    return (width === 'auto' || width === 'fill') && narrow(above, size, hops + 1);
  };
  if (SCREEN_SIZES.some((size, i) => needs[i] && !Object.values(needs[i]!).includes(OWN_ROOM) && narrow(parent, size))) return null;
  for (const prop of Object.keys(UNSET) as RoomProp[]) {
    const given = needs.map((n) => n?.[prop]);
    const value = given.find((v) => v !== undefined);
    if (value === undefined) continue;
    // Each size as it is to be.
    const wanted = SCREEN_SIZES.map((size, i) => given[i] ?? shownAt(size, prop));
    // All sizes takes it when each size needs it, or has a value of its own that stays.
    const keepsOwn = (size: ScreenSize) =>
      SCREEN_SIZES.some(
        (scope, i) => responsiveScopesAt(size).includes(scope) && given[i] === undefined && styles[scope]?.[prop] !== undefined
      );
    if (SCREEN_SIZES.every((size, i) => (given[i] === undefined ? keepsOwn(size) : given[i] === value))) {
      set('base', prop, value);
      for (const [i, size] of SCREEN_SIZES.entries())
        if (given[i] !== undefined && styles[size]?.[prop] !== undefined) set(size, prop, null);
    }
    // Written narrowest first: Desktop's rules reach a Wide screen, which keeps its own.
    for (const [i, size] of SCREEN_SIZES.entries()) if (shownAt(size, prop) !== wanted[i]) set(size, prop, wanted[i]);
  }

  const settled = SCREEN_SIZES.every((size) => needAt(size) === null);
  return settled && !queryContainerCollapse({ ...node, styles }, parentOf) ? [...changed.values()] : null;
}
