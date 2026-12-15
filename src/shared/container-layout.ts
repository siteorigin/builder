/**
 * Quick restructuring of a container (#4898): switch it between a Stack, a Row and a Grid with what it holds kept, and
 * on a grid whose items sit side by side as its columns, add a column, take an empty one away, or swap two neighbours.
 * Each action is planned here as one batch of operations, so it is one change and one Undo, the same from the canvas's
 * menu and the Inspector's Layout header.
 *
 * A grid's columns are read size by size from its own resting styles and its items': at each wide size (tablet,
 * desktop) the items either span tracks that they fill in one row, or sit one to a track. A grid placed any other way
 * (lines, areas, row spans, an order of their own, as-many-as-fit tracks, column sizes or counts for one container
 * width, items wrapping onto a second row on desktops, a design's looks styling it) is offered the switch alone, since a
 * column added or removed there could land anywhere.
 */
import { RESPONSIVE_SCOPES, responsiveScopesAt } from './responsive-scopes';
import type { EditOperation } from '@shared/ops';
import type {
  ComponentDefinition,
  ElementNode,
  GraphNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  ResponsiveStyles,
  StyleProps,
  StyleValue
} from '@shared/types';
import { CONTAINER_SCOPES } from '@shared/types';
import { newId } from '@shared/ids';
import { treeFor } from '@shared/model';
import { readTrackList, writeTrackList, type TrackList } from '@shared/grid-tracks';

/** What a container can be switched to. */
export type ContainerKind = 'stack' | 'row' | 'grid';

export const CONTAINER_NAMES: Record<ContainerKind, string> = { stack: 'Stack', row: 'Row', grid: 'Grid' };

/** One quick change to a container's structure. A swap names the two neighbouring columns that change places. */
export type LayoutAction =
  | { kind: 'switch'; to: ContainerKind }
  | { kind: 'addColumn' }
  | { kind: 'removeColumn'; childId: string }
  | { kind: 'swapColumns'; leftId: string; rightId: string };

/** What a container offers: the kinds it can switch to, and its column actions when its items are its columns. */
export interface LayoutOffers {
  /** Its layout now (for all sizes): a Stack, Row or Grid, or `block` (flow) for anything else. */
  current: ContainerKind | 'block';
  switchTo: ContainerKind[];
  columns: {
    add: boolean;
    /** The empty column Remove takes away (the last empty one), if any. */
    remove: string | null;
    /** Each pair of neighbouring columns a swap can exchange, in order. */
    swaps: Array<[string, string]>;
  } | null;
}

/** The sizes that lay a grid's columns side by side: tablet and desktop, whose rules reach wide screens too. */
type Wide = 'tablet' | 'desktop';
const RESTING = [...RESPONSIVE_SCOPES, ...CONTAINER_SCOPES] as const;
const WIDE: Wide[] = ['tablet', 'desktop'];
/** A grid's own track settings, which mean nothing to a Stack or Row. */
const GRID_TRACK_PROPS = [
  'columns',
  'gridTemplate',
  'gridTemplateRows',
  'gridTemplateAreas',
  'gridAutoFlow',
  'gridAutoRows',
  'gridAutoColumns'
];
/** A grid item placed by line, area, rows or an order of its own, which adding, removing or swapping columns can't follow. */
const PLACED_ITEM_PROPS = ['columnStart', 'gridArea', 'rowSpan', 'order'];
/** The tags a new column (a Stack, a `div`) can't go into: text, or a list that holds only its own items. */
const NO_COLUMN_TAGS = new Set(['span', 'p', 'summary', 'ul', 'ol', 'dl']);
/** Children a new column can't sit beside: a list's items, a description list's terms. */
const LISTED_TAGS = new Set(['li', 'dt', 'dd']);
/**
 * Containers whose caption, summary or legend has a place of its own, which a column moved or added beside it could
 * take (a `details` lays its body out in a box of the browser's, so columns added there aren't the grid's either).
 */
