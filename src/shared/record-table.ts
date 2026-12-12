/**
 * A spreadsheet or JSON file of records, read as a table for importing into a collection (#1917): its columns as the
 * file names them, and each record's cells by column. A CSV file's first row names its columns; a JSON file is a list
 * of objects (or an object holding exactly one such list), whose keys are its columns. A cell a record leaves out (a
 * CSV row shorter than its header, a JSON object without the key) is `undefined`, which an import reads as not given,
 * unlike a cell left blank.
 */
import { parseCsv } from './csv';

/** The largest file a collection imports, the most records and the most columns it reads. */
export const MAX_RECORD_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_RECORD_ROWS = 1000;
export const MAX_RECORD_COLUMNS = 128;

export type RecordFormat = 'csv' | 'json';

export interface RecordTable {
  /** The file's name, as the review shows it. */
  name: string;
  format: RecordFormat;
  /** Each column's name as the file gives it (a CSV header may be blank, or the same as another's). */
  columns: string[];
  /** Each record's cells, by column: text from a CSV file, any JSON value from a JSON one, `undefined` where left out. */
  rows: unknown[][];
  /** A CSV file's records' rows as a spreadsheet numbers them (its header is row 1; blank rows are counted, never read). */
  rowNumbers?: number[];
}

/** Why a file can't be read as records: said to the author as it is. */
export class RecordFileError extends Error {}

const fail = (message: string, cause?: unknown): never => {
  throw new RecordFileError(message, cause === undefined ? undefined : { cause });
};

/** A count with its noun: "1,000 rows". */
const counted = (n: number, noun: string) => `${n.toLocaleString('en')} ${noun}${n === 1 ? '' : 's'}`;

/** A column as the review names it: its name, or its place when the file gives it none. */
export function columnName(table: Pick<RecordTable, 'columns'>, i: number): string {
  const name = table.columns[i]?.trim();
  return name ? name : `Column ${i + 1}`;
}

/** A record as the author finds it in the file: a spreadsheet's row number (its header is row 1), or a JSON record's place. */
export function recordName(table: Pick<RecordTable, 'format' | 'rowNumbers'>, i: number): string {
  return table.format === 'csv' ? `Row ${table.rowNumbers?.[i] ?? i + 2}` : `Record ${i + 1}`;
}

/** The records of a CSV file's text, named `name`. */
export function readCsvTable(name: string, text: string): RecordTable {
  let rows: string[][];
  const at: number[] = [];
  try {
    // One past the most taken, so a file with more says so rather than losing its last rows.
    rows = parseCsv(text, { max: MAX_RECORD_ROWS + 2, at });
  } catch (e) {
    return fail(`${name} can’t be read: ${(e as Error).message}.`, e);
  }
  if (!rows.length) return fail(`${name} is empty: its first row names the columns, and each row after it is one entry.`);
  // A blank first row would leave the next one, an entry, to name the columns.
  if (at[0] !== 1) fail(`${name} starts with an empty row: its first row must name the columns. Name them, then import again.`);
  const [header, ...data] = rows;
  if (header.length > MAX_RECORD_COLUMNS)
    fail(
      `${name} has ${counted(header.length, 'column')}: a collection imports at most ${MAX_RECORD_COLUMNS}. Remove the columns it doesn’t need, then import again.`
    );
  if (data.length > MAX_RECORD_ROWS)
    fail(
      `${name} has more than ${counted(MAX_RECORD_ROWS, 'row')} of entries: a collection imports at most ${MAX_RECORD_ROWS.toLocaleString('en')} at a time. Split it into smaller files.`
    );
  if (!data.length) fail(`${name} has no rows under its header: each row after the first is one entry.`);
  const out = data.map((row, i) => {
    // Cells past the header's last column would be lost: refused, unless they are empty (a separator a spreadsheet left at the end).
    if (row.length > header.length && row.slice(header.length).some((c) => c.trim()))
      fail(
        `Row ${at[i + 1]} of ${name} has more cells than its first row names columns, so where they go can’t be told. Give every column a name, then import again.`
      );
    return row.slice(0, header.length);
  });
  return { name, format: 'csv', columns: header.map((h) => h.trim()), rows: out, rowNumbers: at.slice(1, out.length + 1) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The records of a JSON file's text, named `name`: a list of objects, or an object holding exactly one list of them. */
export function readJsonTable(name: string, text: string): RecordTable {
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    return fail(`${name} isn’t JSON that can be read: ${(e as Error).message.replace(/^JSON\.parse: /, '')}.`);
  }
  let list: unknown[] | undefined;
  if (Array.isArray(data)) list = data;
  else if (isRecord(data)) {
    // The records are the one list of objects it holds: with several, which one is meant can't be told.
    const lists = Object.entries(data).filter(([, v]) => Array.isArray(v) && v.length > 0 && v.every(isRecord));
    if (lists.length > 1)
      fail(
        `${name} holds several lists of records (${lists.map(([k]) => `“${k.slice(0, 40)}”`).join(', ')}), so which one to import can’t be told. Keep only the one to import, then import again.`
      );
    list = lists[0]?.[1] as unknown[] | undefined;
  }
  if (!list) return fail(`${name} has no list of records: import a JSON file that is a list of objects, one for each entry.`);
  if (!list.length) fail(`${name} has no records: its list is empty.`);
  if (list.length > MAX_RECORD_ROWS)
    fail(
      `${name} has ${counted(list.length, 'record')}: a collection imports at most ${MAX_RECORD_ROWS.toLocaleString('en')} at a time. Split it into smaller files.`
    );
  const columns: string[] = [];
  const seen = new Set<string>();
  list.forEach((r, i) => {
    if (!isRecord(r)) fail(`Record ${i + 1} of ${name} is not an object of named values, so its entry’s details can’t be read.`);
    for (const k of Object.keys(r as Record<string, unknown>)) {
      if (seen.has(k)) continue;
      seen.add(k);
      columns.push(k);
      if (columns.length > MAX_RECORD_COLUMNS)
        fail(
          `${name}’s records have more than ${MAX_RECORD_COLUMNS} different keys: a collection imports at most ${MAX_RECORD_COLUMNS} columns. Remove the keys it doesn’t need, then import again.`
        );
    }
  });
  const rows = (list as Array<Record<string, unknown>>).map((r) => columns.map((k) => (Object.hasOwn(r, k) ? r[k] : undefined)));
  return { name, format: 'json', columns, rows };
}

/**
 * The records of a file named `name`, read as `format` (Import tells it from the file's contents, #3695), or without
 * one as its extension says: `.json` as JSON, anything else as CSV.
 */
export function readRecordTable(name: string, text: string, format?: RecordFormat): RecordTable {
  return (format ?? (/\.json$/i.test(name) ? 'json' : 'csv')) === 'json' ? readJsonTable(name, text) : readCsvTable(name, text);
}
