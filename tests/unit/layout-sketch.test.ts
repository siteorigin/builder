import { describe, expect, it } from 'vitest';
import { BASICS, basicSpec } from '@shared/insert-search';
import { layoutShape, layoutWords, rowsFilled } from '../../src/renderer/src/lib/layout-shape';

const shape = (id: string) => layoutShape(basicSpec(BASICS.find((b) => b.id === id)!));

describe('the sketch of a column layout (#5670)', () => {
  it('draws each layout the + offers, and nothing for what is not one', () => {
    for (const b of BASICS) expect(!!layoutShape(basicSpec(b)), b.name).toBe(!!b.layout);
  });

  it('draws even columns as that many equal cells', () => {
    expect(shape('columns-3')).toEqual({ kind: 'grid', columns: 3, rows: 1, cells: [1, 2, 3].map(() => ({ across: 1, down: 1 })) });
    expect(shape('columns-4')).toEqual({ kind: 'grid', columns: 12, rows: 1, cells: [1, 2, 3, 4].map(() => ({ across: 3, down: 1 })) });
  });

  it('draws a split by its spans of the twelve tracks, so 5 / 7 and 7 / 5 mirror each other', () => {
    expect(shape('split-5-7')).toMatchObject({ columns: 12, rows: 1, cells: [{ across: 5 }, { across: 7 }] });
    expect(shape('split-7-5')).toMatchObject({ columns: 12, rows: 1, cells: [{ across: 7 }, { across: 5 }] });
  });

  it('pins the sidebar to the top of its column, as it stays below the site header', () => {
    expect(shape('sidebar-4-8')).toMatchObject({ cells: [{ across: 4, pinned: true }, { across: 8 }] });
    const sidebar = shape('sidebar-4-8');
    expect(sidebar?.kind === 'grid' ? sidebar.cells[1].pinned : 'not a grid').toBeUndefined();
  });

  it('draws the twelve-column grid as its one cell over its twelve tracks', () => {
    expect(shape('grid-12')).toEqual({ kind: 'grid', columns: 12, rows: 1, cells: [{ across: 12, down: 1 }], tracks: true });
  });

  it('draws the bento as a wide tile, a tall one beside it, and two under the wide one, on two rows', () => {
    expect(shape('bento')).toEqual({
      kind: 'grid',
      columns: 3,
      rows: 2,
      cells: [
        { across: 2, down: 1 },
        { across: 1, down: 2 },
        { across: 1, down: 1 },
        { across: 1, down: 1 }
      ]
    });
  });

  it('draws a plain Grid as four empty cells and a Row as items side by side', () => {
    // It goes in with no cells of its own: its places are drawn open (#6831).
    expect(shape('grid')).toEqual({
      kind: 'grid',
      columns: 2,
      rows: 2,
      cells: [1, 2, 3, 4].map(() => ({ across: 1, down: 1 })),
      empty: true
    });
    expect(shape('columns-2')).toEqual({ kind: 'grid', columns: 2, rows: 1, cells: [1, 2].map(() => ({ across: 1, down: 1 })) });
    expect(shape('row')).toEqual({ kind: 'row' });
  });

  it("says each layout's shape in words, in reading order, never left or right (#6831)", () => {
    const words = (id: string) => layoutWords(basicSpec(BASICS.find((b) => b.id === id)!));
    expect(words('split-5-7')).toBe('A narrower column, then a wider one.');
    expect(words('split-7-5')).toBe('A wider column, then a narrower one.');
    expect(words('sidebar-4-8')).toBe('A narrow sidebar that stays in view, then a wide main column.');
    expect(words('columns-2')).toBe('Two columns of equal width.');
    expect(words('columns-3')).toBe('Three columns of equal width.');
    expect(words('columns-4')).toBe('Four columns of equal width.');
    expect(words('bento')).toMatch(/^A featured tile spans two columns, a tall tile beside it spans both rows/);
    expect(words('row')).toBe('Items side by side, each as wide as its content.');
    expect(words('grid')).toMatch(/^An empty grid/);
    // Every layout the + offers says something, and in neither direction's words.
    for (const b of BASICS.filter((b) => b.layout)) expect(words(b.id)).not.toMatch(/\b(left|right)\b/i);
    expect(words('heading')).toBeNull();
  });

  it('counts the rows a grid places its cells on, stepping past the tracks a tall cell still holds', () => {
    const one = { across: 1, down: 1 };
    // A tall cell in the first column: the third cell goes beside it, so the fourth wraps to a third row.
    expect(rowsFilled(2, [{ across: 1, down: 2 }, one, one, one])).toBe(3);
    expect(rowsFilled(2, [one, one, one])).toBe(2);
    expect(rowsFilled(3, [{ across: 5, down: 1 }, one])).toBe(2);
    expect(rowsFilled(3, [])).toBe(1);
  });
});
