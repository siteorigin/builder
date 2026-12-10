/**
 * Shape checks for what the preview frame sends. The previewed site runs project code (custom components
 * included), so its messages are read as untrusted input: anything malformed is dropped, never thrown on.
 */
import type { BridgeDesc } from '@shared/model';

export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where a selection with no size sits, not a box of its own (#4515): drawn as a hairline, with nothing placed on it. */
  anchor?: true;
}

const MAX_RECTS = 500;
const MAX_CHAIN = 1000;
const MAX_FIELD = 2000;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max = MAX_FIELD): v is string => typeof v === 'string' && v.length <= max;

export function isRect(v: unknown): v is FrameRect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width >= 0 && r.height >= 0;
}

/**
 * `next`, or `was` when it holds the same boxes in the same order: what is drawn from the boxes is left alone while the
 * page reports them unmoved (it reports every frame while anything on it moves).
 */
export function sameRects<T extends FrameRect>(next: T[], was: T[]): T[] {
  return next.length === was.length &&
    next.every(
      (r, i) => r.x === was[i].x && r.y === was[i].y && r.width === was[i].width && r.height === was[i].height && r.anchor === was[i].anchor
    )
    ? was
    : next;
}

/** A list of element boxes; anything that is not one is left out. */
export function rectList(v: unknown): FrameRect[] {
  if (!Array.isArray(v)) return [];
  return Array.from(v.slice(0, MAX_RECTS))
    .filter(isRect)
    .map((r) => ({
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      ...((r as { anchor?: unknown }).anchor === true ? { anchor: true as const } : {})
    }));
}

export interface FrameSides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The selected element's padding, border widths and margin, in frame pixels, its writing direction, and the
 *  selection it was measured for. */
export interface FrameSpacing {
  padding: FrameSides;
  border: FrameSides;
  margin: FrameSides;
  rtl: boolean;
  desc: BridgeDesc;
  /** How the box lays out what it holds and sits in its container, for its gap, width and column handles. */
  layout: FrameLayout | null;
  /** Its top and bottom margins that collapse into a larger one (#4513): absent when neither does. */
  collapse?: { top?: FrameCollapse; bottom?: FrameCollapse };
}

/** How the box whose margin wins stands to the selected one: its own other side, around it, inside it, or beside it. */
const COLLAPSE_RELATIONS = ['self', 'parent', 'ancestor', 'child', 'descendant', 'previous', 'above', 'next', 'below'] as const;
export type CollapseRelation = (typeof COLLAPSE_RELATIONS)[number];

/**
 * The larger margin one of the selected box's vertical margins collapses into, as the page lays them out: its size, the
 * side of its box it is on, how that box stands to the selected one, and that box as the page names it, when it does.
 */
export interface FrameCollapse {
  px: number;
  side: 'top' | 'bottom';
  relation: CollapseRelation;
  desc: BridgeDesc | null;
}

/** The most children a stack's gap handles are placed between, and the most rows a grid's are. */
export const MAX_LAYOUT_ITEMS = 50;
const MAX_COLUMNS = 12;
/** The most columns the grid around a selected item reports: a grid that matches the site's has the site's (#4902). */
const MAX_CELL_COLUMNS = 24;

/**
 * The selected box's layout, in frame pixels, as its gap, max width and column handles need it. `box` is its
 * border box, measured with the rest, so the other boxes can be placed against the outline the editor draws.
 */
