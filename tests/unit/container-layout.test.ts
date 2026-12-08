/**
 * Quick restructuring of a container (#4898): switching it between a Stack, a Row and a Grid with what it holds kept,
 * and adding, removing and swapping a grid's columns, each planned as one batch of operations (one change, one Undo).
 */
import { describe, expect, it } from 'vitest';
import type { ElementNode, OwnerRef, PageDoc, ProjectState, StyleValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { insertAt, insertOps } from '@shared/insert-at';
import type { InsertSpec } from '@shared/insert-search';
import { layoutActionOps, layoutOffers, type LayoutAction } from '@shared/container-layout';

const home = (s: ProjectState): PageDoc => s.pages[s.site.homePageId];

/** A blank page with `spec` inserted at its top level as `n_box`. */
function withInserted(spec: InsertSpec) {
  const blank = createStarterState('blank', 'Plain', false);
  const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
  const ops = insertOps(insertAt(blank, owner, 'element', null)!, spec, 'element', 'n_box');
  return { state: applyOperations(blank, ops).state, owner };
}

const box = (s: ProjectState) => home(s).nodes.n_box as ElementNode;
const kids = (s: ProjectState) => box(s).children.map((id) => home(s).nodes[id] as ElementNode);
const spans = (s: ProjectState, size: 'tablet' | 'desktop' = 'desktop') => kids(s).map((k) => k.styles?.[size]?.columnSpan);

/** `action` planned and applied as one batch; fails the test when it is refused. */
function act(s: ProjectState, owner: OwnerRef, action: LayoutAction, nodeId = 'n_box') {
  const ops = layoutActionOps(s, owner, nodeId, action);
  if (typeof ops === 'string') throw new Error(ops);
  const next = applyOperations(s, ops).state;
  expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
  return { s: next, ops };
}

/** A node's styles set directly, as an author's edits would. */
function styled(s: ProjectState, owner: OwnerRef, nodeId: string, styles: Array<[string, string, StyleValue | null]>) {
  return applyOperations(
    s,
    styles.map(
      ([scope, property, value]): EditOperation => ({ type: 'node.setStyle', owner, nodeId, scope, property, value }) as EditOperation
    )
  ).state;
}

describe('a 12-column split restructured in one click (#4898)', () => {
  it('offers the switch to a Stack or Row, and adding, swapping and (once a column is empty) removing columns', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const offers = layoutOffers(state, owner, 'n_box')!;
    expect(offers.current).toBe('grid');
    expect(offers.switchTo).toEqual(['stack', 'row']);
    // Both columns are empty: Remove takes the last one away.
    expect(offers.columns).toEqual({ add: true, remove: box(state).children[1], swap: 2 });
  });

  it('swaps the two columns, each keeping its span, so 5 / 7 becomes 7 / 5 in document order too', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const before = box(state).children;
    const { s, ops } = act(state, owner, { kind: 'swapColumns' });
    expect(ops).toEqual([{ type: 'node.move', owner, nodeId: before[1], parentId: 'n_box', index: 0 }]);
    expect(box(s).children).toEqual([before[1], before[0]]);
    expect(spans(s)).toEqual(['7', '5']);
    expect(spans(s, 'tablet')).toEqual(['7', '5']);
  });

  it('adds a column by splitting the widest one, so the row stays twelve tracks: 5 / 7 becomes 5 / 4 / 3', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const { s } = act(state, owner, { kind: 'addColumn' });
    expect(kids(s).map((k) => k.name)).toEqual(['Column 1', 'Column 2', 'Column 3']);
    expect(spans(s)).toEqual(['5', '4', '3']);
    expect(spans(s, 'tablet')).toEqual(['5', '4', '3']);
    expect(box(s).styles).toMatchObject({ tablet: { columns: 12 }, desktop: { columns: 12 } });
    // The new column's span is how it starts, not a change of the author's.
    expect(kids(s)[2].startStyles).toEqual(kids(s)[2].styles);
  });

  it('removes an empty column, giving its tracks to the column before it', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const three = act(state, owner, { kind: 'addColumn' }).s;
    const middle = box(three).children[1];
    const { s } = act(three, owner, { kind: 'removeColumn', childId: middle });
    expect(box(s).children).not.toContain(middle);
    expect(spans(s)).toEqual(['9', '3']);
    expect(spans(s, 'tablet')).toEqual(['9', '3']);
  });

  it('removing the first column gives its tracks to the one after it', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-7-5' });
    const { s } = act(state, owner, { kind: 'removeColumn', childId: box(state).children[0] });
    expect(spans(s)).toEqual(['12']);
    // One column left: nothing to remove or swap.
    expect(layoutOffers(s, owner, 'n_box')!.columns).toEqual({ add: true, remove: null, swap: 0 });
  });

  it('keeps a column that holds something: it is never offered, and a menu opened before it was filled takes nothing away', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const [first, second] = box(state).children;
    const filled = applyOperations(state, [{ type: 'node.insert', owner, parentId: second, primitive: 'heading' }]).state;
    expect(layoutOffers(filled, owner, 'n_box')!.columns!.remove).toBe(first);
    expect(layoutActionOps(filled, owner, 'n_box', { kind: 'removeColumn', childId: second })).toMatch(/isn’t empty/);
  });

  it('adds no column when none is wide enough to share its tracks', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'grid-12' });
    let s = state;
    // 12 → 6 / 6 → 6 / 3 / 3 → 3 / 3 / 3 / 3 ... until every column spans one track.
    for (let i = 0; i < 11; i++) s = act(s, owner, { kind: 'addColumn' }).s;
    expect(spans(s)).toEqual(Array.from({ length: 12 }, () => '1'));
    expect(layoutOffers(s, owner, 'n_box')!.columns!.add).toBe(false);
    expect(layoutActionOps(s, owner, 'n_box', { kind: 'addColumn' })).toMatch(/wide enough/);
  });

  it('reverses more than two columns in one change', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'sidebar-4-8' });
    const three = act(state, owner, { kind: 'addColumn' }).s;
    const before = box(three).children;
    expect(layoutOffers(three, owner, 'n_box')!.columns!.swap).toBe(3);
    const { s } = act(three, owner, { kind: 'swapColumns' });
    expect(box(s).children).toEqual([...before].reverse());
  });
});

