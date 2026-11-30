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

export type PastedRows = { ok: true; format: PasteFormat; rows: string[][] } | { ok: false; format: PasteFormat; message: string };

const SEPARATOR = { tab: '\t', comma: ',', semicolon: ';' } as const;

/** The line under a Markdown table's header: `| --- | :--: |`. */
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const textLines = (text: string) => text.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');

/** The lines of the table `text` starts with: it ends at a blank line or one without a pipe. */
function markdownLines(text: string): string[] {
  const lines = text.trim().split(/\r\n|\r|\n/);
  const end = lines.findIndex((l) => !l.includes('|'));
  return end < 0 ? lines : lines.slice(0, end);
}

/** Whether `text` is a Markdown table: a row of cells with pipes, then the line that sets its header apart. */
function isMarkdown(text: string): boolean {
  const [first, second] = textLines(text);
  return !!second && first.includes('|') && second.includes('|') && DELIMITER_ROW.test(second);
}

/** A Markdown row's cells: split at each pipe not written `\|`, the pipes at its two ends being its frame. */
function markdownCells(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells.length > 1 && cells[0] === '') cells.shift();
  if (cells.length > 1 && cells[cells.length - 1] === '') cells.pop();
  return cells.map((c) => c.replace(/\\\|/g, '|'));
}

/**
 * The format text is read as unless the author says otherwise: a Markdown table; tabs, which spreadsheets copy; commas
 * or semicolons only when two rows or more split into the same number of cells, so a list of sentences with commas in
 * them stays one column.
 */
export function pasteFormat(text: string): PasteFormat {
  if (isMarkdown(text)) return 'markdown';
  // A tab inside a CSV file's quoted field is part of that field.
  if (text.replace(QUOTED_FIELD, '$1').includes('\t')) return 'tab';
  return (['comma', 'semicolon'] as const).find((format) => splitsAlike(text, format)) ?? 'lines';
}

/** A whole quoted field of a comma or semicolon file: what opens it, and a separator or line end after its quote. */
const QUOTED_FIELD = /(^|[,;\r\n])"(?:[^"]|"")*"(?=[,;\r\n]|$)/g;

/** Whether two rows or more of `text` split into the same number of cells, more than one, with this separator. */
function splitsAlike(text: string, format: keyof typeof SEPARATOR): boolean {
  try {
    const rows = parseCsv(text, { separator: SEPARATOR[format], max: 200 });
    return rows.length > 1 && rows[0].length > 1 && rows.every((r) => r.length === rows[0].length);
  } catch {
    // Not quoted as a file with this separator would be.
    return false;
  }
}

/** What parts the cells of a .csv file: a comma, or the semicolon or tab some spreadsheets save one with. */
export function csvFileFormat(text: string): PasteFormat {
  // The one every row agrees on, before what the first row alone suggests.
  const alike = (['comma', 'semicolon', 'tab'] as const).find((format) => splitsAlike(text, format));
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
export function readPastedRows(text: string, format: PasteFormat = pasteFormat(text), max = Infinity): PastedRows {
  if (text.length > MAX_PASTE_CHARS) return { ok: false, format, message: 'That is more text than a table can hold. Paste fewer rows.' };
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let rows: string[][];
  if (format === 'lines') rows = textLines(src).map((l) => [l]);
  else if (format === 'markdown') rows = markdownLines(src).filter((l, i) => !(i === 1 && DELIMITER_ROW.test(l))).map(markdownCells);
  else {
    try {
      rows = parseCsv(src, { separator: SEPARATOR[format] });
    } catch (e) {
      // Tabs part cells whatever the quotes around them say: a spreadsheet copies `"Best" seller` as it is.
      if (format !== 'tab') return { ok: false, format, message: `These rows can’t be read: ${(e as Error).message}.` };
      rows = textLines(src).map((l) => l.split('\t'));
    }
  }
  const out: string[][] = [];
  for (const row of rows) {
    const cells = row.map(tidy);
    // A spreadsheet's empty cells past the last column: the table fills in any a row is short of.
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (cells.length) out.push(cells);
    if (out.length >= max) break;
  }
  return { ok: true, format, rows: out };
}
