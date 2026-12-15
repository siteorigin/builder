/**
 * Gaps, max widths and column sizes dragged on the canvas (#385), beside spacing-drag's padding and margin: where
 * each handle sits on the selected box, which style it writes, and the value a drag reaches. Pure, for the canvas
 * overlay to drive.
 */
import { TABLET_AND_UP, responsiveScopesAt } from '@shared/responsive-scopes';
import { parseRatioPair } from '@shared/ratio';
import type { InstanceNode, ProjectState, ResponsiveScope, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES } from '@shared/types';
import { STYLE_PROP_MAP, cascadeStyles, gridTemplateShares, styleToCss, tokenVar, type StyleLayer } from '@shared/styles';
import { designLayers } from '@shared/variants';
import type { FrameLayout, FrameRect, FrameSides } from './payload';
import type { ColumnGridLayout } from './column-grid';
import { colsText, snapSplit, snapWidth } from './grid-snap';
import { treeFor } from '@shared/model';
import { readTrackList } from '@shared/grid-tracks';
import {
  GRIP_HALF,
  beaten,
  customSets,
  previewMedia,
  rulesAt,
  setsSide,
  spaceScale,
  type DragValue,
  type SpaceStop,
  type SpacingTarget
} from './spacing-drag';

type Size = Exclude<ResponsiveScope, 'base'>;
/** The sides of the selected box that hold its content in: its border and padding, in frame pixels. */
export interface BoxEdges {
  padding: FrameSides;
  border: FrameSides;
}

const finite = (n: number) => typeof n === 'number' && Number.isFinite(n);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/** A value as the stylesheet writes it: a site style by its CSS variable, anything else as it is. */
const cssOf = (value: StyleValue) =>
  typeof value === 'object' && value !== null ? (typeof value.token === 'string' ? `var(${tokenVar(value.token)})` : '') : String(value);

/** The box inside the selected box's border and padding, in frame pixels: where the page says its content box is
 *  (a scrollbar on either side takes room from it), or else its border box less its border and padding. */
export function contentBox(layout: FrameLayout, edges: BoxEdges): FrameRect {
  const { box, inner } = layout;
  if (inner) return { ...inner };
  const { padding: p, border: b } = edges;
  return {
    x: box.x + b.left + p.left,
    y: box.y + b.top + p.top,
    width: Math.max(0, box.width - b.left - b.right - p.left - p.right),
    height: Math.max(0, box.height - b.top - b.bottom - p.top - p.bottom)
  };
}

// ---------------------------------------------------------------------------
// Gaps
// ---------------------------------------------------------------------------

/** Which gap a gutter is: between things side by side (the column gap, dragged across) or stacked (the row gap, dragged down). */
export type GapAxis = 'x' | 'y';
const LONGHAND: Record<GapAxis, 'columnGap' | 'rowGap'> = { x: 'columnGap', y: 'rowGap' };
const LONGHAND_CSS: Record<GapAxis, string> = { x: 'column-gap', y: 'row-gap' };

/** The space between two neighbours, in frame pixels, and which gap it is. `index` counts gutters of its axis. */
export interface Gutter {
  axis: GapAxis;
  index: number;
  /** Where its handle sits: the whole gutter, or the longest stretch of it that `pieces` lists. */
  rect: FrameRect;
  /** A grid gutter that items spanning across it interrupt: the stretches of it that show between them. */
  pieces?: FrameRect[];
}

/** The most gutters of one axis that get a handle. */
const MAX_GUTTERS = 24;

/**
 * A grid's columns (or rows) as the page lays them out: each one's start and size along the axis, in frame pixels,
 * in track order. Null where they cannot be placed for certain: spare room that alignment spreads or centres.
 */
function trackSpans(
  sizes: number[],
  gap: number | null,
  start: number,
  end: number,
  packed: boolean,
  reverse: boolean
): Array<{ from: number; size: number }> | null {
  if (!sizes.length || gap === null) return null;
  const total = sum(sizes) + gap * (sizes.length - 1);
  if (!packed && Math.abs(total - (end - start)) > 1) return null;
  let at = 0;
  return sizes.map((size) => {
    const from = reverse ? end - at - size : start + at;
    at += size + gap;
    return { from, size };
  });
}

/** A grid's columns as boxes, in track order (the first is on the right of a right-to-left page); null where unknown. */
export function columnBoxes(layout: FrameLayout, edges: BoxEdges, rtl: boolean): FrameRect[] | null {
  if (layout.kind !== 'grid') return null;
  const c = contentBox(layout, edges);
  const cols = trackSpans(layout.cols, layout.columnGap, c.x, c.x + c.width, layout.packedCols, rtl);
  if (!cols) return null;
  const rows = layout.rows.length && layout.rowGap !== null ? sum(layout.rows) + layout.rowGap * (layout.rows.length - 1) : c.height;
  return cols.map((t) => ({ x: t.from, y: c.y, width: t.size, height: rows }));
}

/** How far a box reaches into a track, along the track's axis. */
type Track = { from: number; size: number };
const reach = (lo: number, hi: number, t: Track) => Math.min(hi, t.from + t.size) - Math.max(lo, t.from);

/**
 * A grid gutter as it shows: the stretch from `from` to `to` along it, less where an item covers part of the gap
 * between tracks `a` and `b` (one spanning them, however it is aligned in its area, or one overflowing into it) or,
 * with no gap, reaches into the tracks on both sides. Each item takes out its own extent along the gutter, and what is left only
 * where it passes a track of the other axis (`along`, when known): a stretch no longer than the crossing of two
 * gutters is part of the other gutter. Null where no item spans it.
 */
function openStretches(
  items: FrameRect[],
  axis: GapAxis,
  a: Track,
  b: Track,
  from: number,
  to: number,
  along: Track[] | null
): Array<[number, number]> | null {
  const cuts = items
    .filter((r) => {
      const [lo, hi] = axis === 'x' ? [r.x, r.x + r.width] : [r.y, r.y + r.height];
      const gap = {
        from: Math.min(a.from + a.size, b.from + b.size),
        size: Math.max(a.from, b.from) - Math.min(a.from + a.size, b.from + b.size)
      };
      return reach(lo, hi, gap) > 0.5 || (reach(lo, hi, a) > 0.5 && reach(lo, hi, b) > 0.5);
    })
    .map((r): [number, number] => (axis === 'x' ? [r.y, r.y + r.height] : [r.x, r.x + r.width]))
    .sort((p, q) => p[0] - q[0]);
  if (!cuts.length) return null;
  const out: Array<[number, number]> = [];
  let at = from;
  for (const [lo, hi] of cuts) {
    if (lo - at > 0.5) out.push([at, Math.min(lo, to)]);
    at = Math.max(at, hi);
    if (at >= to) break;
  }
  if (to - at > 0.5) out.push([at, to]);
  return out.filter(([lo, hi]) => hi - lo > 0.5 && (!along || along.some((t) => reach(lo, hi, t) > 0.5)));
}

/**
 * The gutters a gap handle can sit in: in a stack, between each item and the next one along the same line (never
 * from the end of one line to the start of the next); in a grid, between its columns and between its rows, broken
 * where an item spans across one (a gutter an item covers all along has none). None for a stack that spreads its
 * spare room between its items, where a gap may not show, nor for a gap the page could not say the size of.
 */
