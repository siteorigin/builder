/**
 * A WordPress export (Tools → Export, a WXR .xml file) read into the WordPress site model (#3696), which
 * wordpress-source.ts turns into posts, and into pages when they are asked for (#1847). Only this file knows the
 * export's XML.
 */
import { promises as fs } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { RichPages } from '@shared/richtext';
import { XmlError, childElement, childElements, childText, parseXml, textOf, type XmlElement } from './xml';
import { readContained } from './files';
import { ArchiveChanged, folderLookup, openImportZip, ZIP_WORDING, zipLookup, zipUploadsPrefix, type PictureLookup } from './pictures';
import { MAX_EXPORT_BYTES, type KnownPosts, type ParsedSource, type ReportProgress, type SourcePost, type ZipExport } from './source';
import { ZipError } from '../unzip';
import type { ZipArchive } from '../zip-members';
import { postMeta, type PostMeta } from './wordpress-meta';
import {
  authorSlug,
  wordpressSiteKey,
  type WordPressItem,
  type WordPressItemTerm,
  type WordPressSite,
  type WordPressTerm
} from './wordpress-site';
import { wordpressSource } from './wordpress-source';
import { keepSite, keptSite, type KeptSite } from './kept-site';
import { decodeXml } from './xml-encoding';

export { isCustomPostType, wordpressDay } from './wordpress-source';

/**
 * No meta, and no terms: the one copy every item without any shares, so an export of thousands of bare revisions or
 * menu items holds none of either for each.
 */
const NO_META: PostMeta = postMeta([]);
const NO_TERMS: readonly WordPressItemTerm[] = [];

/** An export item's meta, from its `wp:postmeta` elements (#3690): the readers of meta never see the export's XML. */
export function wxrPostMeta(item: XmlElement): PostMeta {
  const rows = childElements(item, 'wp:postmeta');
  return rows.length ? postMeta(rows.map((m) => [childText(m, 'wp:meta_key'), childText(m, 'wp:meta_value')] as const)) : NO_META;
}

/** An export's text, in the encoding it says it is written in (#5582), and what the review says when it may have come out wrong. */
type ExportText = { text: string; note?: string };

