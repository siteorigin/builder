/**
 * Width and column-split handles snapping to the column grid (#4901): the grid's lines as columnGridLayout lays them
 * out, the width or split a drag near one takes, and what the readout says of it.
 */
import { describe, expect, it } from 'vitest';
import { COLUMN_GRID_DEFAULTS, columnGridLayout, type ColumnGridLayout } from '../../src/renderer/src/lib/column-grid';
import { GRID_MAGNET, columnEdges, columnsBetween, gutterCentres, snapSplit, snapWidth } from '../../src/renderer/src/lib/grid-snap';
import { gridWidthLabel, splitGridValue, splitLabel, widthGridValue, MIN_SPLIT } from '../../src/renderer/src/lib/layout-drag';
import { dragLabel } from '../../src/renderer/src/lib/spacing-drag';

// Foundation's grid at 1280: 12 columns of 78px with 24px gutters, from 40 to 1240. Column k (from 1) runs from
// 40 + (k - 1) * 102 to 118 + (k - 1) * 102.
const GRID: ColumnGridLayout = columnGridLayout(1280, COLUMN_GRID_DEFAULTS, { content: 1200, margin: 24, columns: 12, gutter: 24 })!;
const colLeft = (k: number) => 40 + (k - 1) * 102;
const colRight = (k: number) => 118 + (k - 1) * 102;
const ANY = { least: 0, most: 5000 };

describe('the column grid’s lines', () => {
  it('lays out the grid the snapping reads', () => {
    expect(GRID.columns).toHaveLength(12);
    expect(GRID.columns[4]).toEqual({ left: colLeft(5), width: 78 });
    expect(columnEdges(GRID)).toHaveLength(24);
    expect(gutterCentres(GRID)[3]).toBe(colRight(4) + 12);
  });

  it('counts the columns a stretch covers only when it starts and ends on column edges', () => {
    expect(columnsBetween(GRID, colLeft(1), colRight(5))).toBe(5);
    expect(columnsBetween(GRID, colLeft(4), colRight(9))).toBe(6);
    expect(columnsBetween(GRID, colLeft(1) + 10, colRight(5))).toBeNull();
    expect(columnsBetween(GRID, colLeft(5), colRight(4))).toBeNull();
  });
});

describe('a width edge snapping to the grid', () => {
  const box = { left: colLeft(1), right: 700 };

  it('takes the column edge its moving edge is near, with the span it makes', () => {
    // The right edge dragged to 520: column 5's right edge (526) is 6px away.
    const s = snapWidth(GRID, box, 'right', 1, 520 - colLeft(1), ANY)!;
    expect(s.width).toBe(486);
    expect(s.lines).toEqual([colRight(5)]);
    expect(s.cols).toEqual([5]);
  });

  it('takes a column’s start edge too, and the left edge from the right one that holds', () => {
    // Column 6's left edge (550) for a right edge dragged to 545.
    expect(snapWidth(GRID, box, 'right', 1, 545 - colLeft(1), ANY)!.lines).toEqual([colLeft(6)]);
    const fromLeft = snapWidth(GRID, { left: 300, right: colRight(12) }, 'left', 1, colRight(12) - colLeft(3) - 5, ANY)!;
    expect(fromLeft.lines).toEqual([colLeft(3)]);
    expect(fromLeft.cols).toEqual([10]);
  });

  it('leaves an edge further than the magnet from every line, and one past what the box may reach', () => {
    // 448 (column 5's start) and 526 are each more than GRID_MAGNET from 487.
    expect(snapWidth(GRID, box, 'right', 1, 487 - colLeft(1), ANY)).toBeNull();
    expect(snapWidth(GRID, box, 'right', 1, 520 - colLeft(1), { least: 0, most: 480 })).toBeNull();
    expect(GRID_MAGNET).toBeLessThan(GRID.gutter);
  });

  it('counts no columns where the edge that holds is off the grid', () => {
    const s = snapWidth(GRID, { left: 60, right: 700 }, 'right', 1, 520 - 60, ANY)!;
    expect(s.lines).toEqual([colRight(5)]);
    expect(s.cols).toEqual([]);
  });

  it('keeps a centred box to an even span about its centre, both edges on the grid', () => {
    // Centred on the page (640): six columns from column 4 to column 9 are 588px wide.
    const centred = { left: 340, right: 940 };
    const s = snapWidth(GRID, centred, 'right', 2, 595, ANY)!;
    expect(s.width).toBe(colRight(9) - colLeft(4));
    expect(s.lines).toEqual([colLeft(4), colRight(9)]);
    expect(s.cols).toEqual([6]);
    // Eight columns, from either edge.
    expect(snapWidth(GRID, centred, 'left', 2, colRight(10) - colLeft(3) - 10, ANY)!.cols).toEqual([8]);
  });

  it('never snaps a centred box whose centre leaves its mirrored edge off the grid', () => {
    // Centred at 600, between columns: no column edge's mirror is another column edge.
    const off = { left: 300, right: 900 };
    for (const raw of [400, 500, 588, 700, 800]) expect(snapWidth(GRID, off, 'right', 2, raw, ANY)).toBeNull();
  });
});

