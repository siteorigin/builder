/**
 * The canvas's resize and split handles snapping to the column grid (#4901): where a dragged edge or divider is drawn
 * to a column's edge or a gutter's centre, as columnGridLayout lays the columns out (the same layout the grid is drawn
 * from, in frame pixels from the page's left edge). Pure, for layout-drag and the canvas overlay to share.
 */
import type { ColumnGridLayout } from './column-grid';

/** Within this many frame pixels of a column's edge (or a gutter's centre), a dragged edge (or divider) takes it. */
export const GRID_MAGNET = 12;
/** How near, in frame pixels, an edge has to be to a column's edge to count as on it. */
const ON_LINE = 1;

/** Where a drag snapped to the grid: the grid lines it is on, in frame pixels, and the columns each part spans. */
export interface GridSnap {
  lines: number[];
  /** A width's columns (one count), a divider's on either side of it (two); empty where a part does not start and end on
   *  a column's edge, so its columns cannot be counted. */
  cols: number[];
  /** A width's border box as it lands on the grid, in frame pixels: the span the readout names. */
  span?: number;
}

/** Every column's left and right edge, in frame pixels, left to right. */
export function columnEdges(grid: ColumnGridLayout): number[] {
  return grid.columns.flatMap((c) => [c.left, c.left + c.width]).sort((a, b) => a - b);
}

/** The centre of every gutter between two columns, in frame pixels, left to right. */
export function gutterCentres(grid: ColumnGridLayout): number[] {
  return grid.columns.slice(0, -1).map((c) => c.left + c.width + grid.gutter / 2);
}

/**
 * How many columns lie between `lo` and `hi` (frame pixels) where the stretch starts on a column's left edge and ends
 * on a column's right edge; null for any other stretch.
 */
export function columnsBetween(grid: ColumnGridLayout, lo: number, hi: number): number | null {
  const first = grid.columns.findIndex((c) => Math.abs(c.left - lo) <= ON_LINE);
  const last = grid.columns.findIndex((c) => Math.abs(c.left + c.width - hi) <= ON_LINE);
  return first >= 0 && last >= first ? last - first + 1 : null;
}

/**
 * Where a box's width snaps to the grid as one of its edges is dragged: its border box from `left` to `right` when the
 * press began, the `side` that moves, and `factor` 2 where both edges move (a box its container centres). `raw` is the
 * border-box width the drag reaches. With one edge moving, that edge goes to the nearest column edge on its side of
 * the edge that holds; with both moving, only to one whose mirror across the box's centre is a column edge too, so the
 * box keeps an even span about its centre. Taken within GRID_MAGNET of where the moving edge would be, and only between
 * `least` and `most` (border-box widths). Null where no grid line is that near.
 */
export function snapWidth(
  grid: ColumnGridLayout,
  box: { left: number; right: number },
  side: 'left' | 'right',
  factor: 1 | 2,
  raw: number,
  range: { least: number; most: number }
): (GridSnap & { width: number }) | null {
  if (!Number.isFinite(raw)) return null;
  const edges = columnEdges(grid);
  const centre = (box.left + box.right) / 2;
  let best: (GridSnap & { width: number }) | null = null;
  let gap = GRID_MAGNET;
  for (const e of edges) {
    let lo: number;
    let hi: number;
    // The grid lines the box's edges land on: the column edges themselves, as the grid draws them.
    let lines: number[];
    if (factor === 2) {
      // Each edge mirrored across the centre: the box's left and right edges for that width, the mirror a column edge
      // too.
      const half = Math.abs(e - centre);
      [lo, hi] = [centre - half, centre + half];
      const other = e < centre ? hi : lo;
      const match = edges.find((x) => Math.abs(x - other) <= ON_LINE);
      if (match === undefined) continue;
      lines = [Math.min(e, match), Math.max(e, match)];
    } else if (side === 'right') [lo, hi, lines] = [box.left, e, [e]];
    else [lo, hi, lines] = [e, box.right, [e]];
    const width = hi - lo;
    if (!(width > 0) || width < range.least - 1e-6 || width > range.most + 1e-6) continue;
    // How far the moving edge is from where the pointer would put it.
    const d = Math.abs(width - raw) / factor;
    if (d < gap) {
      gap = d;
      const n = columnsBetween(grid, lo, hi);
      best = { width, lines, cols: n === null ? [] : [n], span: width };
    }
  }
  return best;
}

/**
 * Where a column divider snaps to the grid: the divider between two grid columns `a` and `b` pixels wide, the first
 * starting at `from` (its left edge, or on a right-to-left page its right edge) with `gap` between them, and the
 * first's share `raw` of the two the drag reaches. The divider (the middle of the gap) goes to the nearest gutter
 * centre within GRID_MAGNET, so the two columns line up with the grid's, keeping each at least `min` of the pair.
 * Null where no gutter centre is that near.
 */
export function snapSplit(
  grid: ColumnGridLayout,
  pair: { from: number; a: number; b: number; gap: number; rtl: boolean },
  raw: number,
  min: number
): (GridSnap & { share: number }) | null {
  const { from, a, b, gap, rtl } = pair;
  const room = a + b;
  if (!(room > 0) || !Number.isFinite(raw)) return null;
  const sign = rtl ? -1 : 1;
  // The far edge of the second column, which a divider never moves.
  const to = from + sign * (room + gap);
  let best: (GridSnap & { share: number }) | null = null;
  let off = GRID_MAGNET;
  for (const g of gutterCentres(grid)) {
    const first = (g - from) * sign - gap / 2;
    const share = first / room;
    if (share < min - 1e-9 || share > 1 - min + 1e-9) continue;
    const d = Math.abs(first - raw * room);
    if (d < off) {
      off = d;
      // Each column's own stretch, left to right, as the page lays it out (its own gap either side of the divider), to
      // count the grid's columns it covers: none where its edges miss the grid's.
      const near = g - (sign * gap) / 2;
      const far = g + (sign * gap) / 2;
      const spans: Array<[number, number]> = [
        [Math.min(from, near), Math.max(from, near)],
        [Math.min(far, to), Math.max(far, to)]
      ];
      const counts = spans.map(([lo, hi]) => columnsBetween(grid, lo, hi));
      best = { share, lines: [g], cols: counts.every((n) => n !== null) ? (counts as number[]) : [] };
    }
  }
  return best;
}

/** A count of columns as the readout says it. */
export const colsText = (n: number) => `${n} ${n === 1 ? 'col' : 'cols'}`;
