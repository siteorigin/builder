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
import { columnSizesOps, layoutActionOps, layoutOffers, type LayoutAction } from '@shared/container-layout';
import { generateSiteCss } from '@generator/index';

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
    const [first, second] = box(state).children;
    expect(offers.columns).toEqual({ add: true, remove: second, swaps: [[first, second]] });
  });

  it('swaps the two columns, each keeping its span, so 5 / 7 becomes 7 / 5 in document order too', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const before = box(state).children;
    const { s, ops } = act(state, owner, { kind: 'swapColumns', leftId: before[0], rightId: before[1] });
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
    expect(layoutOffers(s, owner, 'n_box')!.columns).toEqual({ add: true, remove: null, swaps: [] });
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
    expect(layoutActionOps(s, owner, 'n_box', { kind: 'addColumn' })).toMatch(/no room/);
  });

  it('swaps two neighbours of three, leaving the third where it is, and a swap planned for columns since moved does nothing', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'sidebar-4-8' });
    const three = act(state, owner, { kind: 'addColumn' }).s;
    const [a, b, c] = box(three).children;
    expect(spans(three)).toEqual(['4', '4', '4']);
    expect(layoutOffers(three, owner, 'n_box')!.columns!.swaps).toEqual([
      [a, b],
      [b, c]
    ]);
    const { s } = act(three, owner, { kind: 'swapColumns', leftId: b, rightId: c });
    expect(box(s).children).toEqual([a, c, b]);
    // `c` is last now: nothing after it to swap with.
    expect(layoutActionOps(s, owner, 'n_box', { kind: 'swapColumns', leftId: b, rightId: c })).toMatch(/no longer side by side/);
    // A swap offered for `a` and `b`, chosen once `c` came between them, moves nothing.
    expect(layoutActionOps(s, owner, 'n_box', { kind: 'swapColumns', leftId: a, rightId: b })).toMatch(/no longer side by side/);
  });

  it('keeps the sizes consistent: tablets showing the columns one to a track get a track more, desktops a share of the spans', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const [a, b] = box(state).children;
    let s = styled(state, owner, 'n_box', [['tablet', 'columns', 2]]);
    s = styled(s, owner, a, [['tablet', 'columnSpan', null]]);
    s = styled(s, owner, b, [['tablet', 'columnSpan', null]]);
    const added = act(s, owner, { kind: 'addColumn' }).s;
    expect(spans(added)).toEqual(['5', '4', '3']);
    expect(spans(added, 'tablet')).toEqual([undefined, undefined, undefined]);
    expect(box(added).styles).toMatchObject({ base: { columns: 1 }, tablet: { columns: 3 }, desktop: { columns: 12 } });
    const removed = act(added, owner, { kind: 'removeColumn', childId: box(added).children[2] }).s;
    expect(spans(removed)).toEqual(['5', '7']);
    expect(box(removed).styles).toMatchObject({ base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 12 } });
  });

  it('gives a removed column’s tracks at each wide size, never summing spans for all sizes that no size shows', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const [a, b] = box(state).children;
    let s = styled(state, owner, a, [['base', 'columnSpan', '8']]);
    s = styled(s, owner, b, [['base', 'columnSpan', '8']]);
    const { s: removed, ops } = act(s, owner, { kind: 'removeColumn', childId: b });
    expect(ops.filter((op) => op.type === 'node.setStyle').map((op) => op.type === 'node.setStyle' && [op.scope, op.value])).toEqual([
      ['tablet', '12'],
      ['desktop', '12']
    ]);
    expect(kids(removed)[0].styles?.base?.columnSpan).toBe('8');
  });

  it('offers no column change where an item has an order of its own, which a swap could not follow', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const ordered = styled(state, owner, box(state).children[1], [['desktop', 'order', -1]]);
    expect(layoutOffers(ordered, owner, 'n_box')!.columns).toBeNull();
  });

  it('adds a column to any block container, a nav among them', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const nav = applyOperations(state, [{ type: 'node.setContent', owner, nodeId: 'n_box', field: 'tag', value: 'nav' }]).state;
    expect(layoutOffers(nav, owner, 'n_box')!.columns!.add).toBe(true);
  });

  it('changes no columns in a figure, whose caption keeps its place, and adds none beside a list’s terms', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const figure = applyOperations(state, [{ type: 'node.setContent', owner, nodeId: 'n_box', field: 'tag', value: 'figure' }]).state;
    expect(layoutOffers(figure, owner, 'n_box')!.columns).toBeNull();
    // A group of a term and its description, as a `div` inside a description list holds them.
    const items = structuredClone(state);
    const [a, b] = box(items).children;
    const nodes = items.pages[owner.id].nodes as Record<string, { tag?: string }>;
    [nodes[a].tag, nodes[b].tag] = ['dt', 'dd'];
    expect(layoutOffers(items, owner, 'n_box')!.columns!.add).toBe(false);
  });

  it('adds no column inside a list, where a Stack can’t go', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const list = applyOperations(state, [{ type: 'node.setContent', owner, nodeId: 'n_box', field: 'tag', value: 'ul' }]).state;
    expect(layoutOffers(list, owner, 'n_box')!.columns!.add).toBe(false);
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

  it('adds a cell to a plain Grid without putting phones side by side', () => {
    const { state, owner } = withInserted({ primitive: 'grid' });
    const one = applyOperations(state, [{ type: 'node.insert', owner, parentId: 'n_box', primitive: 'stack' }]).state;
    expect(box(one).styles).toMatchObject({ base: { columns: 1 }, desktop: { columns: 3 } });
    const { s } = act(one, owner, { kind: 'addColumn' });
    expect(box(s).children).toHaveLength(2);
    // Tablets showed the one item across their single track: two side by side now. Desktops already had room.
    expect(box(s).styles).toEqual({
      base: { layout: 'grid', columns: 1, gap: { token: 'space.lg' } },
      tablet: { columns: 2 },
      desktop: { columns: 3 }
    });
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
    expect(layoutOffers(narrow, owner, 'n_box')!.columns).toBeNull();
    expect(layoutActionOps(narrow, owner, 'n_box', { kind: 'removeColumn', childId: box(narrow).children[2] })).toMatch(/aren’t laid out/);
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
    const swapped = act(sized, owner, { kind: 'swapColumns', leftId: a, rightId: b }).s;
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
    expect(layoutOffers(grid, owner, 'n_box')!.columns).toEqual({ add: true, remove: before[1], swaps: [[before[0], before[1]]] });
  });

  it('items pinned to lines get the twelve tracks they were placed on back, at the size they are pinned at', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const [a, b] = box(state).children;
    let s = styled(state, owner, a, [
      ['desktop', 'columnStart', '3'],
      ['desktop', 'columnSpan', '2']
    ]);
    s = styled(s, owner, b, [
      ['desktop', 'columnStart', '7'],
      ['desktop', 'columnSpan', '2']
    ]);
    const row = act(s, owner, { kind: 'switch', to: 'row' }).s;
    const grid = act(row, owner, { kind: 'switch', to: 'grid' }).s;
    expect(box(grid).styles).toMatchObject({ tablet: { columns: 12 }, desktop: { columns: 12 } });
  });

  it('one item pinned to a line, or to `auto`, doesn’t make the others twelfths', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-5-7' });
    const [a, b] = box(state).children;
    let s = styled(state, owner, a, [
      ['desktop', 'columnStart', '1'],
      ['desktop', 'columnSpan', null],
      ['tablet', 'columnSpan', null]
    ]);
    s = styled(s, owner, b, [
      ['desktop', 'columnStart', 'auto'],
      ['desktop', 'columnSpan', null],
      ['tablet', 'columnSpan', null]
    ]);
    const grid = act(act(s, owner, { kind: 'switch', to: 'row' }).s, owner, { kind: 'switch', to: 'grid' }).s;
    expect(box(grid).styles).toMatchObject({ tablet: { columns: 2 }, desktop: { columns: 2 } });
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

describe('in a design edited everywhere', () => {
  /** A design whose grid holds two empty Stacks, the second one of its public parts, with looks given in `variantAxes`. */
  function design(variantAxes?: unknown) {
    const state = structuredClone(createStarterState('blank', 'Plain', false));
    const stack = (id: string) => ({ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'stack' } } });
    state.components.d_cols = {
      id: 'd_cols',
      name: 'Columns',
      kind: 'managed',
      owner: 'project',
      properties: {},
      slots: {},
      parts: { second: { nodeId: 'n_b', label: 'Second column' } },
      ...(variantAxes ? { variantAxes } : {}),
      tree: {
        rootIds: ['n_root'],
        nodes: {
          n_root: { id: 'n_root', kind: 'element', tag: 'div', children: ['n_grid'], styles: { base: { layout: 'stack' } } },
          n_grid: {
            id: 'n_grid',
            kind: 'element',
            tag: 'div',
            children: ['n_a', 'n_b'],
            styles: { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } }
          },
          n_a: stack('n_a'),
          n_b: stack('n_b')
        }
      }
    } as unknown as ProjectState['components'][string];
    return { state, owner: { kind: 'component', id: 'd_cols' } as OwnerRef };
  }

  it('never offers to remove an empty column that placements style as a public part', () => {
    const { state, owner } = design();
    expect(layoutOffers(state, owner, 'n_grid')!.columns!.remove).toBe('n_a');
    expect(layoutActionOps(state, owner, 'n_grid', { kind: 'removeColumn', childId: 'n_b' })).toMatch(/isn’t empty/);
  });

  it('offers no column change where a look styles the grid’s columns, which its own styles can’t follow', () => {
    const { state, owner } = design({
      size: { label: 'Size', options: { wide: { label: 'Wide', styles: { n_a: { desktop: { columnSpan: '5' } } } } } }
    });
    expect(layoutOffers(state, owner, 'n_grid')!.columns).toBeNull();
    expect(layoutOffers(state, owner, 'n_grid')!.switchTo).toEqual(['stack', 'row']);
  });
});

