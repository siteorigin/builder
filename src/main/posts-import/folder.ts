/**
 * A folder of Markdown posts, as Jekyll, Hugo, Eleventy or Astro keep them: each `*.md` or `*.mdx` file in the folder
 * and its subfolders (a year's, a topic's) is a post. A subfolder's `index.md` is named by its folder; in a Hugo site
 * the other files beside it are that post's own, not posts. The folder may also be the whole site's, whose
 * posts are then read from its `_posts`, `content/posts` or the like (POST_FOLDERS, findPosts). Files named with a leading `_` or `.`, and
 * a README, are not posts. Frontmatter gives the title, date, draft state, author, excerpt, categories, tags and
 * featured picture; a file without them is still a post, titled from its first heading or its name. The addresses its
 * settings give it are kept working (#2130). A post dated, or
 * set to be published, after today arrives as a draft, as the generators leave such a post out of the site.
 */
import { promises as fs } from 'node:fs';
import { AUTHOR_PROFILES_KEY, creditKey, readAuthorProfileNote } from '@shared/authors';
import { basename, join, posix } from 'node:path';
import type { LinkValue, RichText } from '@shared/types';
import { isCalendarDate, todayDate } from '@shared/dates';
import { checkCanonicalUrl } from '@shared/seo';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { emptyReport, htmlToPlain, htmlToRichText } from '@shared/html-reader';
import { markdownToHtml } from '@shared/markdown-html';
import { isLanguageCode } from '@shared/languages';
import { isFileAddress, normalizeFileAddress, normalizeRoute, validateSegment } from '@shared/routes';
import { readMdx } from './mdx';
import { readFrontmatter, type FrontValue, type Frontmatter } from './markdown';
import { MediaTable, segmentsWithin } from './media';
import { isInsideRoot, readContained } from './files';
import { folderLookup } from './pictures';
import {
  MAX_EXPORT_BYTES,
  MAX_IMPORT_POSTS,
  MAX_MARKDOWN_FILE_BYTES,
  POSTS_PER_BATCH,
  importedFolderId,
  overLimit,
  type KnownPosts,
  type ParsedSource,
  type ReportProgress,
  type SourceCredit,
  type SourcePost,
  type SourceTerm
} from './source';
import { linkNotes, pageLink, postLink, reportNotes, splitHref } from './notes';
import { readTemplates, templateNotes } from './templates';

const MARKDOWN = /\.(md|markdown|mdx)$/i;
const INDEX = /^index\.(md|markdown|mdx)$/i;
/**
 * Hugo's name for a translation of the post in the file beside it: `winter.fr.md` of `winter.md`, `index.ja.md` of a
 * page bundle's `index.md`. Its language is a code such as `ja`, `pt-br` or `zh-hant-tw`.
 */
const TRANSLATION = /^(.+)\.([^.]+)\.(md|markdown|mdx)$/i;
const LANGUAGES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
/**
 * A language's code, as a translation's file name gives it: a known language with a two-letter code (`ja`, `fr`,
 * `zh-hant-tw`), not a word (`old`, `v2`), nor a three-letter one that is also one (`new`, `bak`, `min`).
 */
function languageCode(code: string): boolean {
  if (!isLanguageCode(code) || !/^[a-z]{2}(-|$)/i.test(code)) return false;
  try {
    // The whole code must be well formed (`fr-v2` is not), and its language known (`sl-rozaj` is Slovenian).
    LANGUAGES.of(code);
    return LANGUAGES.of(code.slice(0, 2)) !== undefined;
  } catch {
    return false;
  }
}
/** The name of the file `name` is a translation of, by its own name (`winter` of `winter.fr.md`). */
const translationOf = (name: string): string | undefined => {
  const m = TRANSLATION.exec(name);
  return m && languageCode(m[2]) ? m[1] : undefined;
};
/** Jekyll names a post's file after its date: `2019-03-01-winter-workshop.md`. */
const DATED_NAME = /^(\d{4}-\d{2}-\d{2})-(.+)$/;

interface Found {
  /** From the chosen folder: `winter.md` or `winter/index.md`. */
  rel: string;
  /** The segments of the folder it is in, from the chosen folder. */
  dir: string[];
  /** The name its slug and title fall back to. */
  stem: string;
}

/**
 * Where a static site generator keeps its posts inside the site's folder: Jekyll, Hugo, Astro and Eleventy. When the
 * folder chosen is a site's, its posts are read from the first of these that has any, so its pages (`index.md`,
 * `about.md`) are not taken for posts and a picture addressed from the site's root (`/assets/cover.jpg`) is found there.
 */
const POST_FOLDERS = [
  ['_posts'],
  ['content', 'posts'],
  ['content', 'post'],
  ['content', 'blog'],
  ['src', 'content', 'blog'],
  ['src', 'content', 'posts']
];
/** The settings file a generator keeps at a site's root: Jekyll (and its Gemfile), Hugo, Astro, Eleventy. */
const SITE_CONFIG =
  /^(_config\.(ya?ml|toml)|gemfile|hugo\.(toml|ya?ml|json)|config\.(toml|ya?ml|json)|astro\.config\.[cm]?[jt]s|\.eleventy\.[cm]?js|eleventy\.config\.[cm]?[jt]s)$/i;

/** A Hugo site's settings file: its folders with an `index.md` are one post each, with that post's own files. */
const HUGO_CONFIG = /^hugo\.(toml|ya?ml|json)$/i;
/** Its older name, which other tools use too: Hugo's only when no other generator's settings are there. */
const OLD_HUGO_CONFIG = /^config\.(toml|ya?ml|json)$/i;
const OTHER_CONFIG = /^(_config\.(ya?ml|toml)|gemfile|astro\.config\.[cm]?[jt]s|\.eleventy\.[cm]?js|eleventy\.config\.[cm]?[jt]s)$/i;
/** Jekyll's settings file: its categories' folders may each hold a `_posts` of their own. */
const JEKYLL_CONFIG = /^(_config\.(ya?ml|toml)|gemfile)$/i;
/** The deepest a post is looked for, and the most files and folders looked at in all. */
const MAX_FOLDER_DEPTH = 16;
const MAX_FOLDER_ENTRIES = 50_000;