export interface FrameLayout {
  box: FrameRect;
  /** Its content box: inside its padding, border and any scrollbar (on either side). Null when the page did not say. */
  inner: FrameRect | null;
  kind: 'flex' | 'grid' | 'block';
  /** The gaps the page uses now, in pixels (0 for `normal`); null where it could not say (one worked out with calc()). */
  rowGap: number | null;
  columnGap: number | null;
  /** A stack: its items run top to bottom, and may wrap onto more lines. */
  column: boolean;
  wrap: boolean;
  /** A stack spreads its spare room between its items (space between, around or evenly), so a gap may not show. */
  spread: boolean;
  /** A stack's or a grid's items in the page's order, each one's border box (a grid's break the gutters they span). */
  items: FrameRect[];
  /** A grid's columns and rows as the page sizes them, in order (the first column is on the right of a right-to-left page). */
  cols: number[];
  rows: number[];
  /** A grid's columns and rows start at its start edge: its spare room, if any, is after them. */
  packedCols: boolean;
  packedRows: boolean;
  /**
   * How wide it may be: centred in its container by margins on both sides (`auto`), its max width (null for none),
   * whether that width leaves out its padding and border, and the width its container gives it.
   */
  /**
   * `unknownMax`: a max width is set that the page works out from something it does not report (`max` is null). `min`:
   * its min width in pixels (0 for none, null for one the page works out from something it does not report).
   */
  width: { centered: boolean; max: number | null; unknownMax: boolean; min: number | null; content: boolean; basis: number } | null;
  /**
   * What its size handles need (#4896): the side that stays put as its width changes (`center` where both move; null
   * where the page could move either, or a grid's item, which its area sizes), and as its max width does
   * (`anchorMax`); which way its bottom goes as its height changes (`top` where the top holds, `middle` where both
   * edges move; null where the bottom holds), as its min height does (`riseMin`), and as an aspect ratio of its own
   * does at the width it has (`riseRatio`, #4900); whether its height
   * is its content's as authored (`auto`), its min height in pixels (0 for none, null for one the page works out from
   * something else, such as a percentage), its max height (null for none, or with `unknownMaxHeight` for one the page
   * works out from something else), what keeps its shape as its width changes (`shapeBy`: its `width` alone, a `ratio`
   * written with it, or null for neither), and whether its sizes are its content box's.
   */
  size: {
    anchor: SizeAnchor | null;
    anchorMax: SizeAnchor | null;
    rise: SizeRise | null;
    riseMin: SizeRise | null;
    riseRatio: SizeRise | null;
    /** Centred top to bottom in a row that grows with what it holds: how far its top sits below the row's, the most it
     *  grows from both edges before it is the row's tallest and grows from its top alone. Null where unknown. */
    slack: number | null;
    /** Whether its width grows as its left or right padding does (a box as wide as what it holds), and then the share
     *  of that growth its left edge takes (0: it holds, 0.5: the box stays centred, 1: its right holds); null where its
     *  width holds. */
    padGrow: { left: number | null; right: number | null; both: number | null };
    /** How short (its border box) what it holds keeps it whatever its shape: 0 for a picture or a scroller. */
    ratioLeast: number;
    autoHeight: boolean;
    minHeight: number | null;
    maxHeight: number | null;
    unknownMaxHeight: boolean;
    shapeBy: 'width' | 'ratio' | null;
    content: boolean;
  } | null;
  /** A grid item: the grid around it and the tracks it covers, for its span handles. Absent for anything else, and for a
   *  grid whose tracks the page could not place. */
  cell?: FrameCell;
}

/** One track of a grid along its axis: where it starts and how long it is, in frame pixels. */
export type FrameTrack = [from: number, size: number];

/**
 * The grid a selected item sits in, as the page lays it out: its columns (in track order: the first is on the right of
 * a right-to-left grid) and rows, and the tracks the item covers, each as the first (counted from 1) and how many.
 */
export interface FrameCell {
  cols: FrameTrack[];
  rows: FrameTrack[];
  col: [first: number, count: number];
  row: [first: number, count: number];
  rtl: boolean;
  /** The grid's row gap, and the height of a row a span adds past its last (null where the page does not give one). */
  rowGap: number | null;
  autoRow: number | null;
}

/** A share of a growth: 0, a half or 1, else none. */
const shareValue = (v: unknown): number | null => (v === 0 || v === 0.5 || v === 1 ? v : null);

const tracksOf = (v: unknown, max: number): FrameTrack[] | null => {
  const l = list(v, max);
  if (!l || !l.length) return null;
  const out: FrameTrack[] = [];
  for (const t of l) {
    if (!Array.isArray(t) || t.length !== 2 || !finite(t[0]) || Math.abs(t[0]) >= 100000 || !size(t[1])) return null;
    out.push([t[0], t[1]]);
  }
  return out;
};
const placedIn = (v: unknown, n: number): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] >= 1 && v[1] >= 1 && v[0] + v[1] - 1 <= n
    ? [v[0], v[1]]
    : null;

/** The grid around a selected item, as the frame reports it; null for anything malformed. */
export function cellOf(v: unknown): FrameCell | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const cols = tracksOf(r.cols, MAX_CELL_COLUMNS);
  const rows = tracksOf(r.rows, MAX_LAYOUT_ITEMS);
  if (!cols || !rows) return null;
  const col = placedIn(r.col, cols.length);
  const row = placedIn(r.row, rows.length);
  const opt = (n: unknown) => (size(n) ? n : null);
  return col && row ? { cols, rows, col, row, rtl: r.rtl === true, rowGap: opt(r.rowGap), autoRow: opt(r.autoRow) } : null;
}