const CAPTIONED_TAGS = new Set(['figure', 'details', 'fieldset']);
const MAX_COLUMNS = 12;

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

const stored = (styles: ResponsiveStyles | undefined, scope: string, prop: string): StyleValue | undefined => {
  const bucket = own(styles as Record<string, StyleProps | undefined> | undefined, scope);
  return bucket ? own(bucket as Record<string, StyleValue | undefined>, prop) : undefined;
};

/** A whole number from a stored count or span, or null for anything else (a token, `full`, text). */
const count = (v: StyleValue | undefined): number | null => {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
};

/** What `prop` is at one screen size: the value of the widest of the sizes reaching it that sets one, else All sizes'. */
const atSize = (styles: ResponsiveStyles | undefined, size: 'phone' | Wide | 'wide', prop: string) =>
  responsiveScopesAt(size).reduce<StyleValue | undefined>((v, s) => stored(styles, s, prop) ?? v, undefined);

/** How many tracks a grid lays at one screen size (one when nothing says). */
const tracksAt = (styles: ResponsiveStyles | undefined, size: 'phone' | Wide | 'wide') => count(atSize(styles, size, 'columns')) ?? 1;

/** The editable container `nodeId` names in `owner`'s tree, or null when it is not a plain element container. */
function containerAt(state: ProjectState, owner: OwnerRef, nodeId: string): { tree: NodeTree; node: ElementNode } | null {
  const tree = treeFor(state, owner);
  const node = own(tree?.nodes, nodeId);
  if (!tree || node?.kind !== 'element' || node.carousel) return null;
  return { tree, node };
}

/** The design being edited, when `owner` is one. */
const designOf = (state: ProjectState, owner: OwnerRef): ComponentDefinition | undefined =>
  owner.kind === 'component' ? own(state.components, owner.id) : undefined;

/** Whether a design's looks (its variant options) style the node: what they set wins over its own styles on placements. */
const lookStyled = (def: ComponentDefinition | undefined, nodeId: string) =>
  Object.values(def?.variantAxes ?? {}).some((axis) => Object.values(axis.options).some((o) => own(o.styles, nodeId) !== undefined));

/** A container's layout, as its styles for all sizes set it. */
export function containerKind(node: ElementNode): ContainerKind | 'block' {
  const v = stored(node.styles, 'base', 'layout');
  return v === 'stack' || v === 'row' || v === 'grid' ? v : 'block';
}

/** Whether a container's layout is set for one size or container width too, over its layout for all sizes. */
const layoutPerSize = (node: ElementNode) => RESTING.some((s) => s !== 'base' && stored(node.styles, s, 'layout') !== undefined);

/**
 * How a grid's items make its columns: one fixed track each (`template`), or at each wide size spanning tracks they
 * fill in one row (`spanSizes`) or one to a track.
 */
type ColumnModel = { ids: string[]; template: TrackList | null; spanSizes: Wide[] };

/** The styles that place a grid item: its own, or for a placement its root's overrides. */
const itemStyles = (k: GraphNode | undefined): ResponsiveStyles | undefined =>
  k?.kind === 'instance' ? own(k.overrides, 'root') : (k as { styles?: ResponsiveStyles } | undefined)?.styles;

