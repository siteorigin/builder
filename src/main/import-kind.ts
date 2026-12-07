/**
 * What a file or folder given to Import is (#3695), told from what it holds, never from its name or from where Import
 * was opened: a WordPress export (or one packed in a ZIP file with its uploads, #3702), a backup of a WordPress site
 * (Duplicator's ZIP file, #3704, or DupArchive, #3707, or All-in-One WP Migration's, #3703), a folder of Markdown
 * posts, a plain static HTML website's folder (#4562), or a spreadsheet or JSON file of records, each then read whole by
 * its own import, with its own limits and
 * errors; or something else, named so the author knows what it looks like. Only the start of a file (SNIFF_BYTES), a
 * ZIP file's list of contents or a folder's top is looked at here. A format Import comes to take later is one more
 * kind told apart here, not one more menu item.
 */
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { createGunzip } from 'node:zlib';
import { csvSeparator, parseCsv } from '@shared/csv';
import type { RecordFormat } from '@shared/record-table';
import { MANIFEST, ZipError, classifyZip, isSystemClutter } from './unzip';
import type { ZipArchive, ZipMember } from './zip-members';
import { openImportZip } from './posts-import/pictures';
import type { WordPressBackup, ZipExport } from './posts-import/source';
import { damagedBackup, duplicatorFiles, duplicatorProblem } from './posts-import/duplicator';
import { dupArchiveHeader, isDupArchive } from './dup-archive';
import { fileStamp } from './posts-import/files';
import { openRegularFile } from './regular-file';
import { isWpressHead, isWpressTail, WPRESS_HEADER } from './wpress';
import { archiveStamp } from './posts-import/files';

