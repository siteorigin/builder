/**
 * Data tables: named columns and rows of cells (`TableValue` in shared/types.ts). A column's name is plain text; a
 * cell is one line of words that may be bold, italic or linked, stored as spans and read by a `CellReader`
 * (engine/values.ts `tableCell`), which checks its links against the project.
 *
 * Cells are keyed by column ID, so a column moved or removed keeps every other cell where it was. Whole tables
 * are checked here on every write, and the editor changes them one step at a time by ID (`editTable`), so a
 * change made from an older copy of the table can never put back text that was changed since.
 */
import { TABLE_ALIGNS, type RichSpan, type TableAlign, type TableColumn, type TableRow, type TableValue, isBinding } from '@shared/types';
import { newId } from '@shared/ids';
import { cellSpans, cellWords, groupColumnOf, publishesTable } from '@shared/table-cells';
import { fail } from './tree';
import type { ComponentDefinition, ProjectState } from '@shared/types';

/** `cell` counts the words a visitor reads; `cellSource`, a cell's text form, its marks and link destinations included. */
export const TABLE_LIMITS = { columns: 12, rows: 60, label: 80, cell: 300, cellSource: 2000 } as const;

const entry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The table a value holds, read defensively: entries that are not rows or columns are left out. */
export function readTable(value: unknown, fallback: TableValue): TableValue {
  const t = entry(value) ? value : fallback;
  const columns = (Array.isArray(t.columns) ? t.columns : []).filter((c): c is TableColumn => entry(c) && typeof c.id === 'string');
  const rows = (Array.isArray(t.rows) ? t.rows : []).filter((r): r is TableRow => entry(r) && typeof r.id === 'string');
  return { columns, rows };
}

/** A cell's words as visitors read them (no marks, no destinations), or '' when the row has none for that column. */
export function cellText(row: TableRow, columnId: string): string {
  return cellWords(entry(row.cells) ? row.cells[columnId] : undefined);
}

/**
 * A row's name in the editor: a group heading's words ("North"), or an ordinary row's first two filled cells ("Monday,
 * Wheel throwing"), else its position ("Row 2").
 */
export function rowTitle(t: TableValue, row: TableRow, index: number): string {
  const heading = groupColumnOf(row, t.columns);
  if (heading) return cellText(row, heading).trim() || `Row ${index + 1}`;
  const filled = t.columns.map((c) => cellText(row, c.id).trim()).filter(Boolean);
  return filled.length ? filled.slice(0, 2).join(', ') : `Row ${index + 1}`;
}

/** A column's name in the editor, or its position while it has none. */
export function columnTitle(column: TableColumn, index: number): string {
  return (typeof column.label === 'string' ? column.label.trim() : '') || `Column ${index + 1}`;
}

const COLUMN_ID = /^col_[a-z0-9]{1,32}$/;
const ROW_ID = /^row_[a-z0-9]{1,32}$/;

/** A cell as stored, from what a caller sends (text, a number or spans); `what` names it in a refusal. */
export type CellReader = (raw: unknown, what: string) => RichSpan[];

/** What a model or caller can send in place of a table, shown with every refusal. */
const TABLE_SHAPE = '{ columns: ["Day", "Workshop"], rows: [["Monday", "Clay basics"]] }';

/** What a row can be, named when one is refused. */
const ROW_SHAPE = 'a row, which is a list of cell texts in column order, { id, cells } or a group heading { id, heading }';

/** Whether a cell has words a visitor reads. */
const hasWords = (spans: unknown) => !!cellWords(spans).trim();

/** One line of text: numbers become text and line breaks become spaces. */
function line(v: unknown, max: number, what: string): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') fail(`${what}: expected text.`);
  // Each run of space read once: a long one must not stall the editor.
  const s = String(v).replace(/\s+/g, (run) => (run.includes('\n') ? ' ' : run));
  if (s.length > max) fail(`${what}: text is longer than ${max} characters.`);
  return s;
}

/** A column's name. Every column has one, so a reader can always tell what its cells are. */
function columnName(v: unknown, what: string): string {
  const s = line(v, TABLE_LIMITS.label, what).trim();
  if (!s) fail(`${what}: every column needs a name, so readers know what its cells are.`);
  return s;
}

/**
 * A column's alignment as stored: `center` or `end`, or none for the start (the default, which `start` names too).
 * Anything else is refused, so a misspelt alignment is reported rather than shown at the start.
 */