/** How a grid's items make its columns, or null when they don't in a way a column action can follow. */
function columnModel(state: ProjectState, owner: OwnerRef, tree: NodeTree, node: ElementNode): ColumnModel | null {
  if (containerKind(node) !== 'grid' || layoutPerSize(node) || CAPTIONED_TAGS.has(node.tag as string)) return null;
  const ids = node.children;
  const kids = ids.map((id) => own(tree.nodes, id));
  // A list or slot shows any number of items; a placement's own design can place its root where these styles can't see.
  if (!ids.length || kids.some((k) => !k || k.kind === 'repeat' || k.kind === 'slot' || k.kind === 'instance')) return null;
  const def = designOf(state, owner);
  if (lookStyled(def, node.id) || ids.some((id) => lookStyled(def, id))) return null;
  const styles = node.styles;
  for (const s of RESTING) for (const p of ['gridTemplateAreas', 'gridAutoFlow']) if (stored(styles, s, p) !== undefined) return null;
  // Tracks for one container width, or column sizes for one screen size, are not ones a column action can read.
  for (const s of CONTAINER_SCOPES) if (stored(styles, s, 'columns') !== undefined) return null;
  if (RESTING.some((s) => s !== 'base' && stored(styles, s, 'gridTemplate') !== undefined)) return null;
  for (const k of kids)
    for (const s of RESTING) {
      if (PLACED_ITEM_PROPS.some((p) => stored(itemStyles(k), s, p) !== undefined)) return null;
      // A span for phones or one container width is a placement of its own.
      if (s !== 'base' && s !== 'tablet' && s !== 'desktop' && stored(itemStyles(k), s, 'columnSpan') !== undefined) return null;
    }
  const spanned = kids.some((k) =>
    (['base', 'tablet', 'desktop'] as const).some((s) => stored(itemStyles(k), s, 'columnSpan') !== undefined)
  );
  // A column count of Wide's own under spans set for narrower sizes is a placement no column action can follow.
  if (spanned && stored(styles, 'wide', 'columns') !== undefined) return null;
  const template = stored(styles, 'base', 'gridTemplate');
  if (template !== undefined) {
    if (spanned || typeof template !== 'string') return null;
    const tracks = readTrackList(template, 'columns');
    // Each item has its own track: fixed tracks, as many as there are items.
    if (!tracks || tracks.autoFit || tracks.tracks.length !== ids.length) return null;
    return { ids, template: tracks, spanSizes: [] };
  }
  // At each wide size the spans fill one row of the grid's tracks, or there are none and each item takes a track.
  const spanSizes: Wide[] = [];
  for (const size of WIDE) {
    const spans = kids.map((k) => atSize(itemStyles(k), size, 'columnSpan'));
    if (spans.every((v) => v === undefined)) continue;
    const n = spans.map(count);
    if (n.some((v) => v === null) || n.reduce((a, b) => a! + b!, 0) !== tracksAt(styles, size)) return null;
    spanSizes.push(size);
  }
  // On desktops the columns sit side by side in one row.
  if (!spanSizes.includes('desktop') && tracksAt(styles, 'desktop') < ids.length) return null;
  return { ids, template: null, spanSizes };
}

/**
 * Whether a grid item is an empty column, one that taking away loses nothing: a plain container holding nothing, that
 * no placement styles as a part and no look of the design styles.
 */
function emptyColumn(state: ProjectState, owner: OwnerRef, n: GraphNode | undefined): boolean {
  if (
    n?.kind !== 'element' ||
    n.children.length ||
    n.link !== undefined ||
    n.action !== undefined ||
    n.anchor !== undefined ||
    n.ariaLabel !== undefined ||
    n.dataAttributes !== undefined ||
    n.when !== undefined ||
    n.unless !== undefined ||
    n.locked
  )
    return false;
  const def = designOf(state, owner);
  return !Object.values(def?.parts ?? {}).some((p) => p.nodeId === n.id) && !lookStyled(def, n.id);
}

const styleOf = (tree: NodeTree, id: string): ResponsiveStyles | undefined => itemStyles(own(tree.nodes, id));

/** A column's span at a wide size its items span tracks at. */
const spanAt = (tree: NodeTree, id: string, size: Wide) => count(atSize(styleOf(tree, id), size, 'columnSpan')) ?? 0;

/**
 * The column Add column shares its tracks with, where the items span tracks: the widest (by desktop, else tablet, the
 * first of equals) of those wide enough to split at every size they span at. Undefined when the items don't span
 * tracks; null when none can split.
 */
