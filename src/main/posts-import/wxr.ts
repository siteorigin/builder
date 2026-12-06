/**
 * A WordPress export (Tools → Export, a WXR .xml file) read into posts, and into pages when they are asked for (#1847):
 * menu items, revisions and other kinds are counted and named in the report. Pictures are looked for in a copy of the site's
 * uploads folder beside the export (`uploads/` or `wp-content/uploads/`), never fetched from the old site.
 */
import { promises as fs } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { LinkValue, RichText } from '@shared/types';
import { isCalendarDate } from '@shared/dates';
import { isImageBlock, linkFromTarget, type RichPages } from '@shared/richtext';
import { XmlError, childElement, childElements, childText, parseXml, textOf, type XmlElement } from './xml';
import { decodeEntities } from '@shared/html-entities';
import { MAX_POST_GALLERY_PICTURES, autop, emptyReport, htmlToPlain, htmlToRichText, wordpressHtml, type GalleryPicture, type ReadHtmlOptions } from './html';
import { MAX_LAYOUT_WIDGETS, pageBuilderParts, unsupportedWidgets, widgetHtml, widgetName, widgetSections, type SoPart, type SoPicture } from './siteorigin';
import { ELEMENTOR, elementorParts, elementorWidgetName } from './elementor';
import { MediaTable } from './media';
import { readContained } from './files';
import { folderLookup } from './pictures';
import { MAX_EXPORT_BYTES, MAX_IMPORT_PAGES, MAX_IMPORT_POSTS, PICTURE_EXTENSIONS, POSTS_PER_BATCH, importedPageId, type KnownPosts, type ParsedSource, type SourcePage, type SourcePost, type SourceTerm, type SourceWidget } from './source';
import { entryLink, importedPageLink, linkNotes, pageLink, postLink, reportNotes } from './notes';
import { wordpressSeo, wordpressSocialImages, type SeoItem } from './wordpress-seo';
import { footnotesOf, postMeta, type PostMeta } from './wordpress-meta';

/** The calendar day a WordPress date (`2019-03-01 10:00:00`) or an RSS date (`Fri, 01 Mar 2019 10:00:00 +0000`) names. */
/** The longest title, name or label read: the plan shortens what it keeps, and says so. */
const FIELD_CHARS = 1000;
/** The longest old address kept: as long as an entry's own address can be. */
const MAX_OLD_PATH = 1100;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function wordpressDay(...dates: string[]): string | null {
  for (const raw of dates) {
    const d = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(d) && isCalendarDate(d.slice(0, 10))) return d.slice(0, 10);
    // The day as the site wrote it, in its own time zone: never moved across midnight by a conversion.
    const rss = /^[A-Z][a-z]{2}, (\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) \d{2}:\d{2}(?::\d{2})? (?:[+-]\d{4}|[A-Z]{1,5})$/.exec(d);
    const month = rss ? MONTHS.indexOf(rss[2]) + 1 : 0;
    if (rss && month && Number.isFinite(Date.parse(d))) {
      const day = `${rss[3]}-${String(month).padStart(2, '0')}-${rss[1].padStart(2, '0')}`;
      if (isCalendarDate(day)) return day;
    }
  }
  return null;
}

/**
 * Why a WordPress status keeps a post a draft, and whether it was published on the old site (`live`), with or without a
 * password. Undefined: the item is not imported. The status says why first, and a password is named beside it (#3646).
 */
function statusDraft(status: string, password: string): { draft: boolean; reason?: string; live?: true } | undefined {
  if (status === 'trash' || status === 'auto-draft' || status === 'inherit') return undefined;
  const locked = (reason: string, joint = ' and') => ({ draft: true, reason: password ? `${reason}${joint} password-protected` : reason });
  if (status === 'publish') return password ? { draft: true, reason: 'it was password-protected', live: true } : { draft: false, live: true };
  if (status === 'draft') return password ? { draft: true, reason: 'it was password-protected' } : { draft: true };
  if (status === 'future') return locked('it was scheduled, not yet published', ', and');
  if (status === 'pending') return locked('it was waiting for review');
  if (status === 'private') return locked('it was private');
  return locked(`its status (${status.slice(0, 20) || 'none'}) is not one the import knows`, ', and it was');
}

/** An export item's meta, from its `wp:postmeta` elements (#3690): the readers of meta never see the export's XML. */
export function wxrPostMeta(item: XmlElement): PostMeta {
  return postMeta(childElements(item, 'wp:postmeta').map((m) => [childText(m, 'wp:meta_key'), childText(m, 'wp:meta_value')] as const));
}

/** Query keys WordPress reads a post, page, category or tag by, whatever the path, when they have a value. */
const WORDPRESS_SELECTORS = ['p', 'page_id', 'cat', 'tag'];

/** A path as a static site writes its addresses: decoded, with a slash at each end. */
function sitePath(pathname: string): string {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    // Kept as written.
  }
  if (!p.startsWith('/')) p = `/${p}`;
  return p.endsWith('/') ? p : `${p}/`;
}

/** Every title, quoted, so the author can check each one: (“About us”, “Contact” and 2 untitled). Empty when none have one. */
function namesOf(titles: string[]): string {
  const named = titles.filter(Boolean).map((t) => `“${t}”`);
  if (!named.length) return '';
  const untitled = titles.length - named.length;
  const all = untitled ? [...named, `${untitled} untitled`] : named;
  return ` (${all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : all[0]})`;
}

/**
 * Post types WordPress (and the plugins most sites run) keep for themselves, never content an author would import into
 * a collection: the review never offers them (#2132). Any type starting `wp_` is WordPress's own too.
 */