/**
 * What a walk has taken of the posts it found, by the import's limits (#3652): the new ones, and apart from them those
 * the project has already (`here`, by the file's path in the folder), so importing the folder again brings the rest.
 */
interface Count {
  here: (rel: string) => boolean;
  fresh: number;
  kept: number;
  over: number;
  overHere: number;
}
const counting = (here: Count['here']): Count => ({ here, fresh: 0, kept: 0, over: 0, overHere: 0 });

/** Whether the post at `rel` has room under the walk's limits, counted if so. */
function take(c: Count, rel: string): boolean {
  const here = c.here(rel);
  if ((here ? c.kept : c.fresh) >= MAX_IMPORT_POSTS) {
    if (here) c.overHere++;
    else c.over++;
    return false;
  }
  if (here) c.kept++;
  else c.fresh++;
  return true;
}

interface Walk {
  /** Subfolders' own posts, at any depth; otherwise only the folder's files and its subfolders' `index.md`. */
  deep: boolean;
  /** A folder with an `index.md` is one post, whose other files are its own (Hugo's page bundles). */
  bundles: boolean;
  /** Folders not looked into, by their paths from the chosen folder. */
  skip: string[];
  /** Told of each folder listed, with how many entries it holds, as the folder is looked through (#3691): the folder itself counts too, so a listing of an empty one is a step on. */
  listed?: (entries: number) => void;
}

/**
 * The posts of the chosen folder. A site's folder (one with a generator's settings file, or with no posts of its own
 * beside its home page `index.md`) is read from its posts folder; any other folder is read as the posts themselves,
 * even one that also holds a `_posts` folder (an archive with an old site inside it). A posts folder that cannot be
 * listed is said in `skipped`.
 */
async function findPosts(
  root: string,
  realRoot: string,
  skipped: string[],
  here: Count['here'],
  listed?: (entries: number) => void
): Promise<{ found: Found[]; count: Count }> {
  const top = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => e.name);
  const site = top.some((n) => SITE_CONFIG.test(n));
  const hugo = top.some((n) => HUGO_CONFIG.test(n)) || (top.some((n) => OLD_HUGO_CONFIG.test(n)) && !top.some((n) => OTHER_CONFIG.test(n)));
  // A site known to be another generator's is read as that one lays it out, whatever its folders are named.
  const bundledAt = (at: string[]) => hugo || (!site && at.join('/').startsWith('content/post'));
  const own = await findPostsIn(root, [], skipped, { deep: false, bundles: hugo, skip: [], listed }, counting(here));
  const ownPosts = !site && own.found.some((f) => !INDEX.test(f.rel));
  if (!ownPosts) {
    const jekyll = top.some((n) => JEKYLL_CONFIG.test(n));
    if (jekyll) {
      const posts = await findJekyllPosts(root, realRoot, skipped, here, listed);
      if (posts.found.length) return posts;
    }
    // Jekyll's `_posts` has been looked in already.
    for (const at of jekyll ? POST_FOLDERS.filter((f) => f[0] !== '_posts') : POST_FOLDERS) {
      // Never through a link that leads outside the chosen folder (`content` linked to another folder), and listed by
      // the real path checked, so a link swapped in for a folder on the way is not followed.
      const real = await fs.realpath(join(root, ...at)).catch(() => null);
      if (!real || !isInsideRoot(realRoot, real)) continue;
      try {
        const posts = await findPostsIn(root, at, skipped, { deep: true, bundles: bundledAt(at), skip: [], listed }, counting(here), real);
        if (posts.found.length) return posts;
      } catch (e) {
        skipped.push(`${at.join('/')}: it could not be read (${(e as Error).message}).`);
      }
    }
  }
  // The folder itself, all the way down: an old site's posts folder inside it stays that site's, and a site's themes
  // and the code it borrows hold examples, not its posts.
  const skip = ownPosts ? POST_FOLDERS.map((at) => at.join('/')) : site ? ['themes', 'vendor'] : [];
  return findPostsIn(root, [], skipped, { deep: true, bundles: hugo, skip, listed }, counting(here));
}

/** A Jekyll site's posts: its `_posts`, and each category folder's own (`movies/horror/_posts`). */
async function findJekyllPosts(
  root: string,
  realRoot: string,
  skipped: string[],
  here: Count['here'],
  listed?: (entries: number) => void
): Promise<{ found: Found[]; count: Count }> {
  const folders: string[][] = [['_posts']];
  let seen = 0;
  const look = async (at: string[]): Promise<void> => {
    const entries = await fs.readdir(join(root, ...at), { withFileTypes: true }).catch(() => []);
    listed?.(entries.length + 1);
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!e.isDirectory() || ++seen > MAX_FOLDER_ENTRIES) continue;
      if (e.name === '_posts' && at.length) folders.push([...at, e.name]);
      else if (!/^[._]/.test(e.name) && !['node_modules', 'vendor'].includes(e.name) && at.length < MAX_FOLDER_DEPTH)
        await look([...at, e.name]);
    }
  };
  await look([]);
  const found: Found[] = [];
  // One limit across every folder's posts.
  const count = counting(here);
  for (const at of folders) {
    const real = await fs.realpath(join(root, ...at)).catch(() => null);
    if (!real || !isInsideRoot(realRoot, real)) continue;
    try {
      found.push(...(await findPostsIn(root, at, skipped, { deep: true, bundles: false, skip: [], listed }, count, real)).found);
    } catch (e) {
      skipped.push(`${at.join('/')}: it could not be read (${(e as Error).message}).`);
    }
  }
  return { found, count };
}

/**
 * The posts of the folder `at` (segments from the chosen folder, listed at `dir`): its Markdown files, and those of its
 * subfolders, in name order. Folders named with a leading `_` or `.`, `node_modules` and links to folders are not
 * looked into. A subfolder that cannot be listed, and any not looked at, is said in `skipped`.
 */
