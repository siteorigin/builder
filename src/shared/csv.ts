/**
 * Comma-separated values as spreadsheets write them (RFC 4180): fields in double quotes may hold the separator, line
 * breaks and quotes written twice; lines end in CRLF, LF or CR; a leading byte order mark is no part of the first
 * field. A file written with semicolons or tabs between its fields (as spreadsheets set to some languages save it) is
 * read by the separator that splits its first row into the most fields.
 */

/** The separators a spreadsheet's file is read with, the first winning a tie. */
const SEPARATORS = [',', ';', '\t'] as const;

/** How much of a file its separator is told from: its first row, which is never longer. */
const SEPARATOR_SAMPLE = 64 * 1024;

/**
 * The separator `text`'s first row is read with as parseCsv reads it: one that leaves no quote stray in a field (a
 * quote a field only holds when another separator cut a quoted field apart) before one that does, then the one that
 * gives the most fields. A comma unless another reads the row better.
 */
export function csvSeparator(text: string): string {
  const sample = text.slice(0, SEPARATOR_SAMPLE);
  let best: string = ',';
  let score = -1;
  for (const separator of SEPARATORS) {
    let row: string[] | undefined;
    try {
      row = parseCsv(sample, { separator, max: 1 })[0];
    } catch {
      // Read with this separator, the first row never ends: it is not the file's.
    }
    if (!row) continue;
    const clean = !row.some((f) => f.includes('"'));
    const s = (clean ? 1_000_000 : 0) + row.length;
    if (s > score) {
      best = separator;
      score = s;
    }
  }
  return best;
}

/**
 * The rows of `text`, each a list of its fields as written, quotes taken off. Blank lines are no rows; `at`, when
 * given, gets each row's place as a spreadsheet numbers its rows (from 1, blank ones counted). `max` stops reading past
 * that many rows (the rest are not read). Throws on a quote left open at the end of the text, which would otherwise read
 * the rest of the file as one field, and on text after a field's closing quote, whose meaning can't be told.
 */
export function parseCsv(
  text: string,
  { separator = csvSeparator(text), max = Infinity, at }: { separator?: string; max?: number; at?: number[] } = {}
): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // Whether the field was ever in quotes, so `""` is an empty field rather than no field at all, and whether its
  // closing quote has been read, after which only a separator or the line's end may come.
  let wasQuoted = false;
  let closed = false;
  let line = 1;
  const endRow = () => {
    row.push(field);
    // A blank line is no row; a line of separators alone is one, of empty fields.
    if (row.length > 1 || row[0] !== '' || wasQuoted) {
      rows.push(row);
      at?.push(line);
    }
    row = [];
    field = '';
    wasQuoted = false;
    closed = false;
    line++;
  };
  for (let i = 0; i < src.length && rows.length < max; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (src[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === '"' && field === '' && !wasQuoted) {
      // Only a quote opening a field quotes it: one inside unquoted text (`5" tall`) is part of the text.
      quoted = true;
      wasQuoted = true;
    } else if (ch === separator) {
      row.push(field);
      field = '';
      wasQuoted = false;
      closed = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else if (closed) throw new Error(`row ${line} has text after a quoted field’s closing quote, so where that field ends can’t be told`);
    else field += ch;
  }
  if (quoted) throw new Error('a quoted field is never closed, so where its rows end can’t be told');
  if (rows.length < max && (field !== '' || row.length || wasQuoted)) endRow();
  return rows;
}

/** One field as a spreadsheet reads it back exactly: in quotes when it holds a separator, a quote, a line break or an edge space. */
function csvField(v: string): string {
  return /[",;\t\r\n]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** `rows` as a CSV file's text: comma-separated, CRLF line ends, ending in one, with a byte order mark so spreadsheets read it as UTF-8. */
export function csvText(rows: readonly (readonly string[])[]): string {
  // A row of one empty field is written in quotes: bare, it would be a blank line, which is no row.
  return `﻿${rows.map((r) => (r.length === 1 && r[0] === '' ? '""' : r.map(csvField).join(','))).join('\r\n')}\r\n`;
}
