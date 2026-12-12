/**
 * A plain static HTML website (#4562): a folder whose top holds its home page (`index.html`) beside its other pages
 * (`about.html`, `team/index.html`), stylesheets and pictures, as a site made by hand or by a tool that writes finished
 * pages. Each page becomes a page of the project, its text read by the same HTML reader a WordPress post is (shared/html-reader.ts):
 * from its `<main>` when it marks one, else its `<body>` less its navigation. Its title is its `<title>`, else its first
 * heading, else its file's name. The home page is the old site's front page, which the author can put into Home
 * (#2155); every other page goes at the address it had less its `.html` (`/about.html` becomes `/about/`), its old
 * address kept working where it can be.
 *
 * Links between its pages go to the pages they become; pictures it shows and files it links to (a PDF menu, a
 * recording) come from the folder into Assets, as a Markdown folder's do. Its stylesheets are not applied (the pages
 * take the theme's design, though the colors and fonts they declare outright are offered at the review, #5513), but are kept in Assets in one ZIP file, and the fonts and pictures they use come into Assets
 * on their own (plan.ts `siteFiles`). Scripts, forms and anything else are not converted. What was left out, and why, is
 * said in the review and once the import is done. Nothing in the folder is changed, and nothing outside it is read.
 */
import { promises as fs } from 'node:fs';
import { basename, join, posix } from 'node:path';
import type { LinkValue, RichText } from '@shared/types';
import { decodeEntities } from '@shared/html-entities';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { emptyReport, htmlToPlain, htmlToRichText } from '@shared/html-reader';
import { MediaTable, segmentsWithin } from './media';
import { readContained } from './files';
import { folderLookup, SITE_ZIP_WORDING, type PictureLookup } from './pictures';
import { linkedFileFormat, pathExtension } from './file-formats';
import { brandTokenEntries, mergeCssDeclarations, readCssDeclarations, type CssDeclarations } from './css-tokens';
import {
  MAX_EXPORT_BYTES,
  MAX_IMPORT_PAGES,
  MAX_PICTURE_BYTES,
  MAX_STYLESHEET_BYTES,
  importedFolderId,
  importedPageId,
  overLimit,
  type ParsedSource,
  type ReportProgress,
  type SiteFile,
  type SourcePage,
  type StaticSiteFrom
} from './source';
import { importedPageLink, linkNotes, pageLink, reportNotes, splitHref } from './notes';

/** A page of the site, by its name's ending. */
const PAGE = /\.html?$/i;
/** A folder's own page, as a web server finds it at the folder's address. */
const INDEX = /^index\.html?$/i;
/** The most folders deep, below the site's top, that pages are looked for. */
const MAX_DEPTH = 8;
/** The most files and folders looked through: a folder with more is no hand-made site, and is read only so far. */
const MAX_ENTRIES = 20_000;
/** The largest page read. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** The most stylesheets kept, and fonts and pictures brought from them. */
const MAX_SITE_FILES = 200;
/** The most files a line of the review names. */
const NAMED = 5;
/** Fonts and pictures a stylesheet uses, by their names' endings: the kinds Assets takes. */
const FONT = /\.(?:woff2?|ttf|otf)$/i;
const CSS_PICTURE = /\.(?:jpe?g|png|webp|gif|avif|svg)$/i;

/** A list of files for a line of the review: the first few, then how many more. */
function named(files: readonly string[]): string {
  const shown = files.slice(0, NAMED).join(', ');
  return files.length > NAMED ? `${shown} and ${(files.length - NAMED).toLocaleString('en')} more` : shown;
}

/** A megabyte, as file sizes are said. */
const MB = 1024 * 1024;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * A page's text, as its own `<meta charset>` says it is written, else UTF-8; `notUtf8` when its bytes were neither, and
 * some of its letters may have come out wrong.
 */
export function decodePage(bytes: Buffer): { text: string; notUtf8: boolean } {
  const strip = (t: string) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: strip(new TextDecoder('utf-16le').decode(bytes)), notUtf8: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: strip(new TextDecoder('utf-16be').decode(bytes)), notUtf8: false };
  const head = bytes.subarray(0, 4096).toString('latin1');
  const label = /<meta\b[^>]*?charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(head)?.[1].toLowerCase();
  if (label && !/^utf-?8$/.test(label)) {
    try {
      return { text: strip(new TextDecoder(label).decode(bytes)), notUtf8: false };
    } catch {
      // A name no decoder knows: read as UTF-8.
    }
  }
  try {
    return { text: strip(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), notUtf8: false };
  } catch {
    return { text: strip(new TextDecoder('utf-8').decode(bytes)), notUtf8: true };
  }
}