async function findPostsIn(
  root: string,
  at: string[],
  skipped: string[],
  walk: Walk,
  count: Count,
  dir = join(root, ...at)
): Promise<{ found: Found[]; count: Count }> {
  const found: Found[] = [];
  let seen = 0;
  let cut = false;
  const add = (f: Found) => take(count, f.rel) && found.push(f);
  const list = async (path: string) => {
    const entries = await fs.readdir(path, { withFileTypes: true });
    walk.listed?.(entries.length + 1);
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };
  const post = (segs: string[], name: string) => {
    const index = INDEX.test(name) && segs.length > at.length;
    add({ rel: [...segs, name].join('/'), dir: segs, stem: index ? segs[segs.length - 1] : name.replace(MARKDOWN, '') });
  };
  /**
   * The post `name` (a file among `entries`, in the folder `segs`) is a translation of, said in `skipped`: Hugo's
   * `<name>.<language>.md` beside `<name>.md`. An import brings each post in one language, the one its own file is in.
   */
  const stems = new WeakMap<object, Map<string, string>>();
  /** The Markdown files among `entries` by their names without the extension, and lowercased as Hugo reads them. */
  const stemsOf = (entries: Awaited<ReturnType<typeof list>>): Map<string, string> => {
    let known = stems.get(entries);
    if (!known) {
      known = new Map();
      const files = entries.filter((o) => o.isFile() && MARKDOWN.test(o.name));
      // Each name as it is first, so a lowercase one never stands for another file of that exact name.
      for (const o of files) if (!known.has(o.name.replace(MARKDOWN, ''))) known.set(o.name.replace(MARKDOWN, ''), o.name);
      for (const o of files)
        if (!known.has(o.name.replace(MARKDOWN, '').toLowerCase())) known.set(o.name.replace(MARKDOWN, '').toLowerCase(), o.name);
      stems.set(entries, known);
    }
    return known;
  };
  const translated = (segs: string[], name: string, entries: Awaited<ReturnType<typeof list>>): boolean => {
    const stem = translationOf(name);
    if (stem === undefined) return false;
    const known = stemsOf(entries);
    const of = known.get(stem) ?? known.get(stem.toLowerCase());
    if (!of) return false;
    const rel = (n: string) => [...segs, n].join('/');
    // A shallow walk only looks for the folder's own posts, and the walk that brings them says so.
    if (walk.deep) skipped.push(`${rel(name)}: it is a translation of ${rel(of)}, and an import brings each post in one language.`);
    return true;
  };
  const visit = async (path: string, segs: string[], entries: Awaited<ReturnType<typeof list>>): Promise<void> => {
    for (const e of entries) {
      if (/^[._]/.test(e.name)) continue;
      if (++seen > MAX_FOLDER_ENTRIES) {
        cut = true;
        return;
      }
      if (e.isFile()) {
        if (MARKDOWN.test(e.name) && !/^readme\./i.test(e.name) && !translated(segs, e.name, entries)) post(segs, e.name);
        continue;
      }
      const inner = [...segs, e.name];
      if (!e.isDirectory() || e.name === 'node_modules' || walk.skip.includes(inner.join('/'))) continue;
      if (inner.length - at.length > MAX_FOLDER_DEPTH) {
        cut = true;
        continue;
      }
      let children: Awaited<ReturnType<typeof list>>;
      try {
        children = await list(join(path, e.name));
      } catch (err) {
        skipped.push(`${inner.join('/')}: it could not be read (${(err as Error).message}).`);
        continue;
      }
      const index = children.find((c) => c.isFile() && INDEX.test(c.name));
      if (index && (walk.bundles || !walk.deep)) {
        post(inner, index.name);
        // The bundle's other files are its own, but its translations are said to be left out.
        for (const c of children)
          if (c.isFile() && INDEX.test(c.name.replace(/\.[^.]+(?=\.[^.]+$)/, ''))) translated(inner, c.name, children);
      } else if (walk.deep) await visit(join(path, e.name), inner, children);
    }
  };
  await visit(dir, at, await list(dir));
  if (cut)
    skipped.push(
      `${at.join('/') || 'The folder'}: it holds too many files and folders, or folders too deep, to look through all of it. Choose a folder nearer the posts to bring the rest.`
    );
  return { found, count };
}

/** The settings a post's old addresses are read from: its own address, then the ones that send visitors to it. */
const ADDRESS_KEYS = ['url', 'permalink'] as const;
const REDIRECT_KEYS = ['aliases', 'redirect_from'] as const;
/** The most old addresses one post brings. */
const MAX_OLD_ADDRESSES = 50;

/**
 * One old address a setting gives, as a path from the old site's root, or why it can't be one. A directory's ends with
 * "/"; a file's (`/about.html`) is kept as it is.
 */