export type ImportKind =
  /**
   * A WordPress export (WXR), or with `dump` a WordPress database dump (`.sql`, `.sql.gz`: #3701). With `zip`, the file
   * is a ZIP file holding the export (that member) and the site's uploads (#3702), as it was when it was looked at
   * (`stamp`): the review reads that very file. With `backup`, the file is a backup of the whole site, holding its
   * database and uploads, read in place: a Duplicator backup's ZIP file (#3704) or DupArchive (#3707), or an
   * All-in-One WP Migration backup (`.wpress`, #3703).
   */
  | { kind: 'wordpress'; zip?: ZipExport; dump?: true; backup?: WordPressBackup }
  | { kind: 'markdown' }
  /**
   * A plain static HTML website's folder (#4562): its home page (`index.html`) at its top, beside its other pages,
   * stylesheets and pictures, and nothing a site generator keeps its source in. Its pages become the project's.
   */
  | { kind: 'static-site' }
  | { kind: 'records'; format: RecordFormat }
  /**
   * Something Import takes none of. `looks`: a sentence saying what it looks like (“notes.pdf” looks like a PDF.);
   * `instead`: what to do with it instead, when something else takes it. `damaged`: a ZIP file, backup or dump that is
   * damaged or cut short, told before anything is made for it (#4106).
   */
  | { kind: 'other'; looks: string; instead?: string; damaged?: true };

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
export async function readHead(path: string, max: number): Promise<Buffer> {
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

/**
 * What the regular file at `path` is as an All-in-One WP Migration backup (#3703), told by its first header and its last
 * block alone: its archiveStamp, from the very file whose header was read, and whether it ends as a whole backup does
 * (#4106); null when it isn't one. Nothing a member holds is read.
 */
async function wpressStamp(path: string): Promise<{ stamp: string; whole: boolean } | null> {
  const { handle, stat } = await openRegularFile(path);
  const readAt = async (buf: Buffer, position: number) => {
    let read = 0;
    for (let n = -1; n !== 0 && read < buf.length; read += n)
      n = (await handle.read(buf, read, buf.length - read, position + read)).bytesRead;
    return buf.subarray(0, read);
  };
  try {
    if (stat.size < WPRESS_HEADER) return null;
    if (!isWpressHead(await readAt(Buffer.alloc(WPRESS_HEADER), 0))) return null;
    const now = await handle.stat({ bigint: true });
    const size = Number(now.size);
    const whole = size >= 2 * WPRESS_HEADER && isWpressTail(await readAt(Buffer.alloc(WPRESS_HEADER), size - WPRESS_HEADER), size);
    return { stamp: archiveStamp(now), whole };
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
    if ((await fs.stat(join(path, MANIFEST)).catch(() => null))?.isFile())
      return {
        kind: 'other',
        looks: `${name} is a SiteOrigin Builder project folder.`,
        instead: `To open it, choose ${openFolderCommand(platform)}`
      };
    // A plain website's folder, by its home page at its top (#4562); any other folder is read for Markdown posts, where a
    // site keeps them, and one without says so as it is read.
    return (await staticSiteIndex(path)) !== null ? { kind: 'static-site' } : { kind: 'markdown' };
  }
  if (!stat.isFile()) return { kind: 'other', looks: `${name} isn’t a file or a folder.` };
  // An All-in-One WP Migration backup (.wpress), by its first header alone: nothing of what it holds is read before its
  // reader has said whether it can be imported (#3703).
  const wpress = await wpressStamp(path);
  // One cut short is refused here, as a ZIP file that can't be listed is, before a project is made for it (#4106).
  if (wpress && !wpress.whole)
    return {
      kind: 'other',
      looks: `${name} is an All-in-One WP Migration backup that is damaged or incomplete. Download or copy it again, then try again.`,
      damaged: true
    };
  if (wpress) return { kind: 'wordpress', backup: { format: 'wpress', stamp: wpress.stamp } };
  const bytes = await readHead(path, SNIFF_BYTES);
  if (!bytes.length) return { kind: 'other', looks: `${name} is empty.` };
  const kind = (await binaryKind(path, bytes)) ?? textKind(path, bytes);
  // A dump that plainly stops partway through a statement is refused here, before a project is made for it (#4106). A
  // gzipped one's end can't be told without unpacking all of it, and one in UTF-16 isn't looked at byte by byte: their
  // reads say what is wrong with them.
  const utf16 = startsWith(bytes, 0xff, 0xfe) || startsWith(bytes, 0xfe, 0xff);
  if (kind.kind === 'wordpress' && kind.dump && !startsWith(bytes, 0x1f, 0x8b) && !utf16 && !(await dumpEndsAt(path)))
    return {
      kind: 'other',
      looks: `${name} is a database dump that is damaged or incomplete: it stops partway through a statement. Download or copy it again, then try again.`,
      damaged: true
    };
  return kind;
}

/** Whether the dump at `path` ends as a whole one does (dumpEndsWhole), by its last DUMP_TAIL bytes alone. */
async function dumpEndsAt(path: string): Promise<boolean> {
  const { handle, stat } = await openRegularFile(path);
  try {
    const size = Number(stat.size);
    const buf = Buffer.alloc(Math.min(DUMP_TAIL, size));
    const from = size - buf.length;
    let read = 0;
    for (let n = -1; n !== 0 && read < buf.length; read += n) n = (await handle.read(buf, read, buf.length - read, from + read)).bytesRead;
    return dumpEndsWhole(buf.subarray(0, read), from === 0);
  } finally {
    await handle.close();
  }
}

/**
 * How much of a dump's end is read to tell whether it stops partway through a statement: more than the longest line
 * mysqldump writes by default (an INSERT of many rows, up to its 1 MB `net_buffer_length`), so its start is seen.
 */
const DUMP_TAIL = 2 * 1024 * 1024;

/**
 * Whether a MySQL dump's last bytes (`tail`, all of it when `whole`) end where a statement or a comment does, as a whole
 * dump's do: false only when they plainly stop partway through a statement, as a dump cut short almost always does (in
 * a row of its INSERT, on a letter, a digit, a quote, a comma or a bracket). Anything that can't be told from its end
 * alone (a DELIMITER of its own, a comment whose start wasn't read, any other last character) is taken as whole: the
 * dump's reader reads it all, and says what is wrong with it.
 */
export function dumpEndsWhole(tail: Buffer, whole: boolean): boolean {
  // Only the ASCII of SQL's punctuation and comments is looked at: whatever else a byte is, it is one character here.
  let text = tail.toString('latin1');
  // A statement may end in a delimiter of the dump's own choosing (a stored routine's), which isn't followed here.
  if (/\bDELIMITER\b/i.test(text)) return true;
  for (;;) {
    text = text.replace(/\s+$/, '');
    if (!text) return true;
    const nl = text.lastIndexOf('\n');
    const line = text.slice(nl + 1).trim();
    // A last line whose start wasn't read may be a comment that began before it: longer than any line mysqldump writes.
    if (nl < 0 && !whole) return true;
    // A comment to the end of its line, on a line of its own (mysqldump's "-- Dump completed"), or after a statement's end.
    if (/^(?:--(?:\s|$)|#)/.test(line)) {
      text = text.slice(0, Math.max(0, nl));
      continue;
    }
    if (/;[ \t]*(?:--(?:[ \t]|$)|#)/.test(line)) return true;
    // A comment closed at the end (MySQL's never nest): what is before it is whatever ends the dump, and it isn't told
    // apart here from a statement cut just after one.
    if (text.endsWith('*/')) return true;
    // Cut partway through a row, a value or a statement's words. A byte past ASCII is a character of a value's text.
    return !/[\p{L}\p{N}'"`,(\\\x80-\xff]$/u.test(text);
  }
}

/** The most names at a folder's top looked through to tell a website from a site generator's source. */
const TOP_NAMES = 5000;
/** A website's home page, as a web server finds it at a folder's address. */
const INDEX_PAGE = /^index\.html?$/i;
/**
 * What a site generator keeps at its source's top (Jekyll, Hugo, Astro, Eleventy, Gatsby, Next): its settings, and the
 * folders its posts and drafts are written in. Hugo's older `config.*` name, which other tools use too, counts only
 * beside its `content` folder.
 */
const GENERATOR_SOURCE =
  /^(?:_config\.(?:ya?ml|toml)|hugo\.(?:toml|ya?ml|json)|astro\.config\.[cm]?[jt]s|\.eleventy\.[cm]?js|eleventy\.config\.[cm]?[jt]s|gatsby-config\.[cm]?[jt]s|next\.config\.[cm]?[jt]s|_posts|_drafts|_layouts|_includes|archetypes)$/i;
/** A Markdown file at the top that is the folder's notes, never a post. */
const NOTES_FILE = /^(?:readme|license|licence|changelog|contributing|code_of_conduct|security|authors|notice)(?:\.[a-z]+)?$/i;

/**
 * Whether the folder at `path` is a plain static HTML website (#4562): a home page (`index.html` or `index.htm`, in any
 * case) at its top that is a file of its own (never a link), written as a finished page rather than a generator's
 * template (which starts with its settings, `---` or `+++`), and nothing at the top a site generator keeps its source
 * in, nor Markdown posts. Only the folder's top and the start of its home page are looked at. Its home page's name when
 * it is one, else null.
 */
export async function staticSiteIndex(path: string): Promise<string | null> {
  const indexes: string[] = [];
  const names = new Set<string>();
  let markdown = false;
  let seen = 0;
  const dir = await fs.opendir(path);
  try {
    for await (const e of dir) {
      if (++seen > TOP_NAMES) break;
      names.add(e.name.toLowerCase());
      if (INDEX_PAGE.test(e.name) && e.isFile()) indexes.push(e.name);
      else if (/\.(?:md|mdx|markdown)$/i.test(e.name) && !NOTES_FILE.test(e.name)) markdown = true;
    }
  } finally {
    await dir.close().catch(() => undefined);
  }
  if (!indexes.length || markdown) return null;
  if ([...names].some((n) => GENERATOR_SOURCE.test(n))) return null;
  if (['config.toml', 'config.yaml', 'config.yml', 'config.json'].some((n) => names.has(n)) && names.has('content')) return null;
  // `index.html` first when there are several, as a web server takes it.
  const index = indexes.find((n) => n === 'index.html') ?? indexes.sort()[0];
  const head = await readHead(join(path, index), 4096).catch(() => null);
  if (!head) return null;
  const text = (decodeHead(head) ?? '').replace(/^\uFEFF/, '').trimStart();
  return /^(?:---|\+\+\+)/.test(text) ? null : index;
}

/** What a file is by the bytes it starts with, for the formats that say so; null for text, or anything else. */
async function binaryKind(path: string, bytes: Buffer): Promise<ImportKind | null> {
  const name = quoted(path);
  // Duplicator's own archive format (.daf, #3707), which starts as markup would: told apart before anything reads it as text.
  if (isDupArchive(bytes)) return dafKind(path);
  // A ZIP file (an empty one, or one of several parts, too): a project, a website, or an Office document are told by
  // the files they list. Nothing in it is extracted.
  if (
    startsWith(bytes, 0x50, 0x4b) &&
    (startsWith(bytes.subarray(2), 0x03, 0x04) || startsWith(bytes.subarray(2), 0x05, 0x06) || startsWith(bytes.subarray(2), 0x07, 0x08))
  )
    return zipKind(path);
  if (startsWith(bytes, 0x1f, 0x8b)) {
    // A gzipped database dump (`.sql.gz`) is read as it is; anything else gzipped is extracted first.
    const text = decodeHead(await gunzipHead(bytes));
    const sql = text === null ? null : sqlKind(path, text.trimStart());
    return (
      sql ?? {
        kind: 'other',
        looks: `${name} is a compressed (gzip) file.`,
        instead: 'Extract it with your computer’s own tools, then import what it holds.'
      }
    );
  }
  if (ascii(bytes, 0, '%PDF-'))
    return { kind: 'other', looks: `${name} looks like a PDF document.`, instead: 'A PDF for visitors to download is added in Assets.' };
  const picture =
    startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) ||
    startsWith(bytes, 0xff, 0xd8, 0xff) ||
    ascii(bytes, 0, 'GIF8') ||
    (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) ||
    (ascii(bytes, 4, 'ftyp') && /^(?:avif|avis|heic|heix|mif1)$/.test(bytes.subarray(8, 12).toString('latin1')));
  if (picture) return { kind: 'other', looks: `${name} looks like a picture.`, instead: 'Pictures are added in Assets.' };
  return null;
}

/**
 * The start of what gzipped `bytes` (the start of a file) hold: at most SNIFF_BYTES of it, however much more the file
 * would give, so a small file that unpacks to a great deal is never unpacked whole. A damaged or cut-off stream gives
 * what came out before it.
 */
function gunzipHead(bytes: Buffer): Promise<Buffer> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let size = 0;
    const gunzip = createGunzip();
    const done = () => {
      gunzip.removeAllListeners('data');
      gunzip.destroy();
      resolve(Buffer.concat(out).subarray(0, SNIFF_BYTES));
    };
    gunzip.on('data', (chunk: Buffer) => {
      out.push(chunk);
      size += chunk.length;
      if (size >= SNIFF_BYTES) done();
    });
    gunzip.on('end', done);
    gunzip.on('error', done);
    gunzip.end(bytes);
  });
}

/**
 * What a ZIP file holds, by its list of contents, read by the reader that takes large and ZIP64 archives: a project, a
 * Duplicator backup (#3704), a website or an Office document, then a WordPress export with the site's uploads (#3702),
 * or what it holds instead. Nothing in it is extracted.
 */
async function zipKind(path: string): Promise<ImportKind> {
  const name = quoted(path);
  let opened: Awaited<ReturnType<typeof openImportZip>>;
  try {
    opened = await openImportZip(path);
  } catch (e) {
    // The system's own reasons (gone, not allowed) are said as for any file; a ZIP file that can't be listed is one.
    if (!(e instanceof ZipError)) throw e;
    if (/damaged or incomplete/.test(e.message))
      return { kind: 'other', looks: `${name} is a ZIP file that is damaged or incomplete.`, damaged: true };
    // Too many files, or split into parts: the reader's own words, of this file.
    return { kind: 'other', looks: e.message.replace(/^That ZIP file/, name), instead: ZIP_TAKES };
  }
  const { archive, stamp } = opened;
  try {
    const contents = classifyZip(archive.members);
    if (contents.kind === 'project') {
      // Open Project takes a project's ZIP file by its name: one renamed is named again first.
      const rename = /\.zip$/i.test(path) ? '' : ' Rename it to end in .zip first.';
      return {
        kind: 'other',
        looks: `${name} is a SiteOrigin Builder project ZIP file.`,
        instead: `To open it, choose File › Open Project….${rename}`
      };
    }
    // A Duplicator backup of a WordPress site (#3704), told by its files' names alone: nothing in it is read here.
    const backup = duplicatorFiles(archive);
    if (backup) {
      const problem = duplicatorProblem(archive, backup, name);
      if (!problem) return { kind: 'wordpress', backup: { format: 'duplicator', stamp } };
      // A description left behind without any database: an export beside it is what the ZIP file was made for (#3702).
      if (backup !== 'ambiguous' && !backup.dumps.length) {
        // Duplicator's own files are never opened here: its description holds the site's keys and passwords.
        const exported = await zipContents(name, archive, stamp, (m) => m.path.startsWith('dup-installer/'));
        if (exported.kind === 'wordpress') return exported;
      }
      return { kind: 'other', ...problem };
    }
    if (contents.kind === 'website')
      return {
        kind: 'other',
        looks: `${name} holds a finished website, which can’t be edited or imported.`,
        instead: 'Ask whoever made it for the editable project.'
      };
    const has = (p: string) => !!archive.get(p) && !archive.get(p)!.directory;
    if (has('[Content_Types].xml') && has('xl/workbook.xml'))
      return {
        kind: 'other',
        looks: `${name} looks like an Excel workbook.`,
        instead: 'In the spreadsheet, save it as “CSV UTF-8”, then import that file.'
      };
    if (has('[Content_Types].xml') && has('word/document.xml')) return { kind: 'other', looks: `${name} looks like a Word document.` };
    return await zipContents(name, archive, stamp);
  } finally {
    await archive.close();
  }
}

/** The most of a DupArchive's start read for its header: each of its fields is at most 1 KB. */
const DAF_HEADER_BYTES = 8 * 1024;

/**
 * What a DupArchive (`.daf`, #3707) is: a Duplicator backup of a WordPress site saved in Duplicator's own archive format
 * rather than a ZIP file, taken by its header alone, as it was when looked at (`stamp`). It has no list of contents, so
 * the files it holds are found only by walking every header in it, which the import reader does as it reads the backup
 * for its review, with its progress said and the author able to stop it; a backup it then finds no description or
 * database in is refused there. One protected by a password is taken the same way: its review asks for it (#3711).
 */
async function dafKind(path: string): Promise<ImportKind> {
  const name = quoted(path);
  const { handle, stat } = await openRegularFile(path);
  let head = Buffer.alloc(Math.min(DAF_HEADER_BYTES, stat.size));
  let stamp: string;
  try {
    stamp = fileStamp(await handle.stat({ bigint: true }));
    let read = 0;
    for (let n = -1; n !== 0 && read < head.length; read += n) n = (await handle.read(head, read, head.length - read, read)).bytesRead;
    head = head.subarray(0, read);
  } finally {
    await handle.close();
  }
  const header = await dupArchiveHeader(head);
  if (header === 'damaged') return { kind: 'other', ...damagedBackup(name), damaged: true };
  return { kind: 'wordpress', backup: { format: 'duplicator', stamp } };
}

/** What Import takes in a ZIP file, said of one that holds something else. */
const ZIP_TAKES =
  'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.';
/** The most members whose start is read to find a WordPress export among them. */
const MAX_SNIFFED = 50;
/** Files a WordPress export is never saved as, which are not read to find one. */
const NOT_AN_EXPORT =
  /\.(?:jpe?g|png|gif|webp|avif|svg|heic|heif|bmp|tiff?|ico|pdf|zip|gz|tgz|bz2|7z|rar|mp[34]|m4[av]|mov|webm|wav|ogg|woff2?|ttf|otf|eot|exe|dmg|docx?|xlsx?|pptx?|md|mdx|markdown|csv|tsv|json|sql|php|js|css|html?)$/i;

/** Whether text starts as WordPress's own export does: an RSS document naming the export's version or its namespace. */
const isWordPressExport = (markup: string) => /<rss\b/i.test(markup) && (WXR_VERSION.test(markup) || WXR_NAMESPACE.test(markup));
/**
 * Whether a ZIP file's member is WordPress's export, strictly (#3702): an RSS document from its first element, after its
 * XML declaration and comments, so a note that only quotes an export's tags (in prose, or in a comment) is not one.
 */
const isWordPressExportMember = (text: string) => {
  const body = text.replace(/^(?:\s+|<\?[^]*?\?>|<!--[^]*?-->)*/, '');
  return /^<rss\b/i.test(body) && isWordPressExport(body);
};

/** The first SNIFF_BYTES of a member (fewer when it is shorter), read without the rest of it. */
async function memberHead(archive: ZipArchive, member: ZipMember): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let got = 0;
  const stream = archive.open(member);
  try {
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
      got += (chunk as Buffer).length;
      if (got >= SNIFF_BYTES) break;
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks).subarray(0, SNIFF_BYTES);
}