/** An element's attributes, as a tag writes them, by their names in lower case. */
function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  // The tag's name is no attribute.
  const rest = tag.replace(/^<\s*[\w-]+/, '').replace(/\/?>$/, '');
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    const name = m[1].toLowerCase();
    if (!Object.hasOwn(out, name)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** Elements whose text is no markup, read to their own close (or the page's end), as a browser reads them. */
const RAW_TEXT: ReadonlySet<string> = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes']);
/** The same, as a browser that runs scripts reads them: what shows only without scripts is text too. */
const RAW_WITH_NOSCRIPT: ReadonlySet<string> = new Set([...RAW_TEXT, 'noscript']);
const rawCloses = new Map<string, RegExp>();

/** A tag as the page has it, or a comment; `inner` ends the text of an element whose text is no markup. */
interface Tag {
  comment: boolean;
  close: boolean;
  name: string;
  at: number;
  end: number;
  text: string;
  inner?: number;
}

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** Whether the character at `j` ends a tag's or an attribute's name: a space, `/` or `>` (or `=`, with `eq`). */
const endsName = (html: string, j: number, eq: boolean) => {
  const c = html.charCodeAt(j);
  return isSpace(c) || c === 47 || c === 62 || (eq && c === 61);
};

/**
 * The tags and comments of `html` in order, read once from the start as a browser's tokenizer reads them. A tag runs from
 * its `<` and letter to its own `>`, past a value quoted after its `=` (`x-if="a < b"`, `title="<nav>"`); a quote
 * anywhere else is a letter of a value (`title=it's`). A comment runs to its `-->`. The text of a script, style, title or
 * text box runs to its own close, so nothing it holds is a tag. A tag or comment never closed takes the rest of the page,
 * as in a browser, so no page takes longer to read than its length.
 */
function* tokensOf(html: string, raw: ReadonlySet<string> = RAW_TEXT): Generator<Tag> {
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return;
    if (html.startsWith('<!--', lt)) {
      const shut = html.indexOf('-->', lt + 4);
      const end = shut < 0 ? n : shut + 3;
      yield { comment: true, close: false, name: '', at: lt, end, text: '' };
      i = end;
      continue;
    }
    const close = html.charCodeAt(lt + 1) === 47;
    let j = lt + (close ? 2 : 1);
    if (!isLetter(html.charCodeAt(j))) {
      i = lt + 1;
      continue;
    }
    const nameAt = j;
    while (j < n && !endsName(html, j, false)) j++;
    const name = html.slice(nameAt, j).toLowerCase();
    let end = -1;
    while (j < n) {
      const c = html.charCodeAt(j);
      if (c === 62) {
        end = j + 1;
        break;
      }
      if (c === 47 || isSpace(c)) {
        j++;
        continue;
      }
      // An attribute: its name (its first letter may be anything), then its value after `=`, quoted to its quote or
      // else to a space or `>`.
      j++;
      while (j < n && !endsName(html, j, true)) j++;
      while (j < n && isSpace(html.charCodeAt(j))) j++;
      if (html.charCodeAt(j) !== 61) continue;
      j++;
      while (j < n && isSpace(html.charCodeAt(j))) j++;
      const q = html[j];
      if (q === '"' || q === "'") {
        const shut = html.indexOf(q, j + 1);
        j = shut < 0 ? n : shut + 1;
      } else while (j < n && !isSpace(html.charCodeAt(j)) && html.charCodeAt(j) !== 62) j++;
    }
    if (end < 0) return;
    const tag: Tag = { comment: false, close, name, at: lt, end, text: html.slice(lt, end) };
    if (!close && raw.has(name)) {
      let re = rawCloses.get(name);
      if (!re) rawCloses.set(name, (re = new RegExp(`</${name}(?=[\\s/>])`, 'gi')));
      re.lastIndex = end;
      tag.inner = re.exec(html)?.index ?? n;
    }
    yield tag;
    i = tag.inner ?? end;
  }
}

/** The tags of `html` in order (tokensOf), without its comments. */
function* tagsOf(html: string): Generator<Tag> {
  for (const t of tokensOf(html)) if (!t.comment) yield t;
}

/** The part of `html` between the first `<tag …>` and the `</tag>` after it (the last with `last`), or null when it has none. */
function inside(html: string, tag: string, last = false): string | null {
  let from = -1;
  let close = -1;
  for (const t of tagsOf(html)) {
    if (t.name !== tag) continue;
    if (from < 0) {
      if (!t.close) from = t.end;
    } else if (t.close) {
      close = t.at;
      if (!last) break;
    }
  }
  if (from < 0) return null;
  return close < 0 ? html.slice(from) : html.slice(from, close);
}

/** Elements that are never a page's own text. */
const HIDDEN: ReadonlySet<string> = new Set(['script', 'style', 'noscript']);

/**
 * `text` less each outermost `<tag>` element and all it holds, counting how deep each tag is, in one pass. One never
 * closed goes to the end with `drop`, and stays with `keep`.
 */
function withoutElements(text: string, tag: string, unclosed: 'drop' | 'keep'): string {
  let out = '';
  let depth = 0;
  let from = 0;
  let opened = 0;
  for (const t of tagsOf(text)) {
    if (t.name !== tag) continue;
    if (!t.close) {
      if (depth++ === 0) {
        out += text.slice(from, t.at);
        opened = t.at;
      }
    } else if (depth > 0 && --depth === 0) from = t.end;
  }
  if (!depth) return out + text.slice(from);
  return unclosed === 'drop' ? out : out + text.slice(opened);
}

/** A stylesheet of a page: its own text (`<style>`), or the address it links to (`<link rel="stylesheet">`). */
export type PageStyle = { media: string | undefined } & ({ css: string } | { href: string });

/**
 * The stylesheets a browser that runs scripts reads in a page (#5395), in the page's order: each `<style>`'s text and
 * each stylesheet it links to, with their `media`, as the page's tokens give them; never one in a comment, a script,
 * what shows only without scripts, or a template, nor an alternate or disabled one.
 */
export function pageStyles(html: string): PageStyle[] {
  const out: PageStyle[] = [];
  let templates = 0;
  for (const t of tokensOf(html, RAW_WITH_NOSCRIPT)) {
    if (t.comment) continue;
    if (t.name === 'template') templates = Math.max(0, templates + (t.close ? -1 : 1));
    else if (templates || t.close) continue;
    else if (t.name === 'style') out.push({ media: attributes(t.text).media, css: html.slice(t.end, t.inner) });
    else if (t.name === 'link') {
      const a = attributes(t.text);
      const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('stylesheet') && !rel.includes('alternate') && !Object.hasOwn(a, 'disabled') && a.href?.trim())
        out.push({ media: a.media, href: a.href.trim() });
    }
  }
  return out;
}

