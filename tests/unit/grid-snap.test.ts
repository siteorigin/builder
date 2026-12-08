/**
 * Width and column-split handles snapping to the column grid (#4901): the grid's lines as columnGridLayout lays them
 * out, the width or split a drag near one takes, and what the readout says of it.
 */
import { describe, expect, it } from 'vitest';
import { COLUMN_GRID_DEFAULTS, columnGridLayout, type ColumnGridLayout } from '../../src/renderer/src/lib/column-grid';
import { GRID_MAGNET, columnEdges, columnsBetween, gutterCentres, snapSplit, snapWidth } from '../../src/renderer/src/lib/grid-snap';
import {
  MIN_SPLIT,
  gridWidthLabel,
  splitGridValue,
  splitLabel,
  widthDragValue,
  widthGridValue
} from '../../src/renderer/src/lib/layout-drag';
import { dragLabel, type DragValue } from '../../src/renderer/src/lib/spacing-drag';

// Foundation's grid at 1280: 12 columns of 78px with 24px gutters, from 40 to 1240. Column k (from 1) runs from
// 40 + (k - 1) * 102 to 118 + (k - 1) * 102.
const SITE = { content: 1200, margin: 24, columns: 12, gutter: 24 };
const GRID: ColumnGridLayout = columnGridLayout(1280, COLUMN_GRID_DEFAULTS, SITE)!;
const colLeft = (k: number) => 40 + (k - 1) * 102;
const colRight = (k: number) => 118 + (k - 1) * 102;
const ANY = { least: 0, most: 5000 };

describe('the column grid’s lines', () => {
  it('lays out the grid the snapping reads: every column edge and gutter centre', () => {
    expect(GRID.columns).toHaveLength(12);
    expect(columnEdges(GRID)).toEqual(Array.from({ length: 12 }, (_, i) => [colLeft(i + 1), colRight(i + 1)]).flat());
    expect(gutterCentres(GRID)).toEqual(Array.from({ length: 11 }, (_, i) => colRight(i + 1) + 12));
  });

  it('counts the columns a stretch covers only when it starts on a column’s start and ends on a column’s end', () => {
    expect(columnsBetween(GRID, colLeft(1), colRight(5))).toBe(5);
    expect(columnsBetween(GRID, colLeft(4), colRight(9))).toBe(6);
    expect(columnsBetween(GRID, colLeft(1) + 10, colRight(5))).toBeNull();
    // A start on the grid with an end off it, or on a column's start rather than its end.
    expect(columnsBetween(GRID, colLeft(1), colRight(5) + 10)).toBeNull();
    expect(columnsBetween(GRID, colLeft(1), colLeft(5))).toBeNull();
    expect(columnsBetween(GRID, colLeft(5), colRight(4))).toBeNull();
  });
});