describe('a width value on the grid', () => {
  it('writes the width that puts the border box’s edge on the line, less its padding and border', () => {
    // Content-box sizing with 20px of padding a side: the border box is 40px wider than the width written.
    const v = widthGridValue(GRID, { left: colLeft(1), right: 700 }, 620, 'right', 1, 440, { least: 0, most: 1200 })!;
    expect(v).toEqual({ value: '446px', px: 446, grid: { lines: [colRight(5)], cols: [5], span: 486 } });
    expect(gridWidthLabel(v, dragLabel)).toBe('5 cols (486 px)');
  });

  it('writes whole pixels and says the plain value where no columns can be counted', () => {
    const v = widthGridValue(GRID, { left: 60, right: 700 }, 640, 'right', 1, 462.4, ANY)!;
    expect(v.px).toBe(colRight(5) - 60);
    expect(v.value).toBe(`${colRight(5) - 60}px`);
    expect(gridWidthLabel(v, dragLabel)).toBe(`${colRight(5) - 60}px`);
  });

  it('leaves a max width out at its container’s width to the drag’s own rules', () => {
    // The container is exactly the grid's twelve columns: the full span is the container's width.
    const full = colRight(12) - colLeft(1);
    const centred = { left: 340, right: 940 };
    expect(widthGridValue(GRID, centred, 600, 'right', 2, full - 4, { least: 0, most: full, short: true })).toBeNull();
    expect(widthGridValue(GRID, centred, 600, 'right', 2, full - 4, { least: 0, most: full })!.px).toBe(full);
  });

  it('keeps no snap below a min width', () => {
    expect(widthGridValue(GRID, { left: colLeft(1), right: 700 }, 660, 'right', 1, 480, { least: 500, most: 1200 })).toBeNull();
  });
});

describe('a column divider snapping to the grid', () => {
  // A two-column grid as wide as the grid's twelve columns, with the same gap: 588px each.
  const pair = { from: colLeft(1), a: 588, b: 588, gap: 24 };

  it('takes the gutter centre it is near, the columns either side lining up with the grid’s', () => {
    // Dragged to a first column of 380px: four columns and three gutters are 384px.
    const s = snapSplit(GRID, { ...pair, rtl: false }, 380 / 1176, MIN_SPLIT)!;
    expect(s.share * 1176).toBeCloseTo(384, 6);
    expect(s.lines).toEqual([colRight(4) + 12]);
    expect(s.cols).toEqual([4, 8]);
  });

  it('snaps a right-to-left grid from its right edge', () => {
    const rtl = { from: colRight(12), a: 588, b: 588, gap: 24, rtl: true };
    // The first column, on the right, four columns wide: its divider in the gutter before column 9.
    const s = snapSplit(GRID, rtl, 380 / 1176, MIN_SPLIT)!;
    expect(s.share * 1176).toBeCloseTo(384, 6);
    expect(s.lines).toEqual([colRight(8) + 12]);
    // In track order, as the shares are: the first column's four, then the second's eight.
    expect(s.cols).toEqual([4, 8]);
  });

  it('leaves a divider further than the magnet from every gutter centre', () => {
    // 384 and 486 are the nearest first-column widths on the grid.
    expect(snapSplit(GRID, { ...pair, rtl: false }, 435 / 1176, MIN_SPLIT)).toBeNull();
  });

  it('writes shares that keep the columns on the grid’s lines, and says the columns either side', () => {
    const v = splitGridValue(GRID, [1, 1], 0, pair, 380 - 588, false)!;
    expect(v.value).toBe('1fr 2.0625fr');
    // 1176px shared 1 to 2.0625 gives the first column 384px.
    expect((1176 * v.shares[0]) / (v.shares[0] + v.shares[1])).toBeCloseTo(384, 2);
    expect(splitLabel(v.shares, v.grid)).toBe('4 and 8 cols (33%, 67%)');
    expect(splitLabel(v.shares)).toBe('33%, 67%');
  });

  it('keeps the columns as they are where the divider is on the line already', () => {
    // Six and six: the divider sits in the middle gutter.
    const v = splitGridValue(GRID, [1, 1], 0, pair, 3, false)!;
    expect(v.value).toBe('1fr 1fr');
    expect(v.grid.cols).toEqual([6, 6]);
  });

  it('splits one pair of three or more columns, keeping the others', () => {
    const v = splitGridValue(GRID, [1, 1, 1], 1, { from: 400, a: 200, b: 200, gap: 24 }, colRight(6) + 12 - 12 - 400 - 200, false);
    expect(v).not.toBeNull();
    expect(v!.shares[0]).toBe(1);
    expect(v!.shares[1] + v!.shares[2]).toBeCloseTo(2, 3);
  });
});