export type SizeAnchor = 'left' | 'right' | 'center';
export type SizeRise = 'top' | 'middle';
const ANCHORS: readonly unknown[] = ['left', 'right', 'center'];
const RISES: readonly unknown[] = ['top', 'middle'];

const size = (n: unknown): n is number => finite(n) && n >= 0 && n < 100000;
// Array.from visits holes too (every and map would skip them, and let a sparse list through).
const list = (v: unknown, max: number): unknown[] | null => (Array.isArray(v) && v.length <= max ? Array.from(v) : null);
const sizes = (v: unknown, max: number): number[] | null => {
  const l = list(v, max);
  return l && l.every(size) ? (l as number[]) : null;
};
const gapOf = (v: unknown): number | null | undefined => (v === null ? null : size(v) ? v : undefined);

/** The layout the frame reports for the selection; null for anything malformed. A malformed list is dropped whole:
 *  one column left out would put every handle after it on the wrong gap. */
export function layoutOf(v: unknown): FrameLayout | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const rowGap = gapOf(r.rowGap);
  const columnGap = gapOf(r.columnGap);
  if (!isRect(r.box) || (r.kind !== 'flex' && r.kind !== 'grid' && r.kind !== 'block') || rowGap === undefined || columnGap === undefined)
    return null;
  const listed = list(r.items, MAX_LAYOUT_ITEMS);
  const items =
    listed && listed.every(isRect) ? (listed as FrameRect[]).map((i) => ({ x: i.x, y: i.y, width: i.width, height: i.height })) : [];
  const w = r.width && typeof r.width === 'object' ? (r.width as Record<string, unknown>) : null;
  const width =
    w && size(w.basis) && (w.max === null || size(w.max))
      ? {
          centered: w.centered === true,
          max: w.max as number | null,
          unknownMax: w.max === null && w.unknownMax === true,
          min: size(w.min) ? w.min : null,
          content: w.content === true,
          basis: w.basis
        }
      : null;
  const z = r.size && typeof r.size === 'object' ? (r.size as Record<string, unknown>) : null;
  const sized =
    z &&
    [z.anchor, z.anchorMax].every((a) => a === null || ANCHORS.includes(a)) &&
    [z.rise, z.riseMin, z.riseRatio].every((a) => a === null || RISES.includes(a)) &&
    size(z.ratioLeast) &&
    (z.minHeight === null || size(z.minHeight)) &&
    (z.maxHeight === null || size(z.maxHeight)) &&
    (z.shapeBy === null || z.shapeBy === 'width' || z.shapeBy === 'ratio')
      ? {
          // A width the page does not report has no side to drag.
          anchor: width ? (z.anchor as SizeAnchor | null) : null,
          anchorMax: width ? (z.anchorMax as SizeAnchor | null) : null,
          rise: z.rise as SizeRise | null,
          riseMin: z.riseMin as SizeRise | null,
          riseRatio: z.riseRatio as SizeRise | null,
          slack: size(z.slack) ? z.slack : null,
          padGrow: {
            left: shareValue((z.padGrow as Record<string, unknown> | undefined)?.left),
            right: shareValue((z.padGrow as Record<string, unknown> | undefined)?.right),
            both: shareValue((z.padGrow as Record<string, unknown> | undefined)?.both)
          },
          ratioLeast: z.ratioLeast as number,
          autoHeight: z.autoHeight === true,
          minHeight: z.minHeight as number | null,
          maxHeight: z.maxHeight as number | null,
          unknownMaxHeight: z.maxHeight === null && z.unknownMaxHeight === true,
          shapeBy: z.shapeBy as 'width' | 'ratio' | null,
          content: z.content === true
        }
      : null;
  const cell = cellOf(r.cell);
  const i = r.inner && typeof r.inner === 'object' ? (r.inner as Record<string, unknown>) : null;
  const inner =
    i && finite(i.x) && finite(i.y) && size(i.width) && size(i.height) ? { x: i.x, y: i.y, width: i.width, height: i.height } : null;
  return {
    box: { x: r.box.x, y: r.box.y, width: r.box.width, height: r.box.height },
    inner,
    kind: r.kind,
    rowGap,
    columnGap,
    column: r.column === true,
    wrap: r.wrap === true,
    spread: r.spread === true,
    items: r.kind === 'flex' || r.kind === 'grid' ? items : [],
    cols: (r.kind === 'grid' && sizes(r.cols, MAX_COLUMNS)) || [],
    rows: (r.kind === 'grid' && sizes(r.rows, MAX_LAYOUT_ITEMS)) || [],
    packedCols: r.packedCols === true,
    packedRows: r.packedRows === true,
    width,
    size: sized,
    ...(cell ? { cell } : {})
  };
}

