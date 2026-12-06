/**
 * What a file or folder given to Import is (#3695), told from what it holds, never from its name or from where Import
 * was opened: a WordPress export, a folder of Markdown posts, or a spreadsheet or JSON file of records, each then read
 * whole by its own import, with its own limits and errors; or something else, named so the author knows what it looks
 * like. Only the start of a file (SNIFF_BYTES), a ZIP file's list of contents or a folder's top is looked at here.
 * A format Import comes to take later is one more kind told apart here, not one more menu item.
 */
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { csvSeparator, parseCsv } from '@shared/csv';
import type { RecordFormat } from '@shared/record-table';
import { MANIFEST, ZipError, classifyZip, readZipEntries } from './unzip';
import { openZipArchive } from './zip-members';
import { openRegularFile } from './regular-file';

export type ImportKind =
  | { kind: 'wordpress' }
  | { kind: 'markdown' }
  | { kind: 'records'; format: RecordFormat }
  /**
   * Something Import takes none of. `looks`: a sentence saying what it looks like (“notes.pdf” looks like a PDF.);
   * `instead`: what to do with it instead, when something else takes it.
   */
  | { kind: 'other'; looks: string; instead?: string };

/** How much of a file is read to tell what it is. A WordPress export says so in its first lines. */
export const SNIFF_BYTES = 256 * 1024;

/** A spreadsheet's file read with one column only when it names a column every collection has (or quotes its name). */
const ONE_COLUMN = /^(?:title|name|slug)$/i;
/** A column's name as a spreadsheet's header gives it: a word or three ("code", "First name"), not a clause of prose. */
const COLUMN_NAME = /^[\p{L}\p{M}\p{N}\p{Sc}_#%&'()./:-]+(?: [\p{L}\p{M}\p{N}\p{Sc}_#%&'()./:-]+){0,2}$/u;
/** The longest a spreadsheet's column name is taken to be: a first line of longer fields is prose, not a header. */
const MAX_HEADER_FIELD = 200;

/** Open Project in the File menu, as each platform names the one that takes a project folder. */
const openFolderCommand = (platform: NodeJS.Platform) => (platform === 'darwin' ? 'File › Open Project…' : 'File › Open Project Folder…');

/** A file's name in a message. */
const quoted = (path: string) => `“${basename(path)}”`;

/**
 * The first `max` bytes of the regular file at `path` (fewer when it is shorter), opened as the imports read it: never
 * through a link, and never held up by something put in its place that is not a file.
 */
async function head(path: string, max: number): Promise<Buffer> {
  const { handle, stat } = await openRegularFile(path);
  try {
    const buf = Buffer.alloc(Math.min(max, stat.size));
    let read = 0;
    for (let n = -1; n !== 0 && read < buf.length; read += n) n = (await handle.read(buf, read, buf.length - read, read)).bytesRead;
    return buf.subarray(0, read);
  } finally {
    await handle.close();
  }
}

const startsWith = (bytes: Buffer, ...sig: number[]) => sig.every((b, i) => bytes[i] === b);
const ascii = (bytes: Buffer, at: number, text: string) => bytes.subarray(at, at + text.length).toString('latin1') === text;

/**
 * What the file or folder at `path` is, for Import. Throws only when it can't be looked at (gone, or not readable),
 * with the system's own reason.
 */
export async function identifyImport(path: string, platform: NodeJS.Platform = process.platform): Promise<ImportKind> {
  const name = quoted(path);
  const stat = await fs.stat(path);
  if (stat.isDirectory()) {
    // A project's own folder, whatever else is in it (Markdown notes, say), is opened, not imported.
    if ((await fs.stat(join(path, MANIFEST)).catch(() => null))?.isFile()) return { kind: 'other', looks: `${name} is a SiteOrigin Builder project folder.`, instead: `To open it, choose ${openFolderCommand(platform)}` };
    // Any other folder is read for Markdown posts, where a site keeps them; one without says so as it is read.
    return { kind: 'markdown' };
  }
  if (!stat.isFile()) return { kind: 'other', looks: `${name} isn’t a file or a folder.` };
  const bytes = await head(path, SNIFF_BYTES);
  if (!bytes.length) return { kind: 'other', looks: `${name} is empty.` };
  return (await binaryKind(path, bytes)) ?? textKind(path, bytes);
}

/** What a file is by the bytes it starts with, for the formats that say so; null for text, or anything else. */
async function binaryKind(path: string, bytes: Buffer): Promise<ImportKind | null> {
  const name = quoted(path);
  // A ZIP file (an empty one, or one of several parts, too): a project, a website, or an Office document are told by
  // the files they list. Nothing in it is extracted.
  if (startsWith(bytes, 0x50, 0x4b) && (startsWith(bytes.subarray(2), 0x03, 0x04) || startsWith(bytes.subarray(2), 0x05, 0x06) || startsWith(bytes.subarray(2), 0x07, 0x08))) return zipKind(path);
  if (startsWith(bytes, 0x1f, 0x8b)) return { kind: 'other', looks: `${name} is a compressed (gzip) file.`, instead: 'Extract it with your computer’s own tools, then import what it holds.' };
  if (ascii(bytes, 0, '%PDF-')) return { kind: 'other', looks: `${name} looks like a PDF document.`, instead: 'A PDF for visitors to download is added in Assets.' };
  const picture =
    startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) ||
    startsWith(bytes, 0xff, 0xd8, 0xff) ||
    ascii(bytes, 0, 'GIF8') ||
    (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) ||
    (ascii(bytes, 4, 'ftyp') && /^(?:avif|avis|heic|heix|mif1)$/.test(bytes.subarray(8, 12).toString('latin1')));
  if (picture) return { kind: 'other', looks: `${name} looks like a picture.`, instead: 'Pictures are added in Assets.' };
  return null;
}

