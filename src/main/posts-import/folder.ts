/**
 * A folder of Markdown posts, as Jekyll, Hugo, Eleventy or Astro keep them: each `*.md` file in the folder is a post,
 * and so is each subfolder's `index.md` (a post kept with its pictures). The folder may also be the whole site's, whose
 * posts are then read from its `_posts`, `content/posts` or the like (POST_FOLDERS, findPosts). Files named with a leading `_` or `.`, and
 * a README, are not posts. Frontmatter gives the title, date, draft state, author, excerpt, categories, tags and
 * featured picture; a file without them is still a post, titled from its first heading or its name. A post dated, or
 * set to be published, after today arrives as a draft, as the generators leave such a post out of the site.
 */
import { promises as fs } from 'node:fs';
import { basename, join, posix } from 'node:path';
import type { LinkValue, RichText } from '@shared/types';
import { isArticleDate, todayArticleDate } from '@shared/articles';
import { checkCanonicalUrl } from '@shared/seo';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { emptyReport, htmlToPlain, htmlToRichText } from './html';
import { markdownToHtml } from '@shared/markdown-html';
import { readFrontmatter, type FrontValue } from './markdown';
import { MediaTable, segmentsWithin } from './media';
import { isInsideRoot, readContained } from './files';
import { MAX_EXPORT_BYTES, MAX_IMPORT_POSTS, MAX_MARKDOWN_FILE_BYTES, POSTS_PER_BATCH, type ParsedSource, type SourcePost, type SourceTerm } from './source';
import { linkNotes, pageLink, postLink, reportNotes, splitHref } from './notes';
import { readTemplates, templateNotes } from './templates';

const MARKDOWN = /\.(md|markdown)$/i;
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
const POST_FOLDERS = [['_posts'], ['content', 'posts'], ['content', 'post'], ['content', 'blog'], ['src', 'content', 'blog'], ['src', 'content', 'posts']];
/** The settings file a generator keeps at a site's root: Jekyll (and its Gemfile), Hugo, Astro, Eleventy. */
const SITE_CONFIG = /^(_config\.(ya?ml|toml)|gemfile|hugo\.(toml|ya?ml|json)|config\.(toml|ya?ml|json)|astro\.config\.[cm]?[jt]s|\.eleventy\.[cm]?js|eleventy\.config\.[cm]?[jt]s)$/i;

/**
 * The posts of the chosen folder. A site's folder (one with a generator's settings file, or with no posts of its own
 * beside its home page `index.md`) is read from its posts folder; any other folder is read as the posts themselves,
 * even one that also holds a `_posts` folder (an archive with an old site inside it). A posts folder that cannot be
 * listed is said in `skipped`.
 */
async function findPosts(root: string, realRoot: string, skipped: string[]): Promise<{ found: Found[]; over: number }> {
  const own = await findPostsIn(root, []);
  const site = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).some((e) => e.isFile() && SITE_CONFIG.test(e.name));
  if (!site && own.found.some((f) => !/^index\.(md|markdown)$/i.test(f.rel))) return own;
  for (const at of POST_FOLDERS) {
    // Never through a link that leads outside the chosen folder (`content` linked to another folder), and listed by
    // the real path checked, so a link swapped in for a folder on the way is not followed.
    const real = await fs.realpath(join(root, ...at)).catch(() => null);
    if (!real || !isInsideRoot(realRoot, real)) continue;
    try {
      const posts = await findPostsIn(root, at, real);
      if (posts.found.length) return posts;
    } catch (e) {
      skipped.push(`${at.join('/')}: it could not be read (${(e as Error).message}).`);
    }
  }
  return own;
}

/**
 * The posts of the folder `at` (segments from the chosen folder, listed at `dir`): its Markdown files, and its
 * subfolders' `index.md`.
 */