function sidesOf(v: unknown, signed: boolean): FrameSides | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const ok = (n: unknown): n is number => finite(n) && Math.abs(n) < 100000 && (signed || n >= 0);
  return ok(r.top) && ok(r.right) && ok(r.bottom) && ok(r.left) ? { top: r.top, right: r.right, bottom: r.bottom, left: r.left } : null;
}

/** The spacing the frame reports for the selection; null for anything malformed (or none sent). */
export function spacingOf(v: unknown): FrameSpacing | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const padding = sidesOf(r.padding, false);
  const border = sidesOf(r.border, false);
  const margin = sidesOf(r.margin, true);
  if (!padding || !border || !margin || !str(r.ctx) || !str(r.node) || !str(r.items)) return null;
  const out: FrameSpacing = {
    padding,
    border,
    margin,
    rtl: r.rtl === true,
    // A code placement's part, and the one item of it, it was measured for (#4900).
    desc: {
      ctx: r.ctx,
      node: r.node,
      items: r.items,
      ...(str(r.part) && r.part ? { part: r.part } : {}),
      ...(str(r.part) && r.part && str(r.partItem) && r.partItem ? { partItem: r.partItem } : {})
    },
    layout: layoutOf(r.layout)
  };
  const c = r.collapse && typeof r.collapse === 'object' ? (r.collapse as Record<string, unknown>) : null;
  const top = c ? collapseOf(c.top, margin.top) : null;
  const bottom = c ? collapseOf(c.bottom, margin.bottom) : null;
  if (top || bottom) out.collapse = { ...(top ? { top } : {}), ...(bottom ? { bottom } : {}) };
  return out;
}

/** One side's collapse, when it is well formed: a winner larger than the side's own positive margin. */
function collapseOf(v: unknown, own: number): FrameCollapse | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (!finite(r.px) || !(own > 0) || !(r.px > own) || r.px >= 100000) return null;
  if ((r.side !== 'top' && r.side !== 'bottom') || !COLLAPSE_RELATIONS.includes(r.relation as CollapseRelation)) return null;
  const desc = str(r.ctx) && str(r.node) && str(r.items) && r.ctx && r.node ? { ctx: r.ctx, node: r.node, items: r.items } : null;
  return { px: r.px, side: r.side, relation: r.relation as CollapseRelation, desc };
}

/** The room an empty page keeps for its first step, in frame pixels, with the page it was asked for. */
export interface FrameEmptyArea {
  key: string;
  top: number;
  height: number;
  headerBottom: number;
}

export function emptyAreaOf(v: unknown): FrameEmptyArea | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (!str(r.key) || !finite(r.top) || !finite(r.height) || r.height < 0 || !finite(r.headerBottom)) return null;
  return { key: r.key, top: r.top, height: r.height, headerBottom: r.headerBottom };
}

/** Spacing site style sizes in request order, null where one has none; null for a malformed list. */
export function spaceSizes(v: unknown, expected: number): Array<number | null> | null {
  if (!Array.isArray(v) || v.length !== expected) return null;
  return Array.from(v, (n) => (finite(n) && n >= 0 && n < 100000 ? n : null));
}

/** Measured boxes in request order, where a missing (hidden) element is null; null for a malformed list. Each
 *  box has its element's CSS order (0 unless an Order style moves it among its siblings). */
export function measuredRects(
  v: unknown,
  expected: number
): Array<(FrameRect & { order: number; ordered?: true; many?: true; cssOrder?: number }) | null> | null {
  if (!Array.isArray(v) || v.length !== expected) return null;
  // Array.from visits holes too (map would skip them and leave them empty). `ordered`: its container lays its items out
  // by CSS order. `many`: more than one copy shows. `cssOrder`: its own Order, where that is not the one it is laid out
  // by (its container ignores Order).
  return Array.from(v, (r) => {
    if (!isRect(r)) return null;
    const f = r as { order?: unknown; ordered?: unknown; many?: unknown; cssOrder?: unknown };
    const own = typeof f.cssOrder === 'number' && Number.isSafeInteger(f.cssOrder) ? { cssOrder: f.cssOrder } : {};
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      order: orderOf(f.order),
      ...(f.ordered === true ? { ordered: true as const } : {}),
      ...(f.many === true ? { many: true as const } : {}),
      ...own
    };
  });
}
const orderOf = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : 0);

