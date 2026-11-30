// What a table editor shows and says, and where focus goes after a change. Plain functions, so the wording and the
// focus rules are tested without a renderer.
import type { TableAlign, TableColumn, TableRow, TableValue } from '@shared/types';
import { TABLE_LIMITS, cellText, columnTitle, readTable, rowTitle } from '@engine/table';
import { spansToText, type RichPages } from '@shared/richtext';
import { cellSpans, columnAlign } from '@shared/table-cells';

export { cellText, columnTitle, readTable, rowTitle };

const entry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The size shown beside the table's label: "3 columns · 4 rows". */
export function tableCount(t: TableValue): string {
  return `${plural(t.columns.length, 'column')} · ${plural(t.rows.length, 'row')}`;
}

/** A cell in the text form its field edits: **bold**, *italic* and [label](/route/) links. */
export function cellSource(row: TableRow, columnId: string, pages: RichPages): string {
  return spansToText(cellSpans(entry(row.cells) ? row.cells[columnId] : undefined), pages);
}

/** The alignments a column offers, in the order its menu lists them. */
export const ALIGN_OPTIONS: ReadonlyArray<{ value: 'start' | TableAlign; label: string }> = [
  { value: 'start', label: 'Start' },
  { value: 'center', label: 'Center' },
  { value: 'end', label: 'End' }
];

/** Where a column's values sit, as its menu shows it. */
export const columnAlignment = (column: TableColumn): 'start' | TableAlign => columnAlign(column);

/** Why Add row does nothing, or null while there is room. */
export function addRowNote(rows: number): string | null {
  return rows >= TABLE_LIMITS.rows ? `Limit reached: a table holds at most ${TABLE_LIMITS.rows} rows. Remove one to add another.` : null;
}

/** Whether a pasted first row is this table's header: its column names, in order. */
export function namesColumns(cells: string[], t: TableValue): boolean {
  return cells.length === t.columns.length && t.columns.every((c, i) => cells[i].trim().toLowerCase() === (typeof c.label === 'string' ? c.label.trim().toLowerCase() : ''));
}

/** What a screen reader hears after rows were imported or one was duplicated. */
export function importedAnnouncement(count: number, replaced: boolean): string {
  return `${replaced ? 'Replaced the rows with' : 'Imported'} ${plural(count, 'row')}`;
}

/** What the import dialog's button says it will do. */
export function importButtonLabel(count: number, replace: boolean): string {
  if (!count) return 'Import rows';
  return replace ? `Replace with ${plural(count, 'row')}` : `Import ${plural(count, 'row')}`;
}

/** Why Add column does nothing, or null while there is room. */
export function addColumnNote(columns: number): string | null {
  return columns >= TABLE_LIMITS.columns ? `Limit reached: a table holds at most ${TABLE_LIMITS.columns} columns. Remove one to add another.` : null;
}

/** Why Remove column does nothing, or null while there is more than one. */
export function removeColumnNote(columns: number): string | null {
  return columns <= 1 ? 'A table needs at least one column, so this one can’t be removed. Add another first.' : null;
}

/**
 * Which entry takes focus once `id` has gone, judged when the removal lands: the next entry of `order` (the list as
 * it was when Remove was clicked) that is still `present`, else the previous one, else none (Add).
 */
export function focusAfterRemove(order: string[], id: string, present: ReadonlySet<string>): string | null {
  const i = order.indexOf(id);
  return order.slice(i + 1).find((x) => present.has(x)) ?? order.slice(0, Math.max(i, 0)).reverse().find((x) => present.has(x)) ?? null;
}

export type TableMove = 'up' | 'down' | 'left' | 'right';

/**
 * Where focus goes after a row or column moved. It stays on the button that was used while that button still
 * works; at the end it was heading for the button is disabled, so focus goes to the row's disclosure or the
 * column's name instead.
 */
export function tableMoveFocus(direction: TableMove, newIndex: number, count: number): TableMove | 'head' {
  const back = direction === 'up' || direction === 'left';
  return (back ? newIndex > 0 : newIndex < count - 1) ? direction : 'head';
}

/** What a screen reader hears after a move: the row or column and its new place. */
export function tableMoveAnnouncement(what: 'row' | 'column', title: string, newIndex: number, count: number): string {
  return `${what === 'row' ? 'Row' : 'Column'} ${title} moved to position ${newIndex + 1} of ${count}`;
}