/**
 * The start of the WordPress export a file Import reads as one holds (#3698): the file's own start, or, packed in a ZIP
 * file (#3702), its export member's. At most `max` bytes, never more than SNIFF_BYTES.
 */
export async function wordpressHead(path: string, kind: Extract<ImportKind, { kind: 'wordpress' }>, max = SNIFF_BYTES): Promise<Buffer> {
  // A backup holds no export: its start is its archive's, and nothing of it (a Duplicator backup's description, a
  // site's files) is read before its reader has looked (#3703, #3707).
  if (kind.backup) return Buffer.alloc(0);
  if (!kind.zip) return readHead(path, Math.min(max, SNIFF_BYTES));
  const { archive } = await openImportZip(path, { stamp: kind.zip.stamp });
  try {
    const member = archive.get(kind.zip.member);
    if (!member || member.directory || archive.unreadable(member)) return Buffer.alloc(0);
    return (await memberHead(archive, member)).subarray(0, max);
  } finally {
    await archive.close();
  }
}

/** The kinds of file a ZIP file's contents are named by, by their extensions: the singular and the plural. */
const FILE_KINDS: Array<[RegExp, string, string]> = [
  [/\.(?:jpe?g|png|gif|webp|avif|svg|heic|heif|bmp|tiff?|ico)$/i, 'picture', 'pictures'],
  [/\.(?:md|mdx|markdown)$/i, 'Markdown file', 'Markdown files'],
  [/\.(?:xml|wxr)$/i, 'XML file', 'XML files'],
  [/\.pdf$/i, 'PDF document', 'PDF documents'],
  [/\.sql(?:\.gz)?$/i, 'database dump', 'database dumps'],
  [/\.(?:csv|tsv|xlsx?|ods|numbers)$/i, 'spreadsheet', 'spreadsheets'],
  [/\.json$/i, 'JSON file', 'JSON files'],
  [/\.html?$/i, 'web page', 'web pages'],
  [/\.php$/i, 'PHP file', 'PHP files']
];
const counted = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
/** Words joined as a list is said: "a", "a and b", "a, b and c". */
const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const fileName = (m: ZipMember) => `“${m.path.slice(m.path.lastIndexOf('/') + 1)}”`;

