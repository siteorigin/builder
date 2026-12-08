/**
 * Quick restructuring of a container (#4898): switch it between a Stack, a Row and a Grid with what it holds kept, and
 * on a grid whose items sit side by side as its columns, add a column, take an empty one away, or swap their order.
 * Each action is planned here as one batch of operations, so it is one change and one Undo, the same from the canvas's
 * menu and the Inspector's Layout header.
 *
 * Only a container's own resting styles are read and written (all sizes, phone, tablet, desktop); a grid whose
 * columns are placed some other way (lines, areas, row spans, as-many-as-fit tracks, sizes set per screen size) is
 * offered the switch alone, since a column added or removed there could land anywhere.
 */
import type { EditOperation } from '@shared/ops';
import type { ElementNode, GraphNode, NodeTree, OwnerRef, ProjectState, ResponsiveStyles, StyleProps, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES } from '@shared/types';
import { newId } from '@shared/ids';
import { treeFor } from '@shared/model';
import { readTrackList, writeTrackList, type TrackList } from '@shared/grid-tracks';

/** What a container can be switched to. */
export type ContainerKind = 'stack' | 'row' | 'grid';

export const CONTAINER_NAMES: Record<ContainerKind, string> = { stack: 'Stack', row: 'Row', grid: 'Grid' };

/** One quick change to a container's structure. */
export type LayoutAction =
  { kind: 'switch'; to: ContainerKind } | { kind: 'addColumn' } | { kind: 'removeColumn'; childId: string } | { kind: 'swapColumns' };

/** What a container offers: the kinds it can switch to, and its column actions when its items are its columns. */
export interface LayoutOffers {
  /** Its layout now: a Stack, Row or Grid, or `block` (flow) for anything else. */
  current: ContainerKind | 'block';
  switchTo: ContainerKind[];
  columns: {
    add: boolean;
    /** The empty column Remove takes away (the last empty one), if any. */
    remove: string | null;
    /** How many columns a swap reorders: two swap places, more go in reverse order. */
    swap: number;
  } | null;
}

const RESTING = ['base', 'phone', 'tablet', 'desktop', ...CONTAINER_SCOPES] as const;
const WIDE = ['tablet', 'desktop'] as const;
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
/** A grid item placed by line, area or rows, which adding or removing a column can't follow. */
const PLACED_ITEM_PROPS = ['columnStart', 'gridArea', 'rowSpan'];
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

/** What `prop` is at a wide size: its own value there, else the one for all sizes. */
const atSize = (styles: ResponsiveStyles | undefined, size: 'tablet' | 'desktop', prop: string) =>
  stored(styles, size, prop) ?? stored(styles, 'base', prop);

/** The editable container `nodeId` names in `owner`'s tree, or null when it is not a plain element container. */
function containerAt(state: ProjectState, owner: OwnerRef, nodeId: string): { tree: NodeTree; node: ElementNode } | null {
  const tree = treeFor(state, owner);
  const node = own(tree?.nodes, nodeId);
  if (!tree || node?.kind !== 'element' || node.carousel) return null;
  return { tree, node };
}

/** A container's layout, as its styles for all sizes set it. */
export function containerKind(node: ElementNode): ContainerKind | 'block' {
  const v = stored(node.styles, 'base', 'layout');
  return v === 'stack' || v === 'row' || v === 'grid' ? v : 'block';
}

/** How a grid's items make its columns: side by side in even tracks, by span across a set of tracks, or by sizes. */
type ColumnModel =
  | { kind: 'even'; ids: string[] }
  | { kind: 'span'; ids: string[]; scopes: Array<'base' | 'tablet' | 'desktop'> }
  | { kind: 'template'; ids: string[]; tracks: TrackList };

/**
 * How a grid's items make its columns, or null when they don't in a way a column action can follow: an item that is a
 * list or slot (any number of items), placed by line, area or rows; tracks filled densely, named as areas, sized per
 * screen size or as many as fit; or spans that leave a row part-filled.
 */