/** The text of a page's first `<h1>`, or undefined when it has none, or none closed. */
export function firstHeading(body: string): string | undefined {
  let from = -1;
  for (const t of tagsOf(body)) {
    if (t.name !== 'h1') continue;
    if (from < 0) {
      if (!t.close) from = t.end;
    } else if (t.close) return body.slice(from, t.at);
  }
  return undefined;
}

/**
 * A page's markup less what is never its own text: its comments, scripts, styles, what shows only without scripts, and
 * its templates (each whole, however they nest), read from the start as a browser does (a script's string holding `<!--`
 * hides nothing, a comment holding `<script>` is no script, nor is a quoted value holding one), each to its end or the
 * page's. So a script's string or a template holding `<main>` is none of the page's text.
 */
function ownMarkup(html: string): string {
  let out = '';
  let from = 0;
  // How deep in templates (which nest: each goes whole, and one never closed hides the rest, as in a browser).
  let depth = 0;
  // Where the closing tag of an element just hidden starts: it goes with it.
  let shut = -1;
  for (const t of tokensOf(html, RAW_WITH_NOSCRIPT)) {
    if (t.at === shut) {
      from = t.end;
      shut = -1;
    } else if (depth) {
      if (!t.comment && t.name === 'template') depth += t.close ? -1 : 1;
      if (!depth) from = t.end;
    } else if (t.comment) {
      out += html.slice(from, t.at);
      from = t.end;
    } else if (!t.close && HIDDEN.has(t.name)) {
      out += html.slice(from, t.at);
      from = shut = t.inner!;
    } else if (!t.close && t.name === 'template') {
      out += html.slice(from, t.at);
      depth = 1;
    }
  }
  return depth ? out : out + html.slice(from);
}

/**
 * What a page holds for its import: its title, description, the HTML of its text, and where it sends visitors on. With
 * `shown` (a published page's, #5395), its text is its `<main>` only when it has the one and `shown` takes it for one a
 * browser shows; otherwise its whole body, navigation and all, where which parts a screen shows is told apart as
 * everything else in it is.
 */