async function findPostsIn(root: string, at: string[], dir = join(root, ...at)): Promise<{ found: Found[]; over: number }> {
  const found: Found[] = [];
  let over = 0;
  const add = (f: Found) => (found.length < MAX_IMPORT_POSTS ? found.push(f) : over++);
  const rel = (...segs: string[]) => [...at, ...segs].join('/');
  const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries.slice(0, 20_000)) {
    if (/^[._]/.test(e.name)) continue;
    if (e.isFile() && MARKDOWN.test(e.name) && !/^readme\./i.test(e.name)) add({ rel: rel(e.name), dir: at, stem: e.name.replace(MARKDOWN, '') });
    else if (e.isDirectory() && e.name !== 'node_modules') {
      for (const index of ['index.md', 'index.markdown']) {
        const st = await fs.lstat(join(dir, e.name, index)).catch(() => null);
        if (st?.isFile()) {
          add({ rel: rel(e.name, index), dir: [...at, e.name], stem: e.name });
          break;
        }
      }
    }
  }
  return { found, over };
}

/** The longest title, name or label read: the plan shortens what it keeps, and says so. */
const FIELD_CHARS = 1000;
/** The frontmatter keys a post's featured picture is written under, the first that has one naming it. */
const PICTURE_KEYS = ['image', 'featured_image', 'featuredimage', 'cover', 'thumbnail', 'hero', 'banner', 'heroimage', 'images'];
const text = (v: FrontValue | undefined): string | undefined => {
  const t = typeof v === 'string' ? v.trim() : Array.isArray(v) ? v[0]?.trim() : undefined;
  return t ? t.slice(0, FIELD_CHARS) : undefined;
};

/** A date as frontmatter writes one (`2019-03-01`, `2019-03-01T10:00:00Z`, `2019-03-01 10:00`), as a calendar day. */
function day(v: FrontValue | undefined): string | null {
  const t = typeof v === 'string' ? v.trim() : '';
  return /^\d{4}-\d{2}-\d{2}/.test(t) && isArticleDate(t.slice(0, 10)) ? t.slice(0, 10) : null;
}

/** The settings a post's date is read from, first to last. */
const DATE_KEYS = ['date', 'pubdate', 'publishdate', 'published_at', 'published'] as const;
/** Hugo's `publishDate` and its other names, in the order Hugo takes them: when a post is published, apart from its date. */
/** The settings a post's last revision is read from (Astro `updatedDate`, Hugo `lastmod`, Jekyll `last_modified_at`). */
const UPDATED_KEYS = ['updateddate', 'lastmod', 'last_modified_at', 'updated', 'modified'] as const;
const PUBLISH_KEYS = ['publishdate', 'pubdate', 'published'] as const;

/**
 * Why a post whose settings give a date has none: the first date setting that is not a day of the calendar, quoted, or
 * one that could not be read. `published: true` (Jekyll) is a draft setting, not a date.
 */
