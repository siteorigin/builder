/**
 * Comma-separated values as spreadsheets write them (RFC 4180): fields in double quotes may hold the separator, line
 * breaks and quotes written twice; lines end in CRLF, LF or CR; a leading byte order mark is no part of the first
 * field. A file written with semicolons or tabs between its fields (as spreadsheets set to some languages save it) is
 * read by the separator its first line uses most.
 */

/** The separators a spreadsheet's file is read with, the first winning a tie. */
const SEPARATORS = [',', ';', '\t'] as const;

/** The separator `text`'s first line uses most outside quotes: a comma unless it has none of them. */
export function csvSeparator(text: string): string {
  const counts = new Map<string, number>(SEPARATORS.map((s) => [s, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  let best: string = ',';
  for (const s of SEPARATORS) if (counts.get(s)! > counts.get(best)!) best = s;
  return best;
}

/**
 * The rows of `text`, each a list of its fields as written, quotes taken off. Blank lines are no rows. `max` stops
 * reading past that many rows (the rest are not read). Throws on a quote left open at the end of the text, which would
 * otherwise read the rest of the file as one field.
 */
export function parseCsv(text: string, { separator = csvSeparator(text), max = Infinity }: { separator?: string; max?: number } = {}): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // Whether the field was ever in quotes, so `""` is an empty field rather than no field at all.
  let wasQuoted = false;
  const endRow = () => {
    row.push(field);
    // A blank line is no row; a line of separators alone is one, of empty fields.
    if (row.length > 1 || row[0] !== '' || wasQuoted) rows.push(row);
    row = [];
    field = '';
    wasQuoted = false;
  };
  for (let i = 0; i < src.length && rows.length < max; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (src[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && field === '' && !wasQuoted) {
      // Only a quote opening a field quotes it: one inside unquoted text (`5" tall`) is part of the text.
      quoted = true;
      wasQuoted = true;
    } else if (ch === separator) {
      row.push(field);
      field = '';
      wasQuoted = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else field += ch;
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