export function pageParts(
  html: string,
  shown?: (attrs: Record<string, string>) => boolean
): { title: string; description: string; body: string; refresh: string | null } {
  // Never a title, a text or a link from what isn't shown as the page's.
  const text = ownMarkup(html);
  const head = inside(text, 'head') ?? '';
  const title = htmlToPlain(inside(head || text, 'title') ?? '', { autop: false });
  let description = '';
  let refresh: string | null = null;
  for (const t of tagsOf(head || text)) {
    if (t.close || t.name !== 'meta') continue;
    const a = attributes(t.text);
    if ((a.name ?? '').toLowerCase() === 'description' && !description) description = a.content?.replace(/\s+/g, ' ').trim() ?? '';
    if ((a['http-equiv'] ?? '').toLowerCase() === 'refresh') {
      const to = /url\s*=\s*['"]?([^'"]+)/i.exec(a.content ?? '')?.[1]?.trim();
      if (to) refresh = to;
    }
  }
  // Its own text: its <main> when it marks one; else its <body> (or all of it, less its <head>), less its navigation,
  // which the site's menus are made of instead.
  let main = inside(text, 'main');
  if (main !== null && shown) {
    let mains = 0;
    for (const tag of tagsOf(text))
      if (tag.name === 'main' && !tag.close && (++mains > 1 || !shown(attributes(tag.text)))) {
        main = null;
        break;
      }
    if (main === null)
      return {
        title,
        description: description.slice(0, 1000),
        body: inside(text, 'body', true) ?? withoutElements(text, 'head', 'keep'),
        refresh
      };
  }
  const body = main ?? withoutElements(inside(text, 'body', true) ?? withoutElements(text, 'head', 'keep'), 'nav', 'keep');
  return { title, description: description.slice(0, 1000), body, refresh };
}

/**
 * The local files a page names in its markup beside its text: its stylesheets and its scripts, as written; and the
 * address it reads every other one from (`<base href>`), when it sets one. `inline`: how many scripts are written into
 * the page itself that a browser runs (#5561), never data for one (JSON).
 */
export function pageFiles(html: string): { stylesheets: string[]; scripts: string[]; inline: number; base: string | null } {
  const stylesheets: string[] = [];
  const scripts: string[] = [];
  let inline = 0;
  let base: string | null | undefined;
  // Its tags as they are: comments and the text of scripts and styles are none, and what shows without scripts names files.
  for (const t of tagsOf(html)) {
    if (t.close) continue;
    const a = t.name === 'base' || t.name === 'link' || t.name === 'script' ? attributes(t.text) : null;
    if (!a) continue;
    // The first `<base>` with an address (`href=""` is the page's own): one that sets only where links open has none.
    if (t.name === 'base' && base === undefined && a.href !== undefined) base = a.href.trim() || null;
    else if (t.name === 'link' && (a.rel ?? '').toLowerCase().split(/\s+/).includes('stylesheet') && a.href)
      stylesheets.push(a.href.trim());
    else if (t.name === 'script' && a.src?.trim()) scripts.push(a.src.trim());
    // One a browser runs: of no type, a module, or JavaScript's (never data, a template or an import map).
    else if (
      t.name === 'script' &&
      /^(?:|module|(?:text|application)\/(?:x-)?(?:java|ecma|j|live)script(?:\s*;.*)?)$/i.test(a.type?.trim() ?? '')
    )
      inline++;
  }
  return { stylesheets, scripts, inline, base: base ?? null };
}

/**
 * The segments an address leads to from folder `dir` (segments from the top), `[]` for the top itself, or null when it
 * leads outside it or can't be read safely (segmentsWithin, which gives null for the top too).
 */
function within(dir: string[], ref: string): string[] | null {
  const segs = segmentsWithin(dir, ref);
  if (segs) return segs;
  // A file named in the top, from where the address leads: there only when the address is the top.
  const probe = segmentsWithin(dir, `${ref}/x`);
  return probe?.length === 1 && probe[0] === 'x' ? [] : null;
}

/** Whether `ref` names a file of the site rather than another site, an address of another kind, or the page itself. */
const isLocal = (ref: string) => !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref.trim());

/** `text` with each function `name`s matches (`layer(base)`, `supports(selector(:is(a)))`) taken out whole, its parentheses balanced; a name alone goes too. */
function withoutFunctions(text: string, name: RegExp): string {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(name)) {
    if (m.index < from) continue;
    out += text.slice(from, m.index);
    let i = m.index + m[0].length;
    if (text[i] === '(') {
      for (let depth = 0; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) {
          i++;
          break;
        }
      }
    }
    from = i;
  }
  return out + text.slice(from);
}

/** What a stylesheet uses: the stylesheets it imports, and the files its `url()`s name, as written. */
export function stylesheetRefs(css: string): { imports: string[]; urls: string[]; conditional: string[] } {
  const text = css.replace(/\/\*[^]*?(?:\*\/|$)/g, '');
  const imports: string[] = [];
  /** The imports that carry a media query (`@import "print.css" print;`) and are never imported without one: applied only where it matches. */
  const conditional = new Set<string>();
  const always = new Set<string>();
  for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi)) {
    imports.push(m[1]);
    const end = m.index + m[0].length;
    const tail = text.slice(end, end + 300);
    const semi = tail.indexOf(';');
    const rest = withoutFunctions(
      tail
        .slice(0, semi < 0 ? tail.length : semi)
        .replace(/^["']?\s*\)?/, '')
        // A string is no parenthesis or media query: its characters are not read.
        .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""'),
      /\b(?:layer|supports)\b/gi
    ).trim();
    (rest ? conditional : always).add(m[1]);
  }
  for (const u of always) conditional.delete(u);
  const urls: string[] = [];
  // An address unquoted holds no `(`, and the spaces after one are read once: `url(url(url(` and `url(` before a run of
  // spaces take no longer to read than their length.
  for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"\s*|'([^']*)'\s*|([^()\s]+)\s*)?\)/gi)) {
    const ref = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (ref && !imports.includes(ref)) urls.push(ref);
  }
  return { imports, urls, conditional: [...conditional] };
}

/** A page found in the folder: where it is from the top, as segments and as a path. */
interface Found {
  rel: string;
  dir: string[];
  name: string;
}

/**
 * Every page of the site under `root` (whose real path is `realRoot`), its home page first, and the other files there,
 * looked through no deeper than MAX_DEPTH and no further than MAX_ENTRIES. Links are never followed, and nothing named
 * with a leading dot (`.git`, `.DS_Store`) or kept by a package manager is a page or a file of the site.
 */