const INTERNAL_TYPES = new Set(['post', 'page', 'attachment', 'revision', 'nav_menu_item', 'custom_css', 'customize_changeset', 'oembed_cache', 'user_request', 'acf-field', 'acf-field-group', 'acf-post-type', 'acf-taxonomy', 'acf-ui-options-page', 'wpcf7_contact_form', 'shop_order', 'shop_order_refund', 'shop_order_placehold', 'shop_coupon', 'shop_webhook', 'product_variation', 'scheduled-action', 'elementor_library', 'elementor-hf', 'elementor_font', 'elementor_icons', 'elementor_snippet', 'jp_mem_plan', 'feedback']);
/** A post type key as WordPress allows one: lowercase letters, digits, dashes and underscores, at most 20. */
const TYPE_KEY = /^[a-z0-9_-]{1,20}$/;
/** A custom post type an import may bring into a collection (#2132): one of the site's own, not WordPress's. */
export function isCustomPostType(type: string): boolean {
  return TYPE_KEY.test(type) && !INTERNAL_TYPES.has(type) && !type.startsWith('wp_');
}

/** Taxonomies of a custom post type's items that are WordPress's own, never the author's groupings. */
const INTERNAL_TAXONOMIES = new Set(['category', 'post_tag', 'post_format', 'nav_menu', 'link_category', 'wp_theme', 'wp_template_part_area', 'wp_pattern_category']);

/** The plural, for counts in the report. */
const KINDS: Record<string, [string, string]> = { page: ['page', 'pages'], nav_menu_item: ['menu item', 'menu items'], revision: ['revision', 'revisions'], wp_block: ['reusable block', 'reusable blocks'] };