describe('a width edge snapping to the grid', () => {
  const box = { left: colLeft(1), right: 700 };

  it('takes the column edge its moving edge is near, with the span it makes', () => {
    // The right edge dragged to 520: column 5's right edge (526) is 6px away.
    const s = snapWidth(GRID, box, 'right', 1, 520 - colLeft(1), ANY)!;
    expect(s).toEqual({ width: 486, lines: [colRight(5)], cols: [5], span: 486 });
  });

  it('takes a column’s start edge too, and the left edge from the right one that holds', () => {
    // Column 6's left edge (550) for a right edge dragged to 545.
    expect(snapWidth(GRID, box, 'right', 1, 545 - colLeft(1), ANY)!.lines).toEqual([colLeft(6)]);
    const fromLeft = snapWidth(GRID, { left: 300, right: colRight(12) }, 'left', 1, colRight(12) - colLeft(3) - 5, ANY)!;
    expect(fromLeft.lines).toEqual([colLeft(3)]);
    expect(fromLeft.cols).toEqual([10]);
  });

  it('takes a line within the magnet and none past it', () => {
    // Column 5's end (526) from an edge half a pixel inside the magnet, and nothing from one half a pixel outside it
    // (further still from column 5's start at 448).
    expect(snapWidth(GRID, box, 'right', 1, colRight(5) - GRID_MAGNET + 0.5 - colLeft(1), ANY)!.lines).toEqual([colRight(5)]);
    expect(snapWidth(GRID, box, 'right', 1, colRight(5) - GRID_MAGNET - 0.5 - colLeft(1), ANY)).toBeNull();
    expect(snapWidth(GRID, box, 'right', 1, colRight(5) - GRID_MAGNET - colLeft(1), ANY)).toBeNull();
    expect(GRID_MAGNET).toBe(12);
  });

  it('takes the nearer of two lines inside the magnet', () => {
    // 16px gutters: column 1's end and column 2's start are 16px apart, both within the magnet of an edge between.
    const tight = columnGridLayout(1280, { ...COLUMN_GRID_DEFAULTS, gutter: 16 }, SITE)!;
    const [end1, start2] = [tight.columns[0].left + tight.columns[0].width, tight.columns[1].left];
    const left = tight.left;
    expect(snapWidth(tight, { left, right: 900 }, 'right', 1, end1 + 6 - left, ANY)!.lines).toEqual([end1]);
    expect(snapWidth(tight, { left, right: 900 }, 'right', 1, start2 - 6 - left, ANY)!.lines).toEqual([start2]);
  });

  it('skips a line past what the box may reach, for one within it', () => {
    // Column 5's end is nearest but past `most`; column 5's start, far off, is outside the magnet.
    expect(snapWidth(GRID, box, 'right', 1, 520 - colLeft(1), { least: 0, most: 480 })).toBeNull();
    // Below `least`: column 6's start (550) is taken over column 5's end (526) for an edge at 540.
    expect(snapWidth(GRID, box, 'right', 1, 540 - colLeft(1), { least: 500, most: 5000 })!.lines).toEqual([colLeft(6)]);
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
    expect(s).toEqual({ width: colRight(9) - colLeft(4), lines: [colLeft(4), colRight(9)], cols: [6], span: 588 });
    // Eight columns, from either edge.
    expect(snapWidth(GRID, centred, 'left', 2, colRight(10) - colLeft(3) - 10, ANY)!.cols).toEqual([8]);
  });

  it('measures a centred box’s magnet at each edge, which moves half as far as the width', () => {
    // 20px narrower than six columns: each edge is 10px from its line, inside the magnet, though the width is 20px off.
    expect(snapWidth(GRID, { left: 340, right: 940 }, 'right', 2, 588 - 20, ANY)!.cols).toEqual([6]);
    // 26px narrower: each edge 13px off, past it.
    expect(snapWidth(GRID, { left: 340, right: 940 }, 'right', 2, 588 - 26, ANY)).toBeNull();
  });

  it('never snaps a centred box whose centre leaves its mirrored edge off the grid', () => {
    // Centred at 600, between columns: no column edge's mirror is another column edge.
    const off = { left: 300, right: 900 };
    for (const raw of [400, 500, 588, 700, 800]) expect(snapWidth(GRID, off, 'right', 2, raw, ANY)).toBeNull();
  });

  it('draws a centred span’s guides on the grid’s own lines, not a mirror a pixel off them', () => {
    // Centred at 640.5: six columns' edges (346 and 934) mirror to 935 and 347, within a pixel of the grid.
    const s = snapWidth(GRID, { left: 340.5, right: 940.5 }, 'right', 2, 590, ANY)!;
    expect(s.lines).toEqual([colLeft(4), colRight(9)]);
  });
});

