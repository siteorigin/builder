/**
 * A Google Sheet or a CSV file on the web as an external source (#4556): the address a link the author pastes is read
 * at, and what the dialog says about a sheet's columns before it is connected. A Google Sheet is read as the CSV file
 * Google exports it as, so every way Google writes a link to one (the editor's, a share link, a published page) is
 * turned into the address of that export, keeping the tab (`gid`) the link names.
 */
import { csvSeparator, parseCsv } from './csv';
import { isLocalHostname } from './local-address';
import { isPath } from './source-paths';
import type { SourceMapping } from './types';

/** Google's address for its spreadsheets. */
const GOOGLE_HOST = 'docs.google.com';
/** A spreadsheet's ID, or a published one's (`2PACX-…`), as Google writes them in its links. */
const SHEET_ID = /^[A-Za-z0-9_-]{10,200}$/;
/** A tab's number, as a link names it. */
const GID = /^\d{1,12}$/;

/** An IPv4 address on this computer or a private network, as a link writes it. */
const PRIVATE_V4 = /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
/** An IPv6 address on this computer or a private network: unspecified, loopback, unique local or link-local. */
const PRIVATE_V6 = /^\[(?:::1?\]|f[cd]|fe[89ab])/i;

/**
 * Whether a link's host is this computer or a private network by how it is written: a sync checks what every name
 * resolves to as well (safe-fetch), so this only says so before anything is asked.
 */
function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  return (
    isLocalHostname(h) ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan') ||
    h.endsWith('.home.arpa') ||
    (!h.includes('.') && !h.startsWith('[')) ||
    (/^\d+\.\d+\.\d+\.\d+$/.test(h) && PRIVATE_V4.test(h)) ||
    PRIVATE_V6.test(h)
  );
}

export type CsvLink = { ok: true; url: string; google: boolean } | { ok: false; problem: string };

/**
 * The tab a Google link names: in its query (`?gid=`) or after its `#` (`#gid=`, as the editor writes it), or false
 * when the two name different tabs, so which one is meant can't be told.
 */
