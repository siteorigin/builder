// What a table editor shows and says, and where focus goes after a change. Plain functions, so the wording and the
// focus rules are tested without a renderer.
import type { TableAlign, TableColumn, TableRow, TableValue } from '@shared/types';
import { TABLE_LIMITS, cellText, columnTitle, readTable, rowTitle } from '@engine/table';
import { spansToText, type RichPages } from '@shared/richtext';
import { cellSpans, columnAlign, groupColumnOf } from '@shared/table-cells';

export { cellText, columnTitle, readTable, rowTitle };

const entry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The size shown beside the table's label: "3 columns, 4 rows". */
export function tableCount(t: TableValue): string {
  return `${plural(t.columns.length, 'column')}, ${plural(t.rows.length, 'row')}`;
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

/** The column whose cell holds a group heading's words, or null for an ordinary row (TableRow.groupColumnId). */
export const groupColumn = (t: TableValue, row: TableRow): string | null => groupColumnOf(row, t.columns) ?? null;

/**
 * Why a row can't be made a group heading, or null when it can (or already is one): a heading is one line across the
 * table, so its words are in one cell.
 */
export function groupRowNote(t: TableValue, row: TableRow): string | null {
  if (groupColumn(t, row)) return null;
  const filled = t.columns.filter((c) => cellText(row, c.id).trim()).length;
  return filled > 1
    ? `To make this row a group heading, clear all but one of its ${filled} filled cells: a heading is one line across the table.`
    : null;
}

/** Why Add row does nothing, or null while there is room. */
export function addRowNote(rows: number): string | null {
  return rows >= TABLE_LIMITS.rows ? `Limit reached: a table holds at most ${TABLE_LIMITS.rows} rows. Remove one to add another.` : null;
}

const nameKey = (name: unknown) => (typeof name === 'string' ? name.trim().toLowerCase() : '');

/**
 * Whether a pasted first row is this table's header: each of its cells names a different one of the table's columns,
 * in any order and leaving any out, as the top row of a sheet with the same columns (or some of them) does. So is a
 * row of several names, at least half of them the table's, whose others hold no figures, as a sheet with a column
 * renamed or added has. A row of values seldom consists of column names, and a blank cell or a name twice is a row of
 * values.
 */
export function namesColumns(cells: string[], t: TableValue): boolean {
  const own = new Set(t.columns.map((c) => nameKey(c.label)).filter(Boolean));
  const all = cells.map(nameKey);
  const named = all.filter(Boolean);
  if (!named.length || new Set(named).size !== named.length) return false;
  const known = named.filter((n) => own.has(n)).length;
  // Every cell a name of the table's; or, with a cell renamed, added or left blank, most of them, the rest no figures.
  if (known === all.length) return true;
  return known >= 2 && known * 2 >= all.length && named.every((n) => own.has(n) || !/\d/.test(n));
}

/**
 * Rows added under a header that names the table's columns in another order (or only some of them), put in the
 * table's own order under its own names, each value in the column its header names. A row with more cells than the
 * header names comes back as that row (from 1) and its count, since its extra values have no column to go to. Null
 * when the header already names the columns in order, or doesn't name them: the import says why itself.
 */
export function rowsByName(
  headers: string[],
  rows: string[][],
  t: TableValue
): { headers: string[]; rows: string[][] } | { row: number; cells: number } | null {
  const own = t.columns.map((c) => nameKey(c.label));
  const at = headers.map((h) => own.indexOf(nameKey(h)));
  if (own.some((n) => !n) || at.some((i) => i < 0) || new Set(at).size !== at.length) return null;
  if (at.length === own.length && at.every((i, k) => i === k)) return null;
  const over = rows.findIndex((r) => r.length > at.length);
  if (over >= 0) return { row: over + 1, cells: rows[over].length };
  return { headers: t.columns.map((c) => String(c.label)), rows: rows.map((r) => own.map((_, ci) => r[at.indexOf(ci)] ?? '')) };
}

/**
 * A refused import's reason as the import dialog says it: the table's name taken off the front, and a row of what was
 * pasted named by its line (`line` gives an imported row's line in the pasted text), with what to do about a row too
 * wide for the table, or for the columns the first row names when they become the table's.
 */
export function importProblem(
  message: string,
  label: string,
  line: (row: number) => number,
  names: 'none' | 'append' | 'replace' = 'none'
): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const row = new RegExp(`^${escaped} → imported row (\\d+)(?: → ([^:]+))?: (.*)$`, 's').exec(message);
  if (row) {
    const at = line(Number(row[1]));
    let rest = row[3];
    let wide = '';
    if (/^has \d+ cells, but the table has/.test(rest)) {
      if (names === 'replace') rest = rest.replace('but the table has', 'but the first row names');
      // Where the extra cells could go: the first row's names become the columns, or must name the table's.
      wide =
        names === 'replace'
          ? ' Remove the extra cells, or name every column in the first row.'
          : names === 'append'
            ? ' Remove the extra cells, or add their columns to the table and name them in the first row.'
            : ' Remove the extra cells, or add columns to the table first.';
    }
    return row[2] ? `Line ${at}, ${row[2]}: ${rest}` : `Line ${at} ${rest}${wide}`;
  }
  const own = message.startsWith(`${label}: `) ? message.slice(label.length + 2) : message;
  return own.charAt(0).toUpperCase() + own.slice(1);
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
  return columns >= TABLE_LIMITS.columns
    ? `Limit reached: a table holds at most ${TABLE_LIMITS.columns} columns. Remove one to add another.`
    : null;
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
  return (
    order.slice(i + 1).find((x) => present.has(x)) ??
    order
      .slice(0, Math.max(i, 0))
      .reverse()
      .find((x) => present.has(x)) ??
    null
  );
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
