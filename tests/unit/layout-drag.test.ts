import { describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState, ResponsiveScope } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { projectDesign } from './fixtures/packs';
import {
  dragLabel,
  dragValue,
  draggedSize,
  groupSignature,
  groupTokens,
  handlesTarget,
  marginGripAt,
  MARGIN_STACK,
  spacingOp,
  spacingTarget,
  type SpaceStop,
  type SpacingTarget
} from '../../src/renderer/src/lib/spacing-drag';
import {
  RATIO_STOPS,
  WIDE_MEDIA,
  columnBoxes,
  cornerDragValue,
  sameShape,
  cornerLabel,
  cornerReach,
  edgeSpot,
  freeSpot,
  gapDecls,
  gutters,
  heightSizeValue,
  hitHalves,
  planCorner,
  planGap,
  planRatio,
  planSizeHeight,
  heightAtTravel,
  heightTravel,
  planSizeWidth,
  planSplit,
  planWidth,
  ratioDragValue,
  reachableClearOf,
  clearOfText,
  marginsOffWords,
  marginWords,
  ratioLabel,
  sameSplit,
  shownShares,
  sizeDecls,
  sizeDragValue,
  sizeKind,
  splitDecls,
  splitDragValue,
  splitMedia,
  widthDecls,
  widthDragValue,
  widthReach,
  widthSizeValue,
  type BoxEdges,
  type CornerPlan,
  type SizeKind
} from '../../src/renderer/src/lib/layout-drag';
import { layoutOf, spacingOf, type FrameLayout } from '../../src/renderer/src/lib/payload';

// The foundation theme's spacing scale at a desktop width, and its page widths.
const SCALE: SpaceStop[] = [
  { token: 'space.xs', label: 'XS', px: 8 },
  { token: 'space.sm', label: 'Small', px: 12 },
  { token: 'space.md', label: 'Medium', px: 16 },
  { token: 'space.lg', label: 'Large', px: 24 },
  { token: 'space.xl', label: 'XL', px: 32 },
  { token: 'space.2xl', label: '2XL', px: 48 }
];
const WIDTHS: SpaceStop[] = [
  { token: 'container.gutter', label: 'Page gutter', px: 40 },
  { token: 'container.reading', label: 'Reading width', px: 720 },
  { token: 'container.content', label: 'Content width', px: 1200 }
];

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const EDGES: BoxEdges = { padding: NONE, border: NONE };
const layout = (over: Partial<FrameLayout> = {}): FrameLayout => ({
  box: { x: 0, y: 0, width: 1000, height: 200 },
  inner: null,
  kind: 'block',
  rowGap: 0,
  columnGap: 0,
  column: false,
  wrap: false,
  spread: false,
  items: [],
  cols: [],
  rows: [],
  packedCols: true,
  packedRows: true,
  width: null,
  size: null,
  ...over
});
const element = (offered: string[], styles: SpacingTarget['styles'] = {}, more: Partial<SpacingTarget> = {}): SpacingTarget => ({
  owner: { kind: 'page', id: 'p' },
  nodeId: 'n',
  styles,
  offered,
  everyItem: false,
  ...more
});
const GAPS = ['gap', 'rowGap', 'columnGap'];

// ---------------------------------------------------------------------------
// Where the gap handles sit
// ---------------------------------------------------------------------------