function unreadDate(data: Record<string, FrontValue>, unreadable: string[]): string | undefined {
  for (const k of DATE_KEYS) {
    if (unreadable.includes(k)) return `its ${k} setting could not be read`;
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
export async function readMarkdownFolder(root: string, pages: RichPages, emit?: (posts: SourcePost[]) => void): Promise<ParsedSource> {
  const realRoot = await fs.realpath(root);
  const label = basename(root);
  const skipped: string[] = [];
  const { found, over } = await findPosts(root, realRoot, skipped);
  if (!found.length) throw new Error(`${label} has no Markdown posts (.md files) in it. Choose the site’s folder, or the folder that holds its posts.`);
  const media = new MediaTable(root, realRoot);
  const today = todayArticleDate();
  let total = 0;
  const read: Array<{ f: Found; key: string; text: string; notUtf8: boolean }> = [];
  for (const [n, f] of found.entries()) {
    try {
      const bytes = await readContained(realRoot, join(root, f.rel), MAX_MARKDOWN_FILE_BYTES);
      total += bytes.length;
      if (total > MAX_EXPORT_BYTES) {
        const rest = found.length - n;
        skipped.push(`${rest} ${rest === 1 ? 'post' : 'posts'} from ${f.rel} on: the folder’s posts are larger than an import reads at once.`);
        break;
      }
      const { text, notUtf8 } = decodeText(bytes);
      read.push({ f, key: `md:${f.rel}`, text, notUtf8 });
    } catch (e) {
      skipped.push(`${f.rel}: ${(e as Error).message}`);
    }
  }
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
  const fronts = read.map((r) => {
    const fm = readFrontmatter(r.text);
    const named = DATED_NAME.exec(r.f.stem);
    // A day the calendar has, or none: `2023-02-30-notes.md` is named, not dated.
    const dated = named && isArticleDate(named[1]) ? named : null;
    const slug = text(fm.data.slug) ?? (named ? named[2] : r.f.stem);
    const s = slug.toLowerCase();
    slugs.set(s, slugs.has(s) ? null : r.key);
    return { ...r, fm, slug, dated: dated?.[1] ?? null };
  });

  // From here each file's text is let go of once its post is read.
  read.length = 0;
  const posts: SourcePost[] = [];
  const add = (post: SourcePost) => {
    posts.push(post);
    if (emit && posts.length >= POSTS_PER_BATCH) emit(posts.splice(0, posts.length));
  };
  while (fronts.length) {
    const { f, key, fm, slug, dated, notUtf8 } = fronts.shift()!;
    const report = emptyReport();
    const notes: string[] = notUtf8 ? ['It is not saved as UTF-8 text, so some of its letters may have come out wrong. Check its text, or save the file as UTF-8 and import it again.'] : [];
    if (fm.problems.length) notes.push(`Some of its settings could not be read (${fm.problems.slice(0, 3).join('; ')}).`);
    // A ref's post, by its path from the post, or else by its name alone (a section's `_index.md` is no post). Only
    // the address a ref becomes is read this way: a link written as an address is read by its path alone.
    const ref = (path: string): string | null => {
      const segs = segmentsWithin(f.dir, path);
      if (segs && byFile.has(segs.join('/').toLowerCase())) return path;
      const names = path.split('/').filter(Boolean);
      if (/^index\.(md|markdown)$/i.test(names.at(-1) ?? '')) names.pop();
      const stem = names.at(-1)?.replace(MARKDOWN, '').toLowerCase();
      const rel = stem && stem !== '_index' ? byStem.get(stem) : null;
      return rel ? posix.relative(f.dir.join('/'), rel) : null;
    };
    const templates = readTemplates(fm.body, ref);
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
      // A link to a collection's index or an entry by its ID names one of the project it was written for, not this one.
      if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#') || t.startsWith('//')) {
        const link = linkFromTarget(t.startsWith('//') ? `https:${t}` : t, pages, newTab, rel);
        if (!link && t.startsWith('#')) return lost(t);
        return link?.type === 'collection' || link?.type === 'entry' ? null : link;
      }
      const { path, query, section } = splitHref(t);
      const toPost = (post: string) => postLink(post, t, query, section, newTab, links);
      const gone = () => (query || section ? lost(t) : null);
      // Another post of the folder, by its file.
      if (MARKDOWN.test(path)) {
        const segs = segmentsWithin(f.dir, path);
        const post = segs && byFile.get(segs.join('/').toLowerCase());
        return post ? toPost(post) : gone();
      }
      const page = path.startsWith('/') ? pageLink(path, t, query, section, pages, newTab, links) : null;
      if (page) return page;
      // An address ending in another post's slug (`/blog/winter-workshop/`, `../winter-workshop/`).
      // A generator's page address may end in `.html` or `/index.html` (Jekyll, Hugo's uglyURLs). A post's own name
      // is tried as written first, so `release.html.md` is not taken for `release.md`.
      const parts = path.split('/').filter(Boolean).map((n) => n.toLowerCase());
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
    let unread = false;
    try {
      blocks = htmlToRichText(markdownToHtml(body), { image: (img) => media.key(img.src, f.dir), link }, report);
    } catch (e) {
      blocks = [];
      unread = true;
      notes.push(`Its text could not be read: ${(e as Error).message}`);
    }
    report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
    notes.push(...reportNotes(report), ...links.list());
    const date = DATE_KEYS.map((k) => day(fm.data[k])).find((d) => d !== null) ?? dated;
    const badDate = date ? undefined : unreadDate(fm.data, fm.unreadable);
    let { draft, reason }: { draft: boolean; reason?: string } = unread ? { draft: true, reason: 'its text could not be read' } : draftOf(fm.data, fm.unreadable);
    const held = draft ? undefined : scheduleOf(fm.data, fm.unreadable, date, today);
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
    const author = text(fm.data.author);
    const updatedAt = UPDATED_KEYS.map((k) => day(fm.data[k])).find((d) => d !== null);
    const canonicalValue = fm.data.canonical_url ?? fm.data.canonicalurl ?? fm.data.canonical;
    const canonicalRaw = typeof canonicalValue === 'string' ? canonicalValue.trim() : undefined;
    const canonical = canonicalRaw ? checkCanonicalUrl(canonicalRaw) : undefined;
    if (canonical && (!canonical.ok || !canonical.url)) notes.push(`Its canonical address (${canonicalRaw!.slice(0, 200)}) was left out: ${canonical.ok ? 'it is empty' : canonical.message.charAt(0).toLowerCase() + canonical.message.slice(1).replace(/\.$/, '')}.`);
    const noindex = fm.data.noindex === true || (typeof fm.data.noindex === 'string' && /^(?:true|yes)$/i.test(fm.data.noindex.trim()));
    const seo = { ...(canonical?.ok && canonical.url ? { canonical: canonical.url } : {}), ...(noindex ? { noindex: true as const } : {}) };
    add({
      key,
      from: f.rel,
      ...(unread ? { unread: true } : {}),
      title: title.slice(0, 400),
      slug,
      date,
      draft: draft || !date,
      ...(reason ? { draftReason: reason } : !date && !draft ? { draftReason: badDate ?? 'it has no publication date' } : {}),
      ...(author ? { author } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(Object.keys(seo).length ? { seo } : {}),
      ...(excerpt ? { excerpt } : {}),
      categories: termList(fm.data.categories ?? fm.data.category, true),
      tags: termList(fm.data.tags ?? fm.data.tag ?? fm.data.keywords, false),
      body: blocks,
      ...(picture ? { featured: media.key(picture, f.dir), ...(pictureAlt ? { featuredAlt: pictureAlt } : {}) } : {}),
      notes
    });
  }
  await media.resolve();
  if (over) skipped.push(`${over} more ${over === 1 ? 'post' : 'posts'}: an import brings at most ${MAX_IMPORT_POSTS}.`);
  return { kind: 'markdown', label, root, realRoot, posts, media: media.items, skipped };
}

/**
 * Why a post is held until a day still to come, or one that can't be told: its date, or its publication setting, is
 * after `today`. Calendar days only, as a post keeps them, so one set for later today is published. Of the publication
 * settings the first one set decides, as Hugo takes them.
 */
function scheduleOf(data: Record<string, FrontValue>, unreadable: string[], date: string | null, today: string): string | undefined {
  let publishDay: string | null = null;
  for (const k of PUBLISH_KEYS) {
    if (unreadable.includes(k)) return `its ${k} setting could not be read`;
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
function draftOf(data: Record<string, FrontValue>, unreadable: string[]): { draft: boolean; reason?: string } {
  const d = data.draft;
  const p = data.published;
  if (unreadable.includes('draft') || unreadable.includes('published')) return { draft: true, reason: 'its draft setting could not be read' };
  if (d !== undefined && typeof d !== 'boolean') return { draft: true, reason: 'its draft setting is not true or false' };
  // A published date that is no day of the calendar is said as a date, not as a true-or-false setting.
  if (typeof p === 'string' && /^\d{4}-\d{2}-\d{2}/.test(p.trim()) && !day(p)) return { draft: true, reason: `its published “${p.trim().slice(0, 40)}” is not a date, such as 2024-03-01` };
  if (p !== undefined && typeof p !== 'boolean' && !day(p)) return { draft: true, reason: 'its published setting is not true or false' };
  if (d === true) return { draft: true };
  if (p === false) return { draft: true };
  return { draft: false };
}
