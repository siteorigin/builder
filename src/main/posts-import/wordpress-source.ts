/**
 * A WordPress site (wordpress-site.ts) turned into the import's posts, and into pages when they are asked for (#1847),
 * whatever it was read from (#3696): menu items, revisions and other kinds are counted and named in the report.
 * Pictures are looked for in a copy of the site's uploads folder beside what was read (`uploads/` or
 * `wp-content/uploads/`), never fetched from the old site.
 */
import type { LinkValue, RichText } from '@shared/types';
import { isCalendarDate } from '@shared/dates';
import { isImageBlock, linkFromTarget, type RichPages } from '@shared/richtext';
import { CONVERTED_PICTURE_EXTENSIONS } from '@shared/picture-formats';
import { decodeEntities } from '@shared/html-entities';
import {
  MAX_POST_GALLERY_PICTURES,
  autop,
  emptyReport,
  htmlToPlain,
  htmlToRichText,
  wordpressHtml,
  type GalleryPicture,
  type ReadHtmlOptions
} from '@shared/html-reader';
import {
  MAX_LAYOUT_WIDGETS,
  pageBuilderParts,
  unsupportedWidgets,
  widgetHtml,
  widgetName,
  widgetSections,
  type SoPart,
  type SoPicture
} from './siteorigin';
import { ELEMENTOR, elementorParts, elementorWidgetName } from './elementor';
import { BLOCK_EDITOR, gutenbergParts, gutenbergSections } from './gutenberg';
import { MediaTable } from './media';
import type { PictureLookup } from './pictures';
import { pathExtension } from './file-formats';
import {
  MAX_IMPORT_PAGES,
  MAX_IMPORT_POSTS,
  PICTURE_EXTENSIONS,
  POSTS_PER_BATCH,
  importedPageId,
  overLimit,
  type KnownPosts,
  type WordPressFolders,
  type ParsedSource,
  type ReportProgress,
  type SourcePage,
  type SourcePost,
  type SourceSettings,
  type SourceTerm,
  type SourceWidget
} from './source';
import { entryLink, importedPageLink, linkNotes, pageLink, postLink, reportNotes } from './notes';
import { SEO_META_KEYS, wordpressSeo, wordpressSocialImages, type SeoItem } from './wordpress-seo';
import { acfFieldOf, acfSettingsKept, customFieldsOf, keptFieldMeta, type AcfField } from './wordpress-fields';
import { footnotesOf, postMeta, type PostMeta } from './wordpress-meta';
import {
  authorSlug,
  isEmailShaped,
  WORDPRESS_USER_ID,
  wordpressAuthorName,
  wordpressSiteKey,
  type WordPressItem,
  type WordPressItemTerm,
  type WordPressSite
} from './wordpress-site';
import { MENU_ITEM_META, wordpressMenus } from './wordpress-menus';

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
function statusDraft(status: string, password: boolean): { draft: boolean; reason?: string; live?: true } | undefined {
  if (status === 'trash' || status === 'auto-draft' || status === 'inherit') return undefined;
  const locked = (reason: string, joint = ' and') => ({ draft: true, reason: password ? `${reason}${joint} password-protected` : reason });
  if (status === 'publish')
    return password ? { draft: true, reason: 'it was password-protected', live: true } : { draft: false, live: true };
  if (status === 'draft') return password ? { draft: true, reason: 'it was password-protected' } : { draft: true };
  if (status === 'future') return locked('it was scheduled, not yet published', ', and');
  if (status === 'pending') return locked('it was waiting for review');
  if (status === 'private') return locked('it was private');
  return locked(`its status (${status.slice(0, 20) || 'none'}) is not one the import knows`, ', and it was');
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
const INTERNAL_TYPES = new Set([
  'post',
  'page',
  'attachment',
  'revision',
  'nav_menu_item',
  'custom_css',
  'customize_changeset',
  'oembed_cache',
  'user_request',
  'acf-field',
  'acf-field-group',
  'acf-post-type',
  'acf-taxonomy',
  'acf-ui-options-page',
  'wpcf7_contact_form',
  'shop_order',
  'shop_order_refund',
  'shop_order_placehold',
  'shop_coupon',
  'shop_webhook',
  'product_variation',
  'scheduled-action',
  'elementor_library',
  'elementor-hf',
  'elementor_font',
  'elementor_icons',
  'elementor_snippet',
  'jp_mem_plan',
  'feedback'
]);
/** A post type key as WordPress allows one: lowercase letters, digits, dashes and underscores, at most 20. */
const TYPE_KEY = /^[a-z0-9_-]{1,20}$/;
/** A custom post type an import may bring into a collection (#2132): one of the site's own, not WordPress's. */
export function isCustomPostType(type: string): boolean {
  return TYPE_KEY.test(type) && !INTERNAL_TYPES.has(type) && !type.startsWith('wp_');
}

/** Taxonomies of a custom post type's items that are WordPress's own, never the author's groupings. */
const INTERNAL_TAXONOMIES = new Set([
  'category',
  'post_tag',
  'post_format',
  'nav_menu',
  'link_category',
  'wp_theme',
  'wp_template_part_area',
  'wp_pattern_category'
]);

/** Kinds left out that are counted only, never named: a site can hold thousands, and none is content the author would look for. */
const UNNAMED_KINDS: ReadonlySet<string> = new Set(['revision', 'nav_menu_item']);

/** The plural, for counts in the report. */
const KINDS: Record<string, [string, string]> = {
  page: ['page', 'pages'],
  nav_menu_item: ['menu item', 'menu items'],
  revision: ['revision', 'revisions'],
  wp_block: ['reusable block', 'reusable blocks']
};

/**
 * Why a site's pages are left out of an import into a collection other than the project's blog, and where they come in
 * instead (#4200): the reader doesn't know the project's collections, so it names the two Imports that bring them, and
 * says they bring the posts into the blog too.
 */
const PAGES_LEFT_OUT =
  'pages come in, as pages of the site, only with an import into the blog: File › Import… or Import… in Pages’ options, which bring the posts there too';

/** A post or page of the site a link can go to, by its key. */
interface LinkTarget {
  kind: 'post' | 'page';
  key: string;
}

/** What a conversion is for, beside the site it converts. */
export interface WordPressSourceOptions {
  /** The file or folder read, as the author sees it named. */
  label: string;
  /** Where the posts' pictures are looked for (#3692): the folder beside an export, later a backup archive's member. */
  pictures: PictureLookup;
  /** The project's pages, which links in the text may go to. */
  pages: RichPages;
  /** Given, posts are handed to it in batches as they are converted (POSTS_PER_BATCH at a time, in order). */
  emit?: (posts: SourcePost[]) => void;
  /** The posts of the project imported before (#1519). */
  known?: KnownPosts;
  /** Its ordinary pages are converted too (#1847). */
  withPages?: boolean;
  /** The post types converted as posts (#2132). */
  postTypes?: readonly string[];
  /**
   * The conversion may let go of the site's items as it reads them, so a large site is never held twice: `site.items`
   * is left empty. Without it the site is left as it was, to be converted again.
   */
  consume?: boolean;
  /** Told how far the conversion has got (#3691). */
  progress?: ReportProgress;
  /**
   * What the site was read from: a WordPress export, a database dump (#3701), which the review says, or a backup's
   * database (#3703, #3704). The review's lines name it, as what to import again or what lacks a picture (#5614).
   */
  readFrom: 'export' | 'dump' | 'backup';
}

/**
 * The posts of WordPress site `site`, and with `withPages` its ordinary pages (#1847). `postTypes` names the post
 * types read as posts (#2132): `post` and any of the site's custom types. Without it, `post` is read when the site has
 * posts, or else its one custom type when it has just one and no pages are asked for. With `emit`, posts are handed
 * to it in batches as they are read (POSTS_PER_BATCH at a time, in order), and the source returned holds only those
 * read after the last batch; pages are few, and come in the source returned. `progress` is told how far the read has got.
 */
export async function wordpressSource(
  site: WordPressSite,
  { label, pictures: lookup, pages, emit, known, withPages = false, postTypes, consume = false, progress, readFrom }: WordPressSourceOptions
): Promise<ParsedSource> {
  // Why a picture an item names is not there: an export of posts alone lists none; a database lost it.
  const notIncluded =
    readFrom === 'dump'
      ? 'the database does not hold it.'
      : readFrom === 'backup'
        ? 'the backup’s database does not hold it.'
        : 'the export does not include it. Export All content to bring pictures’ details along.';
  let siteOrigin: string | undefined;
  try {
    siteOrigin = site.home ? new URL(site.home).origin : undefined;
  } catch {
    siteOrigin = undefined;
  }
  const siteKey = site.siteKey ?? wordpressSiteKey(site.home);
  const media = new MediaTable(lookup, siteOrigin, true, site.uploads);
  /** The site's name, as its SEO plugin fills it into a post's search title. */
  // Plain text, as WordPress keeps it: never read as HTML.
  const siteName = decodeEntities(site.name.slice(0, FIELD_CHARS), true).replace(/\s+/g, ' ').trim();
  const authors = new Map(site.authors.map((a) => [a.login, a]));
  /**
   * Who a post is by (#4339): the name the new site shows for them (never an email address), and their user ID on the
   * site when the source gives one, which an author profile knows them by. A login the source lists no author for is
   * named by itself, unless that is an email address too.
   */
  const byline = (login: string): { author?: string; wordpressAuthorId?: string } => {
    if (!login) return {};
    const a = authors.get(login);
    const name = (a ? wordpressAuthorName(a) : isEmailShaped(login) ? '' : login.replace(/\s+/g, ' ').trim()).slice(0, FIELD_CHARS);
    return { ...(name ? { author: name } : {}), ...(a?.id && WORDPRESS_USER_ID.test(a.id) ? { wordpressAuthorId: a.id } : {}) };
  };
  // Two logins that make one slug can't both have it (WordPress numbers the second), so neither is guessed at.
  const slugCounts = new Map<string, number>();
  for (const a of site.authors) slugCounts.set(a.slug || authorSlug(a.login), (slugCounts.get(a.slug || authorSlug(a.login)) ?? 0) + 1);
  const authorSlugs = new Map(
    site.authors.map((a) => [a.login, (slugCounts.get(a.slug || authorSlug(a.login)) ?? 0) > 1 ? '' : a.slug || authorSlug(a.login)])
  );
  /** A post's byline with the slug of its author's old archive, which a draft whose text could not be read keeps too (#4339). */
  const credit = (login: string): { author?: string; wordpressAuthorId?: string; authorSlug?: string } => {
    const slug = login ? (authorSlugs.has(login) ? authorSlugs.get(login) : authorSlug(login)) : '';
    return { ...byline(login), ...(slug ? { authorSlug: slug } : {}) };
  };
  const categorySlugs = new Map(site.terms.filter((t) => t.taxonomy === 'category').map((t) => [t.id, decodeSlug(t.slug)]));
  const folders = wordpressFolders(site.options);
  const nested = categoryPaths(site.terms);
  const listedSlugs = new Set(categorySlugs.values());
  const language = site.language.slice(0, 40);
  // The site's own settings (#3705): only a source that keeps its options (a database) knows them.
  const options = site.options;
  const option = (name: string) => options?.get(name)?.trim() ?? '';
  const tagline = options ? decodeEntities(option('blogdescription').slice(0, FIELD_CHARS), true).replace(/\s+/g, ' ').trim() : '';
  // WordPress shows a page there only when one is named; otherwise its latest posts.
  const frontId = option('page_on_front');
  const front: SourceSettings['front'] = option('show_on_front') === 'page' && /^[1-9]\d{0,19}$/.test(frontId) ? 'page' : 'posts';
  // The page that listed its latest posts (`page_for_posts`) while its front page was set to a page (#4102), even with
  // none chosen for it: those posts are the collection's here, so the page, which WordPress shows empty of its own
  // text, is never imported as one.
  const postsId = option('page_for_posts');
  // One an earlier import brought as a page (from an export, which doesn't name it) stays that page, updated as one.
  const postsPageId =
    option('show_on_front') === 'page' &&
    /^[1-9]\d{0,19}$/.test(postsId) &&
    postsId !== (front === 'page' ? frontId : '') &&
    !(siteKey && Object.hasOwn(pages, importedPageId(siteKey, postsId)))
      ? postsId
      : '';
  /** That page, published, which the collection's index takes the place of, with its title for the report. */
  let postsPage: { id: string; oldPath?: string } | undefined;
  let postsPageTitle: string | undefined;
  /** What the site says of `item` that its SEO plugin's placeholders can stand for. */
  const seoItem = (item: WordPressItem, title: string): SeoItem => ({
    title,
    site: siteName,
    excerpt: excerptOf(item),
    protected: item.password,
    // Every category the item is in, as the plugins name them: Uncategorized, and two of one name, included.
    categories: terms(item, 'category', true),
    tags: terms(item, 'post_tag'),
    categorySlugs,
    listedSlugs,
    date: wordpressDay(item.date, item.dateGmt, item.feedDate ?? ''),
    modified: wordpressDay(item.modified, item.modifiedGmt),
    // Only an author the export names: a login it says nothing more of is no name the plugin would have shown.
    author: authors.has(item.author) ? (byline(item.author).author ?? '') : '',
    language
  });
  /** Each attachment the site lists, by its ID, and the IDs attached to each post, in WordPress's gallery order. */
  const attachments = new Map<string, GalleryPicture>();
  /** The attachments WordPress counts as images, the only ones a site icon or logo can be (#3705). */
  const images = new Set<string>();
  const attachedTo = new Map<string, Array<{ id: string; order: number }>>();
  // What is left out, by kind, with each item's title so the author can tell which page it was. Revisions and menu
  // items are counted only: a site can hold thousands, and none is content the author would look for.
  const skipped = new Map<string, string[]>();
  const items: WordPressItem[] = [];
  const pageItems: WordPressItem[] = [];
  // Menu items make the site's menus (#3706), read once every post and page is known.
  const menuItems: WordPressItem[] = [];
  // The types an import can bring as posts, with how many of each are there to bring (none in the trash), in the
  // site's order: `post` first. The author chooses among them in the review (#2132).
  const available = new Map<string, number>();
  // The export's ACF fields (#3879), which say what the posts' custom fields hold: by post ID first, since a field
  // inside another (a repeater's) has that one as its parent.
  const acfIds = new Set<string>();
  const acf = new Map<string, AcfField>();
  for (const item of site.items) {
    const { type } = item;
    if (type === 'acf-field' && item.id) acfIds.add(item.id);
    if (type !== 'post' && !isCustomPostType(type)) continue;
    const live = statusDraft(item.status, item.password) ? 1 : 0;
    available.set(type, (available.get(type) ?? 0) + live);
  }
  const customs = [...available.keys()].filter((t) => t !== 'post');
  const chosen = new Set(
    postTypes
      ? postTypes.filter((t) => available.has(t))
      : available.has('post')
        ? ['post']
        : customs.length === 1 && !withPages
          ? customs
          : []
  );
  const typeList = [...available]
    .sort(([a], [b]) => Number(b === 'post') - Number(a === 'post'))
    .map(([type, count]) => ({ type, count, chosen: chosen.has(type) }));
  // Sorting out every item (an attachment's caption is read here) is a step of its own before the posts are (#3691).
  for (const [n, item] of site.items.entries()) {
    progress?.({ phase: 'index', done: n, total: site.items.length });
    const { type } = item;
    const field = type === 'acf-field' ? acfFieldOf(item, acfIds) : null;
    if (field) acf.set(...field);
    if (type === 'attachment') {
      const { id } = item;
      const alt = item.meta.get('_wp_attachment_image_alt');
      // An attachment's caption is its excerpt, as WordPress's media library writes it.
      // Read before it is cut, so a long address in a link never takes the caption's words with it.
      const caption = htmlToPlain(item.excerpt.slice(0, 200 * FIELD_CHARS))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, FIELD_CHARS);
      attachments.set(id, {
        src: item.attachmentUrl ?? '',
        alt: alt ? alt.trim().slice(0, FIELD_CHARS) : '',
        ...(caption ? { caption } : {})
      });
      if (isImageAttachment(item)) images.add(id);
      const { parent } = item;
      // A gallery that names no pictures shows the post's attached images, never its documents or sound.
      if (parent && parent !== '0' && isImageAttachment(item)) {
        const list = attachedTo.get(parent) ?? [];
        list.push({ id, order: item.menuOrder || 0 });
        attachedTo.set(parent, list);
      }
    } else if (type === 'nav_menu_item') menuItems.push(item);
    else if (chosen.has(type)) items.push(item);
    else if (type === 'page' && withPages) pageItems.push(item);
    // A type not chosen is named with the items choosing it would bring: one in the trash never comes.
    else if (available.has(type) && !statusDraft(item.status, item.password)) continue;
    else {
      const kind = type || 'other';
      const titles = skipped.get(kind) ?? [];
      titles.push(UNNAMED_KINDS.has(kind) ? '' : item.title.trim());
      skipped.set(kind, titles);
    }
  }

  // WordPress shows a post's attached pictures by menu order, then by ID.
  const attachedIds = new Map(
    [...attachedTo].map(([parent, list]) => [
      parent,
      list.sort((a, b) => a.order - b.order || Number(a.id) - Number(b.id)).map((a) => a.id)
    ])
  );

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
  const ownUrl = (item: WordPressItem): { url?: URL } => {
    // No link is no address: read against the site's own, it would be taken for the Home page's.
    const { link } = item;
    if (!link) return {};
    try {
      return { url: new URL(link, siteOrigin ? `${siteOrigin}/` : undefined) };
    } catch {
      return {};
    }
  };
  type Accepted = { item: WordPressItem; key: string; status: { draft: boolean; reason?: string; live?: true } };
  const accepted: Accepted[] = [];
  const unpublished: string[] = [];
  // The limits count what is new to the project, and those already here apart, so importing the same export again
  // brings what the first import left out (#3652). A post is known again by its ID, as the plan knows it (an ID-less
  // one the plan finds by its address takes a new one's room), and a page by the ID its import gives it.
  const herePosts = new Set(siteKey && known && Object.hasOwn(known.here.posts, siteKey) ? known.here.posts[siteKey] : []);
  const isHere = (item: WordPressItem, asPage: boolean) => {
    const { postId } = postIdOf(item);
    return !!siteKey && !!postId && (asPage ? Object.hasOwn(pages, importedPageId(siteKey, postId)) : herePosts.has(postId));
  };
  /** The old addresses of the posts left out past the limit that the project already has, with their entries. */
  const leftHere = new Map<string, string>();
  /** The IDs left out, so a copy of one, or a page given it, is never counted or read in its place. */
  const leftIds = new Set<string>();
  const limit = { posts: { fresh: 0, here: 0, over: 0, overHere: 0 }, pages: { fresh: 0, here: 0, over: 0, overHere: 0 } };
  /** Whether the item has room under its limit, counting it if so. */
  const room = (item: WordPressItem, asPage: boolean): boolean => {
    const l = asPage ? limit.pages : limit.posts;
    const max = asPage ? MAX_IMPORT_PAGES : MAX_IMPORT_POSTS;
    const here = isHere(item, asPage);
    if ((here ? l.here : l.fresh) >= max) {
      if (here) l.overHere++;
      else l.over++;
      // A post left out that the project has keeps its links: to its entry, as one the export leaves out does.
      const id = postIdOf(item).postId!;
      const entry = here && !asPage && earlierIds && Object.hasOwn(earlierIds, id) ? earlierIds[id] : undefined;
      const { url } = entry ? ownUrl(item) : {};
      if (entry && url && !url.search && (!siteOrigin || url.origin === siteOrigin))
        leftHere.set(sitePath(url.pathname).toLowerCase(), entry);
      return false;
    }
    if (here) l.here++;
    else l.fresh++;
    return true;
  };
  for (const item of items) {
    const status = statusDraft(item.status, item.password);
    if (!status) {
      unpublished.push(item.title.trim());
      continue;
    }
    const { id } = item;
    // One with no ID by its place, which never takes the key of a post whose ID is a number.
    const key = `wp:${id || `post-${accepted.length + 1}`}`;
    if (keys.has(key) || (id && leftIds.has(id))) continue;
    if (!room(item, false)) {
      if (id) leftIds.add(id);
      continue;
    }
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
  for (const item of pageItems) {
    const status = statusDraft(item.status, item.password);
    // Only a published one: a draft keeps its own text, and one in the trash is told of as any other page there is.
    if (postsPageId && item.id === postsPageId && status?.live) {
      const oldPath = oldPathOf(item.link, siteOrigin);
      postsPage = { id: postsPageId, ...(oldPath ? { oldPath } : {}) };
      postsPageTitle = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled page';
      continue;
    }
    if (!status) {
      unpublishedPages.push(item.title.trim());
      continue;
    }
    const { id } = item;
    const key = `wp:${id || `page-${acceptedPages.length + 1}`}`;
    if (keys.has(key) || (id && leftIds.has(id))) continue;
    if (!room(item, true)) {
      if (id) leftIds.add(id);
      continue;
    }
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

  // The menus, while the site's items are still here for the titles of what they link to.
  const why = (item: Pick<WordPressItem, 'type' | 'status' | 'password' | 'id'>): string => {
    if (!statusDraft(item.status, item.password)) return 'what it links to is in the trash or was never published';
    if (item.id && leftIds.has(item.id)) return 'what it links to is past the most an import brings';
    if (item.type === 'page') return withPages ? 'the page it links to is not imported' : PAGES_LEFT_OUT;
    if (item.type === 'post') return 'posts are not chosen for this import';
    if (available.has(item.type)) return `its type (“${item.type}”) is not chosen for this import`;
    return 'it links to a kind of item the import doesn’t bring';
  };
  const menuRead = wordpressMenus(site, menuItems, {
    imported: (id) => byId.get(id),
    ...(postsPage ? { postsPage: postsPage.id } : {}),
    atPath: (path) => byPath.get(path),
    why,
    home: site.home
  });
  menuItems.length = 0;
  if (menuRead.left)
    skipped.set(
      'nav_menu_item',
      Array.from({ length: menuRead.left }, () => '')
    );

  // From here, consumed, each post is let go of once it is read: the site keeps none of its items.
  if (consume) site.items.length = 0;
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
  const readText = (
    item: WordPressItem,
    itemMeta: PostMeta,
    asPage = false
  ):
    | { body: RichText; widgets?: SourceWidget[]; builder?: string; galleryHeadings?: SourcePage['galleryHeadings']; notes: string[] }
    | { failed: string } => {
    const report = emptyReport();
    const footnotes = footnotesOf(itemMeta);
    // A relative address is read from the item's own address, as a browser on the old site read it.
    const ownLink = item.link;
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
      // A file in the site's uploads (#3876), a PDF menu, a price list or a recording, comes into the library with the
      // post and the link downloads it from the new site. Until then (and for good, when it is not brought) it keeps
      // its old address; a picture's address stays a link to the old site, as it was.
      // Its own uploads only: not another host's named without a scheme (`//cdn.example/…`, read here as `relative:`
      // when the export names no site), and an old `http://` link to the site's own host as its `https://` one.
      const uploadsHere =
        url.protocol === 'relative:'
          ? url.host === 'site'
          : !!siteOrigin && url.protocol === 'http:' && new URL(siteOrigin).protocol === 'https:' && url.host === new URL(siteOrigin).host;
      if ((onSite || uploadsHere) && (url.protocol !== 'relative:' || url.host === 'site') && isUploadsFile(url)) {
        if (url.protocol === 'relative:')
          return { type: 'document', target: media.fileKey(`${url.pathname}${url.search}`), ...(newTab ? { newTab: true } : {}) };
        // Its own address with only the scheme changed, a `#page=3` and all: the download leaves the fragment out.
        // A user name or password in it is never shown in the review or kept in a link.
        const own = new URL(url.href);
        if (uploadsHere) own.protocol = 'https:';
        own.username = '';
        own.password = '';
        return { type: 'document', target: media.fileKey(own.href, own.href), ...(newTab ? { newTab: true } : {}) };
      }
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
      const query =
        p === null
          ? url.search
          : `?${url.search
              .slice(1)
              .split('&')
              .filter((pair) => !new URLSearchParams(`&${pair}`).has(selector))
              .join('&')}`;
      const rest = query.length > 1 ? query : '';
      if (found?.kind === 'page') return importedPageLink(found.key, t, rest, section, newTab, links);
      if (found) return postLink(found.key, t, query, section, newTab, links);
      // A post the project has that the import's limits leave out (#3652), at its address as the export gives it.
      const left = p === null && !selected ? leftHere.get(sitePath(url.pathname).toLowerCase()) : undefined;
      if (left) return entryLink(left, t, query, section, newTab, links);
      // A post this export leaves out that the project already has: its entry, its query going with it as a post's does.
      const route = websitePath(url.pathname);
      const earlier = !inSite(url)
        ? undefined
        : p !== null
          ? atHome(url) && earlierIds && Object.hasOwn(earlierIds, p)
            ? earlierIds[p]
            : undefined
          : selected || route === null
            ? undefined
            : earlierPath(route.toLowerCase());
      if (earlier) return entryLink(earlier, t, query, section, newTab, links);
      // A page an earlier import of this site brought, still in the project, by its ID: wherever it is now.
      const earlierPage = p !== null && siteKey && inSite(url) && atHome(url) ? importedPageId(siteKey, p) : undefined;
      if (earlierPage && Object.hasOwn(pages, earlierPage))
        return pageLink(pages[earlierPage].route, t, rest, section, pages, newTab, links);
      // A page of the project at the same address, its section kept; never for an address WordPress read by its query.
      const page = selected || route === null ? null : pageLink(route, t, url.search, section, pages, newTab, links);
      if (page) return page;
      // Somewhere else on the old site: kept at its full address, which the review lists with the others the posts keep
      // (see planPostImport), since the new site may replace the old one there.
      if (url.protocol === 'relative:') return url.search || section ? lost(t) : null;
      return linkFromTarget(url.href, pages, newTab, rel);
    };
    const { content } = item;
    // Classic posts are stored without paragraphs; block-editor posts have them.
    const blocks = content.includes('<!-- wp:');
    // A web address alone on a line of a classic post is one WordPress shows embedded.
    const prose = (html: string) =>
      blocks
        ? html
        : html.replace(
            /^[ \t]*(https?:\/\/[^\s<>"]+)[ \t]*$/gm,
            (_m, url: string) => (report.embedLinks++, `<p><a href="${url}">${url}</a></p>`)
          );
    const postId = item.id;
    const gallery = {
      picture: (id: string) => attachments.get(id) ?? null,
      attached: (post: string | null) => attachedIds.get(post ?? postId) ?? []
    };
    const opts: ReadHtmlOptions = {
      image: (img) => media.key(img.src),
      link,
      autop: !blocks,
      shortcodes: true,
      gallery,
      wordpress: { footnotes }
    };
    const meta = (key: string) => itemMeta.get(key);
    let body: RichText;
    let widgets: SourceWidget[] = [];
    const galleryHeadings: NonNullable<SourcePage['galleryHeadings']> = [];
    const layoutNotes: string[] = [];
    // Built with Elementor (#2491): its layout, which its text is only a plain copy of, whatever Page Builder kept too.
    // One that can't be read leaves that copy, said to be all the import could read.
    const elementor = elementorParts(meta('_elementor_edit_mode'), meta('_elementor_data'));
    let builder = Array.isArray(elementor) ? ELEMENTOR : 'Page Builder';
    try {
      const pageBuilder = elementor === null ? pageBuilderParts(content, meta('panels_data')) : null;
      // A page's block-editor layouts (#3874): around a Page Builder layout in it, in the text Page Builder leaves.
      // Never on one with footnotes, which its text shows once, under the text that numbers them: read whole, as before.
      const blockEditor =
        asPage && blocks && elementor === null && !/<sup\b[^<>]*\bdata-fn\s*=|<!--\s*wp:footnotes\b/i.test(content)
          ? pageBuilder
            ? pageBuilder.flatMap((p) => ('html' in p ? (gutenbergParts(p.html) ?? [p]) : [p]))
            : gutenbergParts(content)
          : null;
      if (blockEditor && !pageBuilder) builder = BLOCK_EDITOR;
      const parts: SoPart[] | null = elementor === 'damaged' || elementor === 'empty' ? null : (elementor ?? blockEditor ?? pageBuilder);
      if (!parts) {
        body = htmlToRichText(prose(content), opts, report);
        if (elementor === 'damaged') {
          // Nothing read at all is never brought as an empty page or post.
          if (!body.length) return { failed: 'its Elementor layout is damaged.' };
          layoutNotes.push(
            'Its Elementor layout could not be read: its text is the plain copy WordPress kept of it, without the layout’s sections.'
          );
        }
      } else {
        // A Page Builder layout (#2154): its widgets read where they are among the text around them, as HTML. Each piece
        // has its shortcodes read and, a classic text's own, its paragraphs written (a widget's as the widget says), once;
        // the pieces are then read together with neither.
        const picture = (p: SoPicture) => {
          const listed = p.id ? attachments.get(p.id) : undefined;
          const src = listed?.src || p.url;
          return src
            ? { src, alt: (p.alt || listed?.alt || '').slice(0, FIELD_CHARS), ...(listed?.caption ? { caption: listed.caption } : {}) }
            : null;
        };
        const budget = { left: MAX_POST_GALLERY_PICTURES };
        const html = (part: string) => wordpressHtml(blocks ? part : prose(part), report, gallery, !blocks, budget);
        // Its footnotes' shortcodes are read as its text's are. An Elementor layout's widgets are read one by one (#2491),
        // so nothing one leaves open (a comment, a quote) takes the widgets after it; its footnotes are the block editor's,
        // which it has none of.
        const alone = builder === ELEMENTOR;
        const notes = alone ? [] : footnotes.map((f) => ({ ...f, content: wordpressHtml(f.content, report, undefined, false) }));
        const written = { ...opts, autop: false, shortcodes: false, wordpress: { footnotes: notes } };
        const asHtml = (w: Parameters<typeof widgetHtml>[0], into = report) =>
          wordpressHtml(widgetHtml(w, picture, autop), into, gallery, false, into === report ? budget : undefined);
        if (!asPage && alone)
          body = parts.flatMap((p) => ('html' in p ? [] : p.widgets.flatMap((w) => htmlToRichText(asHtml(w), written, report))));
        else if (!asPage)
          body = htmlToRichText(
            parts.map((p) => ('html' in p ? html(p.html) : p.widgets.map((w) => asHtml(w)).join('\n'))).join('\n'),
            written,
            report
          );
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
              for (const n of aside.shortcodes)
                if (!report.shortcodes.includes(n) && report.shortcodes.length < 20) report.shortcodes.push(n);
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
              const sections = w.kind === 'gutenberg' ? gutenbergSections(w.layout, reader) : widgetSections(w, reader);
              if (!sections) {
                pending += `${asHtml(w)}\n`;
                if (alone) flush();
                continue;
              }
              flush();
              const aside = emptyReport();
              widgets.push({
                at: body.length,
                sections,
                fallback: htmlToRichText(asHtml(w, aside), { ...written, wordpress: { footnotes: [] } }, aside),
                ...(w.kind === 'gutenberg' ? { blocks: true as const } : {})
              });
            }
          }
          flush(true);
        }
        if (parts.some((p) => 'widgets' in p && p.widgets.some((w) => w.kind === 'more')))
          layoutNotes.push(`Its ${builder} layout has more widgets than an import brings (${MAX_LAYOUT_WIDGETS}): the rest were left out.`);
        const unsupported = unsupportedWidgets(parts).map((n) => `“${builder === ELEMENTOR ? elementorWidgetName(n) : widgetName(n)}”`);
        if (unsupported.length)
          layoutNotes.push(
            `${unsupported.length === 1 ? `A ${builder} widget` : `${builder} widgets`} the import can’t bring ${unsupported.length === 1 ? 'was' : 'were'} left out: ${unsupported.slice(0, 10).join(', ')}${unsupported.length > 10 ? ` and ${unsupported.length - 10} more` : ''}.`
          );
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
    return {
      body,
      ...(widgets.length ? { widgets, ...(builder !== 'Page Builder' ? { builder } : {}) } : {}),
      ...(galleryHeadings.length ? { galleryHeadings } : {}),
      notes: [...reportNotes(report), ...links.list(), ...layoutNotes]
    };
  };

  /**
   * The pictures an item is shared with (#2230): each of those `named`, by the attachment the export lists or else the
   * address beside it, the attachment's own file first, as the kept address may be a size of it the folder has. Each is
   * looked for in the chosen folder with the text's pictures. A note says when the export lists none of them.
   */
  const sharing = (named: Array<{ id: string; url: string }>): { keys: { socialImages?: string[] }; notes: string[] } => {
    const refs = [
      ...new Set(
        named.flatMap(({ id, url }) => [...(id && attachments.get(id)?.src ? [attachments.get(id)!.src] : []), ...(url ? [url] : [])])
      )
    ];
    const socialImages = refs.map((ref) => media.key(ref));
    const notes = !socialImages.length && named.some(({ id }) => id) ? [`Its sharing picture was left out: ${notIncluded}`] : [];
    return { keys: socialImages.length ? { socialImages } : {}, notes };
  };

  // Each post and page read is a step on: they are what takes the time once the export is read.
  const toRead = accepted.length + acceptedPages.length;
  let itemsRead = 0;
  const step = () => progress?.({ phase: 'items', done: itemsRead++, total: toRead });
  while (accepted.length) {
    step();
    const { item, key, status } = accepted.shift()!;
    const ownLink = item.link;
    const oldPath = oldPathOf(ownLink, siteOrigin);
    const title = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled post';
    const about = seoItem(item, title);
    const { meta } = item;
    const search = wordpressSeo(meta, about, ownLink, siteOrigin);
    // Its SEO plugin's picture alone (#3645): without one, a post is shared with its featured picture as it is.
    const shared = sharing(wordpressSocialImages(meta));
    const read = readText(item, meta);
    // Its own custom fields (#3879), which the author may choose to bring.
    const customFields = customFieldsOf(meta, acf);
    const custom = customFields ? { customFields } : {};
    if ('failed' in read) {
      const failed = failedPost(item, key, read.failed, oldPath);
      add({
        ...failed,
        // Who wrote it is known even when its text is not: a new draft of it is credited to them.
        ...credit(item.author),
        ...(status.live ? { wasLive: true as const } : {}),
        ...shared.keys,
        ...custom,
        ...(search.seo ? { seo: search.seo } : {}),
        notes: [...failed.notes, ...search.notes, ...shared.notes]
      });
      continue;
    }
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const thumbPicture = thumbId ? attachments.get(thumbId) : undefined;
    const thumbUrl = thumbPicture?.src;
    const thumbAlt = thumbPicture?.alt.replace(/\s+/g, ' ').trim();
    const login = item.author;
    const { date } = about;
    const notes = [...read.notes, ...search.notes, ...shared.notes];
    if (thumbId && !thumbUrl) notes.push(`Its featured picture was left out: ${notIncluded}`);
    add({
      key,
      ...postIdOf(item),
      from: title,
      title,
      slug: decodeSlug(item.slug.slice(0, 400)),
      date,
      draft: status.draft || !date,
      ...(status.reason ? { draftReason: status.reason } : !date && !status.draft ? { draftReason: 'it has no publication date' } : {}),
      ...(status.live ? { wasLive: true as const } : {}),
      ...credit(login),
      ...(() => {
        // The entry's excerpt may be the teaser; a placeholder takes only the one the author wrote.
        const shown = about.excerpt || teaser(item.content);
        return shown ? { excerpt: shown } : {};
      })(),
      ...filing(item),
      body: read.body,
      ...(thumbUrl
        ? { featured: media.key(thumbUrl), ...(thumbAlt ? { featuredAlt: thumbAlt } : {}) }
        : thumbId
          ? { featuredLost: true }
          : {}),
      ...shared.keys,
      ...(oldPath ? { oldPath } : {}),
      ...(search.seo ? { seo: search.seo } : {}),
      ...custom,
      notes
    });
  }
  // The pages, after every post has gone: a page needs no date, and is never batched.
  const sourcePages: SourcePage[] = [];
  while (acceptedPages.length) {
    step();
    const { item, key, status } = acceptedPages.shift()!;
    const ownLink = item.link;
    const oldPath = oldPathOf(ownLink, siteOrigin);
    // WordPress's static front page is at the site's own address.
    const { url } = ownUrl(item);
    // A database names it (#3705); an export says only where each page is.
    const frontPage = options
      ? front === 'page' && item.id === frontId
      : !!oldPath && !!url && !url.search && sitePath(url.pathname) === sitePath(`${home}/`);
    const title = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled page';
    const { meta } = item;
    const search = wordpressSeo(meta, seoItem(item, title), ownLink, siteOrigin);
    const read = readText(item, meta, true);
    const failed = 'failed' in read;
    // The pictures it is shared with (#2230): its SEO plugin's, then its featured picture.
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const shared = sharing([...wordpressSocialImages(meta), ...(/^[1-9]\d*$/.test(thumbId) ? [{ id: thumbId, url: '' }] : [])]);
    const { parent, menuOrder } = item;
    sourcePages.push({
      key,
      ...postIdOf(item),
      ...(/^[1-9]\d{0,19}$/.test(parent) ? { parent: `wp:${parent}` } : {}),
      ...(Number.isSafeInteger(menuOrder) && menuOrder ? { menuOrder } : {}),
      ...(failed ? { unread: true as const } : {}),
      from: title,
      title,
      slug: decodeSlug(item.slug.slice(0, 400)),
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
  // The site's icon and its theme's logo (#3705), after every post's and page's pictures, so theirs keep their keys.
  const settings: SourceSettings | undefined = options
    ? { ...(siteName ? { name: siteName } : {}), ...(tagline ? { tagline } : {}), ...(language ? { language } : {}), front }
    : undefined;
  const lostPictures: string[] = [];
  for (const [option, setting, said] of [
    ['site_icon', 'icon', 'The site icon'],
    ['custom_logo', 'logo', 'The site’s logo']
  ] as const) {
    const id = options?.get(option)?.trim() ?? '';
    if (!settings || !/^[1-9]\d{0,19}$/.test(id)) continue;
    const src = attachments.get(id)?.src;
    // WordPress takes only an image for either: any other file is never the site's picture.
    if (src && images.has(id)) settings[setting] = media.key(src);
    else lostPictures.push(src ? `${said}: its file is not a picture.` : `${said}: its picture is not in the database.`);
  }
  await media.resolve(progress);

  const out: string[] = [...lostPictures];
  if (withPages && postsPageTitle !== undefined)
    out.push(`The page “${postsPageTitle}”: it listed the site’s latest posts, which the collection’s index lists here.`);
  for (const [type, titles] of skipped) {
    const n = titles.length;
    // A type the author can choose in the review is named by its key, which is all the export says of it.
    if (available.has(type)) {
      out.push(
        type === 'post'
          ? `${n} ${n === 1 ? 'post' : 'posts'}${namesOf(titles)}: posts are not chosen for this import.`
          : `${n} “${type}” ${n === 1 ? 'item' : 'items'}${namesOf(titles)}: its type is not chosen for this import.`
      );
      continue;
    }
    const [one, many] = KINDS[type] ?? ['other item', 'other items'];
    // Pages come in only with posts going into the project's blog (#4200): an import into another collection brings posts
    // alone. A menu's items come as its links (#3706): those left are in no menu, or past the most one takes.
    const leftOut =
      type === 'nav_menu_item'
        ? `${n === 1 ? 'it is' : 'they are'} in no menu the import can bring`
        : type === 'page'
          ? PAGES_LEFT_OUT
          : withPages
            ? 'only posts and pages are imported'
            : 'only posts are imported';
    out.push(`${n} ${n === 1 ? one : many}${namesOf(titles)}: ${leftOut}.`);
  }
  if (unpublished.length)
    out.push(`${unpublished.length} ${unpublished.length === 1 ? 'post' : 'posts'}${namesOf(unpublished)} in the trash or never started.`);
  if (unpublishedPages.length)
    out.push(
      `${unpublishedPages.length} ${unpublishedPages.length === 1 ? 'page' : 'pages'}${namesOf(unpublishedPages)} in the trash or never started.`
    );
  // Only an export, dump or backup of a site its posts are known by again brings the rest when imported again.
  const again = siteKey ? readFrom : null;
  if (limit.posts.over) out.push(overLimit(limit.posts.over, ['post', 'posts'], MAX_IMPORT_POSTS, again));
  if (limit.posts.overHere) out.push(overLimit(limit.posts.overHere, ['post', 'posts'], MAX_IMPORT_POSTS, again, true));
  if (limit.pages.over) out.push(overLimit(limit.pages.over, ['page', 'pages'], MAX_IMPORT_PAGES, again));
  if (limit.pages.overHere) out.push(overLimit(limit.pages.overHere, ['page', 'pages'], MAX_IMPORT_PAGES, again, true));
  return {
    kind: 'wordpress',
    label,
    pictures: lookup.origin,
    ...(siteOrigin ? { site: siteOrigin } : {}),
    ...(siteKey ? { siteKey } : {}),
    ...(withPages && postsPage ? { postsPage } : {}),
    ...(categorySlugs.size ? { categorySlugs: Object.fromEntries(categorySlugs) } : {}),
    ...(folders !== undefined ? { wordpressFolders: folders } : {}),
    ...(Object.keys(nested).length ? { categoryPaths: nested } : {}),
    posts,
    ...(withPages ? { pages: sourcePages } : {}),
    ...(typeList.length ? { postTypes: typeList } : {}),
    ...(readFrom === 'dump' ? { dump: true } : {}),
    media: media.items,
    ...(menuRead.menus.length ? { menus: menuRead.menus } : {}),
    skipped: out,
    ...(settings ? { settings } : {}),
    ...(site.readNote ? { readNote: site.readNote } : {})
  };
}

/**
 * The meta keys wordpressSource reads: an attachment's alternative text, a post's featured picture, its footnotes, its
 * Elementor and Page Builder layouts, and its SEO plugins' settings. A review keeps only these (keptItem).
 */
const KEPT_META: ReadonlySet<string> = new Set([
  '_wp_attachment_image_alt',
  '_thumbnail_id',
  'footnotes',
  '_elementor_edit_mode',
  '_elementor_data',
  'panels_data',
  ...SEO_META_KEYS
]);
const NO_META: PostMeta = postMeta([]);
const NO_TERMS: readonly WordPressItemTerm[] = [];

/**
 * The site's address as a review keeps it. A web address keeps only its origin and path, all the conversion reads of
 * it (its origin, and the site key of the two), never a name and password or a query written into it; anything else is
 * kept as it is, since reading it again otherwise could give it another origin.
 */
function keptHome(home: string): string {
  try {
    const url = new URL(home);
    if (url.protocol === 'https:' || url.protocol === 'http:') return `${url.origin}${url.pathname}`;
  } catch {
    // Not an address.
  }
  return home;
}

/** The ACF fields `site` defines, by field key: what keptItem needs to keep each post's custom fields as read. */
export function keptAcf(site: WordPressSite): Map<string, AcfField> {
  const ids = new Set(site.items.filter((i) => i.type === 'acf-field' && i.id).map((i) => i.id));
  const fields = new Map<string, AcfField>();
  for (const item of site.items) {
    const field = item.type === 'acf-field' ? acfFieldOf(item, ids) : null;
    if (field) fields.set(...field);
  }
  return fields;
}

/**
 * What a review keeps of `site` between its choices (#3699), without its items (keptItem keeps each): only what
 * wordpressSource reads of it: its menus' locations and every category, tag and menu (#3706) included, with any other
 * term a menu links to. Its installation's address, the options it doesn't read, and every other term are left out.
 */
export function keptSiteHeader(site: WordPressSite): Omit<WordPressSite, 'items'> {
  const options = site.options ? [...site.options].filter(([name]) => SETTING_OPTIONS.has(name)) : null;
  // A term of another taxonomy that a menu links to, which names the link that has no words of its own.
  const linked = new Set<string>();
  for (const it of site.items)
    if (it.type === 'nav_menu_item' && (it.meta.get('_menu_item_type') ?? '').trim() === 'taxonomy')
      linked.add(
        `${(it.meta.get('_menu_item_object') ?? '').trim()}\n${(it.meta.get('_menu_item_object_id') ?? '').trim().replace(/^\+?0*(?=\d)/, '')}`
      );
  return {
    home: keptHome(site.home),
    ...(site.siteKey !== undefined ? { siteKey: site.siteKey } : {}),
    name: site.name,
    language: site.language,
    ...(site.readNote ? { readNote: site.readNote } : {}),
    terms: site.terms
      .filter((t) => KEPT_TAXONOMIES.has(t.taxonomy) || linked.has(`${t.taxonomy}\n${t.id}`))
      .map(({ id, taxonomy, slug, name, parent }) => ({ id, taxonomy, slug, name, ...(parent ? { parent } : {}) })),
    authors: site.authors.map((a) => ({
      login: a.login,
      ...(a.id !== undefined ? { id: a.id } : {}),
      name: a.name,
      ...(a.slug !== undefined ? { slug: a.slug } : {})
    })),
    ...(site.menus
      ? {
          menus: site.menus.map((m) => ({
            term: { id: m.term.id, taxonomy: m.term.taxonomy, slug: m.term.slug, name: m.term.name },
            locations: [...m.locations]
          }))
        }
      : {}),
    ...(site.uploads
      ? {
          uploads: {
            url: site.uploads.url,
            folders: site.uploads.folders.map((f) => [...f]),
            ...(site.uploads.network ? { network: { id: site.uploads.network.id, main: site.uploads.network.main } } : {})
          }
        }
      : {}),
    ...(options ? { options: new Map(options) } : {})
  };
}

/**
 * The options wordpressSource reads of a site that keeps them (#3705): its tagline, front page, posts page (#4102), icon
 * and logo, and what its archives' addresses are made from (#4103).
 */
const SETTING_OPTIONS: ReadonlySet<string> = new Set([
  'blogdescription',
  'show_on_front',
  'page_on_front',
  'page_for_posts',
  'site_icon',
  'custom_logo',
  'permalink_structure',
  'category_base',
  'tag_base'
]);

/** The taxonomies whose terms a review keeps: categories, which posts' addresses and links name, and tags and menus, which menus link to and are (#3706). */
const KEPT_TAXONOMIES: ReadonlySet<string> = new Set(['category', 'post_tag', 'nav_menu']);

/**
 * What a review keeps of `item` between its choices (#3699): what wordpressSource reads of it, whatever post types are
 * chosen, so converting the items kept gives what converting the items read does. A post, page or custom type's item
 * that can be imported keeps its fields and the meta read of them; an attachment, what its picture is; an ACF field,
 * what it says of the custom fields that keep its values (#3879); a menu item, what its menu is made of (#3706); anything
 * else (a revision, a form entry, an order, an item in the trash) only its ID, which a menu may link to it by, and what
 * the report names it by.
 */
export function keptItem(item: WordPressItem, acf: ReadonlyMap<string, AcfField> = new Map()): WordPressItem {
  const meta = (keep: (key: string) => boolean, fields = false) => {
    const kept: [string, string][] = [...item.meta].filter(([key]) => keep(key));
    // Its custom fields (#3879) as they were read, which the author may tick in a later choice.
    if (fields) kept.push(...keptFieldMeta(item.meta, acf));
    return kept.length ? postMeta(kept) : NO_META;
  };
  const { type } = item;
  const bare: WordPressItem = {
    id: '',
    type,
    status: '',
    password: false,
    date: '',
    dateGmt: '',
    modified: '',
    modifiedGmt: '',
    slug: '',
    parent: '',
    menuOrder: 0,
    title: '',
    content: '',
    excerpt: '',
    author: '',
    link: '',
    terms: NO_TERMS,
    meta: NO_META
  };
  if (type === 'attachment') {
    return {
      ...bare,
      id: item.id,
      title: item.title,
      parent: item.parent,
      menuOrder: item.menuOrder,
      excerpt: item.excerpt,
      meta: meta((k) => k === '_wp_attachment_image_alt'),
      ...(item.attachmentUrl !== undefined ? { attachmentUrl: item.attachmentUrl } : {}),
      ...(item.mimeType !== undefined ? { mimeType: item.mimeType } : {})
    };
  }
  if (type === 'nav_menu_item') {
    return {
      ...bare,
      id: item.id,
      status: item.status,
      menuOrder: item.menuOrder,
      title: item.title,
      terms: item.terms.filter((t) => t.taxonomy === 'nav_menu').map((t) => ({ taxonomy: t.taxonomy, slug: t.slug, name: t.name })),
      meta: meta((k) => MENU_ITEM_META.has(k))
    };
  }
  const content = type === 'post' || type === 'page' || isCustomPostType(type);
  if (content && statusDraft(item.status, item.password)) {
    // A page's custom fields are never read: only a post's are kept.
    return {
      ...item,
      terms: item.terms.map((t) => ({ taxonomy: t.taxonomy, slug: t.slug, name: t.name })),
      meta: meta((k) => KEPT_META.has(k), type !== 'page')
    };
  }
  // An ACF field: what it says of the custom fields that name it (#3879).
  // Its type alone of its settings: a default value or an instruction may hold anything.
  if (type === 'acf-field')
    return {
      ...bare,
      id: item.id,
      status: item.status,
      password: item.password,
      slug: item.slug,
      parent: item.parent,
      title: item.title,
      content: acfSettingsKept(item.content)
    };
  // Counted, and named by its title unless it is one of the many a site holds (revisions, menu items).
  return {
    ...bare,
    id: item.id,
    status: item.status,
    password: item.password,
    title: UNNAMED_KINDS.has(type || 'other') ? '' : item.title
  };
}

/** An item's own excerpt as plain text; empty when it has none. */
function excerptOf(item: WordPressItem): string {
  return htmlToPlain(item.excerpt.slice(0, 200 * FIELD_CHARS));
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
  const closers = [
    ...new Set([...content.slice(marker.index).matchAll(/\[\/[a-z][a-z0-9_-]{0,40}\]/gi)].slice(0, 100).map((m) => m[0].toLowerCase()))
  ].join('');
  try {
    return htmlToPlain(`${content.slice(0, marker.index)}${closers}`, { autop: true, shortcodes: true });
  } catch {
    // Too long or too deep to read: the post goes without, as one with no marker does.
    return '';
  }
}

function postIdOf({ id }: WordPressItem): { postId?: string } {
  return /^\d{1,20}$/.test(id) ? { postId: id } : {};
}

/** The picture extensions WordPress's uploads hold: a link to one stays a link to the old site's file. */
const PICTURE_FILES = [...PICTURE_EXTENSIONS, 'svg', 'bmp', 'ico', ...CONVERTED_PICTURE_EXTENSIONS];

/**
 * Whether a link of the old site goes to a file of its uploads that is not a picture (#3876): a PDF, a document, a
 * recording, a video, or a kind the library does not take, which the review names.
 */
function isUploadsFile(url: URL): boolean {
  const segs = url.pathname.split('/');
  const at = segs.findIndex((s, i) => s === 'wp-content' && segs[i + 1] === 'uploads');
  if (at < 0 || segs.length < at + 3) return false;
  const ext = pathExtension(url.pathname);
  return !!ext && !PICTURE_FILES.includes(ext);
}

/** An attachment WordPress counts as an image: by its type when the export says, else by its file's extension. */
function isImageAttachment(item: WordPressItem): boolean {
  const mime = (item.mimeType ?? '').toLowerCase();
  if (mime) return mime.startsWith('image/');
  // The file's own name, without the address's query or section, as the uploads folder holds it.
  const name = (item.attachmentUrl ?? '').split(/[?#]/)[0].split('/').pop() ?? '';
  const ext = /\.([a-z0-9]{1,5})$/i.exec(decodeSlug(name))?.[1].toLowerCase();
  return !ext || PICTURE_FILES.includes(ext);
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
function failedPost(item: WordPressItem, key: string, why: string, oldPath: string | undefined): SourcePost {
  const title = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled post';
  return {
    key,
    ...postIdOf(item),
    unread: true,
    from: title,
    title,
    slug: decodeSlug(item.slug.slice(0, 400)),
    date: null,
    draft: true,
    draftReason: 'its text could not be read',
    categories: [],
    tags: [],
    body: [],
    notes: [`Its text could not be read: ${why}`],
    ...(oldPath ? { oldPath } : {})
  };
}

/**
 * The folders WordPress serves a site's category, tag and author archives from under its installation (#4103), from
 * its permalink settings: a base the site chose (`/thema`) on its own, or else WordPress's own (`category`, `tag`)
 * after the structure's front (`/blog/` of `/blog/%postname%/`), as create_initial_taxonomies' `with_front` has it; a
 * chosen base after the front too while the addresses go through `index.php`. An author's is always after the front.
 * Undefined for a source that keeps no settings (an export: WordPress's own folders), and null for plain addresses.
 */
function wordpressFolders(options: ReadonlyMap<string, string> | undefined): WordPressFolders | null | undefined {
  if (!options) return undefined;
  const structure = options.get('permalink_structure')?.trim() ?? '';
  if (!structure) return null;
  const at = structure.indexOf('%');
  const front = at < 0 ? '' : structure.slice(0, at);
  const indexed = /^\/*index\.php/.test(structure);
  // WP_Rewrite's root: what an address without the front starts with.
  const root = indexed ? 'index.php/' : '';
  // Joined as WP_Rewrite joins them, with nothing between (`/blog/` and `category`, `` and `/thema`).
  const folder = (base: string, own: string): string | null => {
    const chosen = base.trim();
    const parts = `${chosen && !indexed ? root : front}${chosen || own}`.split('/').filter(Boolean).map(decodeSlug);
    return parts.length && parts.every((p) => !p.includes('/') && p !== '.' && p !== '..') ? parts.join('/') : null;
  };
  return {
    category: folder(options.get('category_base') ?? '', 'category'),
    tag: folder(options.get('tag_base') ?? '', 'tag'),
    author: folder('', 'author')
  };
}

/**
 * Each category under another, by its slug as an address spells it: its address under the category folder, its
 * parents' slugs before its own (`essen/kuchen`), as WordPress makes a hierarchical term's link (#4103).
 */
function categoryPaths(terms: readonly WordPressSite['terms'][number][]): Record<string, string> {
  const byId = new Map(terms.filter((t) => t.taxonomy === 'category').map((t) => [t.id, t]));
  const out: Record<string, string> = {};
  for (const t of byId.values()) {
    if (!t.parent) continue;
    const path = [decodeSlug(t.slug)];
    const seen = new Set([t.id]);
    for (let up = byId.get(t.parent); up && !seen.has(up.id); up = up.parent ? byId.get(up.parent) : undefined) {
      seen.add(up.id);
      path.unshift(decodeSlug(up.slug));
    }
    // A slug that reads as two parts of an address once decoded is no one part of one.
    if (path.length > 1 && path.every((p) => p && !p.includes('/')) && !Object.hasOwn(out, path[path.length - 1]))
      out[path[path.length - 1]] = path.join('/');
  }
  return out;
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
function filing(item: WordPressItem): { categories: SourceTerm[]; tags: SourceTerm[] } {
  const categories = terms(item, 'category');
  const tags = terms(item, 'post_tag');
  if (item.type === 'post') return { categories, tags };
  const seen = { categories: new Set(categories.map((t) => t.label.toLowerCase())), tags: new Set(tags.map((t) => t.label.toLowerCase())) };
  for (const { taxonomy: domain, name } of item.terms) {
    if (!domain || INTERNAL_TAXONOMIES.has(domain)) continue;
    const label = htmlToPlain(name.slice(0, FIELD_CHARS));
    const tax = /tag/i.test(domain) ? 'tags' : 'categories';
    if (!label || seen[tax].has(label.toLowerCase())) continue;
    seen[tax].add(label.toLowerCase());
    (tax === 'tags' ? tags : categories).push({ label });
  }
  return { categories, tags };
}

/** The post's categories or tags: their names, and the IDs WordPress gave them. WordPress's own "Uncategorized" is left out. */
/** The item's terms in `domain`, one of each name; with `all`, each term there is, Uncategorized too. */
function terms(item: WordPressItem, domain: string, all = false): SourceTerm[] {
  const out: SourceTerm[] = [];
  const seen = new Set<string>();
  for (const term of item.terms) {
    if (term.taxonomy !== domain) continue;
    const label = htmlToPlain(term.name.slice(0, FIELD_CHARS));
    const slug = decodeSlug(term.slug);
    if (!label || (!all && domain === 'category' && slug === 'uncategorized')) continue;
    const key = all && slug ? slug : label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, ...(slug ? { slug } : {}) });
  }
  return out;
}