/**
 * What a ZIP file that opened holds, for Import (#3702): the WordPress export it holds with the site's uploads (one
 * WXR file at its top or inside one folder, told by its start, never its name), or what it holds instead. `stamp` is
 * what the ZIP file was when it was looked at, which the review's read takes it to be still. `unopened`: members never
 * opened to find an export (a Duplicator backup's description, which holds the site's keys and passwords, #3704).
 */
async function zipContents(name: string, archive: ZipArchive, stamp: string, unopened?: (m: ZipMember) => boolean): Promise<ImportKind> {
  const files = archive.members.filter((m) => !m.directory && !m.special && !isSystemClutter(m.path));
  if (!files.length)
    return { kind: 'other', looks: `${name} ${archive.members.length ? 'holds no files' : 'is an empty ZIP file'}.`, instead: ZIP_TAKES };
  // An export is at the top, or inside the one folder a computer's Compress command puts a folder's files in. Those
  // named as XML are read; only when none is an export, any other that may be text (an export renamed).
  const near = files.filter((m) => m.path.split('/').length <= 2 && !unopened?.(m));
  const named = (m: ZipMember) => /\.(?:xml|wxr)$/i.test(m.path);
  const xml = near.filter(named);
  const exports: ZipMember[] = [];
  // Set by `sniff` below, which TypeScript does not follow: typed so it is not taken to be null for good.
  let locked = null as ZipMember | null;
  let damaged = null as ZipMember | null;
  // Past the most read, an export among them can't be told from the rest, nor one from several.
  if (xml.length > MAX_SNIFFED)
    return {
      kind: 'other',
      looks: `${name} holds too many XML files at its top for a WordPress export to be found among them.`,
      instead: 'Put the export in a ZIP file of its own with the site’s uploads folder, then import that.'
    };
  const sniff = async (candidates: ZipMember[]) => {
    for (const m of candidates) {
      if (archive.unreadable(m)) {
        if (named(m)) locked ??= m;
        continue;
      }
      let head: Buffer;
      try {
        head = await memberHead(archive, m);
      } catch {
        if (named(m)) damaged ??= m;
        continue;
      }
      const text = decodeHead(head);
      if (text !== null && isWordPressExportMember(text)) exports.push(m);
    }
  };
  await sniff(xml);
  // Any other file that may be text (an export renamed) is read only when no XML file is an export, and only when
  // they are few enough to read all of.
  const renamed = exports.length || locked || damaged ? [] : near.filter((m) => !named(m) && !NOT_AN_EXPORT.test(m.path));
  const unread = renamed.length > MAX_SNIFFED;
  if (!unread) await sniff(renamed);
  if (exports.length === 1) return { kind: 'wordpress', zip: { member: exports[0].path, stamp } };
  if (exports.length > 1)
    return {
      kind: 'other',
      looks: `${name} holds ${exports.length} WordPress exports.`,
      instead:
        'Import them one at a time: put each in a ZIP file of its own with the site’s uploads folder, or extract the ZIP file and choose each export.'
    };
  if (locked)
    return locked.encrypted
      ? {
          kind: 'other',
          looks: `${name} holds ${fileName(locked)}, which is protected by a password, so it can’t be read.`,
          instead: 'If it is a WordPress export, make the ZIP file again without a password, or extract it and import the export.'
        }
      : {
          kind: 'other',
          looks: `${name} holds ${fileName(locked)}, which is compressed in a way SiteOrigin Builder can’t read.`,
          instead: 'If it is a WordPress export, extract the ZIP file with your computer’s own tools and import the export.'
        };
  if (damaged)
    return {
      kind: 'other',
      looks: `${name} holds ${fileName(damaged)}, which is damaged in the ZIP file, so it can’t be read.`,
      instead: 'Download or copy the ZIP file again, then try again.'
    };
  // Named by what it holds: its kinds of file, most first.
  const counts = new Map<string, { n: number; one: string; many: string }>();
  let others = 0;
  for (const m of files) {
    const kind = FILE_KINDS.find(([re]) => re.test(m.path));
    if (!kind) {
      others++;
      continue;
    }
    const c = counts.get(kind[1]) ?? { n: 0, one: kind[1], many: kind[2] };
    c.n++;
    counts.set(kind[1], c);
  }
  const kinds = [...counts.values()].sort((a, b) => b.n - a.n);
  others += kinds.slice(3).reduce((sum, c) => sum + c.n, 0);
  const parts = kinds.slice(0, 3).map((c) => counted(c.n, c.one, c.many));
  if (others) parts.push(counted(others, parts.length ? 'other file' : 'file', parts.length ? 'other files' : 'files'));
  // Its other files too many to read, it can't be said that none is an export.
  const looks = `${name} is a ZIP file of ${listed(parts)}${unread ? '' : ', with no WordPress export'}.`;
  if (counts.has('Markdown file'))
    return {
      kind: 'other',
      looks,
      instead: 'Markdown posts come in as a folder: extract the ZIP file, then choose the folder that holds them.'
    };
  return { kind: 'other', looks, instead: ZIP_TAKES };
}