function splitColumn(tree: NodeTree, model: ColumnModel): string | null | undefined {
  if (!model.spanSizes.length) return undefined;
  const by = model.spanSizes.includes('desktop') ? 'desktop' : 'tablet';
  let best: string | null = null;
  for (const id of model.ids)
    if (model.spanSizes.every((s) => spanAt(tree, id, s) >= 2) && (!best || spanAt(tree, id, by) > spanAt(tree, best, by))) best = id;
  return best;
}

/**
 * The wide sizes whose items sit one to a track, and how many tracks each lays. Wide counts with a column count of its
 * own: otherwise Desktop's reaches it, and changes with it.
 */
const evenSizes = (node: ElementNode, model: ColumnModel) =>
  model.template
    ? []
    : [
        ...WIDE.filter((s) => !model.spanSizes.includes(s)),
        ...(stored(node.styles, 'wide', 'columns') !== undefined ? (['wide'] as const) : [])
      ].map((s) => [s, tracksAt(node.styles, s)] as const);

/** Whether Add column can add one: room for one more track where every column has its own, and a tag a Stack can go in. */
function addable(tree: NodeTree, node: ElementNode, model: ColumnModel): boolean {
  if (typeof node.tag !== 'string' || NO_COLUMN_TAGS.has(node.tag)) return false;
  if (model.ids.some((id) => LISTED_TAGS.has((own(tree.nodes, id) as { tag?: unknown } | undefined)?.tag as string))) return false;
  const n = model.ids.length;
  if (model.template) return n < MAX_COLUMNS;
  if (evenSizes(node, model).some(([, t]) => t === n && n >= MAX_COLUMNS)) return false;
  return splitColumn(tree, model) !== null;
}

/** What a container offers, or null when it is not one these actions can change. */
export function layoutOffers(state: ProjectState, owner: OwnerRef, nodeId: string): LayoutOffers | null {
  const at = containerAt(state, owner, nodeId);
  if (!at) return null;
  const current = containerKind(at.node);
  // A layout set for one size too is offered whole again, which makes it the same at every size.
  const switchTo = (['stack', 'row', 'grid'] as const).filter((k) => k !== current || layoutPerSize(at.node));
  const model = columnModel(state, owner, at.tree, at.node);
  if (!model) return { current, switchTo, columns: null };
  const { ids } = model;
  const empty = ids.length > 1 ? ([...ids].reverse().find((id) => emptyColumn(state, owner, own(at.tree.nodes, id))) ?? null) : null;
  const swaps = ids.slice(1).map((id, i): [string, string] => [ids[i], id]);
  return { current, switchTo, columns: { add: addable(at.tree, at.node, model), remove: empty, swaps } };
}

const setStyle = (owner: OwnerRef, nodeId: string, scope: string, property: string, value: StyleValue | null): EditOperation =>
  ({ type: 'node.setStyle', owner, nodeId, scope, property, value }) as EditOperation;

/** A new empty column: a Stack named for its place, starting with `startStyles`. */
function newColumn(owner: OwnerRef, parentId: string, index: number, name: string, startStyles?: ResponsiveStyles): EditOperation[] {
  const id = newId('n');
  return [
    {
      type: 'node.insert',
      newNodeId: id,
      owner,
      parentId,
      index,
      primitive: 'stack',
      ...(startStyles && Object.keys(startStyles).length ? { startStyles: startStyles as Record<string, Record<string, StyleValue>> } : {})
    } as EditOperation,
    { type: 'node.rename', owner, nodeId: id, name }
  ];
}

/**
 * The operations for `action` on the container `nodeId`, as one batch, or why it can't be done: planned on the project
 * as it is now, so a column filled, or columns moved, since a menu opened are left as they are.
 */