/** Whether the ZIP file at `path` lists whole by the reader that takes large and ZIP64 archives. */
async function listsWhole(path: string): Promise<boolean> {
  try {
    await (await openZipArchive(path)).close();
    return true;
  } catch {
    return false;
  }
}

/** What a ZIP file holds, by its list of contents. */
async function zipKind(path: string): Promise<ImportKind> {
  const name = quoted(path);
  let entries: Awaited<ReturnType<typeof readZipEntries>>;
  try {
    entries = await readZipEntries(path);
  } catch (e) {
    // The system's own reasons (gone, not allowed) are said as for any file; a ZIP file that can't be listed is one.
    if (!(e instanceof ZipError)) throw e;
    // An archive too large for the classic list (ZIP64) is whole, though not one a project is read from.
    if (/damaged or incomplete/.test(e.message) && !(await listsWhole(path))) return { kind: 'other', looks: `${name} is a ZIP file that is damaged or incomplete.` };
    return { kind: 'other', looks: `${name} is a ZIP file${/password-protected/.test(e.message) ? ' protected by a password' : ''}.`, instead: 'Extract it with your computer’s own tools, then import the export or folder it holds.' };
  }
  const contents = classifyZip(entries);
  if (contents.kind === 'project') {
    // Open Project takes a project's ZIP file by its name: one renamed is named again first.
    const rename = /\.zip$/i.test(path) ? '' : ' Rename it to end in .zip first.';
    return { kind: 'other', looks: `${name} is a SiteOrigin Builder project ZIP file.`, instead: `To open it, choose File › Open Project….${rename}` };
  }
  if (contents.kind === 'website') return { kind: 'other', looks: `${name} holds a finished website, which can’t be edited or imported.`, instead: 'Ask whoever made it for the editable project.' };
  const files = new Set(entries.filter((e) => !e.directory).map((e) => e.path));
  if (files.has('[Content_Types].xml') && files.has('xl/workbook.xml'))
    return { kind: 'other', looks: `${name} looks like an Excel workbook.`, instead: 'In the spreadsheet, save it as “CSV UTF-8”, then import that file.' };
  if (files.has('[Content_Types].xml') && files.has('word/document.xml')) return { kind: 'other', looks: `${name} looks like a Word document.` };
  return { kind: 'other', looks: `${name} is a ZIP file.`, instead: 'Extract it with your computer’s own tools, then import the export or folder it holds.' };
}