describe('gutters: where gap handles sit', () => {
  it('puts one between each item of a row and the next', () => {
    const row = layout({
      kind: 'flex',
      columnGap: 20,
      items: [
        { x: 0, y: 0, width: 100, height: 40 },
        { x: 120, y: 0, width: 100, height: 40 },
        { x: 240, y: 10, width: 100, height: 20 }
      ]
    });
    expect(gutters(row, EDGES, false)).toEqual([
      { axis: 'x', index: 0, rect: { x: 100, y: 0, width: 20, height: 40 } },
      { axis: 'x', index: 1, rect: { x: 220, y: 10, width: 20, height: 20 } }
    ]);
  });

  it('follows the order items show in, and never joins the end of one line to the start of the next', () => {
    // A wrapped row in reverse: the second line starts under the first.
    const row = layout({
      kind: 'flex',
      wrap: true,
      items: [
        { x: 200, y: 0, width: 100, height: 40 },
        { x: 0, y: 0, width: 180, height: 40 },
        { x: 0, y: 60, width: 100, height: 40 }
      ]
    });
    const g = gutters(row, EDGES, false);
    expect(g).toHaveLength(1);
    expect(g[0].rect).toEqual({ x: 180, y: 0, width: 20, height: 40 });
  });

  it('runs down a stack, and leaves out a stack that spreads its room between its items', () => {
    const items = [
      { x: 0, y: 0, width: 300, height: 50 },
      { x: 0, y: 66, width: 200, height: 50 }
    ];
    expect(gutters(layout({ kind: 'flex', column: true, items }), EDGES, false)).toEqual([
      { axis: 'y', index: 0, rect: { x: 0, y: 50, width: 200, height: 16 } }
    ]);
    expect(gutters(layout({ kind: 'flex', column: true, spread: true, items }), EDGES, false)).toEqual([]);
  });

  it('gives a gap of nothing a handle all the same, and none between items that overlap', () => {
    const touching = layout({
      kind: 'flex',
      items: [
        { x: 0, y: 0, width: 100, height: 40 },
        { x: 100, y: 0, width: 100, height: 40 }
      ]
    });
    expect(gutters(touching, EDGES, false)[0].rect.width).toBe(0);
    const overlapping = layout({
      kind: 'flex',
      items: [
        { x: 0, y: 0, width: 100, height: 40 },
        { x: 60, y: 0, width: 100, height: 40 }
      ]
    });
    expect(gutters(overlapping, EDGES, false)).toEqual([]);
  });

  it('places a grid’s column and row gutters inside its padding, from the right on a right-to-left page', () => {
    const pad = { top: 10, right: 20, bottom: 10, left: 20 };
    const grid = layout({
      kind: 'grid',
      columnGap: 24,
      rowGap: 16,
      box: { x: 0, y: 0, width: 1000, height: 236 },
      cols: [304, 304, 304],
      rows: [100, 100]
    });
    const g = gutters(grid, { padding: pad, border: NONE }, false);
    expect(g.filter((x) => x.axis === 'x').map((x) => x.rect)).toEqual([
      { x: 324, y: 10, width: 24, height: 216 },
      { x: 652, y: 10, width: 24, height: 216 }
    ]);
    expect(g.filter((x) => x.axis === 'y').map((x) => x.rect)).toEqual([{ x: 20, y: 110, width: 960, height: 16 }]);
    expect(columnBoxes(grid, { padding: pad, border: NONE }, false)!.map((c) => c.x)).toEqual([20, 348, 676]);
    // The first column is on the right: the first gutter is the one nearer the right.
    expect(
      gutters(grid, { padding: pad, border: NONE }, true)
        .filter((x) => x.axis === 'x')
        .map((x) => x.rect.x)
    ).toEqual([652, 324]);
    expect(columnBoxes(grid, { padding: pad, border: NONE }, true)!.map((c) => c.x)).toEqual([676, 348, 20]);
  });

  it('numbers a row’s gutters in the order the items show, whatever order the page holds them in', () => {
    const row = layout({
      kind: 'flex',
      items: [
        { x: 120, y: 0, width: 100, height: 40 },
        { x: 0, y: 0, width: 100, height: 40 },
        { x: 240, y: 0, width: 100, height: 40 }
      ]
    });
    expect(gutters(row, EDGES, false).map((g) => [g.index, g.rect.x])).toEqual([
      [0, 100],
      [1, 220]
    ]);
  });

  it('spans only where two wrapped neighbours overlap across their line, and the whole way between two on one line', () => {
    const items = [
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 120, y: 20, width: 100, height: 40 }
    ];
    expect(gutters(layout({ kind: 'flex', wrap: true, items }), EDGES, false)[0].rect).toEqual({ x: 100, y: 20, width: 20, height: 20 });
    // Aligned to opposite ends of one line, so they do not overlap across it: still neighbours.
    const apart = [
      { x: 0, y: 0, width: 100, height: 20 },
      { x: 120, y: 80, width: 100, height: 20 }
    ];
    expect(gutters(layout({ kind: 'flex', items: apart }), EDGES, false)[0].rect).toEqual({ x: 100, y: 0, width: 20, height: 100 });
    expect(gutters(layout({ kind: 'flex', wrap: true, items: apart }), EDGES, false)).toEqual([]);
  });

  it('runs a packed grid’s gutters only across its tracks, not its spare room', () => {
    const g = gutters(
      layout({ kind: 'grid', columnGap: 24, rowGap: 16, cols: [200, 200], rows: [40, 40], box: { x: 0, y: 0, width: 1000, height: 300 } }),
      EDGES,
      false
    );
    expect(g.map((x) => [x.axis, x.rect])).toEqual([
      ['x', { x: 200, y: 0, width: 24, height: 96 }],
      ['y', { x: 0, y: 40, width: 424, height: 16 }]
    ]);
  });

  it('takes the content box\u2019s size from the page, less any scrollbar', () => {
    // A 1000px grid with a 15px scrollbar: 1fr 1fr columns share 985px less the gap.
    const scrolled = layout({
      kind: 'grid',
      columnGap: 24,
      cols: [480.5, 480.5],
      rows: [80],
      box: { x: 0, y: 0, width: 1000, height: 80 },
      inner: { x: 0, y: 0, width: 985, height: 80 }
    });
    expect(gutters(scrolled, EDGES, false)[0].rect.x).toBe(480.5);
    // Right to left, the scrollbar is on the left: the content box starts after it, and the columns run from the right edge.
    const rtl = { ...scrolled, inner: { x: 15, y: 0, width: 985, height: 80 } };
    expect(gutters(rtl, EDGES, true)[0].rect.x).toBe(495.5);
    const { s, t } = withSection({ layout: 'grid', columns: 2 });
    expect(planSplit(s, t, 'base', 'desktop', scrolled, EDGES)).toMatchObject({ shares: [1, 1] });
  });

  it('places none for a gap the page could not size', () => {
    const items = [
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 120, y: 0, width: 100, height: 40 }
    ];
    expect(gutters(layout({ kind: 'flex', columnGap: null, items }), EDGES, false)).toEqual([]);
    const g = gutters(layout({ kind: 'grid', columnGap: null, rowGap: 16, cols: [488, 488], rows: [40, 40] }), EDGES, false);
    expect(g.map((x) => x.axis)).toEqual(['y']);
  });

  it('breaks a grid’s gutters where an item spans across them, its handle on the longest stretch that shows (#1478)', () => {
    // Three 304px columns and three 100px rows; the first card spans two of each.
    const items = [
      { x: 0, y: 0, width: 632, height: 216 },
      { x: 656, y: 0, width: 304, height: 100 },
      { x: 656, y: 116, width: 304, height: 100 },
      { x: 0, y: 232, width: 304, height: 100 },
      { x: 328, y: 232, width: 304, height: 100 },
      { x: 656, y: 232, width: 304, height: 100 }
    ];
    const grid = layout({
      kind: 'grid',
      columnGap: 24,
      rowGap: 16,
      box: { x: 0, y: 0, width: 960, height: 332 },
      cols: [304, 304, 304],
      rows: [100, 100, 100],
      items
    });
    const g = gutters(grid, EDGES, false);
    expect(g).toEqual([
      // Through the card's two columns: only below it, from the row gap down.
      { axis: 'x', index: 0, rect: { x: 304, y: 216, width: 24, height: 116 }, pieces: [{ x: 304, y: 216, width: 24, height: 116 }] },
      // Beside it, between separate cards: the whole way down.
      { axis: 'x', index: 1, rect: { x: 632, y: 0, width: 24, height: 332 } },
      { axis: 'y', index: 0, rect: { x: 632, y: 100, width: 328, height: 16 }, pieces: [{ x: 632, y: 100, width: 328, height: 16 }] },
      { axis: 'y', index: 1, rect: { x: 0, y: 216, width: 960, height: 16 } }
    ]);
    // Right to left the card is on the right, and the first column gutter is the right-hand one.
    const mirrored = items.map((r) => ({ ...r, x: 960 - r.x - r.width }));
    expect(gutters({ ...grid, items: mirrored }, EDGES, true).filter((x) => x.axis === 'x')).toEqual([
      { axis: 'x', index: 0, rect: { x: 632, y: 216, width: 24, height: 116 }, pieces: [{ x: 632, y: 216, width: 24, height: 116 }] },
      { axis: 'x', index: 1, rect: { x: 304, y: 0, width: 24, height: 332 } }
    ]);
  });

  it('splits a grid gutter around a card in its middle rows, and leaves none where cards span it all along', () => {
    const cols = {
      kind: 'grid' as const,
      columnGap: 24,
      rowGap: 16,
      box: { x: 0, y: 0, width: 1000, height: 382 },
      cols: [488, 488],
      rows: [100, 100, 150]
    };
    const middle = [
      { x: 0, y: 0, width: 488, height: 100 },
      { x: 512, y: 0, width: 488, height: 100 },
      { x: 0, y: 116, width: 1000, height: 100 },
      { x: 0, y: 232, width: 488, height: 150 },
      { x: 512, y: 232, width: 488, height: 150 }
    ];
    const [gap] = gutters(layout({ ...cols, items: middle }), EDGES, false);
    expect(gap.pieces).toEqual([
      { x: 488, y: 0, width: 24, height: 116 },
      { x: 488, y: 216, width: 24, height: 166 }
    ]);
    // Its handle on the longer stretch, below the card.
    expect(gap.rect).toEqual({ x: 488, y: 216, width: 24, height: 166 });
    // A card spanning both columns but narrower than them, started in its area: it still covers part of the gap.
    const narrow = middle.map((r, i) => (i === 2 ? { ...r, width: 500 } : r));
    expect(gutters(layout({ ...cols, items: narrow }), EDGES, false)[0].pieces).toHaveLength(2);
    // One card overflowing its column into the gap covers it there too.
    const over = middle.map((r, i) => (i === 2 ? { x: 0, y: 116, width: 495, height: 100 } : r));
    expect(gutters(layout({ ...cols, items: over }), EDGES, false)[0].pieces).toHaveLength(2);
    // Gap 0: cards that only meet at the line do not span it.
    const touching = [
      { x: 0, y: 0, width: 500, height: 100 },
      { x: 500, y: 0, width: 500, height: 100 }
    ];
    expect(
      gutters(
        layout({
          kind: 'grid',
          columnGap: 0,
          rowGap: 0,
          box: { x: 0, y: 0, width: 1000, height: 100 },
          cols: [500, 500],
          rows: [100],
          items: touching
        }),
        EDGES,
        false
      )[0]
    ).toEqual({ axis: 'x', index: 0, rect: { x: 500, y: 0, width: 0, height: 100 } });
    // Every row one card across both columns: the column gap shows nowhere, and the row gutters keep their numbers.
    const wide = [0, 116, 232].map((y, i) => ({ x: 0, y, width: 1000, height: i === 2 ? 150 : 100 }));
    expect(gutters(layout({ ...cols, items: wide }), EDGES, false).map((x) => [x.axis, x.index])).toEqual([
      ['y', 0],
      ['y', 1]
    ]);
  });

  it('places no column gutters where alignment spreads a grid’s spare room, as their places are not certain', () => {
    const grid = layout({ kind: 'grid', columnGap: 24, cols: [200, 200], rows: [100], packedCols: false });
    expect(gutters(grid, EDGES, false).filter((g) => g.axis === 'x')).toEqual([]);
    expect(columnBoxes(grid, EDGES, false)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// What a gap handle writes
// ---------------------------------------------------------------------------

describe('planGap: what a gap handle writes', () => {
  it('writes Gap, moving both gaps, when nothing keeps either', () => {
    expect(planGap('x', element(GAPS, { base: { gap: '16px' } }), 'base', 'desktop')).toEqual({
      axis: 'x',
      property: 'gap',
      label: 'Gap',
      axes: ['x', 'y']
    });
    expect(planGap('y', element(['gap']), 'base', 'desktop')).toMatchObject({ property: 'gap', axes: ['y', 'x'] });
  });

  it('edits the one gap the selection keeps its own value for where the edit lands', () => {
    expect(planGap('x', element(GAPS, { base: { gap: '16px', columnGap: '40px' } }), 'base', 'desktop')).toMatchObject({
      property: 'columnGap',
      label: 'Column gap',
      axes: ['x']
    });
    // Under All sizes, a value of the size shown counts as its own too.
    expect(planGap('x', element(GAPS, { desktop: { columnGap: '40px' } }), 'base', 'desktop')).toBeNull();
    expect(planGap('x', element(GAPS, { desktop: { columnGap: '40px' } }), 'desktop', 'desktop')).toMatchObject({ property: 'columnGap' });
  });

  it('writes Gap for the other gap only where that one is not kept by a value of its own', () => {
    const t = element(['gap'], { base: { rowGap: '8px' } });
    expect(planGap('x', t, 'base', 'desktop')).toMatchObject({ property: 'gap', axes: ['x'] });
    // Gap alone can't move the row gap past the Row gap set beside it, and Row gap is not offered.
    expect(planGap('y', t, 'base', 'desktop')).toBeNull();
    expect(gapDecls(planGap('x', t, 'base', 'desktop')!, { token: 'space.lg' })).toEqual([['column-gap', 'var(--so-space-lg)']]);
  });

  it('shows no handle for another size than the canvas shows, or one Custom CSS or a size’s own value would keep', () => {
    expect(planGap('x', element(GAPS), 'phone', 'desktop')).toBeNull();
    expect(planGap('x', element(GAPS), 'phone', 'phone')).toMatchObject({ property: 'gap' });
    expect(planGap('x', element(['gap'], { base: { customCss: 'column-gap: 3px' } }), 'base', 'desktop')).toBeNull();
    expect(planGap('x', element(['gap'], { desktop: { gap: '4px' } }), 'base', 'desktop')).toBeNull();
    expect(planGap('x', element(['gap'], { desktop: { gap: '4px' } }), 'base', 'tablet')).toMatchObject({ property: 'gap' });
    expect(planGap('x', element(['paddingBlock']), 'base', 'desktop')).toBeNull();
  });

  it('shows no handle for a change to every card when a card keeps a gap of its own', () => {
    const t = element(['gap'], {}, { everyItem: true, items: { a: { base: { gap: '2px' } } } });
    expect(planGap('x', t, 'base', 'desktop')).toBeNull();
    expect(planGap('x', { ...t, items: { a: { base: { color: 'red' } } } }, 'base', 'desktop')).toMatchObject({ property: 'gap' });
    // Nor when a card keeps one at a container width, which beats every screen size wherever that width holds.
    expect(planGap('x', { ...t, items: { a: { 'cq-narrow': { columnGap: '2px' } } } }, 'base', 'desktop')).toBeNull();
  });

  it('snaps a drag to the spacing scale at any zoom, or whole pixels with Alt', () => {
    // From a 16px gap, 9 screen pixels at half zoom is 18 page pixels: 34px, nearest the XL style.
    const v = dragValue(draggedSize(16, 9, 0.5, 1), SCALE, false);
    expect(v).toMatchObject({ value: { token: 'space.xl' }, px: 32 });
    expect(dragLabel(v)).toBe('XL (32px)');
    expect(dragValue(draggedSize(16, 9, 0.5, 1), SCALE, true).value).toBe('34px');
    // At twice the size, the same page distance takes twice the travel.
    expect(dragValue(draggedSize(16, 36, 2, 1), SCALE, false).value).toEqual({ token: 'space.xl' });
    expect(dragValue(draggedSize(16, -40, 1, 1), SCALE, false).value).toBe('0');
  });
});

// ---------------------------------------------------------------------------
// Max width
// ---------------------------------------------------------------------------

describe('max width handles', () => {
  const centred = (over: Partial<NonNullable<FrameLayout['width']>> = {}) =>
    layout({
      box: { x: 100, y: 0, width: 800, height: 400 },
      width: { centered: true, max: 800, unknownMax: false, min: 0, content: false, basis: 1000, ...over }
    });

  it('show on a box centred by its margins that offers Max width, at the size shown', () => {
    expect(planWidth(element(['maxWidth']), 'base', 'desktop', centred())).toEqual({ property: 'maxWidth', label: 'Max width' });
    expect(planWidth(element(['maxWidth']), 'base', 'desktop', centred({ centered: false }))).toBeNull();
    expect(planWidth(element(['gap']), 'base', 'desktop', centred())).toBeNull();
    expect(planWidth(element(['maxWidth']), 'tablet', 'desktop', centred())).toBeNull();
    expect(planWidth(element(['maxWidth'], { desktop: { maxWidth: '600px' } }), 'base', 'desktop', centred())).toBeNull();
    expect(planWidth(element(['maxWidth'], { base: { customCss: 'max-width: 50%' } }), 'base', 'desktop', centred())).toBeNull();
    expect(planWidth(element(['maxWidth']), 'base', 'desktop', null)).toBeNull();
  });

  it('start from the width shown, in the box Max width sizes, and only where it sizes it now', () => {
    expect(widthReach(centred(), EDGES)).toEqual({ start: 800, most: 1000, max: 800 });
    // Sized by its content box: padding and border are left out.
    const pad = { top: 0, right: 20, bottom: 0, left: 20 };
    expect(widthReach(centred({ content: true, max: 760 }), { padding: pad, border: NONE })).toEqual({ start: 760, most: 960, max: 760 });
    // Filling its container, under a wider cap.
    expect(
      widthReach(
        layout({
          box: { x: 0, y: 0, width: 1000, height: 1 },
          width: { centered: true, max: 1200, unknownMax: false, min: 0, content: false, basis: 1000 }
        }),
        EDGES
      )
    ).toMatchObject({ start: 1000, most: 1000 });
    // Narrower than both: sized by its content, where a drag would not show what it saves.
    expect(widthReach(centred({ max: 900 }), EDGES)).toBeNull();
  });

  it('snap to a page-width style within reach, or the nearest 8px, or whole pixels with Alt', () => {
    const reach = { most: 1000, max: 800 };
    // Both edges move: 40 screen pixels inward on the right at zoom 1 takes 80 off the width.
    expect(widthDragValue(draggedSize(800, -40 * 2, 1, 1), WIDTHS, false, reach)).toMatchObject({
      value: { token: 'container.reading' },
      px: 720
    });
    expect(widthDragValue(draggedSize(800, 35 * 2, 1, -1), WIDTHS, false, reach)).toMatchObject({ value: { token: 'container.reading' } });
    // Further than the magnet reaches, it moves in 8px steps.
    expect(widthDragValue(draggedSize(800, 30 * 2, 1, -1), WIDTHS, false, reach)).toEqual({ value: '744px', px: 744 });
    expect(widthDragValue(651, WIDTHS, false, reach)).toEqual({ value: '648px', px: 648 });
    expect(widthDragValue(651.4, WIDTHS, true, reach)).toEqual({ value: '651px', px: 651 });
    expect(dragLabel(widthDragValue(726, WIDTHS, false, reach))).toBe('Reading width (720px)');
  });

  it('stop at the width the container gives, where a style wider than it counts as that wide', () => {
    const reach = { most: 900, max: 700 };
    // Past the container: Content width (1200px) shows as wide as the container does, and is what a drag out to it saves.
    expect(widthDragValue(1500, WIDTHS, false, reach)).toMatchObject({ value: { token: 'container.content' }, px: 1200 });
    expect(widthDragValue(1500, [], false, reach)).toEqual({ value: '900px', px: 900 });
    expect(widthDragValue(-50, WIDTHS, true, reach)).toEqual({ value: '0', px: 0 });
  });

  it('never take a style wider than the container short of its edge, where the box would not show it', () => {
    // An uncapped box filling 1000px, 6px in from each side: Content width (1200px) would leave it 1000px wide.
    expect(widthDragValue(988, WIDTHS, false, { most: 1000, max: null })).toEqual({ value: '992px', px: 992 });
    expect(widthDragValue(1000, WIDTHS, false, { most: 1000, max: 900 })).toMatchObject({ value: { token: 'container.content' } });
    // One exactly as wide as the container counts the same.
    expect(widthDragValue(988, [{ token: 'container.full', label: 'Full', px: 1000 }], false, { most: 1000, max: null })).toEqual({
      value: '992px',
      px: 992
    });
  });

  it('leave a box that already fills its container as it is when dragged out past it', () => {
    expect(widthDragValue(1100, WIDTHS, false, { most: 1000, max: 1200 })).toMatchObject({ keep: true });
    expect(widthDragValue(1100, WIDTHS, false, { most: 1000, max: null })).toMatchObject({ keep: true });
    expect(widthDragValue(990, WIDTHS, false, { most: 1000, max: null }).keep).toBeUndefined();
    expect(widthDecls({ token: 'container.reading' })).toEqual([['max-width', 'var(--so-container-reading)']]);
  });
});

// ---------------------------------------------------------------------------
// Column sizes
// ---------------------------------------------------------------------------

const fresh = () => createStarterState('business', 'Test Studio', true);
/** A Studio site, whose Home has Content with image, its picture a code component's part declaring Aspect ratio alone. */
const studio = () => createStarterState('studio', 'Test Studio', true);
const homeOwner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const placed = (s: ProjectState, componentId: string) => {
  const p = s.pages[s.site.homePageId];
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
};
const partRef = (s: ProjectState, n: InstanceNode, partId: string): ElementRef => ({
  owner: homeOwner(s),
  instancePath: [n.id],
  nodeId: s.components[n.definitionId].parts[partId].nodeId,
  partId
});
/** A section designed in the editor, its Container part styled by the design itself. */
const designedSection = (s: ProjectState) =>
  projectDesign(s, {
    componentId: 'project.section',
    name: 'Section',
    properties: {},
    slots: { content: { label: 'Content' } },
    parts: {
      root: { nodeId: 'root', label: 'Section' },
      container: { nodeId: 'inner', label: 'Container', styleControls: ['layout', 'columns', 'gridTemplate', 'gap', 'rowGap', 'columnGap'] }
    },
    build: (b) => b.el('root', 'section', {}, [b.el('inner', 'div', { name: 'Container' }, [b.slot('content-slot', 'content')])])
  });
/** A business site with an empty Section added to Home (Foundation's, or one designed in the editor), and its Container part. */
function withSection(overrides?: Record<string, unknown>, design?: (s: ProjectState) => { id: string }) {
  let s = fresh();
  const what = design ? { definitionId: design(s).id } : { componentId: 'layout.section' };
  const r = applyOperations(s, [{ type: 'node.insert', owner: homeOwner(s), parentId: null, index: 0, ...what } as EditOperation]);
  s = r.state;
  const id = r.results[0].nodeId as string;
  for (const [property, value] of Object.entries(overrides ?? {}))
    s = applyOperations(s, [
      { type: 'node.setStyle', owner: homeOwner(s), nodeId: id, partId: 'container', scope: 'base', property, value } as never
    ]).state;
  const n = s.pages[s.site.homePageId].nodes[id] as InstanceNode;
  return { s, n, t: spacingTarget(s, partRef(s, n, 'container'))! };
}
/** A grid of these columns, `gap` apart, as wide as they make it. */
const grid = (cols: number[], gap = 24) =>
  layout({
    kind: 'grid',
    cols,
    rows: [80],
    columnGap: gap,
    box: { x: 0, y: 0, width: cols.reduce((a, b) => a + b, 0) + gap * (cols.length - 1), height: 80 }
  });

// ---------------------------------------------------------------------------
// Sizes (#4896)
// ---------------------------------------------------------------------------

describe('size handles: a box’s width and height by its edges, an image’s by its corner (#4896)', () => {
  const BOX = ['width', 'minWidth', 'maxWidth', 'height', 'minHeight', 'maxHeight', 'aspectRatio'];
  const IMG = ['width', 'maxWidth', 'minWidth', 'height', 'maxHeight', 'aspectRatio', 'objectFit'];
  /** A box in a 1000px container, held on its left and as tall as its content, unless said otherwise. */
  const sized = (
    over: Partial<FrameLayout> = {},
    size: Partial<NonNullable<FrameLayout['size']>> = {},
    width: Partial<NonNullable<FrameLayout['width']>> = {}
  ) =>
    layout({
      box: { x: 0, y: 0, width: 1000, height: 200 },
      width: { centered: false, max: null, unknownMax: false, min: 0, content: false, basis: 1000, ...width },
      // Each size it writes moves it the same way, unless said otherwise.
      size: {
        anchor: 'left',
        rise: 'top',
        autoHeight: true,
        minHeight: 0,
        maxHeight: null,
        unknownMaxHeight: false,
        shapeBy: 'width',
        content: false,
        ...size,
        anchorMax: size.anchorMax !== undefined ? size.anchorMax : size.anchor !== undefined ? size.anchor : 'left',
        riseMin: size.riseMin !== undefined ? size.riseMin : size.rise !== undefined ? size.rise : 'top',
        riseRatio: size.riseRatio !== undefined ? size.riseRatio : null,
        ratioLeast: size.ratioLeast ?? 0,
        slack: size.slack ?? null,
        padGrow: size.padGrow ?? { left: null, right: null, both: null }
      },
      ...over
    });
  const narrow = sized({ box: { x: 0, y: 0, width: 400, height: 200 } });

  it('drags the max width of a box that fills its container, and the width of one sized on its own', () => {
    const s = fresh();
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized(), EDGES, 'other')).toEqual({
      property: 'maxWidth',
      label: 'Max width',
      side: 'right',
      factor: 1,
      start: 1000,
      most: 1000,
      least: 0,
      max: null
    });
    // A heading or paragraph offers only Max width: the measure it reads at.
    expect(planSizeWidth(s, element(['maxWidth']), 'base', 'desktop', sized(), EDGES, 'other')).toMatchObject({ property: 'maxWidth' });
    // Sized to its content: its width, as far as its container's; a heading sized so has no handle (Max width would not
    // show).
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', narrow, EDGES, 'other')).toMatchObject({
      property: 'width',
      start: 400,
      most: 1000
    });
    expect(planSizeWidth(s, element(['maxWidth']), 'base', 'desktop', narrow, EDGES, 'other')).toBeNull();
    // A width of its own is what sizes it, even filling its container; Fill is none.
    expect(planSizeWidth(s, element(BOX, { base: { width: '1000px' } }), 'base', 'desktop', sized(), EDGES, 'other')).toMatchObject({
      property: 'width'
    });
    expect(planSizeWidth(s, element(BOX, { base: { width: 'fill' } }), 'base', 'desktop', sized(), EDGES, 'other')).toMatchObject({
      property: 'maxWidth'
    });
    // Held by its max width: the max width, from the width it shows.
    const held = sized({ box: { x: 0, y: 0, width: 640, height: 200 } }, {}, { max: 640 });
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', held, EDGES, 'other')).toMatchObject({ property: 'maxWidth', start: 640 });
    // Its content box, where that is what its sizes size.
    const pad = { top: 0, right: 20, bottom: 0, left: 20 };
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', narrow, { padding: pad, border: NONE }, 'other')).toMatchObject({
      start: 400
    });
    expect(
      planSizeWidth(
        s,
        element(BOX),
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 200 } }, {}, { content: true }),
        { padding: pad, border: NONE },
        'other'
      )
    ).toMatchObject({ start: 360, most: 960 });
  });

  it('drags an image’s width, which the theme keeps inside a phone’s column, unless its own max width holds it', () => {
    const s = fresh();
    // Filling its column under the theme's max-width: 100%.
    expect(planSizeWidth(s, element(IMG), 'base', 'desktop', sized({}, {}, { max: 1000 }), EDGES, 'image')).toMatchObject({
      property: 'width',
      most: 1000
    });
    // Its own max width of 480 holds it: a width would take the place of Fill, and a phone's column would not hold it.
    const capped = sized({ box: { x: 0, y: 0, width: 480, height: 300 } }, {}, { max: 480 });
    expect(
      planSizeWidth(s, element(IMG, { base: { width: 'fill', maxWidth: '480px' } }), 'base', 'desktop', capped, EDGES, 'image')
    ).toMatchObject({ property: 'maxWidth', start: 480, most: 1000 });
    // A width under a wider cap reaches only as far as the cap.
    expect(
      planSizeWidth(
        s,
        element(IMG),
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 300, height: 200 } }, {}, { max: 640 }),
        EDGES,
        'image'
      )
    ).toMatchObject({ property: 'width', most: 640 });
    // A percentage cap of its own keeps it inside a phone's column as the theme's does: a width, under the cap.
    expect(
      planSizeWidth(s, element(IMG, { base: { width: '800px', maxWidth: '100%' } }), 'base', 'desktop', capped, EDGES, 'image')
    ).toMatchObject({ property: 'width', most: 480 });
    // A cap over a width of its own in pixels: the cap goes only as wide as that width shows.
    expect(
      planSizeWidth(s, element(IMG, { base: { width: '500.5px', maxWidth: '480px' } }), 'base', 'desktop', capped, EDGES, 'image')
    ).toMatchObject({ property: 'maxWidth', most: 500.5 });
    // Or over a width that is a share of its container: as wide as that share of it.
    expect(
      planSizeWidth(s, element(IMG, { base: { width: '50%', maxWidth: '480px' } }), 'base', 'desktop', capped, EDGES, 'image')
    ).toMatchObject({ property: 'maxWidth', most: 500 });
    // A width of its own in pixels, under no cap at all: as wide as its container.
    expect(
      planSizeWidth(
        s,
        element(IMG, { base: { width: '400px' } }),
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 300 } }),
        EDGES,
        'image'
      )
    ).toMatchObject({ property: 'width', start: 400, most: 1000 });
    // A cap wider than its container: as wide as the container.
    expect(
      planSizeWidth(
        s,
        element(IMG, { base: { width: '400px' } }),
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, {}, { max: 1400 }),
        EDGES,
        'image'
      )
    ).toMatchObject({ property: 'width', most: 1000 });
    // A cap the page works out from something it does not report: no wider than it is now, which the cap may be.
    expect(
      planSizeWidth(
        s,
        element(IMG, { base: { width: '400px' } }),
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, {}, { unknownMax: true }),
        EDGES,
        'image'
      )
    ).toMatchObject({ property: 'width', start: 400, most: 400 });
    // A cap for a wider screen, which a change for All sizes cannot lift: the width, below it.
    expect(planSizeWidth(s, element(IMG, { desktop: { maxWidth: '480px' } }), 'base', 'desktop', capped, EDGES, 'image')).toMatchObject({
      property: 'width',
      most: 480
    });
  });

  it('places the edge by what the page does with the size the drag writes, a max width or a width, a min height or a height', () => {
    const s = fresh();
    // Filling its container, it is dragged by its max width: where that holds its right edge, the left one moves.
    expect(
      planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, { anchor: null, anchorMax: 'right' }), EDGES, 'other')
    ).toMatchObject({
      property: 'maxWidth',
      side: 'left'
    });
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, { anchor: 'left', anchorMax: null }), EDGES, 'other')).toBeNull();
    // A width of its own is dragged by its width.
    const own = element(BOX, { base: { width: '400px' } });
    expect(planSizeWidth(s, own, 'base', 'desktop', sized({}, { anchor: 'right', anchorMax: null }), EDGES, 'other')).toMatchObject({
      property: 'width',
      side: 'left'
    });
    expect(planSizeWidth(s, own, 'base', 'desktop', sized({}, { anchor: null, anchorMax: 'left' }), EDGES, 'other')).toBeNull();
    // As tall as its content, by its min height; a height of its own, by its height.
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { rise: null, riseMin: 'middle' }), EDGES)).toMatchObject({
      property: 'minHeight',
      factor: 2,
      slack: null
    });
    // Centred in a row that grows with it, 60px below the row's top: both edges move until it is the row's tallest.
    const centred = planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { rise: null, riseMin: 'middle', slack: 60 }), EDGES)!;
    expect(centred).toMatchObject({ factor: 2, slack: 60, start: 200 });
    // Its bottom goes half as far as it grows for its first 120px, then as far.
    expect(heightTravel(centred, 260)).toBe(30);
    expect(heightTravel(centred, 320)).toBe(60);
    expect(heightTravel(centred, 420)).toBe(160);
    expect(heightTravel(centred, 160)).toBe(-20);
    for (const t of [-20, 0, 30, 60, 61, 160, 400])
      expect(heightAtTravel(centred, heightTravel(centred, heightAtTravel(centred, t)))).toBe(heightAtTravel(centred, t));
    expect(heightAtTravel(centred, 160)).toBe(420);
    // A row that does not grow (or one not known), and a top that holds: one rate throughout.
    expect(heightAtTravel({ factor: 2, start: 200, slack: null }, 160)).toBe(520);
    expect(heightAtTravel({ factor: 1, start: 200, slack: 60 }, 160)).toBe(360);
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { rise: 'top', riseMin: null }), EDGES)).toBeNull();
    // A height of its own with only Min height offered (a code component's part, #4900): its min height grows it past
    // that height, and a drag up saves nothing.
    const fixedBox = sized({}, { autoHeight: false, rise: 'top', riseMin: 'top' });
    expect(planSizeHeight(s, element(['minHeight']), 'base', 'desktop', fixedBox, EDGES)).toMatchObject({
      property: 'minHeight',
      start: 200,
      floor: 200
    });
    expect(planSizeHeight(s, element(['minHeight']), 'base', 'desktop', sized({}, { autoHeight: false, riseMin: null }), EDGES)).toBeNull();
    // With its height offered too, its height, and none where that height cannot be written here: never its min height
    // in its place.
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', fixedBox, EDGES)).toMatchObject({ property: 'height', floor: null });
    expect(planSizeHeight(s, element(BOX, { desktop: { height: '200px' } }), 'base', 'desktop', fixedBox, EDGES)).toBeNull();
    const tall = element(BOX, { base: { height: '300px' } });
    expect(
      planSizeHeight(s, tall, 'base', 'desktop', sized({}, { rise: 'middle', riseMin: null, autoHeight: false }), EDGES)
    ).toMatchObject({
      property: 'height',
      factor: 2
    });
  });

  it('moves the edge its container does not hold, both where it centres it, and none where it could move either', () => {
    const s = fresh();
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, { anchor: 'right' }), EDGES, 'other')).toMatchObject({
      side: 'left',
      factor: 1
    });
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, { anchor: 'center' }), EDGES, 'other')).toMatchObject({
      side: 'right',
      factor: 2
    });
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, { anchor: null }), EDGES, 'other')).toBeNull();
    // A grid's item reports neither how wide it may be nor a side to drag.
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', layout(), EDGES, 'other')).toBeNull();
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', sized({ width: null }, { anchor: null }), EDGES, 'other')).toBeNull();
  });

  it('leaves a box centred by its margins to the max width handles, and a width something set would keep', () => {
    const s = fresh();
    const centred = sized({ box: { x: 100, y: 0, width: 800, height: 200 } }, { anchor: 'center' }, { centered: true, max: 800 });
    expect(planWidth(element(BOX), 'base', 'desktop', centred)).not.toBeNull();
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', centred, EDGES, 'other')).toBeNull();
    // A corner takes it all the same: the centred handles have none.
    expect(planSizeWidth(s, element(BOX), 'base', 'desktop', centred, EDGES, 'other', { corner: true })).toMatchObject({
      property: 'maxWidth',
      factor: 2
    });
    // Its max width for the size shown, which a change for All sizes cannot lift: its width, below it.
    expect(planSizeWidth(s, element(BOX, { desktop: { maxWidth: '800px' } }), 'base', 'desktop', centred, EDGES, 'other')).toMatchObject({
      property: 'width',
      factor: 2,
      most: 800
    });
    expect(
      planSizeWidth(s, element(BOX, { base: { customCss: 'inline-size: 50%' } }), 'base', 'desktop', narrow, EDGES, 'other')
    ).toBeNull();
    expect(planSizeWidth(s, element(BOX, { tablet: { width: '300px' } }), 'base', 'tablet', narrow, EDGES, 'other')).toBeNull();
    expect(planSizeWidth(s, element(BOX), 'tablet', 'desktop', narrow, EDGES, 'other')).toBeNull();
    expect(planSizeWidth(s, element(BOX), 'desktop', 'desktop', narrow, EDGES, 'other')).toMatchObject({ property: 'width' });
    // A change to every card, where one card keeps a width of its own.
    expect(
      planSizeWidth(
        s,
        element(BOX, {}, { everyItem: true, items: { a: { base: { width: '200px' } } } }),
        'base',
        'desktop',
        narrow,
        EDGES,
        'other'
      )
    ).toBeNull();
  });

  it('takes a width to 8px steps, or whole pixels with Alt, within its container; a max width as the centred handles do', () => {
    const s = fresh();
    const w = planSizeWidth(s, element(BOX), 'base', 'desktop', narrow, EDGES, 'other')!;
    expect(widthSizeValue(w, 451, [], false)).toEqual({ value: '448px', px: 448 });
    expect(widthSizeValue(w, 451.4, [], true)).toEqual({ value: '451px', px: 451 });
    expect(widthSizeValue(w, 1400, [], false)).toEqual({ value: '1000px', px: 1000 });
    expect(widthSizeValue(w, -20, [], false)).toEqual({ value: '1px', px: 1 });
    expect(sizeDecls('width', widthSizeValue(w, 451, [], false))).toEqual([['width', '448px']]);
    const m = planSizeWidth(s, element(BOX), 'base', 'desktop', sized(), EDGES, 'other')!;
    expect(widthSizeValue(m, 726, WIDTHS, false)).toMatchObject({ value: { token: 'container.reading' }, px: 720 });
    expect(widthSizeValue(m, 1100, WIDTHS, false)).toMatchObject({ keep: true });
    expect(sizeDecls('maxWidth', widthSizeValue(m, 726, WIDTHS, false))).toEqual([['max-width', 'var(--so-container-reading)']]);
    expect(sizeDragValue(3, false, { least: 0, most: 100 })).toEqual({ value: '0', px: 0 });
    // A min width holds it no narrower: a width or a max width dragged below it stops on it, and no narrower style is
    // taken. One the page cannot give in pixels holds it where it is.
    const floored = planSizeWidth(s, element(BOX), 'base', 'desktop', narrow, EDGES, 'other', {})!;
    expect(floored.least).toBe(1);
    const held = planSizeWidth(
      s,
      element(BOX),
      'base',
      'desktop',
      sized({ box: { x: 0, y: 0, width: 400, height: 200 } }, {}, { min: 191.5 }),
      EDGES,
      'other'
    )!;
    expect(held).toMatchObject({ property: 'width', least: 192 });
    expect(widthSizeValue(held, 120, [], false)).toEqual({ value: '192px', px: 192 });
    expect(widthSizeValue(held, 120, [], true)).toEqual({ value: '192px', px: 192 });
    const unknown = planSizeWidth(
      s,
      element(BOX),
      'base',
      'desktop',
      sized({ box: { x: 0, y: 0, width: 400, height: 200 } }, {}, { min: null }),
      EDGES,
      'other'
    )!;
    expect(unknown.least).toBe(400);
    const capAt = planSizeWidth(s, element(BOX), 'base', 'desktop', sized({}, {}, { min: 700 }), EDGES, 'other')!;
    expect(capAt).toMatchObject({ property: 'maxWidth', least: 700 });
    expect(widthSizeValue(capAt, 600, WIDTHS, false)).toEqual({ value: '700px', px: 700 });
    expect(widthSizeValue(capAt, 726, WIDTHS, false)).toMatchObject({ value: { token: 'container.reading' }, px: 720 });
    expect(widthSizeValue(capAt, 500, WIDTHS, true)).toEqual({ value: '700px', px: 700 });
    expect(widthSizeValue({ ...capAt, least: 730 }, 726, WIDTHS, false)).toEqual({ value: '730px', px: 730 });
    // Already at its min width, a drag inward leaves it as it is, rather than snap to a wider style; outward it goes.
    const atMin = { ...capAt, start: 710, least: 710 };
    expect(widthSizeValue(atMin, 600, WIDTHS, false)).toEqual({ value: '', px: 710, keep: true });
    expect(widthSizeValue(atMin, 710.4, WIDTHS, false)).toEqual({ value: '', px: 710, keep: true });
    expect(widthSizeValue(atMin, 712, WIDTHS, false)).toMatchObject({ value: { token: 'container.reading' }, px: 720 });
    expect(widthSizeValue(atMin, 800, WIDTHS, true)).toEqual({ value: '800px', px: 800 });
    expect(widthSizeValue(unknown, 300, [], false)).toEqual({ value: '', px: 400, keep: true });
    // A style even a little narrower than its min width is never snapped to.
    const under: SpaceStop[] = [{ token: 'container.reading', label: 'Reading width', px: 719.75 }];
    expect(widthSizeValue({ ...capAt, least: 720 }, 722, under, false)).toEqual({ value: '720px', px: 720 });
    // A step past the container is its whole width.
    expect(sizeDragValue(103, false, { least: 0, most: 100.5 })).toEqual({ value: '100px', px: 100 });
  });

  it('drags a box’s min height, never past the height its content gives it, or a height where one sizes it', () => {
    const s = fresh();
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized(), EDGES)).toEqual({
      property: 'minHeight',
      label: 'Min height',
      factor: 1,
      start: 200,
      floor: 200,
      slack: null
    });
    // Held taller than its content by its min height: how tall its content is, is not known; nor where the page works
    // its min height out from something else (a percentage of its container's).
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { minHeight: 200 }), EDGES)).toMatchObject({ floor: null });
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { minHeight: null }), EDGES)).toMatchObject({ floor: null });
    // Centred top to bottom, both edges move; held at its bottom, none.
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { rise: 'middle' }), EDGES)).toMatchObject({ factor: 2 });
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { rise: null }), EDGES)).toBeNull();
    // A grid's item, whose width its area sizes, still has a height.
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({ width: null }, { anchor: null }), EDGES)).toMatchObject({
      property: 'minHeight'
    });
    // A height of its own (set here, or by the page), or no min height offered (an image): its height.
    expect(planSizeHeight(s, element(BOX, { base: { height: '200px' } }), 'base', 'desktop', sized(), EDGES)).toMatchObject({
      property: 'height',
      floor: null
    });
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { autoHeight: false }), EDGES)).toMatchObject({
      property: 'height'
    });
    expect(planSizeHeight(s, element(IMG), 'base', 'desktop', sized(), EDGES)).toMatchObject({ property: 'height' });
    // In the box its sizes size.
    const pad = { top: 10, right: 0, bottom: 20, left: 0 };
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { content: true }), { padding: pad, border: NONE })).toMatchObject({
      start: 170
    });
    // Kept by Custom CSS, at another size, or with no report: none.
    expect(planSizeHeight(s, element(BOX, { base: { customCss: 'min-block-size: 50vh' } }), 'base', 'desktop', sized(), EDGES)).toBeNull();
    expect(planSizeHeight(s, element(BOX), 'phone', 'desktop', sized(), EDGES)).toBeNull();
    expect(planSizeHeight(s, element(BOX), 'base', 'desktop', layout(), EDGES)).toBeNull();
  });

  it('takes a height to 8px steps, and leaves the box as it is dragged up past its content', () => {
    const s = fresh();
    const h = planSizeHeight(s, element(BOX), 'base', 'desktop', sized(), EDGES)!;
    expect(heightSizeValue(h, 150, false)).toEqual({ value: '', px: 200, keep: true });
    expect(heightSizeValue(h, 237, false)).toEqual({ value: '240px', px: 240 });
    expect(heightSizeValue(h, 237, true)).toEqual({ value: '237px', px: 237 });
    expect(sizeDecls('minHeight', heightSizeValue(h, 237, false))).toEqual([['min-height', '240px']]);
    const held = planSizeHeight(s, element(BOX), 'base', 'desktop', sized({}, { minHeight: 200 }), EDGES)!;
    expect(heightSizeValue(held, 2, false)).toEqual({ value: '0', px: 0 });
    const own = planSizeHeight(s, element(IMG), 'base', 'desktop', sized(), EDGES)!;
    expect(heightSizeValue(own, -40, false)).toEqual({ value: '1px', px: 1 });
  });

  it('gives an image a corner that keeps its shape, writing its height too where one of its own would keep it', () => {
    const s = fresh();
    const pic = sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, {}, { max: 1000 });
    const corner = (styles: SpacingTarget['styles'], kind: SizeKind = 'image', offered = IMG, at = pic) =>
      planCorner(
        s,
        element(offered, styles),
        'base',
        'desktop',
        at,
        EDGES,
        kind,
        planSizeWidth(s, element(offered, styles), 'base', 'desktop', at, EDGES, kind, { corner: true })
      );
    expect(corner({})).toMatchObject({
      height: 'follows',
      free: 'aspectRatio',
      rise: 1,
      start: { w: 400, h: 300 },
      width: { property: 'width' }
    });
    // Centred by its margins, as the centred max width handles drag it: its corner too, moving both edges.
    const centred = sized({ box: { x: 300, y: 0, width: 400, height: 300 } }, { anchor: 'center' }, { centered: true, max: 400 });
    expect(corner({ base: { maxWidth: '400px' } }, 'image', IMG, centred)).toMatchObject({ width: { property: 'maxWidth', factor: 2 } });
    // Centred top to bottom, its bottom moves half as far; held by its bottom, it has none.
    const box = { box: { x: 0, y: 0, width: 400, height: 300 } };
    expect(corner({}, 'image', IMG, sized(box, { rise: 'middle' }, { max: 1000 }))).toMatchObject({ rise: 2 });
    expect(corner({}, 'image', IMG, sized(box, { rise: null }, { max: 1000 }))).toBeNull();
    // With a height of its own its width alone does not keep its shape: its height is written too, for the size shown
    // alone, so under All sizes it has no corner.
    expect(corner({ base: { height: '300px' } })).toBeNull();
    const own = element(IMG, { desktop: { height: '300px' } });
    expect(
      planCorner(
        s,
        own,
        'desktop',
        'desktop',
        pic,
        EDGES,
        'image',
        planSizeWidth(s, own, 'desktop', 'desktop', pic, EDGES, 'image', { corner: true })
      )
    ).toMatchObject({ height: 'height', free: 'height' });
    // A shape set for the size shown under a change for All sizes: free, it writes a height.
    expect(corner({ desktop: { aspectRatio: '1/1' } })).toMatchObject({ height: 'follows', free: 'height' });
    // Anything else has none; nor has a box whose width cannot be dragged.
    expect(corner({}, 'other', BOX)).toBeNull();
    expect(planCorner(s, element(IMG), 'base', 'desktop', pic, EDGES, 'image', null)).toBeNull();
    // A height of its own it cannot write: none.
    expect(corner({ desktop: { height: '300px' } })).toBeNull();
  });

  it('stops an image’s corner where its min or max height would stop its height, so its shape holds', () => {
    const s = fresh();
    const plan = (size: Partial<NonNullable<FrameLayout['size']>>) => {
      const at = sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, size, { max: 1000 });
      const w = planSizeWidth(s, element(IMG), 'base', 'desktop', at, EDGES, 'image', { corner: true });
      return planCorner(s, element(IMG), 'base', 'desktop', at, EDGES, 'image', w)!;
    };
    // A Max height of 320px: 4:3 no wider than 426px, however far it is dragged.
    const capped = plan({ maxHeight: 320 });
    expect(capped).toMatchObject({ least: 1, most: 426, tall: { least: 0, most: 320 } });
    // Dragged past it, it stops on it, not a step short.
    expect(cornerDragValue(capped, 480, 360, false, false)).toMatchObject({ value: '426px', height: 320 });
    expect(cornerDragValue(capped, 412, 309, false, false)).toMatchObject({ value: '416px', height: 312 });
    expect(cornerDragValue(capped, 480, 360, true, false)).toMatchObject({ value: '426px', height: 320 });
    // Free, its height stops there too, and a shape it would take past it is not snapped to.
    const free = cornerDragValue(capped, 480, 400, false, true);
    expect(free).toMatchObject({ value: '480px', height: 320 });
    expect(free.shape).toBeUndefined();
    expect(cornerDragValue(capped, 400, 290, false, true)).toMatchObject({ height: 300, shape: '4:3' });
    // A min width of 300px: no narrower than that, locked or free.
    const at300 = sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, {}, { max: 1000, min: 300 });
    const narrowest = planCorner(
      s,
      element(IMG),
      'base',
      'desktop',
      at300,
      EDGES,
      'image',
      planSizeWidth(s, element(IMG), 'base', 'desktop', at300, EDGES, 'image', { corner: true })
    )!;
    expect(narrowest).toMatchObject({ least: 300 });
    expect(cornerDragValue(narrowest, 120, 90, false, false)).toMatchObject({ value: '300px', height: 225 });
    expect(cornerDragValue(narrowest, 120, 90, false, true)).toMatchObject({ value: '300px' });
    // Where nothing between its limits keeps its shape but the size it has, a locked drag leaves it as it is; where
    // one other size alone does, it goes there.
    expect(cornerDragValue({ ...narrowest, least: 400, most: 400 }, 480, 360, false, false)).toEqual({
      value: '',
      px: 400,
      height: 300,
      keep: true
    });
    const single = cornerDragValue({ ...narrowest, least: 300, most: 300 }, 360, 270, false, false);
    expect(single).toMatchObject({ value: '300px', height: 225 });
    expect(single.keep).toBeUndefined();
    // A Min height of 240px: no narrower than 320px.
    const held = plan({ minHeight: 240 });
    expect(held).toMatchObject({ least: 320, most: 1000 });
    expect(cornerDragValue(held, 100, 75, true, false)).toMatchObject({ value: '320px', height: 240 });
    expect(cornerDragValue(held, 400, 100, true, true)).toMatchObject({ height: 240 });
    // One the page works out from something else (a percentage) holds it at the size it is.
    expect(plan({ unknownMaxHeight: true })).toMatchObject({ most: 400, height: 'follows' });
    expect(plan({ minHeight: null })).toMatchObject({ least: 400, height: 'follows' });
  });

  it('writes the shape an image shows with its width where its width alone would not keep it, for the size shown alone', () => {
    const s = fresh();
    const at = (size: Partial<NonNullable<FrameLayout['size']>>) =>
      sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, size, { max: 1000 });
    const plan = (size: Partial<NonNullable<FrameLayout['size']>>, offered = IMG, scope: 'base' | 'desktop' = 'desktop') => {
      const w = planSizeWidth(s, element(offered), scope, 'desktop', at(size), EDGES, 'image', { corner: true });
      return planCorner(s, element(offered), scope, 'desktop', at(size), EDGES, 'image', w);
    };
    // A square picture its Max height of 300px shows 400 × 300: narrowed by its width alone it would show 320 × 300,
    // and the page found a ratio written with it keeps it. The shape it shows is written with its width, so its height
    // still follows its width as the page narrows it.
    const held = plan({ maxHeight: 300, shapeBy: 'ratio' })!;
    expect(held).toMatchObject({ height: 'ratio', shape: '4/3', free: 'aspectRatio', most: 400 });
    expect(cornerDragValue(held, 320, 240, true, false)).toEqual({
      value: '320px',
      px: 320,
      height: 240,
      also: [{ property: 'aspectRatio', value: '4/3' }]
    });
    // That shape is this size's alone: under All sizes, where it would change the shape every other size shows, none.
    expect(plan({ maxHeight: 300, shapeBy: 'ratio' }, IMG, 'base')).toBeNull();
    // Stretched by its row, which no ratio overrides: its height is written; with no height it can write, no corner.
    expect(plan({ shapeBy: null })).toMatchObject({ height: 'height', free: 'height' });
    expect(
      plan(
        { shapeBy: null },
        IMG.filter((x) => x !== 'height')
      )
    ).toBeNull();
    // With no ratio it can write, its height.
    expect(
      plan(
        { maxHeight: 300, shapeBy: 'ratio' },
        IMG.filter((x) => x !== 'aspectRatio')
      )
    ).toMatchObject({
      height: 'height',
      free: 'height'
    });
    // Where its width alone keeps it, its height follows, for every size.
    expect(plan({ maxHeight: 301 }, IMG, 'base')).toMatchObject({ height: 'follows', free: 'aspectRatio' });
    // Where no width keeps its shape between its min and max heights, it stays at the width it has.
    expect(plan({ minHeight: 300, maxHeight: 200, shapeBy: null })).toMatchObject({ least: 400, most: 400 });
  });

  it('takes a shape a corner writes as the one it has where it is stored so, or shows so', () => {
    // Stored 1/1, shown 4:3 by a max height: either is the shape it has, whichever way it is written.
    expect(sameShape('4/3', '1/1', 4 / 3)).toBe(true);
    expect(sameShape('400/300', '1/1', 4 / 3)).toBe(true);
    expect(sameShape('1/1', '1/1', 4 / 3)).toBe(true);
    // Its rounded size only comes near the shape it shows; another shape is another.
    expect(sameShape('401/300', '1/1', 4 / 3)).toBe(true);
    expect(sameShape('16/9', '1/1', 4 / 3)).toBe(false);
    // Stored exactly: near it is not it, unless it shows so.
    expect(sameShape('16/9', '16/9', 4 / 3)).toBe(true);
    expect(sameShape('161/90', '16/9', 4 / 3)).toBe(false);
    expect(sameShape('4/3', undefined, 4 / 3)).toBe(true);
    expect(sameShape('none', undefined, 4 / 3)).toBe(false);
  });

  it('snaps a free shape written as a ratio wherever the ratio’s own height fits, rounded or not', () => {
    const s = fresh();
    const at = sized({ box: { x: 0, y: 0, width: 300, height: 150 } }, { maxHeight: 184.75 }, { max: 1000 });
    const w = planSizeWidth(s, element(IMG), 'base', 'desktop', at, EDGES, 'image', { corner: true });
    const plan = planCorner(s, element(IMG), 'base', 'desktop', at, EDGES, 'image', w)!;
    expect(plan).toMatchObject({ free: 'aspectRatio' });
    // 16:9 at 328px is 184.5px tall, under the cap, though it rounds to 185px.
    expect(cornerDragValue(plan, 328, 183, false, true)).toMatchObject({
      shape: '16:9',
      also: [{ property: 'aspectRatio', value: '16/9' }]
    });
  });

  const plan: CornerPlan = {
    width: { property: 'width', label: 'Width', side: 'right', factor: 1, start: 400, most: 1000, least: 1, max: null },
    rise: 1,
    height: 'follows',
    free: 'aspectRatio',
    shape: '4/3',
    start: { w: 400, h: 300 },
    least: 1,
    most: 1000,
    tall: { least: 0, most: Infinity }
  };

  it('follows the pointer onto the line its corner moves on, or anywhere with Shift', () => {
    // Straight down 50 screen pixels: the nearest point on the line through 400 × 300 is 6% larger.
    const down = cornerReach(plan, 0, 50, 1, false);
    expect(down.w).toBeCloseTo(424, 6);
    expect(down.h).toBeCloseTo(318, 6);
    // At half zoom the pointer goes twice as far on the page.
    expect(cornerReach(plan, 0, 25, 0.5, false).w).toBeCloseTo(424, 6);
    expect(cornerReach(plan, 40, -20, 1, true)).toEqual({ w: 440, h: 280 });
    // The left corner of a box held on its right grows out to the left; a centred box grows both ways.
    expect(cornerReach({ ...plan, width: { ...plan.width, side: 'left' } }, -40, 0, 1, true)).toEqual({ w: 440, h: 300 });
    expect(cornerReach({ ...plan, width: { ...plan.width, factor: 2 } }, 40, 0, 1, true)).toEqual({ w: 480, h: 300 });
    // Centred top to bottom, its bottom goes half as far as it grows: free, twice the pointer's travel; locked, the
    // nearest point on the line its corner moves on, which is steeper.
    expect(cornerReach({ ...plan, rise: 2 }, 0, 50, 1, true)).toEqual({ w: 400, h: 400 });
    const middle = cornerReach({ ...plan, rise: 2 }, 0, 50, 1, false);
    expect(middle.w).toBeCloseTo(400 * (1 + 7500 / 182500), 6);
    expect(middle.h / middle.w).toBeCloseTo(0.75, 9);
    // Free with nothing a shape can be written with: still locked.
    expect(cornerReach({ ...plan, free: null }, 40, -20, 1, true).w).not.toBe(440);
    // Back where it began.
    expect(cornerReach(plan, 0, 0, 1, false)).toEqual({ w: 400, h: 300 });
  });

  it('writes a locked corner’s width, its height following or written too, and a free one’s shape or height', () => {
    expect(cornerDragValue(plan, 424, 318, false, false)).toEqual({ value: '424px', px: 424, height: 318 });
    expect(cornerDragValue({ ...plan, height: 'height' }, 424, 318, false, false)).toEqual({
      value: '424px',
      px: 424,
      height: 318,
      also: [{ property: 'height', value: '318px' }]
    });
    // Near 16:9 a free corner takes it; with Alt, any shape.
    const wide = cornerDragValue(plan, 480, 275, false, true);
    expect(wide).toEqual({ value: '480px', px: 480, height: 270, shape: '16:9', also: [{ property: 'aspectRatio', value: '16/9' }] });
    expect(cornerDragValue(plan, 480, 275, true, true)).toEqual({
      value: '480px',
      px: 480,
      height: 275,
      also: [{ property: 'aspectRatio', value: '480/275' }]
    });
    expect(cornerDragValue(plan, 480, 200, false, true)).toMatchObject({
      height: 200,
      also: [{ property: 'aspectRatio', value: '480/200' }]
    });
    expect(cornerDragValue(plan, 296, 400, false, true)).toMatchObject({ px: 296, height: 395, shape: 'Portrait 3:4' });
    expect(cornerDragValue({ ...plan, free: 'height' }, 480, 362, false, true)).toMatchObject({
      height: 360,
      also: [{ property: 'height', value: '360px' }]
    });
    expect(cornerDragValue({ ...plan, free: null }, 480, 200, false, true)).toEqual({ value: '480px', px: 480, height: 360 });
    expect(cornerLabel(wide)).toBe('480 × 270, 16:9');
    expect(cornerLabel(cornerDragValue(plan, 424, 318, false, false))).toBe('424 × 318');
    expect(sizeDecls('width', wide)).toEqual([
      ['width', '480px'],
      ['aspect-ratio', '16/9']
    ]);
  });

  it('gives a corner a square target, and a size edge a bar’s; an Add button’s is wider', () => {
    expect(hitHalves({ kind: 'corner', axis: 'x' })).toEqual({ hx: 12, hy: 12 });
    expect(hitHalves({ kind: 'add', axis: 'x' })).toEqual({ hx: 16, hy: 16 });
    expect(hitHalves({ kind: 'size', axis: 'x' })).toEqual({ hx: 12, hy: 16 });
    expect(hitHalves({ kind: 'size', axis: 'y' })).toEqual({ hx: 16, hy: 12 });
  });

  it('tells an image from anything else, a figure (its picture with a caption) included', () => {
    let s = fresh();
    const kinds = ['image', 'figure', 'stack', 'heading'].map((primitive) => {
      const r = applyOperations(s, [{ type: 'node.insert', owner: homeOwner(s), parentId: null, index: 0, primitive } as EditOperation]);
      s = r.state;
      return r.results[0].nodeId as string;
    });
    expect(kinds.map((nodeId) => sizeKind(s, element([], {}, { owner: homeOwner(s), nodeId })))).toEqual([
      'image',
      'other',
      'other',
      'other'
    ]);
    const { s: withIt, t } = withSection();
    expect(sizeKind(withIt, t)).toBe('other');
  });

  it('takes a code component’s part for a picture where it declares a shape of its own (#4900)', () => {
    const s = studio();
    const hero = placed(s, 'hero.split');
    const media = handlesTarget(s, partRef(s, placed(s, 'content.media'), 'media'))!;
    const container = handlesTarget(s, partRef(s, hero, 'container'))!;
    expect(sizeKind(s, media)).toBe('image');
    expect(sizeKind(s, container)).toBe('other');
    // The Split hero's Image container is its picture's shape (#4903): it has a picture's corner too.
    expect(sizeKind(s, handlesTarget(s, partRef(s, hero, 'figure'))!)).toBe('image');
    expect(sizeKind(s, handlesTarget(s, partRef(s, hero, 'content'))!)).toBe('other');
    // A part of a section designed in the editor is offered what its design offers it, as before.
    const { s: withIt, n } = withSection(undefined, designedSection);
    expect(handlesTarget(withIt, partRef(withIt, n, 'container'))).toEqual(spacingTarget(withIt, partRef(withIt, n, 'container')));
  });

  it('sets a picture’s shape by its bottom edge where it declares Aspect ratio and no height (#4900)', () => {
    const s = studio();
    const media = handlesTarget(s, partRef(s, placed(s, 'content.media'), 'media'))!;
    const shaped = sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, { riseRatio: 'top' });
    expect(planRatio(media, 'base', 'desktop', shaped, EDGES)).toEqual({
      property: 'aspectRatio',
      label: 'Aspect ratio',
      factor: 1,
      start: { w: 400, h: 300 },
      tall: { least: 0, most: Infinity }
    });
    // Centred top to bottom, its bottom moves half as far; its min and max heights hold it.
    expect(
      planRatio(
        media,
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, { riseRatio: 'middle', minHeight: 100, maxHeight: 500 }),
        EDGES
      )
    ).toMatchObject({ factor: 2, tall: { least: 100, most: 500 } });
    // What it holds keeps it as tall as that, below its min height too; holding all of it, it only grows; where limits
    // the page works out from something else hold it both ways, it has no handle.
    const holds = (ratioLeast: number, minHeight: number | null = 0) =>
      planRatio(
        media,
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, { riseRatio: 'top', ratioLeast, minHeight }),
        EDGES
      );
    expect(holds(150)).toMatchObject({ tall: { least: 150, most: Infinity } });
    expect(holds(150, 200)).toMatchObject({ tall: { least: 200 } });
    expect(holds(320)).toMatchObject({ tall: { least: 300 } });
    expect(holds(0, null)).toMatchObject({ tall: { least: 300 } });
    const stuck = sized({ box: { x: 0, y: 0, width: 400, height: 300 } }, { riseRatio: 'top', ratioLeast: 300, unknownMaxHeight: true });
    expect(planRatio(media, 'base', 'desktop', stuck, EDGES)).toBeNull();
    // Its content box, where an aspect ratio sizes that.
    const pad = { top: 10, right: 20, bottom: 10, left: 20 };
    expect(
      planRatio(
        media,
        'base',
        'desktop',
        sized({ box: { x: 0, y: 0, width: 440, height: 320 } }, { riseRatio: 'top', ratioLeast: 170, content: true }),
        { padding: pad, border: NONE }
      )
    ).toMatchObject({ start: { w: 400, h: 300 }, tall: { least: 150 } });
    // Where a shape of its own does not move its bottom, or it offers none, there is no handle.
    expect(planRatio(media, 'base', 'desktop', sized({}, { riseRatio: null }), EDGES)).toBeNull();
    expect(planRatio(element(['height']), 'base', 'desktop', shaped, EDGES)).toBeNull();
    // An edit for another size than the canvas shows, or a shape set for the size shown under All sizes, shows nothing.
    expect(planRatio(media, 'tablet', 'desktop', shaped, EDGES)).toBeNull();
    expect(planRatio({ ...media, styles: { desktop: { aspectRatio: '1/1' } } }, 'base', 'desktop', shaped, EDGES)).toBeNull();
  });

  it('writes the shape a dragged bottom edge makes, snapped to a common one (#4900)', () => {
    const plan = {
      property: 'aspectRatio' as const,
      label: 'Aspect ratio',
      factor: 1 as const,
      start: { w: 480, h: 360 },
      tall: { least: 0, most: Infinity }
    };
    expect(ratioDragValue(plan, 272, false)).toEqual({ value: '16/9', px: 270, height: 270, shape: '16:9' });
    expect(ratioDragValue(plan, 478, false)).toEqual({ value: '1/1', px: 480, height: 480, shape: 'Square' });
    // Exact (Alt or Option), the shape the pointer makes, at its smallest.
    expect(ratioDragValue(plan, 272, true)).toEqual({ value: '30/17', px: 272, height: 272 });
    expect(ratioDragValue(plan, 400, false)).toEqual({ value: '6/5', px: 400, height: 400 });
    // Its min and max heights hold it, and a shape past them is not snapped to.
    const held = { ...plan, tall: { least: 300, most: 420 } };
    expect(ratioDragValue(held, 100, false)).toEqual({ value: '8/5', px: 300, height: 300 });
    expect(ratioDragValue(held, 476, false)).toEqual({ value: '8/7', px: 420, height: 420 });
    expect(ratioLabel(plan)(ratioDragValue(plan, 272, false))).toBe('480 × 270, 16:9');
    expect(sizeDecls('aspectRatio', ratioDragValue(plan, 272, false))).toEqual([['aspect-ratio', '16/9']]);
  });
});