function isDesc(v: unknown): v is BridgeDesc {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return (
    str(d.ctx) &&
    str(d.node) &&
    str(d.items) &&
    (d.tag === undefined || str(d.tag, 200)) &&
    (d.text === undefined || str(d.text, 400)) &&
    (d.code === undefined || typeof d.code === 'boolean') &&
    (d.part === undefined || str(d.part, 200)) &&
    (d.partItem === undefined || str(d.partItem)) &&
    (d.slot === undefined || str(d.slot, 200)) &&
    (d.bind === undefined || str(d.bind, 600))
  );
}

/** A code placement's marked text the page says was double-clicked (see the bridge's textBindAt), or null. */
export function bindDescOf(v: unknown): (BridgeDesc & { bind: string }) | null {
  if (!isDesc(v) || typeof v.bind !== 'string' || !v.bind) return null;
  return { ctx: v.ctx, node: v.node, items: v.items, bind: v.bind };
}

/**
 * The marked text the selection shows that the editor's Edit text can begin on (see the bridge's selectedTexts): each
 * as a double-click names it, with whether the page shows it as rich text. At most 20; malformed entries are dropped.
 */
export function selectedTextsOf(v: unknown): (BridgeDesc & { bind: string; rich: boolean })[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).flatMap((t) => {
    const d = bindDescOf(t);
    return d && typeof (t as { rich?: unknown }).rich === 'boolean' ? [{ ...d, rich: (t as { rich: boolean }).rich }] : [];
  });
}

/** The element chain under the pointer, innermost first. A chain with any malformed entry is empty. */
export function chainOf(v: unknown): BridgeDesc[] {
  if (!Array.isArray(v) || v.length > MAX_CHAIN || !Array.from(v).every(isDesc)) return [];
  // A code component's marked part keeps its ID (and the item of its list it was picked in), and a placement's empty
  // slot its name; every other entry is as it always was.
  return v.map((d: BridgeDesc) => ({
    ctx: d.ctx,
    node: d.node,
    items: d.items,
    tag: d.tag,
    text: d.text,
    code: d.code,
    ...(d.part !== undefined ? { part: d.part } : {}),
    ...(d.part !== undefined && d.partItem !== undefined ? { partItem: d.partItem } : {}),
    ...(d.slot !== undefined ? { slot: d.slot } : {})
  }));
}

/**
 * What a comment pin lands on (#4547), as the page reports a click in Comment pin mode (`commentPoint`) or a pin let go
 * over it (`pointed`'s `pin`): the elements there, innermost first, each with its box (null where it shows none), and
 * for a click, where it landed in the frame's view and how far the page was scrolled. Null when malformed.
 */
export function pinChainOf(v: unknown): { chain: BridgeDesc[]; rects: Array<FrameRect | null>; nths: number[] } | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const chain = chainOf(p.chain);
  if (!Array.isArray(p.rects) || p.rects.length !== chain.length || (!chain.length && Array.isArray(p.chain) && p.chain.length))
    return null;
  const rects = p.rects.map((r: unknown) => (isRect(r) ? { x: r.x, y: r.y, width: r.width, height: r.height } : null));
  // Which copy of its descriptor's elements each one is: the first, unless the page says otherwise.
  const nths = chain.map((_, i) => {
    const n = Array.isArray(p.nths) ? (p.nths[i] as unknown) : 0;
    return Number.isInteger(n) && (n as number) > 0 && (n as number) < 10000 ? (n as number) : 0;
  });
  return { chain, rects, nths };
}
export function commentPointOf(v: unknown): {
  chain: BridgeDesc[];
  rects: Array<FrameRect | null>;
  nths: number[];
  at: { x: number; y: number };
  scroll: { x: number; y: number };
} | null {
  const pin = pinChainOf(v);
  const p = v as Record<string, unknown> | null;
  if (!pin || !p || !finite(p.x) || !finite(p.y)) return null;
  const scroll = Array.isArray(p.scroll) && p.scroll.length === 2 && p.scroll.every(finite) ? { x: p.scroll[0], y: p.scroll[1] } : null;
  return scroll ? { ...pin, at: { x: p.x, y: p.y }, scroll } : null;
}