export function gutters(layout: FrameLayout, edges: BoxEdges, rtl: boolean): Gutter[] {
  const out: Gutter[] = [];
  const push = (axis: GapAxis, rect: FrameRect) => {
    const index = out.filter((g) => g.axis === axis).length;
    if (index < MAX_GUTTERS) out.push({ axis, index, rect });
  };
  if (layout.kind === 'flex') {
    const across = !layout.column;
    if (layout.spread || (across ? layout.columnGap : layout.rowGap) === null) return out;
    const start = (r: FrameRect) => (across ? r.x : r.y);
    const end = (r: FrameRect) => (across ? r.x + r.width : r.y + r.height);
    const lo = (r: FrameRect) => (across ? r.y : r.x);
    const hi = (r: FrameRect) => (across ? r.y + r.height : r.x + r.width);
    const items = [...layout.items].sort((a, b) => start(a) - start(b));
    // On one line every item is the next one's neighbour, however each is aligned across it; wrapped, only items
    // that share a line are.
    const sameLine = (a: FrameRect, b: FrameRect) => !layout.wrap || Math.min(hi(a), hi(b)) - Math.max(lo(a), lo(b)) > 0;
    for (const a of items) {
      // Its neighbour: the nearest item after it on its line.
      let next: FrameRect | null = null;
      for (const b of items) {
        if (b === a || start(b) < end(a) - 0.5 || !sameLine(a, b)) continue;
        if (!next || start(b) < start(next)) next = b;
      }
      if (!next) continue;
      const from = end(a);
      const size = Math.max(0, start(next) - from);
      // Across the line: where the two overlap, or (on one line, not overlapping) all the way from one to the other.
      const shared = Math.min(hi(a), hi(next)) - Math.max(lo(a), lo(next)) > 0;
      const top = shared ? Math.max(lo(a), lo(next)) : Math.min(lo(a), lo(next));
      const length = (shared ? Math.min(hi(a), hi(next)) : Math.max(hi(a), hi(next))) - top;
      push(
        across ? 'x' : 'y',
        across ? { x: from, y: top, width: size, height: length } : { x: top, y: from, width: length, height: size }
      );
    }
    return out;
  }
  if (layout.kind !== 'grid') return out;
  const c = contentBox(layout, edges);
  const cols = trackSpans(layout.cols, layout.columnGap, c.x, c.x + c.width, layout.packedCols, rtl);
  const rows = trackSpans(layout.rows, layout.rowGap, c.y, c.y + c.height, layout.packedRows, false);
  const colsAcross = cols
    ? { from: Math.min(...cols.map((t) => t.from)), to: Math.max(...cols.map((t) => t.from + t.size)) }
    : { from: c.x, to: c.x + c.width };
  const rowsDown = rows
    ? { from: rows[0].from, to: rows[rows.length - 1].from + rows[rows.length - 1].size }
    : { from: c.y, to: c.y + c.height };
  // A grid's gutters keep their track's number, so a column divider's handle edits the columns either side of it.
  const place = (axis: GapAxis, index: number, a: Track, b: Track, at: number, size: number) => {
    if (index >= MAX_GUTTERS) return;
    const span = axis === 'x' ? rowsDown : colsAcross;
    const stretches = openStretches(layout.items, axis, a, b, span.from, span.to, axis === 'x' ? rows : cols);
    const rect = ([lo, hi]: [number, number]): FrameRect =>
      axis === 'x' ? { x: at, y: lo, width: size, height: hi - lo } : { x: lo, y: at, width: hi - lo, height: size };
    if (!stretches) return void out.push({ axis, index, rect: rect([span.from, span.to]) });
    if (!stretches.length) return;
    const pieces = stretches.map(rect);
    const longest = pieces.reduce((best, p) => ((axis === 'x' ? p.height > best.height : p.width > best.width) ? p : best));
    out.push({ axis, index, rect: longest, pieces });
  };
  cols?.slice(0, -1).forEach((t, i) => {
    const after = cols[i + 1];
    place('x', i, t, after, rtl ? after.from + after.size : t.from + t.size, layout.columnGap!);
  });
  rows?.slice(0, -1).forEach((t, i) => place('y', i, t, rows[i + 1], t.from + t.size, layout.rowGap!));
  return out;
}

/** What a gap handle writes for a selection, and which of the page's gaps that moves. */
export interface GapPlan {
  axis: GapAxis;
  property: 'gap' | 'columnGap' | 'rowGap';
  label: string;
  /** The gaps it moves on the page: its own, and with Gap the other one too where nothing keeps that one. */
  axes: GapAxis[];
}

const GAP_NAMES: Record<GapAxis, string[]> = { x: ['gap', 'column-gap'], y: ['gap', 'row-gap'] };
const OTHER: Record<GapAxis, GapAxis> = { x: 'y', y: 'x' };

/**
 * What a gap handle writes: Gap, unless the selection keeps its own value for this one gap (Column gap or Row gap)
 * where the edit lands, which is then edited in its place; the one gap alone when Gap is not offered. Null when the
 * selection offers neither, the edit is for another size than the canvas shows, or a value already set (at the size
 * shown, in Custom CSS, or a card's own for a change to every card) would keep the gap where it is.
 */
export function planGap(axis: GapAxis, target: SpacingTarget, scope: ResponsiveScope, shown: Size): GapPlan | null {
  if (scope !== 'base' && scope !== shown) return null;
  const long = LONGHAND[axis];
  const offered = target.offered;
  const keepsOwn =
    rulesAt(target.styles, scope)[long] !== undefined || (scope === 'base' && rulesAt(target.styles, shown)[long] !== undefined);
  const order: Array<GapPlan['property']> = keepsOwn ? [long, 'gap'] : ['gap', long];
  const property = order.find((p) => offered.includes(p) && !beaten(target.styles, scope, shown, long, 'gap', p, GAP_NAMES[axis]));
  if (!property) return null;
  const axes: GapAxis[] = [axis];
  const other = OTHER[axis];
  if (property === 'gap' && !beaten(target.styles, scope, shown, LONGHAND[other], 'gap', 'gap', GAP_NAMES[other])) axes.push(other);
  const cardKeeps = (own: SpacingTarget['styles']) =>
    axes.some((a) =>
      [rulesAt(own, 'base'), rulesAt(own, shown), ...CONTAINER_SCOPES.map((c) => own?.[c] ?? {})].some((r) =>
        setsSide(r, LONGHAND[a], 'gap', GAP_NAMES[a])
      )
    );
  if (target.everyItem && target.items && Object.values(target.items).some(cardKeeps)) return null;
  return { axis, property, label: STYLE_PROP_MAP[property]?.label ?? property, axes };
}

/** The CSS a gap preview gives the box: each gap that moves, set to the value. */
export const gapDecls = (plan: GapPlan, value: StyleValue): Array<[string, string]> =>
  plan.axes.map((a) => [LONGHAND_CSS[a], cssOf(value)]);

// ---------------------------------------------------------------------------
// Max width
// ---------------------------------------------------------------------------

/** Within this many frame pixels of a page-width site style, a width drag takes the style. */
export const WIDTH_MAGNET = 16;
/** Otherwise it moves in steps of this many frame pixels (Alt or Option for whole pixels). */
export const WIDTH_STEP = 8;

/**
 * Whether the selection's max width can be dragged: offered here, at the size the canvas shows, on a box centred by
 * its margins, with nothing set that would keep it where it is (a value of the size shown, Custom CSS, or a card's
 * own for a change to every card).
 */
export function planWidth(
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null
): { property: 'maxWidth'; label: string } | null {
  if (scope !== 'base' && scope !== shown) return null;
  if (!target.offered.includes('maxWidth') || !layout?.width?.centered) return null;
  const names = ['max-width'];
  if (beaten(target.styles, scope, shown, 'maxWidth', null, 'maxWidth', names)) return null;
  if (
    target.everyItem &&
    target.items &&
    Object.values(target.items).some((own) => [rulesAt(own, 'base'), rulesAt(own, shown)].some((r) => setsSide(r, 'maxWidth', null, names)))
  )
    return null;
  return { property: 'maxWidth', label: STYLE_PROP_MAP.maxWidth?.label ?? 'Max width' };
}

/**
 * Where a width drag starts and how far it can go, in the box max width sizes (its content box, unless it sizes its
 * border box): the width it shows, and the most its container gives it. Null for a box its max width does not size
 * now (narrower than both, as one sized to its content is), where a drag would not show what it saves.
 */
export function widthReach(layout: FrameLayout, edges: BoxEdges): { start: number; most: number; max: number | null } | null {
  const w = layout.width;
  if (!w) return null;
  const { padding: p, border: b } = edges;
  const extra = w.content ? p.left + p.right + b.left + b.right : 0;
  const start = layout.box.width - extra;
  const most = w.basis - extra;
  if (!(most > 0) || !(start >= 0)) return null;
  const capped = w.max !== null && Math.abs(start - w.max) < 1;
  const full = Math.abs(start - most) < 1;
  return capped || full ? { start, most, max: w.max } : null;
}

/**
 * What a width drag to `px` writes, kept between nothing and the width the container gives (`most`). Snapped, the
 * nearest page-width site style within WIDTH_MAGNET of it (of two that close, the narrower), otherwise the nearest
 * WIDTH_STEP; exact, whole pixels. A style wider than the container shows as wide as the container, so it is taken
 * only by a drag out to the container's edge: short of it, the box would not show the width it saves. Past the
 * container's width with no narrower max width to lift, it leaves the box as it is.
 */
export function widthDragValue(
  px: number,
  stops: SpaceStop[],
  exact: boolean,
  reach: { most: number; max: number | null; least?: number }
): DragValue {
  const { most, max } = reach;
  // A min width holds it no narrower than that: no style narrower is taken.
  const least = Math.min(most, reach.least ?? 0);
  const raw = finite(px) ? px : 0;
  const v = Math.min(most, Math.max(least, raw));
  if (raw >= most - 0.5 && (max === null || max >= most - 0.5)) return { value: '', px: max ?? most, keep: true };
  // At its min width it is that width, whole: no style wider is snapped to.
  if (least > 0 && v <= least + 0.5) {
    const whole = Math.ceil(least - 1e-6);
    return { value: `${whole}px`, px: whole };
  }
  if (exact) {
    const whole = Math.max(Math.ceil(least - 1e-6), Math.round(v));
    return { value: whole === 0 ? '0' : `${whole}px`, px: whole };
  }
  let best: SpaceStop | null = null;
  let gap = WIDTH_MAGNET;
  const atEdge = v >= most - 0.5;
  for (const s of spaceScale(stops)) {
    const d = s.px < least - 1e-6 ? Infinity : s.px >= most - 0.5 ? (atEdge ? 0 : Infinity) : Math.abs(s.px - v);
    if (d < gap) {
      best = s;
      gap = d;
    }
  }
  if (best) return { value: { token: best.token }, px: best.px, stop: best };
  const step = Math.round(v / WIDTH_STEP) * WIDTH_STEP;
  const whole = step > most ? Math.floor(most) : step < least ? Math.ceil(least - 1e-6) : step;
  return { value: whole === 0 ? '0' : `${whole}px`, px: whole };
}