function columnAlign(v: unknown, what: string): TableAlign | undefined {
  if (v === undefined || v === null || v === '' || v === 'start') return undefined;
  if (typeof v === 'string' && (TABLE_ALIGNS as readonly string[]).includes(v)) return v as TableAlign;
  return fail(`${what}: "${shown(v).slice(0, 40)}" is not an alignment. Use start, center or end.`);
}

/** A value named in a refusal: text as it is, anything else by its kind, so naming it can never fail. */
const shown = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    ? String(v)
    : v === null
      ? 'null'
      : Array.isArray(v)
        ? 'a list'
        : typeof v === 'object'
          ? 'an object'
          : typeof v;

/** IDs for a list of entries: each one given is checked and kept, and the rest are new. */
function settleIds(given: unknown[], pattern: RegExp, prefix: string, what: (i: number) => string): string[] {
  const taken = new Set<string>();
  given.forEach((id, i) => {
    if (id === undefined || id === null || id === '') return;
    if (typeof id !== 'string' || !pattern.test(id))
      fail(`${what(i)}: "${shown(id).slice(0, 40)}" is not a valid ID (${prefix}_ and letters or digits).`);
    if (taken.has(id)) fail(`${what(i)}: the ID "${id}" is used twice.`);
    taken.add(id);
  });
  return given.map((id) => {
    if (typeof id === 'string' && id) return id;
    let fresh = newId(prefix);
    while (taken.has(fresh)) fresh = newId(prefix);
    taken.add(fresh);
    return fresh;
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Keys a shortened view of a table carries (see the agent's summaries): it is never a whole table. */
const PARTIAL_KEYS = ['note', 'cellsClipped', 'rowsNotShown'];

/** Refuses keys an entry does not have, so a misplaced value is reported instead of silently lost. */
function onlyKeys(v: Record<string, unknown>, allowed: string[], what: string, shape: string) {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) fail(`${what}: "${k.slice(0, 40)}" is not part of ${shape}.`);
}

/** A row's cells for these columns, from a list in column order or a map by column ID. */
function cellsFor(raw: unknown, columns: TableColumn[], what: string, cell: CellReader): Record<string, RichSpan[]> {
  let byId: Record<string, unknown>;
  if (raw === undefined || raw === null) byId = {};
  else if (Array.isArray(raw)) {
    if (raw.length > columns.length)
      fail(`${what}: has ${raw.length} cells, but the table has ${columns.length} column${columns.length === 1 ? '' : 's'}.`);
    byId = Object.fromEntries(raw.map((v, i) => [columns[i].id, v]));
  } else if (isRecord(raw)) {
    // A cell under a column the table does not have would be lost, so it is refused rather than dropped.
    for (const k of Object.keys(raw)) if (!columns.some((c) => c.id === k)) fail(`${what}: no column has the ID "${k.slice(0, 40)}".`);
    byId = raw;
  } else return fail(`${what}: cells are a list of texts in column order, or { columnId: text }.`);
  return Object.fromEntries(columns.map((c) => [c.id, cell(Object.hasOwn(byId, c.id) ? byId[c.id] : '', `${what} → ${c.label}`)]));
}

/**
 * A table in its stored form, from the stored form itself or the short form models write
 * (`{ columns: ["Day", …], rows: [["Monday", …], …] }`). IDs given are kept; missing ones are made.
 */
export function normalizeTable(v: unknown, label: string, cell: CellReader): TableValue {
  if (!isRecord(v)) fail(`${label}: expected a table such as ${TABLE_SHAPE}.`);
  if (PARTIAL_KEYS.some((k) => Object.hasOwn(v, k)))
    fail(
      `${label}: this is a shortened view of the table, and writing it back would lose what it leaves out. Change cells, rows or columns by ID with instance.editTable.`
    );
  onlyKeys(v, ['columns', 'rows'], label, 'a table, which has only columns and rows');
  const { columns: colsIn, rows: rowsIn = [] } = v as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(colsIn) || !colsIn.length) fail(`${label}: a table needs at least one column, as in ${TABLE_SHAPE}.`);
  if (colsIn.length > TABLE_LIMITS.columns) fail(`${label}: a table has at most ${TABLE_LIMITS.columns} columns.`);
  if (!Array.isArray(rowsIn)) fail(`${label}: rows are a list, as in ${TABLE_SHAPE}.`);
  if (rowsIn.length > TABLE_LIMITS.rows) fail(`${label}: a table has at most ${TABLE_LIMITS.rows} rows.`);
  const cols: Array<Record<string, unknown>> = colsIn.map((c) => (isRecord(c) ? c : { label: c }));
  cols.forEach((c, i) =>
    onlyKeys(c, ['id', 'label', 'align'], `${label} → column ${i + 1}`, 'a column, which is a name or { id, label, align }')
  );
  const colIds = settleIds(
    cols.map((c) => c.id),
    COLUMN_ID,
    'col',
    (i) => `${label} → column ${i + 1}`
  );
  const columns = cols.map((c, i): TableColumn => {
    const align = columnAlign(c.align, `${label} → column ${i + 1}`);
    return { id: colIds[i], label: columnName(c.label, `${label} → column ${i + 1}`), ...(align ? { align } : {}) };
  });
  for (const [i, r] of rowsIn.entries()) {
    if (!Array.isArray(r) && !isRecord(r)) fail(`${label} → row ${i + 1}: expected a list of cell texts, { id, cells } or { heading }.`);
    if (isRecord(r)) onlyKeys(r, ['id', 'cells', 'groupColumnId', 'heading'], `${label} → row ${i + 1}`, ROW_SHAPE);
  }
  const rowIds = settleIds(
    rowsIn.map((r) => (isRecord(r) ? r.id : undefined)),
    ROW_ID,
    'row',
    (i) => `${label} → row ${i + 1}`
  );
  const rows = rowsIn.map((r, i) => tableRow(r, rowIds[i], columns, `${label} → row ${i + 1}`, cell));
  return { columns, rows };
}

/**
 * One row in its stored form. A group heading, written as { heading } (its words under the first column) or stored as
 * { cells, groupColumnId }, has its words in that one cell: another cell with words is refused, and a blank one is
 * stored empty.
 */
function tableRow(r: unknown, id: string, columns: TableColumn[], what: string, cell: CellReader): TableRow {
  if (Array.isArray(r)) return { id, cells: cellsFor(r, columns, what, cell) };
  const v = r as Record<string, unknown>;
  if (Object.hasOwn(v, 'heading')) {
    if (v.cells !== undefined || v.groupColumnId !== undefined) fail(`${what}: a group heading is { id, heading }, without cells.`);
    const first = columns[0].id;
    return { id, cells: cellsFor({ [first]: v.heading }, columns, what, cell), groupColumnId: first };
  }
  const cells = cellsFor(v.cells, columns, what, cell);
  const g = v.groupColumnId;
  if (g === undefined || g === null) return { id, cells };
  if (typeof g !== 'string' || !columns.some((c) => c.id === g))
    fail(`${what}: groupColumnId "${shown(g).slice(0, 40)}" is not one of the table's columns.`);
  const other = columns.find((c) => c.id !== g && hasWords(cells[c.id]));
  if (other)
    fail(
      `${what}: is a group heading, whose words are in one cell across the table, and its ${other.label} cell has words too. Clear them, or make it an ordinary row.`
    );
  return { id, cells: Object.fromEntries(columns.map((c) => [c.id, c.id === g ? cells[c.id] : []])), groupColumnId: g };
}

export type TableAction =
  | 'setCell'
  | 'renameColumn'
  | 'alignColumn'
  | 'insertRow'
  | 'duplicateRow'
  | 'removeRow'
  | 'moveRow'
  | 'insertColumn'
  | 'removeColumn'
  | 'moveColumn'
  | 'importRows'
  | 'pasteCells'
  | 'setRowKind';
export const TABLE_ACTIONS: readonly TableAction[] = [
  'setCell',
  'renameColumn',
  'alignColumn',
  'insertRow',
  'duplicateRow',
  'removeRow',
  'moveRow',
  'insertColumn',
  'removeColumn',
  'moveColumn',
  'importRows',
  'pasteCells',
  'setRowKind'
];

/** One step of an edit, naming the row and column it changes by ID (see `instance.editTable`). */
export interface TableEdit {
  action: TableAction;
  rowId?: string;
  columnId?: string;
  index?: number;
  /**
   * The cell (setCell: its text form, with **bold**, *italic* and [label](/route/) links, or its spans), the column's
   * name (renameColumn, insertColumn), its alignment (alignColumn: start, center or end), or what a row is (setRowKind:
   * heading, a group heading over the rows below it, or row, an ordinary row).
   */
  value?: string | RichSpan[] | unknown[];
  /** insertRow: the new row's cells in column order, in the text form. */
  cells?: string[];
  /**
   * importRows: each new row's cells in column order. pasteCells: the cells written from `rowId` and `columnId`
   * rightwards and downwards, a row of them per table row. Plain words either way (nothing in them is formatting).
   */
  rows?: string[][];
  /** importRows: the names the rows came with, one per column. */
  headers?: string[];
  /** importRows: add the rows after the table's own (the default), or put them in their place. */
  mode?: 'append' | 'replace';
  /**
   * importRows: `tableSeen` of the table the rows were lined up with (pasteCells: with `replace`, every cell); refused
   * once what they act on differs.
   */
  seen?: string;
}

const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * A short mark of what an import was shown: the columns, by ID and name in order, the group headings, and for replacing,
 * the rows it takes away too. A change to any of them since (someone else's, in a live session) refuses the import rather than landing rows
 * under another name or removing a row nobody saw.
 */
export function tableSeen(table: TableValue, mode: 'append' | 'replace'): string {
  const text = JSON.stringify([
    table.columns.map((c) => [c.id, String(c.label).trim()]),
    mode === 'replace'
      ? table.rows.map((r) => [r.id, table.columns.map((c) => cellSpans(entry(r.cells) ? r.cells[c.id] : undefined))])
      : null,
    // The group headings, with their words: rows added or pasted under them land in their groups.
    table.rows.flatMap((r) => {
      const g = groupColumnOf(r, table.columns);
      return g ? [[r.id, g, cellWords(entry(r.cells) ? r.cells[g] : undefined)]] : [];
    })
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length}-${hash.toString(36)}`;
}

/** A row's or header's cells without the blank ones a spreadsheet leaves past its last column. */
function trimmedEnd(cells: string[], width: number): string[] {
  let end = cells.length;
  while (end > width && !cells[end - 1]?.trim()) end--;
  return cells.slice(0, end);
}

/**
 * Rows taken all at once, added after the table's own or in their place. Without headers, cells go into the table's
 * columns in order. Headers name the columns: added rows must come with the table's own names in its order, and
 * replacing takes the headers as the columns, each keeping the ID and alignment of the column that had its name.
 */
function importRows(table: TableValue, edit: TableEdit, label: string, cell: CellReader): { value: TableValue; rowId?: string } {
  const { rows: given, headers } = edit;
  const mode = edit.mode ?? 'append';
  const words = (list: unknown): list is string[] => Array.isArray(list) && list.every((x) => typeof x === 'string');
  if (mode !== 'append' && mode !== 'replace') fail(`${label}: importRows adds (append) or replaces (replace) rows.`);
  if (!Array.isArray(given) || !given.length || !given.every(words)) fail(`${label}: there are no rows to import.`);
  if (headers !== undefined && !words(headers)) fail(`${label}: headers are a list of column names.`);
  const total = given.length + (mode === 'append' ? table.rows.length : 0);
  if (total > TABLE_LIMITS.rows) {
    const room = TABLE_LIMITS.rows - table.rows.length;
    fail(
      `${label}: a table has at most ${TABLE_LIMITS.rows} rows. ${mode === 'append' && table.rows.length ? `There is room for ${counted(room, 'more row')}, and this adds ${given.length}.` : `These are ${given.length} rows.`}`
    );
  }

  let columns = table.columns;
  if (headers) {
    const names = trimmedEnd(headers, 1).map((h) => h.trim());
    if (mode === 'append') {
      const own = table.columns.map((c) => c.label.trim());
      const same = names.length === own.length && names.every((n, i) => n.toLowerCase() === own[i].toLowerCase());
      const stranger = names.find((n) => n && !own.some((o) => o.toLowerCase() === n.toLowerCase()));
      const what = stranger ? `names “${stranger}”, which isn’t one of this table’s columns` : 'doesn’t name this table’s columns in order';
      if (!same)
        fail(
          `${label}: the first row ${what} (${own.join(', ')}). Turn off “First row is column names” if it holds values, or choose Replace to use its names.`
        );
    } else {
      if (names.length > TABLE_LIMITS.columns)
        fail(`${label}: a table has at most ${TABLE_LIMITS.columns} columns, and the first row names ${names.length}.`);
      const free = [...table.columns];
      const taken = new Set(free.map((c) => c.id));
      columns = names.map((name, i): TableColumn => {
        const text = columnName(name, `${label} → column ${i + 1}`);
        const at = free.findIndex((c) => c.label.trim().toLowerCase() === text.toLowerCase());
        if (at >= 0) return { ...free.splice(at, 1)[0], label: text };
        let id = newId('col');
        while (taken.has(id)) id = newId('col');
        taken.add(id);
        return { id, label: text };
      });
    }
  }

  const ids = new Set(table.rows.map((r) => r.id));
  const added = given.map((raw, i): TableRow => {
    const cells = trimmedEnd(raw, columns.length);
    if (cells.length > columns.length)
      fail(`${label} → imported row ${i + 1}: has ${cells.length} cells, but the table has ${counted(columns.length, 'column')}.`);
    let id = newId('row');
    while (ids.has(id)) id = newId('row');
    ids.add(id);
    // Spans, so `*optional*` or `[1]` stays the words it was in the spreadsheet.
    return {
      id,
      cells: cellsFor(
        cells.map((text) => (text ? [{ text }] : [])),
        columns,
        `${label} → imported row ${i + 1}`,
        cell
      )
    };
  });
  // A column replacing took away takes its cells with it; a new one starts empty.
  const kept = mode === 'replace' ? [] : table.rows;
  return { value: { columns, rows: [...kept, ...added] }, rowId: added[0].id };
}

/**
 * Cells pasted as a block (from a spreadsheet), written from one cell rightwards and downwards as a spreadsheet does:
 * each value replaces the cell it lands on, an empty one clears it, and the rows and columns the block reaches past
 * the table's end are added (columns named by their place, as a new one is). A row shorter than the block leaves the
 * cells past its last value as they are.
 */
function pasteCells(table: TableValue, edit: TableEdit, label: string, cell: CellReader, at: { row: number; column: number }) {
  const given = edit.rows;
  // Lined up with the table as the editor showed it, row after row: a step written without seeing it could land
  // values in rows other than those meant (setCell and importRows are how a model writes cells).
  if (edit.seen === undefined) fail(`${label}: pasteCells comes from the editor's paste, with the table it showed (seen).`);
  if (!Array.isArray(given) || !given.length || !given.every((r) => Array.isArray(r) && r.every((x) => typeof x === 'string')))
    fail(`${label}: there are no cells to paste.`);
  const width = given.reduce((n, r) => Math.max(n, r.length), 0);
  if (!width) fail(`${label}: there are no cells to paste.`);
  const rowsNeeded = at.row + given.length;
  if (rowsNeeded > TABLE_LIMITS.rows)
    fail(
      `${label}: a table has at most ${TABLE_LIMITS.rows} rows. These ${counted(given.length, 'row')} from row ${at.row + 1} would need ${rowsNeeded}.`
    );
  const columnsNeeded = at.column + width;
  if (columnsNeeded > TABLE_LIMITS.columns)
    fail(
      `${label}: a table has at most ${TABLE_LIMITS.columns} columns. These ${counted(width, 'column')} from column ${at.column + 1} would need ${columnsNeeded}.`
    );
  const columns = [...table.columns];
  const columnIds = new Set(columns.map((c) => c.id));
  while (columns.length < columnsNeeded) {
    let id = newId('col');
    while (columnIds.has(id)) id = newId('col');
    columnIds.add(id);
    columns.push({ id, label: `Column ${columns.length + 1}` });
  }
  const rows = table.rows.map((r) => ({ ...r, cells: { ...r.cells } }));
  const rowIds = new Set(rows.map((r) => r.id));
  while (rows.length < rowsNeeded) {
    let id = newId('row');
    while (rowIds.has(id)) id = newId('row');
    rowIds.add(id);
    rows.push({ id, cells: {} });
  }
  for (const [i, values] of given.entries()) {
    const row = rows[at.row + i];
    // A row shorter than the block leaves the cells past its end as they are.
    for (const [j, text] of values.entries()) {
      const column = columns[at.column + j];
      // A group heading's other cells stay empty: words landing on one would be lost from the page.
      if (row.groupColumnId && row.groupColumnId !== column.id && text.trim())
        fail(
          `${label} → row ${at.row + i + 1}: is a group heading, whose words are in one cell across the table, so cells can't be pasted into its ${column.label} cell. Paste them below it, or make it an ordinary row first.`
        );
      // Spans, so `*optional*` or `[1]` stays the words it was in the spreadsheet.
      row.cells[column.id] = cell(text ? [{ text }] : [], `${label} → row ${at.row + i + 1} → ${column.label}`);
    }
  }
  return { value: { columns, rows } };
}

function moveTo<T>(list: T[], from: number, index: number): T[] {
  const out = [...list];
  const [it] = out.splice(from, 1);
  out.splice(Math.min(Math.max(index, 0), out.length), 0, it);
  return out;
}

/**
 * A stored table read leniently before a step is applied: entries that are not rows or columns, and cells under a
 * column the table does not have, are left out. One damaged entry in a saved file never blocks fixing the rest.
 */
function readStored(v: unknown, read: CellReader): unknown {
  if (!isRecord(v) || !Array.isArray(v.columns)) return isRecord(v) ? { columns: v.columns, rows: v.rows } : v;
  // Each column that is kept, with its place in the saved list: cells saved in column order follow their column.
  // An alignment that is not one is dropped here, as a damaged cell is: the column shows at the start until set again.
  const kept = v.columns.flatMap((c, i) =>
    isRecord(c)
      ? [
          {
            id: c.id,
            label: c.label,
            align: typeof c.align === 'string' && (TABLE_ALIGNS as readonly string[]).includes(c.align) ? c.align : undefined,
            at: i
          }
        ]
      : []
  );
  const ids = new Set(kept.map((c) => c.id));
  // A cell that cannot be read keeps what it can, span by span: a span whose link no longer checks out (a hand edit)
  // keeps its words and marks, and one that is no span at all is left out, rather than blocking every step.
  const readable = (t: unknown) => {
    try {
      read(t, '');
      return true;
    } catch {
      return false;
    }
  };
  const cell = (x: unknown): unknown => {
    if (readable(x)) return x;
    if (!Array.isArray(x)) return '';
    const spans = x.flatMap((sp): unknown[] => {
      if (readable([sp])) return [sp];
      const s = sp && typeof sp === 'object' ? (sp as RichSpan) : null;
      const plain =
        s && typeof s.text === 'string'
          ? { text: s.text, ...(s.strong === true ? { strong: true } : {}), ...(s.em === true ? { em: true } : {}) }
          : null;
      return plain && readable([plain]) ? [plain] : [];
    });
    return readable(spans) ? spans : '';
  };
  const inOrder = (cells: unknown[]) => kept.map((c) => cell(cells[c.at]));
  const rows = Array.isArray(v.rows)
    ? v.rows.flatMap((r): unknown[] => {
        if (Array.isArray(r)) return [inOrder(r)];
        if (!isRecord(r)) return [];
        const cells = isRecord(r.cells)
          ? Object.fromEntries(Object.entries(r.cells).flatMap(([k, x]) => (ids.has(k) ? [[k, cell(x)]] : [])))
          : Array.isArray(r.cells)
            ? inOrder(r.cells)
            : {};
        // A group heading stays one while its column is there and its other cells are empty; otherwise its words all
        // show as an ordinary row's, never lost.
        const g = r.groupColumnId;
        const at = (k: unknown) =>
          Array.isArray(cells) ? cells[kept.findIndex((c) => c.id === k)] : (cells as Record<string, unknown>)[String(k)];
        const heading = typeof g === 'string' && ids.has(g) && !kept.some((c) => c.id !== g && hasWords(at(c.id)));
        return [{ id: r.id, cells, ...(heading ? { groupColumnId: g } : {}) }];
      })
    : v.rows;
  return { columns: kept.map(({ id, label, align }) => ({ id, label, ...(align ? { align } : {}) })), rows };
}

/**
 * Apply one step to `current` (a stored table) and return the table it makes. A new row or column also returns
 * its ID. Steps that name a row or column the table no longer has are refused, never applied somewhere else.
 */
export function editTable(
  current: unknown,
  edit: TableEdit,
  label: string,
  cell: CellReader
): { value: TableValue; rowId?: string; columnId?: string } {
  // Checked on the table as saved, which is what the editor was showing: reading it leniently gives a damaged row a new ID.
  if (
    edit.action === 'importRows' &&
    edit.seen !== undefined &&
    edit.seen !== tableSeen(readTable(current, { columns: [], rows: [] }), edit.mode ?? 'append')
  )
    fail(`${label}: the table changed while the rows were waiting. Check where they go, then import again.`);
  if (
    edit.action === 'pasteCells' &&
    edit.seen !== undefined &&
    edit.seen !== tableSeen(readTable(current, { columns: [], rows: [] }), 'replace')
  )
    fail(`${label}: the table changed while the cells were waiting. Check where they go, then paste again.`);
  const r = applyStep(normalizeTable(readStored(current, cell), label, cell), edit, label, cell);
  // Stored in its usual form: cells in column order, every limit checked on the result.
  return { ...r, value: normalizeTable(r.value, label, cell) };
}

function applyStep(
  table: TableValue,
  edit: TableEdit,
  label: string,
  cell: CellReader
): { value: TableValue; rowId?: string; columnId?: string } {
  // Text is required where it is written: a missing value never clears a cell by accident.
  if (edit.action === 'setCell' && typeof edit.value !== 'string' && !Array.isArray(edit.value))
    fail(`${label}: setCell needs a value ("" clears the cell).`);
  if ((edit.action === 'renameColumn' || edit.action === 'alignColumn') && typeof edit.value !== 'string')
    fail(`${label}: ${edit.action} needs a value.`);
  const rowAt = () => {
    if (!edit.rowId) fail(`${label}: ${edit.action} needs a rowId.`);
    const i = table.rows.findIndex((r) => r.id === edit.rowId);
    if (i < 0) fail(`${label}: no row has the ID "${edit.rowId}". It may have been removed.`);
    return i;
  };
  const columnAt = () => {
    if (!edit.columnId) fail(`${label}: ${edit.action} needs a columnId.`);
    const i = table.columns.findIndex((c) => c.id === edit.columnId);
    if (i < 0) fail(`${label}: no column has the ID "${edit.columnId}". It may have been removed.`);
    return i;
  };
  const index = (max: number) => (edit.index === undefined ? max : Math.min(Math.max(edit.index, 0), max));
  switch (edit.action) {
    case 'setCell': {
      const r = rowAt();
      const c = columnAt();
      const column = table.columns[c];
      const spans = cell(edit.value ?? '', `${label} → row ${r + 1} → ${column.label}`);
      const g = table.rows[r].groupColumnId;
      if (g && g !== column.id && hasWords(spans))
        fail(
          `${label} → row ${r + 1}: is a group heading, whose words are in one cell across the table. Make it an ordinary row (setRowKind) to fill its ${column.label} cell.`
        );
      const rows = [...table.rows];
      rows[r] = { ...rows[r], cells: { ...rows[r].cells, [column.id]: spans } };
      return { value: { ...table, rows } };
    }
    case 'setRowKind': {
      const r = rowAt();
      const row = table.rows[r];
      const rows = [...table.rows];
      if (edit.value === 'row') {
        const { groupColumnId: _was, ...plain } = row;
        rows[r] = plain;
        return { value: { ...table, rows } };
      }
      if (edit.value !== 'heading') fail(`${label}: setRowKind makes a row a group heading (heading) or an ordinary row (row).`);
      // The heading keeps the words the row has: those of its one filled cell, or of the cell named.
      const filled = table.columns.filter((c) => hasWords(row.cells[c.id]));
      if (filled.length > 1)
        fail(
          `${label} → row ${r + 1}: has words in ${filled.length} cells (${filled.map((c) => c.label).join(', ')}). A group heading is one line across the table: clear all but one of them first.`
        );
      const named = edit.columnId ? table.columns[columnAt()] : undefined;
      if (named && filled.length && filled[0].id !== named.id)
        fail(`${label} → row ${r + 1}: its words are in its ${filled[0].label} cell, so its heading is that cell.`);
      // A heading made one again keeps its cell unless another is named (a blank one's would otherwise move).
      const kept = !named && row.groupColumnId ? row.groupColumnId : undefined;
      rows[r] = { ...row, groupColumnId: kept ?? (named ?? filled[0] ?? table.columns[0]).id };
      return { value: { ...table, rows } };
    }
    case 'renameColumn': {
      const c = columnAt();
      const columns = [...table.columns];
      columns[c] = { ...columns[c], label: columnName(edit.value, `${label} → column ${c + 1}`) };
      return { value: { ...table, columns } };
    }
    case 'alignColumn': {
      const c = columnAt();
      const { align: _was, ...column } = table.columns[c];
      const align = columnAlign(edit.value, `${label} → column ${c + 1}`);
      const columns = [...table.columns];
      columns[c] = align ? { ...column, align } : column;
      return { value: { ...table, columns } };
    }
    case 'insertRow': {
      if (table.rows.length >= TABLE_LIMITS.rows) fail(`${label}: a table has at most ${TABLE_LIMITS.rows} rows.`);
      let rowId = newId('row');
      while (table.rows.some((r) => r.id === rowId)) rowId = newId('row');
      const rows = [...table.rows];
      rows.splice(index(rows.length), 0, { id: rowId, cells: cellsFor(edit.cells ?? [], table.columns, `${label} → new row`, cell) });
      return { value: { ...table, rows }, rowId };
    }
    case 'duplicateRow': {
      const r = rowAt();
      if (table.rows.length >= TABLE_LIMITS.rows) fail(`${label}: a table has at most ${TABLE_LIMITS.rows} rows.`);
      let rowId = newId('row');
      while (table.rows.some((x) => x.id === rowId)) rowId = newId('row');
      const rows = [...table.rows];
      const { groupColumnId } = rows[r];
      rows.splice(r + 1, 0, { id: rowId, cells: structuredClone(rows[r].cells), ...(groupColumnId ? { groupColumnId } : {}) });
      return { value: { ...table, rows }, rowId };
    }
    case 'removeRow': {
      const r = rowAt();
      return { value: { ...table, rows: table.rows.filter((_, i) => i !== r) } };
    }
    case 'moveRow': {
      const r = rowAt();
      if (edit.index === undefined) fail(`${label}: moveRow needs an index.`);
      return { value: { ...table, rows: moveTo(table.rows, r, edit.index) } };
    }
    case 'insertColumn': {
      if (table.columns.length >= TABLE_LIMITS.columns) fail(`${label}: a table has at most ${TABLE_LIMITS.columns} columns.`);
      let columnId = newId('col');
      while (table.columns.some((c) => c.id === columnId)) columnId = newId('col');
      const name =
        edit.value === undefined || !String(edit.value).trim()
          ? `Column ${table.columns.length + 1}`
          : columnName(edit.value, `${label} → new column`);
      const columns = [...table.columns];
      columns.splice(index(columns.length), 0, { id: columnId, label: name });
      return { value: { columns, rows: table.rows.map((r) => ({ ...r, cells: { ...r.cells, [columnId]: [] } })) }, columnId };
    }
    case 'removeColumn': {
      const c = columnAt();
      if (table.columns.length <= 1) fail(`${label}: a table needs at least one column.`);
      const id = table.columns[c].id;
      const columns = table.columns.filter((_, i) => i !== c);
      return {
        value: {
          columns,
          rows: table.rows.map((r) => {
            const cells = Object.fromEntries(Object.entries(r.cells).filter(([k]) => k !== id));
            // A group heading whose words were in the column keeps them, in the first column left.
            if (r.groupColumnId !== id) return { ...r, cells };
            return { ...r, cells: { ...cells, [columns[0].id]: r.cells[id] ?? [] }, groupColumnId: columns[0].id };
          })
        }
      };
    }
    case 'moveColumn': {
      const c = columnAt();
      if (edit.index === undefined) fail(`${label}: moveColumn needs an index.`);
      return { value: { ...table, columns: moveTo(table.columns, c, edit.index) } };
    }
    case 'importRows':
      return importRows(table, edit, label, cell);
    case 'pasteCells':
      return pasteCells(table, edit, label, cell, { row: rowAt(), column: columnAt() });
    default:
      return fail(
        `${label}: unknown table action "${String((edit as { action?: unknown }).action)}". Use one of ${TABLE_ACTIONS.join(', ')}.`
      );
  }
}

/**
 * Whether a design's tree shows its own table property `prop` in full: it hands the whole table ({ "$prop": prop }) to
 * a component that publishes it, directly or through another design. A code copy of the design (Convert to code) draws
 * the same table, so its property is marked as the design's placements had it shown: read from the copy's own tree,
 * which holds the properties the conversion adds. Static, like any code component's mark: a branch the design never
 * shows still marks the table it would show.
 */
export function designPublishesTable(state: ProjectState, def: ComponentDefinition, prop: string, seen = new Set<string>()): boolean {
  const key = JSON.stringify([def.id, prop]);
  if (!def.tree || seen.has(key)) return false;
  seen.add(key);
  for (const n of Object.values(def.tree.nodes)) {
    const placed = n?.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (n?.kind !== 'instance' || !placed) continue;
    for (const [k, v] of Object.entries(n.props ?? {})) {
      if (!isBinding(v) || !('$prop' in v) || v.$prop !== prop || v.field !== undefined) continue;
      if (placed.kind === 'code' ? publishesTable(placed, k) : designPublishesTable(state, placed, k, seen)) return true;
    }
  }
  return false;
}