/** What the page says is at a point while something is dragged over it (see the bridge's pointAt), or null. */
export function pointedAt(v: unknown): {
  chain: BridgeDesc[];
  rect: FrameRect | null;
  picture: { rect: FrameRect | null; src: string; own: boolean; inside: boolean } | null;
  scroll: string;
} | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const box = (r: unknown) => (isRect(r) ? { x: r.x, y: r.y, width: r.width, height: r.height } : null);
  // Where the page was scrolled to, as a key: boxes measured at another scroll no longer hold.
  const scroll = Array.isArray(p.scroll) && p.scroll.length === 2 && p.scroll.every(finite) ? p.scroll.join(',') : '';
  const pic = p.picture && typeof p.picture === 'object' ? (p.picture as Record<string, unknown>) : null;
  const picture = pic
    ? { rect: box(pic.rect), src: str(pic.src) ? pic.src : '', own: pic.own === true, inside: pic.inside === true || pic.own === true }
    : null;
  return { chain: chainOf(p.chain), rect: box(p.rect), picture, scroll };
}

/** An element descriptor the editor sent back (an edit's target), or null. */
export function descOrNull(v: unknown): BridgeDesc | null {
  return isDesc(v) ? v : null;
}

/** A placement's empty slot the page was asked to track, and where it shows (#657). */
export interface SlotBox {
  desc: BridgeDesc;
  box: FrameRect;
}

const MAX_SLOTS = 50;

/** The empty slots' boxes a page reports with its outlines (see the bridge's sendRects); a malformed entry is left out. */
export function slotBoxes(v: unknown): SlotBox[] {
  if (!Array.isArray(v)) return [];
  // Sliced by the array's own prototype: a page's array can carry a `slice` of its own.
  return (Array.prototype.slice.call(v, 0, MAX_SLOTS) as unknown[]).flatMap((e): SlotBox[] => {
    const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : null;
    if (!o || !isDesc(o.desc) || typeof o.desc.slot !== 'string' || !isRect(o.box)) return [];
    const { ctx, node, items, slot } = o.desc;
    return [{ desc: { ctx, node, items, slot }, box: { x: o.box.x, y: o.box.y, width: o.box.width, height: o.box.height } }];
  });
}

/**
 * A part of the selected placement that one of its split handles names (shared/part-variables.ts), where it first
 * shows: its box, its writing direction and, for a grid, its columns in track order (the first on the right of a
 * right-to-left grid).
 */
export interface FrameHandlePart {
  box: FrameRect;
  rtl: boolean;
  cols?: FrameTrack[];
  /** For a grid or a row of flex items: its content box across the page, and the gap between its columns. */
  inner?: { x: number; width: number };
  gap?: number;
  /**
   * Scaled, rotated, skewed or zoomed, by itself or what holds it: drawn at another size than its tracks and gaps, so no
   * divider that names it is drawn.
   */
  distorted?: true;
}

/** The parts the frame measured for the selection's split handles, by part ID; anything malformed is left out. */
export function handlePartsOf(v: unknown): Record<string, FrameHandlePart> {
  const out: Record<string, FrameHandlePart> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [id, p] of Object.entries(v).slice(0, 24)) {
    if (!/^[A-Za-z_$][\w$-]{0,59}$/.test(id) || !p || typeof p !== 'object') continue;
    const r = p as Record<string, unknown>;
    if (!isRect(r.box)) continue;
    const cols = r.cols === undefined ? null : tracksOf(r.cols, MAX_CELL_COLUMNS);
    const inner = r.inner as Record<string, unknown> | undefined;
    const fine = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
    const row = inner && typeof inner === 'object' && fine(inner.x) && fine(inner.width) && inner.width > 0;
    if (r.distorted === true) {
      out[id] = { box: { x: r.box.x, y: r.box.y, width: r.box.width, height: r.box.height }, rtl: r.rtl === true, distorted: true };
      continue;
    }
    out[id] = {
      box: { x: r.box.x, y: r.box.y, width: r.box.width, height: r.box.height },
      rtl: r.rtl === true,
      ...(cols ? { cols } : {}),
      ...(row ? { inner: { x: inner.x as number, width: inner.width as number } } : {}),
      ...(fine(r.gap) && r.gap >= 0 ? { gap: r.gap } : {})
    };
  }
  return out;
}