async function walk(
  root: string,
  skipped: string[],
  progress?: ReportProgress
): Promise<{ pages: Found[]; others: string[]; links: number; over: boolean }> {
  const pages: Found[] = [];
  const others: string[] = [];
  let links = 0;
  let looked = 0;
  let over = false;
  let deep = 0;
  const queue: Array<{ dir: string[]; depth: number }> = [{ dir: [], depth: 0 }];
  progress?.({ phase: 'folder', done: 0 });
  while (queue.length && !over) {
    const { dir, depth } = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(join(root, ...dir), { withFileTypes: true });
    } catch (e) {
      if (!dir.length) throw e;
      skipped.push(`${dir.join('/')}/: it could not be looked through (${(e as NodeJS.ErrnoException).code ?? 'unreadable'}).`);
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (++looked > MAX_ENTRIES) {
        over = true;
        break;
      }
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = [...dir, e.name].join('/');
      if (e.isSymbolicLink()) links++;
      else if (e.isDirectory()) {
        if (depth < MAX_DEPTH) queue.push({ dir: [...dir, e.name], depth: depth + 1 });
        else deep++;
      } else if (e.isFile()) {
        if (PAGE.test(e.name)) pages.push({ rel, dir, name: e.name });
        else others.push(rel);
      }
    }
    progress?.({ phase: 'folder', done: looked });
  }
  if (over)
    skipped.push(`Only the first ${MAX_ENTRIES.toLocaleString('en')} files and folders were looked through: the folder holds more.`);
  if (deep) skipped.push(`${plural(deep, 'folder', 'folders')} more than ${MAX_DEPTH} levels deep: their pages were not looked for.`);
  return { pages, others, links, over };
}

/**
 * The plain static website in folder `root` (#4562), read for its import: its pages (the home page first), the pictures
 * and files they use, its stylesheets and what they use, and what was left out. `pages` are the project's, so a link to
 * one of them by its address stays one. Throws when the folder has no page to bring. With `from`, the folder was
 * extracted from a ZIP file for the review (#5391): the site is that ZIP file's, known and named by it, never by where
 * it was extracted to.
 */