describe('a width value on the grid', () => {
  it('writes the width that puts the border box’s edge on the line, less its padding and border', () => {
    // Content-box sizing with 20px of padding a side: the border box is 40px wider than the width written.
    const v = widthGridValue(GRID, { left: colLeft(1), right: 700 }, 620, 'right', 1, 440, { least: 0, most: 1200 })!;
    expect(v).toEqual({ value: '446px', px: 446, grid: { lines: [colRight(5)], cols: [5], span: 486 } });
    expect(gridWidthLabel(v, dragLabel)).toBe('5 cols (486 px)');
  });

  it('writes whole pixels for a line between pixels, and says the plain value where no columns can be counted', () => {
    // 1110 wide: column 5 ends at 452.5.
    const odd = columnGridLayout(1110, COLUMN_GRID_DEFAULTS, SITE)!;
    const end5 = odd.columns[4].left + odd.columns[4].width;
    expect(end5).toBe(452.5);
    const v = widthGridValue(odd, { left: 60, right: 700 }, 640, 'right', 1, end5 - 60 - 3, ANY)!;
    expect(v.px).toBe(393);
    expect(v.value).toBe('393px');
    expect(gridWidthLabel(v, dragLabel)).toBe('393px');
  });

  it('leaves a max width dragged out at its container’s width to the drag’s own rules', () => {
    // A box filling its 1200px container (the grid's twelve columns), dragged out: the drag's own value, no grid line.
    const full = colRight(12) - colLeft(1);
    const own = (at: number) => widthDragValue(at, [], false, { most: full, max: null });
    const wide = { left: colLeft(1), right: colRight(12) };
    expect(widthGridValue(GRID, wide, full, 'right', 2, full + 8, { least: 0, most: full, full: own })).toBeNull();
    // With a grid narrower than the container, an outward drag still leaves it.
    const narrow = columnGridLayout(1280, { ...COLUMN_GRID_DEFAULTS, maxWidth: 1188 }, SITE)!;
    expect(widthGridValue(narrow, wide, full, 'right', 2, full + 4, { least: 0, most: full, full: own })).toBeNull();
  });

  it('grows a narrower centred box to the full span, written as the drag writes its container’s width', () => {
    const full = colRight(12) - colLeft(1);
    const kept: DragValue = { value: '', px: full, keep: true };
    const asked: number[] = [];
    const v = widthGridValue(GRID, { left: 340, right: 940 }, 600, 'right', 2, full - 10, {
      least: 0,
      most: full,
      full: (at) => (asked.push(at), kept)
    })!;
    expect(asked).toEqual([full]);
    expect(v).toEqual({ ...kept, grid: { lines: [colLeft(1), colRight(12)], cols: [12], span: full } });
  });

  it('takes a legal line rather than none where the nearest is below the min width', () => {
    // An edge at 530: column 5's end (width 486) is below the min of 500; column 6's start (550) is 20px off.
    expect(widthGridValue(GRID, { left: colLeft(1), right: 700 }, 660, 'right', 1, 490, { least: 500, most: 1200 })).toBeNull();
    // At 541, column 6's start (width 510) is 9px off and legal.
    expect(widthGridValue(GRID, { left: colLeft(1), right: 700 }, 660, 'right', 1, 501, { least: 500, most: 1200 })!.px).toBe(510);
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

  it('leaves a divider further than the magnet from every gutter centre, and one past the least share', () => {
    // 384 and 486 are the nearest first-column widths on the grid.
    expect(snapSplit(GRID, { ...pair, rtl: false }, 435 / 1176, MIN_SPLIT)).toBeNull();
    // Column 1's gutter (a first column of 78px) is within the magnet of 70px, but under a least share of a tenth.
    expect(snapSplit(GRID, { ...pair, rtl: false }, 70 / 1176, 0.1)).toBeNull();
    expect(snapSplit(GRID, { ...pair, rtl: false }, 70 / 1176, MIN_SPLIT)!.cols).toEqual([1, 11]);
  });

  it('counts no columns where the grid’s own gap leaves its columns off the grid’s lines', () => {
    // An 80px gap: the divider's centre is on the gutter's, but the columns' edges are 28px from the grid's.
    const wide = { from: colLeft(1), a: 560, b: 560, gap: 80, rtl: false };
    const s = snapSplit(GRID, wide, 359 / 1120, MIN_SPLIT)!;
    expect(s.lines).toEqual([colRight(4) + 12]);
    expect(s.cols).toEqual([]);
  });

  it('writes shares that keep the columns on the grid’s lines, and says the columns either side', () => {
    const v = splitGridValue(GRID, [1, 1], 0, pair, 380 - 588, false)!;
    expect(v.value).toBe('1fr 2.0625fr');
    // 1176px shared 1 to 2.0625 gives the first column 384px.
    expect((1176 * v.shares[0]) / (v.shares[0] + v.shares[1])).toBeCloseTo(384, 2);
    expect(splitLabel(v.shares, v.grid)).toBe('4 and 8 cols (33%, 67%)');
    expect(splitLabel(v.shares)).toBe('33%, 67%');
  });

  it('keeps the columns as written where the divider is on the line already', () => {
    // Six and six, written as 2fr 2fr: the divider sits in the middle gutter, and the shares stay as they are.
    const v = splitGridValue(GRID, [2, 2], 0, pair, 3, false)!;
    expect(v.value).toBe('2fr 2fr');
    expect(v.grid.cols).toEqual([6, 6]);
  });

  it('leaves a divider back where it was pressed as it was, though a line is within the magnet', () => {
    const a = 1176 / 2.0038;
    expect(splitGridValue(GRID, [1, 1.0038], 0, { ...pair, a, b: 1176 - a }, 0, false)).toBeNull();
    expect(splitGridValue(GRID, [1, 1.0038], 0, { ...pair, a, b: 1176 - a }, 0.3, false)).toBeNull();
  });

  it('moves a divider a pixel off the line onto it', () => {
    // 1fr 1.0038fr puts the divider about 1.1px left of the middle gutter: the snap writes the even split.
    const a = 1176 / 2.0038;
    const v = splitGridValue(GRID, [1, 1.0038], 0, { ...pair, a, b: 1176 - a }, 2, false)!;
    expect(v.value).toBe('1fr 1fr');
  });

  it('splits one pair of three or more columns, keeping the others, and says only the row’s parts', () => {
    // Columns from 400 and 624, 200px each: the gutter centre at 640 makes the first 228px and the second 172px.
    const v = splitGridValue(GRID, [1, 1, 1], 1, { from: 400, a: 200, b: 200, gap: 24 }, 28, false)!;
    expect(v.shares).toEqual([1, 1.14, 0.86]);
    expect(v.grid.lines).toEqual([640]);
    expect(splitLabel(v.shares, v.grid)).toBe('33%, 38%, 29%');
  });
});