/** The start of a file read as text: UTF-16 when its byte order mark says so, otherwise UTF-8; null when it is neither. */
export function decodeHead(bytes: Buffer): string | null {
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
const SQL_STATEMENT =
  /^(?:(?:create\s+table|insert\s+into|drop\s+table(?:\s+if\s+exists)?|lock\s+tables|begin\s+transaction)\b|pragma\s+\w|set\s+names\s+['"\w]|set\s+(?:sql_mode|statement_timeout|lock_timeout|client_encoding|standard_conforming_strings)(?:\s*=|\s+to\b)|set\s+@@?\w+\s*:?=|create\s+(?:database|schema)\s+(?:\/\*[^*\n]*\*\/\s*)?(?:if\s+not\s+exists\s+)?`[^`\n]+`[^\n;]*;[ \t]*(?:\r?\n|$)|use\s+`[^`\n]+`\s*;[ \t]*(?:\r?\n|$))/i;
/** MySQL's own dumps (mysqldump's, MariaDB's, phpMyAdmin's, Adminer's), by the banner their tool starts them with. */
const MYSQL_DUMP = /^(?:--|#|\/\*)[^\n]*\b(?:mysql|mariadb|phpmyadmin sql)\s+dump\b|^--\s*adminer\s+\S+\s+(?:mysql|mariadb)\b/im;
/** PostgreSQL's and SQLite's own dumps, by what they say of themselves or the statements only they start with. */
const OTHER_SQL_DUMP = /^(?:--|#|\/\*)[^\n]*\b(?:postgresql|sqlite)\b[^\n]*\bdump\b/im;
const OTHER_SQL_STATEMENT =
  /^(?:pragma\s+\w|begin\s+transaction\b|set\s+(?:statement_timeout|lock_timeout|client_encoding|standard_conforming_strings)(?:\s*=|\s+to\b))/i;
/** The text after any comments and blank lines it starts with, as SQL writes them. */
const afterSqlComments = (text: string) => text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[^]*?\*\/;?)*/, '');
/**
 * A post's own settings at the top of its text, as the Markdown import reads them: YAML (closed by --- or ...), or
 * Eleventy's JavaScript or JSON, between --- lines; or Hugo's TOML between +++ lines. Empty ones too.
 */
const FRONT_MATTER =
  /^(?:---(?:[ \t]*(?:js|javascript|json))?[ \t]*\r?\n(?:[^]*?\r?\n)??(?:---|\.\.\.)|\+\+\+[ \t]*\r?\n(?:[^]*?\r?\n)??\+\+\+)[ \t]*(?:\r?\n|$)/;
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
    if (isWordPressExport(markup)) return { kind: 'wordpress' };
    if (/<!doctype\s+html\b|<html\b/i.test(markup)) return { kind: 'other', looks: `${name} looks like a web page (HTML).` };
    if (/<svg\b/i.test(markup)) return { kind: 'other', looks: `${name} looks like a picture.`, instead: 'Pictures are added in Assets.' };
    if (/<rss\b|<feed\b/i.test(markup))
      return { kind: 'other', looks: `${name} looks like a news feed, not a WordPress export.`, instead: WORDPRESS_EXPORT };
    return { kind: 'other', looks: `${name} looks like an XML file, but not a WordPress export.`, instead: WORDPRESS_EXPORT };
  }
  if (JSON_START.test(start)) {
    // A project's own settings file is opened with its project, not imported as records.
    if (basename(path) === MANIFEST && start.startsWith('{'))
      return {
        kind: 'other',
        looks: `${name} belongs to a SiteOrigin Builder project.`,
        instead: 'To open the project, choose File › Open Project….'
      };
    return { kind: 'records', format: 'json' };
  }
  const sql = sqlKind(path, start);
  if (sql) return sql;
  // A post's own settings at its top (YAML, or Hugo's TOML) closed further down, or a Markdown file's name, once its
  // text says nothing else.
  if (FRONT_MATTER.test(start) || /\.mdx?$/i.test(path))
    return {
      kind: 'other',
      looks: `${name} looks like a single Markdown post.`,
      instead: 'Markdown posts come in as a folder: choose the folder that holds it.'
    };
  // A spreadsheet's rows, or text saved as one (its name says so), which the records import reads, or says why it can't.
  if (isSpreadsheet(start) || /\.(?:csv|tsv)$/i.test(path)) return { kind: 'records', format: 'csv' };
  return { kind: 'other', looks: `${name} looks like a file of plain text.` };
}

/**
 * What a database dump starting with `start` is to Import, or null when it isn't one: MySQL's (mysqldump's, phpMyAdmin's,
 * a backup plugin's) is read as a WordPress site's, and the reader says so when it holds none, or more than one, since
 * its tables may come long after the start. Another database's dump is no WordPress site's.
 */
function sqlKind(path: string, start: string): ImportKind | null {
  const statement = afterSqlComments(start.slice(0, 16 * 1024));
  const banner = start.slice(0, 4096);
  if (!SQL_DUMP.test(banner) && !OTHER_SQL_DUMP.test(banner) && !SQL_STATEMENT.test(statement)) return null;
  // Its own tool's banner says what it is first, whatever a later comment (a database's name) happens to say.
  if (MYSQL_DUMP.test(banner)) return { kind: 'wordpress', dump: true };
  if (OTHER_SQL_DUMP.test(banner) || OTHER_SQL_STATEMENT.test(statement))
    return {
      kind: 'other',
      looks: `${quoted(path)} looks like a database dump, but not one of MySQL, which WordPress uses.`,
      instead: `Import reads a WordPress site’s MySQL dump (.sql or .sql.gz). ${WORDPRESS_EXPORT}`
    };
  return { kind: 'wordpress', dump: true };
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
  // A first line alone is a header only when each field reads as a column's name: a sentence with a comma is prose.
  if (header.length >= 2 && !next) return header.every((f) => COLUMN_NAME.test(f.trim()));
  if (header.length >= 2)
    return (
      next.length === header.length ||
      (next.length < header.length && header.some((f) => ONE_COLUMN.test(f.trim())) && header.every((f) => COLUMN_NAME.test(f.trim())))
    );
  return text.startsWith('"') || ONE_COLUMN.test(header[0].trim());
}
