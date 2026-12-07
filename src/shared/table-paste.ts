/**
 * Rows pasted from a spreadsheet, or read from a .csv, .tsv or Markdown file, as a list of cell texts per row for a
 * table to import (see `importRows` in engine/table.ts). Cells are the words as they are: nothing in them is read as
 * formatting.
 */
import { csvSeparator, parseCsv } from './csv';

/** How pasted text is split into cells: `lines` is one column, a row for each line. */
export type PasteFormat = 'tab' | 'comma' | 'semicolon' | 'markdown' | 'lines';

export const PASTE_FORMATS: ReadonlyArray<{ value: PasteFormat; label: string }> = [
  { value: 'tab', label: 'Tab-separated (spreadsheet cells)' },
  { value: 'comma', label: 'Comma-separated (CSV)' },
  { value: 'semicolon', label: 'Semicolon-separated' },
  { value: 'markdown', label: 'Markdown table' },
  { value: 'lines', label: 'One column, a row per line' }
];

/** The most text read at once: far more than the largest table holds. */
export const MAX_PASTE_CHARS = 512 * 1024;
/** The largest file read: that much text in whatever characters it is written in. */
export const MAX_TABLE_FILE_BYTES = 4 * MAX_PASTE_CHARS;

/** `lines` has each row's line in the text, from 1, so a problem with a row can name where it was pasted. */
export type PastedRows =
  { ok: true; format: PasteFormat; rows: string[][]; lines: number[] } | { ok: false; format: PasteFormat; message: string };

const SEPARATOR = { tab: '\t', comma: ',', semicolon: ';' } as const;

const textLines = (text: string) => text.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
/** The line numbers of `text`'s lines that have something on them. */
const textLineNumbers = (text: string) => text.split(/\r\n|\r|\n/).flatMap((l, i) => (l.trim() !== '' ? [i + 1] : []));

/** The line under a Markdown table's header: `| --- | :--: |`. Read cell by cell, so a long line costs no more than its length. */
const isDelimiterRow = (line: string) => line.includes('-') && markdownCells(line).every((c) => /^:?-+:?$/.test(c.trim()));

/** A heading, quote, list or code fence, which ends a table above it. */
const NEXT_BLOCK = /^ {0,3}(#{1,6}\s|>|```|~~~|[-*+]\s|\d{1,9}[.)]\s)/;

/** The lines of the table `text` starts with, which a blank line or the next block ends. */
function markdownLines(text: string): string[] {
  const lines = text.trim().split(/\r\n|\r|\n/);
  const end = lines.findIndex((l, i) => !l.trim() || (i > 1 && NEXT_BLOCK.test(l)));
  return end < 0 ? lines : lines.slice(0, end);
}

/** Whether `text` is a Markdown table: a row of cells with pipes, then the line that sets its header apart. */
function isMarkdown(text: string): boolean {
  const [first, second] = textLines(text);
  return !!second && first.includes('|') && second.includes('|') && isDelimiterRow(second);
}

/** A Markdown row's cells: split at each pipe not written `\|`, the pipes at its two ends being its frame. */
function markdownCells(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells.length > 1 && cells[0] === '') cells.shift();
  if (cells.length > 1 && cells[cells.length - 1] === '') cells.pop();
  return cells.map((c) => c.replace(/\\\|/g, '|'));
}

export function pasteFormat(text: string): PasteFormat {
  if (isMarkdown(text)) return 'markdown';
  const alike = (['comma', 'semicolon'] as const).filter((format) => splitsAlike(text, format));
  // A tab parts spreadsheet cells, unless every one is inside a quoted field of a file split another way.
  if (text.includes('\t')) return alike.find((format) => !text.replace(QUOTED_FIELD[format], '$1').includes('\t')) ?? 'tab';
  return preferred(text, alike) ?? 'lines';
}