/** The start of a file read as text: UTF-16 when its byte order mark says so, otherwise UTF-8; null when it is neither. */
function decodeHead(bytes: Buffer): string | null {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  // A character cut off at the end of the sample is no sign of anything: it is read as a replacement character.
  const text = new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
  // Text, in any encoding a spreadsheet or editor saves, has no NUL characters; other files almost always do.
  if (text.includes('\u0000')) return null;
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** WordPress's own export: an RSS document naming the export's version, or its namespace, at its start. */
const WXR_VERSION = /<wp:wxr_version\b/;
const WXR_NAMESPACE = /\sxmlns:wp\s*=\s*["']https?:\/\/wordpress\.org\/export\//;
/** A database's dump, by the comment its tool starts it with, or the statement it starts with once its comments end. */
const SQL_DUMP = /^(?:--|#|\/\*)[^\n]*\b(?:mysql|mariadb|postgresql database|phpmyadmin sql)\s+dump\b/im;
const SQL_STATEMENT = /^(?:(?:create\s+table|insert\s+into|drop\s+table(?:\s+if\s+exists)?|lock\s+tables|begin\s+transaction)\b|pragma\s+\w|set\s+names\s+['"\w]|set\s+(?:sql_mode|statement_timeout|lock_timeout|client_encoding|standard_conforming_strings)(?:\s*=|\s+to\b))/i;
/** The text after any comments and blank lines it starts with, as SQL writes them. */
const afterSqlComments = (text: string) => text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[^]*?\*\/;?)*/, '');
/**
 * A post's own settings at the top of its text, as the Markdown import reads them: YAML (closed by --- or ...), or
 * Eleventy's JavaScript or JSON, between --- lines; or Hugo's TOML between +++ lines. Empty ones too.
 */
const FRONT_MATTER = /^(?:---(?:[ \t]*(?:js|javascript|json))?[ \t]*\r?\n(?:[^]*?\r?\n)??(?:---|\.\.\.)|\+\+\+[ \t]*\r?\n(?:[^]*?\r?\n)??\+\+\+)[ \t]*(?:\r?\n|$)/;
/** The start of a JSON document of records: an array (of anything JSON holds) or an object (of named values). */
const JSON_START = /^(?:\[\s*(?:[[{"\]\-\d]|true\b|false\b|null\b)|\{\s*["}])/;

/** What a file of text is, by how it starts. */
function textKind(path: string, bytes: Buffer): ImportKind {
  const name = quoted(path);
  const text = decodeHead(bytes);
  if (text === null) return { kind: 'other', looks: `What ${name} holds can’t be told: it isn’t a file Import reads.` };
  const start = text.trimStart();
  if (start.startsWith('<')) {
    const markup = start.slice(0, SNIFF_BYTES);
    // Its markup is only looked at, never parsed: the export's reader checks it whole, and says what is wrong with it.
    if (/<rss\b/i.test(markup) && (WXR_VERSION.test(markup) || WXR_NAMESPACE.test(markup))) return { kind: 'wordpress' };
    if (/<!doctype\s+html\b|<html\b/i.test(markup)) return { kind: 'other', looks: `${name} looks like a web page (HTML).` };
    if (/<svg\b/i.test(markup)) return { kind: 'other', looks: `${name} looks like a picture.`, instead: 'Pictures are added in Assets.' };
    if (/<rss\b|<feed\b/i.test(markup)) return { kind: 'other', looks: `${name} looks like a news feed, not a WordPress export.`, instead: WORDPRESS_EXPORT };
    return { kind: 'other', looks: `${name} looks like an XML file, but not a WordPress export.`, instead: WORDPRESS_EXPORT };
  }
  if (JSON_START.test(start)) {
    // A project's own settings file is opened with its project, not imported as records.
    if (basename(path) === MANIFEST && start.startsWith('{')) return { kind: 'other', looks: `${name} belongs to a SiteOrigin Builder project.`, instead: 'To open the project, choose File › Open Project….' };
    return { kind: 'records', format: 'json' };
  }
  if (SQL_DUMP.test(start.slice(0, 4096)) || SQL_STATEMENT.test(afterSqlComments(start.slice(0, 16 * 1024)))) return { kind: 'other', looks: `${name} looks like a database dump (SQL).`, instead: `Import can’t read one. ${WORDPRESS_EXPORT}` };
  // A post's own settings at its top (YAML, or Hugo's TOML) closed further down, or a Markdown file's name, once its
  // text says nothing else.
  if (FRONT_MATTER.test(start) || /\.mdx?$/i.test(path)) return { kind: 'other', looks: `${name} looks like a single Markdown post.`, instead: 'Markdown posts come in as a folder: choose the folder that holds it.' };
  // A spreadsheet's rows, or text saved as one (its name says so), which the records import reads, or says why it can't.
  if (isSpreadsheet(start) || /\.(?:csv|tsv)$/i.test(path)) return { kind: 'records', format: 'csv' };
  return { kind: 'other', looks: `${name} looks like a file of plain text.` };
}

const WORDPRESS_EXPORT = 'To import a WordPress site, choose Tools → Export in WordPress and import the file it saves.';

/**
 * Whether text reads as a spreadsheet's rows (CSV, or semicolons or tabs between fields): a first row of column names
 * as the records import reads it, of two or more, with the next row (when there is one) as many fields as it, as a
 * spreadsheet saves each; or one column, quoted or naming a column every collection has.
 */
function isSpreadsheet(text: string): boolean {
  let rows: string[][];
  try {
    rows = parseCsv(text, { separator: csvSeparator(text), max: 2 });
  } catch {
    return false;
  }
  const [header, next] = rows;
  if (!header || header.some((f) => f.length > MAX_HEADER_FIELD || /[\r\n]/.test(f))) return false;
  // A spreadsheet saves every row as wide as its header; a hand-made one may leave a row's last cells off, which its
  // header naming a column every collection has makes plain.
  if (header.length >= 2) return !next || next.length === header.length || (next.length < header.length && header.some((f) => ONE_COLUMN.test(f.trim())) && header.every((f) => COLUMN_NAME.test(f.trim())));
  return text.startsWith('"') || ONE_COLUMN.test(header[0].trim());
}
