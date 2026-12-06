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
import { folderLookup } from './pictures';
import { MAX_EXPORT_BYTES, type KnownPosts, type ParsedSource, type ReportProgress, type SourcePost } from './source';
import { postMeta, type PostMeta } from './wordpress-meta';
import { wordpressSiteKey, type WordPressItem, type WordPressItemTerm, type WordPressSite, type WordPressTerm } from './wordpress-site';
import { wordpressSource } from './wordpress-source';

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

/** The export's text: its bytes, read as the import reads a file, are let go of once it is decoded. */
async function exportText(realRoot: string, file: string, label: string, progress?: ReportProgress): Promise<string> {
  progress?.({ phase: 'file', done: 0 });
  const bytes = await readContained(realRoot, file, MAX_EXPORT_BYTES, undefined, progress && ((done, total) => progress({ phase: 'file', done, total }))).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`);
  });
  return bytes.toString('utf8');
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
  const term = (c: XmlElement, taxonomy: string, slug: string, name: string): WordPressTerm => ({ id: childText(c, 'wp:term_id').trim(), taxonomy, slug: childText(c, slug).trim(), name: childText(c, name) });
  const out: WordPressTerm[] = [];
  for (const c of childElements(channel)) {
    if (c.name === 'wp:category') out.push(term(c, 'category', 'wp:category_nicename', 'wp:cat_name'));
    else if (c.name === 'wp:tag') out.push(term(c, 'post_tag', 'wp:tag_slug', 'wp:tag_name'));
    else if (c.name === 'wp:term') {
      const taxonomy = childText(c, 'wp:term_taxonomy').trim();
      if (taxonomy && taxonomy !== 'category' && taxonomy !== 'post_tag') out.push(term(c, taxonomy, 'wp:term_slug', 'wp:term_name'));
    }
  }
  return out;
}

/**
 * The WordPress site export `text` (named `label`) holds. Each item's part of the export is let go of once it is read,
 * so the export is never held twice. Throws, saying why, for a file that is not a WordPress export. `progress` is told
 * how far the parse has got (#3691).
 */
export function readWxr(text: string, label: string, progress?: ReportProgress): WordPressSite {
  let doc: XmlElement;
  try {
    progress?.({ phase: 'parse', done: 0, total: text.length });
    doc = parseXml(text, undefined, progress && ((done, total) => progress({ phase: 'parse', done, total })));
  } catch (e) {
    throw new Error(`${label} is not a WordPress export that can be read: ${e instanceof XmlError ? e.message : 'it is damaged.'}`);
  }
  const channel = doc.name === 'rss' ? childElement(doc, 'channel') : undefined;
  if (!channel || !childText(channel, 'wp:wxr_version').trim()) throw new Error(`${label} is not a WordPress export. In WordPress, choose Tools → Export, then All content or Posts.`);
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
    items: [],
    terms: wxrTerms(channel),
    authors: childElements(channel, 'wp:author').map((a) => ({ login: childText(a, 'wp:author_login').trim(), name: childText(a, 'wp:author_display_name').trim() }))
  };
  const { children } = channel;
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (typeof c === 'string' || c.name !== 'item') continue;
    site.items.push(wxrItem(c));
    children[i] = '';
  }
  channel.children = [];
  return site;
}

/**
 * The posts of WordPress export `file`, and with `withPages` its ordinary pages (#1847), as wordpressSource converts
 * them: `postTypes` names the post types read as posts (#2132), and with `emit` posts are handed to it in batches as
 * they are read, the source returned holding only those read after the last batch. `progress` is told how far the read
 * has got (#3691).
 */
export async function readWordPress(file: string, pages: RichPages, emit?: (posts: SourcePost[]) => void, known?: KnownPosts, withPages = false, postTypes?: readonly string[], progress?: ReportProgress): Promise<ParsedSource> {
  const root = dirname(file);
  const realRoot = await fs.realpath(root);
  const label = basename(file);
  const site = readWxr(await exportText(realRoot, file, label, progress), label, progress);
  return wordpressSource(site, { label, pictures: folderLookup(root, realRoot), pages, emit, known, withPages, postTypes, consume: true, progress });
}