function columnModel(tree: NodeTree, node: ElementNode): ColumnModel | null {
  if (containerKind(node) !== 'grid') return null;
  const ids = node.children;
  const kids = ids.map((id) => own(tree.nodes, id));
  if (!ids.length || kids.some((k) => !k || k.kind === 'repeat' || k.kind === 'slot')) return null;
  const styles = node.styles;
  // A layout per screen size beyond the one for all sizes is not one a column action can read.
  if (RESTING.some((s) => s !== 'base' && stored(styles, s, 'layout') !== undefined)) return null;
  for (const s of RESTING) for (const p of ['gridTemplateAreas', 'gridAutoFlow']) if (stored(styles, s, p) !== undefined) return null;
  const itemStyles = (k: GraphNode | undefined) => (k as { styles?: ResponsiveStyles } | undefined)?.styles;
  for (const k of kids)
    for (const s of RESTING) {
      if (PLACED_ITEM_PROPS.some((p) => stored(itemStyles(k), s, p) !== undefined)) return null;
      // A span for phones or one container width is a placement of its own.
      if (s !== 'base' && s !== 'tablet' && s !== 'desktop' && stored(itemStyles(k), s, 'columnSpan') !== undefined) return null;
    }
  const template = stored(styles, 'base', 'gridTemplate');
  if (RESTING.some((s) => s !== 'base' && stored(styles, s, 'gridTemplate') !== undefined)) return null;
  const spanScopes = (['base', 'tablet', 'desktop'] as const).filter((s) =>
    kids.some((k) => stored(itemStyles(k), s, 'columnSpan') !== undefined)
  );
  if (template !== undefined) {
    if (spanScopes.length || typeof template !== 'string') return null;
    const tracks = readTrackList(template, 'columns');
    // Each item has its own track: fixed tracks, as many as there are items.
    if (!tracks || tracks.autoFit || tracks.tracks.length !== ids.length) return null;
    return { kind: 'template', ids, tracks };
  }
  if (!spanScopes.length) return { kind: 'even', ids };
  // Spans fill one row at each wide size they apply at: every item spans a count, together the grid's tracks.
  let complete = false;
  for (const size of WIDE) {
    const spans = kids.map((k) => atSize(itemStyles(k), size, 'columnSpan'));
    if (spans.every((v) => v === undefined)) continue;
    const n = spans.map(count);
    const tracks = count(atSize(styles, size, 'columns'));
    if (n.some((v) => v === null) || tracks === null || n.reduce((a, b) => a! + b!, 0) !== tracks) return null;
    if (size === 'desktop') complete = true;
  }
  return complete ? { kind: 'span', ids, scopes: spanScopes } : null;
}

/** Whether a grid item is an empty column, one that taking away loses nothing: a plain container holding nothing. */
function emptyColumn(n: GraphNode | undefined): boolean {
  return (
    n?.kind === 'element' &&
    !n.children.length &&
    n.link === undefined &&
    n.action === undefined &&
    n.anchor === undefined &&
    n.ariaLabel === undefined &&
    n.when === undefined &&
    n.unless === undefined &&
    !n.locked
  );
}

/** The widest column by its desktop span (the first of equals), which Add column splits, if every size can split it. */
function splitColumn(tree: NodeTree, model: Extract<ColumnModel, { kind: 'span' }>): string | null {
  let best: string | null = null;
  let width = 0;
  for (const id of model.ids) {
    const w = count(atSize(styleOf(tree, id), 'desktop', 'columnSpan')) ?? 0;
    if (w > width) [best, width] = [id, w];
  }
  if (!best) return null;
  const styles = styleOf(tree, best);
  return model.scopes.every((s) => {
    const v = stored(styles, s, 'columnSpan');
    return v === undefined || (count(v) ?? 0) >= 2;
  })
    ? best
    : null;
}

const styleOf = (tree: NodeTree, id: string): ResponsiveStyles | undefined =>
  (own(tree.nodes, id) as { styles?: ResponsiveStyles } | undefined)?.styles;