/** The export's text: its bytes, read as the import reads a file, are let go of once it is decoded. */
async function exportText(realRoot: string, file: string, label: string): Promise<string> {
  const bytes = await readContained(realRoot, file, MAX_EXPORT_BYTES).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`);
  });
  return bytes.toString('utf8');
}

/** A post or page of the export a link can go to, by its key. */
interface LinkTarget {
  kind: 'post' | 'page';
  key: string;
}

/**
 * The posts of WordPress export `file`, and with `withPages` its ordinary pages (#1847). `postTypes` names the post
 * types read as posts (#2132): `post` and any of the site's custom types. Without it, `post` is read when the export has
 * posts, or else its one custom type when it has just one and no pages are asked for. With `emit`, posts are handed
 * to it in batches as they are read (POSTS_PER_BATCH at a time, in order), and the source returned holds only those
 * read after the last batch; pages are few, and come in the source returned.
 */
export async function readWordPress(file: string, pages: RichPages, emit?: (posts: SourcePost[]) => void, known?: KnownPosts, withPages = false, postTypes?: readonly string[]): Promise<ParsedSource> {
  const root = dirname(file);
  const realRoot = await fs.realpath(root);
  const label = basename(file);
  const text = await exportText(realRoot, file, label);
  let doc: XmlElement;
  try {
    doc = parseXml(text);
  } catch (e) {
    throw new Error(`${label} is not a WordPress export that can be read: ${e instanceof XmlError ? e.message : 'it is damaged.'}`);
  }
  const channel = doc.name === 'rss' ? childElement(doc, 'channel') : undefined;
  if (!channel || !childText(channel, 'wp:wxr_version').trim()) throw new Error(`${label} is not a WordPress export. In WordPress, choose Tools → Export, then All content or Posts.`);

  const base = (childText(channel, 'wp:base_blog_url') || childText(channel, 'link')).trim();
  let siteOrigin: string | undefined;
  let siteKey: string | undefined;
  try {
    const url = base ? new URL(base) : undefined;
    siteOrigin = url?.origin;
    // A site installed under a path is a site of its own: two installations on one host never share post IDs.
    if (url && /^https?:$/.test(url.protocol)) siteKey = `${url.origin}${url.pathname.replace(/\/+$/, '')}`.slice(0, 400);
  } catch {
    siteOrigin = undefined;
  }
  const lookup = folderLookup(root, realRoot);
  const media = new MediaTable(lookup, siteOrigin, true);
  /** The site's name, as its SEO plugin fills it into a post's search title. */
  // Plain text, as WordPress keeps it: never read as HTML.
  const siteName = decodeEntities(childText(channel, 'title').slice(0, FIELD_CHARS), true).replace(/\s+/g, ' ').trim();
  const authors = new Map(childElements(channel, 'wp:author').map((a) => [childText(a, 'wp:author_login').trim(), childText(a, 'wp:author_display_name').trim()]));
  const categorySlugs = new Map(childElements(channel, 'wp:category').map((c) => [childText(c, 'wp:term_id').trim(), decodeSlug(childText(c, 'wp:category_nicename').trim())]));
  const listedSlugs = new Set(categorySlugs.values());
  const language = childText(channel, 'language').trim().slice(0, 40);
  /** What the export says of `item` that its SEO plugin's placeholders can stand for. */
  const seoItem = (item: XmlElement, title: string): SeoItem => ({
    title,
    site: siteName,
    excerpt: excerptOf(item),
    protected: !!childText(item, 'wp:post_password').trim(),
    // Every category the item is in, as the plugins name them: Uncategorized, and two of one name, included.
    categories: terms(item, 'category', true),
    tags: terms(item, 'post_tag'),
    categorySlugs,
    listedSlugs,
    date: wordpressDay(childText(item, 'wp:post_date'), childText(item, 'wp:post_date_gmt'), childText(item, 'pubDate')),
    modified: wordpressDay(childText(item, 'wp:post_modified'), childText(item, 'wp:post_modified_gmt')),
    author: (authors.get(childText(item, 'dc:creator').trim()) ?? '').slice(0, FIELD_CHARS),
    language
  });
  /** Each attachment the export lists, by its ID, and the IDs attached to each post, in WordPress's gallery order. */
  const attachments = new Map<string, GalleryPicture>();
  const attachedTo = new Map<string, Array<{ id: string; order: number }>>();
  // What is left out, by kind, with each item's title so the author can tell which page it was. Revisions and menu
  // items are counted only: an export can hold thousands, and none is content the author would look for.
  const skipped = new Map<string, string[]>();
  const UNNAMED = new Set(['revision', 'nav_menu_item']);
  const items: XmlElement[] = [];
  const pageItems: XmlElement[] = [];
  // The types an import can bring as posts, with how many of each are there to bring (none in the trash), in the
  // export's order: `post` first. The author chooses among them in the review (#2132).
  const available = new Map<string, number>();
  for (const item of childElements(channel, 'item')) {
    const type = childText(item, 'wp:post_type').trim();
    if (type !== 'post' && !isCustomPostType(type)) continue;
    const live = statusDraft(childText(item, 'wp:status').trim(), childText(item, 'wp:post_password').trim()) ? 1 : 0;
    available.set(type, (available.get(type) ?? 0) + live);
  }
  const customs = [...available.keys()].filter((t) => t !== 'post');
  const chosen = new Set(postTypes ? postTypes.filter((t) => available.has(t)) : available.has('post') ? ['post'] : customs.length === 1 && !withPages ? customs : []);
  const typeList = [...available].sort(([a], [b]) => Number(b === 'post') - Number(a === 'post')).map(([type, count]) => ({ type, count, chosen: chosen.has(type) }));
  for (const item of childElements(channel, 'item')) {
    const type = childText(item, 'wp:post_type').trim();
    if (type === 'attachment') {
      const id = childText(item, 'wp:post_id').trim();
      const alt = wxrPostMeta(item).get('_wp_attachment_image_alt');
      // An attachment's caption is its excerpt, as WordPress's media library writes it.
      // Read before it is cut, so a long address in a link never takes the caption's words with it.
      const caption = htmlToPlain(childText(item, 'excerpt:encoded').slice(0, 200 * FIELD_CHARS)).replace(/\s+/g, ' ').trim().slice(0, FIELD_CHARS);
      attachments.set(id, { src: childText(item, 'wp:attachment_url').trim(), alt: alt ? alt.trim().slice(0, FIELD_CHARS) : '', ...(caption ? { caption } : {}) });
      const parent = childText(item, 'wp:post_parent').trim();
      // A gallery that names no pictures shows the post's attached images, never its documents or sound.
      if (parent && parent !== '0' && isImageAttachment(item)) {
        const list = attachedTo.get(parent) ?? [];
        list.push({ id, order: Number(childText(item, 'wp:menu_order').trim()) || 0 });
        attachedTo.set(parent, list);
      }
    }
    else if (chosen.has(type)) items.push(item);
    else if (type === 'page' && withPages) pageItems.push(item);
    // A type not chosen is named with the items choosing it would bring: one in the trash never comes.
    else if (available.has(type) && !statusDraft(childText(item, 'wp:status').trim(), childText(item, 'wp:post_password').trim())) continue;
    else {
      const kind = type || 'other';
      const titles = skipped.get(kind) ?? [];
      titles.push(UNNAMED.has(kind) ? '' : childText(item, 'title').trim());
      skipped.set(kind, titles);
    }
  }

  // WordPress shows a post's attached pictures by menu order, then by ID.
  const attachedIds = new Map([...attachedTo].map(([parent, list]) => [parent, list.sort((a, b) => a.order - b.order || Number(a.id) - Number(b.id)).map((a) => a.id)]));

  // The posts imported before from this site, for links to those the export leaves out.
  const earlierIds = siteKey && known && Object.hasOwn(known.ids, siteKey) ? known.ids[siteKey] : undefined;
  const earlierPath = (path: string) => {
    const at = known && Object.hasOwn(known.paths, path) ? known.paths[path] : undefined;
    return at && at.site === siteKey ? at.entryId : undefined;
  };
  // An address of the old site as the website's own route, with the folder the website is published in taken off (it
  // adds that to each of its addresses); null for one outside it, which no page or entry of the website is at.
  const mount = known?.mount ?? '';
  const websitePath = (pathname: string): string | null => {
    const path = sitePath(pathname);
    if (!mount) return path;
    // A part that reads as two once decoded (`reading%2Fabout`) is never the folder and a route under it.
    if (/%2f/i.test(pathname)) return null;
    return path.startsWith(`${mount}/`) ? path.slice(mount.length) : null;
  };
  // Within the site's own installation: another one on the same host has posts of its own.
  const home = siteKey ? new URL(siteKey).pathname.replace(/\/+$/, '') : '';
  const inSite = (url: URL) => url.protocol !== 'relative:' && `${url.pathname.replace(/\/+$/, '')}/`.startsWith(`${home}/`);
  // A post by its ID is linked at the site's own root (`/?p=12`, `/index.php?p=12`), never under another installation's.
  const atHome = (url: URL) => [`${home}/`, `${home}/index.php`, ...(home ? [home] : [])].includes(url.pathname);
  // Every post's and page's old addresses first, so a text can link to one read after it.
  const byPath = new Map<string, LinkTarget>();
  const byId = new Map<string, LinkTarget>();
  const keys = new Set<string>();
  /** The item's own old address. */
  const ownUrl = (item: XmlElement): { url?: URL } => {
    // No link is no address: read against the site's own, it would be taken for the Home page's.
    const link = childText(item, 'link').trim();
    if (!link) return {};
    try {
      return { url: new URL(link, siteOrigin ? `${siteOrigin}/` : undefined) };
    } catch {
      return {};
    }
  };
  type Accepted = { item: XmlElement; key: string; status: { draft: boolean; reason?: string; live?: true } };
  const accepted: Accepted[] = [];
  const unpublished: string[] = [];
  let over = 0;
  for (const item of items) {
    const status = statusDraft(childText(item, 'wp:status').trim(), childText(item, 'wp:post_password').trim());
    if (!status) {
      unpublished.push(childText(item, 'title').trim());
      continue;
    }
    if (accepted.length >= MAX_IMPORT_POSTS) {
      over++;
      continue;
    }
    const id = childText(item, 'wp:post_id').trim();
    const key = `wp:${id || accepted.length + 1}`;
    if (keys.has(key)) continue;
    keys.add(key);
    accepted.push({ item, key, status });
    const { url } = ownUrl(item);
    const target: LinkTarget = { kind: 'post', key };
    if (id) byId.set(id, target);
    if (url && !url.search) byPath.set(sitePath(url.pathname).toLowerCase(), target);
  }
  // Then the pages, which never take a post's ID or address: one the export gives a post and a page alike is the post's.
  const acceptedPages: Accepted[] = [];
  const unpublishedPages: string[] = [];
  let overPages = 0;
  for (const item of pageItems) {
    const status = statusDraft(childText(item, 'wp:status').trim(), childText(item, 'wp:post_password').trim());
    if (!status) {
      unpublishedPages.push(childText(item, 'title').trim());
      continue;
    }
    if (acceptedPages.length >= MAX_IMPORT_PAGES) {
      overPages++;
      continue;
    }
    const id = childText(item, 'wp:post_id').trim();
    const key = `wp:${id || `page-${acceptedPages.length + 1}`}`;
    if (keys.has(key)) continue;
    keys.add(key);
    acceptedPages.push({ item, key, status });
    const { url } = ownUrl(item);
    const target: LinkTarget = { kind: 'page', key };
    if (id && !byId.has(id)) byId.set(id, target);
    // The front page's address is the site's own: a link there goes to the project's Home, never to the imported page.
    const path = url && !url.search ? sitePath(url.pathname) : null;
    if (path && path !== sitePath(`${home}/`) && !byPath.has(path.toLowerCase())) byPath.set(path.toLowerCase(), target);
  }
  pageItems.length = 0;

  // From here each post's part of the export is let go of once the post is read: the tree keeps none of them.
  channel.children = [];
  items.length = 0;
  const posts: SourcePost[] = [];
  const add = (post: SourcePost) => {
    posts.push(post);
    if (emit && posts.length >= POSTS_PER_BATCH) emit(posts.splice(0, posts.length));
  };
  /**
   * An item's text as the project keeps it, with what reading it left out or changed, or why it could not be read. A
   * page's text links to a post's entry as a post's does (#2278). A page's Page Builder or Elementor widgets fill
   * sections of the site's design where they can (#2154, #2491); a post's go into its text. `builder` names the one that
   * made its layout.
   */
  const readText = (item: XmlElement, itemMeta: PostMeta, asPage = false): { body: RichText; widgets?: SourceWidget[]; builder?: string; galleryHeadings?: SourcePage['galleryHeadings']; notes: string[] } | { failed: string } => {
    const report = emptyReport();
    const footnotes = footnotesOf(itemMeta);
    // A relative address is read from the item's own address, as a browser on the old site read it.
    const ownLink = childText(item, 'link').trim();
    let base = siteOrigin ? `${siteOrigin}/` : 'relative://site/';
    try {
      const own = new URL(ownLink, base);
      if (own.origin === new URL(base).origin) base = own.href;
    } catch {
      // The site's root, then.
    }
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
      if (t.startsWith('#') && t.length > 1) return linkFromTarget(t, pages, newTab) ?? lost(t);
      if (!t || /^(mailto|tel):/i.test(t) || t.startsWith('#')) return linkFromTarget(t, pages, newTab);
      let url: URL;
      try {
        url = new URL(t, base);
      } catch {
        return null;
      }
      const onSite = url.protocol === 'relative:' || (!!siteOrigin && url.origin === siteOrigin);
      // What the post said about another site (a sponsored link) stays with it; a link to this site says nothing.
      if (!onSite) return /^https?:$/.test(url.protocol) ? linkFromTarget(url.href, pages, newTab, rel) : null;
      // A post or page by its ID when the link names one: never the one at the path it happens to be read from.
      const selector = url.searchParams.has('p') ? 'p' : 'page_id';
      const p = url.searchParams.get(selector);
      // An address WordPress read by its query (`/?p=88`, `/?cat=8`) named something other than what is at its path.
      const selected = WORDPRESS_SELECTORS.some((k) => !!url.searchParams.get(k)?.trim());
      const found = p !== null ? byId.get(p) : selected ? undefined : byPath.get(sitePath(url.pathname).toLowerCase());
      const section = url.hash.length > 1 ? url.hash : '';
      // The ID has done its work once the post is found; the rest of the query goes on to its new address.
      const query = p === null ? url.search : `?${url.search.slice(1).split('&').filter((pair) => !new URLSearchParams(`&${pair}`).has(selector)).join('&')}`;
      const rest = query.length > 1 ? query : '';
      if (found?.kind === 'page') return importedPageLink(found.key, t, rest, section, newTab, links);
      if (found) return postLink(found.key, t, query, section, newTab, links);
      // A post this export leaves out that the project already has: its entry, its query going with it as a post's does.
      const route = websitePath(url.pathname);
      const earlier = !inSite(url) ? undefined : p !== null ? (atHome(url) && earlierIds && Object.hasOwn(earlierIds, p) ? earlierIds[p] : undefined) : selected || route === null ? undefined : earlierPath(route.toLowerCase());
      if (earlier) return entryLink(earlier, t, query, section, newTab, links);
      // A page an earlier import of this site brought, still in the project, by its ID: wherever it is now.
      const earlierPage = p !== null && siteKey && inSite(url) && atHome(url) ? importedPageId(siteKey, p) : undefined;
      if (earlierPage && Object.hasOwn(pages, earlierPage)) return pageLink(pages[earlierPage].route, t, rest, section, pages, newTab, links);
      // A page of the project at the same address, its section kept; never for an address WordPress read by its query.
      const page = selected || route === null ? null : pageLink(route, t, url.search, section, pages, newTab, links);
      if (page) return page;
      // Somewhere else on the old site: kept at its full address, which the review lists with the others the posts keep
      // (see planPostImport), since the new site may replace the old one there.
      if (url.protocol === 'relative:') return url.search || section ? lost(t) : null;
      return linkFromTarget(url.href, pages, newTab, rel);
    };
    const content = childText(item, 'content:encoded');
    // Classic posts are stored without paragraphs; block-editor posts have them.
    const blocks = content.includes('<!-- wp:');
    // A web address alone on a line of a classic post is one WordPress shows embedded.
    const prose = (html: string) => (blocks ? html : html.replace(/^[ \t]*(https?:\/\/[^\s<>"]+)[ \t]*$/gm, (_m, url: string) => (report.embedLinks++, `<p><a href="${url}">${url}</a></p>`)));
    const postId = childText(item, 'wp:post_id').trim();
    const gallery = { picture: (id: string) => attachments.get(id) ?? null, attached: (post: string | null) => attachedIds.get(post ?? postId) ?? [] };
    const opts: ReadHtmlOptions = { image: (img) => media.key(img.src), link, autop: !blocks, shortcodes: true, gallery, wordpress: { footnotes } };
    const meta = (key: string) => itemMeta.get(key);
    let body: RichText;
    let widgets: SourceWidget[] = [];
    const galleryHeadings: NonNullable<SourcePage['galleryHeadings']> = [];
    const layoutNotes: string[] = [];
    // Built with Elementor (#2491): its layout, which its text is only a plain copy of, whatever Page Builder kept too.
    // One that can't be read leaves that copy, said to be all the import could read.
    const elementor = elementorParts(meta('_elementor_edit_mode'), meta('_elementor_data'));
    const builder = Array.isArray(elementor) ? ELEMENTOR : 'Page Builder';
    try {
      const parts: SoPart[] | null = elementor === 'damaged' || elementor === 'empty' ? null : (elementor ?? pageBuilderParts(content, meta('panels_data')));
      if (!parts) {
        body = htmlToRichText(prose(content), opts, report);
        if (elementor === 'damaged') {
          // Nothing read at all is never brought as an empty page or post.
          if (!body.length) return { failed: 'its Elementor layout is damaged.' };
          layoutNotes.push('Its Elementor layout could not be read: its text is the plain copy WordPress kept of it, without the layout’s sections.');
        }
      } else {
        // A Page Builder layout (#2154): its widgets read where they are among the text around them, as HTML. Each piece
        // has its shortcodes read and, a classic text's own, its paragraphs written (a widget's as the widget says), once;
        // the pieces are then read together with neither.
        const picture = (p: SoPicture) => {
          const listed = p.id ? attachments.get(p.id) : undefined;
          const src = listed?.src || p.url;
          return src ? { src, alt: (p.alt || listed?.alt || '').slice(0, FIELD_CHARS), ...(listed?.caption ? { caption: listed.caption } : {}) } : null;
        };
        const budget = { left: MAX_POST_GALLERY_PICTURES };
        const html = (part: string) => wordpressHtml(blocks ? part : prose(part), report, gallery, !blocks, budget);
        // Its footnotes' shortcodes are read as its text's are. An Elementor layout's widgets are read one by one (#2491),
        // so nothing one leaves open (a comment, a quote) takes the widgets after it; its footnotes are the block editor's,
        // which it has none of.
        const alone = builder === ELEMENTOR;
        const notes = alone ? [] : footnotes.map((f) => ({ ...f, content: wordpressHtml(f.content, report, undefined, false) }));
        const written = { ...opts, autop: false, shortcodes: false, wordpress: { footnotes: notes } };
        const asHtml = (w: Parameters<typeof widgetHtml>[0], into = report) => wordpressHtml(widgetHtml(w, picture, autop), into, gallery, false, into === report ? budget : undefined);
        if (!asPage && alone) body = parts.flatMap((p) => ('html' in p ? [] : p.widgets.flatMap((w) => htmlToRichText(asHtml(w), written, report))));
        else if (!asPage) body = htmlToRichText(parts.map((p) => ('html' in p ? html(p.html) : p.widgets.map((w) => asHtml(w)).join('\n'))).join('\n'), written, report);
        else {
          // A page's widgets fill sections of the site's design where they can, between its text.
          body = [];
          let pending = '';
          // Its footnotes are the page's own, shown once: under the first of its text that numbers them or has the
          // footnotes block, else under the last.
          let noted = false;
          const flush = (last = false) => {
            if (!pending.trim()) return;
            const here = !noted && (last || /<sup\b[^<>]*\bdata-fn\s*=|<!--\s*wp:footnotes\b/i.test(pending));
            if (here) noted = true;
            // What the text that shows them says of its footnotes stands: no other piece's reading changes it.
            const { footnotes, lostFootnotes } = report;
            body.push(...htmlToRichText(pending, here ? written : { ...written, wordpress: { footnotes: [] } }, report));
            if (!here) Object.assign(report, { footnotes, lostFootnotes });
            pending = '';
          };
          const reader = {
            image: (p: SoPicture | null) => {
              const found = p ? picture(p) : null;
              return found ? { assetId: media.key(found.src), alt: found.alt } : null;
            },
            link: (href: string, newTab: boolean) => link(href, newTab),
            plain: (h: string) => htmlToPlain(h, { autop: true, shortcodes: true }).replace(/\s+/g, ' ').trim(),
            // A section's text holds words and links, never pictures: a widget's with any goes into the page's text.
            // Nor a gallery or footnotes, which only the page's text brings whole.
            rich: (h: string) => {
              if (/<img\b|\[gallery\b|\bdata-fn\b|<!--\s*wp:footnotes\b/i.test(h)) return null;
              const aside = emptyReport();
              const text = htmlToRichText(wordpressHtml(h, aside, undefined, true), { ...written, wordpress: { footnotes: [] } }, aside);
              // A player, a frame or a form it can't bring goes there too, which says so; a shortcode removed is named here.
              if (aside.embeds.length || aside.forms || text.some((b) => 'assetId' in b)) return null;
              for (const n of aside.shortcodes) if (!report.shortcodes.includes(n) && report.shortcodes.length < 20) report.shortcodes.push(n);
              return text;
            }
          };
          for (const p of parts) {
            if ('html' in p) {
              pending += `${html(p.html)}\n`;
              continue;
            }
            for (const w of p.widgets) {
              if (w.kind === 'gallery') {
                // The heading above a gallery (#3654), where it is among the text, and the pictures under it.
                flush();
                const at = body.length;
                pending = asHtml({ kind: 'text', title: '', html: w.heading, autop: false });
                flush();
                const headingRead = body.length === at + 1 && /^h[2-4]$/.test(body[at].type);
                pending = asHtml({ ...w, heading: '' });
                flush();
                const pictures = body.length - at - 1;
                if (headingRead && pictures && body.slice(at + 1).every(isImageBlock)) galleryHeadings.push({ at, pictures });
                continue;
              }
              const sections = widgetSections(w, reader);
              if (!sections) {
                pending += `${asHtml(w)}\n`;
                if (alone) flush();
                continue;
              }
              flush();
              const aside = emptyReport();
              widgets.push({ at: body.length, sections, fallback: htmlToRichText(asHtml(w, aside), { ...written, wordpress: { footnotes: [] } }, aside) });
            }
          }
          flush(true);
        }
        if (parts.some((p) => 'widgets' in p && p.widgets.some((w) => w.kind === 'more'))) layoutNotes.push(`Its ${builder} layout has more widgets than an import brings (${MAX_LAYOUT_WIDGETS}): the rest were left out.`);
        const unsupported = unsupportedWidgets(parts).map((n) => `“${builder === ELEMENTOR ? elementorWidgetName(n) : widgetName(n)}”`);
        if (unsupported.length) layoutNotes.push(`${unsupported.length === 1 ? `A ${builder} widget` : `${builder} widgets`} the import can’t bring ${unsupported.length === 1 ? 'was' : 'were'} left out: ${unsupported.slice(0, 10).join(', ')}${unsupported.length > 10 ? ` and ${unsupported.length - 10} more` : ''}.`);
        if (parts.some((p) => 'widgets' in p && p.damaged)) {
          // A layout that can't be read, with nothing else to bring, is never brought as an empty page or post.
          if (!body.length && !widgets.length) return { failed: 'its Page Builder layout is damaged.' };
          layoutNotes.push('Part of its Page Builder layout was left out: it is damaged.');
        }
      }
    } catch (e) {
      return { failed: (e as Error).message };
    }
    report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
    return { body, ...(widgets.length ? { widgets, ...(builder !== 'Page Builder' ? { builder } : {}) } : {}), ...(galleryHeadings.length ? { galleryHeadings } : {}), notes: [...reportNotes(report), ...links.list(), ...layoutNotes] };
  };

  /**
   * The pictures an item is shared with (#2230): each of those `named`, by the attachment the export lists or else the
   * address beside it, the attachment's own file first, as the kept address may be a size of it the folder has. Each is
   * looked for in the chosen folder with the text's pictures. A note says when the export lists none of them.
   */
  const sharing = (named: Array<{ id: string; url: string }>): { keys: { socialImages?: string[] }; notes: string[] } => {
    const refs = [...new Set(named.flatMap(({ id, url }) => [...(id && attachments.get(id)?.src ? [attachments.get(id)!.src] : []), ...(url ? [url] : [])]))];
    const socialImages = refs.map((ref) => media.key(ref));
    const notes = !socialImages.length && named.some(({ id }) => id) ? ['Its sharing picture was left out: the export does not include it. Export All content to bring pictures’ details along.'] : [];
    return { keys: socialImages.length ? { socialImages } : {}, notes };
  };

  while (accepted.length) {
    const { item, key, status } = accepted.shift()!;
    const ownLink = childText(item, 'link').trim();
    const oldPath = oldPathOf(ownLink, siteOrigin);
    const title = htmlToPlain(childText(item, 'title').slice(0, FIELD_CHARS)) || 'Untitled post';
    const about = seoItem(item, title);
    const meta = wxrPostMeta(item);
    const search = wordpressSeo(meta, about, ownLink, siteOrigin);
    // Its SEO plugin's picture alone (#3645): without one, a post is shared with its featured picture as it is.
    const shared = sharing(wordpressSocialImages(meta));
    const read = readText(item, meta);
    if ('failed' in read) {
      const failed = failedPost(item, key, read.failed, oldPath);
      add({ ...failed, ...(status.live ? { wasLive: true as const } : {}), ...shared.keys, ...(search.seo ? { seo: search.seo } : {}), notes: [...failed.notes, ...search.notes, ...shared.notes] });
      continue;
    }
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const thumbPicture = thumbId ? attachments.get(thumbId) : undefined;
    const thumbUrl = thumbPicture?.src;
    const thumbAlt = thumbPicture?.alt.replace(/\s+/g, ' ').trim();
    const login = childText(item, 'dc:creator').trim();
    const { date } = about;
    const notes = [...read.notes, ...search.notes, ...shared.notes];
    if (thumbId && !thumbUrl) notes.push('Its featured picture was left out: the export does not include it. Export All content to bring pictures’ details along.');
    add({
      key,
      ...postIdOf(item),
      from: title,
      title,
      slug: decodeSlug(childText(item, 'wp:post_name').trim().slice(0, 400)),
      date,
      draft: status.draft || !date,
      ...(status.reason ? { draftReason: status.reason } : !date && !status.draft ? { draftReason: 'it has no publication date' } : {}),
      ...(status.live ? { wasLive: true as const } : {}),
      ...(login ? { author: (authors.get(login) || login).slice(0, FIELD_CHARS) } : {}),
      ...(() => {
        // The entry's excerpt may be the teaser; a placeholder takes only the one the author wrote.
        const shown = about.excerpt || teaser(childText(item, 'content:encoded'));
        return shown ? { excerpt: shown } : {};
      })(),
      ...filing(item),
      body: read.body,
      ...(thumbUrl ? { featured: media.key(thumbUrl), ...(thumbAlt ? { featuredAlt: thumbAlt } : {}) } : thumbId ? { featuredLost: true } : {}),
      ...shared.keys,
      ...(oldPath ? { oldPath } : {}),
      ...(search.seo ? { seo: search.seo } : {}),
      notes
    });
  }
  // The pages, after every post has gone: a page needs no date, and is never batched.
  const sourcePages: SourcePage[] = [];
  while (acceptedPages.length) {
    const { item, key, status } = acceptedPages.shift()!;
    const ownLink = childText(item, 'link').trim();
    const oldPath = oldPathOf(ownLink, siteOrigin);
    // WordPress's static front page is at the site's own address.
    const { url } = ownUrl(item);
    const frontPage = !!oldPath && !!url && !url.search && sitePath(url.pathname) === sitePath(`${home}/`);
    const title = htmlToPlain(childText(item, 'title').slice(0, FIELD_CHARS)) || 'Untitled page';
    const meta = wxrPostMeta(item);
    const search = wordpressSeo(meta, seoItem(item, title), ownLink, siteOrigin);
    const read = readText(item, meta, true);
    const failed = 'failed' in read;
    // The pictures it is shared with (#2230): its SEO plugin's, then its featured picture.
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const shared = sharing([...wordpressSocialImages(meta), ...(/^[1-9]\d*$/.test(thumbId) ? [{ id: thumbId, url: '' }] : [])]);
    const parent = childText(item, 'wp:post_parent').trim();
    const menuOrder = Number(childText(item, 'wp:menu_order').trim());
    sourcePages.push({
      key,
      ...postIdOf(item),
      ...(/^[1-9]\d{0,19}$/.test(parent) ? { parent: `wp:${parent}` } : {}),
      ...(Number.isSafeInteger(menuOrder) && menuOrder ? { menuOrder } : {}),
      ...(failed ? { unread: true as const } : {}),
      from: title,
      title,
      slug: decodeSlug(childText(item, 'wp:post_name').trim().slice(0, 400)),
      // Text that could not be read is never published empty: the author checks the page first.
      draft: status.draft || failed,
      ...(status.reason ? { draftReason: status.reason } : failed ? { draftReason: 'its text could not be read' } : {}),
      body: failed ? [] : read.body,
      ...(!failed && read.widgets ? { widgets: read.widgets, ...(read.builder ? { builder: read.builder } : {}) } : {}),
      ...(!failed && read.galleryHeadings ? { galleryHeadings: read.galleryHeadings } : {}),
      ...shared.keys,
      ...(oldPath ? { oldPath } : {}),
      ...(frontPage ? { frontPage: true } : {}),
      ...(search.seo ? { seo: search.seo } : {}),
      notes: [...(failed ? [`Its text could not be read: ${read.failed}`] : read.notes), ...search.notes, ...shared.notes]
    });
  }
  await media.resolve();

  const out: string[] = [];
  for (const [type, titles] of skipped) {
    const n = titles.length;
    // A type the author can choose in the review is named by its key, which is all the export says of it.
    if (available.has(type)) {
      out.push(type === 'post' ? `${n} ${n === 1 ? 'post' : 'posts'}${namesOf(titles)}: posts are not chosen for this import.` : `${n} “${type}” ${n === 1 ? 'item' : 'items'}${namesOf(titles)}: its type is not chosen for this import.`);
      continue;
    }
    const [one, many] = KINDS[type] ?? ['other item', 'other items'];
    // Pages come in only with posts going into Posts: an import into another collection brings posts alone.
    const why = type === 'page' ? 'pages come in only when posts are imported into Posts' : withPages ? 'only posts and pages are imported' : 'only posts are imported';
    out.push(`${n} ${n === 1 ? one : many}${namesOf(titles)}: ${why}.`);
  }
  if (unpublished.length) out.push(`${unpublished.length} ${unpublished.length === 1 ? 'post' : 'posts'}${namesOf(unpublished)} in the trash or never started.`);
  if (unpublishedPages.length) out.push(`${unpublishedPages.length} ${unpublishedPages.length === 1 ? 'page' : 'pages'}${namesOf(unpublishedPages)} in the trash or never started.`);
  if (over) out.push(`${over} more ${over === 1 ? 'post' : 'posts'}: an import brings at most ${MAX_IMPORT_POSTS}.`);
  if (overPages) out.push(`${overPages} more ${overPages === 1 ? 'page' : 'pages'}: an import brings at most ${MAX_IMPORT_PAGES}.`);
  return { kind: 'wordpress', label, pictures: lookup.origin, ...(siteOrigin ? { site: siteOrigin } : {}), ...(siteKey ? { siteKey } : {}), ...(categorySlugs.size ? { categorySlugs: Object.fromEntries(categorySlugs) } : {}), posts, ...(withPages ? { pages: sourcePages } : {}), ...(typeList.length ? { postTypes: typeList } : {}), media: media.items, skipped: out };
}

/** An item's own excerpt as plain text; empty when it has none. */
function excerptOf(item: XmlElement): string {
  return htmlToPlain(childText(item, 'excerpt:encoded').slice(0, 200 * FIELD_CHARS));
}

/** The post's ID on its site, when the export gives a real one. */
/**
 * The words before a post's “more” marker (`<!--more-->`, which the block editor's More block holds too), as WordPress
 * finds it: the teaser it showed for a post with no excerpt of its own. Empty without one.
 */
function teaser(content: string): string {
  const marker = /<!--more(.*?)?-->/.exec(content);
  if (!marker || marker.index > 200 * FIELD_CHARS) return '';
  // A shortcode the marker sits inside is closed, so its opening tag is read as one and leaves no brackets behind.
  const closers = [...new Set([...content.slice(marker.index).matchAll(/\[\/[a-z][a-z0-9_-]{0,40}\]/gi)].slice(0, 100).map((m) => m[0].toLowerCase()))].join('');
  try {
    return htmlToPlain(`${content.slice(0, marker.index)}${closers}`, { autop: true, shortcodes: true });
  } catch {
    // Too long or too deep to read: the post goes without, as one with no marker does.
    return '';
  }
}

function postIdOf(item: XmlElement): { postId?: string } {
  const id = childText(item, 'wp:post_id').trim();
  return /^\d{1,20}$/.test(id) ? { postId: id } : {};
}

/** An attachment WordPress counts as an image: by its type when the export says, else by its file's extension. */
function isImageAttachment(item: XmlElement): boolean {
  const mime = childText(item, 'wp:post_mime_type').trim().toLowerCase();
  if (mime) return mime.startsWith('image/');
  // The file's own name, without the address's query or section, as the uploads folder holds it.
  const name = childText(item, 'wp:attachment_url').trim().split(/[?#]/)[0].split('/').pop() ?? '';
  const ext = /\.([a-z0-9]{1,5})$/i.exec(decodeSlug(name))?.[1].toLowerCase();
  return !ext || [...PICTURE_EXTENSIONS, 'svg', 'bmp', 'tif', 'tiff', 'heic', 'ico'].includes(ext);
}

/** The address a post's `<link>` gives it on the old site, when it is one of the site's own that can be kept. */
function oldPathOf(linkUrl: string, siteOrigin: string | undefined): string | undefined {
  // No link is no address: read against the site's own, it would be taken for the Home page's.
  if (!linkUrl) return undefined;
  try {
    const url = new URL(linkUrl, siteOrigin ? `${siteOrigin}/` : undefined);
    // An address longer than a site's addresses can be is no old address to keep (and never worth reading whole).
    if (!url.search && (!siteOrigin || url.origin === siteOrigin) && url.pathname.length <= MAX_OLD_PATH) return sitePath(url.pathname);
  } catch {
    // No address at all.
  }
  return undefined;
}

/**
 * A post whose text could not be read: imported with its details and no text, the reason in its notes, and its old
 * address kept for when the author publishes it.
 */
function failedPost(item: XmlElement, key: string, why: string, oldPath: string | undefined): SourcePost {
  const title = htmlToPlain(childText(item, 'title').slice(0, FIELD_CHARS)) || 'Untitled post';
  return { key, ...postIdOf(item), unread: true, from: title, title, slug: decodeSlug(childText(item, 'wp:post_name').trim().slice(0, 400)), date: null, draft: true, draftReason: 'its text could not be read', categories: [], tags: [], body: [], notes: [`Its text could not be read: ${why}`], ...(oldPath ? { oldPath } : {}) };
}

function decodeSlug(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * An item's categories and tags. A custom post type's item is filed under its own taxonomies too (#2132): one whose key
 * names a tag (`portfolio_tag`, `jetpack-portfolio-tag`) among the tags, any other (`portfolio_category`,
 * `jetpack-portfolio-type`) among the categories. Those come by name alone: their archives' old addresses are the
 * site's own to choose, never `/category/<slug>/`, so none is kept for them.
 */
function filing(item: XmlElement): { categories: SourceTerm[]; tags: SourceTerm[] } {
  const categories = terms(item, 'category');
  const tags = terms(item, 'post_tag');
  if (childText(item, 'wp:post_type').trim() === 'post') return { categories, tags };
  const seen = { categories: new Set(categories.map((t) => t.label.toLowerCase())), tags: new Set(tags.map((t) => t.label.toLowerCase())) };
  for (const c of childElements(item, 'category')) {
    const domain = c.attrs.domain ?? '';
    if (!domain || INTERNAL_TAXONOMIES.has(domain)) continue;
    const label = htmlToPlain(textOf(c).slice(0, FIELD_CHARS));
    const tax = /tag/i.test(domain) ? 'tags' : 'categories';
    if (!label || seen[tax].has(label.toLowerCase())) continue;
    seen[tax].add(label.toLowerCase());
    (tax === 'tags' ? tags : categories).push({ label });
  }
  return { categories, tags };
}

/** The post's categories or tags: their names, and the IDs WordPress gave them. WordPress's own "Uncategorized" is left out. */
/** The item's terms in `domain`, one of each name; with `all`, each term there is, Uncategorized too. */
function terms(item: XmlElement, domain: string, all = false): SourceTerm[] {
  const out: SourceTerm[] = [];
  const seen = new Set<string>();
  for (const c of childElements(item, 'category')) {
    if (c.attrs.domain !== domain) continue;
    const label = htmlToPlain(textOf(c).slice(0, FIELD_CHARS));
    const slug = decodeSlug(c.attrs.nicename ?? '');
    if (!label || (!all && domain === 'category' && slug === 'uncategorized')) continue;
    const key = all && slug ? slug : label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, ...(slug ? { slug } : {}) });
  }
  return out;
}