/**
 * What a width drag to `px` writes where its edge snaps to the column grid (#4901): the box's border box when the
 * press began (`border`, frame pixels), its width then in the box the property sizes (`start`), the edge that moves
 * and whether both do (`factor` 2). The width that puts the edge on a column's edge within GRID_MAGNET, in whole
 * pixels between `least` and `most`. With `full` (a max width, which out at its container's width leaves the box as
 * it is), a drag at or past `most` is left to the drag's own rules, and a grid span as wide as `most` is what `full`
 * writes there. Null where no column edge is that near, so the drag snaps as it would without a grid.
 */
export function widthGridValue(
  grid: ColumnGridLayout,
  border: { left: number; right: number },
  start: number,
  side: 'left' | 'right',
  factor: 1 | 2,
  px: number,
  reach: { least: number; most: number; full?: (px: number) => DragValue }
): DragValue | null {
  if (!finite(px) || !finite(start)) return null;
  if (reach.full && px >= reach.most - 0.5) return null;
  // The border box is wider than the box the property sizes by its padding and border, where those are left out.
  const extra = Math.max(0, border.right - border.left - start);
  const least = Math.ceil(reach.least - 1e-6);
  const s = snapWidth(grid, border, side, factor, px + extra, { least: least + extra, most: reach.most + 0.5 + extra });
  if (!s) return null;
  const snap = { lines: s.lines, cols: s.cols, span: s.span };
  if (reach.full && s.width - extra >= reach.most - 0.5) return { ...reach.full(reach.most), grid: snap };
  const whole = Math.round(s.width - extra);
  if (whole < least || whole > Math.floor(reach.most + 1e-6)) return null;
  return { value: whole === 0 ? '0' : `${whole}px`, px: whole, grid: snap };
}

/** The HUD's words for a width: the columns it spans where it snapped to the grid, and how wide they are ("5 cols
 *  (486 px)"), else as `plain` says it. */
export const gridWidthLabel = (v: DragValue, plain: (v: DragValue) => string): string =>
  v.grid?.cols.length === 1 ? `${colsText(v.grid.cols[0])} (${Math.round(v.grid.span ?? v.px)} px)` : plain(v);

export const widthDecls = (value: StyleValue): Array<[string, string]> => [['max-width', cssOf(value)]];

// ---------------------------------------------------------------------------
// Sizes: an edge's width or height, an image's corner (#4896)
// ---------------------------------------------------------------------------

/** What a size handle writes. */
export type SizeProperty = 'width' | 'maxWidth' | 'height' | 'minHeight' | 'aspectRatio';
const SIZE_CSS: Record<SizeProperty, string> = {
  width: 'width',
  maxWidth: 'max-width',
  height: 'height',
  minHeight: 'min-height',
  aspectRatio: 'aspect-ratio'
};
/** The CSS properties Custom CSS can set each one with: its own name and its logical one. */
const SIZE_NAMES: Record<SizeProperty, string[]> = {
  width: ['width', 'inline-size'],
  maxWidth: ['max-width', 'max-inline-size'],
  height: ['height', 'block-size'],
  minHeight: ['min-height', 'min-block-size'],
  aspectRatio: ['aspect-ratio']
};
/** The keyboard's largest height step: a tall screen. A drag goes as far as the pointer takes it. */
export const HEIGHT_MOST = 1200;
/** Within this share of a common shape, a corner dragged free takes the shape (Alt or Option for any). */
export const SHAPE_MAGNET = 0.06;
/** The shapes a free corner snaps to, as the Aspect ratio style writes and names them. */
export const SHAPES: ReadonlyArray<{ value: string; label: string; ratio: number }> = [
  { value: '16/9', label: '16:9', ratio: 16 / 9 },
  { value: '4/3', label: '4:3', ratio: 4 / 3 },
  { value: '1/1', label: 'Square', ratio: 1 },
  { value: '3/4', label: 'Portrait 3:4', ratio: 3 / 4 }
];

/** What a selection is to its size handles: an image has a corner as well as edges. A figure's box holds its caption
 *  too, so its shape is not its picture's: its picture, selected, has the corner. */
export type SizeKind = 'image' | 'other';

/** The node a target's styles are on: the placement's own, or its part in the component's design. A code component's
 *  part has no node to tell by: it is a picture where it declares a shape of its own (#4900). */
export function sizeKind(state: ProjectState, target: SpacingTarget): SizeKind {
  const tree = treeFor(state, target.owner);
  let node = tree?.nodes[target.nodeId];
  if (target.partId && node?.kind === 'instance') {
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    if (def?.kind === 'code' && target.partId !== 'root') return target.offered.includes('aspectRatio') ? 'image' : 'other';
    const part = def && Object.hasOwn(def.parts, target.partId) ? def.parts[target.partId] : undefined;
    const id = part?.nodeId ?? (target.partId === 'root' ? def?.tree?.rootIds[0] : undefined);
    node = id ? def?.tree?.nodes[id] : undefined;
  } else if (target.partId) node = undefined;
  return node?.kind === 'image' ? 'image' : 'other';
}

/** A stored size that sets one, rather than leaving it to the box's container or content. */
const setsSize = (v: StyleValue | undefined) =>
  v !== undefined && v !== '' && !(typeof v === 'string' && ['fill', 'fit', 'auto', 'none'].includes(v));
/** A stored size that is a share of its container's width, in pixels of `basis`, or null for one in other terms. */
const shareSize = (v: StyleValue | undefined, basis: number) =>
  typeof v === 'string' && /^\d+(\.\d+)?%$/.test(v.trim()) ? (Number.parseFloat(v) / 100) * basis : null;
/** A stored size in pixels, or null for one in other terms (a site style, a percentage, a keyword). */
const pxSize = (v: StyleValue | undefined) => (typeof v === 'string' && /^\d+(\.\d+)?px$/.test(v.trim()) ? Number.parseFloat(v) : null);

/**
 * Whether a size can be written at `scope` and show at the size the canvas shows: offered, with nothing set that would
 * keep it where it is (a value of the size shown under a change for All sizes, a container width's, Custom CSS, or a
 * card's own for a change to every card).
 */
function writable(target: SpacingTarget, scope: ResponsiveScope, shown: Size, property: SizeProperty): boolean {
  if (!target.offered.includes(property)) return false;
  const names = SIZE_NAMES[property];
  if (beaten(target.styles, scope, shown, property, null, property, names)) return false;
  return !(
    target.everyItem &&
    target.items &&
    Object.values(target.items).some((own) => [rulesAt(own, 'base'), rulesAt(own, shown)].some((r) => setsSide(r, property, null, names)))
  );
}

/** What a width edge (and a corner) writes, which edge moves, and how far it can go. */
export interface WidthSizePlan {
  property: 'width' | 'maxWidth';
  label: string;
  /** The edge that moves; with `factor` 2 both do (a box its container centres), each half as far as it grows. */
  side: 'left' | 'right';
  factor: 1 | 2;
  /** Its width when the press began and the most a drag reaches, in the box the property sizes (its content box,
   *  unless it sizes its border box): its container's width, or a max width that holds it narrower. */
  start: number;
  most: number;
  /** The least a drag reaches: its min width (one the page works out from something else, as wide as it is now). */
  least: number;
  /** Its max width now, in pixels (null for none), for a max width dragged out past its container. */
  max: number | null;
}

/**
 * Where a selection's width can be dragged by one edge: not a grid's item, nor (for an edge, not a corner) a box the
 * centred max width handles drag already, with a side its container keeps where it is (or a centre it keeps). An
 * image writes its width, so the theme's cap keeps it inside a phone's column, unless a fixed max width of its own
 * holds it narrower (a percentage one stays, as the theme's does); a box that fills its container or is held by its
 * max width writes the max width, so it still narrows with a phone's column; any other (sized to its content, or by a
 * width of its own) writes its width. Where the max width cannot be written here (one for a wider screen keeps it), the
 * width is, below the cap. Null where neither is offered here, or something set would keep it where it is.
 */
export function planSizeWidth(
  state: ProjectState,
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null,
  edges: BoxEdges,
  kind: SizeKind,
  { corner = false }: { corner?: boolean } = {}
): WidthSizePlan | null {
  if (scope !== 'base' && scope !== shown) return null;
  const w = layout?.width;
  const size = layout?.size;
  if (!layout || !w || !size || !(size.anchor || size.anchorMax)) return null;
  if (!corner && planWidth(target, scope, shown, layout) && widthReach(layout, edges)) return null;
  const { padding: p, border: b } = edges;
  const extra = w.content ? p.left + p.right + b.left + b.right : 0;
  const start = layout.box.width - extra;
  const capped = w.max !== null && Math.abs(start - w.max) < 1;
  const fills = Math.abs(start - (w.basis - extra)) < 1;
  const width = shownSpacing(state, target, shown, ['width']);
  const cap = shownSpacing(state, target, shown, ['maxWidth']);
  const fixedCap = setsSize(cap) && !(typeof cap === 'string' && cap.trim().endsWith('%'));
  const measure = kind === 'image' ? fixedCap && capped : !setsSize(width) && (capped || fills) && target.offered.includes('maxWidth');
  const property = measure && writable(target, scope, shown, 'maxWidth') ? 'maxWidth' : 'width';
  if (!writable(target, scope, shown, property)) return null;
  // The side that holds as the page lays out the size this drag writes.
  const anchor = property === 'maxWidth' ? size.anchorMax : size.anchor;
  if (!anchor) return null;
  // A width is held by a max width (and by one the page does not report, as far as it is now); a max width wider than
  // the container shows as wide as the container, and an image's wider than its own width in pixels as wide as that.
  const own = kind === 'image' ? (pxSize(width) ?? shareSize(width, w.basis)) : null;
  const most =
    property === 'width'
      ? Math.min(w.basis - extra, w.max ?? (w.unknownMax ? start : Infinity))
      : Math.min(w.basis - extra, own !== null && own >= start ? own : Infinity);
  if (!(most > 0) || !(start >= 0)) return null;
  // Its min width holds it wider than a drag below it would write, so the drag stops there.
  const least = Math.min(start, Math.max(property === 'width' ? 1 : 0, Math.ceil((w.min ?? start) - 1e-6)));
  return {
    property,
    label: STYLE_PROP_MAP[property]?.label ?? property,
    side: anchor === 'right' ? 'left' : 'right',
    factor: anchor === 'center' ? 2 : 1,
    start,
    most,
    least,
    max: w.max
  };
}