export async function readStaticSite(
  root: string,
  pages: RichPages,
  progress?: ReportProgress,
  from?: StaticSiteFrom
): Promise<ParsedSource> {
  const realRoot = await fs.realpath(root);
  const label = from?.label || basename(root);
  /** Where the site's files are, as the review says it: a ZIP file's were extracted from it for the review. */
  const here = from ? 'the ZIP file' : 'the folder';
  const skipped: string[] = [];
  const found = await walk(root, skipped, progress);
  if (found.links) skipped.push(`${plural(found.links, 'link', 'links')} to files or folders elsewhere: links are not followed.`);
  // The home page first, then every other page, a folder's own page before the pages in it, and in each folder
  // `index.html` before `index.htm`, as a web server takes them.
  const order = (f: Found) =>
    [f.dir.length === 0 && INDEX.test(f.name) ? 0 : 1, f.rel.toLowerCase().replace(/(^|\/)index\.htm$/, '$1index.htm\uffff')] as const;
  found.pages.sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);
  });
  // Only one page for each address: `index.htm` beside `index.html` is the same folder's, and the second is left out.
  const byFile = new Map<string, string>();
  const byFolder = new Map<string, string>();
  const byStem = new Map<string, string>();
  const chosen: Array<Found & { key: string }> = [];
  const siteKey = from?.key ?? `folder:${importedFolderId(realRoot)}`;
  // The pages an import already brought, which the import's limit leaves out: those still to come do come, later.
  let fresh = 0;
  let over = 0;
  for (const f of found.pages) {
    const lower = f.rel.toLowerCase();
    const folder = f.dir.join('/').toLowerCase();
    if (INDEX.test(f.name) && byFolder.has(folder)) {
      skipped.push(`${f.rel}: the folder’s own page is ${chosen.find((c) => c.key === byFolder.get(folder))!.rel}.`);
      continue;
    }
    // A website's addresses tell no capitals apart, nor do the computers most sites are made on.
    if (byFile.has(lower)) {
      skipped.push(`${f.rel}: its name differs from ${chosen.find((c) => c.key === byFile.get(lower))!.rel} only in capitals.`);
      continue;
    }
    const here = Object.hasOwn(pages, importedPageId(siteKey, lower));
    if (!here && fresh >= MAX_IMPORT_PAGES) {
      over++;
      continue;
    }
    if (!here) fresh++;
    const key = `html:${lower}`;
    chosen.push({ ...f, key });
    byFile.set(lower, key);
    if (INDEX.test(f.name)) byFolder.set(folder, key);
    else {
      const stem = lower.replace(PAGE, '');
      if (!byStem.has(stem)) byStem.set(stem, key);
    }
  }
  if (over) skipped.push(overLimit(over, ['page', 'pages'], MAX_IMPORT_PAGES, 'folder'));
  if (!chosen.length)
    throw new Error(
      from
        ? `${from.name} has no web pages (.html files) in it.`
        : `${label} has no web pages (.html files) in it. Choose the folder that holds the site’s index.html.`
    );
  const homeKey = byFolder.get('');

  const lookup = folderLookup(root, realRoot, from ? SITE_ZIP_WORDING : undefined);
  const media = new MediaTable(lookup);
  const out: SourcePage[] = [];
  const stylesheetRefsOf = new Map<string, Set<string>>();
  const scripts = new Set<string>();
  const brokenLinks = new Set<string>();
  let total = 0;

  /** The page an address leads to from folder `dir`, by its key, or undefined when the folder has none there. */
  const pageAt = (dir: string[], path: string): string | undefined => {
    const segs = within(dir, path);
    if (!segs) return undefined;
    const rel = segs.join('/').toLowerCase();
    // An address ending in a slash (or `.`, `..`) names a folder, whose own page it is.
    const folder = !segs.length || /(?:^|\/)(?:\.\.?)?$/.test(path);
    if (!folder && byFile.has(rel)) return byFile.get(rel);
    if (byFolder.has(rel)) return byFolder.get(rel);
    return folder ? undefined : byStem.get(rel);
  };

  for (const [i, f] of chosen.entries()) {
    progress?.({ phase: 'files', done: i, total: chosen.length });
    const notes: string[] = [];
    let bytes: Buffer;
    try {
      bytes = await readContained(realRoot, join(root, f.rel), MAX_PAGE_BYTES);
    } catch (e) {
      skipped.push(`${f.rel}: ${(e as Error).message}`);
      continue;
    }
    total += bytes.length;
    if (total > MAX_EXPORT_BYTES) {
      const rest = chosen.length - i;
      skipped.push(
        `${rest === 1 ? f.rel : `${rest} pages, ${f.rel} among them`}: the site’s pages are larger than an import reads at once.`
      );
      break;
    }
    const { text, notUtf8 } = decodePage(bytes);
    if (notUtf8)
      notes.push(
        'It does not say how its text is written and is not UTF-8, so some of its letters may have come out wrong. Check its text.'
      );
    const parts = pageParts(text);
    const files = pageFiles(text);
    // Where its addresses are read from: its own folder, or the one its `<base href>` names in the site (a folder when
    // it ends in `/`, `.` or `..`; else the folder of the file it names, and that file for a link of a query alone).
    let dir = f.dir;
    let basePath: string | null = null;
    if (files.base !== null) {
      const b = isLocal(files.base) ? splitHref(files.base).path : '';
      const to = b ? within(f.dir, b) : null;
      if (to) {
        const folder = !to.length || /(?:^|\/)(?:\.\.?)?$/.test(b);
        dir = folder ? to : to.slice(0, -1);
        basePath = b;
      } else
        notes.push(
          b
            ? `It reads its addresses from outside ${lookup.place} (its base address), which the import doesn’t follow: check its links and pictures.`
            : 'It reads its addresses from another site’s (its base address), which the import doesn’t follow: check its links and pictures.'
        );
    }
    for (const s of files.stylesheets)
      if (isLocal(s)) {
        const at = splitHref(s).path;
        const segs = segmentsWithin(dir, at);
        const rel = segs ? segs.join('/') : at;
        if (!stylesheetRefsOf.has(rel)) stylesheetRefsOf.set(rel, new Set());
        stylesheetRefsOf.get(rel)!.add(f.rel);
      }
    for (const s of files.scripts) if (isLocal(s)) scripts.add(segmentsWithin(dir, splitHref(s).path)?.join('/') ?? s);
    const links = linkNotes();
    /** Links named above whose words alone are kept, which the report's count then leaves out. */
    let namedLost = 0;
    const lost = (href: string, why: string): null => {
      namedLost++;
      links.add(href, `was left as plain words: ${why}`);
      return null;
    };
    const link = (href: string, newTab: boolean, rel: string[] = []): LinkValue | null => {
      const t = href.trim();
      if (!t) return null;
      // Another site's address, an email address or a phone number, kept as it is; a place on this page has none.
      if (!isLocal(t)) {
        const kept = linkFromTarget(t.startsWith('//') ? `https:${t}` : t, pages, newTab, rel);
        if (!kept && t.startsWith('#') && t.length > 1) return lost(t, 'an imported page has no section to go to.');
        return kept?.type === 'collection' || kept?.type === 'entry' || kept?.type === 'document' ? null : kept;
      }
      const { path, query, section } = splitHref(t);
      // Only a query (`?print=1`): this very page, or the one its base address names.
      const page = path ? pageAt(dir, path) : basePath !== null ? (pageAt(f.dir, basePath) ?? f.key) : f.key;
      if (page) return importedPageLink(page, t, query, section, newTab, links);
      // A file the library takes (a PDF menu, a recording): it comes into Assets, and the link downloads it there.
      const segs = within(dir, path);
      if (segs?.length && linkedFileFormat(path))
        return { type: 'document', target: media.fileKey(`/${segs.join('/')}`), ...(newTab ? { newTab: true } : {}) };
      // One of the project's own pages, at that address (an import into a project that has it).
      const own = path.startsWith('/') ? pageLink(path, t, query, section, pages, newTab, links) : null;
      if (own) return own;
      brokenLinks.add(t);
      if (!segs) return lost(t, `it leads outside ${lookup.place}.`);
      const ext = pathExtension(path);
      return lost(t, !ext || PAGE.test(path) ? `${here} has no page there.` : `the import doesn’t bring .${ext} files.`);
    };
    const report = emptyReport();
    let body: RichText;
    let unread = false;
    try {
      body = htmlToRichText(parts.body, { image: (img) => media.key(img.src, dir), link }, report);
    } catch (e) {
      body = [];
      unread = true;
      notes.push(`Its text could not be read: ${(e as Error).message}`);
    }
    // A page that only sends visitors on is no page of its own (an old address kept for another).
    if (!unread && !body.length && parts.refresh) {
      skipped.push(`${f.rel}: it only sends visitors on to ${parts.refresh.slice(0, 200)}, so it is not a page of its own.`);
      continue;
    }
    report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
    notes.push(...reportNotes(report), ...links.list());
    const home = f.key === homeKey;
    const stem = f.name.replace(PAGE, '');
    const slug = home ? 'home' : INDEX.test(f.name) ? (f.dir.at(-1) ?? 'home') : stem;
    // Its title, else its first heading, else its name.
    const heading = firstHeading(parts.body);
    const title =
      parts.title ||
      (heading ? htmlToPlain(heading, { autop: false }) : '') ||
      (home ? label : slug.replace(/[-_]+/g, ' ').trim()) ||
      'Untitled page';
    // Where it was on the old site, spelled as an old address is kept (its letters as they are, never escaped): a
    // folder's own page at the folder's address.
    const at = INDEX.test(f.name) ? f.dir : [...f.dir, f.name];
    const oldPath = `/${at.join('/')}${INDEX.test(f.name) && f.dir.length ? '/' : ''}`;
    out.push({
      key: f.key,
      postId: f.rel.toLowerCase(),
      ...(unread ? { unread: true } : {}),
      from: f.rel,
      title: title.slice(0, 400),
      slug,
      draft: unread,
      ...(unread ? { draftReason: 'its text could not be read' } : {}),
      body,
      oldPath,
      ...(home ? { frontPage: true as const } : {}),
      ...(parts.description ? { seo: { description: parts.description } } : {}),
      notes
    });
  }
  await media.resolve(progress);

  const siteFiles = await readSiteFiles(lookup, realRoot, stylesheetRefsOf, skipped, here);
  const brandTokens = brandTokenEntries(mergeCssDeclarations(siteFiles.declared));
  if (scripts.size)
    skipped.push(
      `${plural(scripts.size, 'script', 'scripts')} (${named([...scripts])}): the pages are made in SiteOrigin Builder, so the old site’s scripts don’t come with them.`
    );
  if (brokenLinks.size)
    skipped.push(
      `${plural(brokenLinks.size, 'link leads', 'links lead')} to a page or file ${here} doesn’t have, or outside it (${named([...brokenLinks])}): ${brokenLinks.size === 1 ? 'its words are' : 'their words are'} kept without the link.`
    );
  // What no page shows or links to, and no stylesheet uses, stays in the folder: named, so nothing is lost unseen.
  const used = new Set<string>([
    ...media.items.flatMap((m) => (m.path ? [posix.normalize(relativeTo(root, m.path))] : [])),
    ...siteFiles.used,
    ...scripts
  ]);
  const unused = found.others.filter((o) => !used.has(o));
  if (unused.length)
    skipped.push(
      `${plural(unused.length, 'other file', 'other files')} that no page shows or links to (${named(unused)}): ${unused.length === 1 ? 'it stays' : 'they stay'} in ${here}.`
    );
  return {
    kind: 'static-site',
    label,
    pictures: lookup.origin,
    siteKey,
    posts: [],
    pages: out,
    media: media.items,
    skipped,
    ...(brandTokens.length ? { brandTokens } : {}),
    ...(siteFiles.stylesheets.length || siteFiles.fonts.length || siteFiles.pictures.length
      ? { siteFiles: { stylesheets: siteFiles.stylesheets, fonts: siteFiles.fonts, pictures: siteFiles.pictures } }
      : {})
  };
}