export function layoutActionOps(state: ProjectState, owner: OwnerRef, nodeId: string, action: LayoutAction): EditOperation[] | string {
  const at = containerAt(state, owner, nodeId);
  if (!at) return 'Only a Stack, Row, Grid or Container can be restructured.';
  const { tree, node } = at;
  if (action.kind === 'switch') return switchOps(tree, owner, node, action.to);
  const model = columnModel(state, owner, tree, node);
  if (!model) return 'This grid’s items aren’t laid out as columns side by side, so its columns can’t be changed here.';
  const { ids } = model;
  const n = ids.length;
  const ops: EditOperation[] = [];
  if (action.kind === 'swapColumns') {
    const i = ids.indexOf(action.leftId);
    if (i < 0 || ids[i + 1] !== action.rightId) return 'Those columns are no longer side by side in this grid.';
    // The document order changes, so reading and keyboard order follow what is seen, and each keeps its own span.
    ops.push({ type: 'node.move', owner, nodeId: ids[i + 1], parentId: node.id, index: i });
    if (model.template) {
      const tracks = [...model.template.tracks];
      [tracks[i], tracks[i + 1]] = [tracks[i + 1], tracks[i]];
      ops.push(setStyle(owner, node.id, 'base', 'gridTemplate', writeTrackList({ ...model.template, tracks })));
    }
    return ops;
  }
  if (action.kind === 'addColumn') {
    if (!addable(tree, node, model)) return 'This grid has no room for another column.';
    const name = `Column ${n + 1}`;
    if (model.template) {
      const tracks = [...model.template.tracks, { kind: 'size' as const, size: '1fr' }];
      return [
        ...newColumn(owner, node.id, n, name),
        setStyle(owner, node.id, 'base', 'gridTemplate', writeTrackList({ ...model.template, tracks }))
      ];
    }
    // Where the items span tracks, the widest shares its tracks with the new column beside it, so the row stays full;
    // where they take a track each, every size showing them all side by side gets one more track.
    const split = splitColumn(tree, model);
    const start: ResponsiveStyles = {};
    for (const s of model.spanSizes) {
      const span = spanAt(tree, split!, s);
      ops.push(setStyle(owner, split!, s, 'columnSpan', String(Math.ceil(span / 2))));
      start[s] = { columnSpan: String(Math.floor(span / 2)) };
    }
    for (const [s, t] of evenSizes(node, model)) if (t === n) ops.push(setStyle(owner, node.id, s, 'columns', n + 1));
    return [...newColumn(owner, node.id, split ? ids.indexOf(split) + 1 : n, name, start), ...ops];
  }
  // Remove an empty column.
  const i = ids.indexOf(action.childId);
  if (i < 0) return 'That column is no longer in this grid.';
  if (!emptyColumn(state, owner, own(tree.nodes, action.childId))) return 'That column isn’t empty any more, so it stays.';
  if (n < 2) return 'A grid keeps at least one column.';
  ops.push({ type: 'node.remove', owner, nodeId: action.childId });
  // A phone showing every column side by side gets one track fewer.
  if (tracksAt(node.styles, 'phone') === n) ops.push(setStyle(owner, node.id, 'phone', 'columns', n - 1));
  if (model.template) {
    const tracks = model.template.tracks.filter((_, j) => j !== i);
    return [...ops, setStyle(owner, node.id, 'base', 'gridTemplate', writeTrackList({ ...model.template, tracks }))];
  }
  // Its tracks go to the column before it (or after, for the first), so the row stays full; a size showing every
  // column side by side gets one track fewer.
  const into = ids[i === 0 ? 1 : i - 1];
  for (const s of model.spanSizes)
    ops.push(setStyle(owner, into, s, 'columnSpan', String(spanAt(tree, into, s) + spanAt(tree, action.childId, s))));
  for (const [s, t] of evenSizes(node, model)) if (t === n) ops.push(setStyle(owner, node.id, s, 'columns', n - 1));
  return ops;
}