function linkGid(u: URL): string | null | false {
  const q = u.searchParams.get('gid');
  const hash = new URLSearchParams(u.hash.replace(/^#/, '')).get('gid');
  const query = q !== null && GID.test(q) ? q : null;
  const after = hash !== null && GID.test(hash) ? hash : null;
  if (query !== null && after !== null && query !== after) return false;
  return query ?? after;
}

/**
 * The address a link to a Google Sheet or a CSV or TSV file is read at, or why it can't be. Any Google Sheets link (the
 * editor's `…/edit#gid=…`, `/view`, `/htmlview`, a share link, an account's `/u/1/…`, the export itself) becomes its
 * CSV export, `…/export?format=csv&gid=…`; a published sheet's (`/d/e/2PACX-…/pubhtml`) becomes its published CSV,
 * `…/pub?output=csv`. A tab-separated export or a chart query (`gviz/tq?tqx=out:csv`) stays as it is. Any other
 * `https://` address is read as given, without the `#` part, which a server never reads.
 */
export function csvLink(input: string): CsvLink {
  const text = input.trim();
  if (!text) return { ok: false, problem: 'Paste the link to a Google Sheet or a CSV file.' };
  if (text.length > 2048) return { ok: false, problem: 'The link is too long.' };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, problem: 'The link can’t be read. Paste the whole address, starting with https://.' };
  }
  if (u.protocol === 'http:')
    return { ok: false, problem: 'The link must start with https://, so what it sends can’t be changed on the way.' };
  if (u.protocol !== 'https:') return { ok: false, problem: 'The link isn’t a web address. Paste one starting with https://.' };
  if (u.username || u.password) return { ok: false, problem: 'The link holds a user name or password. Remove it, then paste it again.' };
  if (isPrivateHost(u.hostname))
    return { ok: false, problem: 'The link leads to this computer or a private network. Use a link anyone on the web can open.' };
  if (u.hostname.toLowerCase() !== GOOGLE_HOST || !/^\/spreadsheets\//.test(u.pathname)) {
    u.hash = '';
    return { ok: true, url: u.href, google: false };
  }
  // An account's own view of a sheet (`/spreadsheets/u/1/d/…`) is the same sheet.
  const steps = u.pathname
    .replace(/^\/spreadsheets\/u\/\d+\//, '/spreadsheets/')
    .split('/')
    .filter(Boolean);
  const gid = linkGid(u);
  if (gid === false)
    return { ok: false, problem: 'The link names two different tabs of the sheet. Open the tab to read, then copy its link again.' };
  const notASheet = {
    ok: false as const,
    problem: 'The link isn’t to a Google Sheet. Open the sheet, choose Share, and copy its link.'
  };
  if (steps[1] !== 'd') return notASheet;
  // A sheet published to the web (`/d/e/2PACX-…/pubhtml`, or an older one's `/d/{ID}/pubhtml`): its own address, read
  // as CSV, one tab when the link names one.
  const published = steps[2] === 'e' ? steps.slice(2, 4) : steps[3] === 'pubhtml' || steps[3] === 'pub' ? steps.slice(2, 3) : null;
  if (published) {
    const id = published[published.length - 1];
    if (!id || !SHEET_ID.test(id)) return notASheet;
    const out = new URL(`https://${GOOGLE_HOST}/spreadsheets/d/${published.join('/')}/pub`);
    if (gid !== null) {
      out.searchParams.set('gid', gid);
      out.searchParams.set('single', 'true');
    }
    out.searchParams.set('output', u.searchParams.get('output') === 'tsv' ? 'tsv' : 'csv');
    return { ok: true, url: out.href, google: true };
  }
  const id = steps[2];
  if (!id || !SHEET_ID.test(id)) return notASheet;
  // A chart query already asks for CSV (or not, which its own settings say): it is read as written.
  if (steps[3] === 'gviz') {
    // A tab named only after the `#` is put where the query reads it.
    // Added to the query as written, so the rest of it is sent as it was.
    if (gid !== null && !u.searchParams.get('gid')) {
      const rest = u.search
        .slice(1)
        .split('&')
        .filter((p) => p && p !== 'gid' && p !== 'gid=');
      u.search = `?${[...rest, `gid=${gid}`].join('&')}`;
    }
    u.hash = '';
    return { ok: true, url: u.href, google: true };
  }
  const out = new URL(`https://${GOOGLE_HOST}/spreadsheets/d/${id}/export`);
  out.searchParams.set('format', steps[3] === 'export' && u.searchParams.get('format') === 'tsv' ? 'tsv' : 'csv');
  if (gid !== null) out.searchParams.set('gid', gid);
  return { ok: true, url: out.href, google: true };
}

/** Whether an address is one of Google's for its spreadsheets, as csvLink writes them. */
export const isGoogleSheetUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase() === GOOGLE_HOST && u.pathname.startsWith('/spreadsheets/');
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Its table
// ---------------------------------------------------------------------------

/** What the cells of a column hold, as the dialog says it before the sheet is connected. */
export type ColumnType = 'number' | 'boolean' | 'date' | 'url' | 'email' | 'text' | 'empty';

/** Each kind of column in words. */
export const COLUMN_TYPE_WORDS: Readonly<Record<ColumnType, string>> = {
  number: 'Numbers',
  boolean: 'True or false',
  date: 'Dates',
  url: 'Web addresses',
  email: 'Email addresses',
  text: 'Text',
  empty: 'Empty'
};

/** The separators a table is read with, and each in words. */
export type TableDelimiter = ',' | ';' | '\t';
export const DELIMITER_WORDS: Readonly<Record<TableDelimiter, string>> = { ',': 'Commas', ';': 'Semicolons', '\t': 'Tabs' };

export interface SourceTableColumn {
  /** Its name, as the header row writes it. */
  label: string;
  /** Where a mapping reads it in each record: its name, or one made from it that a path can name (columnPath). */
  path: string;
  type: ColumnType;
}

/** A sheet's table as its Test read it (#4556): what the dialog shows before the author chooses its columns. */
export interface SourceTable {
  delimiter: TableDelimiter;
  /** The row that names the columns, as a spreadsheet numbers it. */
  headerRow: number;
  /** How many rows of records are under it. */
  rows: number;
  columns: SourceTableColumn[];
}

/** The most columns a sheet's records have, as a collection's import takes. */
export const MAX_TABLE_COLUMNS = 128;
/** The longest a column's name is. */
const MAX_COLUMN_NAME = 100;
/** The longest a column's path is, its characters written out: what a mapping the assistant writes may hold. */
const MAX_COLUMN_PATH = 200;

/** Why a table can't be read as records, in words for the author; `tooLarge` when it is only too big. */
export class TableError extends Error {
  constructor(
    message: string,
    public readonly tooLarge = false
  ) {
    super(message);
  }
}

/**
 * Where a column named `label` is read from in a record: its name, when a path reads exactly it; else its name with each
 * dot, bracket and percent sign written as an address writes it (`Store.ID` is `Store%2EID`), and one that is only
 * digits (which a path reads as a place in a list) after a percent sign (`007` is `%007`). Made from the name alone, so
 * a column keeps its mapping when columns are moved around; and no two names make one path, so a column renamed is
 * never read in place of another.
 */
export function columnPath(label: string): string {
  if (/^\d+$/.test(label)) return `%${label}`;
  // A line break in a name (a header wrapped onto two lines) is written out too, so a path is typed on one line.
  return label.replace(/[%.[\]\x00-\x1f\x7f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:$|[Tt ]\d{2}:\d{2})/;
const URL_CELL = /^https?:\/\/\S+$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What the cells of a column hold, by every one that isn't blank: one kind they all are, or text. */
export function columnType(cells: readonly (string | undefined)[]): ColumnType {
  const given = cells.flatMap((c) => (c !== undefined && c.trim() ? [c.trim()] : []));
  if (!given.length) return 'empty';
  const all = (test: (c: string) => boolean) => given.every(test);
  if (all((c) => /^(?:true|false)$/i.test(c))) return 'boolean';
  if (all((c) => NUMBER.test(c))) return 'number';
  if (all((c) => DATE.test(c))) return 'date';
  if (all((c) => URL_CELL.test(c))) return 'url';
  if (all((c) => EMAIL.test(c))) return 'email';
  return 'text';
}

/**
 * The records of a sheet's text and the table they are read from: its first row that isn't blank names the columns,
 * and each row under it is a record of its cells by column (`path`), as text; a cell a short row leaves out is not in
 * its record. Read with `separator` when the address says what it is (a TSV export), else by the one its first row
 * reads best with. Throws a TableError when the table can't be read as records, or has more than `maxRows` of them.
 */
export function readSourceTable(
  text: string,
  { separator, maxRows }: { separator?: TableDelimiter; maxRows: number }
): { table: SourceTable; records: Record<string, string>[] } {
  const delimiter = (separator ?? csvSeparator(text)) as TableDelimiter;
  const at: number[] = [];
  let rows: string[][];
  try {
    // One past the most taken, so a sheet with more says so rather than losing its last rows.
    rows = parseCsv(text, { separator: delimiter, max: maxRows + 2, at });
  } catch (e) {
    throw new TableError(`it can’t be read as a table: ${(e as Error).message}`);
  }
  if (!rows.length) throw new TableError('it is empty: its first row must name the columns, and each row under it is one entry');
  const [header, ...data] = rows;
  if (data.length > maxRows) throw new TableError(`it has more than ${maxRows.toLocaleString('en')} rows of entries`, true);
  // Columns a spreadsheet left at the end with no name and nothing in them are no columns.
  let width = header.length;
  while (width > 0 && !header[width - 1].trim() && data.every((r) => !(r[width - 1] ?? '').trim())) width--;
  if (!width) throw new TableError('its first row names no columns');
  if (width > MAX_TABLE_COLUMNS)
    throw new TableError(`it has ${width} columns: a source reads at most ${MAX_TABLE_COLUMNS}. Remove the columns it doesn’t need`);
  const labels = header.slice(0, width).map((h) => h.trim());
  // Columns are named by their places in what is said: a name may hold anything, and is never cut short in words.
  const places = new Map<string, number>();
  const columns = labels.map((label, i) => {
    if (!label) throw new TableError(`column ${i + 1} has no name in row ${at[0]}: name every column`);
    const path = columnPath(label);
    if (label.length > MAX_COLUMN_NAME || path.length > MAX_COLUMN_PATH)
      throw new TableError(
        `the name of column ${i + 1} is too long: keep it to ${MAX_COLUMN_NAME} characters at most, fewer where it holds . [ ] or %`
      );
    const other = places.get(path);
    if (other !== undefined)
      throw new TableError(`two columns are named alike, columns ${other + 1} and ${i + 1}: give each column its own name`);
    places.set(path, i);
    return { label, path };
  });
  const records = data.map((row, i) => {
    // Cells past the last column would be lost: refused, unless they are empty.
    if (row.length > width && row.slice(width).some((c) => c.trim()))
      throw new TableError(`row ${at[i + 1]} has more cells than row ${at[0]} names columns: give every column a name`);
    return Object.fromEntries(columns.flatMap((c, n) => (n < row.length ? [[c.path, row[n]] as const] : [])));
  });
  return {
    table: {
      delimiter,
      headerRow: at[0],
      rows: records.length,
      columns: columns.map((c, n) => ({ ...c, type: columnType(data.map((r) => r[n])) }))
    },
    records
  };
}

/** Whether `v` is a table as a Test reports one: checked again where the worker's word is taken. */
export function isSourceTable(v: unknown, maxRows: number): v is SourceTable {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const t = v as Partial<SourceTable>;
  const whole = (n: unknown, min: number, max: number) => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
  return (
    typeof t.delimiter === 'string' &&
    Object.hasOwn(DELIMITER_WORDS, t.delimiter) &&
    whole(t.headerRow, 1, Number.MAX_SAFE_INTEGER) &&
    whole(t.rows, 0, maxRows) &&
    Array.isArray(t.columns) &&
    whole(t.columns.length, 1, MAX_TABLE_COLUMNS) &&
    // Each column's path is its name's own, and no two are one.
    new Set(t.columns.map((c: unknown) => (c as SourceTableColumn | null)?.path)).size === t.columns.length &&
    t.columns.every(
      (c: unknown) =>
        !!c &&
        typeof c === 'object' &&
        typeof (c as SourceTableColumn).label === 'string' &&
        !!(c as SourceTableColumn).label.trim() &&
        (c as SourceTableColumn).label.length <= MAX_COLUMN_NAME &&
        isPath((c as SourceTableColumn).path) &&
        (c as SourceTableColumn).path.length <= MAX_COLUMN_PATH &&
        (c as SourceTableColumn).path === columnPath((c as SourceTableColumn).label) &&
        typeof (c as SourceTableColumn).type === 'string' &&
        Object.hasOwn(COLUMN_TYPE_WORDS, (c as SourceTableColumn).type)
    )
  );
}

/** A table as it is passed on: its own copy, with nothing but what a table holds. */
export const copyTable = (t: SourceTable): SourceTable => ({
  delimiter: t.delimiter,
  headerRow: t.headerRow,
  rows: t.rows,
  columns: t.columns.map((c) => ({ label: c.label, path: c.path, type: c.type }))
});

/**
 * The first column a sheet's mapping reads that its table doesn't have, or null: every column the author chose
 * (`own`), and the ID and title an entry can't be without, read where the mapping says (`effective`). A column renamed
 * or removed is said, never read as blank cells, nor (in a sheet with only its header row) as every record removed.
 */
export function missingColumn(table: SourceTable, own: SourceMapping | undefined, effective: SourceMapping): string | null {
  const columns = new Set(table.columns.map((c) => c.path));
  const read = [
    effective.externalId,
    effective.title,
    ...Object.entries(own ?? {}).flatMap(([k, v]) =>
      k === 'bodyFormat' ? [] : typeof v === 'string' ? [v] : k === 'terms' ? Object.values(v ?? {}) : []
    ),
    ...Object.values(own?.values ?? {}).flatMap((v) => (typeof v === 'string' ? [v] : [v.path]))
  ];
  for (const path of read) if (typeof path === 'string' && path.trim() && !columns.has(path.trim())) return path.trim();
  return null;
}