/** `path` (inside `root`) from `root`, with forward slashes. */
const relativeTo = (root: string, path: string) => posix.join(...path.slice(root.length).split(/[\\/]/).filter(Boolean));

/**
 * The site's own stylesheets its pages link (`linkedBy`: each by its path from the top, and the pages linking it), and
 * those they import, kept for Assets as the review found each; and the fonts and pictures they use, brought on their
 * own. One missing, too large, or past the most kept is named in `skipped`. `used`: every file they name, kept or not.
 */
async function readSiteFiles(
  lookup: PictureLookup,
  realRoot: string,
  linkedBy: Map<string, Set<string>>,
  skipped: string[],
  here: string
): Promise<{ stylesheets: SiteFile[]; fonts: SiteFile[]; pictures: SiteFile[]; used: Set<string>; declared: CssDeclarations[] }> {
  const stylesheets: SiteFile[] = [];
  /** Each stylesheet's declared colors and fonts, and the stylesheets it imports (their paths from the top), for ordering them. */
  const declared = new Map<string, { css: CssDeclarations; imports: string[] }>();
  const fonts: SiteFile[] = [];
  const pictures: SiteFile[] = [];
  const missing: string[] = [];
  const missingUses: string[] = [];
  const tooLarge: string[] = [];
  const past: string[] = [];
  const used = new Set<string>();
  const seen = new Set<string>();
  const queue = [...linkedBy.keys()];
  /** The stylesheets pages link, as against those only another imports, in the order the pages name them. */
  const linked: string[] = [];
  const seeds = new Set(queue);
  /** The file at `rel`, as found; else null, its name kept with why. */
  const find = async (rel: string, max: number, gone: string[]): Promise<SiteFile | null> => {
    const segs = segmentsWithin([], rel);
    const at = segs && (await lookup.find(segs, max));
    if (at) return { rel: segs.join('/'), path: at.path, ...(at.stamp ? { stamp: at.stamp } : {}) };
    const size = segs ? await lookup.oversize?.(segs, max) : null;
    if (size) tooLarge.push(`${rel}: ${(size / MB).toFixed(1)} MB`);
    else gone.push(rel);
    return null;
  };
  while (queue.length) {
    const rel = queue.shift()!;
    if (seen.has(rel.toLowerCase())) continue;
    seen.add(rel.toLowerCase());
    used.add(rel);
    if (stylesheets.length >= MAX_SITE_FILES) {
      past.push(rel);
      continue;
    }
    const file = await find(rel, MAX_STYLESHEET_BYTES, missing);
    if (!file) continue;
    stylesheets.push(file);
    let css: string;
    try {
      css = decodePage(await readContained(realRoot, file.path, MAX_STYLESHEET_BYTES, file.stamp)).text;
    } catch {
      continue;
    }
    const dir = file.rel.split('/').slice(0, -1);
    // Its colors and fonts (#5513), read apart from what it uses: a sheet that can't be read for them still comes in.
    const imported: string[] = [];
    declared.set(file.rel, { css: readCssDeclarations(css), imports: imported });
    if (seeds.has(rel)) linked.push(file.rel);
    const refs = stylesheetRefs(css);
    const conditionally = new Set(refs.conditional);
    for (const r of refs.imports)
      if (isLocal(r)) {
        const segs = segmentsWithin(dir, splitHref(r).path);
        if (segs) {
          queue.push(segs.join('/'));
          // A sheet imported only for a media query is kept, but its colors and fonts are not the site's.
          if (!conditionally.has(r)) imported.push(segs.join('/'));
        }
      }
    for (const r of refs.urls) {
      if (!isLocal(r)) continue;
      const path = splitHref(r).path;
      const font = FONT.test(path);
      if (!font && !CSS_PICTURE.test(path)) continue;
      const segs = segmentsWithin(dir, path);
      const into = font ? fonts : pictures;
      const key = segs?.join('/');
      if (!key || used.has(key)) continue;
      used.add(key);
      if (into.length >= MAX_SITE_FILES) {
        past.push(key);
        continue;
      }
      const got = await find(key, MAX_PICTURE_BYTES, missingUses);
      if (got) into.push(got);
    }
  }
  if (missing.length)
    skipped.push(
      `${plural(missing.length, 'stylesheet', 'stylesheets')} a page links that ${missing.length === 1 ? 'isn’t' : 'aren’t'} in ${here} (${named(missing)}).`
    );
  if (missingUses.length)
    skipped.push(
      `${plural(missingUses.length, 'font or picture', 'fonts and pictures')} a stylesheet uses that ${missingUses.length === 1 ? 'isn’t' : 'aren’t'} in ${here} (${named(missingUses)}).`
    );
  if (tooLarge.length)
    skipped.push(
      `${plural(tooLarge.length, 'file', 'files')} the stylesheets use that ${tooLarge.length === 1 ? 'is' : 'are'} larger than the import takes (${named(tooLarge)}): a stylesheet can be at most ${MAX_STYLESHEET_BYTES / MB} MB, and a font or picture ${MAX_PICTURE_BYTES / MB} MB.`
    );
  if (past.length)
    skipped.push(
      `${plural(past.length, 'more stylesheet, font or picture', 'more stylesheets, fonts and pictures')} (${named(past)}): an import keeps at most ${MAX_SITE_FILES} of each.`
    );
  // In the order a page applies them: what a stylesheet imports before the stylesheet itself.
  // Each once, where it is first reached.
  const ordered: CssDeclarations[] = [];
  const placed = new Set<string>();
  const place = (rel: string) => {
    const sheet = declared.get(rel);
    if (!sheet || placed.has(rel)) return;
    placed.add(rel);
    for (const i of sheet.imports) place(i);
    ordered.push(sheet.css);
  };
  for (const rel of linked) place(rel);
  return { stylesheets, fonts, pictures, used, declared: ordered };
}
