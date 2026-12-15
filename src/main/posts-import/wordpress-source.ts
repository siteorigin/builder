/**
 * A WordPress site (wordpress-site.ts) turned into the import's posts, and into pages when they are asked for (#1847),
 * whatever it was read from (#3696): menu items, revisions and other kinds are counted and named in the report.
 * Pictures are looked for in a copy of the site's uploads folder beside what was read (`uploads/` or
 * `wp-content/uploads/`), never fetched from the old site.
 */
import type { LinkValue, RichText } from '@shared/types';
import { isCalendarDate } from '@shared/dates';
import { documentAddressParts, isImageBlock, linkFromTarget, type RichPages } from '@shared/richtext';
import { CONVERTED_PICTURE_EXTENSIONS } from '@shared/picture-formats';
import { decodeEntities } from '@shared/html-entities';
import { addressKey } from '@shared/routes';
import { termNameKey } from '@shared/collections';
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
  pageBuilderLayout,
  unsupportedWidgets,
  widgetHtml,
  widgetName,
  widgetSections,
  type SectionReader,
  type SoPart,
  type SoPicture
} from './siteorigin';
import {
  ELEMENTOR,
  elementorDevices,
  elementorMayHide,
  GLOBAL_CLASSES_NOTE,
  elementorParts,
  elementorWidgetName,
  leftOutShortcode
} from './elementor';
import { layoutCopyDiffers } from './layout-copy';
import { BLOCK_EDITOR, gutenbergParts, gutenbergSections, postListCount, withoutListMessages } from './gutenberg';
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
  type SourceMigration,
  type SourcePage,
  type SourcePost,
  type SourceSettings,
  type SourceTaxonomy,
  type SourceTerm,
  type SourceWidget,
  importedTermLabel,
  namesakeLabels
} from './source';
import { entryLink, importedPageLink, linkNotes, lostFrom, pageLink, postLink, reportNotes, type LinkNotes } from './notes';
import { AIOSEO_META, SEO_META_KEYS, wordpressSeo, wordpressSocialImages, type SeoItem } from './wordpress-seo';
import type { WordpressSeoPlugin, WordpressSeoSources } from '@shared/wordpress-migration';
import {
  acfFieldOf,
  acfSettingsKept,
  customFieldsOf,
  ACF_TYPES,
  heldFieldKeys,
  keptFieldMeta,
  POST_ID,
  type AcfField,
  type SourceFields,
  type SourceFieldValue
} from './wordpress-fields';
import { footnotesOf, PARENT_META_KEYS, parentIdsOf, postMeta, repeatedMeta, type PostMeta } from './wordpress-meta';
import {
  authorSlug,
  isEmailShaped,
  POLYLANG_LANGUAGES,
  WORDPRESS_USER_ID,
  wordpressAuthorName,
  wordpressSiteKey,
  type WordPressItem,
  type WordPressItemTerm,
  type WordPressSite,
  type WordPressTaxonomy,
  type WordPressTerm
} from './wordpress-site';
import { polylangItems } from './polylang';
import { MENU_ITEM_META, blockMenuTerms, wordpressMenus } from './wordpress-menus';
import { EVENT_META_KEYS, eventDetails, venueName } from './wordpress-events';
import { RECIPE_META_KEYS, recipeFacts, withRecipeFacts, type RecipeFact } from './wordpress-recipes';
import { STORE_PAGE_OPTIONS, emptyText, storeDraftReason, storeNote, storePageOfText, wooBlocksNote, type StorePage } from './store-pages';
import { isOwnTaxonomy, taxonomyLabel, termAncestors, termPaths } from './wordpress-taxonomies';
import { JOB_META_KEYS, jobDetails, jobHeldReason } from './wordpress-jobs';
import { dateArchiveFolder } from './wordpress-dates';
import { MAX_REDIRECTIONS } from './wordpress-redirections';

/** The most sections the panels of nested Elementor widgets fill on a page before their widgets stay in its text. */
const MAX_PANEL_SECTIONS = 4;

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

/**
 * Why a product WooCommerce keeps out of its catalog or its search stays a draft (#6178): a link that works is not one
 * the shop lists, and an entry here is listed wherever its collection is, so it waits until the author chooses.
 */
function unlistedReason(item: WordPressItem): string | undefined {
  const hidden = new Set(item.terms.filter((t) => t.taxonomy === 'product_visibility').map((t) => decodeSlug(t.slug)));
  const catalog = hidden.has('exclude-from-catalog');
  const search = hidden.has('exclude-from-search');
  if (catalog && search) return 'the shop kept it out of its catalog and its search results';
  if (catalog) return 'the shop kept it out of its catalog';
  if (search) return 'the shop kept it out of its search results';
  return undefined;
}

/**
 * An item's status, and one published on the old site kept a draft too when the shop doesn't list it (#6178) or its
 * job's position was filled (#6215), its status's own reason first. One that was never published is a draft already.
 */