/** What a bottom edge writes, where it starts, and the least its content lets it be. */
export interface HeightSizePlan {
  property: 'height' | 'minHeight';
  label: string;
  /** With 2, its container centres it: both edges move, the bottom half as far as it grows. */
  factor: 1 | 2;
  /** Its height when the press began, in the box the property sizes. */
  start: number;
  /** As tall as its content (no min height holds it taller): the content's height, the least it can show. */
  floor: number | null;
  /** With 2: how far its bottom goes before it is the tallest of a row that grows with it, after which it grows from
   *  its top alone (null where its row does not grow, or that is not known: both edges move however far it goes). */
  slack: number | null;
}

/**
 * How far its bottom edge goes, in frame pixels, as it grows from `start` to `value`: as far as it grows where its top
 * holds; half as far where its container centres it, until it is the tallest of a row that grows with it (`slack`
 * along), and as far again past that. Shrinking, a centred box stays centred.
 */
export function heightTravel(plan: Pick<HeightSizePlan, 'factor' | 'start' | 'slack'>, value: number): number {
  const grown = value - plan.start;
  if (plan.factor === 1) return grown;
  const s = plan.slack;
  return s === null || grown <= 2 * s ? grown / 2 : s + (grown - 2 * s);
}

/** The height that puts its bottom edge `travel` frame pixels from where it was: the inverse of heightTravel. */
export function heightAtTravel(plan: Pick<HeightSizePlan, 'factor' | 'start' | 'slack'>, travel: number): number {
  if (plan.factor === 1) return plan.start + travel;
  const s = plan.slack;
  return plan.start + (s === null || travel <= s ? travel * 2 : 2 * s + (travel - s));
}

/**
 * Where a selection's height can be dragged by its bottom edge: its min height, so its content can still grow it,
 * unless a height of its own sizes it (set here, or by the page) or it offers no min height (an image). Null where its
 * container holds its bottom where it is, where that is not offered here, or something set would keep it where it is.
 */
export function planSizeHeight(
  state: ProjectState,
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null,
  edges: BoxEdges
): HeightSizePlan | null {
  if (scope !== 'base' && scope !== shown) return null;
  const size = layout?.size;
  if (!layout || !size) return null;
  const fixed = !size.autoHeight || setsSize(shownSpacing(state, target, shown, ['height']));
  // A height of its own sizes it, but only its min height can be written here (a code component's part that declares
  // Min height alone, #4900): its min height grows it past that height, and never makes it shorter.
  const grows =
    fixed &&
    !target.offered.includes('height') &&
    writable(target, scope, shown, 'minHeight') &&
    size.riseMin !== null &&
    target.offered.includes('minHeight');
  const property = grows || (!fixed && target.offered.includes('minHeight')) ? 'minHeight' : 'height';
  if (!writable(target, scope, shown, property)) return null;
  // Which way its bottom goes as the page lays out the size this drag writes.
  const rise = property === 'minHeight' ? size.riseMin : size.rise;
  if (!rise) return null;
  const { padding: p, border: b } = edges;
  const start = layout.box.height - (size.content ? p.top + p.bottom + b.top + b.bottom : 0);
  if (!(start >= 0)) return null;
  // Its content sizes it where its min height is less: a min height of the page's own making (a percentage) is not
  // known here, so it may be dragged anywhere.
  const content = property === 'minHeight' && size.autoHeight && size.minHeight !== null && start > size.minHeight + 0.5;
  return {
    property,
    label: STYLE_PROP_MAP[property]?.label ?? property,
    factor: rise === 'middle' ? 2 : 1,
    start,
    floor: content || grows ? start : null,
    slack: rise === 'middle' ? (size.slack ?? null) : null
  };
}

/** What a corner writes: its width (as its edge would), and what keeps or changes its shape. */
export interface CornerPlan {
  width: WidthSizePlan;
  /** With 2, its container centres it top to bottom: the bottom moves half as far as it grows. */
  rise: 1 | 2;
  /** Its height as it locks to its width: one that follows (its picture's shape, or its content), one written too, or
   *  one that follows a shape written too (`shape`), where a min or max height holds it at one its own would not keep. */
  height: 'follows' | 'height' | 'ratio';
  /** The shape it shows, as an aspect ratio writes it ("4/3"): what a locked corner writes where its height is `ratio`. */
  shape: string;
  /** What a free shape (Shift) writes beside the width: an aspect ratio its height follows, or a height; null for none. */
  free: 'aspectRatio' | 'height' | null;
  /** Its size when the press began, in the box its sizes size. */
  start: { w: number; h: number };
  /** The widths it can be dragged to keeping its shape: no further than its min and max heights let its height go. */
  least: number;
  most: number;
  /** The heights a free shape can take: between its min and max heights (where unknown, no further than it is). */
  tall: { least: number; most: number };
}

/**
 * Where an image's corner can be dragged: by the bottom corner on the edge its width grows from, keeping its shape
 * (writing its height too where a height of its own would keep it), or free with Shift (an aspect ratio where its
 * height follows one, otherwise its height). `width` is its width's plan as a corner takes it (planSizeWidth with
 * `corner`). Null for anything else, where its width cannot be dragged, its container holds its bottom where it is, or
 * its height can neither follow nor be written.
 */
export function planCorner(
  state: ProjectState,
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null,
  edges: BoxEdges,
  kind: SizeKind,
  width: WidthSizePlan | null
): CornerPlan | null {
  const size = layout?.size;
  if (kind !== 'image' || !width || !layout || !size?.rise) return null;
  const { padding: p, border: b } = edges;
  const h = layout.box.height - (size.content ? p.top + p.bottom + b.top + b.bottom : 0);
  if (!(h > 0) || !(width.start > 0)) return null;
  // Where its width alone keeps its shape (as the page found trying it), its height follows. Where not (a min or max
  // height holds it, or its container stretches it), the shape it shows is written too: as a ratio where the page
  // found one keeps it (its height still following its width as the page narrows it), otherwise as its height. That
  // shape is the one it shows at this size alone, so it is written only for this size: under All sizes, none.
  const auto = size.autoHeight && !setsSize(shownSpacing(state, target, shown, ['height']));
  const follows = auto && size.shapeBy === 'width';
  const ratios = auto && size.shapeBy !== null;
  const canRatio = ratios && writable(target, scope, shown, 'aspectRatio');
  const canHeight = writable(target, scope, shown, 'height');
  const height = follows
    ? 'follows'
    : scope === 'base'
      ? null
      : canRatio && size.shapeBy === 'ratio'
        ? 'ratio'
        : canHeight
          ? 'height'
          : null;
  if (!height) return null;
  // Its min and max heights keep its height between them, whatever its width: the corner stops where either would,
  // so the shape it shows is the shape it gets. One the page works out from something else holds it where it is, and
  // where none keeps its shape, it stays as it is.
  const tall = { least: size.minHeight ?? h, most: size.unknownMaxHeight ? h : (size.maxHeight ?? Infinity) };
  const per = width.start / h;
  const least = Math.max(1, Math.ceil(tall.least * per - 1e-6), Math.ceil(width.least - 1e-6));
  const most = Math.min(width.most, Math.floor(tall.most * per + 1e-6));
  const none = least > most;
  return {
    width,
    rise: size.rise === 'middle' ? 2 : 1,
    height,
    shape: shapeOf(width.start, h),
    free: canRatio ? 'aspectRatio' : canHeight ? 'height' : null,
    start: { w: width.start, h },
    least: none ? Math.round(width.start) : least,
    most: none ? Math.round(width.start) : most,
    tall
  };
}

/**
 * What a width or height drag to `px` writes: whole WIDTH_STEPs (Alt or Option for whole pixels), kept between `least`
 * and `most`.
 */
export function sizeDragValue(px: number, exact: boolean, reach: { least: number; most: number }): DragValue {
  const v = Math.min(reach.most, Math.max(reach.least, finite(px) ? px : 0));
  // At either end it is that end, whole: a step past it would be taken back to a step short of it.
  const step = exact || v <= reach.least || v >= reach.most ? Math.round(v) : Math.round(v / WIDTH_STEP) * WIDTH_STEP;
  const whole = Math.min(Math.floor(reach.most), Math.max(Math.ceil(reach.least), step));
  return { value: whole === 0 ? '0' : `${whole}px`, px: whole };
}