/** The export's text: its bytes, read as the import reads a file, are let go of once it is decoded. */
async function exportText(realRoot: string, file: string, label: string, progress?: ReportProgress): Promise<ExportText> {
  progress?.({ phase: 'file', done: 0 });
  const bytes = await readContained(
    realRoot,
    file,
    MAX_EXPORT_BYTES,
    undefined,
    progress && ((done, total) => progress({ phase: 'file', done, total }))
  ).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`, { cause: e });
  });
  return decodeXml(bytes);
}

/**
 * The text of the export at `member` of ZIP file `archive` (named `label`), read in place (#3702), as exportText reads a
 * file: no larger than an export is read, its progress told as its bytes arrive.
 */
async function zipExportText(archive: ZipArchive, member: string, label: string, progress?: ReportProgress): Promise<ExportText> {
  const m = archive.get(member);
  if (!m || m.directory) throw new Error(`${label} no longer holds the WordPress export it was chosen for. Choose Import… again.`);
  if (m.size > MAX_EXPORT_BYTES)
    throw new Error(
      `${label} can’t be read: its WordPress export, “${member.slice(member.lastIndexOf('/') + 1)}”, is larger than ${MAX_EXPORT_BYTES / (1024 * 1024)} MB. In WordPress, export the posts a few months at a time, then import each export.`
    );
  progress?.({ phase: 'file', done: 0, total: m.size });
  const chunks: Buffer[] = [];
  let done = 0;
  try {
    for await (const chunk of archive.open(m, { maxBytes: MAX_EXPORT_BYTES })) {
      chunks.push(chunk as Buffer);
      done += (chunk as Buffer).length;
      progress?.({ phase: 'file', done, total: m.size });
    }
  } catch (e) {
    throw new Error(e instanceof ZipError ? e.message : `${label} can’t be read: ${(e as Error).message}`, { cause: e });
  }
  return decodeXml(Buffer.concat(chunks));
}

/** An export item as the site model holds it. */
function wxrItem(item: XmlElement): WordPressItem {
  const trimmed = (name: string) => childText(item, name).trim();
  const feedDate = childElement(item, 'pubDate');
  const attachmentUrl = trimmed('wp:attachment_url');
  const mimeType = trimmed('wp:post_mime_type');
  const terms = childElements(item, 'category');
  return {
    id: trimmed('wp:post_id'),
    type: trimmed('wp:post_type'),
    status: trimmed('wp:status'),
    password: !!trimmed('wp:post_password'),
    date: childText(item, 'wp:post_date'),
    dateGmt: childText(item, 'wp:post_date_gmt'),
    ...(feedDate ? { feedDate: textOf(feedDate) } : {}),
    modified: childText(item, 'wp:post_modified'),
    modifiedGmt: childText(item, 'wp:post_modified_gmt'),
    slug: trimmed('wp:post_name'),
    parent: trimmed('wp:post_parent'),
    menuOrder: Number(trimmed('wp:menu_order')),
    title: childText(item, 'title'),
    content: childText(item, 'content:encoded'),
    excerpt: childText(item, 'excerpt:encoded'),
    author: trimmed('dc:creator'),
    link: trimmed('link'),
    terms: terms.length ? terms.map((c) => ({ taxonomy: c.attrs.domain ?? '', slug: c.attrs.nicename ?? '', name: textOf(c) })) : NO_TERMS,
    meta: wxrPostMeta(item),
    ...(attachmentUrl ? { attachmentUrl } : {}),
    ...(mimeType ? { mimeType } : {})
  };
}

/**
 * The terms an export defines: its categories, tags and other taxonomies' terms (menus' among them). Categories and
 * tags are only ever its own `wp:category` and `wp:tag`: a `wp:term` naming either taxonomy is not one WordPress writes.
 */
function wxrTerms(channel: XmlElement): WordPressTerm[] {
  const term = (c: XmlElement, taxonomy: string, slug: string, name: string): WordPressTerm => ({
    id: childText(c, 'wp:term_id').trim(),
    taxonomy,
    slug: childText(c, slug).trim(),
    name: childText(c, name)
  });
  const out: WordPressTerm[] = [];
  // Each category's parent, by its slug as the export names it, found once every category is read (#4103).
  const parents = new Map<WordPressTerm, string>();
  for (const c of childElements(channel)) {
    if (c.name === 'wp:category') {
      const t = term(c, 'category', 'wp:category_nicename', 'wp:cat_name');
      const parent = childText(c, 'wp:category_parent').trim();
      if (parent) parents.set(t, parent);
      out.push(t);
    } else if (c.name === 'wp:tag') out.push(term(c, 'post_tag', 'wp:tag_slug', 'wp:tag_name'));
    else if (c.name === 'wp:term') {
      const taxonomy = childText(c, 'wp:term_taxonomy').trim();
      if (taxonomy && taxonomy !== 'category' && taxonomy !== 'post_tag') out.push(term(c, taxonomy, 'wp:term_slug', 'wp:term_name'));
    }
  }
  const bySlug = new Map(out.filter((t) => t.taxonomy === 'category').map((t) => [t.slug, t.id]));
  for (const [t, slug] of parents) {
    const id = bySlug.get(slug);
    if (id && id !== t.id) t.parent = id;
  }
  return out;
}

/**
 * The WordPress site export `text` (named `label`) holds. Each item's part of the export is let go of once it is read,
 * so the export is never held twice. Throws, saying why, for a file that is not a WordPress export. `progress` is told
 * how far the parse has got (#3691). `note` is what the review says of how its text was read (#5582).
 */
export function readWxr(text: string, label: string, progress?: ReportProgress, note?: string): WordPressSite {
  let doc: XmlElement;
  try {
    progress?.({ phase: 'parse', done: 0, total: text.length });
    doc = parseXml(text, undefined, progress && ((done, total) => progress({ phase: 'parse', done, total })));
  } catch (e) {
    const why = `${label} is not a WordPress export that can be read: ${e instanceof XmlError ? e.message : 'it is damaged.'}`;
    // Text that came out wrong is the likelier reason the export can't be read.
    throw new Error(note ? `${why} ${note}` : why, { cause: e });
  }
  const channel = doc.name === 'rss' ? childElement(doc, 'channel') : undefined;
  if (!channel || !childText(channel, 'wp:wxr_version').trim())
    throw new Error(`${label} is not a WordPress export. In WordPress, choose Tools → Export, then All content or Posts.`);
  // The site's address, which its posts' are on: the blog's, or else the feed's.
  const home = (childText(channel, 'wp:base_blog_url') || childText(channel, 'link')).trim();
  const url = childText(channel, 'wp:base_site_url').trim();
  const siteKey = wordpressSiteKey(home);
  const site: WordPressSite = {
    ...(url ? { url } : {}),
    home,
    ...(siteKey ? { siteKey } : {}),
    name: childText(channel, 'title'),
    language: childText(channel, 'language').trim(),
    ...(note ? { readNote: note } : {}),
    items: [],
    terms: wxrTerms(channel),
    authors: childElements(channel, 'wp:author').map((a) => {
      const login = childText(a, 'wp:author_login').trim();
      const id = childText(a, 'wp:author_id').trim();
      return { login, ...(id ? { id } : {}), name: childText(a, 'wp:author_display_name').trim(), slug: authorSlug(login) };
    })
  };
  const { children } = channel;
  // The IDs items with no wp:post_id are known by through their query address (#5559), until every item is read.
  const byQuery: { item: WordPressItem; id: string }[] = [];
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (typeof c === 'string' || c.name !== 'item') continue;
    const item = wxrItem(c);
    const id = !item.id && item.type !== 'attachment' ? queryId(c, item.type, siteKey) : undefined;
    if (id) byQuery.push({ item, id });
    site.items.push(item);
    children[i] = '';
  }
  channel.children = [];
  // Never an ID another item gives as its own, or one two items' addresses both name: which of them it is can't be told.
  const taken = new Set(site.items.flatMap((i) => (i.id ? [i.id] : [])));
  const named = new Map<string, number>();
  for (const { id } of byQuery) named.set(id, (named.get(id) ?? 0) + 1);
  for (const { item, id } of byQuery) if (!taken.has(id) && named.get(id) === 1) item.id = id;
  return site;
}

/**
 * The ID a post or page with no `wp:post_id` has on the site, from the `p` or `page_id` its link names, else its
 * guid's (#5559), as WordPress's own theme-preview.xml writes them: `https://wp-themes.com/?p=19`. Only an address at
 * the site's own installation (`siteKey`) itself names one, whatever its scheme, as WordPress writes it: a guid kept from
 * another site, as WordPress's importer keeps it, names that site's post, and one under another folder may be another
 * installation's. Never one whose query names an attachment, which WordPress reads first, or another post type.
 */
function queryId(item: XmlElement, type: string, siteKey: string | undefined): string | undefined {
  if (!siteKey) return undefined;
  const site = new URL(siteKey);
  const root = site.pathname.replace(/\/+$/, '');
  for (const name of ['link', 'guid']) {
    let url: URL;
    try {
      url = new URL(childText(item, name).trim());
    } catch {
      continue;
    }
    const q = url.searchParams;
    if (!/^https?:$/.test(url.protocol) || url.host !== site.host || url.pathname.replace(/\/+$/, '') !== root) continue;
    if (q.has('attachment_id') || q.has('attachment') || (q.has('post_type') && q.get('post_type') !== type)) continue;
    const id = q.get(q.has('p') ? 'p' : 'page_id')?.trim();
    if (id && /^[1-9]\d{0,19}$/.test(id)) return id;
  }
  return undefined;
}

/**
 * What a WordPress read does with the site it reads beyond converting it (#3699): a review's first read keeps it in
 * `keep` (a file that must not exist yet), and each choice after converts the site kept (`from`) instead of reading
 * the export again.
 */
export type SiteKeeping = { keep: string } | { from: KeptSite };

/** A read's posts, and the site it kept when it was asked to keep one. */
export type WordPressRead = ParsedSource & { kept?: Pick<KeptSite, 'bytes' | 'sha256'> };

/**
 * The posts of WordPress export `file`, and with `withPages` its ordinary pages (#1847), as wordpressSource converts
 * them: `postTypes` names the post types read as posts (#2132), and with `emit` posts are handed to it in batches as
 * they are read, the source returned holding only those read after the last batch. `progress` is told how far the read
 * has got (#3691). With `keeping.from`, the site is the one a review kept (#3699): `file` is not read, and its pictures
 * are looked for beside it as a fresh read does. With `zip`, `file` is a ZIP file holding the export and its uploads
 * (#3702), read in place.
 */
export async function readWordPress(
  file: string,
  pages: RichPages,
  emit?: (posts: SourcePost[]) => void,
  known?: KnownPosts,
  withPages = false,
  postTypes?: readonly string[],
  progress?: ReportProgress,
  keeping?: SiteKeeping,
  /** The export is this member of ZIP file `file`, its pictures the ZIP file's uploads, all read in place (#3702). */
  zip?: ZipExport
): Promise<WordPressRead> {
  const label = basename(file);
  const read = async (lookup: PictureLookup, exported: () => Promise<ExportText>): Promise<WordPressRead> => {
    const fresh = async () => {
      const { text, note } = await exported();
      return readWxr(text, label, progress, note);
    };
    const site = keeping && 'from' in keeping ? await keptSite(keeping.from, progress) : await fresh();
    let kept: WordPressRead['kept'];
    if (keeping && 'keep' in keeping) {
      // Kept before it is converted, which lets go of its items.
      kept = await keepSite(site, keeping.keep, progress).catch(() => {
        throw new Error(
          `${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`
        );
      });
    }
    const source = await wordpressSource(site, {
      label,
      pictures: lookup,
      pages,
      emit,
      known,
      withPages,
      postTypes,
      consume: true,
      progress,
      readFrom: 'export'
    });
    return kept ? { ...source, kept } : source;
  };
  if (!zip) {
    const root = dirname(file);
    const realRoot = await fs.realpath(root);
    return read(folderLookup(root, realRoot), () => exportText(realRoot, file, label, progress));
  }
  // Opened once for the export and its pictures, and closed once they are read, however the read ends. A review read
  // again reads the same ZIP file only, never one put in its place.
  const { archive, stamp } = await openImportZip(file, zip.stamp === undefined ? {} : { stamp: zip.stamp }).catch((e: Error) => {
    throw new Error(
      e instanceof ArchiveChanged
        ? `${label} changed after it was read. Choose Import… again.`
        : e instanceof ZipError
          ? e.message
          : `${label} can’t be read: ${e.message}`,
      { cause: e }
    );
  });
  try {
    const lookup = zipLookup(archive, {
      kind: 'zip',
      place: ZIP_WORDING.place,
      file,
      stamp,
      prefix: zipUploadsPrefix(archive, zip.member)
    });
    return await read(lookup, () => zipExportText(archive, zip.member, label, progress));
  } finally {
    await archive.close();
  }
}