/** A whole quoted field of a comma or semicolon file: what opens it, and the quote that its separator or line end follows. */
const QUOTED_FIELD = { comma: /(^|[,\r\n])"(?:[^"]|"")*"(?=[,\r\n]|$)/g, semicolon: /(^|[;\r\n])"(?:[^"]|"")*"(?=[;\r\n]|$)/g };

/** Of the formats every row agrees on, the one the first row splits into the most cells with (see csvSeparator). */
function preferred<T extends keyof typeof SEPARATOR>(text: string, alike: T[]): T | undefined {
  const separator = csvSeparator(text);
  return alike.find((format) => SEPARATOR[format] === separator) ?? alike[0];
}

/**
 * Whether two rows or more of `text` split into the same number of cells, more than one, with this separator. Empty
 * cells past the header's last name, as spreadsheets leave them, are not counted.
 */
function splitsAlike(text: string, format: keyof typeof SEPARATOR): boolean {
  try {
    const rows = parseCsv(text, { separator: SEPARATOR[format], max: 200 });
    let width = rows[0]?.length ?? 0;
    while (width && !rows[0][width - 1].trim()) width--;
    return rows.length > 1 && width > 1 && rows.every((r) => r.length >= width && r.slice(width).every((c) => !c.trim()));
  } catch {
    // Not quoted as a file with this separator would be.
    return false;
  }
}

/** What parts the cells of a .csv file: a comma, or the semicolon or tab some spreadsheets save one with. */
export function csvFileFormat(text: string): PasteFormat {
  // The one every row agrees on, before what the first row alone suggests.
  const alike = preferred(
    text,
    (['comma', 'semicolon', 'tab'] as const).filter((format) => splitsAlike(text, format))
  );
  if (alike) return alike;
  const separator = csvSeparator(text);
  return separator === ';' ? 'semicolon' : separator === '\t' ? 'tab' : 'comma';
}

/** One cell as a table holds it: one line, without the space around it. */
const tidy = (cell: string) =>
  cell
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');

/**
 * The rows of `text` read as `format` (chosen from the text when not given). Rows with nothing in them are left out.
 * At most `max` rows are read, so a caller asking for one more than it takes can tell there are too many.
 */
export function readPastedRows(text: string, chosen?: PasteFormat, max = Infinity): PastedRows {
  // Refused before anything reads it through.
  if (text.length > MAX_PASTE_CHARS)
    return { ok: false, format: chosen ?? 'lines', message: 'That is more text than a table can hold. Paste fewer rows.' };
  const format = chosen ?? pasteFormat(text);
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let rows: string[][];
  let at: number[] = [];
  if (format === 'lines') ((rows = textLines(src).map((l) => [l])), (at = textLineNumbers(src)));
  else if (format === 'markdown') {
    // Counted from the table's first line, past any blank lines before it.
    const skipped = src.slice(0, src.length - src.trimStart().length).split(/\r\n|\r|\n/).length - 1;
    const lines = markdownLines(src)
      .map((l, i) => ({ l, n: skipped + i + 1 }))
      .filter(({ l }, i) => !(i === 1 && isDelimiterRow(l)));
    rows = lines.map(({ l }) => markdownCells(l));
    at = lines.map(({ n }) => n);
  } else {
    try {
      rows = parseCsv(src, { separator: SEPARATOR[format], at });
    } catch (e) {
      // Tabs part cells whatever the quotes around them say: a spreadsheet copies `"Best" seller` as it is.
      if (format !== 'tab') return { ok: false, format, message: `These rows can’t be read: ${(e as Error).message}.` };
      rows = textLines(src).map((l) => l.split('\t'));
      at = textLineNumbers(src);
    }
  }
  const out: string[][] = [];
  const lines: number[] = [];
  for (const [i, row] of rows.entries()) {
    const cells = row.map(tidy);
    // A spreadsheet's empty cells past the last column: the table fills in any a row is short of.
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (cells.length) (out.push(cells), lines.push(at[i] ?? i + 1));
    if (out.length >= max) break;
  }
  return { ok: true, format, rows: out, lines };
}

/**
 * Text pasted into one cell of a table, read as the block of cells it spreads over from there (issue #4127): one row
 * per line, cells parted by tabs as a spreadsheet copies them, each one line. A line left empty inside the block is an
 * empty cell, so the rows under it stay in their places. Null when the text is one value (no tab, one line,
 * whatever line break a spreadsheet adds after it), which goes into the cell as it always has.
 */
export function readPastedBlock(text: string): string[][] | null {
  const src = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/[\r\n]+$/, '');
  if (!src.includes('\t') && !/[\r\n]/.test(src)) return null;
  let rows: string[][];
  try {
    // Quotes as a spreadsheet writes them around a cell with a line break or a tab in it.
    const at: number[] = [];
    const read = parseCsv(src, { separator: '\t', at });
    rows = [];
    for (const [i, row] of read.entries()) {
      // An empty line is an empty cell, as a spreadsheet copies one from a single column.
      if (i > 0) for (let n = at[i - 1] + 1; n < at[i]; n++) rows.push(['']);
      rows.push(row);
    }
  } catch {
    // Tabs part cells whatever the quotes around them say: a spreadsheet copies `"Best" seller` as it is.
    rows = src.split(/\r\n|\r|\n/).map((l) => l.split('\t'));
    while (rows.length && !rows[0].some((c) => c.trim())) rows.shift();
  }
  const block = rows.map((r) => r.map(tidy));
  // Nothing but spaces after the last cells is no row to clear.
  while (block.length > 1 && block[block.length - 1].every((c) => !c)) block.pop();
  while (block.length > 1 && block[0].every((c) => !c)) block.shift();
  return block.length && (block.length > 1 || block[0].length > 1) ? block : null;
}