function oldAddress(value: string, key: string, own?: string): { path: string } | { why: string } {
  let at = value.trim();
  if (/[{}]|(?:^|\/):[a-z_]+/i.test(at)) return { why: 'it is a pattern the generator fills in, not an address' };
  const absolute = /^(?:https?:)?\/\//i.test(at);
  if (absolute) {
    try {
      const url = new URL(at, 'https://old.invalid');
      at = url.pathname + url.search;
    } catch {
      return { why: 'it is not an address' };
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(at)) return { why: 'it is not an address of a website' };
  at = at.replace(/#.*$/, '');
  if (at.includes('?')) return { why: 'an old address can’t have a query ("?…")' };
  if (/\\|%2f|%5c/i.test(at)) return { why: 'it is not an address' };
  try {
    at = decodeURIComponent(at);
  } catch {
    // Kept as written.
  }
  if (!at.startsWith('/')) {
    // Hugo reads a relative alias from beside the post's old address: known only when its `url` gives that, since the
    // file's own folder need not be where its page was.
    if (key === 'aliases' && !own)
      return { why: 'it is relative to where the post used to be: write it from the site’s root, starting with "/"' };
    at = key === 'aliases' ? posix.join(posix.dirname(own!.replace(/(?<=.)\/$/, '')), at) : `/${at}`;
  }
  // A post's own address written as the file the generator made (`/news/post/index.html`) is its folder's.
  if ((ADDRESS_KEYS as readonly string[]).includes(key)) at = at.replace(/\/index\.html$/i, '/');
  if (at.split('/').some((s) => s === '.' || s === '..')) return { why: 'it is not an address' };
  const file = at.endsWith('/') ? null : normalizeFileAddress(at);
  return { path: file ?? (at.endsWith('/') ? at : `${at}/`) };
}

/** The old addresses a post's settings give it, each once, and what was left out. */
function oldAddresses(data: Record<string, FrontValue>, unreadable: string[]): { addresses: string[]; notes: string[]; unfit: number } {
  const addresses = new Set<string>();
  const notes: string[] = [];
  let unfit = 0;
  let own: string | undefined;
  for (const key of [...ADDRESS_KEYS, ...REDIRECT_KEYS]) {
    if (unreadable.includes(key)) notes.push(`Its ${key} setting could not be read, so no old address was kept from it.`);
    const v = data[key];
    // `permalink: false` (Eleventy) gives no page, so no address.
    for (const value of typeof v === 'string' ? [v] : Array.isArray(v) ? v : []) {
      if (!value.trim()) continue;
      const shown = value.trim().slice(0, 200);
      const read = value.length > 2000 ? { why: 'it is too long' } : oldAddress(value, key, own);
      if (key === 'url' && 'path' in read) own = read.path;
      if ('why' in read) {
        if (++unfit <= MAX_OLD_ADDRESSES) notes.push(`Its old address (${shown}) can’t keep working, because ${read.why}.`);
      } else addresses.add(read.path);
    }
  }
  const all = [...addresses];
  if (all.length > MAX_OLD_ADDRESSES) notes.push(`Only its first ${MAX_OLD_ADDRESSES} old addresses were kept.`);
  return { addresses: all.slice(0, MAX_OLD_ADDRESSES), notes, unfit };
}

/** The longest title, name or label read: the plan shortens what it keeps, and says so. */
const FIELD_CHARS = 1000;
/** The frontmatter keys a post's featured picture is written under, the first that has one naming it. */
const PICTURE_KEYS = ['image', 'featured_image', 'featuredimage', 'cover', 'thumbnail', 'hero', 'banner', 'heroimage', 'images'];
const text = (v: FrontValue | undefined): string | undefined => {
  const t = typeof v === 'string' ? v.trim() : Array.isArray(v) ? v[0]?.trim() : undefined;
  return t ? t.slice(0, FIELD_CHARS) : undefined;
};

/**
 * A post's byline (#4334): every name its `authors` gives (Hugo's, and a Markdown copy's of several), else its `author`
 * (one name, or a list), in order; a YAML null is no one, so a name written "null" is none either. A name is the site's author only where the file's
 * `siteorigin_author_profiles` (a Markdown copy's, AUTHOR_PROFILES_KEY) names that author at its place in the list as
 * written, under the name it has there: a byline edited since, its names moved or changed, is credited by name, and
 * said to be.
 */
function bylineOf(data: Record<string, FrontValue>, notes: string[]): SourceCredit[] {
  // Each place of the list as written, a YAML null or a blank one naming no one, so a line counts the places its copy
  // wrote; a list that names no one is no byline.
  const slotsOf = (v: FrontValue | undefined): SourceCredit[] =>
    (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []).map((n) => {
      const name = n.trim().slice(0, FIELD_CHARS);
      return { name: /^(?:null|~)$/i.test(name) ? '' : name };
    });
  const listed = slotsOf(data.authors);
  const slots = listed.some((c) => c.name) ? listed : slotsOf(data.author);
  const profiles = data[AUTHOR_PROFILES_KEY];
  let unmatched = 0;
  for (const line of typeof profiles === 'string' ? [profiles] : Array.isArray(profiles) ? profiles : []) {
    const said = readAuthorProfileNote(line);
    const at = said ? slots[said.position - 1] : undefined;
    if (said && at && !at.authorId && creditKey(at.name) === creditKey(said.name)) at.authorId = said.authorId;
    else unmatched++;
  }
  if (unmatched)
    notes.push(
      unmatched === 1
        ? `A line of its ${AUTHOR_PROFILES_KEY} setting no longer matches a name in its byline, and was left out: the name is credited as written.`
        : `${unmatched} lines of its ${AUTHOR_PROFILES_KEY} setting no longer match names in its byline, and were left out: the names are credited as written.`
    );
  return slots.filter((c) => c.name);
}

const FULL_MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december'
];
/** A month as a person writes it: its first three letters (`Jul`), `Sept`, or the whole name. */
const monthOf = (word: string): number => {
  const w = word.toLowerCase();
  return FULL_MONTHS.findIndex((n) => w === n || w === n.slice(0, 3) || (w === 'sept' && n === 'september')) + 1;
};
/** What may follow a written date: a time, with or without a zone (`10:00`, `10:00:00 GMT`, `10:00 PM`). */
const TIME_TAIL = String.raw`(?:[ \t,T]+(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:[ \t]?[AaPp][Mm])?(?:[ \t]?(?:Z|UTC|UT|GMT|[ECMP][SD]T|[+-](?:[01]\d|2[0-3]):?[0-5]\d))?)?`;
const WEEKDAY = String.raw`(?:(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?\.?,?[ \t]+)?`;
const WRITTEN_DAY = new RegExp(
  String.raw`^${WEEKDAY}(?:([A-Za-z]{3,9})\.?[ \t]+(\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th)?[ \t]+(?:of[ \t]+)?([A-Za-z]{3,9})\.?),?[ \t]+(\d{4})${TIME_TAIL}$`,
  'i'
);
/** Whether a setting is written as a day (`Feb 30 2024`), whether or not the calendar has it: the note says so. */
const looksDated = (t: string): boolean =>
  /^\d{4}-\d{2}-\d{2}/.test(t) || /^(?:[A-Za-z]{3,9}\.? +\d{1,2}|\d{1,2}(?:st|nd|rd|th)? +[A-Za-z]{3,9})\b.*\d{4}/.test(t);

/**
 * A date as frontmatter writes one (`2019-03-01`, `2019-03-01T10:00:00Z`, `2019-03-01 10:00`) or as a person does, as
 * Astro's starters do (`Jul 08 2022`, `June 1, 2024`, `1 June 2024`), as the calendar day it names, never moved across a
 * time zone.
 */
function day(v: FrontValue | undefined): string | null {
  const t = typeof v === 'string' ? v.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return isCalendarDate(t.slice(0, 10)) ? t.slice(0, 10) : null;
  const m = WRITTEN_DAY.exec(t);
  if (!m) return null;
  const month = monthOf(m[1] ?? m[4]);
  if (!month) return null;
  const d = `${m[5]}-${String(month).padStart(2, '0')}-${(m[2] ?? m[3]).padStart(2, '0')}`;
  return isCalendarDate(d) ? d : null;
}

/** The settings a post's date is read from, first to last. */
const DATE_KEYS = ['date', 'pubdate', 'publishdate', 'published_at', 'published'] as const;
/** Hugo's `publishDate` and its other names, in the order Hugo takes them: when a post is published, apart from its date. */
/** The settings a post's last revision is read from (Astro `updatedDate`, Hugo `lastmod`, Jekyll `last_modified_at`). */
const UPDATED_KEYS = ['updateddate', 'lastmod', 'last_modified_at', 'updated', 'modified'] as const;
const PUBLISH_KEYS = ['publishdate', 'pubdate', 'published'] as const;

/** Every frontmatter setting a post is read from, under each name a generator gives it. Any other is left out, and said to be. */
const READ_KEYS = new Set<string>([
  ...['title', 'slug', 'draft', 'description', 'excerpt', 'summary', 'author', 'authors', AUTHOR_PROFILES_KEY, 'alt', 'noindex'],
  ...['canonical_url', 'canonicalurl', 'canonical', 'categories', 'category', 'tags', 'tag', 'keywords'],
  ...DATE_KEYS,
  ...UPDATED_KEYS,
  ...PUBLISH_KEYS,
  ...ADDRESS_KEYS,
  ...REDIRECT_KEYS,
  ...PICTURE_KEYS,
  ...PICTURE_KEYS.map((k) => `${k}_alt`)
]);
/** The most settings left out that one post's note names; the rest are counted. */
const NAMED_SETTINGS = 10;

/**
 * The note naming the frontmatter settings a post has no place for (`custom_owner`, a Hugo `[params]` table), so an
 * archive's own settings are never lost without a word. One that could not be read is said so already, and not again.
 */
function leftOutSettings(fm: Frontmatter): string | undefined {
  const unreadable = new Set(fm.unreadable);
  const read = Object.keys(fm.data).filter((k) => !unreadable.has(k));
  const names = [...new Set([...read, ...(fm.skipped ?? [])])].filter((k) => !READ_KEYS.has(k));
  if (!names.length) return undefined;
  const shown = names.slice(0, NAMED_SETTINGS).map((k) => `“${k.length > 60 ? `${k.slice(0, 60)}…` : k}”`);
  const more = names.length - shown.length;
  const one = names.length === 1;
  return `Left out its frontmatter ${one ? 'setting' : 'settings'} ${shown.join(', ')}${more ? `, and ${more} more` : ''}: a post has no place to keep ${one ? 'it' : 'them'}.`;
}

/** Why a setting given a value could not be read: JavaScript worked out when it runs (`---js`), or anything else. */
function cantRead(key: string, script?: string[]): string {
  return script?.includes(key) ? `its ${key} setting is JavaScript the import can’t read` : `its ${key} setting could not be read`;
}

/**
 * Why a post whose settings give a date has none: the first date setting that is not a day of the calendar, quoted, or
 * one that could not be read. `published: true` (Jekyll) is a draft setting, not a date.
 */
function unreadDate(data: Record<string, FrontValue>, unreadable: string[], script?: string[]): string | undefined {
  for (const k of DATE_KEYS) {
    if (unreadable.includes(k)) return cantRead(k, script);
    const v = data[k];
    if (v === undefined || (k === 'published' && typeof v === 'boolean')) continue;
    const shown = (Array.isArray(v) ? v.join(', ') : String(v)).trim();
    if (!shown) continue;
    return `its ${k} “${shown.length > 40 ? `${shown.slice(0, 40)}…` : shown}” is not a date, such as 2024-03-01`;
  }
  return undefined;
}

/**
 * A file's text, and whether it was not UTF-8: its bytes that are not are read as replacement characters. A NUL byte,
 * which no text file holds, is UTF-16 saved without its mark.
 */
function decodeText(bytes: Uint8Array): { text: string; notUtf8: boolean } {
  try {
    if (bytes.includes(0)) throw new Error('UTF-16');
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), notUtf8: false };
  } catch {
    return { text: new TextDecoder('utf-8').decode(bytes), notUtf8: true };
  }
}

