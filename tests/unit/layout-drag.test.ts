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
  spacingOp,
  spacingTarget,
  type SpaceStop,
  type SpacingTarget
} from '../../src/renderer/src/lib/spacing-drag';
import {
  RATIO_STOPS,
  WIDE_MEDIA,
  columnBoxes,
  edgeSpot,
  freeSpot,
  gapDecls,
  gutters,
  hitHalves,
  planGap,
  planSplit,
  planWidth,
  sameSplit,
  shownShares,
  splitDecls,
  splitDragValue,
  splitMedia,
  widthDecls,
  widthDragValue,
  widthReach,
  type BoxEdges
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
    layout({ box: { x: 100, y: 0, width: 800, height: 400 }, width: { centered: true, max: 800, content: false, basis: 1000, ...over } });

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
        layout({ box: { x: 0, y: 0, width: 1000, height: 1 }, width: { centered: true, max: 1200, content: false, basis: 1000 } }),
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
// A span edge is a grip, square like a divider; a selection's Add button stands over the handles with a 32px target.
type Kind = 'padding' | 'margin' | 'gap' | 'split' | 'width' | 'span' | 'add';
const target = (s: { x: number; y: number; axis: 'x' | 'y'; kind: Kind }) => {
  const bar = s.kind === 'padding' || s.kind === 'margin' || s.kind === 'gap';
  const w = s.kind === 'add' || (bar && s.axis === 'y') ? 32 : 24;
  const h = s.kind === 'add' || (bar && s.axis === 'x') ? 32 : 24;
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
    width: { centered: true, max: 800, content: true, basis: 960 }
  };

  it('reads a grid’s report', () => {
    expect(layoutOf(report)).toEqual({ ...report, inner: null, kind: 'grid', column: false, wrap: false, spread: false, items: [] });
    expect(layoutOf({ ...report, inner: { x: 16, y: 2, width: 285, height: 100 } })?.inner).toEqual({
      x: 16,
      y: 2,
      width: 285,
      height: 100
    });
    expect(layoutOf({ ...report, inner: { x: 16, y: 2, width: -1, height: 100 } })?.inner).toBeNull();
    expect(layoutOf({ ...report, inner: { width: 285, height: 100 } })?.inner).toBeNull();
    expect(layoutOf({ ...report, width: { ...report.width, content: false } })?.width?.content).toBe(false);
  });

  it('keeps a gap the page could not size as unknown', () => {
    expect(layoutOf({ ...report, rowGap: null })).toMatchObject({ rowGap: null, columnGap: 24 });
  });

  it('drops a malformed track list whole, and a malformed report altogether', () => {
    expect(layoutOf({ ...report, cols: [138, 'x'] })?.cols).toEqual([]);
    expect(layoutOf({ ...report, cols: Array.from({ length: 13 }, () => 10) })?.cols).toEqual([]);
    expect(layoutOf({ ...report, width: { centered: true, max: -1, basis: 960 } })?.width).toBeNull();
    expect(layoutOf({ ...report, kind: 'table' })).toBeNull();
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