describe('an even grid restructured in one click', () => {
  it('adds a column with one more track at every size that shows them side by side', () => {
    const { state, owner } = withInserted({ primitive: 'grid', columns: 2 });
    expect(box(state).styles).toMatchObject({ base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } });
    const { s } = act(state, owner, { kind: 'addColumn' });
    expect(kids(s).map((k) => k.name)).toEqual(['Column 1', 'Column 2', 'Column 3']);
    expect(box(s).styles).toMatchObject({ base: { columns: 1 }, tablet: { columns: 3 }, desktop: { columns: 3 } });
  });

  it('removes an empty column with one track fewer, and keeps a phone’s one column', () => {
    const { state, owner } = withInserted({ primitive: 'grid', columns: 3 });
    const last = box(state).children[2];
    const { s } = act(state, owner, { kind: 'removeColumn', childId: last });
    expect(box(s).children).toHaveLength(2);
    expect(box(s).styles).toMatchObject({ base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } });
  });

  it('offers no column change for a grid whose items wrap onto several rows, nor for one placed by line', () => {
    const { state, owner } = withInserted({ primitive: 'grid', columns: 3 });
    const narrow = styled(state, owner, 'n_box', [['desktop', 'columns', 2]]);
    expect(layoutOffers(narrow, owner, 'n_box')!.columns!.add).toBe(false);
    const placed = styled(state, owner, box(state).children[0], [['desktop', 'columnStart', '2']]);
    expect(layoutOffers(placed, owner, 'n_box')!.columns).toBeNull();
    expect(layoutActionOps(placed, owner, 'n_box', { kind: 'addColumn' })).toMatch(/aren’t laid out as columns/);
    // The switch is still offered.
    expect(layoutOffers(placed, owner, 'n_box')!.switchTo).toEqual(['stack', 'row']);
  });

  it('offers no column change where spans leave a row part-filled at desktop', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const short = styled(state, owner, box(state).children[1], [['desktop', 'columnSpan', '6']]);
    expect(layoutOffers(short, owner, 'n_box')!.columns).toBeNull();
  });
});

