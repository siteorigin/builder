// A grid item's column start, column span and row span dragged on the canvas (#4897): which edges a selection gets,
// the track line a drag snaps to, the edits a release saves and what the page shows meanwhile.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ElementRef, OwnerRef, ProjectState, ResponsiveScope, StyleScope } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { spacingOp, spacingTarget } from '../../src/renderer/src/lib/spacing-drag';
import { cellOf, layoutOf, type FrameCell } from '../../src/renderer/src/lib/payload';
import {
  edgeAt,
  planSpan,
  spanArea,
  spanDecls,
  spanMedia,
  spanPlaceOf,
  spanReach,
  spanText,
  spanTravel,
  spanUnchanged,
  spanValue,
  spanWrites,
  trackBoxes,
  type SpanEdge
} from '../../src/renderer/src/lib/span-drag';
import { hitHalves } from '../../src/renderer/src/lib/layout-drag';
import { restorePacks } from './fixtures/packs';
import { registerManaged } from './fixtures/component-contract-designs';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => {} }, ai: { stop: async () => {} }, platform: 'darwin' } });

beforeAll(() => registerManaged('layout.section'));
afterAll(() => restorePacks());

/** A blank site's home page with a Section holding a Grid and one item in it. */
function site() {
  let state: ProjectState = createStarterState('blank', 'Blank', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const apply = (...ops: unknown[]) => {
    const r = applyOperations(state, ops as never);
    state = r.state;
    return r.results;
  };
  const insert = (at: Record<string, unknown>) => apply({ type: 'node.insert', owner, ...at })[0].nodeId as string;
  const section = insert({ parentId: null, componentId: 'layout.section' });
  const grid = insert({ parentId: section, slot: 'content', primitive: 'grid' });
  const item = insert({ parentId: grid, primitive: 'stack' });
  const style = (nodeId: string, property: string, value: unknown, scope: StyleScope = 'base') =>
    apply({ type: 'node.setStyle', owner, nodeId, scope, property, value });
  const ref: ElementRef = { owner, instancePath: [], nodeId: item };
  return {
    get state() {
      return state;
    },
    owner,
    apply,
    style,
    grid,
    item,
    ref,
    target: () => spacingTarget(state, ref)!
  };
}

/** Twelve 60px columns 20px apart from x 100, and two 100px rows 20px apart from y 50: the item covers `col` and `row`. */
function grid12(col: [number, number], row: [number, number] = [1, 1], rtl = false): FrameCell {
  const cols = Array.from({ length: 12 }, (_, i) => [rtl ? 100 + (11 - i) * 80 : 100 + i * 80, 60] as [number, number]);
  return { cols, rows: [[50, 100] as [number, number], [170, 100] as [number, number]], col, row, rtl, rowGap: null, autoRow: null };
}

const plan = (s: ReturnType<typeof site>, cell: FrameCell, edge: SpanEdge, scope: ResponsiveScope = 'base', shown = 'desktop' as const) =>
  planSpan(s.state, s.ref, s.target(), scope, shown, cell, edge);

describe('which edges a grid item gets', () => {
  it('gets a start, an end and a bottom edge in a grid of several columns, at the size being edited', () => {
    const s = site();
    const cell = grid12([1, 4]);
    expect(plan(s, cell, 'end')).toMatchObject({ property: 'columnSpan', writes: ['columnSpan'], place: { first: 1, count: 4 }, most: 12 });
    expect(plan(s, cell, 'start')).toMatchObject({ property: 'columnStart', writes: ['columnStart', 'columnSpan'], most: 4 });
    expect(plan(s, cell, 'bottom')).toMatchObject({ property: 'rowSpan', writes: ['rowSpan'], place: { first: 1, count: 1 }, most: 6 });
    // Only at the size the canvas shows: a tablet edit on a desktop canvas would not show what it saves.
    expect(plan(s, cell, 'end', 'tablet')).toBeNull();
    expect(plan(s, cell, 'end', 'desktop')).not.toBeNull();
  });

  it('gets no side edges in a grid of one column, and none at all for All sizes on a phone, where spans do not apply', () => {
    const s = site();
    const one: FrameCell = { cols: [[0, 300]], rows: [[0, 100]], col: [1, 1], row: [1, 1], rtl: false, rowGap: 0, autoRow: null };
    expect(plan(s, one, 'end', 'phone', 'phone' as never)).toBeNull();
    expect(plan(s, one, 'start', 'phone', 'phone' as never)).toBeNull();
    expect(plan(s, one, 'bottom', 'phone', 'phone' as never)).not.toBeNull();
    for (const edge of ['start', 'end', 'bottom'] as const) expect(plan(s, grid12([1, 2]), edge, 'base', 'phone' as never)).toBeNull();
    // Nor where the page could not place the grid's tracks.
    expect(planSpan(s.state, s.ref, s.target(), 'base', 'desktop', undefined, 'end')).toBeNull();
  });

  it('gets none on an axis a value set elsewhere keeps where it is', () => {
    const s = site();
    const cell = grid12([2, 3]);
    // A span of the size shown beats one for All sizes there; a start of the size shown leaves the end edge alone.
    s.style(s.item, 'columnStart', '2', 'desktop');
    expect(plan(s, cell, 'start')).toBeNull();
    expect(plan(s, cell, 'end')).not.toBeNull();
    expect(plan(s, cell, 'start', 'desktop')).not.toBeNull();
    s.style(s.item, 'columnSpan', '3', 'desktop');
    expect(plan(s, cell, 'end')).toBeNull();
    expect(plan(s, cell, 'bottom')).not.toBeNull();
    // Custom CSS setting the item's rows wins over the named style.
    s.style(s.item, 'customCss', 'grid-row: span 2');
    expect(plan(s, cell, 'bottom')).toBeNull();
  });

  it('gets none while a grid area places it, at the size shown or at a container width, which wins where it holds', () => {
    const s = site();
    s.style(s.item, 'gridArea', 'main', 'cq-wide');
    for (const edge of ['start', 'end', 'bottom'] as const) expect(plan(s, grid12([1, 2]), edge)).toBeNull();
    s.style(s.item, 'gridArea', null, 'cq-wide');
    expect(plan(s, grid12([1, 2]), 'end')).not.toBeNull();
    s.style(s.item, 'gridArea', 'main');
    for (const edge of ['start', 'end', 'bottom'] as const) expect(plan(s, grid12([1, 2]), edge)).toBeNull();
  });

  it('gets no column edges while a container width sets its start, which the saved span keeps and a preview cannot see', () => {
    const s = site();
    s.style(s.item, 'columnStart', '3', 'cq-wide');
    expect(plan(s, grid12([1, 2]), 'end')).toBeNull();
    expect(plan(s, grid12([1, 2]), 'start')).toBeNull();
    expect(plan(s, grid12([1, 2]), 'bottom')).not.toBeNull();
  });

  it('gets no column edges where it is not on the line its start sets', () => {
    const s = site();
    s.style(s.item, 'columnStart', '4', 'desktop');
    // An end line in Custom CSS before its start reverses them: it covers columns 2 and 3.
    expect(plan(s, grid12([2, 2]), 'end')).toBeNull();
    expect(plan(s, grid12([4, 2]), 'end')).toMatchObject({ anchored: true, place: { first: 4, count: 2 } });
  });

  it('gets its edges in a grid that matches a site of more than 12 columns, a span stopping at 12 (#4902)', () => {
    const s = site();
    const cols = Array.from({ length: 16 }, (_, i) => [100 + i * 50, 40] as [number, number]);
    const cell = (col: [number, number]): FrameCell => ({ ...grid12(col), cols });
    expect(plan(s, cell([3, 2]), 'end')).toMatchObject({ place: { first: 3, count: 2 }, most: 12 });
    expect(plan(s, cell([10, 2]), 'end')).toMatchObject({ most: 7 });
    // Past the lines a start can name, there is no edge to drag.
    expect(plan(s, cell([12, 2]), 'end')).toBeNull();
  });

  it('gets its edges where a grid that matches the site’s holds its start to the last column (#4902)', () => {
    const s = site();
    s.style(s.item, 'columnStart', '10', 'desktop');
    const eight = (col: [number, number]): FrameCell => ({ ...grid12(col), cols: grid12(col).cols.slice(0, 8) });
    expect(plan(s, eight([8, 1]), 'end')).toMatchObject({ anchored: true, place: { first: 8, count: 1 } });
    // Short of the last column, it is not the start held there.
    expect(plan(s, eight([7, 1]), 'end')).toBeNull();
  });

  it('gets none at a size other than the one shown, whichever size that is', () => {
    const s = site();
    expect(plan(s, grid12([1, 2]), 'end', 'tablet', 'phone' as never)).toBeNull();
    expect(plan(s, grid12([1, 2]), 'end', 'phone', 'tablet' as never)).toBeNull();
    expect(plan(s, grid12([1, 2]), 'end', 'tablet', 'tablet' as never)).not.toBeNull();
  });

  it('gets no side edges in a grid of one column at any size', () => {
    const s = site();
    const one: FrameCell = { cols: [[0, 300]], rows: [[0, 100]], col: [1, 1], row: [1, 1], rtl: false, rowGap: 0, autoRow: null };
    expect(plan(s, one, 'end', 'base', 'desktop')).toBeNull();
    expect(plan(s, one, 'start', 'base', 'desktop')).toBeNull();
  });

  it('pins the start a Full width item shows when its end edge gives it a span', () => {
    const s = site();
    s.style(s.item, 'columnSpan', 'full');
    const p = plan(s, grid12([1, 12]), 'end')!;
    expect(p.writes).toEqual(['columnStart', 'columnSpan']);
    expect(spanWrites(p, { first: 1, count: 6 })).toEqual([
      { property: 'columnStart', value: '1' },
      { property: 'columnSpan', value: '6' }
    ]);
    expect(spanDecls(p, { first: 1, count: 6 })).toEqual([
      ['grid-column-start', '1'],
      ['grid-column-end', 'span 6']
    ]);
  });
});

describe('where a drag snaps', () => {
  it('takes the end edge from 4 columns to 6 at the line nearest the pointer, and saves Column span 6', () => {
    const s = site();
    const p = plan(s, grid12([1, 4]), 'end')!;
    // Column 4 ends at x 400, column 6 at 560: 150 frame pixels right is nearest the end of column 6.
    expect(edgeAt(p, p.place, false)).toBe(400);
    const place = spanReach(p, 150, false);
    expect(place).toEqual({ first: 1, count: 6 });
    // Placed by the grid, it may move as it grows: the readout says how many columns, and the preview starts it as the
    // saved span will (auto), so the page shows where it lands.
    expect(p.anchored).toBe(false);
    expect(spanText(p, place)).toBe('6 columns');
    expect(spanWrites(p, place)).toEqual([{ property: 'columnSpan', value: '6' }]);
    expect(spanDecls(p, place)).toEqual([
      ['grid-column-start', 'auto'],
      ['grid-column-end', 'span 6']
    ]);
    // Never past the grid's last column, nor below one.
    expect(spanReach(p, 5000, false)).toEqual({ first: 1, count: 12 });
    expect(spanReach(p, -5000, false)).toEqual({ first: 1, count: 1 });
    // A small move stays where it was, and saves nothing.
    expect(spanReach(p, 20, false)).toEqual(p.place);
    expect(spanUnchanged(p, spanReach(p, 20, false))).toBe(true);
  });

  it('names the columns of an item whose start is set, and previews that start beside the span', () => {
    const s = site();
    s.style(s.item, 'columnStart', '3');
    const p = plan(s, grid12([3, 2]), 'end')!;
    expect(p).toMatchObject({ anchored: true, writes: ['columnSpan'] });
    expect(spanText(p, { first: 3, count: 4 })).toBe('Columns 3–6 (4 columns)');
    expect(spanDecls(p, { first: 3, count: 4 })).toEqual([
      ['grid-column-start', '3'],
      ['grid-column-end', 'span 4']
    ]);
  });

  it('moves the start edge with its end column kept where it is', () => {
    const s = site();
    const p = plan(s, grid12([2, 4]), 'start')!;
    // Covering columns 2 to 5: the start edge at x 180, dragged right to column 4's start (340).
    expect(edgeAt(p, p.place, false)).toBe(180);
    const place = spanReach(p, 150, false);
    expect(place).toEqual({ first: 4, count: 2 });
    expect(spanWrites(p, place)).toEqual([
      { property: 'columnStart', value: '4' },
      { property: 'columnSpan', value: '2' }
    ]);
    expect(spanText(p, place)).toBe('Columns 4–5 (2 columns)');
    // Out past the first column it starts on line 1, still ending at column 5.
    expect(spanReach(p, -5000, false)).toEqual({ first: 1, count: 5 });
    expect(spanReach(p, 5000, false)).toEqual({ first: 5, count: 1 });
    expect(spanText(p, { first: 5, count: 1 })).toBe('Column 5 (1 column)');
  });

  it('mirrors the edges on a right-to-left grid, whose columns start on the right', () => {
    const s = site();
    const cell = grid12([1, 4], [1, 1], true);
    const end = plan(s, cell, 'end')!;
    // Column 4 is the fourth from the right: its left edge, at x 740, is where the item ends.
    expect(edgeAt(end, end.place, true)).toBe(740);
    expect(spanReach(end, -160, true)).toEqual({ first: 1, count: 6 });
    expect(spanTravel(end, 6, true)).toBe(-160);
    const start = plan(s, cell, 'start')!;
    expect(edgeAt(start, start.place, true)).toBe(1040);
  });

  it('takes the bottom edge down the grid’s rows, and past its last at that row’s height, up to the most rows a span takes', () => {
    const s = site();
    const p = plan(s, grid12([1, 4]), 'bottom')!;
    expect(edgeAt(p, p.place, false)).toBe(150);
    const two = spanReach(p, 120, false);
    expect(two).toEqual({ first: 1, count: 2 });
    // A row span writes no start, so the grid places its rows: the readout says how many.
    expect(spanText(p, two)).toBe('2 rows');
    expect(spanWrites(p, two)).toEqual([{ property: 'rowSpan', value: '2' }]);
    expect(spanDecls(p, two)).toEqual([
      ['grid-row-start', 'span 2'],
      ['grid-row-end', 'span 2']
    ]);
    // A third row, which the span adds, as tall as the last and a gap below it.
    expect(spanReach(p, 240, false)).toEqual({ first: 1, count: 3 });
    expect(spanReach(p, 5000, false)).toEqual({ first: 1, count: 6 });
  });

  it('places the rows a span adds as the grid sizes them, with its own row gap', () => {
    const s = site();
    // One 100px row, added rows of 20px, 30px apart: the second row ends at 200, the third at 250.
    const cell: FrameCell = { ...grid12([1, 4]), rows: [[50, 100]], rowGap: 30, autoRow: 20 };
    const p = plan(s, cell, 'bottom')!;
    expect(edgeAt(p, { first: 1, count: 2 }, false)).toBe(200);
    expect(edgeAt(p, { first: 1, count: 3 }, false)).toBe(250);
    expect(spanReach(p, 100, false)).toEqual({ first: 1, count: 3 });
    expect(spanArea(cell, p, { first: 1, count: 2 })).toMatchObject({ y: 50, height: 150 });
    // With neither given, as tall as the last row and as far apart as the rows before it.
    const guessed = plan(
      s,
      {
        ...cell,
        rows: [
          [50, 100],
          [170, 100]
        ],
        rowGap: null,
        autoRow: null
      },
      'bottom'
    )!;
    expect(edgeAt(guessed, { first: 1, count: 3 }, false)).toBe(390);
  });

  it('gives added rows the page makes no height a stop each, and never shrinks a span over rows whose edges meet', () => {
    const s = site();
    const flat = plan(s, { ...grid12([1, 4]), rows: [[50, 80]], rowGap: 0, autoRow: 0 }, 'bottom')!;
    const stops = [1, 2, 3, 4].map((count) => edgeAt(flat, { first: 1, count }, false));
    expect(new Set(stops).size).toBe(4);
    expect(spanReach(flat, spanTravel(flat, 3, false), false)).toEqual({ first: 1, count: 3 });
    // Its second row has no height and no gap above it: both end at 130 on the page, yet each is a stop, either way.
    const met = plan(
      s,
      {
        ...grid12([1, 4], [1, 2]),
        rows: [
          [50, 80],
          [130, 0]
        ],
        rowGap: 0,
        autoRow: null
      },
      'bottom'
    )!;
    expect(edgeAt(met, { first: 1, count: 1 }, false)).toBe(130);
    expect(edgeAt(met, { first: 1, count: 2 }, false)).toBeGreaterThan(130);
    expect(spanReach(met, 0, false)).toEqual({ first: 1, count: 2 });
    expect(spanReach(met, spanTravel(met, 1, false), false)).toEqual({ first: 1, count: 1 });
    expect(spanReach(met, spanTravel(met, 3, false), false)).toEqual({ first: 1, count: 3 });
    // Short rows that have a height keep their own edges.
    const short = plan(
      s,
      {
        ...grid12([1, 4]),
        rows: [
          [0, 40],
          [44, 4],
          [52, 4]
        ],
        rowGap: 4,
        autoRow: null
      },
      'bottom'
    )!;
    expect([1, 2, 3].map((count) => edgeAt(short, { first: 1, count }, false))).toEqual([40, 48, 56]);
  });

  it('steps from the keyboard to exactly the travel a count needs, at any zoom', () => {
    const s = site();
    const p = plan(s, grid12([3, 2]), 'end')!;
    for (const n of [1, 2, 5, 10]) expect(spanReach(p, spanTravel(p, n, false), false).count).toBe(n);
    // A count out of range is taken as the nearest one in it.
    expect(spanReach(p, spanTravel(p, 0, false), false).count).toBe(1);
    expect(spanReach(p, spanTravel(p, 99, false), false).count).toBe(10);
  });
});

describe('what a drag saves and shows', () => {
  it('saves its writes as edits the pipeline takes, in one batch', () => {
    const s = site();
    const p = plan(s, grid12([2, 4]), 'start')!;
    const ops = spanWrites(p, { first: 3, count: 3 }).map((w) => spacingOp(s.target(), 'desktop', w.property, w.value));
    for (const op of ops) expect(validateOperation(op).ok).toBe(true);
    const r = applyOperations(s.state, ops);
    const node = r.state.pages[s.owner.id].nodes[s.item];
    expect(node.kind === 'element' && node.styles?.desktop).toMatchObject({ columnStart: '3', columnSpan: '3' });
  });

  it('carries a place as its value, and reads nothing else as one', () => {
    expect(spanPlaceOf(spanValue({ first: 3, count: 4 }))).toEqual({ first: 3, count: 4 });
    for (const v of ['3', '3 x', '3 4 extra', '', { token: 'space.lg' }]) expect(spanPlaceOf(v as never)).toBeNull();
  });

  it('previews for All sizes from tablet up, where a span of more than one track applies', () => {
    expect(spanMedia('base')).toBe('(min-width: 768px)');
    expect(spanMedia('desktop')).toBe('(min-width: 1024px)');
    expect(spanMedia('tablet')).toBe('(min-width: 768px) and (max-width: 1023.98px)');
  });

  it('marks the grid’s tracks along the edge’s axis, and the area a place covers', () => {
    const s = site();
    const cell = grid12([2, 2], [1, 1]);
    expect(trackBoxes(cell, false)[0]).toEqual({ x: 100, y: 50, width: 60, height: 220 });
    expect(trackBoxes(cell, true)[1]).toEqual({ x: 100, y: 170, width: 940, height: 100 });
    const p = plan(s, cell, 'end')!;
    expect(spanArea(cell, p, { first: 2, count: 3 })).toEqual({ x: 180, y: 50, width: 220, height: 100 });
    const b = plan(s, cell, 'bottom')!;
    expect(spanArea(cell, b, { first: 1, count: 2 })).toEqual({ x: 180, y: 50, width: 140, height: 220 });
  });

  it('draws its edges as grips, a full-size target each way', () => {
    expect(hitHalves({ kind: 'span', axis: 'x' })).toEqual({ hx: 12, hy: 12 });
  });
});

describe('the grid around an item, as the frame reports it', () => {
  const report = {
    cols: [
      [0, 100],
      [120, 100]
    ],
    rows: [[0, 40]],
    col: [2, 1],
    row: [1, 1],
    rtl: false,
    rowGap: 10,
    autoRow: null
  };

  it('is read whole, and kept on the layout it came with', () => {
    expect(cellOf(report)).toEqual(report);
    const layout = layoutOf({ box: { x: 0, y: 0, width: 10, height: 10 }, kind: 'block', rowGap: 0, columnGap: 0, cell: report });
    expect(layout?.cell).toEqual(report);
    // No cell reported, none kept: the layout has no such key.
    expect(layoutOf({ box: { x: 0, y: 0, width: 10, height: 10 }, kind: 'block', rowGap: 0, columnGap: 0 })).not.toHaveProperty('cell');
  });

  it('is dropped whole when malformed, so no line number shifts', () => {
    expect(cellOf({ ...report, col: [2, 2] })).toBeNull();
    expect(cellOf({ ...report, col: [0, 1] })).toBeNull();
    expect(cellOf({ ...report, row: [1.5, 1] })).toBeNull();
    expect(cellOf({ ...report, cols: [[0, 100], [120]] })).toBeNull();
    // As many columns as a site's grid can have, which a grid that matches it lays out (#4902), and no more.
    expect(cellOf({ ...report, cols: Array.from({ length: 24 }, (_, i) => [i * 10, 5]) })).not.toBeNull();
    expect(cellOf({ ...report, cols: Array.from({ length: 25 }, (_, i) => [i * 10, 5]) })).toBeNull();
    expect(cellOf({ ...report, rows: [] })).toBeNull();
    expect(cellOf({ ...report, col: [1, 0] })).toBeNull();
    expect(
      cellOf({
        ...report,
        cols: [
          [0, -5],
          [120, 100]
        ]
      })
    ).toBeNull();
    // Only true is right to left, and a gap or row size that is no size is none.
    expect(cellOf({ ...report, rtl: 'false', rowGap: -1, autoRow: 'x' })).toMatchObject({ rtl: false, rowGap: null, autoRow: null });
    expect(cellOf(null)).toBeNull();
  });
});