describe('column sizes chosen for a twelve-column split (#6505)', () => {
  /** Column sizes for all sizes set on `n_box` as the Inspector saves them: the template and what goes with it, as one batch. */
  function sized(s: ProjectState, owner: OwnerRef, value: string | null) {
    const ops: EditOperation[] = [
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'gridTemplate', value } as EditOperation,
      ...columnSizesOps(s, owner, 'n_box', value)
    ];
    const next = applyOperations(s, ops).state;
    expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
    return { s: next, ops };
  }
  /** The rule a selector gets inside the @media block for `query`, or outside every block for null. */
  const ruleIn = (text: string, query: string | null, selector: string) => {
    const block = /@media ([^{]+) \{\n([\s\S]*?)\n\}/g;
    const body =
      query === null
        ? text.replace(block, '')
        : [...text.matchAll(block)]
            .filter((m) => m[1] === query)
            .map((m) => m[2])
            .join('\n');
    const at = body.indexOf(`${selector} {`);
    return at < 0 ? '' : body.slice(at, body.indexOf('}', at));
  };

  for (const starter of ['split-7-5', 'split-5-7'] as const)
    it(`puts the ${starter} columns side by side in equal halves on tablets and desktops, in one change`, () => {
      const { state, owner } = withInserted({ primitive: 'grid', starter });
      const before = box(state).children;
      const phone = kids(state).map((k) => k.styles?.phone);
      const { s, ops } = sized(state, owner, '1fr 1fr');
      // The template and both columns' tablet and desktop spans, one batch.
      expect(ops).toHaveLength(5);
      expect(box(s).children).toEqual(before);
      expect(spans(s, 'tablet')).toEqual([undefined, undefined]);
      expect(spans(s, 'desktop')).toEqual([undefined, undefined]);
      expect(kids(s).map((k) => k.styles?.phone)).toEqual(phone);
      // Each column takes one of the two tracks from tablet up; phones keep their one column.
      const text = generateSiteCss(s);
      expect(ruleIn(text, '(min-width: 768px)', '.so-n-n_box')).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)');
      expect(ruleIn(text, null, '.so-n-n_box')).toContain('grid-template-columns: repeat(1, minmax(0, 1fr))');
      const spanRule = (id: string) => new RegExp(`\\.so-n-${id} \\{[^}]*span`);
      for (const id of before) expect(generateSiteCss(state)).toMatch(spanRule(id));
      for (const id of before) expect(text).not.toMatch(spanRule(id));
      // It reads as two columns side by side, each on its own track, so the column actions still work.
      expect(layoutOffers(s, owner, 'n_box')!.columns).not.toBeNull();
    });

  it('keeps the spans where the new sizes aren’t one fixed track per column', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-7-5' });
    for (const value of ['1fr 1fr 1fr', 'auto-fit-md', 'site', '1fr'])
      expect(columnSizesOps(state, owner, 'n_box', value), value).toEqual([]);
    expect(columnSizesOps(state, owner, 'n_box', null)).toEqual([]);
    // Clearing the sizes again brings the twelve tracks back, with the columns as they now are.
    const { s } = sized(state, owner, '1fr 2fr');
    expect(spans(s)).toEqual([undefined, undefined]);
    expect(columnSizesOps(s, owner, 'n_box', null)).toEqual([]);
  });

  it('leaves a grid whose items are placed another way to its column sizes alone', () => {
    const { state, owner } = withInserted({ primitive: 'grid', starter: 'split-7-5' });
    const [first] = box(state).children;
    // An item pinned to a line is a placement no column action can follow.
    const pinned = styled(state, owner, first, [['desktop', 'columnStart', '2']]);
    expect(columnSizesOps(pinned, owner, 'n_box', '1fr 1fr')).toEqual([]);
    // Nor a grid with a column count of Wide's own under the spans.
    const wide = styled(state, owner, 'n_box', [['wide', 'columns', 6]]);
    expect(columnSizesOps(wide, owner, 'n_box', '1fr 1fr')).toEqual([]);
  });
});