/** What a width edge's drag to `px` writes: a max width as the centred handles write it, or a width. */
export function widthSizeValue(plan: WidthSizePlan, px: number, stops: SpaceStop[], exact: boolean): DragValue {
  // Already as narrow as its min width lets it be, a drag inward leaves it as it is.
  if (plan.least >= plan.start - 0.5 && (finite(px) ? px : 0) <= plan.start + 0.5) return { value: '', px: plan.start, keep: true };
  return plan.property === 'maxWidth'
    ? widthDragValue(px, stops, exact, plan)
    : sizeDragValue(px, exact, { least: plan.least, most: plan.most });
}

/**
 * What a bottom edge's drag to `px` writes. Up past the height its content gives it, the box shows as it is: that
 * saves nothing.
 */
export function heightSizeValue(plan: HeightSizePlan, px: number, exact: boolean): DragValue {
  if (plan.floor !== null && px <= plan.floor + 0.5) return { value: '', px: plan.floor, keep: true };
  return sizeDragValue(px, exact, { least: plan.property === 'minHeight' ? 0 : 1, most: Infinity });
}

/**
 * The size a corner dragged `dx` and `dy` screen pixels reaches, at the zoom, before it is rounded: free, wherever
 * the pointer is; locked, the nearest point to it along the line the corner moves on keeping its shape (an edge its
 * container centres moving half as far as the box grows that way).
 */
export function cornerReach(plan: CornerPlan, dx: number, dy: number, zoom: number, free: boolean): { w: number; h: number } {
  const z = finite(zoom) && zoom > 0 ? zoom : 1;
  const { factor, side } = plan.width;
  const out = ((finite(dx) ? dx : 0) * (side === 'right' ? 1 : -1)) / z;
  const down = (finite(dy) ? dy : 0) / z;
  const { w, h } = plan.start;
  if (free && plan.free) return { w: w + out * factor, h: h + down * plan.rise };
  const ex = w / factor;
  const ey = h / plan.rise;
  const s = (out * ex + down * ey) / (ex * ex + ey * ey);
  return { w: w * (1 + s), h: h * (1 + s) };
}

/**
 * What a corner dragged to `w` by `h` writes: its width as its edge would, then, locked, the height its shape gives
 * that width (written only where its own height would otherwise keep it); free, the height where the pointer is, which
 * snaps to the nearest of SHAPES within SHAPE_MAGNET (not with `exact`), written as an aspect ratio or a height.
 */
export function cornerDragValue(plan: CornerPlan, w: number, h: number, exact: boolean, free: boolean): DragValue {
  if (!free || !plan.free) {
    // Where nothing between its limits keeps its shape but the size it has, a locked corner leaves it as it is.
    if (plan.least >= plan.most && Math.abs(plan.least - plan.start.w) <= 0.5)
      return { value: '', px: plan.start.w, height: plan.start.h, keep: true };
    const width = sizeDragValue(w, exact, { least: plan.least, most: plan.most });
    const H = Math.max(1, Math.round((width.px * plan.start.h) / plan.start.w));
    const also =
      plan.height === 'height'
        ? [{ property: 'height', value: `${H}px` }]
        : plan.height === 'ratio'
          ? [{ property: 'aspectRatio', value: plan.shape }]
          : null;
    return { ...width, height: H, ...(also ? { also } : {}) };
  }
  const width = sizeDragValue(w, exact, { least: Math.max(1, plan.width.least), most: plan.width.most });
  const W = width.px;
  // A free height stays between its min and max heights, and a shape it would take it past is not snapped to.
  const fit = (x: number) => Math.max(1, Math.min(Math.floor(plan.tall.most), Math.max(Math.ceil(plan.tall.least), x)));
  let H = fit(Math.round(finite(h) ? h : plan.start.h));
  let shape: (typeof SHAPES)[number] | undefined;
  if (!exact) {
    let best = SHAPE_MAGNET;
    for (const s of SHAPES) {
      const off = Math.abs(Math.log(W / H / s.ratio));
      // As a ratio its height is exactly what the ratio gives; as a height, what is written.
      const at = W / s.ratio;
      const fits =
        plan.free === 'aspectRatio'
          ? at >= plan.tall.least - 1e-6 && at <= plan.tall.most + 1e-6
          : fit(Math.round(at)) === Math.max(1, Math.round(at));
      if (off < best && fits) [shape, best] = [s, off];
    }
    if (shape) H = Math.max(1, Math.round(W / shape.ratio));
  }
  const ratio = shape?.value ?? `${W}/${H}`;
  return {
    ...width,
    height: H,
    ...(shape ? { shape: shape.label } : {}),
    also: [plan.free === 'aspectRatio' ? { property: 'aspectRatio', value: ratio } : { property: 'height', value: `${H}px` }]
  };
}

/**
 * Whether a shape a corner writes is the one it has: the same as the one stored (here or for all sizes) however it is
 * written (4/3 and 400/300), or as the one it shows (`shown`, its width over its height), which its rounded size only
 * comes near and which a min or max height can make other than the one stored.
 */
export function sameShape(written: StyleValue, stored: StyleValue | undefined, shown: number): boolean {
  const to = parseRatioPair(written);
  if (!to) return false;
  const r = to.w / to.h;
  const was = parseRatioPair(stored);
  return (!!was && Math.abs(r - was.w / was.h) <= 1e-9 * (was.w / was.h)) || Math.abs(r - shown) <= 0.005 * shown;
}

/** A size's shape as an aspect ratio writes it, in whole pixels at their smallest ("400 × 300" is "4/3"). */
function shapeOf(w: number, h: number): string {
  const a = Math.max(1, Math.round(w));
  const b = Math.max(1, Math.round(h));
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
  const d = gcd(a, b);
  return `${a / d}/${b / d}`;
}

/** What a bottom edge that sets a box's shape writes (#4900): its aspect ratio, its width kept as it is. */
export interface RatioPlan {
  property: 'aspectRatio';
  label: string;
  /** With 2, its container centres it top to bottom: the bottom moves half as far as it grows. */
  factor: 1 | 2;
  /** Its size when the press began, in the box an aspect ratio sizes (its content box, unless it sizes its border box). */
  start: { w: number; h: number };
  /** The heights it can take: between its min and max heights (where unknown, no further than it is). */
  tall: { least: number; most: number };
}

/**
 * Where a box's shape can be dragged by its bottom edge, writing its aspect ratio: for a box whose height its width and
 * a shape of its own give it (a code component's picture that declares Aspect ratio and no height, #4900), where the
 * page found a ratio of its own moves its bottom. Null where it offers no aspect ratio here, something set would keep
 * it where it is, the page found its bottom holds, or its limits hold it where it is.
 */
export function planRatio(
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null,
  edges: BoxEdges
): RatioPlan | null {
  if (scope !== 'base' && scope !== shown) return null;
  const size = layout?.size;
  if (!layout || !size?.riseRatio || !writable(target, scope, shown, 'aspectRatio')) return null;
  const { padding: p, border: b } = edges;
  const w = layout.box.width - (size.content ? p.left + p.right + b.left + b.right : 0);
  const h = layout.box.height - (size.content ? p.top + p.bottom + b.top + b.bottom : 0);
  if (!(w > 0) || !(h > 0)) return null;
  // Shorter only as far as its min height and what it holds let it be (an aspect ratio's automatic minimum, which its
  // min height does not say). A limit the page works out from something else holds it where it is; with nowhere to go
  // either way, there is no handle.
  const held = size.ratioLeast - (size.content ? p.bottom + b.bottom + p.top + b.top : 0);
  const least = Math.min(h, Math.max(size.minHeight ?? h, held));
  const most = size.unknownMaxHeight ? h : (size.maxHeight ?? Infinity);
  if (least >= h - 0.5 && most <= h + 0.5) return null;
  return {
    property: 'aspectRatio',
    label: STYLE_PROP_MAP.aspectRatio?.label ?? 'Aspect ratio',
    factor: size.riseRatio === 'middle' ? 2 : 1,
    start: { w, h },
    tall: { least, most }
  };
}

/**
 * What a shape's bottom edge dragged to `h` writes: the aspect ratio its width and that height make, between its min
 * and max heights, snapped to the nearest of SHAPES within SHAPE_MAGNET (not with `exact`). `px` and `height` are the
 * height it shows.
 */
export function ratioDragValue(plan: RatioPlan, h: number, exact: boolean): DragValue {
  const W = plan.start.w;
  const fit = (x: number) => Math.max(1, Math.min(Math.floor(plan.tall.most), Math.max(Math.ceil(plan.tall.least), x)));
  let H = fit(Math.round(finite(h) ? h : plan.start.h));
  let shape: (typeof SHAPES)[number] | undefined;
  if (!exact) {
    let best = SHAPE_MAGNET;
    for (const s of SHAPES) {
      const off = Math.abs(Math.log(W / H / s.ratio));
      const at = W / s.ratio;
      if (off < best && at >= plan.tall.least - 1e-6 && at <= plan.tall.most + 1e-6) [shape, best] = [s, off];
    }
    if (shape) H = Math.max(1, Math.round(W / shape.ratio));
  }
  return { value: shape?.value ?? shapeOf(W, H), px: H, height: H, ...(shape ? { shape: shape.label } : {}) };
}

/** The HUD's words for a shape's bottom edge: its size, and the shape it snapped to ("480 × 270, 16:9"). */
export const ratioLabel = (plan: RatioPlan) => (v: DragValue) =>
  `${Math.round(plan.start.w)} × ${Math.round(v.height ?? v.px)}${v.shape ? `, ${v.shape}` : ''}`;