describe('a grid sized by its column sizes', () => {
  it('adds, removes and swaps a column together with its track', () => {
    const { state, owner } = withInserted({ primitive: 'grid', columns: 2 });
    const sized = styled(state, owner, 'n_box', [['base', 'gridTemplate', '2fr 1fr']]);
    const [a, b] = box(sized).children;
    const swapped = act(sized, owner, { kind: 'swapColumns' }).s;
    expect(box(swapped).children).toEqual([b, a]);
    expect(box(swapped).styles?.base?.gridTemplate).toBe('1fr 2fr');
    const added = act(sized, owner, { kind: 'addColumn' }).s;
    expect(box(added).styles?.base?.gridTemplate).toBe('2fr 1fr 1fr');
    const removed = act(sized, owner, { kind: 'removeColumn', childId: a }).s;
    expect(box(removed).children).toEqual([b]);
    expect(box(removed).styles?.base?.gridTemplate).toBe('1fr');
  });

  it('offers no column change for as many columns as fit', () => {
    const { state, owner } = withInserted({ primitive: 'grid', columns: 2 });
    const fit = styled(state, owner, 'n_box', [['base', 'gridTemplate', 'auto-fit-md']]);
    expect(layoutOffers(fit, owner, 'n_box')!.columns).toBeNull();
  });
});

describe('switching a container between a Stack, a Row and a Grid, keeping what it holds', () => {
  it('a split becomes a Row: the grid’s tracks go, it wraps, and its columns are untouched; back to a Grid it is twelve tracks again', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const before = box(state).children;
    const { s: row } = act(state, owner, { kind: 'switch', to: 'row' });
    expect(box(row).children).toEqual(before);
    expect(box(row).styles).toEqual({ base: { layout: 'row', gap: { token: 'space.lg' }, wrap: true } });
    expect(kids(row).map((k) => k.styles?.desktop?.columnSpan)).toEqual(['5', '7']);
    expect(layoutOffers(row, owner, 'n_box')).toMatchObject({ current: 'row', switchTo: ['stack', 'grid'], columns: null });
    const { s: grid } = act(row, owner, { kind: 'switch', to: 'grid' });
    expect(box(grid).styles).toEqual({
      base: { layout: 'grid', gap: { token: 'space.lg' }, columns: 1 },
      tablet: { columns: 12 },
      desktop: { columns: 12 }
    });
    expect(layoutOffers(grid, owner, 'n_box')!.columns).toEqual({ add: true, remove: before[1], swap: 2 });
  });

  it('a Stack becomes a Grid with a column for each item, up to two on tablets and three on desktops', () => {
    const { state, owner } = withInserted({ primitive: 'stack' });
    const filled = applyOperations(
      state,
      [1, 2, 3, 4].map((): EditOperation => ({ type: 'node.insert', owner, parentId: 'n_box', primitive: 'paragraph' }))
    ).state;
    const { s } = act(filled, owner, { kind: 'switch', to: 'grid' });
    expect(box(s).children).toEqual(box(filled).children);
    expect(box(s).styles).toEqual({
      base: { layout: 'grid', gap: { token: 'space.md' }, columns: 1 },
      tablet: { columns: 2 },
      desktop: { columns: 3 }
    });
  });

  it('a Row becomes a Stack for every size: a layout set for one size goes, and so does its wrapping', () => {
    const { state, owner } = withInserted({ primitive: 'row' });
    const phoneStack = styled(state, owner, 'n_box', [['phone', 'layout', 'stack']]);
    const { s } = act(phoneStack, owner, { kind: 'switch', to: 'stack' });
    expect(box(s).styles).toEqual({ base: { layout: 'stack', gap: { token: 'space.md' }, align: 'center' } });
    expect(layoutActionOps(s, owner, 'n_box', { kind: 'switch', to: 'stack' })).toMatch(/already a Stack/);
  });

  it('is not offered for what is not a plain container', () => {
    const { state, owner } = withInserted({ primitive: 'heading' });
    expect(layoutOffers(state, owner, 'n_box')).toBeNull();
    expect(layoutActionOps(state, owner, 'n_box', { kind: 'switch', to: 'row' })).toMatch(/Only a Stack/);
  });
});