/** What a container offers, or null when it is not one these actions can change. */
export function layoutOffers(state: ProjectState, owner: OwnerRef, nodeId: string): LayoutOffers | null {
  const at = containerAt(state, owner, nodeId);
  if (!at) return null;
  const current = containerKind(at.node);
  const switchTo = (['stack', 'row', 'grid'] as const).filter((k) => k !== current);
  const model = columnModel(at.tree, at.node);
  if (!model) return { current, switchTo, columns: null };
  const n = model.ids.length;
  const empty = [...model.ids].reverse().find((id) => emptyColumn(own(at.tree.nodes, id))) ?? null;
  const add =
    model.kind === 'span'
      ? splitColumn(at.tree, model) !== null
      : model.kind === 'template'
        ? n < MAX_COLUMNS
        : n < MAX_COLUMNS && (count(atSize(at.node.styles, 'desktop', 'columns')) ?? 1) >= n;
  return { current, switchTo, columns: { add, remove: n > 1 ? empty : null, swap: n > 1 ? n : 0 } };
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
 * as it is now, so a column filled since a menu opened is not taken away.
 */
export function layoutActionOps(state: ProjectState, owner: OwnerRef, nodeId: string, action: LayoutAction): EditOperation[] | string {
  const at = containerAt(state, owner, nodeId);
  if (!at) return 'Only a Stack, Row, Grid or Container can be restructured.';
  const { tree, node } = at;
  if (action.kind === 'switch') return switchOps(tree, owner, node, action.to);
  const model = columnModel(tree, node);
  if (!model) return 'This grid’s items aren’t laid out as columns side by side, so its columns can’t be changed here.';
  const n = model.ids.length;
  const ops: EditOperation[] = [];
  if (action.kind === 'swapColumns') {
    if (n < 2) return 'There is only one column.';
    // Two swap places; more go in reverse order: each moved to the front in turn. The document order changes, so
    // reading and keyboard order follow what is seen, and each column keeps its own span.
    for (const id of model.ids.slice(1)) ops.push({ type: 'node.move', owner, nodeId: id, parentId: node.id, index: 0 });
    if (model.kind === 'template')
      ops.push(
        setStyle(owner, node.id, 'base', 'gridTemplate', writeTrackList({ ...model.tracks, tracks: [...model.tracks.tracks].reverse() }))
      );
    return ops;
  }
  if (action.kind === 'addColumn') {
    if (model.kind === 'span') {
      const split = splitColumn(tree, model);
      if (!split) return 'No column is wide enough to share its tracks with a new one.';
      const styles = styleOf(tree, split);
      const start: ResponsiveStyles = {};
      for (const s of model.scopes) {
        const span = count(stored(styles, s, 'columnSpan'));
        if (span === null) continue;
        ops.push(setStyle(owner, split, s, 'columnSpan', String(Math.ceil(span / 2))));
        start[s] = { columnSpan: String(Math.floor(span / 2)) };
      }
      ops.unshift(...newColumn(owner, node.id, model.ids.indexOf(split) + 1, `Column ${n + 1}`, start));
      return ops;
    }
    if (n >= MAX_COLUMNS) return `A grid has at most ${MAX_COLUMNS} columns.`;
    ops.push(...newColumn(owner, node.id, n, `Column ${n + 1}`));
    if (model.kind === 'template')
      ops.push(
        setStyle(
          owner,
          node.id,
          'base',
          'gridTemplate',
          writeTrackList({ ...model.tracks, tracks: [...model.tracks.tracks, { kind: 'size', size: '1fr' }] })
        )
      );
    // Every size that shows the columns side by side gets one more track.
    else
      for (const s of ['base', 'tablet', 'desktop'])
        if (count(stored(node.styles, s, 'columns')) === n) ops.push(setStyle(owner, node.id, s, 'columns', n + 1));
    return ops;
  }
  // Remove an empty column.
  const i = model.ids.indexOf(action.childId);
  if (i < 0) return 'That column is no longer in this grid.';
  if (!emptyColumn(own(tree.nodes, action.childId))) return 'That column isn’t empty any more, so it stays.';
  if (n < 2) return 'A grid keeps at least one column.';
  ops.push({ type: 'node.remove', owner, nodeId: action.childId });
  if (model.kind === 'span') {
    // Its tracks go to the column before it (or after, for the first), so the row stays full.
    const into = model.ids[i === 0 ? 1 : i - 1];
    const gone = styleOf(tree, action.childId);
    const keep = styleOf(tree, into);
    for (const s of model.scopes) {
      if (stored(gone, s, 'columnSpan') === undefined && stored(keep, s, 'columnSpan') === undefined) continue;
      const read = (st: ResponsiveStyles | undefined) =>
        count(s === 'base' ? stored(st, 'base', 'columnSpan') : atSize(st, s, 'columnSpan'));
      const a = read(keep);
      const b = read(gone);
      if (a === null || b === null) continue;
      ops.push(setStyle(owner, into, s, 'columnSpan', String(a + b)));
    }
  } else if (model.kind === 'template') {
    const tracks = model.tracks.tracks.filter((_, j) => j !== i);
    ops.push(setStyle(owner, node.id, 'base', 'gridTemplate', writeTrackList({ ...model.tracks, tracks })));
  } else
    for (const s of ['base', 'tablet', 'desktop'])
      if (count(stored(node.styles, s, 'columns')) === n) ops.push(setStyle(owner, node.id, s, 'columns', n - 1));
  return ops;
}

/**
 * Switch a container to a Stack, Row or Grid for every size, keeping what it holds as it is. What only the old layout
 * used goes with it: a grid's tracks for a Stack or Row, wrapping for a Stack or Grid. A Row wraps, as Insert's does,
 * unless the container already says. A new Grid gets columns for what it holds: one on phones, up to two on tablets
 * and three on desktops, or twelve tracks when its items already span a share of them (a split switched back).
 */
function switchOps(tree: NodeTree, owner: OwnerRef, node: ElementNode, to: ContainerKind): EditOperation[] | string {
  if (containerKind(node) === to) return `It is already a ${CONTAINER_NAMES[to]}.`;
  const styles = node.styles;
  const ops: EditOperation[] = [setStyle(owner, node.id, 'base', 'layout', to)];
  const clear = (prop: string) => {
    for (const s of RESTING)
      if ((s !== 'base' || prop !== 'layout') && stored(styles, s, prop) !== undefined) ops.push(setStyle(owner, node.id, s, prop, null));
  };
  clear('layout');
  if (to !== 'grid') GRID_TRACK_PROPS.forEach(clear);
  if (to !== 'row') clear('wrap');
  else if (stored(styles, 'base', 'wrap') === undefined) ops.push(setStyle(owner, node.id, 'base', 'wrap', true));
  if (
    to === 'grid' &&
    !RESTING.some((s) => stored(styles, s, 'columns') !== undefined || stored(styles, s, 'gridTemplate') !== undefined)
  ) {
    const n = Math.max(1, node.children.length);
    const spans = node.children.map((id) => count(atSize(styleOf(tree, id), 'desktop', 'columnSpan')));
    const spanned = spans.length > 0 && spans.every((v) => v !== null) && spans.reduce((a, b) => a! + b!, 0)! <= MAX_COLUMNS;
    ops.push(setStyle(owner, node.id, 'base', 'columns', 1));
    if (spanned) for (const s of WIDE) ops.push(setStyle(owner, node.id, s, 'columns', MAX_COLUMNS));
    else {
      if (n > 1) ops.push(setStyle(owner, node.id, 'tablet', 'columns', Math.min(n, 2)));
      if (n > 1) ops.push(setStyle(owner, node.id, 'desktop', 'columns', Math.min(n, 3)));
    }
  }
  return ops;
}