/** The HUD's words for a corner: its size, and the shape it snapped to ("480 × 270, 16:9"). */
export const cornerLabel = (v: DragValue) => `${Math.round(v.px)} × ${Math.round(v.height ?? 0)}${v.shape ? `, ${v.shape}` : ''}`;

/** The CSS a size preview gives the box: each style it writes, as the stylesheet names it. */
export function sizeDecls(property: SizeProperty, v: DragValue): Array<[string, string]> {
  const writes = [{ property, value: v.value }, ...(v.also ?? [])];
  return writes.map((x) => [SIZE_CSS[x.property as SizeProperty] ?? x.property, cssOf(x.value)]);
}

// ---------------------------------------------------------------------------
// Column sizes
// ---------------------------------------------------------------------------

/** The splits a column divider snaps to, as the left column's part of the two: 1:4, 1:3, 1:2, 2:3, 1:1 and back. */
export const RATIO_STOPS = [1 / 5, 1 / 4, 1 / 3, 2 / 5, 1 / 2, 3 / 5, 2 / 3, 3 / 4, 4 / 5];
/** The narrowest either column of a pair gets, as its part of the two. */
/** The least share of its pair a column keeps when a divider is dragged. */
export const MIN_SPLIT = 0.05;
/** Where column sizes for All sizes apply: from tablet up, as the stylesheet writes them. */
export const WIDE_MEDIA = '(min-width: 768px)';

/** The rules on a target, weakest first, as the stylesheet cascades them: its design's, then its own. */
export function targetLayers(state: ProjectState, target: SpacingTarget): StyleLayer[] {
  if (!target.partId) return [{ styles: target.styles, strength: 1 }];
  const node = treeFor(state, target.owner)?.nodes[target.nodeId];
  if (node?.kind !== 'instance') return [];
  const inst = node as InstanceNode;
  const def = Object.hasOwn(state.components, inst.definitionId) ? state.components[inst.definitionId] : undefined;
  if (!def) return [];
  const part = Object.hasOwn(def.parts, target.partId) ? def.parts[target.partId] : undefined;
  const nodeId = part?.nodeId ?? (target.partId === 'root' ? def.tree?.rootIds[0] : undefined);
  const layers: StyleLayer[] = nodeId ? designLayers(def, nodeId, inst.variants) : [];
  // One card's own styles beat the placement's for every card.
  layers.push({ styles: target.itemId ? inst.overrides?.[target.partId] : target.styles, strength: 3, wideColumns: true });
  if (target.itemId) layers.push({ styles: target.styles, strength: 4, wideColumns: true });
  return layers;
}

/**
 * The value a selection shows at a size for the first of `properties` set, as the stylesheet cascades it (its design
 * with its variants, the placement, a card's own): what the readout names before a drag. Undefined when none of
 * these sets it (the theme's own CSS does), so a size is never named after a style it was not given.
 */
export function shownSpacing(state: ProjectState, target: SpacingTarget, shown: Size, properties: string[]): StyleValue | undefined {
  const at = cascadeStyles(targetLayers(state, target))[shown] ?? {};
  for (const p of properties) if (at[p] !== undefined) return at[p];
  return undefined;
}

/** The columns a target's grid has at a size, as fr shares: from its column sizes, or its column count. Null for
 *  anything else (a fixed or content-sized column, as many as fit). */
export function shownShares(state: ProjectState, target: SpacingTarget, shown: Size): number[] | null {
  const at = cascadeStyles(targetLayers(state, target))[shown] ?? {};
  if (at.gridTemplate !== undefined) return gridTemplateShares(at.gridTemplate);
  if (at.columns === undefined) return null;
  const n = Number(at.columns);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? Array.from({ length: n }, () => 1) : null;
}

/** How many columns a column sizes value makes, or null for as many as fit or a value the editor cannot read. */
function templateCount(value: StyleValue): number | null {
  const list = typeof value === 'string' ? readTrackList(value, 'columns') : null;
  return list && !list.autoFit ? list.tracks.length : null;
}