/** Categories or tags: a list, or words in one value (separated by commas, or for Jekyll's categories by spaces). */
function termList(v: FrontValue | undefined, spaces: boolean): SourceTerm[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? (v.includes(',') ? v.split(',') : spaces ? v.split(/\s+/) : [v]) : [];
  const out: SourceTerm[] = [];
  for (const r of raw) {
    const label = r.trim().slice(0, FIELD_CHARS);
    if (label && !out.some((t) => t.label.toLowerCase() === label.toLowerCase())) out.push({ label });
  }
  return out;
}

/**
 * The posts of the Markdown folder `root`. With `emit`, posts are handed to it in batches as they are read
 * (POSTS_PER_BATCH at a time, in order), and the source returned holds only those read after the last batch.
 */
export async function readMarkdownFolder(
  root: string,
  pages: RichPages,
  emit?: (posts: SourcePost[]) => void,
  progress?: ReportProgress,
  known?: KnownPosts
): Promise<ParsedSource> {
  const realRoot = await fs.realpath(root);
  const label = basename(root);
  const skipped: string[] = [];
  const folder = importedFolderId(realRoot);
  // The files of this folder the collection imported into has already (#3652), as the plan knows them again.
  const here = new Set(known && Object.hasOwn(known.here.files, folder) ? known.here.files[folder] : []);
  // The files and folders looked through: how many there are is known only once they all have been.
  let looked = 0;
  progress?.({ phase: 'folder', done: 0 });
  const { found, count } = await findPosts(
    root,
    realRoot,
    skipped,
    (rel) => here.has(rel),
    progress && ((n) => progress({ phase: 'folder', done: (looked += n) }))
  );
  if (!found.length)
    throw new Error(
      `${label} has no Markdown posts (.md or .mdx files) in it. Choose the site’s folder, or the folder that holds its posts.`
    );
  const lookup = folderLookup(root, realRoot);
  const media = new MediaTable(lookup);
  const today = todayDate();
  let total = 0;
  const read: Array<{ f: Found; key: string; text: string; notUtf8: boolean; n: number }> = [];
  // The new posts are read first, so those already here never take the room of the ones an import again is for (#3652);
  // then each is put back in its place.
  const order = [...found.keys()].sort((a, b) => Number(here.has(found[a].rel)) - Number(here.has(found[b].rel)) || a - b);
  for (const [i, n] of order.entries()) {
    const f = found[n];
    progress?.({ phase: 'files', done: i, total: found.length });
    try {
      const bytes = await readContained(realRoot, join(root, f.rel), MAX_MARKDOWN_FILE_BYTES);
      total += bytes.length;
      if (total > MAX_EXPORT_BYTES) {
        const rest = order.length - i;
        skipped.push(
          `${rest === 1 ? f.rel : `${rest} posts, ${f.rel} among them`}: the folder’s posts are larger than an import reads at once.`
        );
        break;
      }
      const { text, notUtf8 } = decodeText(bytes);
      read.push({ f, key: `md:${f.rel}`, text, notUtf8, n });
    } catch (e) {
      skipped.push(`${f.rel}: ${(e as Error).message}`);
    }
  }
  read.sort((a, b) => a.n - b.n);
  // Every post's file and slug first, so a post can link to one read after it.
  const byFile = new Map(read.map((r) => [r.f.rel.toLowerCase(), r.key]));
  // And by its name alone, as a generator's ref names a post from wherever its files are kept (`{{< ref "winter.md" >}}`,
  // `{% post_url 2019-03-01-winter %}`): only a name one post has. A bundle's `index.md` is named by its folder.
  const byStem = new Map<string, string | null>();
  for (const r of read) {
    const s = r.f.stem.toLowerCase();
    byStem.set(s, byStem.has(s) ? null : r.f.rel);
  }
  const slugs = new Map<string, string | null>();
  const byAddress = new Map<string, string | null>();
  // Each post's settings are read before any post is: a step of its own (#3691).
  const fronts = read.map((r, n) => {
    progress?.({ phase: 'index', done: n, total: read.length });
    const fm = readFrontmatter(r.text);
    const named = DATED_NAME.exec(r.f.stem);
    // A day the calendar has, or none: `2023-02-30-notes.md` is named, not dated.
    const dated = named && isCalendarDate(named[1]) ? named : null;
    const slug = text(fm.data.slug) ?? (named ? named[2] : r.f.stem);
    const s = slug.toLowerCase();
    slugs.set(s, slugs.has(s) ? null : r.key);
    const old = oldAddresses(fm.data, fm.unreadable);
    // An old address one post alone gives is that post's, whatever another post's slug it ends in.
    // Only one that can be kept: spelled as the website's addresses are, or a file's, exactly as it was. Not by its
    // depth, which counts from the folder the website is published in.
    for (const at of old.addresses.filter((a) =>
      isFileAddress(a)
        ? !/^\/assets\//i.test(a)
        : normalizeRoute(a) === a &&
          a
            .split('/')
            .filter(Boolean)
            .every((s) => !validateSegment(s))
    )) {
      byAddress.set(at, byAddress.has(at) && byAddress.get(at) !== r.key ? null : r.key);
    }
    return { ...r, fm, slug, old, dated: dated?.[1] ?? null };
  });

  // From here each file's text is let go of once its post is read.
  read.length = 0;
  const posts: SourcePost[] = [];
  const add = (post: SourcePost) => {
    posts.push(post);
    if (emit && posts.length >= POSTS_PER_BATCH) emit(posts.splice(0, posts.length));
  };
  const toRead = fronts.length;
  while (fronts.length) {
    progress?.({ phase: 'items', done: toRead - fronts.length, total: toRead });
    const { f, key, fm, slug, old, dated, notUtf8 } = fronts.shift()!;
    const report = emptyReport();
    const notes: string[] = notUtf8
      ? [
          'It is not saved as UTF-8 text, so some of its letters may have come out wrong. Check its text, or save the file as UTF-8 and import it again.'
        ]
      : [];
    if (fm.problems.length) notes.push(`Some of its settings could not be read (${fm.problems.slice(0, 3).join('; ')}).`);
    const left = leftOutSettings(fm);
    if (left) notes.push(left);
    // A ref's post, by its path from the post, or else by its name alone (a section's `_index.md` is no post). Only
    // the address a ref becomes is read this way: a link written as an address is read by its path alone.
    const ref = (path: string): string | null => {
      const segs = segmentsWithin(f.dir, path);
      if (segs && byFile.has(segs.join('/').toLowerCase())) return path;
      const names = path.split('/').filter(Boolean);
      if (INDEX.test(names.at(-1) ?? '')) names.pop();
      const stem = names.at(-1)?.replace(MARKDOWN, '').toLowerCase();
      const rel = stem && stem !== '_index' ? byStem.get(stem) : null;
      return rel ? posix.relative(f.dir.join('/'), rel) : null;
    };
    let unread = false;
    let source = fm.body;
    if (/\.mdx$/i.test(f.rel)) {
      try {
        const mdx = readMdx(source);
        source = mdx.text;
        notes.push(...mdx.notes);
      } catch (e) {
        source = '';
        unread = true;
        notes.push(`Its text could not be read as MDX: ${(e as Error).message.slice(0, 200)}`);
      }
    }
    const templates = readTemplates(source, ref);
    report.embedLinks += templates.embedLinks;
    notes.push(...templateNotes(templates));
    const links = linkNotes();
    /** Links named above whose words alone are kept, which the report's count then leaves out. */
    let namedLost = 0;
    const lost = (href: string): null => {
      namedLost++;
      links.add(href, 'was left as plain words: its address could not be kept.');
      return null;
    };
    const link = (href: string, newTab: boolean, rel: string[] = []): LinkValue | null => {
      const t = href.trim();
      // A link to a collection's index, an entry or a library file by its ID names one of the project it was written for,
      // not this one.
      if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#') || t.startsWith('//')) {
        const link = linkFromTarget(t.startsWith('//') ? `https:${t}` : t, pages, newTab, rel);
        if (!link && t.startsWith('#')) return lost(t);
        return link?.type === 'collection' || link?.type === 'entry' || link?.type === 'document' ? null : link;
      }
      const { path, query, section } = splitHref(t);
      const toPost = (post: string) => postLink(post, t, query, section, newTab, links);
      const gone = () => (query || section ? lost(t) : null);
      // The post that had this very address, if one alone did. An encoded slash is no part of a path.
      const had = (): string | null | undefined => {
        if (!path.startsWith('/') || /%2f|%5c/i.test(path)) return undefined;
        let written = path;
        try {
          written = decodeURIComponent(path);
        } catch {
          // Looked for as written.
        }
        const folder = written.replace(/\/index\.html$/i, '/').toLowerCase();
        return [written, folder, `${folder}/`].map((a) => byAddress.get(a)).find((k) => k !== undefined);
      };
      // Another post of the folder, by its file.
      if (MARKDOWN.test(path)) {
        // Where it names a file as written (from the post's folder, or from the chosen folder for a leading slash),
        // then a post that had this address; only then each folder above the post, nearest first: a generator
        // reads `/blog/a.md` from its input folder (`content/`), and `blog/a.md` from the post's folder or there.
        const from = (n: number) => {
          const segs = segmentsWithin(f.dir.slice(0, n), path.replace(/^\/+/, ''));
          return segs ? byFile.get(segs.join('/').toLowerCase()) : undefined;
        };
        let post = from(path.startsWith('/') ? 0 : f.dir.length) || had();
        for (let n = f.dir.length - 1; n >= 0 && post === undefined; n--) post = from(n);
        return post ? toPost(post) : gone();
      }
      const page = path.startsWith('/') ? pageLink(path, t, query, section, pages, newTab, links) : null;
      if (page) return page;
      const old = had();
      if (old) return toPost(old);
      // An address ending in another post's slug (`/blog/winter-workshop/`, `../winter-workshop/`).
      // A generator's page address may end in `.html` or `/index.html` (Jekyll, Hugo's uglyURLs). A post's own name
      // is tried as written first, so `release.html.md` is not taken for `release.md`.
      const parts = path
        .split('/')
        .filter(Boolean)
        .map((n) => n.toLowerCase());
      const names = [parts.at(-1)];
      if (parts.at(-1) && /^index\.html?$/.test(parts.at(-1)!)) names.push(parts.at(-2));
      const last = names.flatMap((n) => (n ? [n, n.replace(/\.html?$/, '')] : [])).find((n) => slugs.has(n));
      const post = last ? slugs.get(last) : undefined;
      return post ? toPost(post) : gone();
    };
    let body = templates.text;
    let title = text(fm.data.title);
    if (!title) {
      // A file without a title in its settings is titled by its first heading, which then leaves the text.
      // Its words are read to the line's end, less any closing hashes: one pass, however many spaces the line holds.
      const start = body.search(/\S/);
      const h1 = start < 0 ? null : /^#[ \t]+(\S[^\n\r\u2028\u2029]*)/.exec(body.slice(start));
      if (h1) {
        try {
          const words = h1[1].trimEnd();
          const hashes = /\s#+$/.exec(words);
          title = htmlToPlain(markdownToHtml(hashes ? words.slice(0, hashes.index) : words)).slice(0, FIELD_CHARS);
          body = body.slice(start + h1[0].length);
        } catch {
          // Titled by its name instead, the heading left in its text.
        }
      }
    }
    title ||= f.stem.replace(DATED_NAME, '$2').replace(/[-_]+/g, ' ').trim() || 'Untitled post';
    let blocks: RichText;
    try {
      blocks = unread ? [] : htmlToRichText(markdownToHtml(body), { image: (img) => media.key(img.src, f.dir), link }, report);
    } catch (e) {
      blocks = [];
      unread = true;
      notes.push(`Its text could not be read: ${(e as Error).message}`);
    }
    report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
    notes.push(...reportNotes(report), ...links.list());
    const date = DATE_KEYS.map((k) => day(fm.data[k])).find((d) => d !== null) ?? dated;
    const badDate = date ? undefined : unreadDate(fm.data, fm.unreadable, fm.script);
    let { draft, reason }: { draft: boolean; reason?: string } = unread
      ? { draft: true, reason: 'its text could not be read' }
      : draftOf(fm.data, fm.unreadable, fm.script);
    // A date its JavaScript works out may be any day, one still to come among them: no other date answers for it, and
    // it is what the review names. `published` is a draft setting first.
    const scriptDate = fm.script?.find((k) => k !== 'published' && (DATE_KEYS as readonly string[]).includes(k));
    if (scriptDate && (!draft || fm.script!.includes('draft') || fm.script!.includes('published')))
      [draft, reason] = [true, cantRead(scriptDate, fm.script)];
    const held = draft ? undefined : scheduleOf(fm.data, fm.unreadable, date, today, fm.script);
    if (held) [draft, reason] = [true, held];
    const full = (v: FrontValue | undefined) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 20 * FIELD_CHARS) : undefined);
    const summary = full(fm.data.description) ?? full(fm.data.excerpt) ?? full(fm.data.summary);
    let excerpt: string | undefined;
    try {
      excerpt = summary ? htmlToPlain(markdownToHtml(summary)) : undefined;
    } catch {
      notes.push('Its excerpt could not be read, so it was left out.');
    }
    // A YAML null names no picture and describes none.
    const given = (k: string) => {
      const t = text(fm.data[k]);
      return t && !/^(?:null|~)$/i.test(t) ? t : undefined;
    };
    const pictureKey = PICTURE_KEYS.find(given);
    const picture = pictureKey ? given(pictureKey) : undefined;
    // Its description: the one beside the key the picture came from, or one beside a key that names no other picture
    // (`image_alt` for a `cover`), or else a plain `alt`.
    const altKeys = [`${pictureKey}_alt`, ...PICTURE_KEYS.filter((k) => k !== pictureKey && !given(k)).map((k) => `${k}_alt`), 'alt'];
    const pictureAlt = picture ? altKeys.map(given).find(Boolean)?.replace(/\s+/g, ' ') : undefined;
    const credits = bylineOf(fm.data, notes);
    const updatedAt = UPDATED_KEYS.map((k) => day(fm.data[k])).find((d) => d !== null);
    const canonicalValue = fm.data.canonical_url ?? fm.data.canonicalurl ?? fm.data.canonical;
    const canonicalRaw = typeof canonicalValue === 'string' ? canonicalValue.trim() : undefined;
    const canonical = canonicalRaw ? checkCanonicalUrl(canonicalRaw) : undefined;
    if (canonical && (!canonical.ok || !canonical.url))
      notes.push(
        `Its canonical address (${canonicalRaw!.slice(0, 200)}) was left out: ${canonical.ok ? 'it is empty' : canonical.message.charAt(0).toLowerCase() + canonical.message.slice(1).replace(/\.$/, '')}.`
      );
    const noindex = fm.data.noindex === true || (typeof fm.data.noindex === 'string' && /^(?:true|yes)$/i.test(fm.data.noindex.trim()));
    const seo = { ...(canonical?.ok && canonical.url ? { canonical: canonical.url } : {}), ...(noindex ? { noindex: true as const } : {}) };
    notes.push(...old.notes);
    add({
      key,
      from: f.rel,
      ...(unread ? { unread: true } : {}),
      title: title.slice(0, 400),
      slug,
      date,
      draft: draft || !date,
      ...(reason ? { draftReason: reason } : !date && !draft ? { draftReason: badDate ?? 'it has no publication date' } : {}),
      ...(credits.length ? { credits } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(Object.keys(seo).length ? { seo } : {}),
      ...(old.addresses.length ? { oldAddresses: old.addresses } : {}),
      ...(old.unfit ? { unfitAddresses: old.unfit } : {}),
      ...(excerpt ? { excerpt } : {}),
      categories: termList(fm.data.categories ?? fm.data.category, true),
      tags: termList(fm.data.tags ?? fm.data.tag ?? fm.data.keywords, false),
      body: blocks,
      ...(picture ? { featured: media.key(picture, f.dir), ...(pictureAlt ? { featuredAlt: pictureAlt } : {}) } : {}),
      notes
    });
  }
  await media.resolve(progress);
  if (count.over) skipped.push(overLimit(count.over, ['post', 'posts'], MAX_IMPORT_POSTS, 'folder'));
  if (count.overHere) skipped.push(overLimit(count.overHere, ['post', 'posts'], MAX_IMPORT_POSTS, 'folder', true));
  return { kind: 'markdown', label, pictures: lookup.origin, folder, posts, media: media.items, skipped };
}