function listedStatus(item: WordPressItem): { draft: boolean; reason?: string; live?: true } | undefined {
  const status = statusDraft(item.status, item.password);
  const unlisted = status?.live && (unlistedReason(item) ?? jobHeldReason(item.type, item.meta));
  if (!status || !unlisted) return status;
  return { ...status, draft: true, reason: status.reason ? `${status.reason}, and ${unlisted}` : unlisted };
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

/** Kinds left out that are counted only, never named: a site can hold thousands, and none is content the author would look for. */
const UNNAMED_KINDS: ReadonlySet<string> = new Set(['revision', 'nav_menu_item']);

/** What each kind is called in the report, one and many. A kind not listed is named by its key (“acme_thing” items). */
const KINDS: Record<string, [string, string]> = {
  page: ['page', 'pages'],
  nav_menu_item: ['menu item', 'menu items'],
  revision: ['revision', 'revisions'],
  wp_block: ['pattern', 'patterns'],
  'acf-field': ['ACF field', 'ACF fields'],
  'acf-field-group': ['ACF field group', 'ACF field groups'],
  'acf-post-type': ['ACF post type', 'ACF post types'],
  'acf-taxonomy': ['ACF taxonomy', 'ACF taxonomies'],
  'acf-ui-options-page': ['ACF options page', 'ACF options pages'],
  custom_css: ['set of Additional CSS', 'sets of Additional CSS'],
  customize_changeset: ['saved Customizer change', 'saved Customizer changes'],
  oembed_cache: ['cached embed', 'cached embeds'],
  user_request: ['privacy request', 'privacy requests'],
  wp_template: ['block theme template', 'block theme templates'],
  wp_template_part: ['block theme template part', 'block theme template parts'],
  wp_global_styles: ['set of global styles', 'sets of global styles'],
  wp_navigation: ['block theme navigation menu', 'block theme navigation menus'],
  wp_font_family: ['font family', 'font families'],
  wp_font_face: ['font face', 'font faces'],
  wpcf7_contact_form: ['Contact Form 7 form', 'Contact Form 7 forms'],
  shop_order: ['WooCommerce order', 'WooCommerce orders'],
  shop_order_refund: ['WooCommerce refund', 'WooCommerce refunds'],
  shop_order_placehold: ['WooCommerce order placeholder', 'WooCommerce order placeholders'],
  shop_coupon: ['WooCommerce coupon', 'WooCommerce coupons'],
  shop_webhook: ['WooCommerce webhook', 'WooCommerce webhooks'],
  product_variation: ['WooCommerce product variation', 'WooCommerce product variations'],
  'scheduled-action': ['scheduled task', 'scheduled tasks'],
  elementor_library: ['Elementor template', 'Elementor templates'],
  'elementor-hf': ['Elementor header or footer', 'Elementor headers and footers'],
  elementor_font: ['Elementor custom font', 'Elementor custom fonts'],
  elementor_icons: ['Elementor icon set', 'Elementor icon sets'],
  elementor_snippet: ['Elementor code snippet', 'Elementor code snippets'],
  jp_mem_plan: ['Jetpack membership plan', 'Jetpack membership plans'],
  feedback: ['Jetpack form response', 'Jetpack form responses']
};

/**
 * Kinds WordPress or a plugin keeps for its own workings, not content to rebuild by hand (#6125): the report lists them
 * after the content left out, and says so. Any other type starting `wp_` is WordPress's own too, a synced pattern aside.
 */
const SITE_DATA_KINDS: ReadonlySet<string> = new Set(
  [...INTERNAL_TYPES].filter((t) => !['post', 'page', 'attachment', 'revision', 'nav_menu_item'].includes(t))
);
const isSiteData = (kind: string) => SITE_DATA_KINDS.has(kind) || (kind.startsWith('wp_') && kind !== 'wp_block');
/** A synced pattern a post or page uses (#6160): its text, its title, and whether WordPress shows it (published, no password). */
interface Pattern {
  content: string;
  title: string;
  shown: boolean;
}
/** How deep patterns used inside patterns are brought, as no site nests them past a few. */
const PATTERN_DEPTH = 10;
/** The most patterns one post or page brings in place, and the most text they bring, so one using many many times never fills memory. */
const MAX_PATTERN_USES = 200;
const MAX_PATTERN_CHARS = 200_000;
/** Where a block that shows a synced pattern starts (`<!-- wp:block {"ref":99} /-->`), its attributes next. */
const PATTERN_START = /<!--\s+wp:(?:core\/)?block\s+(?=\{)/g;
/** The rest of the comment, to its end: its attributes, then the end of a block alone, as WordPress saves one. */
const PATTERN_REST = /^(\{[\s\S]*\})\s+\/$/;
const ITEM_ID = /^[1-9]\d{0,19}$/;

/**
 * `content` with each synced pattern it uses (#6160) in its place, as WordPress shows it: the pattern's own blocks, and
 * those it uses in turn in their place too, so its words come in as the page's own. One WordPress shows nothing of (not
 * published, or used inside itself) is left out as WordPress leaves it, and so is one `patterns` doesn't hold, or one past
 * the most a page brings; `notes` says which, so the page is never short of it unsaid, and says when a use gave a pattern
 * words of its own (overrides), which come in as the pattern's. One left out stays as an empty block, so the page never
 * reads as empty. `readFrom` is what the site was read from, which a pattern missing is said to be missing from. `used`
 * is told the IDs of those brought.
 */
export function withPatterns(
  content: string,
  patterns: ReadonlyMap<string, Pattern>,
  readFrom: WordPressSourceOptions['readFrom'],
  used?: Set<string>
): { content: string; notes: string[] } {
  if (!/<!--\s+wp:(?:core\/)?block\s/.test(content)) return { content, notes: [] };
  const missing = new Set<string>();
  const hidden = new Set<string>();
  const inside = new Set<string>();
  const deep = new Set<string>();
  const overridden = new Set<string>();
  let damaged = 0;
  let past = 0;
  let uses = 0;
  let chars = 0;
  // One left out stays as an empty block, without the attributes WordPress would have read no words from.
  const left = '<!-- wp:block /-->';
  const named = (id: string) => `“${htmlToPlain(patterns.get(id)!.title.slice(0, FIELD_CHARS)) || 'Untitled pattern'}”`;
  // A comment runs from its `<!--` to the first `-->` after it, as WordPress reads it: a block's start inside another's
  // comment (in its attributes) is none of its own. Each comment's text is read once, so the text reads in one pass.
  const expand = (text: string, seen: readonly string[]): string => {
    let out = '';
    let at = 0;
    // Where the last block's comment read ends.
    let after = 0;
    for (const m of text.matchAll(PATTERN_START)) {
      if (m.index < after) continue;
      const from = m.index + m[0].length;
      const end = text.indexOf('-->', from);
      if (end < 0) break;
      after = end + 3;
      const rest = PATTERN_REST.exec(text.slice(from, end));
      if (!rest) continue;
      out += text.slice(at, m.index) + shown(rest[1], seen);
      at = end + 3;
    }
    return out + text.slice(at);
  };
  const shown = (json: string, seen: readonly string[]): string => {
    let attrs: unknown;
    try {
      attrs = JSON.parse(json);
    } catch {
      attrs = null;
    }
    const ref = attrs && typeof attrs === 'object' ? (attrs as { ref?: unknown }).ref : undefined;
    const id = typeof ref === 'number' || typeof ref === 'string' ? String(ref).trim() : '';
    if (!ITEM_ID.test(id)) {
      damaged++;
      return left;
    }
    const pattern = patterns.get(id);
    if (!pattern) {
      missing.add(id);
      return left;
    }
    if (!pattern.shown) {
      hidden.add(id);
      return left;
    }
    // WordPress shows nothing of a pattern used inside itself.
    if (seen.includes(id)) {
      inside.add(id);
      return left;
    }
    if (seen.length >= PATTERN_DEPTH) {
      deep.add(id);
      return left;
    }
    if (uses >= MAX_PATTERN_USES || chars + pattern.content.length > MAX_PATTERN_CHARS) {
      past++;
      return left;
    }
    uses++;
    chars += pattern.content.length;
    // The words this use gave the pattern's blocks (`content` in WordPress, `overrides` in an earlier Gutenberg).
    const a = attrs as { content?: unknown; overrides?: unknown };
    const over = a.content ?? a.overrides;
    if (over && typeof over === 'object' && Object.keys(over).length) overridden.add(id);
    used?.add(id);
    return `\n${expand(pattern.content, [...seen, id])}\n`;
  };
  const out = expand(content, []);
  const notes: string[] = [];
  // At most ten named, so a page using thousands never makes a note of them all.
  const list = (ids: ReadonlySet<string>) =>
    `${[...ids].slice(0, 10).map(named).join(', ')}${ids.size > 10 ? ` and ${ids.size - 10} more` : ''}`;
  const one = (n: number, a: string, b: string) => (n === 1 ? a : b);
  if (missing.size) {
    const n = missing.size;
    notes.push(
      `${one(n, 'A synced pattern', `${n} synced patterns`)} it uses (ID ${[...missing].slice(0, 10).join(', ')}${n > 10 ? ` and ${n - 10} more` : ''}) ${one(n, 'was', 'were')} left out where ${one(n, 'it was', 'they were')} shown: ${
        readFrom === 'dump'
          ? 'the database does not hold'
          : readFrom === 'backup'
            ? 'the backup’s database does not hold'
            : 'the export does not include'
      } ${one(n, 'it', 'them')}.${readFrom === 'export' ? ' Export All content to bring synced patterns along.' : ''}`
    );
  }
  if (hidden.size)
    notes.push(
      `The synced ${one(hidden.size, 'pattern', 'patterns')} ${list(hidden)} it uses ${one(hidden.size, 'was', 'were')} left out: WordPress shows only a published pattern without a password.`
    );
  if (inside.size)
    notes.push(
      `The synced ${one(inside.size, 'pattern', 'patterns')} ${list(inside)} ${one(inside.size, 'was', 'were')} left out where used inside ${one(inside.size, 'itself', 'themselves')}, as WordPress leaves ${one(inside.size, 'it', 'them')} out.`
    );
  if (deep.size)
    notes.push(
      `The synced ${one(deep.size, 'pattern', 'patterns')} ${list(deep)} ${one(deep.size, 'was', 'were')} left out where used more than ${PATTERN_DEPTH} patterns deep.`
    );
  if (past)
    notes.push(
      `${one(past, 'A use', `${past} uses`)} of synced patterns past the most a page or post brings (${MAX_PATTERN_USES}, or ${MAX_PATTERN_CHARS.toLocaleString('en-US')} characters of them) ${one(past, 'was', 'were')} left out.`
    );
  if (overridden.size)
    notes.push(
      `The words it gave the synced ${one(overridden.size, 'pattern', 'patterns')} ${list(overridden)} were left out: ${one(overridden.size, 'the pattern’s', 'the patterns’')} own words came in. Check them before publishing.`
    );
  if (damaged)
    notes.push(
      `${one(damaged, 'A synced pattern', `${damaged} synced patterns`)} it uses ${one(damaged, 'was', 'were')} left out: the block that shows ${one(damaged, 'it', 'them')} is damaged.`
    );
  return { content: out, notes };
}

/** ACF's own records of the fields (#6125): the values posts hold in them are read with each post all the same. */
const ACF_DEFINITIONS: ReadonlySet<string> = new Set(['acf-field', 'acf-field-group']);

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
   * The page an export's author named, in the review, as the one that listed the site's latest posts (#6127): an export
   * doesn't say, as a database does (`page_for_posts`). Taken only from an export read with its pages, and only for a
   * page it offers (ParsedSource.postsPageOffer).
   */
  chosenPostsPage?: string;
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
  {
    label,
    pictures: lookup,
    pages,
    emit,
    known,
    withPages = false,
    postTypes,
    chosenPostsPage,
    consume = false,
    progress,
    readFrom
  }: WordPressSourceOptions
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
  // The site's own taxonomies, a `language` among them only when the site registered it itself (#6153).
  const ownKeys = new Set((site.taxonomies ?? []).map((t) => t.key));
  const ownLanguage = ownKeys.has('language');
  // Those the site kept private (#6209), whose terms the posts are not filed under here, so none of them gets a public
  // archive the old site never served; the names of each one's terms the posts were filed under, for the review.
  const privateKeys = new Set((site.taxonomies ?? []).flatMap((t) => (t.public === false ? [t.key] : [])));
  const leftPrivate = new Map<string, Set<string>>();
  const nested = termPaths(site.terms, 'category');
  // Each category's parents (#6285), but one whose name another category of the site has too, as the plan matches
  // names: two categories of one name are one here, and a parent's would take in the other's posts.
  const nameKey = (t: WordPressTerm) => termNameKey(htmlToPlain(t.name.slice(0, FIELD_CHARS)).trim().normalize('NFC').slice(0, 80));
  const categoryNames = new Map<string, number>();
  for (const t of site.terms) if (t.taxonomy === 'category') categoryNames.set(nameKey(t), (categoryNames.get(nameKey(t)) ?? 0) + 1);
  const categoryParents = new Map(
    [...termAncestors(site.terms, 'category')].map(([slug, up]) => [slug, up.filter((t) => categoryNames.get(nameKey(t)) === 1)])
  );
  const parentOf = termFacts(site);
  const listedSlugs = new Set(categorySlugs.values());
  // The language Polylang files each post and page under, and the versions of it in other languages (#6173).
  const polylang = polylangItems(site.terms);
  const language = site.language.slice(0, 40);
  // The site's own settings (#3705): a source that keeps its options (a database) knows them all, an export only the
  // tagline and language its channel gives (#5966), offered with the whole site and never for one collection.
  const options = site.options;
  const option = (name: string) => options?.get(name)?.trim() ?? '';
  // The screen sizes the site's Elementor kit shows (#6166), read before any item is let go of.
  const elementorSizes = site.elementorDevices ?? siteElementorDevices(site);
  const tagline = decodeEntities((options ? option('blogdescription') : (site.description ?? '')).slice(0, FIELD_CHARS), true)
    .replace(/\s+/g, ' ')
    .trim();
  // WordPress shows a page there only when one is named; otherwise its latest posts.
  const frontId = option('page_on_front');
  const front: SourceSettings['front'] = option('show_on_front') === 'page' && /^[1-9]\d{0,19}$/.test(frontId) ? 'page' : 'posts';
  // The page that listed its latest posts (`page_for_posts`) while its front page was set to a page (#4102), even with
  // none chosen for it: those posts are the collection's here, so the page, which WordPress shows empty of its own
  // text, is never imported as one.
  const postsId = option('page_for_posts');
  // One an earlier import brought as a page (from an export, which doesn't name it) stays that page, updated as one.
  const importedAsPage = (id: string) => !!siteKey && Object.hasOwn(pages, importedPageId(siteKey, id));
  // An export names none (#6127): the author may name one of the pages it offers in the review, and nothing else is
  // ever taken for it, however empty a page is.
  const offersPostsPage = readFrom === 'export' && !options && withPages;
  // The pages of a WooCommerce shop the database names (#6177), by their post IDs.
  const storeIds = new Map<string, StorePage>();
  for (const [name, page] of STORE_PAGE_OPTIONS) {
    const id = option(name).replace(/^\+?0*(?=\d)/, '');
    if (/^[1-9]\d{0,19}$/.test(id) && !storeIds.has(id)) storeIds.set(id, page);
  }
  const postsPageId =
    option('show_on_front') === 'page' &&
    /^[1-9]\d{0,19}$/.test(postsId) &&
    postsId !== (front === 'page' ? frontId : '') &&
    !importedAsPage(postsId)
      ? postsId
      : offersPostsPage && chosenPostsPage && /^[1-9]\d{0,19}$/.test(chosenPostsPage) && !importedAsPage(chosenPostsPage)
        ? chosenPostsPage
        : '';
  /** That page, published, which the collection's index takes the place of, with its title for the report. */
  let postsPage: ParsedSource['postsPage'];
  let postsPageTitle: string | undefined;
  const postsPageWords: string[] = [];
  /** The pages an export offers the author to name as its posts page (#6127). */
  const postsPageOffer: NonNullable<ParsedSource['postsPageOffer']>['pages'] = [];
  /** What the site says of `item` that its SEO plugin's placeholders can stand for. */
  const seoItem = (item: WordPressItem, title: string): SeoItem => ({
    title,
    site: siteName,
    tagline,
    excerpt: excerptOf(item),
    protected: item.password,
    // Every category the item is in, as the plugins name them: Uncategorized, and two of one name, included.
    categories: terms(item, 'category', parentOf, true),
    tags: terms(item, 'post_tag', parentOf),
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
  /** The site's block menus (#6220), in its order: those published are read with its classic ones. */
  const navigation: WordPressItem[] = [];
  // The types an import can bring as posts, with how many of each are there to bring (none in the trash), in the
  // site's order: `post` first. The author chooses among them in the review (#2132).
  const available = new Map<string, number>();
  // The export's ACF fields (#3879), which say what the posts' custom fields hold: by post ID first, since a field
  // inside another (a repeater's) has that one as its parent.
  const acfIds = new Set<string>();
  const acf = new Map<string, AcfField>();
  /** Whether a post read has a value in one of those fields, which the review then offers to bring (#6125). */
  let acfValues = false;
  // Whether an import that brings pages has any to bring: one without has nothing but its custom type to import (#6143).
  let pagesToBring = false;
  // Whether the site sold anything (#6177): a published WooCommerce product, which an export's shop page is guessed by.
  let publishedProducts = false;
  // The Events Calendar's venues (#6155), by ID, which an event names whether or not their own type is chosen.
  const venues = new Map<string, string>();
  // WP Recipe Maker's recipes (#6224), by ID: what each serves and how long it takes, which its post's copy of it leaves
  // out, whether or not their own type is chosen.
  const recipes = new Map<string, RecipeFact[]>();
  // The base each custom type's items are addressed under when the site gave no evidence of it (#6154): the author confirms it.
  const unsure = new Map<string, { base: string; confirmed: boolean }>();
  /**
   * Whether an export carries All in One SEO's settings for a post or page read (#6156): it leaves out the plugin's own
   * table, which alone holds whether search engines may list each one and its canonical address, set for an item or not.
   */
  let aioseoInExport = false;
  const noteAioseo = (meta: PostMeta) => {
    if (readFrom === 'export' && AIOSEO_META.some((k) => meta.has(k))) aioseoInExport = true;
  };
  // The site's synced patterns (#6160), by ID: each comes in where a post or page uses it, never as a page of its own.
  const patterns = new Map<string, Pattern>();
  /** Each post or page read with the patterns it uses in place: what that left out, and the patterns it brought. */
  const patternNotes = new WeakMap<WordPressItem, string[]>();
  const patternUses = new WeakMap<WordPressItem, Set<string>>();
  const withItsPatterns = (item: WordPressItem): WordPressItem => {
    const used = new Set<string>();
    const read = withPatterns(item.content, patterns, readFrom, used);
    if (read.content === item.content && !read.notes.length) return item;
    const copy = { ...item, content: read.content };
    if (read.notes.length) patternNotes.set(copy, read.notes);
    if (used.size) patternUses.set(copy, used);
    return copy;
  };
  // The type of each post and page not in the trash by its ID (#6146), which a custom field may name one by.
  const typeById = new Map<string, string>();
  for (const item of site.items) {
    const { type } = item;
    if (type === 'wp_block' && ITEM_ID.test(item.id))
      patterns.set(item.id, { content: item.content, title: item.title, shown: item.status === 'publish' && !item.password });
    if (type === 'acf-field' && item.id) acfIds.add(item.id);
    if (item.id && (type === 'page' || type === 'post' || isCustomPostType(type)) && statusDraft(item.status, item.password))
      typeById.set(item.id, type);
    const venue = item.id && statusDraft(item.status, item.password) ? venueName(type, item.title) : '';
    if (venue) venues.set(item.id, venue);
    const recipe = item.id && statusDraft(item.status, item.password) ? recipeFacts(type, item.meta) : null;
    if (recipe) recipes.set(item.id, recipe);
    if (type === 'page' && !pagesToBring) {
      const status = statusDraft(item.status, item.password);
      // The page that listed the posts is the collection's index here, never a page of its own (see postsPageId).
      pagesToBring = !!status && !(postsPageId && item.id === postsPageId && status.live);
    }
    if (type !== 'post' && !isCustomPostType(type)) continue;
    const status = statusDraft(item.status, item.password);
    const live = status ? 1 : 0;
    available.set(type, (available.get(type) ?? 0) + live);
    if (item.guessed && !unsure.has(type)) unsure.set(type, { base: item.guessed.base, confirmed: !!item.guessed.confirmed });
    if (type === 'product' && status?.live) publishedProducts = true;
  }
  // Only a type with something to bring is the one there is to choose: another all in the trash is no choice.
  const customs = [...available].filter(([t, count]) => t !== 'post' && count > 0).map(([t]) => t);
  const chosen = new Set(
    postTypes
      ? postTypes.filter((t) => available.has(t))
      : available.get('post')
        ? ['post']
        : customs.length === 1 && !(withPages && pagesToBring)
          ? customs
          : []
  );
  const typeList = [...available]
    .sort(([a], [b]) => Number(b === 'post') - Number(a === 'post'))
    .map(([type, count]) => ({ type, count, chosen: chosen.has(type), ...(unsure.has(type) ? { address: unsure.get(type)! } : {}) }));
  // Sorting out every item (an attachment's caption is read here) is a step of its own before the posts are (#3691).
  /**
   * The old site's own addresses of every item of the export, whether it is imported or not (a page left out, the old
   * posts page, an attachment's page): a numbered page of a split post never takes one (#6222).
   */
  const owned = new Set<string>();
  for (const [n, item] of site.items.entries()) {
    progress?.({ phase: 'index', done: n, total: site.items.length });
    const { type } = item;
    // A block theme's menu (#6220): one published is read as a menu, and named among what is left out until it is.
    if (type === 'wp_navigation') navigation.push(item);
    const ownPath = type === 'nav_menu_item' ? undefined : oldPathOf(item.link, siteOrigin);
    if (ownPath) owned.add(addressKey(ownPath));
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
    // A pattern is named as left out only once every post and page is read, and none brought uses it.
    else if (type === 'wp_block' && ITEM_ID.test(item.id)) continue;
    // A type not chosen is named with the items choosing it would bring: one in the trash never comes.
    else if (available.has(type) && !statusDraft(item.status, item.password)) continue;
    else {
      // An item with no type is kept apart from any type a site names: none can be empty.
      const kind = type;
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
  /** The posts the old site had at each address, in the export's order, until the one that keeps it is settled. */
  const claimed = new Map<string, Accepted[]>();
  /** Each post whose old address another keeps (#6223), by key, with that one's key. */
  const addressKeptBy = new Map<string, string>();
  /** What each post that shares its old address is told of it. */
  const sharedNotes = new Map<string, string[]>();
  /** The addresses whose keeper was picked with nothing in the export to say which (#6223): a link there is named. */
  const sharedPaths = new Map<string, { title: string; count: number }>();
  /** A post's own old address spelled apart from the one that keeps that address in lowercase, as written. */
  const spelled = new Map<string, LinkTarget>();
  /**
   * The numbered pages of the posts whose Page Breaks split them (`/long-table/2/`, #6222), each one's post and number:
   * a post brings its pages together, so a link or a bookmark to one goes to it. By addressKey, as the plan compares
   * addresses. An address any item of the export has as its own (owned) is never one.
   */
  const byPart = new Map<string, { key: string; part: number; path: string; postId?: string }>();
  /** Each post's numbered pages, as addresses, in order. */
  const partsOf = new Map<string, string[]>();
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
  /** Whether an export's page is its front page, which is at the site's own address: a database names it instead (#3705). */
  const exportFront = (item: WordPressItem): boolean => {
    const { url } = ownUrl(item);
    return !!oldPathOf(item.link, siteOrigin) && !!url && !url.search && sitePath(url.pathname) === sitePath(`${home}/`);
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
    const status = listedStatus(item);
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
    // Its synced patterns in place only now, so none past the limits is ever read (#6160).
    const post = { item: withItsPatterns(item), key, status };
    accepted.push(post);
    const { url } = ownUrl(item);
    if (id) byId.set(id, { kind: 'post', key });
    if (url && !url.search) {
      const path = sitePath(url.pathname).toLowerCase();
      const claims = claimed.get(path);
      if (claims) claims.push(post);
      else claimed.set(path, [post]);
    }
    const own = oldPathOf(item.link, siteOrigin);
    const parts = own ? pageBreakParts(item.content) : 1;
    if (own && parts > 1) {
      const at: string[] = [];
      for (let n = 2; n <= parts; n++) {
        const part = `${own}${n}/`;
        if (byPart.has(addressKey(part)) || owned.has(addressKey(part))) continue;
        byPart.set(addressKey(part), { key, part: n, path: part, ...(id ? { postId: id } : {}) });
        at.push(part);
      }
      if (at.length) partsOf.set(key, at);
    }
  }
  // Which post keeps an address the old site gave several (#6223) is settled once, whatever their order in the export:
  // links to the address go to it, and so does the address itself, which the others are read without.
  for (const [path, claims] of claimed) {
    // One whose own address is on this site, before one at the same path on another host, which a link here never meant.
    const here = claims.filter((c) => oldPathOf(c.item.link, siteOrigin) !== undefined);
    const { keeper, belongs } = addressKeeper(here.length ? here : claims);
    byPath.set(path, { kind: 'post', key: keeper.key });
    const kept = postTitle(keeper.item);
    const own = oldPathOf(keeper.item.link, siteOrigin);
    const at = own ?? path;
    // Only its very address, spelled the same, is the keeper's: another spelling (`/Rye/`) stays its item's own, and
    // links spelled so go there; one on another host is no address of this site's at all.
    const others = claims.filter((c) => c !== keeper && !!own && oldPathOf(c.item.link, siteOrigin) === own);
    for (const c of claims) {
      const theirs = oldPathOf(c.item.link, siteOrigin);
      if (c !== keeper && theirs && theirs !== own) spelled.set(theirs, { kind: 'post', key: c.key });
    }
    if (!others.length) continue;
    if (!belongs) sharedPaths.set(path, { title: kept, count: others.length + 1 });
    for (const c of others) {
      addressKeptBy.set(c.key, keeper.key);
      sharedNotes.set(c.key, [
        belongs
          ? `Its old address (${at}) is left to “${kept}”, the post it belongs to, and links to the address go there.`
          : `Its old address (${at}) is left to “${kept}”, which the old site had there too, and links to the address go there.`
      ]);
    }
    if (!belongs) {
      const names = others.map((c) => `“${postTitle(c.item)}”`);
      const had = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
      sharedNotes.set(keeper.key, [
        `The old site had ${had} at its old address (${at}) too: the address is left to this post, and links to it come here. Check it is the one they should reach.`
      ]);
    }
  }
  // Then the pages, which never take a post's ID or address: one the export gives a post and a page alike is the post's.
  const acceptedPages: Accepted[] = [];
  const unpublishedPages: string[] = [];
  for (const item of pageItems) {
    const status = statusDraft(item.status, item.password);
    // An export's published pages, but its front page, one an earlier import brought as a page, which stays that page,
    // and one whose ID a post has, which a link by that ID goes to.
    const offerable =
      offersPostsPage &&
      !!status?.live &&
      /^[1-9]\d{0,19}$/.test(item.id) &&
      !exportFront(item) &&
      !importedAsPage(item.id) &&
      byId.get(item.id)?.kind !== 'post';
    // Only a published one: a draft keeps its own text, and one in the trash is told of as any other page there is. The
    // one an export's author named is one it offers: never its front page, which goes on Home.
    const named = !!postsPageId && item.id === postsPageId && !!status?.live && (!!options || offerable);
    // The one named is offered whatever the most the list offers, so it can be named again or let go of.
    if (offerable && !postsPageOffer.some((p) => p.id === item.id) && (named || postsPageOffer.length < MAX_IMPORT_PAGES)) {
      const oldPath = oldPathOf(item.link, siteOrigin);
      postsPageOffer.push({
        id: item.id,
        title: htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled page',
        ...(oldPath ? { oldPath } : {})
      });
    }
    if (named) {
      // Two items with its ID: neither comes in as a page. An export's author named the first; a database, as before, the last.
      if (!postsPage || options) {
        const oldPath = oldPathOf(item.link, siteOrigin);
        postsPageTitle = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled page';
        postsPage = {
          id: postsPageId,
          ...(oldPath ? { oldPath } : {}),
          // Its readers' comments are left behind with it, though no page here is its own (#6284).
          ...(item.comments ? { thread: { title: postsPageTitle, comments: item.comments } } : {})
        };
        // The index has no sharing words of its own, so the ones the old page had are told, to be written again (#6162).
        const { seo, notes } = wordpressSeo(item.meta, seoItem(item, postsPageTitle), item.link, siteOrigin, site.seoPlugin);
        noteAioseo(item.meta);
        postsPageWords.push(...notes.filter((n) => /sharing|for X/.test(n)));
        if (seo?.socialTitle) postsPageWords.push(`Its sharing title read: “${seo.socialTitle}”`);
        if (seo?.socialDescription) postsPageWords.push(`Its sharing description read: “${seo.socialDescription}”`);
      }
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
    acceptedPages.push({ item: withItsPatterns(item), key, status });
    const { url } = ownUrl(item);
    const target: LinkTarget = { kind: 'page', key };
    if (id && !byId.has(id)) byId.set(id, target);
    // The front page's address is the site's own: a link there goes to the project's Home, never to the imported page.
    const path = url && !url.search ? sitePath(url.pathname) : null;
    if (path && path !== sitePath(`${home}/`) && !byPath.has(path.toLowerCase())) byPath.set(path.toLowerCase(), target);
  }
  pageItems.length = 0;
  // A pattern no post or page brought uses is named as left out: one only a page past the limits, or the posts page, uses too.
  const usedPatterns = new Set([...accepted, ...acceptedPages].flatMap(({ item }) => [...(patternUses.get(item) ?? [])]));
  for (const [id, pattern] of patterns) {
    if (usedPatterns.has(id)) continue;
    const titles = skipped.get('wp_block') ?? [];
    titles.push(pattern.title.trim());
    skipped.set('wp_block', titles);
  }
  // The project's pages by address, which a link to one goes to before a numbered page of a post.
  const pageRoutes = new Set(Object.values(pages).map((p) => addressKey(p.route)));
  /**
   * The post whose numbered page is at `path` (an old site's path, as sitePath writes it) and which page of it that is,
   * unless something else has that address: a post or page of the import, a post the limits leave out that the
   * project has, a post an earlier import brought, or a page of the project.
   */
  const partAt = (path: string): { key: string; part: number } | undefined => {
    const part = byPart.get(addressKey(path));
    if (!part || byPath.has(path.toLowerCase()) || leftHere.has(path.toLowerCase())) return undefined;
    // Read as the post spells it and as the link does, either of which a site published in `/News` may not match.
    const routes = [websitePath(part.path), websitePath(path)].filter((r): r is string => r !== null);
    if (routes.some((r) => pageRoutes.has(addressKey(r)))) return undefined;
    // The post itself, imported before, keeps it: any other post an earlier import brought has it as its own.
    const earlier = routes.map((r) => earlierPath(addressKey(r))).find(Boolean);
    const itself = part.postId && earlierIds && Object.hasOwn(earlierIds, part.postId) ? earlierIds[part.postId] : undefined;
    return earlier && earlier !== itself ? undefined : part;
  };
  /** A post's numbered pages, its old addresses to keep working (the plan says which can't). */
  const ownParts = (key: string): { oldAddresses?: string[] } => {
    const at = (partsOf.get(key) ?? []).filter((a) => !byPath.has(a.toLowerCase()) && !leftHere.has(a.toLowerCase()));
    return at.length ? { oldAddresses: at } : {};
  };
  const partNote = (part: number) => `goes to its post, which shows all its pages as one now: it opens at the top, not at page ${part}.`;

  // The menus, while the site's items are still here for the titles of what they link to.
  const why = (item: Pick<WordPressItem, 'type' | 'status' | 'password' | 'id'>): string => {
    if (!statusDraft(item.status, item.password)) return 'what it links to is in the trash or was never published';
    if (item.id && leftIds.has(item.id)) return 'what it links to is past the most an import brings';
    if (item.type === 'page') return withPages ? 'the page it links to is not imported' : PAGES_LEFT_OUT;
    if (item.type === 'post') return 'posts are not chosen for this import';
    if (available.has(item.type)) return `its type (“${item.type}”) is not chosen for this import`;
    return 'it links to a kind of item the import doesn’t bring';
  };
  const menuRead = wordpressMenus(
    site,
    menuItems,
    {
      imported: (id) => byId.get(id),
      // A custom link to the old address of the page an export's author named goes to the index too (#6127).
      ...(postsPage ? { postsPage: postsPage.id, ...(!options && postsPage.oldPath ? { postsPath: postsPage.oldPath } : {}) } : {}),
      atPath: (path) => {
        const part = byPath.has(path) ? undefined : partAt(path);
        return part ? { kind: 'post', key: part.key } : byPath.get(path);
      },
      why,
      home: site.home,
      exported: readFrom === 'export'
    },
    navigation.filter((n) => n.status === 'publish')
  );
  menuItems.length = 0;
  if (menuRead.left)
    skipped.set(
      'nav_menu_item',
      Array.from({ length: menuRead.left }, () => '')
    );
  // A block menu read is no longer left out; one that holds only blocks WordPress fills is named apart, as what to
  // rebuild; any other stays WordPress's own data, in its place among what is left out.
  const navLeft = navigation.filter((n) => !menuRead.blocks.has(n)).map((n) => n.title.trim());
  if (navLeft.length) skipped.set('wp_navigation', navLeft);
  else skipped.delete('wp_navigation');
  const rebuild = navigation.flatMap((n) => {
    const got = menuRead.blocks.get(n);
    return got && 'rebuild' in got ? [{ title: htmlToPlain(n.title.slice(0, FIELD_CHARS)).trim(), blocks: got.rebuild }] : [];
  });
  navigation.length = 0;

  /** Whether the site has a published sticky post, which a Query Loop put first (#6159). */
  const stickyPosts = site.items.some((x) => x.type === 'post' && x.sticky && x.status === 'publish');

  // From here, consumed, each post is let go of once it is read: the site keeps none of its items.
  if (consume) site.items.length = 0;
  items.length = 0;
  const posts: SourcePost[] = [];
  // The site's own taxonomies the posts are filed under (#6153), however many batches have gone.
  const filedUnder = new Set<string>();
  const add = (post: SourcePost) => {
    for (const key of Object.keys(post.customTerms ?? {})) filedUnder.add(key);
    posts.push(post);
    if (emit && posts.length >= POSTS_PER_BATCH) emit(posts.splice(0, posts.length));
  };
  const byIdOf = (href: string) => {
    if (!href.startsWith('?')) return false;
    const query = new URLSearchParams(href.slice(1).split('#')[0]);
    return !!(query.get('p') ?? query.get('page_id'))?.trim();
  };
  /**
   * The site's posts as a page's lists of them show them (#6159): given when the import brings ordinary posts, and only
   * them, into the blog with its pages, so a page's Posts sections list what WordPress listed. A category or tag is
   * named as the posts it files are; Uncategorized, which they are never filed under, and a name a section would read
   * as several, are none.
   */
  const blogPosts: SectionReader<unknown>['posts'] =
    withPages && chosen.size === 1 && chosen.has('post')
      ? {
          term: (taxonomy, id) => {
            const t = site.terms.find((x) => x.taxonomy === taxonomy && x.id === id);
            // Cut as the plan cuts the names the posts are filed under (see planPostImport).
            const name = t ? htmlToPlain(t.name.slice(0, FIELD_CHARS)) : '';
            const label = importedTermLabel(name);
            if (!t || !label || label.includes(',') || (taxonomy === 'category' && decodeSlug(t.slug) === 'uncategorized')) return null;
            // A term another of the site has the name of is called as the plan first calls it (#6282).
            const slug = decodeSlug(t.slug);
            return slug && parentOf.namesake(taxonomy, name, slug) ? namesakeLabels(name, parentOf.parent(taxonomy, slug), slug)[0] : label;
          }
        }
      : undefined;

  /**
   * How a link to `href` in an item whose address is `base` is kept: to a post or page of the import, an entry or page
   * the project has, a file of the site's uploads, or else its address as it is. What it can't carry is named in
   * `notes`; `lost` says what becomes of one whose address can't be kept at all. A link a custom field holds
   * (`field`, #6136) has no text for a section of its page to wait for.
   */
  const siteLink =
    (base: string, links: LinkNotes, field: boolean, lost: (href: string, picture: boolean) => null, unplaced = false) =>
    (href: string, newTab: boolean, rel: string[] = [], picture = false): LinkValue | null => {
      const t = href.trim();
      if (t.startsWith('#') && t.length > 1) return linkFromTarget(t, pages, newTab) ?? lost(t, picture);
      // One whose own address is not known (#6154) can't place a link written from it (`../kiln-night/`, `?print=1`),
      // unless it names an item by its ID (`?p=12`), which WordPress reads the same at its home wherever it is written.
      const idQuery = unplaced && byIdOf(t);
      if (unplaced && t && !/^(?:[a-z][a-z\d+.-]*:|[/#])/i.test(t) && !idQuery) return lost(t, picture);
      if (!t || /^(mailto|tel):/i.test(t) || t.startsWith('#')) return linkFromTarget(t, pages, newTab);
      let url: URL;
      try {
        url = new URL(t, idQuery ? new URL(`${home}/`, base).href : base);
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
        // The link keeps what its address says to the browser (#6192): its query, and a fragment such as `#page=2` that
        // a PDF viewer opens at. Whether it opens the file or downloads it is the anchor's `download` to say.
        const parts = documentAddressParts(url.search, url.hash);
        const tab = newTab ? { newTab: true } : {};
        if (url.protocol === 'relative:') return { type: 'document', target: media.fileKey(url.pathname), ...parts, ...tab };
        // Its own address with only the scheme changed, as the file is fetched and as a link to the old site keeps it: its
        // query and fragment are each link's own, never which file it is. A user name or password in it is never shown
        // in the review or kept in a link.
        const own = new URL(url.href);
        if (uploadsHere) own.protocol = 'https:';
        own.username = '';
        own.password = '';
        own.search = '';
        own.hash = '';
        return { type: 'document', target: media.fileKey(own.href, own.href), ...parts, ...tab };
      }
      // What the post said about another site (a sponsored link) stays with it; a link to this site says nothing.
      if (!onSite) return /^https?:$/.test(url.protocol) ? linkFromTarget(url.href, pages, newTab, rel) : null;
      // A post or page by its ID when the link names one: never the one at the path it happens to be read from.
      // An empty `p` names nothing: a `page_id` beside it does.
      const selector = url.searchParams.get('p')?.trim() || !url.searchParams.has('page_id') ? 'p' : 'page_id';
      const p = url.searchParams.get(selector);
      // An address WordPress read by its query (`/?p=88`, `/?cat=8`) named something other than what is at its path.
      const selected = WORDPRESS_SELECTORS.some((k) => !!url.searchParams.get(k)?.trim());
      const atPath = p !== null || selected ? undefined : sitePath(url.pathname).toLowerCase();
      const exact = atPath === undefined ? undefined : spelled.get(sitePath(url.pathname));
      const found = p !== null ? byId.get(p) : atPath === undefined ? undefined : (exact ?? byPath.get(atPath));
      // An address the old site gave several posts, the export saying nothing of which keeps it, is named (#6223).
      const shares = atPath === undefined || exact ? undefined : sharedPaths.get(atPath);
      if (shares)
        links.add(
          t,
          `goes to “${shares.title}”, one of ${shares.count} imported posts the old site had at that address: check it is the one meant.`
        );
      const section = url.hash.length > 1 ? url.hash : '';
      // The IDs have done their work once the post is found; the rest of the query goes on to its new address.
      const query =
        p === null
          ? url.search
          : `?${url.search
              .slice(1)
              .split('&')
              .filter((pair) => !['p', 'page_id'].some((k) => new URLSearchParams(`&${pair}`).has(k)))
              .join('&')}`;
      const rest = query.length > 1 ? query : '';
      // Its section waits for the page's to be known (#5967), a link field's having no text to wait for.
      if (found?.kind === 'page') return importedPageLink(found.key, t, rest, section, newTab, links, !field);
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
            : earlierPath(addressKey(route));
      if (earlier) {
        // A numbered page of a post an earlier import brought, which that post's address is the start of (#6222).
        const numbered = p === null ? /^(.*\/)(\d+)\/$/.exec(route!) : null;
        if (numbered && Number(numbered[2]) > 1 && earlierPath(addressKey(numbered[1])) === earlier)
          links.add(t, partNote(Number(numbered[2])));
        return entryLink(earlier, t, query, section, newTab, links);
      }
      // A page an earlier import of this site brought, still in the project, by its ID: wherever it is now.
      const earlierPage = p !== null && siteKey && inSite(url) && atHome(url) ? importedPageId(siteKey, p) : undefined;
      if (earlierPage && Object.hasOwn(pages, earlierPage))
        return pageLink(pages[earlierPage].route, t, rest, section, pages, newTab, links);
      // A page of the project at the same address, its section kept; never for an address WordPress read by its query.
      const page = selected || route === null ? null : pageLink(route, t, url.search, section, pages, newTab, links);
      if (page) return page;
      // A numbered page of a post its Page Breaks split (#6222), when nothing has that address as its own: the post.
      const part = p === null && !selected ? partAt(sitePath(url.pathname)) : undefined;
      if (part) {
        links.add(t, partNote(part.part));
        return postLink(part.key, t, query, section, newTab, links);
      }
      // Somewhere else on the old site: kept at its full address, which the review lists with the others the posts keep
      // (see planPostImport), since the new site may replace the old one there.
      if (url.protocol === 'relative:') return url.search || section ? lost(t, picture) : null;
      return linkFromTarget(url.href, pages, newTab, rel);
    };
  /**
   * A post's custom fields (#3879), each web address on the old site among them read as a link in its text is (#6136):
   * to the post or page it goes to there, wherever that is now, with what the link can't carry named. A file of the
   * site's uploads, or anywhere else on the old site, keeps its address, which the review lists with the others kept.
   */
  const withFieldLinks = (fields: SourceFields | undefined): SourceFields | undefined => {
    if (!fields) return fields;
    const origin = siteOrigin;
    /** Value `f` with where its address goes, when it is one on the old site. */
    const linked = <T extends SourceFieldValue>(f: T, numeric: boolean): T => {
      // A plain number naming a post or page by its ID (#6146): where a link to it by its ID goes, and its type there.
      if (numeric && POST_ID.test(f.value)) {
        const ref = siteLink(origin ? `${origin}/` : 'relative://site/', linkNotes(), true, () => null)(`${home}/?p=${f.value}`, false);
        const type = typeById.get(f.value);
        return {
          ...f,
          ...(ref && (ref.type === 'entry' || ref.type === 'page') ? { ref } : {}),
          ...(type ? { refType: type } : {})
        };
      }
      if (!origin) return f;
      let url: URL;
      try {
        url = new URL(f.value);
      } catch {
        return f;
      }
      if (!/^https?:\/\/\S+$/i.test(f.value) || url.origin !== origin || isUploadsFile(url)) return f;
      const notes = linkNotes();
      const link = siteLink(`${origin}/`, notes, true, () => null)(f.value, false);
      return link && link.type !== 'url' ? { ...f, link, ...(notes.list().length ? { linkNotes: notes.list() } : {}) } : f;
    };
    const out: SourceFields = {};
    // Each of a key's values (#6204), as its first; only a number may name a post by its ID (#6146).
    for (const [key, f] of Object.entries(fields)) {
      const read = <T extends SourceFieldValue>(v: T): T => linked(v, !f.acf || ACF_TYPES[f.acf] === 'number');
      out[key] = { ...read(f), ...(f.more ? { more: f.more.map(read) } : {}) };
    }
    return out;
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
    | {
        body: RichText;
        widgets?: SourceWidget[];
        builder?: string;
        galleryHeadings?: SourcePage['galleryHeadings'];
        shortcodes: string[];
        notes: string[];
        /** Its layout hides on every screen size what its content's plain copy shows (#6166): its teaser is never read. */
        hides?: true;
        /** Why it is held back as a draft: its text and its layout differ, and the source can't say which shows (#6319). */
        draftReason?: string;
        /** Its layout left out what it hides on every screen size (#6166). */
        hidden?: true;
      }
    | { failed: string; hides?: true } => {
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
    const lost = (href: string, picture: boolean): null => {
      if (!picture) namedLost++;
      links.add(href, `${lostFrom(picture)}: its address could not be kept.`);
      return null;
    };
    const onSite = siteLink(base, links, false, lost, !ownLink && !!item.guessed);
    // An address from where it was (`../shipping/`), when where it was isn't known (#6180), could be anywhere.
    const fromHere = (href: string) => !/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/|\?|#|$)/.test(href.trim());
    const link: typeof onSite = (href, newTab, rel, picture) =>
      item.linkUnsure && fromHere(href) ? lost(href.trim(), picture === true) : onSite(href, newTab, rel, picture);
    // A Query Loop's message for no results is WordPress's to show while it finds none, never the page's words (#6159).
    const listMessages = withoutListMessages(item.content);
    // What each recipe it holds a copy of serves and how long it takes (#6224), written into the copy (withRecipeFacts).
    const recipe = withRecipeFacts(listMessages.text, recipes);
    const { content } = recipe;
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
      pictureLinks: true,
      base,
      autop: !blocks,
      shortcodes: true,
      gallery,
      wordpress: { footnotes },
      // A page's section headings keep their IDs, which its sections can take (#5967).
      ...(asPage ? { headingIds: true as const } : {})
    };
    const meta = (key: string) => itemMeta.get(key);
    let body: RichText;
    let widgets: SourceWidget[] = [];
    const galleryHeadings: NonNullable<SourcePage['galleryHeadings']> = [];
    // The synced patterns it uses that could not be brought where it shows them (#6160).
    const layoutNotes: string[] = [...(patternNotes.get(item) ?? [])];
    let hides = false;
    // The shortcodes its widgets lost, which the notes tell of as theirs or not at all, for the migration record (#5797).
    const widgetShortcodes = new Set<string>();
    // Its lists of the site's posts that came as Posts sections.
    let listed = 0;
    // A layout a page builder keeps apart from its text shows in the text's place only while the site runs the builder
    // (#6319), as its database says. Never once its text holds a layout of its own written since: Beaver Builder's, or,
    // when the source doesn't say what the site runs, the block editor's, which neither builder writes its copy in
    // (a layout holding some in a widget of HTML writes them into a copy that still says what the layout does).
    const ownLayout = /<!--\s*wp:fl-builder\/layout(?=[\s/]|-->)/i.test(content);
    const shown = (b: keyof NonNullable<WordPressSite['pageBuilders']>) =>
      !ownLayout && (site.pageBuilders ? site.pageBuilders[b] : !blocks);
    let hidden = false;
    // Built with Elementor (#2491): its layout, which its text is only a plain copy of, whatever Page Builder kept too.
    // One that can't be read leaves that copy, said to be all the import could read.
    const elementor = shown('elementor')
      ? elementorParts(meta('_elementor_edit_mode'), meta('_elementor_data'), elementorSizes, asPage)
      : null;
    let builder = Array.isArray(elementor) ? ELEMENTOR : 'Page Builder';
    // Its text is read in place of an Elementor layout only on a guess, the source not saying what the site runs: when
    // that layout hides something, the text may show it (#6166), so it is held back as a draft.
    const passed =
      elementor === null && !ownLayout && !site.pageBuilders
        ? elementorParts(meta('_elementor_edit_mode'), meta('_elementor_data'), elementorSizes, asPage)
        : null;
    // A layout cut at the most it reads may hide something further on.
    const passedHides =
      passed === 'hiding' ||
      (Array.isArray(passed) &&
        passed.some(
          (p) =>
            'widgets' in p && (!!p.hidden || (p.widgets.some((w) => w.kind === 'more') && elementorMayHide(meta('_elementor_data') ?? '')))
        ));
    // What it can't tell of that layout is said as for one it brings.
    if (Array.isArray(passed) && passed.some((p) => 'widgets' in p && p.notes?.includes(GLOBAL_CLASSES_NOTE)))
      layoutNotes.push(GLOBAL_CLASSES_NOTE);
    if (passedHides)
      layoutNotes.push(
        'Its text was brought, as its block-editor markup says the site shows it, but it also has an Elementor layout that hides some of its content, and the export doesn’t say whether the site still runs Elementor. Check none of what that layout hides shows in its text before publishing.'
      );
    /** Where its layout says what its text doesn't, when the source can't say which of them WordPress shows. */
    let differs: ReturnType<typeof layoutCopyDiffers> = null;
    try {
      const panels = meta('panels_data');
      const fromPanels = elementor === null ? pageBuilderLayout(content, shown('pageBuilder') ? panels : undefined) : null;
      const pageBuilder = fromPanels?.parts ?? null;
      const apart = Array.isArray(elementor) ? elementor : fromPanels?.apart ? fromPanels.parts : null;
      if (apart && !site.pageBuilders) differs = layoutCopyDiffers(apart, content);
      // A page's block-editor layouts (#3874): around a Page Builder layout in it, in the text Page Builder leaves.
      // Never on one with footnotes, which its text shows once, under the text that numbers them: read whole, as before.
      const blockEditor =
        asPage && blocks && elementor === null && !/<sup\b[^<>]*\bdata-fn\s*=|<!--\s*wp:footnotes\b/i.test(content)
          ? pageBuilder
            ? pageBuilder.flatMap((p) => ('html' in p ? (gutenbergParts(p.html) ?? [p]) : [p]))
            : gutenbergParts(content)
          : null;
      if (blockEditor && !pageBuilder) builder = BLOCK_EDITOR;
      // Its plain copy shows what a layout that can't be read hides (#6166): the item is never brought from it.
      if (elementor === 'hiding')
        return {
          failed:
            'its Elementor layout can’t be read, and it hides some of its content on some screen sizes, which the plain copy WordPress kept of it shows.',
          hides: true
        };
      let parts: SoPart[] | null = elementor === 'damaged' || elementor === 'empty' ? null : (elementor ?? blockEditor ?? pageBuilder);
      for (const href of (parts ?? []).flatMap((p) => ('widgets' in p ? (p.unkeptLinks ?? []) : [])))
        links.add(href, 'was dropped with its Elementor container: nothing in it can hold the link.');
      // A layout that shows nothing, its dropped links now named, reads its content as an empty one does.
      if (parts?.every((p) => 'widgets' in p && !p.widgets.length && !p.hidden && p.unkeptLinks)) parts = null;
      if (!parts) differs = null;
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
          wordpressHtml(widgetHtml(w, picture, autop, asPage), into, gallery, false, into === report ? budget : undefined);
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
              // Its headings' IDs stay behind: a section's own words never carry one (#5967).
              const { headingIds: _ids, ...plain } = written;
              const text = htmlToRichText(wordpressHtml(h, aside, undefined, true), { ...plain, wordpress: { footnotes: [] } }, aside);
              // A player, a frame or a form it can't bring goes there too, which says so, as an accordion's panels do; a
              // shortcode removed is named here.
              if (aside.embeds.length || aside.forms || aside.panels || text.some((b) => 'assetId' in b)) return null;
              for (const n of aside.shortcodes)
                if (!report.shortcodes.includes(n) && report.shortcodes.length < 20) report.shortcodes.push(n);
              return text;
            },
            ...(blogPosts ? { posts: blogPosts } : {})
          };
          // Each section a nested panel fills parts the page's text at the next label, and a page holds only so many
          // text sections: past a few, a panel's widgets stay in the text under their labels (#6168).
          let panelSections = 0;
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
                pending = asHtml({ kind: 'text', title: '', html: w.heading, autop: false, panel: w.panel });
                flush();
                const headingRead = body.length === at + 1 && /^h[2-4]$/.test(body[at].type);
                pending = asHtml({ ...w, heading: '' });
                flush();
                const pictures = body.length - at - 1;
                if (headingRead && pictures && body.slice(at + 1).every(isImageBlock)) galleryHeadings.push({ at, pictures });
                continue;
              }
              const sections =
                w.kind === 'gutenberg'
                  ? gutenbergSections(w.layout, reader)
                  : // Portraits are kept by their section alone, so those fill one however many came before.
                    w.panel && panelSections >= MAX_PANEL_SECTIONS && !(w.kind === 'testimonials' && w.items.some((t) => t.picture))
                    ? null
                    : widgetSections(w, reader);
              if (!sections) {
                pending += `${asHtml(w)}\n`;
                if (alone) flush();
                continue;
              }
              flush();
              if (w.panel) panelSections++;
              const aside = emptyReport();
              // A list of posts is WordPress's to fill: as text it is nothing, and the plan says so (see planPageText).
              const list = w.kind === 'gutenberg' && w.layout.type === 'posts' ? w.layout : null;
              if (list) listed++;
              const fallback = list ? [] : htmlToRichText(asHtml(w, aside), { ...written, wordpress: { footnotes: [] } }, aside);
              // Its players are named once, as this whole reading of it finds them (#6193): its sections keep each as
              // links too, or leave it out, and the plan may bring this text in their place.
              report.players.audio += aside.players.audio;
              // Its heading loses a shortcode without a word, as its section reads it.
              for (const n of aside.shortcodes) widgetShortcodes.add(n);
              report.players.video += aside.players.video;
              report.players.posters += aside.players.posters;
              for (const t of aside.tracks) if (!report.tracks.includes(t) && report.tracks.length < 20) report.tracks.push(t);
              widgets.push({
                at: body.length,
                sections,
                fallback,
                ...(w.kind === 'gutenberg' ? { blocks: true as const } : {}),
                ...(list
                  ? {
                      posts: {
                        ...(list.paged ? { paged: true as const } : {}),
                        ...(list.sticky && stickyPosts ? { sticky: true as const } : {})
                      }
                    }
                  : {})
              });
            }
          }
          flush(true);
        }
        if (parts.some((p) => 'widgets' in p && p.widgets.some((w) => w.kind === 'more')))
          layoutNotes.push(`Its ${builder} layout has more widgets than an import brings (${MAX_LAYOUT_WIDGETS}): the rest were left out.`);
        // What an Elementor layout hides on every screen size stays out; what it shows on some is brought for all (#6166).
        hidden = parts.some((p) => 'widgets' in p && !!p.hidden);
        if (hidden)
          layoutNotes.push(
            parts.some((p) => 'widgets' in p && p.sizesGuessed)
              ? 'Content its Elementor layout hides on desktop, tablet and mobile was left out. The export doesn’t say which Elementor kit the site uses, which says whether it added other screen sizes (laptop, widescreen or an extra tablet or mobile size): if it did, check none of it shows there.'
              : 'Content its Elementor layout hides on every screen size was left out, as WordPress never shows it.'
          );
        // Its copy's teaser may hold what it hides, or, past the most it reads, what it hides further on.
        hides = hidden || (builder === ELEMENTOR && parts.some((p) => 'widgets' in p && p.widgets.some((w) => w.kind === 'more')));
        if (parts.some((p) => 'widgets' in p && p.someDevices))
          layoutNotes.push(
            'Some of its Elementor layout was shown only on some screen sizes, and is brought for every size: check which of it to keep before publishing.'
          );
        // What the layout's reader says of how it brought it (#6168).
        layoutNotes.push(...parts.flatMap((p) => ('widgets' in p ? (p.notes ?? []) : [])));
        for (const n of unsupportedWidgets(parts)) {
          const tag = leftOutShortcode(n);
          if (tag) widgetShortcodes.add(tag);
        }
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
    // Its lists of posts (#6159): each a Posts section of the blog, or said to be left out, never shown empty. An
    // Elementor layout's text is a plain copy of it, read for nothing.
    const unlisted = blocks && !Array.isArray(elementor) ? postListCount(content) - listed : 0;
    if (listMessages.damaged)
      layoutNotes.push(
        'A Query Loop’s message for no results is damaged, so it came as its text: check that it doesn’t show beside the posts.'
      );
    if (unlisted > 0)
      layoutNotes.push(
        `${unlisted === 1 ? 'A list of posts' : `${unlisted} lists of posts`} WordPress filled in where it was shown ${unlisted === 1 ? 'was' : 'were'} left out: ${
          !asPage
            ? 'a post’s text can’t list other posts.'
            : !blogPosts
              ? 'the import doesn’t bring the site’s posts, and only them, into the blog.'
              : `a Posts section can’t list the posts ${unlisted === 1 ? 'it' : 'they'} chose.`
        }`
      );
    // A layout its text says something else than, where the source can't say which of them the old site shows (#6319):
    // the layout is brought, held back for its author to compare the two and choose.
    if (differs)
      layoutNotes.push(
        `Its text and its ${builder} layout differ, and the ${readFrom === 'dump' ? 'database' : readFrom === 'backup' ? 'backup' : 'export'} doesn’t say whether the site still runs ${builder}, which shows the layout in place of the text. The layout was brought: check which one the old site shows before publishing. The layout has “${differs.layout}”, where its text has ${differs.text ? `“${differs.text}”` : 'no words at all'}.`
      );
    report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
    return {
      body,
      ...(differs
        ? { draftReason: `its text and its ${builder} layout differ` }
        : passedHides
          ? { draftReason: 'its Elementor layout hides some of its content, which its text, read in its place, may show' }
          : {}),
      ...(widgets.length ? { widgets, ...(builder !== 'Page Builder' ? { builder } : {}) } : {}),
      ...(galleryHeadings.length ? { galleryHeadings } : {}),
      shortcodes: [...new Set([...report.shortcodes, ...widgetShortcodes])],
      notes: [...reportNotes(report), ...links.list(), ...layoutNotes, ...recipe.notes],
      ...(hides ? { hides: true as const } : {}),
      ...(hidden || passedHides ? { hidden: true as const } : {})
    };
  };

  /**
   * The pictures an item is shared with (#2230): each of those `named`, by the attachment the export lists or else the
   * address beside it, the attachment's own file first, as the kept address may be a size of it the folder has. Each is
   * looked for in the chosen folder with the text's pictures. A note says when the export lists none of them.
   */
  const sharing = (
    named: Array<{ id: string; url: string; plugin?: WordpressSeoPlugin }>
  ): { keys: { socialImages?: string[] }; social: Record<string, WordpressSeoPlugin>; notes: string[] } => {
    // The plugin of each, the first that names it (#5770): a featured picture standing in names none.
    const by = new Map<string, WordpressSeoPlugin | undefined>();
    for (const { id, url, plugin } of named)
      for (const ref of [...(id && attachments.get(id)?.src ? [attachments.get(id)!.src] : []), ...(url ? [url] : [])])
        if (!by.has(ref)) by.set(ref, plugin);
    const refs = [...by.keys()];
    const socialImages = refs.map((ref) => media.key(ref));
    const social: Record<string, WordpressSeoPlugin> = {};
    refs.forEach((ref, i) => {
      const plugin = by.get(ref);
      if (plugin && !Object.hasOwn(social, socialImages[i])) social[socialImages[i]] = plugin;
    });
    const notes = !socialImages.length && named.some(({ id }) => id) ? [`Its sharing picture was left out: ${notIncluded}`] : [];
    return { keys: socialImages.length ? { socialImages } : {}, social, notes };
  };
  /** What the migration record keeps of an item (#5770): only what there is. */
  const migrationOf = (
    search: { sources?: WordpressSeoSources },
    shared: { social: Record<string, WordpressSeoPlugin> },
    shortcodes: readonly string[],
    item: WordPressItem,
    oldPath: string | undefined,
    missingFeatured?: string
  ): { migration?: SourceMigration } => {
    const queryAddress = oldPath ? undefined : queryAddressOf(item.link, siteOrigin);
    const m: SourceMigration = {
      ...(item.guessed && !item.guessed.confirmed ? { unverifiedAddress: true as const } : {}),
      ...(search.sources ? { seo: search.sources } : {}),
      ...(Object.keys(shared.social).length ? { social: shared.social } : {}),
      ...(shortcodes.length ? { shortcodes: [...shortcodes] } : {}),
      ...(queryAddress ? { queryAddress } : {}),
      ...(missingFeatured ? { missingFeatured: missingFeatured.slice(0, 100) } : {})
    };
    return Object.keys(m).length ? { migration: m } : {};
  };

  // Each post and page read is a step on: they are what takes the time once the export is read.
  const toRead = accepted.length + acceptedPages.length;
  let itemsRead = 0;
  const step = () => progress?.({ phase: 'items', done: itemsRead++, total: toRead });
  while (accepted.length) {
    step();
    const { item, key, status } = accepted.shift()!;
    const ownLink = item.link;
    // One whose address another post keeps (#6223) is read without it, so nothing of the import (a redirect, the
    // migration record, an update) has it claim the address: it names the one that keeps it instead.
    const keptBy = addressKeptBy.get(key);
    const sharedAddress = keptBy ? { addressKeptBy: keptBy } : {};
    const oldPath = keptBy ? undefined : oldPathOf(ownLink, siteOrigin);
    const title = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled post';
    const about = seoItem(item, title);
    const { meta } = item;
    const search = wordpressSeo(meta, about, ownLink, siteOrigin, site.seoPlugin);
    noteAioseo(meta);
    // Its SEO plugin's picture alone (#3645): without one, a post is shared with its featured picture as it is.
    const shared = sharing(wordpressSocialImages(meta, site.seoPlugin));
    const read = readText(item, meta);
    // Its own custom fields (#3879), which the author may choose to bring.
    const customFields = withFieldLinks(customFieldsOf(meta, acf, item.metaRows));
    if (customFields && Object.values(customFields).some((f) => f.acf)) acfValues = true;
    const heldFields = heldFieldKeys(meta, item.metaRows, customFields);
    const custom = { ...(customFields ? { customFields } : {}), ...(heldFields.length ? { heldFields } : {}) };
    // An event's status, schedule, cost and venue (#6155), which its page showed beside its text.
    const event = eventDetails(item.type, meta, venues, language, !('failed' in read));
    // A published one whose old address the source leaves in doubt (#6180): never counted as kept, and the author told.
    const unsure = item.linkUnsure && status.live ? item.linkUnsure : '';
    const unsureNotes = unsure
      ? [`Its old address couldn’t be worked out, because ${unsure}. Check it on the old site; nothing redirects from it.`]
      : [];
    const unfit = unsure ? { unfitAddresses: 1 } : {};
    // A job listing's filled notice, employer, location, salary and how to apply (#6215), which its page showed.
    const job = jobDetails(item.type, meta, siteOrigin, !('failed' in read));
    if ('failed' in read) {
      const failed = failedPost(item, key, read.failed, oldPath);
      add({
        ...failed,
        ...postTypeOf(item),
        ...unfit,
        ...polylang(item),
        // Who wrote it is known even when its text is not: a new draft of it is credited to them.
        ...credit(item.author),
        ...(status.live ? { wasLive: true as const } : {}),
        ...(item.comments ? { comments: item.comments } : {}),
        ...shared.keys,
        ...custom,
        ...(search.seo ? { seo: search.seo } : {}),
        ...migrationOf(search, shared, [], item, oldPath),
        ...sharedAddress,
        ...ownParts(key),
        notes: [
          ...failed.notes,
          ...(patternNotes.get(item) ?? []),
          ...(event?.notes ?? []),
          ...(job?.notes ?? []),
          ...unsureNotes,
          ...search.notes,
          ...shared.notes,
          ...(sharedNotes.get(key) ?? [])
        ]
      });
      continue;
    }
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const thumbPicture = thumbId ? attachments.get(thumbId) : undefined;
    const thumbUrl = thumbPicture?.src;
    const thumbAlt = thumbPicture?.alt.replace(/\s+/g, ' ').trim();
    const login = item.author;
    const { date } = about;
    const notes = [
      ...(event?.notes ?? []),
      ...(job?.notes ?? []),
      ...read.notes,
      ...wooBlocksNote(item.content),
      ...unsureNotes,
      ...search.notes,
      ...shared.notes,
      ...(sharedNotes.get(key) ?? [])
    ];
    if (thumbId && !thumbUrl) notes.push(`Its featured picture was left out: ${notIncluded}`);
    add({
      key,
      ...postIdOf(item),
      from: title,
      title,
      slug: decodeSlug(item.slug.slice(0, 400)),
      date,
      ...postTypeOf(item),
      ...polylang(item),
      draft: status.draft || !date || !!read.draftReason,
      ...(status.reason
        ? { draftReason: status.reason }
        : status.draft
          ? {}
          : !date
            ? { draftReason: 'it has no publication date' }
            : read.draftReason
              ? { draftReason: read.draftReason }
              : {}),
      ...(status.live ? { wasLive: true as const } : {}),
      ...(item.comments ? { comments: item.comments } : {}),
      ...credit(login),
      ...(() => {
        // The entry's excerpt may be the teaser; a placeholder takes only the one the author wrote. Never one from a
        // copy of what its layout hides (#6166), nor a message for no results (#6159).
        const shown = about.excerpt || (read.hides ? '' : teaser(withoutListMessages(item.content).text));
        return shown ? { excerpt: shown } : {};
      })(),
      ...filing(item, ownLanguage, privateKeys, leftPrivate, parentOf, categoryParents),
      body: [...(event?.blocks ?? []), ...(job?.blocks ?? []), ...read.body],
      ...(thumbUrl
        ? { featured: media.key(thumbUrl), ...(thumbAlt ? { featuredAlt: thumbAlt } : {}) }
        : thumbId
          ? { featuredLost: true }
          : {}),
      ...shared.keys,
      ...(oldPath ? { oldPath } : {}),
      ...unfit,
      ...sharedAddress,
      ...ownParts(key),
      ...(search.seo ? { seo: search.seo } : {}),
      ...custom,
      ...migrationOf(search, shared, read.shortcodes, item, oldPath, thumbId && !thumbUrl ? thumbId : undefined),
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
    // WordPress's static front page is at the site's own address. A database names it (#3705); an export says only
    // where each page is.
    const frontPage = options ? front === 'page' && item.id === frontId : exportFront(item);
    const title = htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled page';
    const { meta } = item;
    const about = { ...seoItem(item, title), ...(frontPage ? { frontTagline: tagline } : {}) };
    const search = wordpressSeo(meta, about, ownLink, siteOrigin, site.seoPlugin);
    noteAioseo(meta);
    const read = readText(item, meta, true);
    const failed = 'failed' in read;
    // A page of a WooCommerce shop (#6177), which only the shop can show: the database names them; an export's are
    // told by what they hold, and its product list by its usual address alone, empty, in an export with products.
    // One whose layout is a page builder's, kept apart from its text, shows that layout: it is no empty page.
    const guessed =
      !options &&
      !('failed' in read) &&
      publishedProducts &&
      decodeSlug(item.slug).toLowerCase() === 'shop' &&
      !/^[1-9]\d*$/.test(item.parent) &&
      emptyText(item.content) &&
      !read.body.length &&
      !read.widgets?.length &&
      !hasLayout(meta.get('panels_data'), meta.get('_elementor_data'));
    // The database's word stands even when the page's text could not be read.
    const store =
      (item.id ? storeIds.get(item.id) : undefined) ?? (failed ? null : (storePageOfText(item.content) ?? (guessed ? 'shop' : null)));
    const { url } = ownUrl(item);
    const storeUrl = store && url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
    // The pictures it is shared with (#2230): its SEO plugin's, then its featured picture.
    const thumbId = meta.get('_thumbnail_id')?.trim() ?? '';
    const shared = sharing([
      ...wordpressSocialImages(meta, site.seoPlugin),
      ...(/^[1-9]\d*$/.test(thumbId) ? [{ id: thumbId, url: '' }] : [])
    ]);
    const { parent, menuOrder } = item;
    sourcePages.push({
      key,
      ...postIdOf(item),
      ...polylang(item),
      ...(/^[1-9]\d{0,19}$/.test(parent) ? { parent: `wp:${parent}` } : {}),
      ...(Number.isSafeInteger(menuOrder) && menuOrder ? { menuOrder } : {}),
      ...(failed ? { unread: true as const } : {}),
      ...(item.comments ? { comments: item.comments } : {}),
      from: title,
      title,
      slug: decodeSlug(item.slug.slice(0, 400)),
      // Text that could not be read is never published empty, nor a page of the shop: the author checks the page first.
      draft: status.draft || failed || !!store || !!read.draftReason,
      ...(status.reason
        ? { draftReason: status.reason }
        : failed
          ? { draftReason: 'its text could not be read' }
          : status.draft
            ? {}
            : store
              ? { draftReason: storeDraftReason(store) }
              : read.draftReason
                ? { draftReason: read.draftReason }
                : {}),
      ...(store ? { store: { page: store, ...(storeUrl ? { url: storeUrl } : {}) } } : {}),
      body: failed ? [] : read.body,
      ...(!failed && read.widgets ? { widgets: read.widgets, ...(read.builder ? { builder: read.builder } : {}) } : {}),
      ...(!failed && read.galleryHeadings ? { galleryHeadings: read.galleryHeadings } : {}),
      ...(('failed' in read ? read.hides : read.hidden) ? { layoutHides: true as const } : {}),
      ...shared.keys,
      ...(oldPath ? { oldPath } : {}),
      ...(frontPage ? { frontPage: true } : {}),
      ...(search.seo ? { seo: search.seo } : {}),
      ...migrationOf(search, shared, failed ? [] : read.shortcodes, item, oldPath),
      notes: [
        ...(store
          ? [storeNote(store, guessed && store === 'shop', !failed && (read.body.length > 0 || !!read.widgets?.length))]
          : wooBlocksNote(item.content)),
        ...(failed ? [`Its text could not be read: ${read.failed}`, ...(patternNotes.get(item) ?? [])] : read.notes),
        ...search.notes,
        ...shared.notes
      ]
    });
  }
  // The site's icon and its theme's logo (#3705), after every post's and page's pictures, so theirs keep their keys.
  const settings: SourceSettings | undefined = options
    ? {
        ...(siteName ? { name: siteName } : {}),
        // A blank one too (#6130): it is the site's, and a new project's starter description is none of its.
        ...(tagline || options.has('blogdescription') ? { tagline } : {}),
        ...(language ? { language } : {}),
        front
      }
    : withPages && (site.description !== undefined || language)
      ? { offered: true, ...(site.description !== undefined ? { tagline } : {}), ...(language ? { language } : {}) }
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
  out.push(...postsPageWords.map((said) => `The page “${postsPageTitle}”: ${said.charAt(0).toLowerCase()}${said.slice(1)}`));
  // A block menu WordPress filled itself as it showed each page (#6220): what it showed is to rebuild by hand.
  for (const { title, blocks } of rebuild) {
    const what = blocks.map((b) => b.toLowerCase());
    const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : what[0];
    out.push(
      `The block theme navigation menu${title ? ` “${title}”` : ''}: WordPress filled it as it showed each page (its ${list}), so it has no links of its own to bring. Rebuild what it showed in the header or footer by hand.`
    );
  }
  // WordPress's and plugins' own data comes after the content left out, which is what may need rebuilding (#6125).
  const siteData: string[] = [];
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
    // Each kind is named, so two left out are never two alike lines once the review drops their titles (#6125).
    const [one, many] = Object.hasOwn(KINDS, type)
      ? KINDS[type]
      : type
        ? [`“${type}” item`, `“${type}” items`]
        : ['item with no type', 'items with no type'];
    const said = `${n} ${n === 1 ? one : many}${namesOf(titles)}`;
    // Said only when a post read has values in the source's ACF fields (#6125), which a database dump keeps as an export does (#6126).
    if (ACF_DEFINITIONS.has(type) && acfValues) {
      const what =
        type === 'acf-field'
          ? n === 1
            ? ['field’s', 'it']
            : ['fields’', 'them']
          : n === 1
            ? ['group’s', 'its fields']
            : ['groups’', 'their fields'];
      siteData.push(
        `${said}: the ${what[0]} ACF settings are not imported, but the values posts hold in ${what[1]} come with the posts when ticked under Custom fields.`
      );
      continue;
    }
    if (isSiteData(type)) {
      siteData.push(
        `${said}: ${n === 1 ? 'it is' : 'they are'} WordPress’s or a plugin’s own data, not ${n === 1 ? 'a post or page' : 'posts or pages'}.`
      );
      continue;
    }
    // Pages come in only with posts going into the project's blog (#4200): an import into another collection brings posts
    // alone. A menu's items come as its links (#3706): those left are in no menu, or past the most one takes.
    const leftOut =
      type === 'nav_menu_item'
        ? `${n === 1 ? 'it is' : 'they are'} in no menu the import can bring`
        : type === 'page'
          ? PAGES_LEFT_OUT
          : type === 'wp_block'
            ? 'a pattern comes in only as part of a post or page brought that uses it'
            : withPages
              ? 'only posts and pages are imported'
              : 'only posts are imported';
    out.push(`${said}: ${leftOut}.`);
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
  if (aioseoInExport)
    out.push(
      'All in One SEO’s settings for whether search engines may list each post and page, and their canonical addresses: the plugin keeps them in a table of its own, which a WordPress export leaves out, so they were not brought. Import a database backup of the site to bring them, or check Search & sharing before launch.'
    );
  if (site.aioseoUnread)
    out.push(
      'All in One SEO’s table of search settings: some of its rows could not be read from the database, so none of it was imported, and whether search engines may list each post and page and their canonical addresses were not brought. Check them in Search & sharing before launch.'
    );
  if (site.redirectionsUnread)
    out.push(
      site.redirectionsUnread === 'off'
        ? 'The Redirection plugin’s rules: the plugin was turned off on the old site, so it followed none of them.'
        : `The Redirection plugin’s rules: ${site.redirectionsUnread === 'many' ? `the site has more than ${MAX_REDIRECTIONS.toLocaleString()} of them` : 'some of them could not be read from the database'}, so none was brought. Export them from the plugin, then add the ones still needed in Site settings, under Redirects.`
    );
  for (const [key, names] of [...leftPrivate].sort(([a], [b]) => a.localeCompare(b))) {
    const said = site.taxonomies?.find((t) => t.key === key)?.label || taxonomyLabel(key);
    const n = names.size;
    out.push(
      `${n} ${n === 1 ? 'term' : 'terms'} of ${said}${namesOf([...names].sort((a, b) => a.localeCompare(b)))}: the old site kept ${n === 1 ? 'it' : 'them'} private, and here ${n === 1 ? 'it' : 'each'} would get a public page.`
    );
  }
  out.push(...siteData);
  // The site's own taxonomies the posts are filed under, and each the site says where it served from: a link to one of
  // its terms reaches the term an earlier import of the site brought, though no post here is filed under it (#6153).
  const described = new Set([
    ...filedUnder,
    ...(site.taxonomies ?? []).flatMap((t) => (t.folder && isOwnTaxonomy(t.key, ownLanguage) ? [t.key] : []))
  ]);
  return {
    kind: 'wordpress',
    label,
    pictures: lookup.origin,
    ...(siteOrigin ? { site: siteOrigin } : {}),
    ...(siteKey ? { siteKey } : {}),
    ...(withPages && postsPage ? { postsPage } : {}),
    ...(offersPostsPage && postsPageOffer.length
      ? { postsPageOffer: { pages: postsPageOffer, ...(postsPage ? { chosen: postsPage.id } : {}) } }
      : {}),
    ...(categorySlugs.size ? { categorySlugs: Object.fromEntries(categorySlugs) } : {}),
    ...(folders !== undefined ? { wordpressFolders: folders } : {}),
    ...(options ? { postsPerPage: postsPerPage(option('posts_per_page')) } : {}),
    ...(Object.keys(nested).length ? { categoryPaths: nested } : {}),
    ...(described.size ? { taxonomies: sourceTaxonomies(site, described, readFrom) } : {}),
    ...(ownKeys.size ? { ownTaxonomyKeys: [...ownKeys].sort() } : {}),
    posts,
    ...(withPages ? { pages: sourcePages } : {}),
    ...(typeList.length ? { postTypes: typeList } : {}),
    ...(readFrom === 'dump' ? { dump: true } : {}),
    media: media.items,
    ...(menuRead.menus.length ? { menus: menuRead.menus } : {}),
    skipped: out,
    ...(settings ? { settings } : {}),
    ...(site.readNote ? { readNote: site.readNote } : {}),
    ...(site.commentsUnread ? { commentsUnread: true as const } : {}),
    ...(site.redirections?.length ? { redirections: site.redirections } : {})
  };
}

/**
 * The meta keys wordpressSource reads: an attachment's alternative text, a post's featured picture, its footnotes, its
 * Elementor and Page Builder layouts, its SEO plugins' settings, an event's details (#6155), a job listing's (#6215),
 * and what a recipe serves and how long it takes (#6224). A review keeps only these (keptItem).
 */
const KEPT_META: ReadonlySet<string> = new Set([
  '_wp_attachment_image_alt',
  '_thumbnail_id',
  'footnotes',
  '_elementor_edit_mode',
  '_elementor_data',
  'panels_data',
  ...SEO_META_KEYS,
  ...EVENT_META_KEYS,
  ...JOB_META_KEYS,
  ...PARENT_META_KEYS,
  ...RECIPE_META_KEYS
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
 * term a menu links to, what the site says of its own taxonomies (#6153), and every term of one whose archives'
 * addresses name a term's parents. Its installation's address, the options it doesn't read, and every other term are
 * left out.
 */
/** The screen sizes a site's Elementor kit shows (#6166): elementorDevices of its kits and options. */
function siteElementorDevices(site: WordPressSite): number | undefined {
  const kits = site.items
    .filter((i) => i.type === 'elementor_library' && i.meta.get('_elementor_template_type')?.trim() === 'kit')
    .map((i) => ({ id: i.id, status: i.status, settings: i.meta.get('_elementor_page_settings') }));
  return elementorDevices(kits, site.options);
}

export function keptSiteHeader(site: WordPressSite): Omit<WordPressSite, 'items'> {
  const options = site.options ? [...site.options].filter(([name]) => SETTING_OPTIONS.has(name)) : null;
  // A term of another taxonomy that a menu links to, which names the link that has no words of its own.
  const linked = new Set<string>();
  // A taxonomy whose archives' addresses name a term's parents, which only its terms say.
  const nesting = new Set((site.taxonomies ?? []).flatMap((t) => (t.folder && t.hierarchical ? [t.key] : [])));
  // Any other term under another, with the terms it is under, and any that shares its name with another of its
  // taxonomy: what tells two terms of one name apart (#6282).
  const told = new Set<string>();
  {
    const byId = new Map(site.terms.map((t) => [`${t.taxonomy}\n${t.id}`, t]));
    const names = new Map<string, string[]>();
    for (const t of site.terms) {
      const key = `${t.taxonomy}\n${termNameKey(htmlToPlain(t.name.slice(0, FIELD_CHARS)))}`;
      const ids = names.get(key);
      if (ids) ids.push(`${t.taxonomy}\n${t.id}`);
      else names.set(key, [`${t.taxonomy}\n${t.id}`]);
      const parent = t.parent ? byId.get(`${t.taxonomy}\n${t.parent}`) : undefined;
      if (!parent) continue;
      told.add(`${t.taxonomy}\n${t.id}`);
      for (let up = parent; !told.has(`${t.taxonomy}\n${up.id}`);) {
        told.add(`${t.taxonomy}\n${up.id}`);
        const next = up.parent ? byId.get(`${t.taxonomy}\n${up.parent}`) : undefined;
        if (!next) break;
        up = next;
      }
    }
    for (const ids of names.values()) if (ids.length > 1) for (const id of ids) told.add(id);
  }
  for (const it of site.items)
    if (it.type === 'nav_menu_item' && (it.meta.get('_menu_item_type') ?? '').trim() === 'taxonomy')
      linked.add(
        `${(it.meta.get('_menu_item_object') ?? '').trim()}\n${(it.meta.get('_menu_item_object_id') ?? '').trim().replace(/^\+?0*(?=\d)/, '')}`
      );
    // A block menu's (#6220) too.
    else if (it.type === 'wp_navigation') for (const t of blockMenuTerms(it)) linked.add(t);
  return {
    home: keptHome(site.home),
    ...(site.siteKey !== undefined ? { siteKey: site.siteKey } : {}),
    name: site.name,
    language: site.language,
    ...(site.description !== undefined ? { description: site.description } : {}),
    ...(site.readNote ? { readNote: site.readNote } : {}),
    // Its items' kit is not kept: the sizes it shows are (#6166).
    ...(() => {
      const sizes = site.elementorDevices ?? siteElementorDevices(site);
      return sizes !== undefined ? { elementorDevices: sizes } : {};
    })(),
    ...(site.seoPlugin ? { seoPlugin: site.seoPlugin } : {}),
    ...(site.pageBuilders ? { pageBuilders: { ...site.pageBuilders } } : {}),
    ...(site.aioseoUnread ? { aioseoUnread: true as const } : {}),
    ...(site.commentsUnread ? { commentsUnread: true as const } : {}),
    ...(site.redirections ? { redirections: site.redirections.map((r) => ({ ...r })) } : {}),
    ...(site.redirectionsUnread ? { redirectionsUnread: site.redirectionsUnread } : {}),
    terms: site.terms
      .filter(
        (t) =>
          KEPT_TAXONOMIES.has(t.taxonomy) ||
          nesting.has(t.taxonomy) ||
          linked.has(`${t.taxonomy}\n${t.id}`) ||
          told.has(`${t.taxonomy}\n${t.id}`)
      )
      .map(({ id, taxonomy, slug, name, parent, description }) => ({
        id,
        taxonomy,
        slug,
        name,
        ...(parent ? { parent } : {}),
        ...(description !== undefined ? { description } : {})
      })),
    ...(site.taxonomies
      ? {
          // Whether each was public too (#6209): a review read again from this copy leaves a private one's terms out.
          taxonomies: site.taxonomies.map(({ key, label, folder, hierarchical, public: shown, unserved }) => ({
            key,
            ...(label !== undefined ? { label } : {}),
            ...(folder !== undefined ? { folder } : {}),
            ...(hierarchical ? { hierarchical } : {}),
            ...(shown !== undefined ? { public: shown } : {}),
            ...(unserved ? { unserved } : {})
          }))
        }
      : {}),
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
 * Whether a page keeps a page builder's layout (#6177): Page Builder's (`panels_data`) or Elementor's
 * (`_elementor_data`), in whatever form the builder wrote it. Only a layout left behind empty (`a:0:{}`, `[]`, `{}`)
 * is none: anything else may show what the import can't bring, so the page is never guessed to be an empty one.
 */
function hasLayout(panels: string | undefined, elementor: string | undefined): boolean {
  const empty = (v: string | undefined) => /^(?:|a:0:\{\}|\[\s*\]|\{\s*\}|s:0:"";|"")$/.test(v?.trim() ?? '');
  return !empty(panels) || !empty(elementor);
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
  'tag_base',
  'posts_per_page',
  ...STORE_PAGE_OPTIONS.map(([name]) => name)
]);

/**
 * The taxonomies whose terms a review keeps: categories, which posts' addresses and links name, tags and menus, which
 * menus link to and are (#3706), and Polylang's languages, whose locales the pages are in (#6173).
 */
const KEPT_TAXONOMIES: ReadonlySet<string> = new Set(['category', 'post_tag', 'nav_menu', POLYLANG_LANGUAGES]);

/**
 * What a review keeps of `item` between its choices (#3699): what wordpressSource reads of it, whatever post types are
 * chosen, so converting the items kept gives what converting the items read does. A post, page or custom type's item
 * that can be imported keeps its fields and the meta read of them; an attachment, what its picture is; an ACF field,
 * what it says of the custom fields that keep its values (#3879); a menu item, what its menu is made of (#3706); anything
 * else (a revision, a form entry, an order, an item in the trash) only its ID, which a menu may link to it by, and what
 * the report names it by.
 */
export function keptItem(item: WordPressItem, acf: ReadonlyMap<string, AcfField> = new Map()): WordPressItem {
  const meta = (keep: (key: string) => boolean) => {
    const kept: [string, string][] = [...item.meta].filter(([key]) => keep(key));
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
  // A block theme's menu (#6220): its blocks are its links. One not published is only counted.
  if (type === 'wp_navigation' && item.status === 'publish')
    return { ...bare, id: item.id, status: item.status, title: item.title, content: item.content };
  const content = type === 'post' || type === 'page' || isCustomPostType(type);
  if (content && statusDraft(item.status, item.password)) {
    // A page's custom fields are never read: only a post's are kept.
    const rest: WordPressItem = { ...item };
    delete rest.metaRows;
    const kept: [string, string][] = [...item.meta].filter(([key]) => KEPT_META.has(key));
    // Its custom fields (#3879) as they were read, every value of one it keeps more than once (#6204), which the author
    // may tick in a later choice.
    if (type !== 'page') kept.push(...keptFieldMeta(item.meta, acf, item.metaRows));
    const metaRows = repeatedMeta(kept);
    return {
      ...rest,
      terms: item.terms.map((t) => ({ taxonomy: t.taxonomy, slug: t.slug, name: t.name })),
      meta: kept.length ? postMeta(kept) : NO_META,
      ...(metaRows ? { metaRows } : {})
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
  // A synced pattern (#6160): whether WordPress shows it, and if it does its text, which comes in where a post or page uses it.
  if (type === 'wp_block')
    return {
      ...bare,
      id: item.id,
      status: item.status,
      password: item.password,
      title: item.title,
      content: item.status === 'publish' && !item.password ? item.content : ''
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

/** A post's title as the import names it. */
function postTitle(item: WordPressItem): string {
  return htmlToPlain(item.title.slice(0, FIELD_CHARS)) || 'Untitled post';
}

/**
 * Which of the posts the old site had at one address keeps it (#6223), the same whatever their order in the export:
 * the one the others belong to (`belongs`), when the export says so (WordPress's parent, or a plugin's, as a recipe
 * card's post); else a post of WordPress's own type before a custom type's item, then the lowest ID.
 */
function addressKeeper<T extends { item: WordPressItem; key: string }>(claims: readonly T[]): { keeper: T; belongs: boolean } {
  if (claims.length === 1) return { keeper: claims[0], belongs: false };
  // Only one can be the post all the others belong to: two naming each other say nothing of which.
  const parents = claims.filter((c) => !!c.item.id && claims.every((o) => o === c || parentIdsOf(o.item).includes(c.item.id)));
  if (parents.length === 1) return { keeper: parents[0], belongs: true };
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const id = (c: T) => (/^[1-9]\d{0,15}$/.test(c.item.id) ? Number(c.item.id) : Number.POSITIVE_INFINITY);
  const ranked = [...claims].sort(
    (a, b) =>
      Number(b.item.type === 'post') - Number(a.item.type === 'post') ||
      id(a) - id(b) ||
      order(a.item.id, b.item.id) ||
      order(postTitle(a.item), postTitle(b.item)) ||
      order(a.key, b.key)
  );
  return { keeper: ranked[0], belongs: false };
}

/**
 * How many pages WordPress shows a post's text on (#6222): one, or one more than the Page Breaks it holds
 * (`<!--nextpage-->`, which the block editor's Page Break block holds too), read as WordPress reads them, which never
 * counts one at the very start.
 */
export function pageBreakParts(content: string): number {
  const marker = '<!--nextpage-->';
  if (!content.includes(marker)) return 1;
  let text = content
    .replaceAll(`\n${marker}\n`, marker)
    .replaceAll(`\n${marker}`, marker)
    .replaceAll(`${marker}\n`, marker)
    .replaceAll('<!-- wp:nextpage -->', '')
    .replaceAll('<!-- /wp:nextpage -->', '');
  if (text.startsWith(marker)) text = text.slice(marker.length);
  return text.split(marker).length;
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
 * The address a post's `<link>` gives it on the old site when that has a query (`/?p=42`, #5770): one of the site's
 * own, from its host's root, which no website's address can be. Kept for the migration record alone.
 */
function queryAddressOf(linkUrl: string, siteOrigin: string | undefined): string | undefined {
  if (!linkUrl) return undefined;
  try {
    const url = new URL(linkUrl, siteOrigin ? `${siteOrigin}/` : undefined);
    const address = `${url.pathname}${url.search}`;
    if (url.search && (!siteOrigin || url.origin === siteOrigin) && address.length <= MAX_OLD_PATH) return address;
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
    author: folder('', 'author'),
    date: dateArchiveFolder(structure)
  };
}

/** An item's type when it is a custom type's (SourcePost.postType), not an ordinary post's. */
const postTypeOf = (item: WordPressItem): { postType?: string } => (item.type === 'post' ? {} : { postType: item.type });

/**
 * How many posts each page of a WordPress site's posts page and archives listed (#6286), from its Reading settings
 * (`posts_per_page`), as WP_Query reads it: 0 for every post on one page (-1), one for 0, and WordPress's own 10 while
 * the site never set it.
 */
function postsPerPage(value: string): number {
  if (/^-0*1$/.test(value)) return 0;
  const n = /^[+-]?0*(\d{1,6})$/.exec(value)?.[1];
  return n === undefined ? 10 : Math.max(1, Number(n));
}

function decodeSlug(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * An item's categories and tags, and its terms of each of the site's own taxonomies (#2132, #6153): a post's or a
 * custom post type's item's, each taxonomy's apart, so a neighbourhood and an amenity, or two taxonomies' terms of one
 * name, are never one grouping's. Those of a taxonomy the site kept private (`hidden`, #6209) are left out, and their
 * names kept in `left` by taxonomy.
 */
function filing(
  item: WordPressItem,
  ownLanguage: boolean,
  hidden: ReadonlySet<string>,
  left: Map<string, Set<string>>,
  parentOf: TermFacts,
  categoryParents: ReadonlyMap<string, readonly WordPressTerm[]> = new Map()
): { categories: SourceTerm[]; tags: SourceTerm[]; customTerms?: Record<string, SourceTerm[]> } {
  const categories = terms(item, 'category', parentOf);
  // Each category's parents after the item's own, as WordPress lists a child's posts on its parents' archives (#6285).
  const seen = new Set(categories.map((c) => c.label.toLowerCase()));
  for (const t of item.terms) {
    if (t.taxonomy !== 'category') continue;
    for (const up of categoryParents.get(decodeSlug(t.slug)) ?? []) {
      const label = htmlToPlain(up.name.slice(0, FIELD_CHARS));
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      const slug = decodeSlug(up.slug);
      categories.push({ label, ...(slug ? { slug } : {}), inherited: true });
    }
  }
  const tags = terms(item, 'post_tag', parentOf);
  const customTerms: Record<string, SourceTerm[]> = {};
  for (const domain of new Set(item.terms.map((t) => t.taxonomy))) {
    if (!isOwnTaxonomy(domain, ownLanguage)) continue;
    const own = terms(item, domain, parentOf);
    if (hidden.has(domain)) {
      if (own.length) {
        const names = left.get(domain) ?? new Set<string>();
        for (const t of own) names.add(t.label);
        left.set(domain, names);
      }
      continue;
    }
    if (own.length) customTerms[domain] = own;
  }
  return { categories, tags, ...(Object.keys(customTerms).length ? { customTerms } : {}) };
}

/**
 * The site's own taxonomies of `keys` (#6153), in order of their keys: each one's name as the site registered it, or
 * one made from its key; the folder its archives were served from, when the site says; and its terms' parents, unless the
 * addresses there are known not to name them.
 */
function sourceTaxonomies(site: WordPressSite, keys: ReadonlySet<string>, readFrom: WordPressSourceOptions['readFrom']): SourceTaxonomy[] {
  const said = new Map((site.taxonomies ?? []).map((t) => [t.key, t]));
  // An export never says; a database says in its rewrite rules, which may name none for a taxonomy (or none at all).
  const export_ = readFrom === 'export';
  const unknown = export_
    ? 'the export doesn’t say where the old site served them'
    : 'the site’s address settings don’t say where it served them';
  // And for a taxonomy registered in code, nothing says whether the site made its terms public at all (#6209).
  const unsureOf = (t: WordPressTaxonomy | undefined): string =>
    t?.unserved
      ? 'the site’s address settings never name it, so the old site may have kept them private'
      : export_
        ? 'the export doesn’t say whether the old site made them public'
        : 'the database doesn’t say whether the old site made them public';
  return [...keys].sort().map((key) => {
    const t = said.get(key);
    const paths = !t?.folder || t.hierarchical ? termPaths(site.terms, key) : {};
    return {
      key,
      label: t?.label || taxonomyLabel(key),
      ...(t?.folder ? { folder: t.folder, ...(t.hierarchical ? { hierarchical: true as const } : {}) } : { unknown }),
      ...(Object.keys(paths).length ? { paths } : {}),
      ...(t?.public === undefined ? { unsure: unsureOf(t) } : {})
    };
  });
}

/**
 * What the site says of a term of a taxonomy, by the taxonomy and its slug (decoded): the name of the term it is under,
 * and whether another term of its taxonomy has its name (#6282), which only its slug then tells apart.
 */
interface TermFacts {
  parent(taxonomy: string, slug: string): string | undefined;
  namesake(taxonomy: string, label: string, slug: string): boolean;
}

/** What `site`'s terms, those it defines and those its items are filed under, say of each (TermFacts). */
function termFacts(site: Pick<WordPressSite, 'terms' | 'items'>): TermFacts {
  const byId = new Map(site.terms.map((t) => [`${t.taxonomy}\n${t.id}`, t]));
  const parents = new Map<string, string>();
  const slugsOf = new Map<string, Set<string>>();
  const named = (taxonomy: string, name: string, slug: string) => {
    const key = `${taxonomy}\n${termNameKey(htmlToPlain(name.slice(0, FIELD_CHARS)))}`;
    slugsOf.set(key, (slugsOf.get(key) ?? new Set()).add(decodeSlug(slug).toLowerCase()));
  };
  for (const t of site.terms) {
    const up = t.parent ? byId.get(`${t.taxonomy}\n${t.parent}`) : undefined;
    const name = up ? htmlToPlain(up.name.slice(0, FIELD_CHARS)) : '';
    if (name) parents.set(`${t.taxonomy}\n${decodeSlug(t.slug)}`, name);
    if (t.slug) named(t.taxonomy, t.name, t.slug);
  }
  for (const item of site.items) for (const t of item.terms) if (t.slug) named(t.taxonomy, t.name, t.slug);
  return {
    parent: (taxonomy, slug) => parents.get(`${taxonomy}\n${slug}`),
    namesake: (taxonomy, label, slug) => {
      const slugs = slugsOf.get(`${taxonomy}\n${termNameKey(label)}`);
      return !!slugs && slugs.size > 1 && slugs.has(slug.toLowerCase());
    }
  };
}

/**
 * The item's terms in `domain`, one of each (two of one name with slugs of their own are two terms, #6282), each with the
 * name of the term it is under and whether another term of the site has its name. WordPress's own "Uncategorized" is left out; with `all`, each term there is, it too.
 */
function terms(item: WordPressItem, domain: string, parentOf: TermFacts, all = false): SourceTerm[] {
  const out: SourceTerm[] = [];
  const seen = new Set<string>();
  for (const term of item.terms) {
    if (term.taxonomy !== domain) continue;
    const label = htmlToPlain(term.name.slice(0, FIELD_CHARS));
    const slug = decodeSlug(term.slug);
    if (!label || (!all && domain === 'category' && slug === 'uncategorized')) continue;
    const key = slug || label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const parent = slug ? parentOf.parent(domain, slug) : undefined;
    const namesake = !!slug && parentOf.namesake(domain, label, slug);
    out.push({ label, ...(slug ? { slug } : {}), ...(parent ? { parent } : {}), ...(namesake ? { namesake } : {}) });
  }
  return out;
}