/** How many columns a size's styles give its grid: undefined where they set none, null where that is not known. */
function columnCount(at: Record<string, StyleValue>): number | null | undefined {
  if (at.gridTemplate !== undefined) return templateCount(at.gridTemplate);
  if (at.columns === undefined) return undefined;
  const n = Number(at.columns);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export interface SplitPlan {
  property: 'gridTemplate';
  label: string;
  /** Each column's fr share now. */
  shares: number[];
}

const GRID_NAMES = ['grid-template-columns', 'grid-template', 'grid'];

/**
 * Whether a grid's columns can be resized by their dividers: Column sizes offered here, at the size the canvas shows
 * (under All sizes not on a phone, which column sizes for All sizes leave its own layout), on a grid of two or more fr
 * columns (or a column count) that the page shows as wide as those shares make them, with nothing set that would keep
 * them (column sizes of the size shown under a change for All sizes, Custom CSS, or a card's own for a change to every
 * card).
 */
export function planSplit(
  state: ProjectState,
  target: SpacingTarget,
  scope: ResponsiveScope,
  shown: Size,
  layout: FrameLayout | null,
  edges: BoxEdges
): SplitPlan | null {
  if (scope === 'base' ? shown === 'phone' : scope !== shown) return null;
  if (!target.offered.includes('gridTemplate') || layout?.kind !== 'grid' || layout.columnGap === null) return null;
  const shares = shownShares(state, target, shown);
  if (!shares || shares.length < 2 || shares.length !== layout.cols.length) return null;
  // Column sizes for All sizes apply from tablet up, and take the place of the column counts set beside them, so a
  // drag at one size must leave every other of those sizes as many columns as it shows now: the column sizes of its
  // own there, or of a narrower size reaching it (Desktop's, on a Wide screen), else the new ones. A size's own scope
  // sizes only that size.
  // Where either count is unknown (fixed or as-many-as-fit columns), nothing is offered.
  const own = (sc: ResponsiveScope) => rulesAt(target.styles, sc);
  const reachingOwn = (size: Size) =>
    responsiveScopesAt(size)
      .filter((s) => s !== 'base')
      .map((s) => own(s).gridTemplate)
      .filter((v) => v !== undefined)
      .at(-1);
  if (scope === 'base') {
    const cascaded = cascadeStyles(targetLayers(state, target));
    for (const other of TABLET_AND_UP.sizes) {
      if (other === shown) continue;
      const at = cascaded[other] ?? {};
      // Laid out as a row or a stack there, column sizes have no effect.
      if (at.layout !== undefined && at.layout !== 'grid') continue;
      const before = columnCount(at);
      if (before === undefined) continue;
      const kept = reachingOwn(other);
      if (kept !== undefined && kept === at.gridTemplate) continue;
      const after = kept === undefined ? shares.length : templateCount(kept);
      if (before === null || after !== before) return null;
    }
  }
  // The page shows each column as wide as its share makes it, so nothing else (Custom CSS, a stronger rule) sizes
  // them: fr shares of less than 1 in all take only that part of the room.
  const room = contentBox(layout, edges).width - layout.columnGap * (shares.length - 1);
  const parts = Math.max(1, sum(shares));
  if (!(room > 0) || layout.cols.some((c, i) => Math.abs(c - (room * shares[i]) / parts) > 1.5)) return null;
  // Column sizes of the size shown, or of a narrower size reaching it (Desktop's on a Wide screen), keep its columns.
  if (
    scope === 'base' &&
    (reachingOwn(shown) !== undefined || responsiveScopesAt(shown).some((s) => s !== 'base' && customSets(own(s).customCss, GRID_NAMES)))
  )
    return null;
  if (customSets(own(scope).customCss, GRID_NAMES)) return null;
  const cardKeeps = (r: Record<string, StyleValue>) =>
    r.gridTemplate !== undefined || r.columns !== undefined || customSets(r.customCss, GRID_NAMES);
  if (
    target.everyItem &&
    target.items &&
    Object.values(target.items).some((s) => cardKeeps(rulesAt(s, 'base')) || cardKeeps(rulesAt(s, shown)))
  )
    return null;
  return { property: 'gridTemplate', label: STYLE_PROP_MAP.gridTemplate?.label ?? 'Column sizes', shares };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** A share rounded to at least four places, and to four significant figures of a pair that small. */
const roundIn = (n: number, pair: number) => {
  const places = Math.min(10, Math.max(4, 4 - Math.floor(Math.log10(pair))));
  return Math.round(n * 10 ** places) / 10 ** places;
};

/** Column sizes as written: each share as fr. */
export const sharesText = (shares: number[]) => shares.map((n) => `${n}fr`).join(' ');

/** Column sizes as a person reads them: each column's part of the row, in whole percent ("60%, 40%"). */
export function sharesPercent(shares: number[]): string {
  const total = sum(shares);
  return total > 0 ? shares.map((n) => `${Math.round((n / total) * 100)}%`).join(', ') : '';
}

/**
 * Where dragging the divider after column `index` by `travel` frame pixels gets to, from columns `a` and `b` pixels
 * wide. The two columns trade width and keep their total share; the others stay. Snapped, the split is the nearest of
 * RATIO_STOPS or the split it started at; exact, where the pointer is, in hundredths. Back where it started, the
 * columns are as they were, however narrow one of them was. Two columns that fill the grid are written with the
 * narrower one as 1fr (1fr 2fr, 1.5fr 1fr); otherwise each share is kept to four significant figures of the pair, so
 * the pair keeps its total and the split its ratio. Null when a column would get no share.
 */
export function splitDragValue(
  shares: number[],
  index: number,
  a: number,
  b: number,
  travel: number,
  exact: boolean,
  rtl: boolean
): { value: string; shares: number[] } | null {
  if (index < 0 || index + 1 >= shares.length || !(a + b > 0)) return null;
  const d = (finite(travel) ? travel : 0) * (rtl ? -1 : 1);
  const from = a / (a + b);
  const f = Math.min(1 - MIN_SPLIT, Math.max(MIN_SPLIT, (a + d) / (a + b)));
  const pick = exact ? f : [...RATIO_STOPS, from].reduce((best, s) => (Math.abs(s - f) < Math.abs(best - f) ? s : best));
  if (exact ? Math.abs(d) < 0.5 : pick === from) return { value: sharesText(shares), shares: [...shares] };
  return splitAt(shares, index, pick, round2);
}

/** The shares with the pair after `index` split at `pick` (the first's part of the two): see splitDragValue. */
function splitAt(shares: number[], index: number, pick: number, round: (n: number) => number): { value: string; shares: number[] } | null {
  const pair = shares[index] + shares[index + 1];
  let next = [...shares];
  if (shares.length === 2 && pair >= 1) {
    const r = pick / (1 - pick);
    next = r >= 1 ? [round(r), 1] : [1, round(1 / r)];
  } else {
    const left = roundIn(pair * pick, pair);
    next[index] = left;
    next[index + 1] = roundIn(pair - left, pair);
  }
  return next.every((n) => n > 0) ? { value: sharesText(next), shares: next } : null;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Where dragging the divider after column `index` gets to where it snaps to the column grid (#4901): the columns `a`
 * and `b` pixels wide with `gap` between them, the first starting at `from` (its left edge, or on a right-to-left page
 * its right edge), dragged `travel` frame pixels. The divider goes to the nearest gutter centre of the grid within
 * GRID_MAGNET, written to four places so the columns stay on the grid's lines. Null where no gutter centre is that
 * near, or the divider is back where it was pressed, so the drag snaps as it would without a grid.
 */
export function splitGridValue(
  grid: ColumnGridLayout,
  shares: number[],
  index: number,
  pair: { from: number; a: number; b: number; gap: number },
  travel: number,
  rtl: boolean
): { value: string; shares: number[]; grid: { lines: number[]; cols: number[] } } | null {
  const { a, b } = pair;
  if (index < 0 || index + 1 >= shares.length || !(a + b > 0)) return null;
  const d = (finite(travel) ? travel : 0) * (rtl ? -1 : 1);
  // Back where it was pressed, it is left as it was: the drag's own rules keep the columns.
  if (Math.abs(d) < 0.5) return null;
  const s = snapSplit(grid, { ...pair, rtl }, (a + d) / (a + b), MIN_SPLIT);
  if (!s) return null;
  const snap = { lines: s.lines, cols: s.cols };
  // Already on that line, to the pixel: the columns stay as they are. A divider a pixel off moves onto it.
  if (Math.abs(s.share * (a + b) - a) < 0.5) return { value: sharesText(shares), shares: [...shares], grid: snap };
  const next = splitAt(shares, index, s.share, round4);
  return next && { ...next, grid: snap };
}

/** The HUD's words for column sizes: the grid's columns either side where the divider of two snapped to them ("5 and
 *  7 cols (42%, 58%)"), else each column's part of the row. */
export function splitLabel(shares: number[], grid?: { cols: number[] }): string {
  const parts = sharesPercent(shares);
  return grid?.cols.length === 2 && shares.length === 2 ? `${grid.cols[0]} and ${colsText(grid.cols[1])} (${parts})` : parts;
}

/** Whether two splits lay columns out alike: the same parts, and (where they do not fill the grid) the same total. */
export function sameSplit(a: number[] | null, b: number[] | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const sa = sum(a);
  const sb = sum(b);
  if ((sa < 1 || sb < 1) && Math.abs(sa - sb) > 1e-3) return false;
  return a.every((n, i) => Math.abs(n / sa - b[i] / sb) < 1e-3);
}

/** The CSS a column preview gives the grid: its columns as the stylesheet writes these sizes. */
export function splitDecls(value: string): Array<[string, string]> {
  const decl = styleToCss('gridTemplate', value)[0];
  return decl ? [['grid-template-columns', decl.slice(decl.indexOf(':') + 1).trim()]] : [];
}

/** The media query a column preview applies under: for All sizes, tablet up, where the stylesheet applies it. */
export const splitMedia = (scope: ResponsiveScope): string | null => (scope === 'base' ? WIDE_MEDIA : previewMedia(scope));

// ---------------------------------------------------------------------------
// Keeping handles apart
// ---------------------------------------------------------------------------

/** What a handle on the overlay sets: padding, margin and gap are bars; a column divider, a max width, a grid item's
 *  span edge and a component's edge are grips; a size is a square on the edge that moves (a bar's target), and a corner
 *  one on the corner (a grip's). */
/** A handle's kind, or (`add`) one of the canvas's Add buttons, which handles placed after it keep clear of. */
export type HandleKind = 'padding' | 'margin' | 'gap' | 'width' | 'split' | 'span' | 'size' | 'corner' | 'edge' | 'add';

/** A handle on the overlay: what it is, where it sits and which way it drags. `add` is one of the selection's own Add
 *  buttons, which stand over the handles, so a handle keeps clear of it. */
export interface Spot {
  x: number;
  y: number;
  axis: 'x' | 'y';
  kind: HandleKind;
}

/** Half an Add button's target: .ov-add's 22px button, its press reaching 5px past it. */
export const ADD_HALF = 16;
/** Half a bar handle's target along its bar: .ov-space-handle runs a padding, margin or gap bar 32px along it. */
export const LONG_HALF = 16;

/**
 * Half a handle's press target each way, in overlay pixels, as .ov-space-handle draws it: a 24px square (WCAG 2.5.8),
 * which a bar runs LONG_HALF either side along its length (across a column, down a row's edge).
 */
export function hitHalves(h: { kind: HandleKind; axis: 'x' | 'y' }): { hx: number; hy: number } {
  if (h.kind === 'add') return { hx: ADD_HALF, hy: ADD_HALF };
  if (h.kind === 'split' || h.kind === 'width' || h.kind === 'span' || h.kind === 'corner' || h.kind === 'edge')
    return { hx: GRIP_HALF, hy: GRIP_HALF };
  return h.axis === 'y' ? { hx: LONG_HALF, hy: GRIP_HALF } : { hx: GRIP_HALF, hy: LONG_HALF };
}

/**
 * Where a handle can sit clear of those already placed, so a press always reaches the handle it was aimed at: at
 * `prefer`, or the nearest point to it along `slide` (a stretch of its gutter or edge, `from` to `to` along one axis)
 * where it touches none of them (of two as near, the later one along). Null when the whole stretch is taken.
 */
export function freeSpot(placed: Spot[], prefer: Spot, slide: { along: 'x' | 'y'; from: number; to: number }): Spot | null {
  if (!(slide.to >= slide.from)) return null;
  const down = slide.along === 'y';
  const across = down ? prefer.x : prefer.y;
  // Each target's half along the slide and across it, as the canvas draws it (a bar is longer along its length).
  const along = (s: Spot) => (down ? hitHalves(s).hy : hitHalves(s).hx);
  const acrossHalf = (s: Spot) => (down ? hitHalves(s).hx : hitHalves(s).hy);
  // Each handle level with the moving one keeps it out of the open stretch around it.
  const blocked = placed.flatMap((p) => {
    if (Math.abs((down ? p.x : p.y) - across) >= acrossHalf(p) + acrossHalf(prefer)) return [];
    const at = down ? p.y : p.x;
    const half = along(p) + along(prefer);
    return [[at - half, at + half] as const];
  });
  const start = Math.min(slide.to, Math.max(slide.from, down ? prefer.y : prefer.x));
  const free = (v: number) => v >= slide.from && v <= slide.to && blocked.every(([a, b]) => v <= a || v >= b);
  const spots = [start, ...blocked.flat()].filter(free);
  if (!spots.length) return null;
  const best = spots.reduce((m, v) => {
    const d = Math.abs(v - start);
    const dm = Math.abs(m - start);
    return d < dm || (d === dm && v > m) ? v : m;
  });
  return down ? { ...prefer, y: best } : { ...prefer, x: best };
}

/**
 * Where a padding or margin handle can sit along its edge, clear of those already placed: the nearest clear place
 * within `reach` of the box's own stretch of that edge (`lo` to `hi`), past its corners if need be, else further along
 * the page (`size` long, where it is known), its whole target on the page either way. Null when no place is clear.
 */
export function edgeSpot(placed: Spot[], prefer: Spot, edge: { lo: number; hi: number; reach: number; size?: number }): Spot | null {
  const along = prefer.axis === 'y' ? 'x' : 'y';
  const { hx, hy } = hitHalves(prefer);
  const half = along === 'x' ? hx : hy;
  const keep = (v: number) => (edge.size === undefined ? v : Math.max(half, Math.min(v, edge.size - half)));
  return (
    freeSpot(placed, prefer, { along, from: keep(edge.lo - edge.reach), to: keep(edge.hi + edge.reach) }) ??
    freeSpot(placed, prefer, { along, from: keep(-Infinity), to: keep(Infinity) })
  );
}

/** The part of the page a handle can be pressed on, in overlay pixels: what the canvas shows of the frame, less the
 *  boxes drawn over the page there (a header that stays in view, which hides the selection's outline too). */
export interface HandleView {
  left: number;
  top: number;
  right: number;
  bottom: number;
  covers: ReadonlyArray<{ left: number; top: number; width: number; height: number }>;
}

/**
 * Where a handle can be pressed in `view`: where it is, when its whole target is shown and clear of every cover; else the
 * nearest place along `slide` (its own edge, `from` to `to` along one axis) with room for the whole target; null when
 * nowhere on that edge can be reached (a corner has no edge to slide along), so the handle is not drawn where it would
 * seem to belong to something else.
 */
export function reachableAt(
  at: { x: number; y: number },
  half: { hx: number; hy: number },
  view: HandleView,
  slide: { along: 'x' | 'y'; from: number; to: number } | null
): { x: number; y: number } | null {
  // Half a pixel either way, for boxes the page and the zoom round differently.
  const e = 0.5;
  const clear = (p: { x: number; y: number }) =>
    p.x - half.hx >= view.left - e &&
    p.x + half.hx <= view.right + e &&
    p.y - half.hy >= view.top - e &&
    p.y + half.hy <= view.bottom + e &&
    !view.covers.some(
      (c) =>
        c.left < p.x + half.hx - e &&
        c.left + c.width > p.x - half.hx + e &&
        c.top < p.y + half.hy - e &&
        c.top + c.height > p.y - half.hy + e
    );
  if (clear(at)) return at;
  if (!slide) return null;
  const down = slide.along === 'y';
  const h = down ? half.hy : half.hx;
  const lo = Math.max(slide.from, (down ? view.top : view.left) + h);
  const hi = Math.min(slide.to, (down ? view.bottom : view.right) - h);
  if (hi < lo) return null;
  const now = down ? at.y : at.x;
  // Its own place kept in reach, then each cover's sides, nearest first.
  const spots = [
    Math.max(lo, Math.min(now, hi)),
    lo,
    hi,
    ...view.covers.flatMap((c) => (down ? [c.top - h, c.top + c.height + h] : [c.left - h, c.left + c.width + h]))
  ]
    .filter((v) => v >= lo && v <= hi)
    .sort((m, n) => Math.abs(m - now) - Math.abs(n - now));
  for (const v of spots) {
    const p = down ? { x: at.x, y: v } : { x: v, y: at.y };
    if (clear(p)) return p;
  }
  return null;
}

/**
 * Where a margin handle can sit clear of the page's words beside the selection (`text`, #6725) as well as of what
 * reachableClearOf kept it off (`also`, and the view's covers): where it is when its target touches none of the words,
 * else the nearest place along `slide` that touches none of them (and no Add button or handle in `also`, where there is
 * such a place). Null when the words cover its whole edge in sight: the handle is then left out, and the Style panel
 * still sets the margin.
 */
export function clearOfText(
  at: { x: number; y: number },
  half: { hx: number; hy: number },
  view: HandleView,
  slide: { along: 'x' | 'y'; from: number; to: number } | null,
  also: HandleView['covers'],
  text: HandleView['covers']
): { x: number; y: number } | null {
  // Half a pixel either way, as reachableAt allows, for boxes the page and the zoom round differently.
  const e = 0.5;
  const touches = (t: HandleView['covers'][number]) =>
    t.width > 0 &&
    t.height > 0 &&
    t.left < at.x + half.hx - e &&
    t.left + t.width > at.x - half.hx + e &&
    t.top < at.y + half.hy - e &&
    t.top + t.height > at.y - half.hy + e;
  if (!text.some(touches)) return at;
  // As reachableClearOf does, kept off an Add button where there is room, and never left out only for one.
  const words = [...view.covers, ...text];
  return (
    (also.length ? reachableAt(at, half, { ...view, covers: [...words, ...also] }, slide) : null) ??
    reachableAt(at, half, { ...view, covers: words }, slide)
  );
}

/** Below this zoom, a selected box shorter on screen than HANDLE_MIN_H pixels draws no spacing handles or move grip, and
 *  words close beside it take them away (#5922). */
export const HANDLE_ZOOM = 0.75;

/** The words beside the selection its margin handles keep off (#6725), at zoom `z`: at HANDLE_ZOOM and closer, where its
 *  handles show however near the words are. Further out, words this near take the handles away altogether. */
export function marginWords<T>(z: number, near: T[]): T[] {
  return z >= HANDLE_ZOOM ? near : [];
}

/** A handle as it is drawn: what it is, where it sits, and the bands it lights, along which it slides. */
export interface PlacedHandle {
  id: string;
  kind: HandleKind;
  axis: 'x' | 'y';
  at: { x: number; y: number };
  bands: ReadonlyArray<{ left: number; top: number; width: number; height: number }>;
}

/** A handle's press target, centred where it sits (hitHalves). */
export function handleTarget(g: { at: { x: number; y: number }; kind: HandleKind; axis: 'x' | 'y' }) {
  const { hx, hy } = hitHalves(g);
  return { left: g.at.x - hx, top: g.at.y - hy, width: hx * 2, height: hy * 2 };
}

/** The stretch of its own edge a handle slides along, over its bands (or the box `box` without any): none for a corner. */
export function handleSlide(
  g: PlacedHandle,
  box: { left: number; top: number; width: number; height: number }
): { along: 'x' | 'y'; from: number; to: number } | null {
  if (g.kind === 'corner') return null;
  const ys = g.bands.length ? g.bands : [box];
  return g.axis === 'x'
    ? { along: 'y', from: Math.min(...ys.map((r) => r.top)), to: Math.max(...ys.map((r) => r.top + r.height)) }
    : { along: 'x', from: Math.min(...ys.map((r) => r.left)), to: Math.max(...ys.map((r) => r.left + r.width)) };
}

/**
 * The handles as drawn, with each margin handle kept off the page's `words` beside the selection (#6725): slid along
 * its edge (clearOfText) to the nearest place clear of them and of every other handle, which stay where they are, and
 * clear of the Add buttons (`adds`) where there is room; with nowhere clear of the words, left out. The one the pointer
 * holds (`pointer`) stays where it is. The one with keyboard focus (`focused`) keeps the place along its edge it had
 * when focus came to it (`focusAt`) while that place is in sight, so it never moves off under a step; with nowhere
 * clear, it is drawn where it would be without the words, so a change is never cut short.
 */
export function marginsOffWords<G extends PlacedHandle>(
  grips: G[],
  words: HandleView['covers'],
  view: HandleView,
  adds: HandleView['covers'],
  box: { left: number; top: number; width: number; height: number },
  held: { pointer?: string | null; focused?: string | null; focusAt?: { id: string; at: number } | null } = {}
): G[] {
  if (!words.length) return grips;
  return grips.flatMap((g) => {
    if (g.kind !== 'margin' || g.id === held.pointer) return [g];
    const pin = held.focusAt;
    if (pin && pin.id === g.id && g.id === held.focused) {
      const at = g.axis === 'y' ? { ...g.at, x: pin.at } : { ...g.at, y: pin.at };
      // Only while that place is still in sight: scrolled out of it, it goes where it can be seen, as the rest do.
      if (reachableAt(at, hitHalves(g), view, null)) return [{ ...g, at }];
    }
    const others = grips.filter((o) => o.id !== g.id).map(handleTarget);
    const at = clearOfText(g.at, hitHalves(g), { ...view, covers: [...view.covers, ...others] }, handleSlide(g, box), adds, words);
    if (at) return [at === g.at ? g : { ...g, at }];
    return g.id === held.focused ? [g] : [];
  });
}

/**
 * Where a handle can be pressed in `view` (reachableAt), clear of `also` too: the canvas's Add buttons, drawn over the
 * handles, whose press they would take, and the handles already placed. Where its edge has no such place in sight, the
 * view's own covers alone, so a handle is never left out only for an Add button in its way.
 */
export function reachableClearOf(
  at: { x: number; y: number },
  half: { hx: number; hy: number },
  view: HandleView,
  slide: { along: 'x' | 'y'; from: number; to: number } | null,
  also: HandleView['covers'],
  kind?: HandleKind
): { x: number; y: number } | null {
  // On a short edge the initial size grip can sit just past a corner. If a header covers it, the
  // opposite corner has the same reach. Limiting the search to the box puts it over the padding grip.
  if (kind === 'size' && slide) slide = { ...slide, from: slide.from - 2 * LONG_HALF, to: slide.to + 2 * LONG_HALF };
  const clearOfAll = also.length ? reachableAt(at, half, { ...view, covers: [...view.covers, ...also] }, slide) : null;
  const placed = clearOfAll ?? reachableAt(at, half, view, slide);
  if (placed || kind !== 'padding' || slide?.along !== 'x') return placed;
  // At Fit a narrow padding band can be shorter than the press target. If its centre is still
  // visible just below a sticky header, bring the rest of the target below the header as well.
  for (const cover of view.covers) {
    const below = cover.top + cover.height;
    if (at.y < below || at.y >= below + half.hy) continue;
    const clear = reachableAt({ x: at.x, y: below + half.hy }, half, { ...view, covers: [...view.covers, ...also] }, slide);
    if (clear) return clear;
  }
  return null;
}