/**
 * Why a post is held until a day still to come, or one that can't be told: its date, or its publication setting, is
 * after `today`. Calendar days only, as a post keeps them, so one set for later today is published. Of the publication
 * settings the first one set decides, as Hugo takes them.
 */
function scheduleOf(
  data: Record<string, FrontValue>,
  unreadable: string[],
  date: string | null,
  today: string,
  script?: string[]
): string | undefined {
  let publishDay: string | null = null;
  for (const k of PUBLISH_KEYS) {
    if (unreadable.includes(k)) return cantRead(k, script);
    const v = data[k];
    if (v === undefined || typeof v === 'boolean' || !String(v).trim()) continue;
    publishDay = day(v);
    if (!publishDay) return `its ${k} “${String(v).trim().slice(0, 40)}” is not a date, such as 2024-03-01`;
    break;
  }
  return [date, publishDay].some((d) => d && d > today) ? 'it was scheduled, not yet published' : undefined;
}

/**
 * Whether a post is a draft: `draft: true` (Hugo, Eleventy, Astro) or `published: false` (Jekyll). A post saying
 * neither is published, as every generator publishes it; one whose draft setting can't be read stays a draft.
 */
function draftOf(data: Record<string, FrontValue>, unreadable: string[], script?: string[]): { draft: boolean; reason?: string } {
  const d = data.draft;
  const p = data.published;
  const key = unreadable.includes('draft') ? 'draft' : 'published';
  if (unreadable.includes(key))
    return {
      draft: true,
      reason: script?.includes(key) ? 'its draft setting is JavaScript the import can’t read' : 'its draft setting could not be read'
    };
  if (d !== undefined && typeof d !== 'boolean') return { draft: true, reason: 'its draft setting is not true or false' };
  // A published date that is no day of the calendar is said as a date, not as a true-or-false setting.
  if (typeof p === 'string' && looksDated(p.trim()) && !day(p))
    return { draft: true, reason: `its published “${p.trim().slice(0, 40)}” is not a date, such as 2024-03-01` };
  if (p !== undefined && typeof p !== 'boolean' && !day(p)) return { draft: true, reason: 'its published setting is not true or false' };
  if (d === true) return { draft: true };
  if (p === false) return { draft: true };
  return { draft: false };
}
