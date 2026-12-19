import type { InsertSpec } from '@shared/insert-search';
import { LAYOUT_STARTERS } from '@shared/insert-ops';

/** A cell of a layout's sketch: the tracks it spans across and down, and whether it is pinned to the top (a sticky sidebar). */
export interface SketchCell {
  across: number;
  down: number;
  pinned?: boolean;
}

/**
 * What a column layout looks like on desktop: its tracks and its cells, or a Row's run of items side by side. `empty`: a
 * plain Grid, which goes in with no cells at all, so its cells are places to fill rather than cells it makes.
 */
export type LayoutShape =
  { kind: 'grid'; columns: number; rows: number; cells: SketchCell[]; tracks?: boolean; empty?: boolean } | { kind: 'row' };

/**
 * How many rows `cells` fill on `columns` tracks, placed as a grid auto-places them: across, wrapping to the next row
 * when a cell no longer fits, and stepping past the tracks a taller cell above still holds.
 */
export function rowsFilled(columns: number, cells: readonly SketchCell[]): number {
  let rows = 0;
  const filled: boolean[][] = [];
  let r = 0;
  let col = 0;
  for (const c of cells) {
    const across = Math.min(columns, c.across);
    for (;;) {
      if (col + across > columns) {
        r++;
        col = 0;
        continue;
      }
      const free = [...Array(c.down)].every((_, dr) => [...Array(across)].every((_, dc) => !filled[r + dr]?.[col + dc]));
      if (free) break;
      col++;
    }
    for (let dr = 0; dr < c.down; dr++) for (let dc = 0; dc < across; dc++) (filled[r + dr] ??= [])[col + dc] = true;
    rows = Math.max(rows, r + c.down);
    col += across;
  }
  return Math.max(rows, 1);
}

const whole = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * The shape a column layout inserts as, read from what it makes (insert-ops' LAYOUT_STARTERS) at desktop width: two to
 * four even columns, a twelve-track starter's spans (with its tracks drawn under a single full-width cell, so it reads as
 * a grid rather than one box), the bento's wide and tall tiles, and a sidebar pinned at the top. A plain Grid is drawn as
 * its four empty cells and a Row as items side by side; null for anything that is not a layout.
 */
export function layoutShape(spec: InsertSpec): LayoutShape | null {
  if (spec.primitive === 'row') return { kind: 'row' };
  if (spec.primitive !== 'grid') return null;
  if (spec.starter && Object.hasOwn(LAYOUT_STARTERS, spec.starter)) {
    const layout = LAYOUT_STARTERS[spec.starter];
    const columns = whole(layout.styles.desktop?.columns, 1);
    const cells = layout.cells.map((c): SketchCell => {
      const d = c.styles?.desktop ?? {};
      return {
        across: Math.min(columns, whole(d.columnSpan, 1)),
        down: whole(d.rowSpan, 1),
        ...(d.position === 'sticky' ? { pinned: true } : {})
      };
    });
    const rows = rowsFilled(columns, cells);
    return { kind: 'grid', columns, rows, cells, ...(cells.length === 1 && columns > 1 ? { tracks: true } : {}) };
  }
  const columns = spec.columns && Number.isInteger(spec.columns) && spec.columns > 1 ? spec.columns : 0;
  if (columns) return { kind: 'grid', columns, rows: 1, cells: [...Array(columns)].map(() => ({ across: 1, down: 1 })) };
  return { kind: 'grid', columns: 2, rows: 2, cells: [...Array(4)].map(() => ({ across: 1, down: 1 })), empty: true };
}

const EVEN = ['', '', 'Two', 'Three', 'Four'];

/**
 * What a column layout's sketch shows, in words, for the people who can't see it and anyone who wants it said: which
 * column is wide, what spans two rows or two columns, what stays in view. In reading order ("then"), never left or
 * right: the page lays its columns out in the site's own direction, which need not be the editor's. Null for anything
 * that is not a layout.
 */
export function layoutWords(spec: InsertSpec): string | null {
  if (spec.primitive === 'row') return 'Items side by side, each as wide as its content.';
  if (spec.primitive !== 'grid') return null;
  switch (spec.starter) {
    case 'split-5-7':
      return 'A narrower column, then a wider one.';
    case 'split-7-5':
      return 'A wider column, then a narrower one.';
    case 'sidebar-4-8':
      return 'A narrow sidebar that stays in view, then a wide main column.';
    case 'grid-12':
      return 'One full-width cell on twelve columns, to divide as you like.';
    case 'bento':
      return 'A featured tile spans two columns, a tall tile beside it spans both rows, and two small tiles sit under the featured one.';
    case 'columns-4':
      return 'Four columns of equal width.';
    case undefined:
      break;
  }
  if (spec.starter) return null;
  if (spec.columns && EVEN[spec.columns]) return `${EVEN[spec.columns]} columns of equal width.`;
  return 'An empty grid that lays out what you add in rows and columns.';
}