/**
 * Switch a container to a Stack, Row or Grid for every size, keeping what it holds as it is. What only the old layout
 * used goes with it: a grid's tracks for a Stack or Row, wrapping for a Stack or Grid. A Row wraps, as Insert's does,
 * unless the container already says. A new Grid gets one column on phones, and at each wider size the tracks its items
 * span there (a split switched back), twelve where they are pinned to lines, or else up to two on tablets and three on
 * desktops.
 */
function switchOps(tree: NodeTree, owner: OwnerRef, node: ElementNode, to: ContainerKind): EditOperation[] | string {
  if (containerKind(node) === to && !layoutPerSize(node)) return `It is already a ${CONTAINER_NAMES[to]}.`;
  const styles = node.styles;
  const ops: EditOperation[] = [];
  if (containerKind(node) !== to) ops.push(setStyle(owner, node.id, 'base', 'layout', to));
  const clear = (prop: string) => {
    for (const s of RESTING)
      if ((s !== 'base' || prop !== 'layout') && stored(styles, s, prop) !== undefined) ops.push(setStyle(owner, node.id, s, prop, null));
  };
  clear('layout');
  if (to !== 'grid') GRID_TRACK_PROPS.forEach(clear);
  if (to !== 'row') clear('wrap');
  else if (stored(styles, 'base', 'wrap') === undefined) ops.push(setStyle(owner, node.id, 'base', 'wrap', true));
  const sized = RESTING.some((s) => stored(styles, s, 'gridTemplate') !== undefined);
  if (to === 'grid' && containerKind(node) !== 'grid' && !sized) {
    const n = Math.max(1, node.children.length);
    if (stored(styles, 'base', 'columns') === undefined) ops.push(setStyle(owner, node.id, 'base', 'columns', 1));
    for (const size of WIDE) {
      if (stored(styles, size, 'columns') !== undefined) continue;
      const spans = node.children.map((id) => count(atSize(styleOf(tree, id), size, 'columnSpan')));
      const total = spans.every((v) => v !== null) ? spans.reduce((a, b) => a! + b!, 0)! : 0;
      // Items all pinned to numbered lines there need every track of the twelve they were placed on.
      const lined = node.children.every((id) => count(atSize(styleOf(tree, id), size, 'columnStart')) !== null);
      const tracks = lined ? MAX_COLUMNS : spans.length && total && total <= MAX_COLUMNS ? total : Math.min(n, size === 'tablet' ? 2 : 3);
      if (tracks > 1) ops.push(setStyle(owner, node.id, size, 'columns', tracks));
    }
  }
  return ops;
}

/**
 * What else changes when a grid gets new column sizes for all sizes (#6505). A grid whose items span tracks that they
 * fill in one row (a 7 / 5 split's twelve) keeps those spans when column sizes such as Equal halves replace its
 * tracks, and spans wider than the new tracks push each item onto a row of its own. Where the new sizes give each item
 * a fixed track of its own, the items' spans are cleared in the same batch, so the items sit side by side one to a
 * track and Undo takes the whole change back. Anything else (as-many-as-fit tracks, Match site grid, more or fewer
 * tracks than items, a grid a column action can't read) changes the column sizes alone.
 */
export function columnSizesOps(state: ProjectState, owner: OwnerRef, nodeId: string, value: StyleValue | null): EditOperation[] {
  if (typeof value !== 'string') return [];
  const at = containerAt(state, owner, nodeId);
  if (!at) return [];
  const model = columnModel(state, owner, at.tree, at.node);
  if (!model?.spanSizes.length) return [];
  const tracks = readTrackList(value, 'columns');
  if (!tracks || tracks.autoFit || tracks.tracks.length !== model.ids.length) return [];
  const ops: EditOperation[] = [];
  for (const id of model.ids)
    for (const s of ['base', 'tablet', 'desktop'] as const)
      if (stored(styleOf(at.tree, id), s, 'columnSpan') !== undefined) ops.push(setStyle(owner, id, s, 'columnSpan', null));
  return ops;
}