describe('planSplit: column dividers', () => {
  it('reads the columns a grid shows from its column count or its column sizes', () => {
    const { s, t } = withSection({ layout: 'grid', columns: 2 });
    expect(shownShares(s, t, 'desktop')).toEqual([1, 1]);
    const sized = withSection({ layout: 'grid', columns: 2, gridTemplate: '1fr 2fr' });
    expect(shownShares(sized.s, sized.t, 'desktop')).toEqual([1, 2]);
    // A placement's columns for All sizes leave phones the design's own layout.
    expect(shownShares(sized.s, sized.t, 'phone')).toBeNull();
    const fixed = withSection({ layout: 'grid', gridTemplate: '16rem 1fr' });
    expect(shownShares(fixed.s, fixed.t, 'desktop')).toBeNull();
  });

  it('reads them through the design, where the placement sets none of its own', () => {
    const { s, n, t } = withSection(undefined, designedSection);
    const designed = structuredClone(s);
    const def = designed.components[n.definitionId];
    const inner = def.tree!.nodes[def.parts.container.nodeId];
    inner.styles = { ...inner.styles, base: { ...inner.styles?.base, layout: 'grid', gridTemplate: '1fr 3fr' } };
    expect(t.styles?.base?.gridTemplate).toBeUndefined();
    expect(shownShares(designed, t, 'desktop')).toEqual([1, 3]);
    expect(planSplit(designed, t, 'base', 'desktop', grid([244, 732]), EDGES)).toMatchObject({ shares: [1, 3] });
  });

  it('shows dividers on a two-column Section container at tablet and desktop, writing Column sizes', () => {
    const { s, t } = withSection({ layout: 'grid', columns: 2 });
    expect(planSplit(s, t, 'base', 'desktop', grid([488, 488]), EDGES)).toEqual({
      property: 'gridTemplate',
      label: 'Column sizes',
      shares: [1, 1]
    });
    expect(planSplit(s, t, 'tablet', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
    // Under All sizes, phones keep their own layout; another size than the canvas shows edits nothing here.
    expect(planSplit(s, t, 'base', 'phone', grid([300, 300]), EDGES)).toBeNull();
    expect(planSplit(s, t, 'desktop', 'tablet', grid([300, 300]), EDGES)).toBeNull();
  });

  it('offers no All sizes dividers on a tablet that has fewer columns than desktop (#4136)', () => {
    const { s, t } = withSection({ layout: 'grid', columns: 1 });
    const insert = structuredClone(t);
    insert.styles = { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 3 } };
    expect(planSplit(s, insert, 'base', 'tablet', grid([300, 300]), EDGES)).toBeNull();
    // Tablet's own scope sizes tablet alone, so it stays offered; so does All sizes when desktop has the same count.
    expect(planSplit(s, insert, 'tablet', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
    insert.styles = { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } };
    expect(planSplit(s, insert, 'base', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
  });

  it('offers no All sizes dividers that would change Wide’s columns, or Desktop’s reaching Wide (#5384)', () => {
    const { s, t } = withSection({ layout: 'grid', columns: 1 });
    const insert = structuredClone(t);
    // Wide's own count of three would give way to two columns for All sizes.
    insert.styles = { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 }, wide: { columns: 3 } };
    expect(planSplit(s, insert, 'base', 'desktop', grid([488, 488]), EDGES)).toBeNull();
    // Desktop's own column sizes would take Wide's count's place there.
    insert.styles = {
      base: { layout: 'grid', columns: 1 },
      tablet: { columns: 2 },
      desktop: { gridTemplate: '1fr 1fr 1fr' },
      wide: { columns: 2 }
    };
    expect(planSplit(s, insert, 'base', 'tablet', grid([300, 300]), EDGES)).toBeNull();
    // Column sizes of a size's own keep its columns: a tablet's two beside desktop's three stays offered there.
    insert.styles = { base: { layout: 'grid', columns: 1 }, tablet: { gridTemplate: '1fr 1fr' }, desktop: { columns: 3 } };
    expect(planSplit(s, insert, 'base', 'desktop', grid([300, 300, 300]), EDGES)).toMatchObject({ shares: [1, 1, 1] });
    // Column sizes of their own keep Desktop's three columns and Wide's two, whatever the tablet drag writes.
    insert.styles = {
      base: { layout: 'grid', columns: 1 },
      tablet: { columns: 2 },
      desktop: { gridTemplate: '1fr 1fr 1fr' },
      wide: { gridTemplate: '1fr 1fr' }
    };
    expect(planSplit(s, insert, 'base', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
    // Fixed columns count too: two columns of Desktop's reaching Wide in place of Wide's two leave it two.
    insert.styles = {
      base: { layout: 'grid', columns: 1 },
      tablet: { columns: 2 },
      desktop: { gridTemplate: '16rem 1fr' },
      wide: { columns: 2 }
    };
    expect(planSplit(s, insert, 'base', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
    // On a Wide screen Desktop's own column sizes, written after the ones for All sizes, keep its columns.
    insert.styles = { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { gridTemplate: '1fr 1fr' } };
    expect(planSplit(s, insert, 'base', 'wide', grid([488, 488]), EDGES)).toBeNull();
  });

  it('offers no All sizes dividers over a design’s as-many-as-fit desktop columns, unless desktop lays them out as a row', () => {
    const { s, n, t } = withSection(undefined, designedSection);
    const designed = structuredClone(s);
    const def = designed.components[n.definitionId];
    const inner = def.tree!.nodes[def.parts.container.nodeId];
    inner.styles = { base: { layout: 'grid', columns: 2 }, desktop: { gridTemplate: 'auto-fit-md' } };
    expect(planSplit(designed, t, 'base', 'tablet', grid([300, 300]), EDGES)).toBeNull();
    inner.styles = { base: { layout: 'grid', columns: 2 }, desktop: { layout: 'row', gridTemplate: 'auto-fit-md' } };
    expect(planSplit(designed, t, 'base', 'tablet', grid([300, 300]), EDGES)).toMatchObject({ shares: [1, 1] });
  });

  it('shows dividers for Phone’s own column sizes while Phone is edited and shown', () => {
    const { s, n } = withSection({ layout: 'grid' });
    const phone = applyOperations(s, [
      {
        type: 'node.setStyle',
        owner: homeOwner(s),
        nodeId: n.id,
        partId: 'container',
        scope: 'phone',
        property: 'gridTemplate',
        value: '1fr 2fr'
      }
    ]).state;
    const t = spacingTarget(phone, partRef(phone, n, 'container'))!;
    expect(planSplit(phone, t, 'phone', 'phone', grid([100, 200]), EDGES)).toMatchObject({ shares: [1, 2] });
    expect(planSplit(phone, t, 'base', 'phone', grid([100, 200]), EDGES)).toBeNull();
    expect(splitMedia('phone')).toBe('(max-width: 767.98px)');
  });

  it('shows none where Column sizes is not offered, or the page does not show the columns as wide as their shares make them', () => {
    const s = fresh();
    const features = placed(s, 'features.grid');
    const cards = spacingTarget(s, partRef(s, features, 'grid'))!;
    expect(cards.offered).toContain('columns');
    expect(cards.offered).not.toContain('gridTemplate');
    expect(planSplit(s, cards, 'base', 'desktop', grid([300, 300, 300]), EDGES)).toBeNull();
    const { s: s2, t } = withSection({ layout: 'grid', columns: 2 });
    expect(planSplit(s2, t, 'base', 'desktop', grid([300, 300, 300]), EDGES)).toBeNull();
    expect(planSplit(s2, t, 'base', 'desktop', grid([200, 400]), EDGES)).toBeNull();
    expect(planSplit(s2, t, 'base', 'desktop', layout({ cols: [300, 300] }), EDGES)).toBeNull();
    // Split evenly, but 200px each where 1fr 1fr would make them 500px: something else sizes them (Custom CSS in the design).
    expect(
      planSplit(
        s2,
        t,
        'base',
        'desktop',
        layout({ kind: 'grid', cols: [200, 200], rows: [80], columnGap: 0, box: { x: 0, y: 0, width: 1000, height: 80 } }),
        EDGES
      )
    ).toBeNull();
    // A gap the page could not say the size of leaves the columns' places unknown.
    expect(planSplit(s2, t, 'base', 'desktop', { ...grid([488, 488]), columnGap: null }, EDGES)).toBeNull();
    // Inside the grid's padding.
    const pad = { top: 0, right: 20, bottom: 0, left: 20 };
    expect(
      planSplit(
        s2,
        t,
        'base',
        'desktop',
        { ...grid([488, 488]), box: { x: 0, y: 0, width: 1040, height: 80 } },
        { padding: pad, border: NONE }
      )
    ).not.toBeNull();
  });

  it('shows none under All sizes where the size shown has column sizes of its own, or Custom CSS sets them', () => {
    const { s, t } = withSection({ layout: 'grid', columns: 2 });
    const own = { ...t, styles: { ...t.styles, desktop: { gridTemplate: '1fr 1fr' } } };
    expect(planSplit(s, own, 'base', 'desktop', grid([488, 488]), EDGES)).toBeNull();
    expect(planSplit(s, own, 'desktop', 'desktop', grid([488, 488]), EDGES)).toMatchObject({ shares: [1, 1] });
    // A column count of the size shown gives way to column sizes for All sizes, as the stylesheet writes them.
    expect(
      planSplit(s, { ...t, styles: { ...t.styles, desktop: { columns: 2 } } }, 'base', 'desktop', grid([488, 488]), EDGES)
    ).not.toBeNull();
    expect(
      planSplit(
        s,
        { ...t, styles: { ...t.styles, base: { ...t.styles?.base, customCss: 'grid-template-columns: 1fr 1fr' } } },
        'base',
        'desktop',
        grid([488, 488]),
        EDGES
      )
    ).toBeNull();
  });

  it('saves one valid edit for the Section container that the page then shows', () => {
    const { s, n, t } = withSection({ layout: 'grid', columns: 2 });
    const op = spacingOp(t, 'base', 'gridTemplate', '1fr 2fr');
    expect(validateOperation(op).ok).toBe(true);
    const after = applyOperations(s, [op]).state;
    expect((after.pages[after.site.homePageId].nodes[n.id] as InstanceNode).overrides?.container?.base?.gridTemplate).toBe('1fr 2fr');
    expect(shownShares(after, spacingTarget(after, partRef(after, n, 'container'))!, 'desktop')).toEqual([1, 2]);
  });
});

describe('splitDragValue: where a divider gets to', () => {
  it('snaps two columns to clean splits, the narrower written as 1fr', () => {
    // Two 500px columns: a third of the way across is 1:2.
    expect(splitDragValue([1, 1], 0, 500, 500, -167, false, false)).toEqual({ value: '1fr 2fr', shares: [1, 2] });
    expect(splitDragValue([1, 1], 0, 500, 500, 100, false, false)?.value).toBe('1.5fr 1fr');
    expect(splitDragValue([1, 1], 0, 500, 500, -100, false, false)?.value).toBe('1fr 1.5fr');
    expect(splitDragValue([1, 1], 0, 500, 500, 240, false, false)?.value).toBe('3fr 1fr');
    expect(splitDragValue([1, 1], 0, 500, 500, 8, false, false)?.value).toBe('1fr 1fr');
    expect(RATIO_STOPS).toHaveLength(9);
  });

  it('puts the columns back as they were when the divider comes back to where it started', () => {
    // 7fr 9fr 4fr: the first divider starts at 43.75% of its pair, between the 40% and 50% stops.
    expect(splitDragValue([7, 9, 4], 0, 350, 450, 0, false, false)?.value).toBe('7fr 9fr 4fr');
    expect(splitDragValue([7, 9, 4], 0, 350, 450, 10, false, false)?.value).toBe('7fr 9fr 4fr');
    expect(splitDragValue([7, 9, 4], 0, 350, 450, -30, false, false)?.value).toBe('6.4fr 9.6fr 4fr');
    expect(splitDragValue([1, 1], 0, 500, 500, 0.3, true, false)?.value).toBe('1fr 1fr');
    // However narrow a column started, past the least a drag gives one.
    expect(splitDragValue([1, 24], 0, 40, 960, 0, true, false)?.value).toBe('1fr 24fr');
    expect(splitDragValue([1, 24], 0, 40, 960, 0, false, false)?.value).toBe('1fr 24fr');
    expect(splitDragValue([1, 24], 0, 40, 960, 6, true, false)?.value).toBe('1fr 19fr');
  });

  it('follows the pointer in hundredths with Alt, and never takes a column below its least share', () => {
    expect(splitDragValue([1, 1], 0, 500, 500, -110, true, false)?.value).toBe('1fr 1.56fr');
    expect(splitDragValue([1, 1], 0, 500, 500, 2000, true, false)?.value).toBe('19fr 1fr');
  });

  it('moves the other way on a right-to-left page, where the first column is on the right', () => {
    expect(splitDragValue([1, 1], 0, 500, 500, 167, false, true)?.value).toBe('1fr 2fr');
    expect(splitDragValue([1, 1, 2], 1, 250, 500, -125, false, true)?.value).toBe('1fr 1.5fr 1.5fr');
  });

  it('keeps the pair’s share, its ratio and the other columns when there are more than two', () => {
    // The first divider of 1fr 1fr 2fr, a quarter of the way across its pair: 1:3.
    expect(splitDragValue([1, 1, 2], 0, 250, 250, -125, false, false)).toEqual({ value: '0.5fr 1.5fr 2fr', shares: [0.5, 1.5, 2] });
    expect(splitDragValue([1, 1, 2], 0, 250, 250, -250 / 3, false, false)?.value).toBe('0.6667fr 1.3333fr 2fr');
    // The second divider, from a third of its pair to half.
    expect(splitDragValue([1, 1, 2], 1, 250, 500, 125, false, false)?.value).toBe('1fr 1.5fr 1.5fr');
    // Small shares keep their total and the ratio exactly.
    expect(splitDragValue([0.125, 0.125, 0.75], 0, 125, 125, -62.5, false, false)?.value).toBe('0.0625fr 0.1875fr 0.75fr');
    // Two columns that do not fill the grid keep their total.
    expect(splitDragValue([0.25, 0.25], 0, 100, 100, -50, false, false)?.value).toBe('0.125fr 0.375fr');
    // Tiny shares keep four figures of their pair: 1:4 stays 1:4.
    expect(splitDragValue([0.00015, 0.00015, 1], 0, 100, 100, -60, false, false)?.value).toBe('0.00006fr 0.00024fr 1fr');
  });

  it('counts returning to where a drag began as no change', () => {
    expect(sameSplit([1, 1], [2, 2])).toBe(true);
    expect(sameSplit([1, 2], [1, 1])).toBe(false);
    expect(sameSplit([0.25, 0.25], [1, 1])).toBe(false);
    expect(sameSplit([1, 1], null)).toBe(false);
  });

  it('previews columns as the stylesheet writes them, for All sizes from tablet up', () => {
    expect(splitDecls('1fr 2fr')).toEqual([['grid-template-columns', 'minmax(0, 1fr) minmax(0, 2fr)']]);
    expect(splitMedia('base')).toBe(WIDE_MEDIA);
    expect(splitMedia('desktop')).toBe('(min-width: 1024px)');
  });
});

// ---------------------------------------------------------------------------
// Keeping handles apart
// ---------------------------------------------------------------------------

// Each handle's press target as Canvas.css draws it: a 24px square, run 32px along its bar by a padding, margin or
// gap handle. Written out here rather than taken from the code under test, so a placement that undersizes a target
// is caught.
// A span edge is a grip, square like a divider, as a size's corner is; a selection's Add button stands over the handles
// with a 32px target (.ov-add's 22px, its press reaching 5px past it all round).
type Kind = 'padding' | 'margin' | 'gap' | 'split' | 'width' | 'span' | 'size' | 'corner' | 'edge' | 'add';
const target = (s: { x: number; y: number; axis: 'x' | 'y'; kind: Kind }) => {
  const add = s.kind === 'add';
  const bar = !add && s.kind !== 'split' && s.kind !== 'width' && s.kind !== 'span' && s.kind !== 'corner';
  const w = add ? 32 : bar && s.axis === 'y' ? 32 : 24;
  const h = add ? 32 : bar && s.axis === 'x' ? 32 : 24;
  return { left: s.x - w / 2, right: s.x + w / 2, top: s.y - h / 2, bottom: s.y + h / 2 };
};
const apart = (a: Parameters<typeof target>[0], b: Parameters<typeof target>[0]) => {
  const [p, q] = [target(a), target(b)];
  return p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top;
};

describe('freeSpot: handles never cover each other', () => {
  it('keeps a span edge clear of an Add button by both their real targets (#4897)', () => {
    const add = { x: 500, y: 300, axis: 'x' as const, kind: 'add' as const };
    const grip = freeSpot([add], { x: 500, y: 300, axis: 'x', kind: 'span' }, { along: 'y', from: 260, to: 360 });
    expect(grip).toEqual({ x: 500, y: 328, axis: 'x', kind: 'span' });
    expect(apart(add, grip!)).toBe(true);
    expect(apart(add, { x: 500, y: 325, axis: 'x', kind: 'span' })).toBe(false);
  });

  it('moves a heading’s width handle off its right padding’s, past its corner where the heading is too short (#4896)', () => {
    // A 300 × 40 heading with no padding: its right padding handle stands on its content's edge, level with its middle.
    const padding = { x: 288, y: 20, axis: 'x' as const, kind: 'padding' as const };
    const width = { x: 300, y: 10, axis: 'x' as const, kind: 'size' as const };
    // Along the edge alone there is no room; out past its corners there is, above it, nearest where it would be.
    expect(freeSpot([padding], width, { along: 'y', from: 0, to: 40 })).toBeNull();
    const got = freeSpot([padding], width, { along: 'y', from: -32, to: 72 })!;
    expect(got).toEqual({ ...width, y: -12 });
    expect(apart(got, padding)).toBe(true);
    // With a sticky header up to the top of the heading, only the space below is still reachable.
    const view = { left: 0, right: 500, top: 0, bottom: 200, covers: [] };
    const slide = { along: 'y' as const, from: 0, to: 40 };
    const covered = [{ left: 276, top: 4, width: 24, height: 32 }];
    expect(reachableClearOf(got, hitHalves(width), view, slide, covered, width.kind)).toEqual({ x: 300, y: 52 });
    // An image's corner keeps clear of the bottom margin's handle beside it.
    const margin = { x: 400, y: 312, axis: 'y' as const, kind: 'margin' as const };
    const corner = freeSpot([margin], { x: 400, y: 300, axis: 'x', kind: 'corner' }, { along: 'y', from: 276, to: 324 });
    expect(corner && apart(corner, margin)).toBe(true);
  });

  it('keeps a size handle clear of an Add button, which the canvas draws over it (#4896)', () => {
    // A 16px image at the page's root: its after Add button three quarters along its bottom edge, its bottom margin's
    // handle in the middle.
    const add = { x: 112, y: 116, axis: 'x' as const, kind: 'add' as const };
    const margin = { x: 108, y: 128, axis: 'y' as const, kind: 'margin' as const };
    const height = { x: 104, y: 116, axis: 'y' as const, kind: 'size' as const };
    const got = freeSpot([margin, add], height, { along: 'x', from: 68, to: 148 })!;
    expect(got).not.toBeNull();
    expect(apart(got, add) && apart(got, margin)).toBe(true);
    // With the Add button alone there, it still moves off it.
    const alone = freeSpot([add], height, { along: 'x', from: 68, to: 148 })!;
    expect(alone).not.toEqual(height);
    expect(apart(alone, add)).toBe(true);
  });

  it('takes the place it prefers when nothing is there', () => {
    expect(freeSpot([], { x: 10, y: 20, axis: 'x', kind: 'gap' }, { along: 'y', from: 0, to: 100 })).toEqual({
      x: 10,
      y: 20,
      axis: 'x',
      kind: 'gap'
    });
  });

  it('slides a divider down its gutter, clear of the top padding’s handle on the same spot', () => {
    // Two columns with equal side padding: the gutter's middle is the box's, where the top padding handle sits.
    const padding = { x: 500, y: 100, axis: 'y' as const, kind: 'padding' as const };
    expect(freeSpot([padding], { x: 500, y: 112, axis: 'x', kind: 'split' }, { along: 'y', from: 100, to: 180 })).toEqual({
      x: 500,
      y: 124,
      axis: 'x',
      kind: 'split'
    });
  });

  it('finds the clear place nearest to it, however narrow, and takes the later of two as near', () => {
    // Clear only from 24 to 25 (two 24px square targets): between the steps a coarser search would try.
    expect(
      freeSpot([{ x: 10, y: 0, axis: 'x', kind: 'width' }], { x: 10, y: 12, axis: 'x', kind: 'split' }, { along: 'y', from: 0, to: 25 })
    ).toEqual({ x: 10, y: 24, axis: 'x', kind: 'split' });
    // A short row whose top and bottom padding handles fill its height: the gap handle goes just past it (28px past its
    // ends, half a padding bar's thickness and half the gap bar's length), and of above and below, as near, below.
    const pads = [
      { x: 500, y: 100, axis: 'y' as const, kind: 'padding' as const },
      { x: 500, y: 128, axis: 'y' as const, kind: 'padding' as const }
    ];
    expect(freeSpot(pads, { x: 500, y: 114, axis: 'x', kind: 'gap' }, { along: 'y', from: 72, to: 156 })).toEqual({
      x: 500,
      y: 156,
      axis: 'x',
      kind: 'gap'
    });
    // One beside it, not level with it, is no obstacle.
    expect(
      freeSpot(
        [{ x: 540, y: 114, axis: 'y', kind: 'padding' }],
        { x: 500, y: 114, axis: 'x', kind: 'gap' },
        { along: 'y', from: 72, to: 156 }
      )
    ).toEqual({ x: 500, y: 114, axis: 'x', kind: 'gap' });
  });

  it('keeps a gap bar clear of the column divider in the same gutter, by their real targets', () => {
    // A 3 columns layout's gutter at x 500: the divider grip near its top is a 24px square (504–528); the gap bar's
    // target runs 32px down the gutter, so it stands 28px below the divider's centre, not 24 (524–556, under it).
    const divider = { x: 500, y: 516, axis: 'x' as const, kind: 'split' as const };
    const gap = freeSpot([divider], { x: 500, y: 530, axis: 'x', kind: 'gap' }, { along: 'y', from: 480, to: 800 });
    expect(gap).toEqual({ x: 500, y: 544, axis: 'x', kind: 'gap' });
    expect(apart(divider, gap!)).toBe(true);
    // Where a placement sizing it as a 24px square put it, the two overlap.
    expect(apart(divider, { x: 500, y: 540, axis: 'x', kind: 'gap' })).toBe(false);
    // And the divider placed after a gap bar keeps as clear of it, on the nearer side.
    const bar = { x: 500, y: 530, axis: 'x' as const, kind: 'gap' as const };
    const grip = freeSpot([bar], { x: 500, y: 516, axis: 'x', kind: 'split' }, { along: 'y', from: 480, to: 800 });
    expect(grip).toEqual({ x: 500, y: 502, axis: 'x', kind: 'split' });
    expect(apart(bar, grip!)).toBe(true);
  });

  it('keeps any bar clear of a neighbour along its length or beside it, by their real targets', () => {
    // A row gap bar sliding along its gutter, level with the top padding's bar: each runs 32px along x.
    const padding = { x: 500, y: 100, axis: 'y' as const, kind: 'padding' as const };
    const rowGap = freeSpot([padding], { x: 510, y: 100, axis: 'y', kind: 'gap' }, { along: 'x', from: 400, to: 700 });
    expect(rowGap).toEqual({ x: 532, y: 100, axis: 'y', kind: 'gap' });
    expect(apart(padding, rowGap!)).toBe(true);
    // A top padding bar 26px beside a column gutter overlaps the gutter's gap bar by 2px when level with it: its target
    // is 32px wide, not 24, so it is in the way.
    const beside = { x: 526, y: 300, axis: 'y' as const, kind: 'padding' as const };
    const colGap = freeSpot([beside], { x: 500, y: 300, axis: 'x', kind: 'gap' }, { along: 'y', from: 200, to: 400 });
    expect(colGap).toEqual({ x: 500, y: 328, axis: 'x', kind: 'gap' });
    expect(apart(beside, colGap!)).toBe(true);
    // Its edge just touching the gap bar's, side by side, it is clear.
    const touching = { x: 528, y: 300, axis: 'y' as const, kind: 'padding' as const };
    expect(freeSpot([touching], { x: 500, y: 300, axis: 'x', kind: 'gap' }, { along: 'y', from: 200, to: 400 })).toEqual({
      x: 500,
      y: 300,
      axis: 'x',
      kind: 'gap'
    });
    // The moving handle's own width across its slide counts as much: a bar 32px wide sliding past a square grip 26px
    // beside it.
    const grip = { x: 526, y: 300, axis: 'x' as const, kind: 'split' as const };
    const wide = freeSpot([grip], { x: 500, y: 300, axis: 'y', kind: 'padding' }, { along: 'y', from: 200, to: 400 });
    expect(wide).toEqual({ x: 500, y: 324, axis: 'y', kind: 'padding' });
    expect(apart(grip, wide!)).toBe(true);
    // A margin bar level with a max width's square grip on the box's edge.
    const edge = { x: 300, y: 120, axis: 'x' as const, kind: 'width' as const };
    const margin = freeSpot([edge], { x: 310, y: 120, axis: 'y', kind: 'margin' }, { along: 'x', from: 200, to: 500 });
    expect(margin).toEqual({ x: 328, y: 120, axis: 'y', kind: 'margin' });
    expect(apart(edge, margin!)).toBe(true);
  });

  it('gives up when the whole stretch is taken, and keeps within it', () => {
    expect(
      freeSpot(
        [{ x: 500, y: 100, axis: 'y', kind: 'padding' }],
        { x: 500, y: 104, axis: 'x', kind: 'gap' },
        // A padding bar's half and the gap bar's half along the gutter: taken from 72 to 128.
        { along: 'y', from: 100, to: 126 }
      )
    ).toBeNull();
    expect(freeSpot([], { x: 10, y: 500, axis: 'x', kind: 'gap' }, { along: 'y', from: 0, to: 100 })).toEqual({
      x: 10,
      y: 100,
      axis: 'x',
      kind: 'gap'
    });
    expect(freeSpot([], { x: 10, y: 5, axis: 'y', kind: 'margin' }, { along: 'x', from: 40, to: 60 })).toEqual({
      x: 40,
      y: 5,
      axis: 'y',
      kind: 'margin'
    });
  });

  it('sizes each target as the canvas draws it: a bar runs 32px along its length, a divider and a max width are square', () => {
    expect(hitHalves({ kind: 'padding', axis: 'y' })).toEqual({ hx: 16, hy: 12 });
    expect(hitHalves({ kind: 'margin', axis: 'y' })).toEqual({ hx: 16, hy: 12 });
    expect(hitHalves({ kind: 'gap', axis: 'x' })).toEqual({ hx: 12, hy: 16 });
    expect(hitHalves({ kind: 'padding', axis: 'x' })).toEqual({ hx: 12, hy: 16 });
    expect(hitHalves({ kind: 'split', axis: 'x' })).toEqual({ hx: 12, hy: 12 });
    expect(hitHalves({ kind: 'width', axis: 'x' })).toEqual({ hx: 12, hy: 12 });
    expect(hitHalves({ kind: 'split', axis: 'y' })).toEqual({ hx: 12, hy: 12 });
  });
});

describe('reachableClearOf: a handle slid into sight keeps clear of the Add buttons drawn over it', () => {
  // A 1920px page zoomed past Fit and panned so the canvas shows it from x=1424, under a 60px header that stays in view.
  const view = { left: 1424, right: 1864, top: 0, bottom: 800, covers: [{ left: 0, top: 0, width: 1920, height: 60 }] };
  const half = hitHalves({ kind: 'padding', axis: 'y' });
  const edge = { along: 'x' as const, from: 0, to: 1920 };
  // The section's top padding grip, at its centre, out of sight to the left; an Add button at the view's start, 19px
  // below the header, where the grip would otherwise slide.
  const grip = { x: 960, y: 80 };
  const add = { left: 1440 - 16, top: 79 - 16, width: 32, height: 32 };

  it('keeps the top padding target just below a header without offering an edge hidden behind it', () => {
    const place = (y: number) => reachableClearOf({ x: 1600, y }, half, view, edge, [], 'padding');
    expect(place(67)).toEqual({ x: 1600, y: 72 });
    expect(place(52)).toBeNull();
  });

  it('slides past the Add button to the nearest place whose whole target is clear', () => {
    expect(reachableClearOf(grip, half, view, edge, [])).toEqual({ x: 1440, y: 80 });
    expect(reachableClearOf(grip, half, view, edge, [add])).toEqual({ x: 1456 + half.hx, y: 80 });
  });

  it('keeps clear of the header alone where its edge has no place in sight clear of the Add button', () => {
    expect(reachableClearOf(grip, half, { ...view, right: 1470 }, edge, [add])).toEqual({ x: 1440, y: 80 });
  });

  it('leaves a handle that shows clear where it is', () => {
    expect(reachableClearOf({ x: 1600, y: 80 }, half, view, edge, [add])).toEqual({ x: 1600, y: 80 });
  });
});

describe('clearOfText: a margin handle keeps off the words beside the selection (#6725)', () => {
  const view = { left: 0, right: 1000, top: 0, bottom: 800, covers: [] };
  const half = hitHalves({ kind: 'margin', axis: 'y' });
  // A 300px button whose bottom margin handle stands 26px below its padding handle, over the next button's label.
  const box = { left: 100, top: 100, width: 300, height: 40 };
  const edge = { along: 'x' as const, from: box.left, to: box.left + box.width };
  const at = marginGripAt(box, 0, 'bottom', 1, { x: 250, y: 140 });
  const label = { left: 200, top: 160, width: 100, height: 20 };
  const touches = (p: { x: number; y: number }, r: typeof label) =>
    r.left < p.x + half.hx && r.left + r.width > p.x - half.hx && r.top < p.y + half.hy && r.top + r.height > p.y - half.hy;

  it('stands MARGIN_STACK outside the padding handle while the margin is thinner, on its outer edge once it is not', () => {
    expect(MARGIN_STACK).toBe(26);
    expect(at).toEqual({ x: 250, y: 166 });
    expect(marginGripAt(box, 40, 'bottom', 1.5, { x: 250, y: 140 })).toEqual({ x: 250, y: 200 });
    expect(marginGripAt(box, 0, 'top', 1, { x: 250, y: 100 })).toEqual({ x: 250, y: 100 - MARGIN_STACK });
  });

  it('slides along its edge to the nearest place clear of the words', () => {
    expect(touches(at, label)).toBe(true);
    const got = clearOfText(at, half, view, edge, [], [label]);
    expect(got).toEqual({ x: label.left - half.hx, y: at.y });
    expect(touches(got!, label)).toBe(false);
    // Clear of every line, not only the first: a second line further left keeps it off that side too.
    const second = { left: 150, top: 176, width: 60, height: 20 };
    const both = clearOfText(at, half, view, edge, [], [label, second]);
    expect(both).toEqual({ x: label.left + label.width + half.hx, y: at.y });
  });

  it('stays where it is when the words leave it clear', () => {
    expect(clearOfText(at, half, view, edge, [], [{ ...label, top: at.y + half.hy + 2 }])).toBe(at);
    expect(clearOfText(at, half, view, edge, [], [])).toBe(at);
  });

  it('is left out where the words cover its whole edge', () => {
    expect(clearOfText(at, half, view, edge, [], [{ left: 50, top: 160, width: 400, height: 20 }])).toBeNull();
  });

  it('keeps off an Add button where there is room, and goes under one rather than over the words', () => {
    const add = { left: label.left - 2 * half.hx - 20, top: at.y - 16, width: 32, height: 32 };
    expect(clearOfText(at, half, view, edge, [add], [label])).toEqual({ x: label.left + label.width + half.hx, y: at.y });
    // Every Add button, not only the first.
    const right = { left: label.left + label.width + 10, top: at.y - 16, width: 32, height: 32 };
    expect(clearOfText(at, half, view, edge, [add, right], [label])).toEqual({ x: right.left + right.width + half.hx, y: at.y });
    // Words from the box's left to 360 leave room only past their end, where an Add button stands from 380.
    const wide = { ...label, left: box.left, width: 260 };
    const under = { left: 380, top: at.y - 16, width: 32, height: 32 };
    expect(clearOfText(at, half, view, edge, [under], [wide])).toEqual({ x: 360 + half.hx, y: at.y });
  });
});

describe('marginWords: the words margin handles keep off, at 75% zoom and closer (#6725)', () => {
  const near = [{ left: 0, top: 0, width: 10, height: 10 }];
  it('passes the words at 75% and closer, and none further out, where crowded handles are hidden instead (#5922)', () => {
    expect(marginWords(0.75, near)).toBe(near);
    expect(marginWords(1.5, near)).toBe(near);
    expect(marginWords(0.74, near)).toEqual([]);
  });
});

describe('marginsOffWords: margin handles keep off the words, the rest stay where they are (#6725)', () => {
  const view = { left: 0, right: 1000, top: 0, bottom: 800, covers: [] };
  const box = { left: 100, top: 100, width: 200, height: 80 };
  const band = { left: 100, top: 180, width: 200, height: 0 };
  const margin = { id: 'spacing-margin-bottom', kind: 'margin' as const, axis: 'y' as const, at: { x: 200, y: 182 }, bands: [band] };
  const height = { id: 'size-height', kind: 'size' as const, axis: 'y' as const, at: { x: 150, y: 180 }, bands: [] };
  const padding = { id: 'spacing-padding-bottom', kind: 'padding' as const, axis: 'y' as const, at: { x: 200, y: 156 }, bands: [] };
  // A label under the middle of the box, as far as x=250.
  const words = [{ left: 166, top: 184, width: 84, height: 18 }];

  it('slides the margin handle off the words and clear of the other handles, which stay where they are', () => {
    const got = marginsOffWords([padding, height, margin], words, view, [], box);
    expect(got.find((g) => g.id === padding.id)).toBe(padding);
    expect(got.find((g) => g.id === height.id)).toBe(height);
    const m = got.find((g) => g.id === margin.id)!;
    expect(m.at).toEqual({ x: 250 + 16, y: 182 });
  });

  it('leaves the margin handle out where the words cover its edge, and the rest as they were', () => {
    const across = [{ left: 50, top: 184, width: 400, height: 18 }];
    expect(marginsOffWords([padding, height, margin], across, view, [], box)).toEqual([padding, height]);
  });

  it('keeps one the pointer holds where it is, and one with keyboard focus where focus found it', () => {
    expect(marginsOffWords([margin], words, view, [], box, { pointer: margin.id })).toEqual([margin]);
    const focusAt = { id: margin.id, at: 120 };
    expect(marginsOffWords([margin], words, view, [], box, { focused: margin.id, focusAt })[0].at).toEqual({ x: 120, y: 182 });
    // Panned so that place is out of sight: it goes where it can be seen, clear of the words.
    const panned = { ...view, left: 180 };
    expect(marginsOffWords([margin], words, panned, [], box, { focused: margin.id, focusAt })[0].at).toEqual({ x: 266, y: 182 });
    // Where focus came to it before it was drawn anywhere else: still drawn, where it would be without the words.
    const across = [{ left: 50, top: 184, width: 400, height: 18 }];
    expect(marginsOffWords([margin], across, view, [], box, { focused: margin.id })).toEqual([margin]);
    // A position kept for another handle's focus is not this one's: alone, it slides to the nearer side of the words.
    const other = { focused: margin.id, focusAt: { id: 'other', at: 120 } };
    expect(marginsOffWords([margin], words, view, [], box, other)[0].at).toEqual({ x: 150, y: 182 });
  });

  it('changes nothing without words beside the selection', () => {
    const grips = [padding, height, margin];
    expect(marginsOffWords(grips, [], view, [], box)).toBe(grips);
  });
});

describe('edgeSpot: padding and margin handles find room along their edge', () => {
  it('slides along the edge near the box, past its corners, clear of the handles already drawn', () => {
    const padding = { x: 500, y: 100, axis: 'y' as const, kind: 'padding' as const };
    // The margin bar stacked level with the top padding's: 32px along, either side.
    expect(edgeSpot([padding], { x: 500, y: 100, axis: 'y', kind: 'margin' }, { lo: 450, hi: 550, reach: 40, size: 1000 })).toEqual({
      x: 532,
      y: 100,
      axis: 'y',
      kind: 'margin'
    });
    // A side padding's bar slides down its edge.
    const top = { x: 20, y: 300, axis: 'x' as const, kind: 'padding' as const };
    expect(edgeSpot([top], { x: 20, y: 310, axis: 'x', kind: 'padding' }, { lo: 290, hi: 320, reach: 60, size: 800 })).toEqual({
      x: 20,
      y: 332,
      axis: 'x',
      kind: 'padding'
    });
  });

  it('takes a clear place near the box over a nearer one past its reach, and reaches as far as it is given', () => {
    const size = 1000;
    // Clear at 528 (near the box) or 592 (past its reach, but nearer): near the box.
    expect(
      edgeSpot(
        [{ x: 560, y: 100, axis: 'y', kind: 'padding' }],
        { x: 589, y: 100, axis: 'y', kind: 'margin' },
        { lo: 450, hi: 550, reach: 40, size }
      )
    ).toEqual({ x: 528, y: 100, axis: 'y', kind: 'margin' });
    // Clear where it prefers, 10px past the box's corner, within the 40px it reaches.
    expect(
      edgeSpot(
        [{ x: 520, y: 100, axis: 'y', kind: 'padding' }],
        { x: 560, y: 100, axis: 'y', kind: 'margin' },
        { lo: 450, hi: 550, reach: 40, size }
      )
    ).toEqual({ x: 560, y: 100, axis: 'y', kind: 'margin' });
  });

  it('goes on along the page where the stretch near a tiny box is full, rather than onto a handle', () => {
    // A 2px box at the page's top-left corner: its top padding bar is kept on the page at x 16, and the margin bar
    // level with it has room only from x 48, past the 40px its stretch reaches.
    const padding = { x: 16, y: 12, axis: 'y' as const, kind: 'padding' as const };
    const margin = edgeSpot([padding], { x: 1, y: 12, axis: 'y', kind: 'margin' }, { lo: 0, hi: 2, reach: 40, size: 1000 });
    expect(margin).toEqual({ x: 48, y: 12, axis: 'y', kind: 'margin' });
    expect(apart(padding, margin!)).toBe(true);
  });

  it('keeps the whole target on the page, and gives up only when the whole edge is taken', () => {
    // A bar's target runs 16px either side along it, so its centre stays 16px in from the page's edge.
    expect(edgeSpot([], { x: 3, y: 12, axis: 'y', kind: 'padding' }, { lo: 0, hi: 10, reach: 60, size: 1000 })).toEqual({
      x: 16,
      y: 12,
      axis: 'y',
      kind: 'padding'
    });
    // A side padding's bar is kept 16px in from the page's top the same way.
    expect(edgeSpot([], { x: 20, y: 3, axis: 'x', kind: 'padding' }, { lo: 0, hi: 10, reach: 60, size: 800 })).toEqual({
      x: 20,
      y: 16,
      axis: 'x',
      kind: 'padding'
    });
    // Where the page's size is not known, nothing keeps it in.
    expect(edgeSpot([], { x: 3, y: 12, axis: 'y', kind: 'padding' }, { lo: 0, hi: 10, reach: 60 })).toEqual({
      x: 3,
      y: 12,
      axis: 'y',
      kind: 'padding'
    });
    // A page only one bar wide, already holding one.
    const one = { x: 16, y: 12, axis: 'y' as const, kind: 'padding' as const };
    expect(edgeSpot([one], { x: 16, y: 12, axis: 'y', kind: 'margin' }, { lo: 0, hi: 2, reach: 40, size: 40 })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// What the page reports
// ---------------------------------------------------------------------------

describe('layoutOf: the selected box’s layout from the page', () => {
  const report = {
    box: { x: 1, y: 2, width: 300, height: 100 },
    kind: 'grid',
    rowGap: 16,
    columnGap: 24,
    cols: [138, 138],
    rows: [100],
    packedCols: true,
    packedRows: true,
    width: { centered: true, max: 800, unknownMax: false, min: 0, content: true, basis: 960 }
  };

  it('reads a grid’s report', () => {
    expect(layoutOf(report)).toEqual({
      ...report,
      inner: null,
      kind: 'grid',
      column: false,
      wrap: false,
      spread: false,
      items: [],
      size: null
    });
    expect(layoutOf({ ...report, inner: { x: 16, y: 2, width: 285, height: 100 } })?.inner).toEqual({
      x: 16,
      y: 2,
      width: 285,
      height: 100
    });
    expect(layoutOf({ ...report, inner: { x: 16, y: 2, width: -1, height: 100 } })?.inner).toBeNull();
    expect(layoutOf({ ...report, inner: { width: 285, height: 100 } })?.inner).toBeNull();
    expect(layoutOf({ ...report, width: { ...report.width, content: false } })?.width?.content).toBe(false);
    // A max width the page could not give in pixels is unknown, which a known one never is.
    expect(layoutOf({ ...report, width: { ...report.width, max: null, unknownMax: true } })?.width?.unknownMax).toBe(true);
    expect(layoutOf({ ...report, width: { ...report.width, unknownMax: true } })?.width).toMatchObject({ max: 800, unknownMax: false });
    // A min width in pixels, and one the page could not give (or a malformed one) unknown.
    expect(layoutOf({ ...report, width: { ...report.width, min: 192 } })?.width?.min).toBe(192);
    expect(layoutOf({ ...report, width: { ...report.width, min: null } })?.width?.min).toBeNull();
    expect(layoutOf({ ...report, width: { ...report.width, min: -4 } })?.width?.min).toBeNull();
  });

  it('keeps a gap the page could not size as unknown', () => {
    expect(layoutOf({ ...report, rowGap: null })).toMatchObject({ rowGap: null, columnGap: 24 });
  });

  it('drops a malformed track list whole, and a malformed report altogether', () => {
    expect(layoutOf({ ...report, cols: [138, 'x'] })?.cols).toEqual([]);
    expect(layoutOf({ ...report, cols: Array.from({ length: 13 }, () => 10) })?.cols).toEqual([]);
    expect(layoutOf({ ...report, width: { centered: true, max: -1, basis: 960 } })?.width).toBeNull();
    expect(layoutOf({ ...report, kind: 'table' })).toBeNull();
  });

  it('reads what the size handles need, and drops it malformed (#4896)', () => {
    const size = {
      anchor: 'right',
      anchorMax: 'center',
      rise: 'top',
      riseMin: 'middle',
      riseRatio: 'top',
      ratioLeast: 0,
      autoHeight: true,
      minHeight: 120,
      maxHeight: 400,
      unknownMaxHeight: false,
      shapeBy: 'ratio',
      content: true,
      slack: 40,
      padGrow: { left: 0, right: 0.5, both: 0.5 }
    };
    expect(layoutOf({ ...report, size })?.size).toEqual(size);
    // How far it grows from both edges, and how its side padding grows it: none where not known, nothing malformed.
    expect(layoutOf({ ...report, size: { ...size, slack: -1, padGrow: { left: 0.3, right: 'a', both: 2 } } })?.size).toMatchObject({
      slack: null,
      padGrow: { left: null, right: null, both: null }
    });
    expect(layoutOf({ ...report, size: { ...size, slack: undefined, padGrow: undefined } })?.size).toMatchObject({
      slack: null,
      padGrow: { left: null, right: null, both: null }
    });
    expect(layoutOf({ ...report, size: { ...size, anchor: null } })?.size).toMatchObject({ anchor: null });
    expect(layoutOf({ ...report, size: { ...size, anchor: 'center', rise: 'middle' } })?.size).toMatchObject({
      anchor: 'center',
      rise: 'middle'
    });
    expect(layoutOf({ ...report, size: { ...size, rise: null, minHeight: null } })?.size).toMatchObject({ rise: null, minHeight: null });
    expect(layoutOf({ ...report, size: { ...size, autoHeight: 'yes', content: 1 } })?.size).toMatchObject({
      autoHeight: false,
      content: false
    });
    expect(layoutOf({ ...report, size: { ...size, anchor: 'middle' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, rise: 'bottom' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, anchorMax: 'top' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, riseMin: 'left' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, riseRatio: 'left' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, riseRatio: 'middle', ratioLeast: 150 } })?.size).toMatchObject({
      riseRatio: 'middle',
      ratioLeast: 150
    });
    expect(layoutOf({ ...report, size: { ...size, ratioLeast: -1 } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, ratioLeast: undefined } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, riseRatio: null } })?.size).toMatchObject({ riseRatio: null });
    expect(layoutOf({ ...report, size: { ...size, maxHeight: -1 } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, shapeBy: 'height' } })?.size).toBeNull();
    expect(layoutOf({ ...report, size: { ...size, shapeBy: null } })?.size).toMatchObject({ shapeBy: null });
    // A max height the page works out from something else is unknown; one it reports is not.
    expect(layoutOf({ ...report, size: { ...size, maxHeight: null, unknownMaxHeight: true } })?.size).toMatchObject({
      maxHeight: null,
      unknownMaxHeight: true
    });
    expect(layoutOf({ ...report, size: { ...size, unknownMaxHeight: true } })?.size).toMatchObject({
      maxHeight: 400,
      unknownMaxHeight: false
    });
    expect(layoutOf({ ...report, size: { ...size, minHeight: -1 } })?.size).toBeNull();
    // A grid's item, which reports no width, has its height but no side to drag.
    expect(layoutOf({ ...report, width: undefined, size })?.size).toEqual({ ...size, anchor: null, anchorMax: null });
    expect(layoutOf({ ...report, rowGap: Number.NaN })).toBeNull();
    expect(layoutOf({ ...report, rowGap: undefined })).toBeNull();
    expect(layoutOf(null)).toBeNull();
  });

  it('drops a list with holes in it', () => {
    const sparse: unknown[] = new Array(2);
    sparse[0] = 138;
    expect(layoutOf({ ...report, cols: sparse })?.cols).toEqual([]);
    const items: unknown[] = new Array(2);
    items[0] = { x: 0, y: 0, width: 10, height: 10 };
    expect(layoutOf({ ...report, kind: 'flex', items })?.items).toEqual([]);
  });

  it('keeps a stack’s items, and comes with the spacing report (null when the page sends none)', () => {
    const items = [{ x: 0, y: 0, width: 10, height: 10 }];
    expect(layoutOf({ ...report, kind: 'flex', column: true, items })).toMatchObject({ kind: 'flex', column: true, items, cols: [] });
    const sides = { top: 0, right: 0, bottom: 0, left: 0 };
    const base = { padding: sides, border: sides, margin: sides, ctx: 'page:p', node: 'n', items: '' };
    expect(spacingOf(base)?.layout).toBeNull();
    expect(spacingOf({ ...base, layout: report })?.layout?.cols).toEqual([138, 138]);
  });
});

describe('the scales a layout drag snaps to', () => {
  it('measures gaps on the spacing styles and widths on the page-width styles', () => {
    const s = fresh();
    expect(groupTokens(s, 'container').map((t) => t.token)).toEqual(expect.arrayContaining(['container.reading', 'container.content']));
    expect(groupTokens(s, 'container').every((t) => t.cssVar.startsWith('--so-container-'))).toBe(true);
    expect(groupSignature(s, 'container')).not.toBe(groupSignature(s, 'space'));
  });

  it('writes the size being edited', () => {
    const { t } = withSection();
    for (const scope of ['base', 'tablet', 'desktop'] as ResponsiveScope[]) {
      const op = spacingOp(t, scope, 'maxWidth', { token: 'container.reading' });
      expect(validateOperation(op).ok).toBe(true);
      expect(op).toMatchObject({ scope, partId: 'container', property: 'maxWidth' });
    }
  });
});
