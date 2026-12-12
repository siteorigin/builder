/**
 * Plans an import of posts into the open project: where each post goes (its slug, numbered when its address is
 * taken), the categories and tags it brings, which old addresses keep working, and which pictures it shows; and with
 * a WordPress export's pages (#1847), where each page goes and what its text keeps. The plan is shown to the author
 * before anything changes, and turns into one batch of operations: one change in the project's history, undone in one
 * step.
 */
import {
  authorWithSlug,
  creditKey,
  entryAuthorIds,
  freeAuthorSlug,
  isProfileCredit,
  isWordpressSiteKey,
  MAX_ENTRY_AUTHORS,
  newAuthorId,
  projectAuthors,
  soleWrittenCredit
} from '@shared/authors';
import type {
  AssetRecord,
  AuthorImport,
  AuthorProfile,
  CollectionFieldSchema,
  CollectionTaxonomy,
  EntryAuthorCredit,
  EntryDoc,
  EntryImport,
  LinkValue,
  PageDoc,
  ProjectState,
  PropSchema,
  RichBlock,
  RichSpan,
  RichText
} from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
export { postImportTargetProblem } from '@shared/collections';
import {
  POSTS_COLLECTION_ID,
  archiveFolders,
  archiveRouteOwner,
  postImportTargetProblem,
  findEntry,
  hasArchivePages,
  hasAuthorArchives,
  hasTermArchives,
  hasDetailPages,
  isDeviceName,
  isTermId,
  routeOwners,
  underArchiveFolder,
  type RouteOwner
} from '@shared/collections';
import { archivePathTail, archiveRoute, authorArchiveRoute, authorArchiveTail, collectionIndexRoutes } from '@shared/archives';
import { hasTerm, publishedEntries } from '@shared/entry-feed';
import { isCalendarDate, todayDate } from '@shared/dates';
import { addressSlug, normalizeRoute, numberedSlug, slugify, validateRoute, validateSegment, isFileAddress } from '@shared/routes';
import {
  cleanBlocks,
  isImageBlock,
  isListBlock,
  isRuleBlock,
  isTableBlock,
  mapRuns,
  richTextToPlain,
  spanRuns,
  withoutArticleForms,
  type RichPages
} from '@shared/richtext';
import { newId } from '@shared/ids';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOperations } from '@pipeline/apply';
import {
  DEFAULT_TEXT_MAX,
  MAX_CAPTION,
  MAX_ENTRY_BLOCKS,
  MAX_ENTRY_CHARS,
  MAX_RICH_BLOCKS,
  MAX_RICH_CHARS,
  normalizeProp
} from '@engine/values';
import { catalogueComponent, siteTheme } from '@catalogue/index';
import { pageIds } from '@generator/checks';
import { linkNotes, type LinkNotes } from './notes';
import { customFieldSchema, customFieldValue, offerCustomFields, type CustomFieldOffer } from './custom-fields';
import { fieldValue } from '@engine/collections';
import { parentFirstOrder } from '@shared/page-tree';
import { extname } from 'node:path';
import { formatOfExtension, linkedFileFormat } from './file-formats';
import {
  PAGE_LINK_PREFIX,
  POST_LINK_PREFIX,
  importedPageId,
  type WordPressFolders,
  type KnownPosts,
  type ParsedSource,
  type SourceMedia,
  type SourcePage,
  type SourceCredit,
  type SourcePost,
  type SourceSeo,
  type SourceSettings,
  type SourceSiteFiles,
  type SourceTerm,
  type SourceWidget
} from './source';
import { redirectRecords, redirectSourceProblem, redirectTargetKey } from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { siteMount } from '@shared/crawler-policy';
import { isDroppedAddress } from '@shared/published';
import { isUntouchedStarterPage } from '@catalogue/starters';
import { pageLinkUses } from '@engine/page-links';
import { hasLocks } from '@engine/locks';
import { siteLanguageProblem } from '@shared/languages';
import { POSTS_COMPONENT_ID } from '@shared/posts-section';
import type { PostImportFrontPage, PostImportSetting, PostImportSettingKey } from '@shared/api';
import { dtcgFontFamily, dtcgThemeTokens, mapImportTokens } from '@shared/dtcg';
import { resolveFontStack } from '@catalogue/fonts';
import type { PresetStyles } from '@shared/style-preset';
import { menuOffers, planMenus, type MenuOffer, type PlannedMenu } from './menus';
import { WORDPRESS_USER_ID } from './wordpress-site';

/** Groupings an import fills, with the labels a new one gets. */
const TAXONOMIES = { categories: 'Categories', tags: 'Tags' } as const;
type TaxonomyId = keyof typeof TAXONOMIES;
const MAX_TERMS = 200;
const MAX_TAXONOMIES = 10;
const MAX_ASSIGNED = 50;
const PRESET_ROUTE = '/blog/';
/** The longest title a new page takes. */
const PAGE_TITLE_MAX = 80;
/** The most text sections an imported page's text fills, each within what one holds: a long read, as a post has room for. */
const MAX_PAGE_SECTIONS = 8;
/** The node an imported page's `i`th text section is, so updating the page finds the sections the import made (#2276). */
const importedTextNodeId = (i: number) => `n_wptext${i + 1}`;
/** The node an imported page's `i`th gallery is (#2230), so updating the page knows where its text was parted. */
const importedGalleryNodeId = (i: number) => `n_wpgallery${i + 1}`;
/** The theme's section an imported page's text goes in, under the page's introduction with its title. */
const PAGE_TEXT_SECTION = 'content.text';
const PAGE_INTRO_SECTION = 'intro.page';
/** A text, gallery, Page Builder or block-editor section a posts import named, which updating its page takes for its own. */
const IMPORTED_NODE = /^n_wp(text|gallery|so|gb)\d+$/;
/** The theme's section an imported page's pictures go in, between its text (#2230). */
const PAGE_GALLERY_SECTION = 'media.gallery';
/** The most galleries an imported page's pictures fill, beside its text sections. */
const MAX_PAGE_GALLERIES = 8;
/** The most sections an imported page's Page Builder widgets fill (#2154), beside its text sections and galleries. */
const MAX_PAGE_WIDGETS = 24;
/**
 * The node an imported page's `i`th Page Builder section is (#2154), or its `i`th block-editor section (#3874): numbered
 * apart, so a page with both finds each one's again when the other's change.
 */
const importedWidgetNodeId = (i: number, blocks = false) => `n_wp${blocks ? 'gb' : 'so'}${i + 1}`;

/**
 * A section of the site's design a Page Builder widget of a new page fills (#2154), placed before the page's text or
 * gallery section `at` (after them all when it is their count). Its props are whole: each one the widget leaves out
 * empty, so none of the design's sample words show. A picture's `assetId` is a media key until the import adds it.
 */
export interface PlannedWidget {
  at: number;
  componentId: string;
  props: Record<string, unknown>;
  /** One of a block-editor layout (#3874), numbered apart from Page Builder's (see importedWidgetNodeId). */
  blocks?: true;
  /** Its options by axis (#3874), each one the design has. */
  variants?: Record<string, string>;
}

export interface PlannedPost {
  key: string;
  from: string;
  entryId: string;
  title: string;
  slug: string;
  route: string;
  /** The slug the source gave, when the post had to take another. */
  wantedSlug?: string;
  date: string;
  /** The source gave no date, so `date` is the day of the import. */
  dateAssigned?: boolean;
  draft: boolean;
  draftReason?: string;
  /** It was published on the old site (see SourcePost). */
  wasLive?: true;
  /** Its byline (#4334), as its entry is credited: absent for no one. */
  credits?: EntryAuthorCredit[];
  /** The day the source says it was last revised. */
  updatedAt?: string;
  excerpt?: string;
  terms: Partial<Record<TaxonomyId, string[]>>;
  /** Pictures carry media keys; links to other imported posts already go to their entries. */
  body: RichText;
  /** The values of the custom fields the author chose to bring (#3879), by the collection field's name. */
  values?: Record<string, unknown>;
  /** Its text links to entries of this import, so it is set once they all exist. */
  linksEntries: boolean;
  featured?: string;
  /** What the featured picture shows, as the source describes it. */
  featuredAlt?: string;
  /** The media key of the picture it is shared with on social media, when its source names one of its own (#3645). */
  socialImage?: string;
  /**
   * The old address kept working for it. For a post already here: an address the source gives it now that nothing
   * sends on to it yet, kept working only when the post is updated (#2276, see selectPlan).
   */
  redirectFrom?: string;
  /** The old addresses its settings give (Markdown, #2130) sent on to it, and how many can't keep working. */
  addressRedirects?: string[];
  lostAddresses?: number;
  /** The old address it had, when that one can't keep working (its note says why). */
  lostAddress?: string;
  oldPath?: string;
  /** The WordPress post or Markdown file it came from, which its new entry keeps. */
  imported?: EntryImport;
  /**
   * The entry it was imported as before (#1519), which `entryId`, `slug` and `route` are: skipped, or updated in place
   * (see selectPlan). `existing.draft` is the entry's own; `draft` is what updating leaves it: a WordPress post takes
   * its status at the source (#2276), a Markdown file's post stays a draft that is one. `unread`: its text could not
   * be read this time, so it is never put over the entry. `keepCredits`: its byline credits an author of the site's
   * directory or several names (#4327), which a source giving one name written out, or none, never replaces, or a byline
   * the source gives that couldn't be credited as given (#4334).
   */
  existing?: { draft: boolean; unread?: true; keepCredits?: true };
  /** Its featured picture was not found: an update leaves the entry's own as it is. */
  keepFeatured?: true;
  /** The search settings a new entry is given, or that updating puts over the entry's own, within the project's limits. */
  seo?: SourceSeo;
  notes: string[];
}

/** A WordPress page as it comes in (#1847): a page of the site, its title in its introduction and its text below. */
export interface PlannedPage {
  key: string;
  from: string;
  /** The page's ID: one made from the WordPress page's own, so a later import of the same site knows it. */
  pageId: string;
  title: string;
  route: string;
  /** The address it had on the old site. */
  oldPath?: string;
  /** That old address, which its route is not, kept working for it. */
  redirectFrom?: string;
  /** That old address, when it can't keep working (its note says why). */
  lostAddress?: string;
  /**
   * Its route is the address it was live at on the old site: the page keeps that address working once it moves, as
   * an exported one is, since visitors and search engines had it before any export (#3092).
   */
  liveAddress?: true;
  /** It was the old site's front page, whose address (the website's own) stays with the project's Home page. */
  frontPage?: true;
  /**
   * The old site's front page filling the project's Home page rather than a page of its own: `pageId` is Home's.
   * `importedFrom` is the ID it would have had, which Home remembers. `removes`: Home's sections it takes the place of
   * (#5311), rather than going below them. `intro`: Home keeps no sections, so it takes the introduction a new page
   * would, with these props.
   */
  intoHome?: { importedFrom: string; removes?: string[]; intro?: Record<string, string> };
  /**
   * A page the starter made, untouched since, at this page's old address, which this page takes the place of (#3097):
   * `pageId` is the starter page's, so every link to it goes here. `importedFrom` is the ID it would otherwise have had,
   * which the page remembers; `rootIds` are the starter's sections it replaces, and `intro` the introduction it takes
   * in their place, as a new page's.
   */
  replaces?: { importedFrom: string; title: string; rootIds: string[]; intro?: Record<string, string> };
  draft: boolean;
  draftReason?: string;
  /**
   * Its sections below the introduction, in order: each a text section, links to imported pages already going to their
   * pages, or, holding only pictures (their assetIds media keys) under its heading, if any, a gallery (see
   * isGallerySection).
   */
  sections: RichText[];
  /** A new page's Page Builder widgets, in the sections of the site's design they fill (#2154). */
  widgets?: PlannedWidget[];
  /**
   * Its layout opens with a hero, whose heading is the page's own (#3653): it is made without the introduction a new
   * page takes, and Home or a starter page it goes into takes none either.
   */
  heroFirst?: true;
  /**
   * A page already here: for each of its sections (text alone), how many runs of pictures the source has before it, so
   * it takes the place of the text the import put between the same galleries (#2230).
   */
  textGaps?: number[];
  /** The picture a new page is shared with on social media, as a media key (#2230). */
  socialImage?: string;
  /** The search settings the new page is given, or that updating puts over the page's own, within the project's limits. */
  seo?: SourceSeo;
  /**
   * It was imported before and is still in the project, at `route`: skipped, or updated in place (#2276, see
   * selectPlan). `draft` is the page's own. `textNodes`: the text sections the import made that it still has, in
   * order, and `textIndex` where on the page more go, named `newTextNodes`; `introNodeId`: the introduction that shows
   * its title, while it still shows the page's own. `unread`: its text could not be read this time, and `kept`: it is
   * the Home page, which the source has as a draft; either way it is never put over the page. `galleries`: the runs of
   * galleries the import made that it still has (#2230), each its nodes in order; `textGaps`: how many of them come
   * before each of `textNodes`; `rootIds`: the page's sections as they are, which new text is placed among.
   */
  existing?: {
    draft: boolean;
    textNodes: string[];
    newTextNodes: string[];
    textIndex: number;
    introNodeId?: string;
    unread?: true;
    kept?: true;
    galleries: string[][];
    textGaps: number[];
    rootIds: string[];
  };
  notes: string[];
}

/** A setting of the old site an import can bring (#3705), with the key among the plan's `media` of a picture found. */
export type PlannedSetting = PostImportSetting & { picture?: string };

/**
 * An author profile a WordPress import credits its posts to (#4339): one of the site's directory already made from the
 * same site's user (matched by `imported`, its name and slug as the owner has them now), or one the import makes
 * (`create`), named as the old site showed them (never an email address) with the slug their old archive's address
 * spelled when it is free.
 */
export interface PlannedAuthor {
  authorId: string;
  name: string;
  slug: string;
  imported: AuthorImport;
  create?: true;
}

/** What importing does with the posts already in the project: leaves them as they are, or puts each one's source over it. */
export type ExistingPosts = 'skip' | 'update';

export interface PostImportPlan {
  source: {
    kind: ParsedSource['kind'];
    label: string;
    site?: string;
    siteKey?: string;
    dump?: true;
    postTypes?: ParsedSource['postTypes'];
    readNote?: string;
  };
  collection: { id: string; name: string; route: string; create: boolean };
  /** The collection's whole set of groupings after the import, when the import changes it. */
  taxonomies: Record<string, CollectionTaxonomy> | null;
  /**
   * The custom fields of a WordPress export's posts (#3879), as the review offers them, the ticked ones `chosen`; and
   * the fields the collection has already, which a field the import adds goes beside.
   */
  customFields?: { offers: CustomFieldOffer[]; existing: Record<string, unknown> };
  /** Every category's and tag's name by ID, as they will be: what the review shows. */
  termLabels: Record<TaxonomyId, Record<string, string>>;
  newTerms: Record<TaxonomyId, string[]>;
  /** The IDs `newTerms` are given, in the same order. */
  newTermIds: Record<TaxonomyId, string[]>;
  /** The groupings the import adds to a collection that is already there. */
  addedTaxonomies: TaxonomyId[];
  posts: PlannedPost[];
  /**
   * The author profiles the posts are credited to (#4339): those of the site's directory a WordPress import matched,
   * and those it makes. Once chosen (selectPlan), only those a post imported or updated is credited to.
   */
  authors?: PlannedAuthor[];
  /** A WordPress export's ordinary pages (#1847), or a plain website's (#4562), whichever way the posts already here go. */
  pages: PlannedPage[];
  /** A plain website's stylesheets, and the fonts and pictures they use, which the import adds to Assets (#4562). */
  siteFiles?: SourceSiteFiles;
  /**
   * The colors and fonts a plain website's stylesheets declare (#5513), placed on the site's styles: the saved styles
   * the author may apply with the import (`token.applyPreset`), and the rows the review shows.
   */
  brandTokens?: PlannedBrandTokens;
  /**
   * The old site's front page, when the import can put it on the Home page: whether this plan does, and how many
   * sections Home has already, which stay.
   */
  frontPage?: PostImportFrontPage;
  /**
   * The Home page, when this plan puts the collection's newest posts at its top (#3705): the old site's front page showed
   * its latest posts (frontPage.posts).
   */
  homePosts?: { pageId: string };
  /**
   * The old site's settings the import can bring, when its source knows them (#3705), each with whether this plan
   * brings it. A picture found is named by its key among `media` (`picture`).
   */
  settings?: PlannedSetting[];
  /** With `settings`: whether the source's posts and pages come too, or only its settings. */
  content?: boolean;
  /**
   * The imported pages that can take the place of a page the starter made, untouched since, at their old address
   * (#3097): each by `key` (the ID the page is imported as), its `title`, that `route`, the starter page's title and
   * whether this plan puts it there (`into`).
   */
  starterPages?: Array<{ key: string; title: string; route: string; starter: string; into: boolean }>;
  /** The words of the text section each page's text goes in, left empty (see pageTextProps). */
  pageText: Record<string, unknown>;
  /**
   * The words of the gallery a page's pictures go in, left empty, the longest caption its pictures take (0: none) and
   * the fewest pictures it shows; null when the design has none (see pageGalleryProps).
   */
  pageGallery: { props: Record<string, unknown>; captions: number; min: number } | null;
  /** The pictures the posts show that were found, to import as library images. */
  media: SourceMedia[];
  /** Pictures the posts show that were not found, with why, by post (and its key), and where each may be downloaded from (#2131). */
  /** One row for each place a picture goes; rows of one picture share `picture`. */
  /** The pictures left out, and the files a post or page links to that are not imported (`file`, #3876), where each goes. */
  missing: Array<{
    post: string;
    key?: string;
    picture: string;
    ref: string;
    problem: string;
    notFound?: true;
    download?: string;
    downloadFailed?: true;
    file?: true;
  }>;
  skipped: string[];
  /**
   * The old site's addresses the posts still link to, as they wrote them, each with how many posts link to it, most
   * linked first: links the new site may replace once it is published there. `to` is where an old category's or tag's
   * archive address sends visitors once the import keeps it working (archiveRedirects); `pending` while no published
   * post is filed under it, so its archive is not there yet.
   */
  oldSiteLinks: OldSiteLink[];
  /**
   * The old addresses the import keeps working for a post (its own, or one an earlier import kept), by the website's
   * route in lowercase: where each sends visitors, and whether only once that post is published. A link the posts or
   * pages keep to one of them says so (see oldSiteLinks).
   */
  postAddresses: Record<string, { to: string; pending?: true; entryId: string }>;
  /**
   * The old site's category, tag and author archive addresses (`/category/<slug>/`, `/tag/<slug>/`, `/author/<slug>/`, and
   * any other the posts link to), kept working by sending visitors to the new archive (an author's to their profile's
   * archive in the collection, #4339, or its index while it has no author archives): `pending` while no published post
   * is filed under it, or credits the author, so its archive is not there yet.
   */
  archiveRedirects: Array<{ from: string; to: string; pending?: true }>;
  /** The old site's category and tag archive addresses that can't keep working, each with the archive it would have gone to and why. */
  archiveRedirectsLost: Array<{ from: string; to: string; reason: string }>;
  /**
   * The old WordPress site's feed (`/feed/` under its installation, #3660), kept working by sending it to the website's
   * (RSS_HREF), which the website does while it has its feed: `from` as the website's route, or with `lost` as the old
   * site spelled it, with why it can't be. Absent for a Markdown folder, an import that brings no post, and an address
   * already sent to the feed. `skipped` is the route it is kept at when skipping the posts already here frees it.
   */
  feedRedirect?: { from: string; lost?: string; skipped?: string };
  /**
   * Each of those addresses (kept or lost) by its spelling in lowercase: the posts that bring its term, which importing
   * must bring for it to be kept (the old posts page's, #4102: any post or page), and whether its archive waits for a published post once the posts already here are
   * updated too (`pending` says so for skipping them). An author's (#4339) names the profile whose archive it goes to,
   * which must be credited by a post the import brings for it to be kept.
   */
  archiveSources: Record<string, { keys: string[]; updatePending?: true; authorId?: string }>;
  /** The posts that bring each lost address's term, by its spelling in lowercase, kept apart from `archiveSources`: a
   *  lost address is the old site's spelling, a kept one the website's route, and the two can read alike. */
  archiveLostSources: Record<string, string[]>;
  /**
   * The terms whose archives the texts link to (#2278), as `<grouping>\n<term ID>`, that are there once the import is
   * in, skipping the posts already here or updating them: a link to one that is not goes to the collection's index.
   */
  archiveTermsLive: { skip: string[]; update: string[] };
  /** The folder the website is published in ("/reading", or "" at the host's root), which old addresses are read under. */
  mount: string;
  /**
   * The old site's navigation menus (#3706), each link pointed at what it goes to in the project once imported, or
   * with why it can't be. Which of them stay is known only against the project the import leaves (see checkPlan).
   */
  menus?: PlannedMenu[];
  /** What stops the import. Nothing is imported while there is one. */
  problems: string[];
  /** What stops only updating the posts already in the project. */
  updateProblems: string[];
}

const lower = (s: string) => s.toLowerCase();

/**
 * An old site's address the imported text still links to, with how many posts (and pages) link to it. `to` is where
 * the import keeps it working: an old category's or tag's archive, or with `post` an imported post's new address;
 * `pending` while that is not there yet (no published post is filed under the term, or the post is a draft).
 */
export interface OldSiteLink {
  url: string;
  posts: number;
  pages?: number;
  to?: string;
  post?: true;
  pending?: true;
}

export { importedPageId };

/**
 * The path a WordPress site is installed at, from its key, as a route spells it ("" at the host's root, "/news" for
 * one at /news/), or null for one no route can spell: a part that reads as two once decoded ("a%2Fb").
 */
function homeOf(siteKey: string): string | null {
  const parts = new URL(siteKey).pathname.replace(/\/+$/, '').split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    let d = part;
    try {
      d = decodeURIComponent(part);
    } catch {
      // Left as it is: an address with it is refused, and said.
    }
    if (d.includes('/')) return null;
    decoded.push(d);
  }
  return decoded.join('/');
}

/**
 * The website's own address for an old address (`/reading/2025/12/list/`, as the old site's host spelled it), with
 * the folder the website is published in (`mount`, "/reading", or "" at the host's root) taken off, since the website
 * adds it to each of its addresses (`/2025/12/list/`); null for one outside that folder, which the website can't keep.
 */
function onWebsite(mount: string, path: string): string | null {
  if (!mount) return path;
  return path.startsWith(`${mount}/`) ? path.slice(mount.length) : null;
}

/**
 * The page address an old page address reads as: a web page's file (`/About.html`, a plain website's, #4562) is the
 * page at `/about/`, spelled as routes are, where it is wanted, its own address kept working beside it. Any other
 * address is itself.
 */
function pageAddress(at: string | null): string | null {
  return at !== null && isFileAddress(at) && /\.html?$/i.test(at) ? normalizeRoute(at.replace(/\.html?$/i, '/')) : at;
}

/** The website's own route for an old address, as routes spell it, or null for one outside `mount`. */
function websiteRoute(mount: string, path: string): string | null {
  const at = onWebsite(mount, path);
  return at === null ? null : normalizeRoute(at, { oldAddress: true });
}

/** Why an old address outside the folder the website is published in can't keep working. */
const outside = (mount: string) => `it is outside ${mount}/, where the website is published`;

/** A note saying an old address can't keep working, and why. */
const lostNote = (address: string, why: string) =>
  `Its old address (${address}) can’t keep working, because ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, '')}.`;

/**
 * The most old addresses the posts of one import keep working. The website writes two host rules for a folder's address,
 * and hosts take about 2,000 (Cloudflare Pages); each is also checked against all the others, so thousands would hold
 * the app up.
 */
export const MAX_IMPORT_REDIRECTS = 1000;
const tooMany = `an import keeps at most ${MAX_IMPORT_REDIRECTS} old addresses working`;

/** Why `at`, a Markdown post's old address (#2130), can't be spelled as one, or null. */
function unfitAddress(at: string): string | null {
  if (at === '/') return 'it is the Home page';
  const device = at.split('/').filter(Boolean).find(isDeviceName);
  if (!isFileAddress(at) && device) return `“${device}” can’t be the name of a folder on every computer`;
  if (!isFileAddress(at) && normalizeRoute(at) !== at)
    return validateRoute(at) ?? `it is not spelled as the website’s addresses are (${normalizeRoute(at)})`;
  // The website keeps its pictures and files there, under names not known until they are added.
  if (/^\/assets\//i.test(at) && isFileAddress(at)) return 'it is in the folder the website keeps its pictures and files in';
  return redirectSourceProblem(at);
}

/**
 * The author profiles a WordPress import credits its posts to (#4339), and each post's by its key: the profile of the
 * site's directory made from the same site's user (by the site's key and their user ID there), or a new one, made once
 * for each user, named as the old site showed them (SourcePost.author, never an email address), with the slug of their
 * old archive's address when it is free, else one made from the name. Two users of one name are two profiles. A post
 * whose source names no user ID, or a site the import has no key for, is credited as written instead. Users of the
 * posts new to the project take their slugs first, so skipping the posts already here never numbers one.
 */
function plannedProfiles(
  state: ProjectState,
  source: ParsedSource,
  isNew: (key: string) => boolean
): { authors: PlannedAuthor[]; byPost: Map<string, string> } {
  const byPost = new Map<string, string>();
  const site = source.kind === 'wordpress' ? source.siteKey : undefined;
  if (!site || !isWordpressSiteKey(site)) return { authors: [], byPost };
  const directory = projectAuthors(state);
  const known = new Map<string, AuthorProfile>();
  for (const a of Object.values(directory))
    if (a?.imported?.kind === 'wordpress' && a.imported.site === site) known.set(a.imported.authorId, a);
  // Each user once, with the posts by them, new posts' users first.
  const users = new Map<string, { posts: SourcePost[]; fresh: boolean }>();
  for (const p of source.posts) {
    const id = p.wordpressAuthorId;
    if (!id || !WORDPRESS_USER_ID.test(id) || (!known.has(id) && !p.author?.trim())) continue;
    const u = users.get(id) ?? { posts: [], fresh: false };
    u.posts.push(p);
    u.fresh ||= isNew(p.key);
    users.set(id, u);
  }
  const taken: Record<string, AuthorProfile> = { ...directory };
  const out: PlannedAuthor[] = [];
  for (const [id, u] of [...users].sort(([, a], [, b]) => Number(b.fresh) - Number(a.fresh))) {
    const imported: AuthorImport = { kind: 'wordpress', site, authorId: id };
    const was = known.get(id);
    if (was) {
      out.push({ authorId: was.id, name: was.name, slug: was.slug, imported });
    } else {
      const first = u.posts[0];
      const name = clip(first.author!.replace(/\s+/g, ' '), TEXT_LIMITS.authorName).text;
      let authorId = newAuthorId();
      while (Object.hasOwn(taken, authorId)) authorId = newAuthorId();
      // The old archive's slug as WordPress spelled it, read once decoded, when it is one part of an address no one has.
      let old = first.authorSlug ?? '';
      try {
        old = decodeURIComponent(old);
      } catch {
        // Kept as written.
      }
      old = old.toLowerCase();
      const slug = old && !validateSegment(old) && !authorWithSlug(taken, old) ? old : freeAuthorSlug(taken, name);
      taken[authorId] = { id: authorId, name, slug, retired: false };
      out.push({ authorId, name, slug, imported, create: true });
    }
    for (const p of u.posts) byPost.set(p.key, out[out.length - 1].authorId);
  }
  return { authors: out, byPost };
}

/** Whether a byline says more than one name written out can: several credits, or an author of the site's directory. */
const richCredits = (credits: readonly EntryAuthorCredit[]): boolean => credits.length > 1 || credits.some(isProfileCredit);

/**
 * A post's byline as its entry is credited (#4334): each name the source gives, in order (WordPress's one name read as
 * one line), as written, its line breaks spaces and cut to the longest a credit may be; a name the source says is one
 * of the site's authors credited as that author when this site has them, and as written when it does not. A name or an
 * author given again, a name that is another once cut, and any past the most an entry credits are left out, each said;
 * `altered` says the byline is not the one the source gives, which a post already here never takes over its own.
 */
function plannedCredits(state: ProjectState, p: SourcePost, notes: string[]): { credits: EntryAuthorCredit[]; altered: boolean } {
  const authors = projectAuthors(state);
  const given: SourceCredit[] = p.credits ?? (p.author ? [{ name: p.author.replace(/\s+/g, ' ') }] : []);
  const out: EntryAuthorCredit[] = [];
  // Each credit's key, with the name as the source wrote it.
  const seen = new Map<string, string>();
  const unknown: string[] = [];
  let cut = false;
  let again = 0;
  let merged = 0;
  for (const c of given) {
    const name = c.name.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
    if (c.authorId && Object.hasOwn(authors, c.authorId)) {
      if (seen.has(c.authorId)) again++;
      else {
        seen.set(c.authorId, name);
        out.push({ authorId: c.authorId });
      }
      continue;
    }
    if (!name) continue;
    if (c.authorId) unknown.push(name);
    const clipped = clip(name, TEXT_LIMITS.entryCredit);
    cut ||= clipped.cut;
    const key = `credit:${creditKey(clipped.text)}`;
    const was = seen.get(key);
    if (was === undefined) {
      seen.set(key, name);
      out.push({ credit: clipped.text });
    } else if (creditKey(was) === creditKey(name)) again++;
    else merged++;
  }
  if (cut) notes.push('Its author’s name was shortened to 80 characters.');
  if (unknown.length)
    notes.push(
      unknown.length === 1
        ? `“${clip(unknown[0], 80).text}” is credited as written: this site has no author profile the file names for them.`
        : `${unknown.length} names are credited as written: this site has no author profiles the file names for them.`
    );
  if (again) notes.push(`Its byline gives ${again === 1 ? 'a name' : `${again} names`} it already gave: each is credited once.`);
  if (merged)
    notes.push(
      `${merged === 1 ? 'A name in its byline is' : `${merged} names in its byline are`} the same as another once shortened to 80 characters: only the first is credited.`
    );
  const over = out.length > MAX_ENTRY_AUTHORS;
  if (over) {
    notes.push(`Its byline gives ${out.length} names, more than a post credits: the first ${MAX_ENTRY_AUTHORS} are credited.`);
    out.length = MAX_ENTRY_AUTHORS;
  }
  return { credits: out, altered: again > 0 || merged > 0 || over };
}

/** Text cut to `max` characters at a word, ending in an ellipsis when it was cut. */
function clip(text: string, max: number): { text: string; cut: boolean } {
  const t = text.trim();
  if (t.length <= max) return { text: t, cut: false };
  const at = t.lastIndexOf(' ', max - 1);
  let end = at > max / 2 ? at : max - 1;
  // Never half of a character written in two code units (an emoji).
  if (/[\uD800-\uDBFF]/.test(t[end - 1] ?? '')) end--;
  return { text: `${t.slice(0, end).trimEnd()}…`, cut: true };
}

/** A post's or page's search settings within the project's limits, each one shortened said in `notes`. */
function plannedSeo(from: SourceSeo, notes: string[]): SourceSeo {
  const seoTitle = from.title ? clip(from.title, TEXT_LIMITS.seoTitle) : undefined;
  if (seoTitle?.cut) notes.push(`Its search title was shortened to ${TEXT_LIMITS.seoTitle} characters.`);
  const description = from.description ? clip(from.description, TEXT_LIMITS.pageDescription) : undefined;
  if (description?.cut) notes.push(`Its search description was shortened to ${TEXT_LIMITS.pageDescription} characters.`);
  return {
    ...(seoTitle ? { title: seoTitle.text } : {}),
    ...(description ? { description: description.text } : {}),
    ...(from.canonical !== undefined ? { canonical: from.canonical } : {}),
    ...(from.noindex !== undefined ? { noindex: from.noindex } : {})
  };
}

/** Whether `seo` gives a new post or page anything: a canonical address naming its own, or listing it, gives nothing new. */
export const bringsSeo = (seo: SourceSeo | undefined) => !!(seo && (seo.title || seo.description || seo.canonical || seo.noindex));

/**
 * The search settings `seo` gives, as the fields of an `entry.create`, `entry.update` or `page.update`. With `resets`
 * (updating a post or page already here, #2276), a canonical address naming its own and listing it put back the
 * project's defaults over any it has.
 */
function seoFields(seo: SourceSeo | undefined, resets = false): Record<string, unknown> {
  const canonical = seo?.canonical !== undefined && (seo.canonical || resets);
  const noindex = seo?.noindex !== undefined && (seo.noindex || resets);
  return {
    ...(seo?.title ? { seoTitle: seo.title } : {}),
    ...(seo?.description ? { description: seo.description } : {}),
    ...(canonical ? { canonical: seo!.canonical } : {}),
    ...(noindex ? { noindex: seo!.noindex } : {})
  };
}

/** Why an old address something already holds can't keep working for an imported post. */
function heldBy(o: RouteOwner): string {
  return o.kind === 'redirect' ? `it is already ${o.label}` : `it is the address of ${o.label}`;
}

/**
 * The entries of collection `collectionId` that `source`'s posts were imported as before (#1519), by post key: one keeping
 * the WordPress post's ID on the same site, else one at the post's old address (its own, or one kept for it) that came
 * from no other site and no other post of it. Each entry is one post's at most. A Markdown folder's posts are known by
 * their files (#2241): an entry imported from the same file of the same folder, never one only at the same address.
 */
function alreadyImported(state: ProjectState, source: ParsedSource, route: string, collectionId: string): Map<string, EntryDoc> {
  const out = new Map<string, EntryDoc>();
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  if (!c) return out;
  if (source.kind === 'markdown') {
    const folder = source.folder;
    const byFile = new Map<string, EntryDoc>();
    for (const e of Object.values(c.entries))
      if (e.imported?.kind === 'markdown' && e.imported.folder === folder && !byFile.has(e.imported.file)) byFile.set(e.imported.file, e);
    for (const p of source.posts) {
      const e = byFile.get(p.from);
      if (e) {
        out.set(p.key, e);
        byFile.delete(p.from);
      }
    }
    return out;
  }
  const site = source.siteKey;
  const byPost = new Map<string, EntryDoc>();
  const byAddress = new Map<string, EntryDoc>();
  // Only an entry imported from the same site is known again, by its post's ID, else by its address or an old address
  // kept for it: a post written in the project, or an old address an author pointed at one, says nothing of where it
  // came from.
  const same = (e: EntryDoc | undefined): e is EntryDoc & { imported: { kind: 'wordpress' } } =>
    !!site && e?.imported?.kind === 'wordpress' && e.imported.site === site;
  for (const e of Object.values(c.entries)) {
    if (!same(e)) continue;
    byPost.set(e.imported.postId, e);
    if (hasDetailPages(c.settings)) byAddress.set(lower(`${route}${e.slug}/`), e);
  }
  for (const r of redirectRecords(state)) {
    const e = r.entryId !== undefined && Object.hasOwn(c.entries, r.entryId) ? c.entries[r.entryId] : undefined;
    if (same(e)) byAddress.set(lower(r.from), e);
  }
  const mount = siteMount(state.site);
  const claimed = new Set<string>();
  const claim = (key: string, e: EntryDoc | undefined) => {
    if (!e || claimed.has(e.id)) return;
    claimed.add(e.id);
    out.set(key, e);
  };
  // Every post known by its ID first, so a post known only by an address never takes the entry of one known by its ID.
  if (site) for (const p of source.posts) if (p.postId) claim(p.key, byPost.get(p.postId));
  for (const p of source.posts) {
    if (out.has(p.key) || !p.oldPath) continue;
    // An address another post of the site, known by its ID, had before is no sign of this one.
    const at = onWebsite(mount, p.oldPath);
    if (!p.postId && at) claim(p.key, byAddress.get(lower(at)));
  }
  return out;
}

/** Where a new entry made from post `p` of `source` says it came from, so a later import of the source knows it. */
function importedFrom(source: ParsedSource, p: SourcePost, address?: string): { imported?: EntryImport } {
  // With the address the source had it at, when that is its own on the website: a move keeps it working (#3093).
  const at = address !== undefined ? { address: lower(address) } : {};
  if (source.kind === 'markdown' && source.folder) return { imported: { kind: 'markdown', folder: source.folder, file: p.from, ...at } };
  return p.postId && source.siteKey ? { imported: { kind: 'wordpress', site: source.siteKey, postId: p.postId, ...at } } : {};
}

/**
 * The project's pages as the reader links to them, by ID. A WordPress page that filled Home (#2155) is there by the ID
 * the reader knows it by too, so a later export's link to it goes to Home.
 */
export function readerPages(state: ProjectState): RichPages {
  const out: RichPages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
  for (const p of Object.values(state.pages))
    if (p.importedFrom && !Object.hasOwn(out, p.importedFrom)) out[p.importedFrom] = { id: p.id, route: p.route };
  return out;
}

/**
 * The posts of `state` imported before, for the reader to link to (see KnownPosts): in every collection whose entries
 * have pages to link to, those of `collectionId` (the one imported into; null: Posts) first, so a post imported into
 * two collections is linked to in this one.
 */
export function knownPosts(state: ProjectState, collectionId: string | null = null): KnownPosts {
  const out: KnownPosts = { ids: {}, paths: {}, mount: siteMount(state.site), here: { posts: {}, files: {} } };
  const origin = (e: EntryDoc | undefined) =>
    e?.imported?.kind === 'wordpress' && typeof e.imported.site === 'string' && typeof e.imported.postId === 'string'
      ? e.imported
      : undefined;
  const into = collectionId ?? POSTS_COLLECTION_ID;
  const collections = Object.values(state.collections)
    .filter((c) => hasDetailPages(c.settings))
    .sort((a, b) => Number(b.settings.id === into) - Number(a.settings.id === into));
  for (const c of collections)
    for (const e of Object.values(c.entries)) {
      const from = origin(e);
      if (!from) continue;
      const ids = Object.hasOwn(out.ids, from.site) ? out.ids[from.site] : (out.ids[from.site] = {});
      if (!Object.hasOwn(ids, from.postId)) ids[from.postId] = e.id;
    }
  // An old address kept for an imported post goes to that post's copy in the collection imported into, as its ID does,
  // whichever copy the address was kept for.
  const records = redirectRecords(state);
  for (const c of collections)
    for (const r of records) {
      const from = r.entryId !== undefined && Object.hasOwn(c.entries, r.entryId) ? origin(c.entries[r.entryId]) : undefined;
      if (from && !Object.hasOwn(out.paths, lower(r.from)))
        out.paths[lower(r.from)] = { entryId: out.ids[from.site]?.[from.postId] ?? r.entryId!, site: from.site };
    }
  // What the collection imported into holds of each source, known again as alreadyImported knows it (#3652).
  const target = Object.hasOwn(state.collections, into) ? state.collections[into] : undefined;
  for (const e of Object.values(target?.entries ?? {})) {
    const i = e.imported;
    if (i?.kind === 'wordpress' && typeof i.site === 'string' && typeof i.postId === 'string')
      (Object.hasOwn(out.here.posts, i.site) ? out.here.posts[i.site] : (out.here.posts[i.site] = [])).push(i.postId);
    else if (i?.kind === 'markdown' && typeof i.folder === 'string' && typeof i.file === 'string')
      (Object.hasOwn(out.here.files, i.folder) ? out.here.files[i.folder] : (out.here.files[i.folder] = [])).push(i.file);
  }
  return out;
}

/**
 * The part of `plan` that importing with `existing` brings: every new post, and with `update` the posts already in the
 * project too (but one whose text could not be read). Skipping them leaves out the pictures, categories, tags and
 * missing pictures only they would have brought. A plan with no post already here is returned as it is.
 */
export function selectPlan(plan: PostImportPlan, existing: ExistingPosts): PostImportPlan {
  if (!plan.posts.some((p) => p.existing) && !plan.pages.some((p) => p.existing)) return plan;
  const posts = plan.posts.filter((p) => !p.existing || (existing === 'update' && !p.existing.unread));
  // The author profiles a post imported or updated is credited to (#4339): one only a post left as it is names is not made.
  const credited = new Set(
    posts.flatMap((p) => (p.existing?.keepCredits ? [] : (p.credits ?? []).filter(isProfileCredit).map((c) => c.authorId)))
  );
  const authors = plan.authors?.filter((a) => credited.has(a.authorId));
  // The pages already here are updated with the posts (#2276), but one whose text could not be read.
  const pages = plan.pages.filter((p) => !p.existing || (existing === 'update' && !p.existing.unread && !p.existing.kept));
  const keys = new Set(posts.map((p) => p.key));
  const used = new Set<string>();
  for (const p of posts) {
    if (p.featured) used.add(p.featured);
    if (p.socialImage) used.add(p.socialImage);
    for (const b of p.body) if (isImageBlock(b)) used.add(b.assetId);
    for (const k of fileLinks(p.body)) used.add(k);
  }
  // The new pages' pictures come in whichever way the posts go, and the files every page's text links to.
  for (const k of pagePictures(pages)) used.add(k);
  for (const p of pages) for (const k of pageFileLinks(p)) used.add(k);
  // The settings' pictures too (#3705).
  for (const k of settingPictures(plan)) used.add(k);
  const pageKeys = new Set(pages.map((p) => p.key));
  let { taxonomies, newTerms, newTermIds } = plan;
  if (taxonomies && plan.posts.some((p) => !keys.has(p.key))) {
    const assigned = new Set(
      posts.flatMap((p) => Object.entries(p.terms).flatMap(([tax, ids]) => (ids ?? []).map((id) => `${tax}:${id}`)))
    );
    const kept = structuredClone(taxonomies);
    newTerms = { categories: [], tags: [] };
    newTermIds = { categories: [], tags: [] };
    for (const tax of Object.keys(TAXONOMIES) as TaxonomyId[]) {
      plan.newTermIds[tax].forEach((id, i) => {
        if (assigned.has(`${tax}:${id}`)) {
          newTerms[tax].push(plan.newTerms[tax][i]);
          newTermIds[tax].push(id);
        } else if (kept[tax]) delete kept[tax].terms[id];
      });
    }
    const added = plan.addedTaxonomies.filter((tax) => kept[tax] && Object.keys(kept[tax].terms).length);
    for (const tax of plan.addedTaxonomies) if (!added.includes(tax)) delete kept[tax];
    taxonomies = plan.collection.create || added.length || newTerms.categories.length || newTerms.tags.length ? kept : null;
  }
  // The category and tag archives kept working for a term a post imported brings (one only a post left out brings is
  // not there to send visitors to), each waiting for a published post as the posts imported leave it.
  // A post's or page's key: the old posts page's address is kept with any of either (#4102).
  const bringing = (k: string) => keys.has(k) || pageKeys.has(k);
  // An author's old archive address only while a post the import brings credits the profile it goes to (#4339).
  // A profile already in the directory is there either way; a new one only when this choice makes it.
  const made = new Set((authors ?? []).map((a) => a.authorId));
  const unmade = new Set((plan.authors ?? []).flatMap((a) => (a.create && !made.has(a.authorId) ? [a.authorId] : [])));
  const brought = (from: string) => {
    const source = plan.archiveSources[lower(from)];
    return (source?.keys ?? []).some(bringing) && !(source?.authorId && unmade.has(source.authorId));
  };
  const archiveRedirects = plan.archiveRedirects.flatMap((r) => {
    if (!brought(r.from)) return [];
    const pending = existing === 'update' ? !!plan.archiveSources[lower(r.from)]?.updatePending : !!r.pending;
    return [{ from: r.from, to: r.to, ...(pending ? { pending: true as const } : {}) }];
  });
  const archiveRedirectsLost = plan.archiveRedirectsLost.filter((r) => (plan.archiveLostSources[lower(r.from)] ?? []).some(bringing));
  // The old site's links of the posts imported, each saying where it is sent when it is one of those.
  const sent = new Map(archiveRedirects.map((r) => [lower(r.from), r]));
  const home = plan.source.kind === 'wordpress' && plan.source.siteKey ? homeOf(plan.source.siteKey) : null;
  // Updating a published post already here into a draft leaves its old addresses waiting until it is published again,
  // and publishing a draft already here sets them working (#2276).
  const updated = existing === 'update' ? posts.filter((p) => p.existing) : [];
  const drafted = new Set(updated.flatMap((p) => (p.draft && !p.existing!.draft ? [p.entryId] : [])));
  const published = new Set(updated.flatMap((p) => (!p.draft && p.existing!.draft ? [p.entryId] : [])));
  // A post already here keeps a new old address only when it is updated.
  const unkept = new Set(
    existing === 'update'
      ? []
      : plan.posts.flatMap((p) =>
          p.existing ? [...(p.redirectFrom ? [p.redirectFrom] : []), ...(p.addressRedirects ?? [])].map(lower) : []
        )
  );
  const postAddresses = Object.fromEntries(
    Object.entries(plan.postAddresses).flatMap(([at, a]) => {
      if (unkept.has(at)) return [];
      if (drafted.has(a.entryId)) return [[at, { ...a, pending: true as const }]];
      if (published.has(a.entryId)) return [[at, { to: a.to, entryId: a.entryId }]];
      return [[at, a]];
    })
  );
  const oldSiteLinks = plan.source.site
    ? linksToOldSite(posts, pages, plan.source.site, postAddresses, plan.mount).map((l) => {
        // One of the archive addresses kept, whatever folder the old site's settings put it in.
        const old = home !== null ? oldAddressOf(l.url, plan.mount) : null;
        const from = old ? websiteRoute(plan.mount, old) : null;
        const r = from ? sent.get(lower(from)) : undefined;
        return r ? { ...l, to: r.to, ...(r.pending ? { pending: true as const } : {}) } : l;
      })
    : [];
  const { authors: _authors, ...rest } = plan;
  return {
    ...rest,
    ...(authors?.length ? { authors } : {}),
    taxonomies,
    newTerms,
    newTermIds,
    postAddresses,
    media: plan.media.filter((m) => used.has(m.key)),
    missing: plan.missing.filter((m) => m.key === undefined || keys.has(m.key) || pageKeys.has(m.key)),
    oldSiteLinks,
    archiveRedirects,
    archiveRedirectsLost,
    // The feed lists the posts: an import that brings none keeps no feed address for them.
    feedRedirect: !posts.length
      ? undefined
      : existing === 'skip' && plan.feedRedirect?.skipped
        ? { from: plan.feedRedirect.skipped }
        : plan.feedRedirect,
    ...termLinksFor(plan, posts, pages, existing),
    problems: existing === 'update' ? [...plan.problems, ...plan.updateProblems] : [...plan.problems],
    updateProblems: []
  };
}

/**
 * The posts and pages of a plan chosen with `existing`, each text's link to a term's archive the website has not got
 * then going to the collection's index instead (#2278).
 */
function termLinksFor(
  plan: PostImportPlan,
  posts: PlannedPost[],
  pages: PlannedPage[],
  existing: ExistingPosts
): { posts: PlannedPost[]; pages: PlannedPage[] } {
  // A term's by its grouping and ID; an author's archive (#4339) by its profile.
  const key = (l: LinkValue) => (l.term ? `${l.term.taxonomy}\n${l.term.id}` : `@author\n${l.authorId}`);
  const live = new Set(existing === 'update' ? plan.archiveTermsLive.update : plan.archiveTermsLive.skip);
  const all = new Set([...plan.archiveTermsLive.skip, ...plan.archiveTermsLive.update]);
  if ([...all].every((k) => live.has(k))) return { posts, pages };
  const settle = (b: RichBlock) =>
    mapRuns(b, (run) =>
      run.map((s) => {
        const l = s.link;
        if (l?.type !== 'collection' || !(l.term || l.authorId) || l.target !== plan.collection.id || !all.has(key(l)) || live.has(key(l)))
          return s;
        return { ...s, link: { type: 'collection', target: l.target, ...(l.newTab ? { newTab: true } : {}) } };
      })
    );
  return {
    posts: posts.map((p) => ({ ...p, body: p.body.map(settle) })),
    pages: pages.map((p) => ({ ...p, sections: p.sections.map((section) => section.map(settle)) }))
  };
}

/** What a value of each kind of custom field is, as a note saying one wasn't names it (#3879). */
const FIELD_KINDS: Record<CustomFieldOffer['type'], string> = {
  string: 'text',
  number: 'a number',
  boolean: 'yes or no',
  date: 'a date',
  link: 'a web address'
};

/**
 * Plans `source` into `state`'s collection `collectionId` (absent or null: Posts, made when the project has none; one
 * named must be a collection of articles the project has, edited here rather than synced). Never changes `state`. With
 * `consume`, each post's text as read is let go of once its own is planned (`source` is then the plan's to spend): a
 * read's posts and their plan are never both held whole. With `check: false`, what the engine would refuse is left
 * for checkPlan to find, against the same state.
 */
export function planPostImport(
  state: ProjectState,
  source: ParsedSource,
  today = todayDate(),
  opts: {
    consume?: boolean;
    check?: boolean;
    collectionId?: string | null;
    /** The old site's front page goes on the Home page, below its sections (`home`) or in their place (`replace`, #5311). */
    frontPage?: 'home' | 'replace';
    replaceStarter?: readonly string[];
    customFields?: readonly string[];
    settings?: readonly PostImportSettingKey[];
    content?: boolean;
  } = {}
): PostImportPlan {
  const problems: string[] = [];
  // A source that knows its site's settings can bring them alone (#3705): its posts and pages are then left out.
  const content = !source.settings || opts.content !== false;
  if (!content) source = withoutContent(source);
  const collectionId = opts.collectionId ?? POSTS_COLLECTION_ID;
  const existing = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const route = existing?.settings.route ?? PRESET_ROUTE;
  const name = existing?.settings.name ?? 'Posts';
  const owners = routeOwners(state);
  const taken = new Map(owners.map((o) => [lower(o.route), o]));
  // Old addresses are the old site's, from its host's root; the website's are under the folder it is published in.
  const mount = siteMount(state.site);
  // The folder the old WordPress site was installed in ("/cafe"), which its pages' routes leave off (#4102): a Markdown
  // folder names none.
  const home = source.kind === 'wordpress' && source.siteKey ? homeOf(source.siteKey) : null;
  /** A page's old address on the website, which it keeps working, or null for one outside the website's folder. */
  const oldAt = (p: SourcePage) => (p.oldPath ? onWebsite(mount, p.oldPath) : null);
  // The address a page is given here: its old one with the folder the WordPress site was installed in taken off
  // (#4102), so `/cafe/about/` is `/about/` and its old address is sent there. One outside that folder, or from a site
  // at the host's root, is its old address on the website, as before.
  const addressOf = (p: SourcePage) => (home && p.oldPath?.startsWith(`${home}/`) ? p.oldPath.slice(home.length) : oldAt(p));
  // The page address that reads as (a plain website's page file `/about.html` is the page at `/about/`).
  const routeAt = (p: SourcePage) => pageAddress(addressOf(p));
  // A new Posts collection has an archive at its address; an existing one, only when it says so.
  const archived = !existing || hasArchivePages(existing.settings);
  // The folders its archive pages are in: the built-in ones, and its own groupings' (see archiveFolders).
  const folders = archiveFolders(existing?.settings);
  const target = postImportTargetProblem(state, opts.collectionId ?? null);
  // An export of pages alone makes no collection, and needs none (#1847): only posts need one they can go into.
  const withPosts = source.posts.length > 0;
  const pagesIn = source.pages ?? [];
  if (target && (withPosts || (!pagesIn.length && !source.settings))) problems.push(target);
  if (!existing && !target && withPosts) {
    const holder =
      taken.get(lower(route))?.label ??
      owners.find((o) => underArchiveFolder(route, o.route, folders))?.label ??
      archiveRouteOwner(state, route)?.label;
    if (holder) problems.push(`The posts would go to ${route}, which is the address of ${holder}. Move that first, then import again.`);
    if (Object.keys(state.collections).length >= 20)
      problems.push('The project already has as many collections as it can, and it has no Posts collection to import into.');
  }

  // Categories and tags: the collection's own, then any the posts bring.
  const taxonomies: Record<string, CollectionTaxonomy> = structuredClone(existing?.settings.taxonomies ?? {});
  const already = alreadyImported(state, source, route, collectionId);
  const skipped = [...source.skipped];
  const addedTaxonomies: TaxonomyId[] = [];
  let taxChanged = !existing && withPosts;
  // Room for a grouping goes to one the new posts bring before one only a post already here would.
  const wants = (id: TaxonomyId, fresh: boolean) =>
    source.posts.some((p) => already.has(p.key) !== fresh && (id === 'categories' ? p.categories : p.tags).length);
  const grouping = (Object.keys(TAXONOMIES) as TaxonomyId[]).sort((a, b) =>
    already.size ? Number(!wants(a, true)) - Number(!wants(b, true)) : 0
  );
  for (const id of withPosts ? grouping : []) {
    const wanted = wants(id, true) || wants(id, false);
    if (!Object.hasOwn(taxonomies, id) && (wanted || !existing)) {
      if (Object.keys(taxonomies).length >= MAX_TAXONOMIES) {
        if (wanted)
          skipped.push(
            `The posts’ ${id}: the ${name} collection has as many groupings as it can, so it has no room for ${TAXONOMIES[id]}.`
          );
        continue;
      }
      taxonomies[id] = { label: TAXONOMIES[id], terms: {} };
      if (existing) addedTaxonomies.push(id);
      taxChanged = true;
    }
  }
  const newTerms: Record<TaxonomyId, string[]> = { categories: [], tags: [] };
  const newTermIds: Record<TaxonomyId, string[]> = { categories: [], tags: [] };
  // Terms by their name, any case: one lookup each, however many the posts bring.
  const byLabel = new Map(
    Object.keys(TAXONOMIES).map((tax) => [
      tax,
      new Map(Object.entries(taxonomies[tax]?.terms ?? {}).map(([id, v]) => [lower(v.label), id]))
    ])
  );
  /** New terms past the most a grouping takes: counted for the reason the import stops, never added. */
  const over: Record<TaxonomyId, Set<string>> = { categories: new Set(), tags: new Set() };
  const termId = (tax: TaxonomyId, term: SourceTerm): string | null => {
    const t = taxonomies[tax];
    if (!t) return null;
    // Cut at 80 characters, never at a word: two names that differ before then stay two terms.
    const label = term.label.trim().slice(0, 80).trim();
    const index = byLabel.get(tax)!;
    const found = index.get(lower(label));
    if (found) return found;
    if (index.size >= MAX_TERMS) {
      over[tax].add(lower(label));
      return null;
    }
    // A device's name ("aux"), which no ID can be, is numbered, as a name the collection has already is.
    const named = [term.slug && isTermId(lower(term.slug)) ? lower(term.slug) : '', slugify(label).slice(0, 50)];
    const stem =
      named.find((x) => x && isTermId(x)) ||
      [term.slug ? lower(term.slug) : '', slugify(label).slice(0, 50)].find((x) => x && isDeviceName(x)) ||
      'term';
    let id = stem;
    for (let n = 2; Object.hasOwn(t.terms, id) || !isTermId(id); n++) id = `${stem.slice(0, 50)}-${n}`;
    t.terms[id] = { label };
    index.set(lower(label), id);
    newTerms[tax].push(label);
    newTermIds[tax].push(id);
    taxChanged = true;
    return id;
  };

  const media = new Map(source.media.map((m) => [m.key, m]));
  /** Where the pictures were looked for, as the notes say it. */
  const picturesIn = source.pictures.place;
  const used = new Set<string>();
  const missing: PostImportPlan['missing'] = [];
  /**
   * A file (#3876) post or page `item` links to: imported with it, or named in `missing` once for each that links to it
   * when it can't be, its link keeping its old address.
   */
  const filesNamed = new Set<string>();
  const fileUsed = (item: { title: string; key: string }, key: string) => {
    used.add(key);
    const m = media.get(key);
    if (m?.path || filesNamed.has(`${item.key}\n${key}`)) return;
    filesNamed.add(`${item.key}\n${key}`);
    missing.push(missingRow(item, key, m));
  };
  const entryIds = new Map<string, string>();
  const ids = new Set<string>();
  for (const p of source.posts) {
    const e = already.get(p.key);
    if (e) {
      entryIds.set(p.key, e.id);
      continue;
    }
    let id = newId('en', 10);
    while (ids.has(id) || findEntry(state, id)) id = newId('en', 10);
    ids.add(id);
    entryIds.set(p.key, id);
  }
  // The WordPress users the posts are by, each one profile of the site's directory (#4339).
  const { authors: plannedAuthors, byPost: authorOf } = plannedProfiles(state, source, (key) => !already.has(key));

  // The pages' IDs (#1847), before any address is planned.
  const textSection = pagesIn.length ? pageTextProps(state) : null;
  const gallerySection = textSection ? pageGalleryProps(state) : null;
  const headingMax = textSection ? pageTextHeadingMax(state) : null;
  if (pagesIn.length && !textSection)
    skipped.push(
      `${pagesIn.length === 1 ? 'A page' : `${pagesIn.length} pages`}: the site’s design has no text section to hold ${pagesIn.length === 1 ? 'its' : 'their'} text.`
    );
  const sourcePages = textSection ? pagesIn : [];
  const pageIds = new Map<string, string>();
  /**
   * Whether page `p`'s block-editor layouts (#3874) come as its text: when, as sections of their own, they would part its
   * text so that some of it is left out, where read as text it all fits.
   */
  const blocksAsText = (p: SourcePage) => {
    if (!p.widgets?.some((w) => w.blocks)) return false;
    const cut = (asText: boolean) =>
      planPageText(
        p,
        pageIds,
        entryIds,
        [],
        gallerySection ? { media, missing: [], picturesIn, ...gallerySection } : null,
        false,
        widgetPlacer(state, p, media, [], picturesIn),
        headingMax,
        asText
      ).cut;
    return cut(false) && !cut(true);
  };
  // A page imported before, still in the project, is left as it is: links to it go to it where it now is.
  const pagesHere = new Set<string>();
  // The pages an earlier import filled that have an ID of their own (Home), by the ID the import knows them by.
  const filled = new Map(Object.values(state.pages).flatMap((x) => (x.importedFrom ? [[x.importedFrom, x.id] as const] : [])));
  // A WordPress page by its site and ID; a plain website's page by its folder and file (#4562).
  const wordpressId = (p: SourcePage) =>
    source.kind !== 'markdown' && source.siteKey && p.postId ? importedPageId(source.siteKey, p.postId) : null;
  for (const p of sourcePages) {
    const own = wordpressId(p);
    const known = own && !Object.hasOwn(state.pages, own) ? (filled.get(own) ?? own) : own;
    if (known && Object.hasOwn(state.pages, known)) pagesHere.add(p.key);
    let id = known ?? newId('pg', 10);
    while (!known && (Object.hasOwn(state.pages, id) || [...pageIds.values()].includes(id))) id = newId('pg', 10);
    pageIds.set(p.key, id);
  }
  // The old site's front page can fill the Home page (#2155): a new one, published, wherever the old site was installed
  // and the website is published (#4102), while no other imported page has filled Home, and Home holds no section a later update would take for the import's.
  const homePage = state.pages[state.site.homePageId];
  // The front page's text as the page would have it, read once for each page that may be it.
  const frontTexts = new Map<string, ReturnType<typeof planPageText>>();
  const frontText = (p: (typeof sourcePages)[number]) => {
    let t = frontTexts.get(p.key);
    if (!t) {
      t = planPageText(
        p,
        pageIds,
        entryIds,
        [],
        gallerySection ? { media, missing: [], picturesIn, ...gallerySection } : null,
        false,
        widgetPlacer(state, p, media, [], picturesIn),
        null,
        blocksAsText(p)
      );
      frontTexts.set(p.key, t);
    }
    return t;
  };
  const front =
    homePage &&
    !homePage.importedFrom &&
    !homePage.id.startsWith('pg_wp') &&
    ![...pageIds.values()].includes(homePage.id) &&
    !Object.keys(homePage.nodes).some((id) => IMPORTED_NODE.test(id))
      ? sourcePages.find(
          (p) => p.frontPage && !p.draft && !p.unread && !pagesHere.has(p.key) && wordpressId(p) && p.oldPath && !frontText(p).cut
        )
      : undefined;
  // Whether it brings words to the page, in its text or its widgets: a body of shortcodes alone brings none, and one of
  // pictures alone may bring none once they are read for the import.
  const frontFills =
    !!front && (frontText(front).sections.some((s) => richTextToPlain(s).trim() !== '') || frontText(front).widgets.length > 0);
  const intoHome = opts.frontPage ? front : undefined;
  if (intoHome) pageIds.set(intoHome.key, homePage!.id);
  // Its text can take the place of Home's sections rather than go below them (#5311): while it brings something to put
  // there, Home has sections, none of them locked, and no link leads to one of them (it would lose its place once they go).
  const homeReplaceable =
    !!front &&
    frontFills &&
    homePage!.rootIds.length > 0 &&
    !hasLocks(homePage) &&
    !pageLinkUses(state, homePage!.id).some((u) => !!u.link.anchor);
  const homeReplaced = intoHome && opts.frontPage === 'replace' && homeReplaceable ? [...homePage!.rootIds] : undefined;
  // The sections Home keeps under the import.
  const homeKept = homeReplaced ? 0 : (homePage?.rootIds.length ?? 0);
  // The old site's front page showed its latest posts (#3705): Home can show the collection's newest at its top, once
  // the collection is there, unless it shows them already.
  const postsHome =
    !front &&
    source.settings?.front === 'posts' &&
    homePage &&
    !target &&
    (existing || withPosts) &&
    homeShowsPosts(state, collectionId) === false;
  const homePosts = postsHome && opts.frontPage === 'home' ? { pageId: homePage.id } : undefined;
  // A new page whose old address is that of a page the starter made, untouched since, can take its place (#3097): its
  // ID, so the menus and buttons linking to it lead to the import, at the same address. Only a page that is published
  // there and the only one of the export with that address, and never over Home or a page anyone has changed.
  // The new posts' old addresses, which a page's new address never takes: each is kept working for its post.
  const postsOld = new Set(
    source.posts
      .flatMap((p) => (already.has(p.key) ? [] : [...(p.oldPath ? [p.oldPath] : []), ...(p.oldAddresses ?? [])]))
      .flatMap((old) => {
        const at = onWebsite(mount, old);
        return at ? [lower(at)] : [];
      })
  );
  // And the new pages' (#4102): one given an address other than its old one, with the folder the old site was installed
  // in taken off, never takes another page's or post's old address, which is kept working for that one.
  // Those of the pages and posts already here too, which updating them keeps, and the old posts page's, kept for the
  // collection's index.
  const onSite = (old: string | undefined) => {
    const at = old ? onWebsite(mount, old) : null;
    return at ? [lower(at)] : [];
  };
  const pagesOld = new Set([
    ...sourcePages.flatMap((p) => onSite(p.oldPath)),
    ...source.posts.flatMap((p) => (already.has(p.key) ? [p.oldPath, ...(p.oldAddresses ?? [])].flatMap(onSite) : [])),
    ...onSite(source.postsPage?.oldPath)
  ]);
  const othersOld = (p: SourcePage, r: string) => lower(r) !== lower(oldAt(p) ?? '') && (postsOld.has(lower(r)) || pagesOld.has(lower(r)));
  // A page's own address (a folder's page at `/about/`) claims it before a page file's (`/about.html`) made into it.
  const claims = new Map<string, { own: number; made: number }>();
  for (const p of sourcePages) {
    const at = !pagesHere.has(p.key) && p !== intoHome ? routeAt(p) : null;
    if (!at) continue;
    const c = claims.get(lower(at)) ?? { own: 0, made: 0 };
    if (at === oldAt(p)) c.own++;
    else c.made++;
    claims.set(lower(at), c);
  }
  const soleClaim = (was: string, at: string) => {
    const c = claims.get(lower(at));
    return !!c && (at === was ? c.own === 1 : c.own === 0 && c.made === 1);
  };
  // Exported before as a page of its own (and since undone), it keeps its own ID, so the addresses it had come back.
  const exported = new Set(state.published?.pages && typeof state.published.pages === 'object' ? Object.values(state.published.pages) : []);
  const starterOffers = sourcePages.flatMap((p) => {
    const id = wordpressId(p);
    if (!id || pagesHere.has(p.key) || p === intoHome || p.draft || p.unread || !p.oldPath || exported.has(id)) return [];
    // At the address it is given here (#4102): its old one, sent on to it, when the old site was in a folder of its own.
    const was = onWebsite(mount, p.oldPath);
    const at = routeAt(p);
    const held = at ? taken.get(lower(at)) : undefined;
    // Spelled as the starter page's address is, so the address the old site had is the one the website keeps.
    if (
      !at ||
      at === '/' ||
      !soleClaim(was ?? '', at) ||
      othersOld(p, at) ||
      held?.kind !== 'page' ||
      held.route !== at ||
      [...pageIds.values()].includes(held.pageId) ||
      !isUntouchedStarterPage(state, held.pageId)
    )
      return [];
    // A link to one of its sections would lose its place once they go.
    if (pageLinkUses(state, held.pageId).some((u) => !!u.link.anchor)) return [];
    // Its text cut short would make it a draft, which can't stand where a published page did.
    if (
      planPageText(
        p,
        pageIds,
        entryIds,
        [],
        gallerySection ? { media, missing: [], picturesIn, ...gallerySection } : null,
        false,
        widgetPlacer(state, p, media, [], picturesIn),
        null,
        blocksAsText(p)
      ).cut
    )
      return [];
    // Known by the imported page and the starter page both: a choice made for one starter page never falls to another.
    return [{ p, id, key: `${id}>${held.pageId}`, starter: state.pages[held.pageId] }];
  });
  const chosenStarters = new Set(opts.replaceStarter ?? []);
  const replacing = new Map(starterOffers.filter((o) => chosenStarters.has(o.key)).map((o) => [o.p.key, o.starter]));
  for (const [k, starter] of replacing) pageIds.set(k, starter.id);
  // A page imported before and undone takes its ID back, and with it the addresses an export delivered for it, which
  // the website keeps working for it again (see addressesLeft): they are held as the page's own old addresses.
  const recorded = state.published?.pages;
  if (recorded && typeof recorded === 'object')
    for (const p of sourcePages) {
      const id = pageIds.get(p.key)!;
      if (pagesHere.has(p.key) || p === intoHome || replacing.has(p.key)) continue;
      for (const [from, owner] of Object.entries(recorded)) {
        // Only one the website would keep again: an address it can have, that the author has not let go of.
        if (owner !== id || taken.has(lower(from)) || from === '/' || validateRoute(from) || isDroppedAddress(state, from, { pageId: id }))
          continue;
        taken.set(lower(from), { kind: 'redirect', route: from, pageId: id, label: `the old address of “${clip(p.title, 200).text}”` });
      }
    }
  /** Whether `r` is held by an address an export delivered for page `id`, which that page takes back. */
  const ownAddress = (r: string, id: string | undefined) => {
    const held = taken.get(lower(r));
    return !!id && held?.kind === 'redirect' && held.pageId === id;
  };

  // Every post's address first, so an old address is never one a later post takes.
  const planned = new Map<string, string>();
  const slugs = source.posts.map((p) => {
    const e = already.get(p.key);
    if (e) return { slug: e.slug, wanted: undefined };
    const wanted = addressSlug(p.slug) || addressSlug(p.title) || 'post';
    // A device's name ("con") is numbered past, as an address already held is.
    const stem = validateSegment(wanted) && !isDeviceName(wanted) ? 'post' : wanted;
    let slug = stem;
    const free = (s: string) => {
      const r = lower(`${route}${s}/`);
      return !isDeviceName(s) && !taken.has(r) && !planned.has(r);
    };
    for (let n = 2; !free(slug); n++) slug = numberedSlug(stem, n);
    planned.set(lower(`${route}${slug}/`), p.key);
    return { slug, wanted: slug !== stem ? stem : undefined };
  });
  // The pages (#1847): each made at its own old address while that is free, so the address keeps working with nothing
  // to send on, else at one of its own beside it, numbered as a post's slug is.
  const pageRoutes = new Map<string, string>();
  const pageRoute = new Map<string, string>();
  // The collection's own address and its archive folders, while the import makes it or files posts in it.
  const forCollection = (r: string) =>
    withPosts && !target && (lower(r) === lower(route) || (archived && underArchiveFolder(route, r, folders)));
  // Every part of a page's address is a folder of the website, which some computers can't make with a device's name.
  const freeForPage = (r: string, id?: string) =>
    r !== '/' &&
    !validateRoute(r) &&
    !r.slice(1, -1).split('/').some(isDeviceName) &&
    (!taken.has(lower(r)) || ownAddress(r, id)) &&
    !planned.has(lower(r)) &&
    !pageRoutes.has(lower(r)) &&
    !forCollection(r) &&
    !archiveRouteOwner(state, r);
  // Every page at its own old address first, so a page's new address is never one another page had.
  if (intoHome) pageRoute.set(intoHome.key, '/');
  for (const p of sourcePages) {
    if (p === intoHome) continue;
    if (pagesHere.has(p.key)) {
      pageRoute.set(p.key, state.pages[pageIds.get(p.key)!].route);
      continue;
    }
    // In the starter page's place, at its address.
    const starter = replacing.get(p.key);
    if (starter) {
      pageRoutes.set(lower(starter.route), p.key);
      pageRoute.set(p.key, starter.route);
      continue;
    }
    // A page's file (`/about.html`) wants the page address it reads as only once every page that had that very
    // address (`about/index.html`) is at it: it is placed with the rest, below.
    const at = routeAt(p);
    if (at !== null && addressOf(p) === at && freeForPage(at, pageIds.get(p.key)) && !othersOld(p, at)) {
      pageRoutes.set(lower(at), p.key);
      pageRoute.set(p.key, at);
    }
  }
  for (const p of sourcePages) {
    if (pageRoute.has(p.key)) continue;
    const at = routeAt(p);
    const id = pageIds.get(p.key);
    const wanted = at !== null && at !== '/' ? normalizeRoute(at) : null;
    let r = wanted && freeForPage(wanted, id) && !postsOld.has(lower(wanted)) && !othersOld(p, wanted) ? wanted : null;
    if (!r) {
      // Beside where it was (`/about/team-2/`), as a post's slug is numbered; at the top when that can't be. Named as
      // WordPress named it, else as its old address ends, else by its title.
      const stem = addressSlug(p.slug) || addressSlug(wanted?.slice(0, -1).split('/').pop() ?? '') || addressSlug(p.title) || 'page';
      const slug = validateSegment(stem) && !isDeviceName(stem) ? 'page' : stem;
      // Its folder, when the address fits but for a last part that is a device's name (numbered past by pick).
      const fits = (r: string) => !validateRoute(isDeviceName(r.slice(0, -1).split('/').pop() ?? '') ? r.replace(/[^/]+\/$/, 'page/') : r);
      const folder = wanted && fits(wanted) ? wanted.slice(0, wanted.slice(0, -1).lastIndexOf('/') + 1) : '/';
      const pick = (at: string, most: number) => {
        for (let n = 1; n <= most; n++) {
          const c = `${at}${n === 1 ? slug : numberedSlug(slug, n)}/`;
          if (freeForPage(c, id) && !postsOld.has(lower(c)) && !othersOld(p, c)) return c;
        }
        return null;
      };
      r = (folder !== '/' ? pick(folder, 100) : null) ?? pick('/', Number.MAX_SAFE_INTEGER)!;
    }
    pageRoutes.set(lower(r), p.key);
    pageRoute.set(p.key, r);
  }
  /** The imported pages a text links to, by key, as it was read. */
  const pageLinksOf = (body: RichText) =>
    body
      .flatMap((b) => spanRuns(b).flat())
      .flatMap((s) =>
        s.link?.type === 'page' && s.link.target.startsWith(PAGE_LINK_PREFIX) ? [s.link.target.slice(PAGE_LINK_PREFIX.length)] : []
      );
  // Each page's text, so a post or page linking to one that arrives as a draft can say so. One already here has its
  // text too, put over its own when it is updated (#2276), unless it could not be read.
  const pageTexts = sourcePages.map((p) => {
    if (pagesHere.has(p.key) && p.unread) {
      if (opts.consume) (p as { body: RichText }).body = [];
      return {
        sections: [],
        gaps: [],
        cut: false,
        textCut: false,
        sectionsCut: false,
        widgets: [],
        notes: [],
        linked: [],
        linkedPosts: new Set<string>(),
        linkedEntries: new Set<string>()
      };
    }
    const notes: string[] = [];
    // Its Page Builder sections' links too (#2154), whichever way each widget comes in.
    const read = [...p.body, ...widgetLinkBlocks(p)];
    const linked = pageLinksOf(read);
    // A page already here takes the source's text alone, planned as a new page's is, so it parts where that page's
    // galleries would be: its pictures are as the author has them (#2230).
    const here = pagesHere.has(p.key);
    const asText = !here && blocksAsText(p);
    if (asText)
      notes.push(
        'Its block editor layouts came as its text: as sections of their own, they would part its text into more sections than a page is given.'
      );
    const planned = planPageText(
      p,
      pageIds,
      entryIds,
      notes,
      gallerySection ? { media, missing: here ? [] : missing, picturesIn, ...gallerySection } : null,
      here,
      widgetPlacer(state, p, media, here ? [] : missing, picturesIn, here ? state.pages[pageIds.get(p.key)!] : undefined),
      headingMax,
      asText
    );
    const text = here ? { ...planned, sections: planned.sections.filter((x) => !isGallerySection(x)) } : planned;
    const { linkedPosts, linkedEntries } = entryLinksOf(read);
    if (opts.consume) {
      (p as { body: RichText }).body = [];
      delete p.widgets;
    }
    return { ...text, notes, linked, linkedPosts, linkedEntries };
  });
  const sourcePageAt = new Map(sourcePages.map((p, i) => [p.key, i]));
  /** Whether imported page `key` arrives as a draft (one already here: is one). */
  const pageDraft = (key: string) => {
    const i = sourcePageAt.get(key);
    if (i === undefined) return false;
    const p = sourcePages[i];
    return pagesHere.has(key) ? !!state.pages[pageIds.get(key)!].draft : p.draft || pageTexts[i].cut;
  };
  /** Whether imported page `key` is a draft once the pages already here are updated (#2276): the Home page never is. */
  const pageUpdatedDraft = (key: string) => {
    const i = sourcePageAt.get(key);
    if (i === undefined || !pagesHere.has(key) || sourcePages[i].unread) return pageDraft(key);
    return (sourcePages[i].draft || pageTexts[i].cut) && pageIds.get(key) !== state.site.homePageId;
  };
  /** What a published text says of the imported pages it links to that arrive as drafts, skipping or updating those here. */
  const draftPageNotes = (linked: Iterable<string>) =>
    [...new Set(linked)].flatMap((key) => {
      const i = sourcePageAt.get(key);
      if (i === undefined) return [];
      const title = clip(sourcePages[i].title, 200).text;
      const now = pageDraft(key);
      const updated = pageUpdatedDraft(key);
      if (now && !updated)
        return [
          `It links to the page “${title}”, which is a draft unless the pages already here are updated: publish that page, or change the link, before the website is exported.`
        ];
      if (now)
        return [
          `It links to the page “${title}”, which ${pagesHere.has(key) ? 'is a draft' : 'arrives as a draft'}: publish that page, or change the link, before the website is exported.`
        ];
      if (updated)
        return [
          `It links to the page “${title}”, which updating the pages already here makes a draft: publish that page, or change the link, before the website is exported.`
        ];
      return [];
    });

  const redirects = new Map<string, string>();
  const oldClaims = new Map<string, number>();
  for (const p of source.posts) {
    if (already.has(p.key)) continue;
    // Each post claims an address once, however many ways it spells it.
    // A spelling that can't be an address claims nothing from a post that spells it as one.
    const claims = new Set(
      [...(p.oldPath ? [p.oldPath] : []), ...(p.oldAddresses ?? [])].flatMap((old) => {
        const at = onWebsite(mount, old);
        return at && (old === p.oldPath || !unfitAddress(at)) ? [lower(at)] : [];
      })
    );
    for (const at of claims) oldClaims.set(at, (oldClaims.get(at) ?? 0) + 1);
  }

  const byKey = new Map(source.posts.map((p) => [p.key, p]));
  const noSection = sectionCheck(state);
  // Every post's text first: one cut to fit arrives as a draft, which the posts linking to it are told. The imported
  // posts each one links to, as its text was read, are kept for that.
  const texts = source.posts.map((p) => {
    const notes: string[] = [];
    // The imported posts it links to, by key, and the entries already in the project it links to (read so).
    const { linkedPosts: linked, linkedEntries } = entryLinksOf(p.body);
    const linkedPages = pageLinksOf(p.body);
    // And the project's own pages it links to (read so), which may be drafts.
    const projectPages = new Set(
      p.body
        .flatMap((b) => spanRuns(b).flat())
        .flatMap((s) => (s.link?.type === 'page' && Object.hasOwn(state.pages, s.link.target) ? [s.link.target] : []))
    );
    const planned = {
      ...planBody(p, media, missing, entryIds, pageIds, notes, noSection, picturesIn),
      notes,
      linked,
      linkedEntries,
      linkedPages,
      projectPages
    };
    if (opts.consume) (p as { body: RichText }).body = [];
    return planned;
  });
  // A post already here is as the project has it, which it stays when it is skipped.
  const arrivesDraft = new Map(
    source.posts.map((p, i) => [p.key, already.has(p.key) ? !!already.get(p.key)!.draft : p.draft || texts[i].cut])
  );
  // What updating leaves each post already here: a WordPress post its status at the source, published there and
  // published here (#2276); a Markdown file's, which says nothing of a draft made here, a draft that is one.
  const updatedDraft = (p: SourcePost, i: number) => {
    const was = already.get(p.key)!;
    return p.unread ? !!was.draft : p.draft || texts[i].cut || (source.kind !== 'wordpress' && !!was.draft);
  };
  // A post already here, published, that updating makes a draft: the source has it as one, or its text was cut.
  const updateDrafts = new Set(
    source.posts.flatMap((p, i) => (already.has(p.key) && !already.get(p.key)!.draft && updatedDraft(p, i) ? [p.key] : []))
  );
  // And a draft already here that updating publishes.
  const updatePublishes = new Set(
    source.posts.flatMap((p, i) => (already.has(p.key) && already.get(p.key)!.draft && !updatedDraft(p, i) ? [p.key] : []))
  );
  // Every post's categories and tags, those of the posts that are new first: room for a term goes to them before any
  // brought only by updating a post already here, which alone never stops importing the new ones.
  const order = source.posts
    .map((_, i) => i)
    .sort((a, b) => Number(already.has(source.posts[a].key)) - Number(already.has(source.posts[b].key)));
  const termsOf: Array<{ terms: PlannedPost['terms']; notes: string[] }> = [];
  const overNew: Record<TaxonomyId, number> = { categories: 0, tags: 0 };
  for (const i of order) {
    const p = source.posts[i];
    const e = already.get(p.key);
    const notes: string[] = [];
    const terms: PlannedPost['terms'] = {};
    for (const tax of Object.keys(TAXONOMIES) as TaxonomyId[]) {
      const list = (tax === 'categories' ? p.categories : p.tags).map((t) => termId(tax, t)).filter((x): x is string => !!x);
      const unique = [...new Set(list)];
      if (unique.length > MAX_ASSIGNED) notes.push(`Only its first ${MAX_ASSIGNED} ${tax} were kept.`);
      if (unique.length) terms[tax] = unique.slice(0, MAX_ASSIGNED);
      // An update gives the post exactly the source's categories and tags, none where it has none.
      else if (e && taxonomies[tax]) terms[tax] = [];
    }
    termsOf[i] = { terms, notes };
    if (!e) for (const tax of Object.keys(TAXONOMIES) as TaxonomyId[]) overNew[tax] = over[tax].size;
  }
  // The posts and pages already here, by their entry and page, as the import knows them.
  const keyOfEntry = new Map([...already].map(([key, e]) => [e.id, key]));
  const keyOfPage = new Map(sourcePages.flatMap((p) => (pagesHere.has(p.key) ? [[pageIds.get(p.key)!, p.key] as const] : [])));
  /** What a published text (a post's or a page's: #2278) says of the posts it links to that are, or may be, drafts. */
  const draftPostNotes = (linked: Iterable<string>, linkedEntries: Iterable<string>) => {
    const out: string[] = [];
    const entries = [...linkedEntries];
    // A post already here that its text links to by its entry (an old address of it, or its ID) is one of the
    // posts the import brings, whose status updating may change.
    const linkedHere = entries.flatMap((id) => (keyOfEntry.has(id) ? [keyOfEntry.get(id)!] : []));
    for (const key of new Set([...linked, ...linkedHere])) {
      const target = byKey.get(key);
      if (!target) continue;
      if (updatePublishes.has(key))
        out.push(
          `It links to “${clip(target.title, 200).text}”, which is a draft unless the posts already here are updated: publish that post, or change the link, before the website is exported.`
        );
      else if (arrivesDraft.get(key))
        out.push(
          `It links to “${clip(target.title, 200).text}”, which ${already.has(key) ? 'is a draft' : 'arrives as a draft'}: publish that post, or change the link, before the website is exported.`
        );
      else if (updateDrafts.has(key))
        out.push(
          `It links to “${clip(target.title, 200).text}”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.`
        );
    }
    for (const id of entries) {
      if (keyOfEntry.has(id)) continue;
      const e = findEntry(state, id)?.entry;
      if (e?.draft)
        out.push(
          `It links to “${clip(e.title, 200).text}”, which is a draft: publish that post, or change the link, before the website is exported.`
        );
    }
    return out;
  };
  // The posts' own custom fields (#3879): each offered, and those the author ticked brought into the collection's fields.
  const ownFields = existing?.settings.fields ?? {};
  // A post already here whose text could not be read this time brings none of its values, so it says nothing of them.
  const fieldOffers =
    source.kind === 'wordpress'
      ? offerCustomFields(
          source.posts.map((p) => (already.has(p.key) && p.unread ? undefined : p.customFields)),
          ownFields,
          new Set(opts.customFields ?? [])
        )
      : [];
  const chosenFields = fieldOffers.filter((o) => o.chosen);
  // Each value is checked as the field it goes in keeps it: the collection's own field, with its limits, or the new one.
  const fieldSchemas = new Map(
    chosenFields.map((o) => [o.name, (o.existing ? ownFields[o.name] : customFieldSchema(o)) as CollectionFieldSchema])
  );
  const posts: PlannedPost[] = source.posts.map((p, i) => {
    const notes = [...p.notes];
    // A published post linking to one that arrives as a draft: the website can't be exported until one of them changes.
    // A draft already here that updating publishes is told of its links too, for when it is; so is a page already here
    // linked to by its ID.
    if (!arrivesDraft.get(p.key) || updatePublishes.has(p.key)) {
      notes.push(...draftPostNotes(texts[i].linked, texts[i].linkedEntries));
      notes.push(
        ...draftPageNotes([
          ...texts[i].linkedPages,
          ...[...texts[i].projectPages].flatMap((id) => (keyOfPage.has(id) ? [keyOfPage.get(id)!] : []))
        ])
      );
      for (const id of texts[i].projectPages) {
        if (keyOfPage.has(id)) continue;
        const pg = state.pages[id];
        if (pg.draft && id !== state.site.homePageId)
          notes.push(
            `It links to the page “${clip(pg.title, 200).text}”, which is a draft: publish that page, or change the link, before the website is exported.`
          );
      }
    }
    const { slug, wanted } = slugs[i];
    const entryRoute = `${route}${slug}/`;
    const was = already.get(p.key);
    // A post the import can't record where it came from is never known again (#5559): importing the file again adds it.
    if (!was && source.kind === 'wordpress' && !importedFrom(source, p).imported)
      notes.push(
        `Importing the same file again will add this post again, because ${p.postId ? 'the file doesn’t say which website it is from' : 'the file gives it no ID'}.`
      );
    const title = clip(p.title || 'Untitled post', 200);
    if (title.cut) notes.push('Its title was shortened to 200 characters.');
    const excerpt = p.excerpt ? clip(p.excerpt, 320) : undefined;
    if (excerpt?.cut) notes.push('Its excerpt was shortened to 320 characters.');
    // A WordPress post is credited to the profile of the user who wrote it (#4339), when the import knows them.
    const profile = authorOf.get(p.key);
    const { credits, altered } = profile ? { credits: [{ authorId: profile }], altered: false } : plannedCredits(state, p, notes);
    // A byline the source gives that can't be credited as it is never replaces the one a post already here has.
    if (was && altered) notes.push('Updating the post keeps its own byline.');
    // A post already here takes those the source gives over its own when it is updated (#2276), and keeps the rest.
    const seo = p.seo && !(was && p.unread) ? plannedSeo(p.seo, notes) : undefined;
    const { blocks: body, cut } = texts[i];
    notes.push(...texts[i].notes);
    // Only the pictures the entry shows are imported, and the files it links to (#3876).
    for (const b of body) if (isImageBlock(b)) used.add(b.assetId);
    for (const k of fileLinks(body)) fileUsed(p, k);
    // Text that had to be cut is never published unread: the author checks it first.
    const draft = was ? updatedDraft(p, i) : p.draft || cut;
    const draftReason = p.draftReason ?? (cut && !p.draft ? 'its text was longer than a post holds, so it was cut' : undefined);
    if ([...p.categories, ...p.tags].some((t) => t.label.trim().length > 80))
      notes.push('A category or tag name was shortened to 80 characters.');
    const linksEntries = body.some((b) => spanRuns(b).some((run) => run.some((s) => s.link?.type === 'entry')));
    let featured: string | undefined;
    let featuredAlt: string | undefined;
    // A featured picture the export does not include leaves the one a post already here has.
    let keepFeatured = !!p.featuredLost;
    if (p.featured) {
      const m = media.get(p.featured);
      if (m?.path) {
        featured = m.key;
        used.add(m.key);
        const alt = p.featuredAlt ? clip(p.featuredAlt.replace(/\s+/g, ' ').trim(), TEXT_LIMITS.imageAlt) : undefined;
        if (alt?.cut) notes.push(`Its featured picture’s description was shortened to ${TEXT_LIMITS.imageAlt} characters.`);
        if (alt?.text) featuredAlt = alt.text;
      } else {
        missing.push(missingRow(p, p.featured, m));
        notes.push(`Its featured picture (${m?.ref ?? p.featured}) was left out: ${m?.problem ?? 'it was not found'}.`);
        keepFeatured = true;
      }
    }
    // A post already here whose text could not be read is left as it is, its pictures with it.
    const socialImage = was && p.unread ? undefined : sharingPicture(p, media, missing, notes);
    if (socialImage) used.add(socialImage);
    const { terms } = termsOf[i];
    notes.push(...termsOf[i].notes);
    if (was && p.unread) notes.push('Its text could not be read this time, so updating leaves the post already here as it is.');
    const values: Record<string, unknown> = {};
    for (const o of was && p.unread ? [] : chosenFields) {
      const f = p.customFields && Object.hasOwn(p.customFields, o.key) ? p.customFields[o.key] : undefined;
      if (!f) continue;
      const v = customFieldValue(o, f);
      let kept: unknown;
      try {
        kept = v === undefined ? undefined : fieldValue(state, fieldSchemas.get(o.name)!, v, o.label);
      } catch {
        kept = undefined;
      }
      const said = `Its ${o.label} (“${clip(f.value, 60).text}”) was left out`;
      if (v === undefined) notes.push(`${said}: it is not ${FIELD_KINDS[o.type]}.`);
      // Text the field would keep otherwise (run onto one line, say) is never changed on the way in.
      else if (kept === undefined || (typeof v === 'string' && kept !== v))
        notes.push(`${said}: the ${name} collection’s ${o.label} field doesn’t take it as it is.`);
      else values[o.name] = kept;
    }
    let redirectFrom: string | undefined;
    let lostAddress: string | undefined;
    // A post already here keeps its own address and old addresses.
    const from = !was && p.oldPath ? onWebsite(mount, p.oldPath) : undefined;
    if (from === null) {
      lostAddress = p.oldPath;
      notes.push(`Its old address (${p.oldPath}) can’t keep working, because ${outside(mount)}.`);
    } else if (from && lower(from) !== lower(entryRoute)) {
      // A draft keeps its old address as a published post does: the website sends visitors there once it is published.
      const why =
        from === '/' || validateRoute(from)
          ? `${validateRoute(from) ?? 'it is the Home page'}`
          : archived && lower(from) === lower(route)
            ? `it is the address of the ${name} collection`
            : taken.has(lower(from))
              ? heldBy(taken.get(lower(from))!)
              : planned.has(lower(from))
                ? 'another imported post has that address'
                : pageRoutes.has(lower(from))
                  ? 'an imported page has that address'
                  : (oldClaims.get(lower(from)) ?? 0) > 1 || redirects.has(lower(from))
                    ? 'another imported post had it too'
                    : (archived && underArchiveFolder(route, from, folders)) || archiveRouteOwner(state, from)
                      ? 'it is kept for a collection’s archive pages'
                      : '';
      if (why === '') {
        redirectFrom = from;
        redirects.set(lower(from), p.key);
      } else if (why) {
        lostAddress = p.oldPath;
        notes.push(lostNote(p.oldPath!, why));
      }
    }
    // Where the source had it on the website, which visitors know it by: its very address, or one kept working for it.
    // Kept with the entry, so a move before the first export keeps it working even once the entry has had it (#3093).
    let sourceAddress = from && (lower(from) === lower(entryRoute) || redirectFrom) ? from : undefined;
    const addressRedirects: string[] = [];
    let lostAddresses = was && p.unread ? 0 : (p.unfitAddresses ?? 0);
    const detailPages = !existing || hasDetailPages(existing.settings);
    for (const old of was ? [] : (p.oldAddresses ?? [])) {
      const at = onWebsite(mount, old);
      // The very address it is at needs nothing sent on.
      // Nor does one kept already, spelled another way.
      if (at !== null && lower(at) === lower(entryRoute)) sourceAddress ??= entryRoute;
      if (at !== null && (lower(at) === lower(entryRoute) || addressRedirects.some((a) => lower(a) === lower(at)))) continue;
      const why =
        at === null
          ? outside(mount)
          : !detailPages
            ? `entries of ${name} have no pages`
            : redirects.size >= MAX_IMPORT_REDIRECTS
              ? tooMany
              : (unfitAddress(at) ??
                (archived && lower(at) === lower(route)
                  ? `it is the address of the ${name} collection`
                  : taken.has(lower(at))
                    ? heldBy(taken.get(lower(at))!)
                    : planned.has(lower(at))
                      ? 'another imported post has that address'
                      : pageRoutes.has(lower(at))
                        ? 'an imported page has that address'
                        : (oldClaims.get(lower(at)) ?? 0) > 1 || redirects.has(lower(at))
                          ? 'another imported post had it too'
                          : (archived && underArchiveFolder(route, at, folders)) || archiveRouteOwner(state, at)
                            ? 'it is kept for a collection’s archive pages'
                            : null));
      if (why === null) {
        addressRedirects.push(at!);
        redirects.set(lower(at!), p.key);
      } else {
        lostAddresses++;
        notes.push(lostNote(old, why));
      }
    }
    return {
      key: p.key,
      from: p.from,
      entryId: entryIds.get(p.key)!,
      title: title.text,
      slug,
      route: entryRoute,
      ...(wanted ? { wantedSlug: wanted } : {}),
      // A post already here keeps its own date when the source has none.
      date: p.date ?? (isCalendarDate(was?.publishedAt) ? was.publishedAt : today),
      ...(p.date || isCalendarDate(was?.publishedAt) ? {} : { dateAssigned: true }),
      draft,
      ...(draftReason ? { draftReason } : {}),
      ...(p.wasLive ? { wasLive: true as const } : {}),
      ...(credits.length ? { credits } : {}),
      ...(p.updatedAt && isCalendarDate(p.updatedAt) ? { updatedAt: p.updatedAt } : {}),
      ...(excerpt ? { excerpt: excerpt.text } : {}),
      terms,
      body,
      ...(Object.keys(values).length ? { values } : {}),
      linksEntries,
      ...(featured ? { featured } : {}),
      ...(featuredAlt ? { featuredAlt } : {}),
      ...(socialImage ? { socialImage } : {}),
      ...(redirectFrom ? { redirectFrom } : {}),
      ...(lostAddress ? { lostAddress } : {}),
      ...(addressRedirects.length ? { addressRedirects } : {}),
      ...(lostAddresses ? { lostAddresses } : {}),
      ...(p.oldPath ? { oldPath: p.oldPath } : {}),
      ...(was ? {} : importedFrom(source, p, sourceAddress)),
      ...(was
        ? {
            existing: {
              draft: was.draft,
              ...(p.unread ? { unread: true as const } : {}),
              // A WordPress author's profile takes the place of their name written out (an earlier import's) or of no
              // byline, never of a profile or several names the post is credited to here.
              ...((profile ? soleWrittenCredit(was) === null : soleWrittenCredit(was) === null && !richCredits(credits)) || altered
                ? { keepCredits: true as const }
                : {})
            }
          }
        : {}),
      ...(keepFeatured ? { keepFeatured: true as const } : {}),
      ...(seo && Object.keys(seo).length ? { seo } : {}),
      notes
    };
  });
  const updateProblems: string[] = [];
  for (const tax of Object.keys(TAXONOMIES) as TaxonomyId[]) {
    if (!over[tax].size) continue;
    const n = Object.keys(taxonomies[tax]?.terms ?? {}).length + over[tax].size;
    (overNew[tax] ? problems : updateProblems).push(
      `The posts bring ${newTerms[tax].length + over[tax].size} new ${tax}, which would give the collection ${n}: it can have at most ${MAX_TERMS}.`
    );
  }
  // A source that knows its site's settings can bring those alone (#3705).
  if (!source.posts.length && !sourcePages.length && !source.settings)
    // The post types it has are there to choose from in the review (#2132).
    problems.push(
      source.postTypes?.some((t) => t.count && !t.chosen)
        ? `Choose the post types to import from ${source.label}.`
        : `${source.label} has no posts${source.pages ? ' or pages' : ''} to import.`
    );

  // Each new page's old address, once the posts have theirs: its route when it kept it, sent on to it where it can be.
  const pageClaims = new Map<string, number>();
  for (const p of sourcePages) {
    const at = pagesHere.has(p.key) ? null : oldAt(p);
    if (at) pageClaims.set(lower(at), (pageClaims.get(lower(at)) ?? 0) + 1);
  }
  const pageRedirects = new Set<string>();
  const pages: PlannedPage[] = sourcePages.map((p, i) => {
    const pageId = pageIds.get(p.key)!;
    const pr = pageRoute.get(p.key)!;
    // Its links to posts are told of as a new page's are (#2278).
    if (pagesHere.has(p.key))
      return plannedPageHere(
        state,
        p,
        pageId,
        pageTexts[i],
        (linked) => [...draftPageNotes(linked), ...draftPostNotes(pageTexts[i].linkedPosts, pageTexts[i].linkedEntries)],
        source.kind
      );
    const notes = [...p.notes];
    const title = clip(p.title || 'Untitled page', PAGE_TITLE_MAX);
    if (title.cut) notes.push(`Its title was shortened to ${PAGE_TITLE_MAX} characters.`);
    const seo = p.seo ? plannedSeo(p.seo, notes) : undefined;
    const { sections, cut, textCut, sectionsCut } = pageTexts[i];
    // A layout that opens with a hero has it for the top of the page: its heading is the page's, with no introduction
    // above it (#3653). Below sections Home has already, it stays under them.
    const first = pageTexts[i].widgets[0];
    const heroFirst =
      first?.at === 0 &&
      first.componentId.startsWith('hero.') &&
      !(p === intoHome && homeKept) &&
      takesPageHeading(state, first.componentId);
    const widgets = heroFirst
      ? [{ ...first, props: { ...first.props, headingLevel: 'h1' } }, ...pageTexts[i].widgets.slice(1)]
      : pageTexts[i].widgets;
    notes.push(...pageTexts[i].notes);
    const socialImage = sharingPicture(p, media, missing, notes);
    const draft = p.draft || cut;
    const draftReason =
      p.draftReason ??
      (textCut
        ? 'its text was longer than a page holds, so it was cut'
        : sectionsCut
          ? `it has more ${p.builder ?? 'Page Builder'} sections than a page is given, so some were left out`
          : undefined);
    if (!draft) notes.push(...draftPageNotes(pageTexts[i].linked), ...draftPostNotes(pageTexts[i].linkedPosts, pageTexts[i].linkedEntries));
    let redirectFrom: string | undefined;
    let lostAddress: string | undefined;
    const at = oldAt(p);
    // WordPress's static front page, kept at the website's own address: Home answers there, as it did on the old site.
    const frontPage = at === '/' && !!p.frontPage;
    const starter = replacing.get(p.key);
    if (starter)
      notes.push(
        `It takes the place of the starter’s page “${clip(starter.title, 200).text}” at ${starter.route}, whose sections it replaces. Every link to that page leads here.`
      );
    if (p === intoHome) {
      const n = homePage!.rootIds.length;
      notes.push(
        homeReplaced
          ? `It was the old website’s front page, so it takes the place of the Home page’s ${n === 1 ? 'section' : `${n} sections`}.`
          : `It was the old website’s front page, so it goes into the Home page.${n ? ` Its text is added below the ${n === 1 ? 'section' : `${n} sections`} Home has already.` : ''}`
      );
    }
    // Home answers at the website's own address; one in the folder the old site was installed in is sent there (#4102).
    if (p === intoHome && at === '/') {
      // Nothing to send on.
    } else if (p.oldPath && at === null) {
      lostAddress = p.oldPath;
      notes.push(`Its old address (${p.oldPath}) can’t keep working, because ${outside(mount)}.`);
    } else if (frontPage) {
      // WordPress's static front page: its address is the website's own, which goes on showing the Home page there.
      notes.push(`It was the old website’s front page. Its old address (${p.oldPath}) stays with the Home page, so this page is at ${pr}.`);
    } else if (at !== null && lower(at) !== lower(pr)) {
      const k = lower(at);
      // One an export delivered for this very page comes back with it, while nothing else has its address since.
      const own = ownAddress(at, pageId);
      const device = isFileAddress(at) ? undefined : at.slice(1, -1).split('/').find(isDeviceName);
      // A draft keeps its old address as a published page does: the website sends visitors there once it is published.
      // An old address may be deeper than a page's can be (see redirectSourceProblem), but kept only as it is spelled.
      const why =
        at === '/'
          ? 'it is the Home page'
          : !isFileAddress(at) && normalizeRoute(at) !== at
            ? `${validateRoute(at) ?? `it is not spelled as the website’s addresses are (${normalizeRoute(at)})`}`
            : withPosts && !target && k === lower(route)
              ? `it is the address of the ${name} collection`
              : taken.has(k) && !own
                ? heldBy(taken.get(k)!)
                : planned.has(k)
                  ? 'an imported post has that address'
                  : pageRoutes.has(k)
                    ? 'another imported page has that address'
                    : redirects.has(k)
                      ? 'an imported post had it too'
                      : (pageClaims.get(k) ?? 0) > 1 || pageRedirects.has(k)
                        ? 'another imported page had it too'
                        : forCollection(at) || archiveRouteOwner(state, at)
                          ? 'it is kept for a collection’s archive pages'
                          : device
                            ? `“${device}” can’t be the name of a folder on every computer`
                            : (redirectSourceProblem(at) ?? '');
      if (why === '') {
        // Its own comes back with it: nothing more to send on.
        if (!own) {
          redirectFrom = at;
          pageRedirects.add(k);
        }
      } else {
        lostAddress = p.oldPath;
        notes.push(
          `Its old address (${p.oldPath}) can’t keep working, because ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, '')}.`
        );
      }
    }
    // Published at the source at the address it keeps here: that address was live before any export (#3092).
    const liveAddress = p !== intoHome && !frontPage && !p.draft && !p.unread && at !== null && at !== '/' && lower(at) === lower(pr);
    return {
      key: p.key,
      from: p.from,
      pageId,
      title: title.text,
      route: pr,
      ...(p.oldPath ? { oldPath: p.oldPath } : {}),
      ...(redirectFrom ? { redirectFrom } : {}),
      ...(lostAddress ? { lostAddress } : {}),
      ...(liveAddress ? { liveAddress: true as const } : {}),
      ...(frontPage ? { frontPage: true as const } : {}),
      ...(p === intoHome
        ? {
            intoHome: {
              importedFrom: wordpressId(p)!,
              ...(homeReplaced ? { removes: homeReplaced } : {}),
              ...(!homeKept && !heroFirst ? pageIntro(state, title.text) : {})
            }
          }
        : {}),
      ...(starter
        ? {
            replaces: {
              importedFrom: wordpressId(p)!,
              title: starter.title,
              rootIds: [...starter.rootIds],
              ...(heroFirst ? {} : pageIntro(state, title.text))
            }
          }
        : {}),
      draft,
      ...(draftReason ? { draftReason } : {}),
      sections,
      ...(widgets.length ? { widgets } : {}),
      ...(heroFirst ? { heroFirst: true as const } : {}),
      ...(socialImage ? { socialImage } : {}),
      ...(seo && Object.keys(seo).length ? { seo } : {}),
      notes
    };
  });
  // A post or page already here whose source gives it an address it did not have when it was imported (its permalink
  // changed since): that address sent on to it when it is updated (#2276), once every new post and page has its own,
  // so it never takes one of theirs. One something else holds can't keep working, and its note says why; one the
  // author let go of stays gone.
  const aliases = new Map<string, { post?: PlannedPost; page?: PlannedPage }>();
  const alias = (
    at: string,
    own: string,
    owner: { post?: PlannedPost; page?: PlannedPage },
    kept: (o: RouteOwner) => boolean,
    dropped: boolean
  ) => {
    // A post's as a new post's old address is (an address a route can be), a page's as a new page's.
    const unfit = owner.post ? validateRoute(at) : null;
    const k = lower(at);
    const held = taken.get(k);
    if (k === lower(own) || dropped || (held && kept(held))) return;
    const device = at.slice(1, -1).split('/').find(isDeviceName);
    // A page's may be deeper than a page's own address can be, as a new page's old address may.
    const why =
      at === '/'
        ? 'it is the Home page'
        : unfit
          ? unfit
          : normalizeRoute(at) !== at
            ? `${validateRoute(at) ?? `it is not spelled as the website’s addresses are (${normalizeRoute(at)})`}`
            : withPosts && archived && k === lower(route)
              ? `it is the address of the ${name} collection`
              : held
                ? heldBy(held)
                : planned.has(k)
                  ? 'an imported post has that address'
                  : pageRoutes.has(k)
                    ? 'an imported page has that address'
                    : redirects.has(k) || pageRedirects.has(k) || aliases.has(k)
                      ? 'another imported post or page had it too'
                      : (withPosts && archived && underArchiveFolder(route, at, folders)) || archiveRouteOwner(state, at)
                        ? 'it is kept for a collection’s archive pages'
                        : device
                          ? `“${device}” can’t be the name of a folder on every computer`
                          : (redirectSourceProblem(at) ?? '');
    const target = (owner.post ?? owner.page)!;
    if (why === '') {
      target.redirectFrom = at;
      aliases.set(k, owner);
    } else {
      target.lostAddress = target.oldPath;
      target.notes.push(
        `Its old address (${target.oldPath}) can’t keep working, because ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, '')}.`
      );
    }
  };
  const sentTo = (o: RouteOwner, route: string) =>
    o.kind === 'redirect' && 'to' in o && typeof o.to === 'string' && redirectTargetKey(o.to) === lower(route);
  // A Markdown post's own, each on its own (#2130).
  const addressAlias = (old: string, post: PlannedPost) => {
    const at = onWebsite(mount, old);
    const k = at === null ? '' : lower(at);
    const held = at === null ? undefined : taken.get(k);
    if (
      at !== null &&
      (k === lower(post.route) ||
        post.addressRedirects?.some((a) => lower(a) === k) ||
        (held?.kind === 'redirect' && held.entryId === post.entryId) ||
        (held && sentTo(held, post.route)) ||
        isDroppedAddress(state, at, { entryId: post.entryId }))
    )
      return;
    const why =
      at === null
        ? outside(mount)
        : existing && !hasDetailPages(existing.settings)
          ? `entries of ${name} have no pages`
          : redirects.size + aliases.size >= MAX_IMPORT_REDIRECTS
            ? tooMany
            : (unfitAddress(at) ??
              (archived && k === lower(route)
                ? `it is the address of the ${name} collection`
                : held
                  ? heldBy(held)
                  : planned.has(k)
                    ? 'an imported post has that address'
                    : pageRoutes.has(k)
                      ? 'an imported page has that address'
                      : redirects.has(k) || pageRedirects.has(k) || aliases.has(k)
                        ? 'another imported post or page had it too'
                        : (archived && underArchiveFolder(route, at, folders)) || archiveRouteOwner(state, at)
                          ? 'it is kept for a collection’s archive pages'
                          : null));
    if (why === null) {
      (post.addressRedirects ??= []).push(at!);
      aliases.set(k, { post });
    } else {
      post.lostAddresses = (post.lostAddresses ?? 0) + 1;
      post.notes.push(lostNote(old, why));
    }
  };
  source.posts.forEach((p, i) => {
    const was = already.get(p.key);
    if (was && !p.unread) for (const old of p.oldAddresses ?? []) addressAlias(old, posts[i]);
    const at = was && !p.unread && p.oldPath ? onWebsite(mount, p.oldPath) : null;
    if (at === null) return;
    const post = posts[i];
    alias(
      at,
      post.route,
      { post },
      (o) => (o.kind === 'redirect' && o.entryId === was!.id) || sentTo(o, post.route),
      isDroppedAddress(state, at, { entryId: was!.id })
    );
  });
  sourcePages.forEach((p, i) => {
    const page = pages[i];
    const at = pagesHere.has(p.key) && !page.existing!.unread && !page.existing!.kept ? oldAt(p) : null;
    if (at === null) return;
    alias(
      at,
      page.route,
      { page },
      (o) => (o.kind === 'redirect' && o.pageId === page.pageId) || sentTo(o, page.route),
      isDroppedAddress(state, at, { pageId: page.pageId })
    );
  });
  for (const k of pagePictures(pages)) used.add(k);
  for (const p of pages) for (const k of pageFileLinks(p)) fileUsed(p, k);
  // The old addresses kept working for a post, by the website's route: the new posts' own, then any an earlier import
  // kept (or the author did) for an entry with a page of its own.
  const postAddresses: PostImportPlan['postAddresses'] = {};
  for (const p of posts) {
    // Its own old address, sent on to it, or the very address it is at (a post already here: as it is now, which
    // updating may make a draft; see selectPlan).
    const at = p.redirectFrom ?? (p.oldPath && !p.lostAddress ? onWebsite(mount, p.oldPath) : null);
    const pending = p.existing ? p.existing.draft : p.draft;
    if (at && (p.redirectFrom || lower(at) === lower(p.route)))
      postAddresses[lower(at)] = { to: p.route, entryId: p.entryId, ...(pending ? { pending: true as const } : {}) };
    for (const from of p.addressRedirects ?? [])
      postAddresses[lower(from)] = { to: p.route, entryId: p.entryId, ...(pending ? { pending: true as const } : {}) };
  }
  const entryRoutes = new Map(owners.flatMap((o) => (o.kind === 'entry' ? [[o.entryId, o.route] as const] : [])));
  for (const o of owners) {
    if (o.kind !== 'redirect' || !o.entryId || Object.hasOwn(postAddresses, lower(o.route))) continue;
    const to = entryRoutes.get(o.entryId);
    if (to)
      postAddresses[lower(o.route)] = {
        to,
        entryId: o.entryId,
        ...(findEntry(state, o.entryId)?.entry.draft ? { pending: true as const } : {})
      };
  }

  // The old site's addresses the posts still link to, and its category and tag archives: each, for a term the import
  // brings, kept working by sending visitors to that term's new archive, as the posts' own old addresses are.
  // The pages already here bring their text only when they are updated (see selectPlan).
  const oldSiteLinks = source.site
    ? linksToOldSite(
        posts,
        pages.filter((p) => !p.existing),
        source.site,
        postAddresses,
        mount
      )
    : [];
  const archiveRedirects: PostImportPlan['archiveRedirects'] = [];
  const archiveRedirectsLost: PostImportPlan['archiveRedirectsLost'] = [];
  const archiveSources: PostImportPlan['archiveSources'] = {};
  const archiveLostSources: PostImportPlan['archiveLostSources'] = {};
  const archiveTermsLive: PostImportPlan['archiveTermsLive'] = { skip: [], update: [] };
  let feedRedirect: PostImportPlan['feedRedirect'];
  // The link a menu's address of an old author's archive becomes (#4339), once the authors are known.
  let menuAuthorLink: ((url: string) => LinkValue | null) | undefined;
  // The old site's own installation: a Markdown folder names none, so it has no archive addresses to keep.
  if (home !== null) {
    const taxes = Object.keys(TAXONOMIES) as TaxonomyId[];
    const termsOn = archived && (!existing || hasTermArchives(existing.settings)) && route !== '/';
    // Each term the posts are filed under (past the most one post keeps, a term is not), by its WordPress ID spelled
    // as an address spells it, with the posts that bring it.
    // A category under another has its parents' slugs in its archive's address too (`path`, `/essen/kuchen/`).
    const bySlug: Record<TaxonomyId, Map<string, { id: string; keys: string[]; path?: string }>> = {
      categories: new Map(),
      tags: new Map()
    };
    // The folders of the old site's archives, as its settings made them (#4103): none for plain addresses.
    const oldFolders = source.wordpressFolders === undefined ? WORDPRESS_FOLDERS : source.wordpressFolders;
    const paths = source.categoryPaths ?? {};
    source.posts.forEach((sp, i) => {
      for (const tax of taxes)
        for (const t of tax === 'categories' ? sp.categories : sp.tags) {
          // A WordPress ID that reads as two parts of an address once decoded ("a%2Fb") is no one address.
          const id = t.slug && !t.slug.includes('/') ? termId(tax, t) : null;
          if (!id || !posts[i].terms[tax]?.includes(id)) continue;
          const slug = normalizeRoute(`/${t.slug}/`, { oldAddress: true });
          const nested =
            tax === 'categories' && Object.hasOwn(paths, t.slug!) ? normalizeRoute(`/${paths[t.slug!]}/`, { oldAddress: true }) : '';
          const found = bySlug[tax].get(slug) ?? { id, keys: [], ...(nested && nested !== slug ? { path: nested } : {}) };
          // Two terms whose IDs read as one address: the first has it.
          if (found.id !== id) continue;
          if (!found.keys.includes(sp.key)) found.keys.push(sp.key);
          bySlug[tax].set(slug, found);
        }
    });
    // Whether a term's archive is there once the import is in, skipping the posts already here or updating them: a
    // published post is filed under it.
    const updated = new Set(posts.flatMap((p) => (p.existing && !p.existing.unread ? [p.entryId] : [])));
    const filed = existing ? publishedEntries(state, existing) : [];
    const listed = (p: PlannedPost, tax: TaxonomyId, id: string) => !p.draft && !!p.terms[tax]?.includes(id);
    const liveSkipping = (tax: TaxonomyId, id: string) =>
      posts.some((p) => !p.existing && listed(p, tax, id)) || filed.some((e) => hasTerm(e, tax, id));
    const liveUpdating = (tax: TaxonomyId, id: string) =>
      posts.some((p) => (!p.existing || !p.existing.unread) && listed(p, tax, id)) ||
      filed.some((e) => !updated.has(e.id) && hasTerm(e, tax, id));
    // Whether the collection has an index page for an author's archive address to go to.
    const indexed = existing ? Object.hasOwn(collectionIndexRoutes(state), collectionId) : withPosts && archived && route !== '/';
    // Whether it has its authors' archives (#4333), where an author's old archive address goes once they have a profile.
    const authorsOn = archived && (!existing || hasAuthorArchives(existing.settings)) && route !== '/';
    // The profiles of the site's directory each post is credited to once the import is in: a post already here whose
    // byline updating keeps, its own.
    const creditedTo = (p: PlannedPost): string[] =>
      p.existing?.keepCredits
        ? entryAuthorIds(existing?.entries[p.entryId])
        : (p.credits ?? []).filter(isProfileCredit).map((c) => c.authorId);
    // Whether an author's archive is there once the import is in, as for a term's: a published post credits them.
    const authorLiveSkipping = (id: string) =>
      posts.some((p) => !p.existing && !p.draft && creditedTo(p).includes(id)) || filed.some((e) => entryAuthorIds(e).includes(id));
    const authorLiveUpdating = (id: string) =>
      posts.some((p) => (!p.existing || !p.existing.unread) && !p.draft && creditedTo(p).includes(id)) ||
      filed.some((e) => !updated.has(e.id) && entryAuthorIds(e).includes(id));
    const profileSlug = new Map((plannedAuthors ?? []).map((a) => [a.authorId, a.slug]));
    // Every author whose archive the collection may make once the import is in: the directory's, and those it adds
    // whichever way the posts already here go (a new post credits them).
    const surelyMade = new Set(posts.filter((p) => !p.existing).flatMap(creditedTo));
    const slugHolders = [
      ...Object.values(projectAuthors(state)).map((a) => ({ id: a.id, name: a.name, slug: a.slug })),
      ...(plannedAuthors ?? [])
        .filter((a) => a.create && surelyMade.has(a.authorId))
        .map((a) => ({ id: a.authorId, name: a.name, slug: a.slug }))
    ];
    // An author's old address is brought by the posts that credit their profile once imported (#4339): one whose post
    // already here keeps another byline brings none.
    const plannedByKey = new Map(posts.map((p) => [p.key, p]));
    const crediting = (keys: string[], authorId: string) =>
      keys.filter((key) => plannedByKey.has(key) && creditedTo(plannedByKey.get(key)!).includes(authorId));
    // Each author the posts are by, by the slug their archive's address spells, with the posts that bring them and the
    // profile they are credited to (#4339), whose archive their old address goes to.
    const byAuthor = new Map<string, { id: string; keys: string[]; authorId?: string }>();
    source.posts.forEach((sp, i) => {
      if (!sp.authorSlug || sp.authorSlug.includes('/') || !posts[i]) return;
      const slug = normalizeRoute(`/${sp.authorSlug}/`, { oldAddress: true });
      const profile = authorOf.get(sp.key);
      const found = byAuthor.get(slug) ?? { id: sp.authorSlug, keys: [], ...(profile ? { authorId: profile } : {}) };
      // Two users whose addresses read as one: the first has it.
      if (found.authorId !== profile) return;
      if (!found.keys.includes(sp.key)) found.keys.push(sp.key);
      byAuthor.set(slug, found);
    });
    const kept = new Map(
      (Array.isArray(state.site.redirects) ? state.site.redirects : []).flatMap((r) =>
        typeof r?.from === 'string' ? [[lower(r.from), r] as const] : []
      )
    );
    // Each old address once, by where it sends visitors (null: it can't be kept, or needs nothing).
    const sent = new Map<string, string | null>();
    // `address` is the old site's, as it spelled it from its host's root.
    // `tax` is null for an author's archive, which goes to their profile's archive (`authorId`, #4339) while the
    // collection has authors' archives, waiting for a published post as a term's does; else to the collection's index,
    // which needs no published post, as it is there whatever it lists.
    const keep = (address: string, tax: TaxonomyId | null, term: { id: string; keys: string[]; authorId?: string }): string | null => {
      const author = !tax && authorsOn && term.authorId && profileSlug.has(term.authorId) ? term.authorId : undefined;
      const from = websiteRoute(mount, address);
      // Spelled otherwise as a route (a folder of the old site's own with a space in it), it would be kept at an
      // address the old site never had: said once by its own spelling, leaving that route to the one that has it.
      const misspelled = from !== null && lower(from) !== lower(onWebsite(mount, address)!);
      // Once by the website's route; one outside the folder (matched as it is spelled) by its own spelling.
      const asked = from === null || misspelled ? `\0${address}` : lower(from);
      if (sent.has(asked)) return sent.get(asked)!;
      sent.set(asked, null);
      const to = author
        ? authorArchiveRoute(route, profileSlug.get(author)!, 1)
        : tax
          ? archiveRoute(route, { taxonomy: tax, id: term.id }, 1)
          : route;
      // The review names it as the old site spelled it.
      const lose = (reason: string) => {
        archiveRedirectsLost.push({ from: address, to, reason });
        archiveLostSources[lower(address)] = term.keys;
        return null;
      };
      if (from === null) return lose(outside(mount));
      if (misspelled) return lose('its address can’t be spelled as an address of the website');
      const k = lower(from);
      // An imported post's own old address goes on to that post.
      if (redirects.has(k)) return null;
      if (pageRoutes.has(k) || pageRedirects.has(k)) return lose('it is the address of an imported page');
      const problem = redirectSourceProblem(from);
      if (problem) return lose(problem.replace(/\.$/, ''));
      // Every part of it is a folder of the website, which some systems can't make with a device's name.
      const device = from.slice(1, -1).split('/').find(isDeviceName);
      if (device) return lose(`“${device}” can’t be the name of a folder on every computer`);
      if (tax ? !termsOn : !indexed)
        return lose(tax ? `the ${name} collection has no category and tag pages` : `the ${name} collection has no index page`);
      // One kept already that leads there (by an earlier import, or by hand) needs nothing; one leading elsewhere stays so.
      const was = kept.get(k);
      if (was) {
        // Followed through any other old addresses it leads on through, as the website follows them.
        let end = was;
        for (let hops = 0; typeof end.to === 'string' && kept.has(redirectTargetKey(end.to)) && hops < 20; hops++)
          end = kept.get(redirectTargetKey(end.to))!;
        if (typeof end.to === 'string' && redirectTargetKey(end.to) === lower(to)) return null;
        // An author's archive in another collection, which an import into that one sent it to (#4339): it stays there.
        const elsewhere =
          typeof end.to === 'string'
            ? Object.values(state.collections).find(
                (c) =>
                  c.settings.id !== collectionId &&
                  typeof c.settings.route === 'string' &&
                  authorArchiveTail(c.settings.route, redirectTargetKey(end.to as string)) !== null
              )
            : undefined;
        if (elsewhere) return lose(`it already sends visitors to an author’s archive in the ${elsewhere.settings.name} collection`);
        const holder = taken.get(k);
        return lose(holder ? heldBy(holder) : 'it already sends visitors somewhere else');
      }
      if (planned.has(k)) return lose('it is the address of an imported post');
      if (!tax && aliases.has(k)) return lose('it is the address of a post or page already here');
      if (lower(to) === k) return null;
      // Another author's archive in the collection's own author folder (#4339): theirs, whatever a redirect there says.
      const shelf = authorsOn ? authorArchiveTail(route, from) : null;
      const owner = shelf?.page === 1 ? slugHolders.find((a) => a.id !== author && lower(a.slug) === shelf.slug) : undefined;
      if (owner) return lose(`it is the address of ${owner.name}’s archive`);
      // The collection's own index, which the import makes there or which is there already.
      if (tax && k === lower(route).replace(/\/?$/, '/')) return lose(`it is the address of the ${name} collection`);
      // An author's old archive address can stay in the collection's own author folder (#4333): an author's archive
      // there, once one is, takes the address from it.
      const reserved =
        underArchiveFolder(route, from, folders) &&
        archivePathTail(route, from, folders) !== null &&
        !(!tax && authorArchiveTail(route, from));
      const holder = taken.get(k) ?? archiveRouteOwner(state, from, collectionId);
      if (!holder && reserved) return lose(`it is the address of the ${name} collection's archive pages`);
      if (holder) return lose(heldBy(holder));
      sent.set(asked, to);
      const waits = (live: boolean) => (live ? {} : { pending: true as const });
      archiveRedirects.push({
        from,
        to,
        ...(tax ? waits(liveSkipping(tax, term.id)) : author ? waits(authorLiveSkipping(author)) : {})
      });
      archiveSources[k] = {
        keys: author ? crediting(term.keys, author) : term.keys,
        ...((tax ? !liveUpdating(tax, term.id) : author ? !authorLiveUpdating(author) : false) ? { updatePending: true as const } : {}),
        ...(author ? { authorId: author } : {})
      };
      return to;
    };
    // The page that listed its latest posts first (#4102), which the collection's index is here, there either way: its
    // address is never a term's. Kept with any post or page the import brings, however the posts already here are
    // imported.
    const postsPageKeys = [...source.posts, ...sourcePages].map((sp) => sp.key);
    if (content && source.postsPage?.oldPath && postsPageKeys.length) keep(source.postsPage.oldPath, null, { id: '', keys: postsPageKeys });
    // Every category's and tag's own archive on the old site, under its installation, in the folder its settings put
    // it in: a category under another at its parents' address (`/thema/essen/kuchen/`), and at its own slug alone, which
    // WordPress sends on there.
    if (oldFolders) {
      for (const tax of taxes) {
        const folder = tax === 'categories' ? oldFolders.category : oldFolders.tag;
        if (folder)
          for (const [slug, term] of bySlug[tax]) {
            if (term.path) keep(`${home}/${folder}${term.path}`, tax, term);
            keep(`${home}/${folder}${slug}`, tax, term);
          }
      }
      // And each author's, which goes to their archive here, or the collection's index.
      if (oldFolders.author) for (const [slug, author] of byAuthor) keep(`${home}/${oldFolders.author}${slug}`, null, author);
    }
    // Then any other archive address the posts link to (a category under another: `/category/farming/soil/`).
    for (const row of oldSiteLinks) {
      const old = oldTermAddress(row.url, home, mount, oldFolders);
      const term = old && bySlug[old.taxonomy].get(`/${old.slug}/`);
      if (!old || !term) continue;
      const to = keep(old.address, old.taxonomy, term);
      if (!to) continue;
      row.to = to;
      const from = websiteRoute(mount, old.address);
      if (from && archiveRedirects.find((r) => lower(r.from) === lower(from))?.pending) row.pending = true;
    }
    // Then the texts' links to the archives of the terms the import brings go to them on this website, wherever it is
    // published (#2278): to the term's own archive when it is there however the posts already here are imported, else
    // to the collection's index. Only while the website has that index; otherwise they stay the old site's.
    // Each chosen way (skipping the posts already here or updating them) narrows those to its own: see selectPlan.
    const local = new Map<string, LinkValue | null>();
    const live = { skip: new Set<string>(), update: new Set<string>() };
    // The term an earlier import of this very site sends this address to, while a post it brought is filed under it
    // (another site's "soil" is another category).
    const earlierTerm = (address: string, tax: TaxonomyId): { id: string; keys: string[] } | undefined => {
      const from = websiteRoute(mount, address);
      const r = from === null ? undefined : kept.get(lower(from));
      const to = r && r.archiveOf === collectionId && 'to' in r && typeof r.to === 'string' ? redirectTargetKey(r.to) : undefined;
      const sent = to?.match(/\/([^/]+)\/$/)?.[1];
      const id = sent && to === lower(archiveRoute(route, { taxonomy: tax, id: sent }, 1)) ? sent : '';
      const fromSite = Object.values(existing?.entries ?? {}).some(
        (e) => e.imported?.kind === 'wordpress' && e.imported.site === source.siteKey && !!e.terms?.[tax]?.includes(id)
      );
      return fromSite && isTermId(id) && Object.hasOwn(existing?.settings.taxonomies?.[tax]?.terms ?? {}, id)
        ? { id, keys: [] }
        : undefined;
    };
    // The old site's posts page (#4102), by its address or by its ID, is the collection's index here.
    const postsPageLink = (url: string): boolean => {
      const posts = source.postsPage;
      if (!indexed || !posts || !content) return false;
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return false;
      }
      if (u.origin !== source.site) return false;
      let path = u.pathname;
      try {
        path = decodeURIComponent(path);
      } catch {
        return false;
      }
      const keys = [...u.searchParams.keys()];
      if (!keys.length) return !!posts.oldPath && lower(`${path.replace(/\/+$/, '')}/`) === lower(posts.oldPath);
      // By its ID at the site's own address, whatever else the link asks.
      return (
        [`${home}/`, `${home}/index.php`, ...(home ? [home] : [])].includes(path) && u.searchParams.get('page_id')?.trim() === posts.id
      );
    };
    const archiveLink = (url: string): LinkValue | null => {
      if (local.has(url)) return local.get(url)!;
      // A site with plain addresses links its archives by their queries; one by WordPress's own folder is read too.
      const read = {
        category: oldFolders?.category ?? WORDPRESS_FOLDERS.category!,
        tag: oldFolders?.tag ?? WORDPRESS_FOLDERS.tag!,
        author: null
      };
      const at = indexed ? archiveAddress(url, source.site ?? '', home, source.categorySlugs ?? {}, read, paths) : null;
      // A query names its grouping, whatever folders the two share.
      const old = at ? oldTermAddress(at.url, home, mount, read, at.taxonomy) : null;
      // A term the import brings, or one an earlier import of the site brought: the one it sends this very address to.
      // A category under another by its own slug alone too, which an earlier import may have kept in its place.
      const short = old?.taxonomy === 'categories' ? `${home}/${read.category}/${old.slug}/` : null;
      const term = old
        ? (bySlug[old.taxonomy].get(`/${old.slug}/`) ??
          earlierTerm(old.address, old.taxonomy) ??
          (short && short !== old.address ? earlierTerm(short, old.taxonomy) : undefined))
        : undefined;
      let to: LinkValue | null = postsPageLink(url) ? { type: 'collection', target: collectionId } : null;
      // An author's old archive (#4339): to their profile's archive here, when it is there however the posts already
      // here are imported, else to the collection's index. Only for an author whose profile has an archive here.
      const oldAuthor = !to && at && !at.taxonomy && !old ? oldAuthorAddress(at.url, home, mount, oldFolders) : null;
      const writer = oldAuthor ? byAuthor.get(`/${oldAuthor}/`) : undefined;
      if (writer?.authorId && authorsOn && profileSlug.has(writer.authorId)) {
        const skip = authorLiveSkipping(writer.authorId);
        const update = authorLiveUpdating(writer.authorId);
        if (skip) live.skip.add(`@author\n${writer.authorId}`);
        if (update) live.update.add(`@author\n${writer.authorId}`);
        to =
          skip || update
            ? { type: 'collection', target: collectionId, authorId: writer.authorId }
            : { type: 'collection', target: collectionId };
      }
      if (!to && old && term) {
        const skip = termsOn && liveSkipping(old.taxonomy, term.id);
        const update = termsOn && liveUpdating(old.taxonomy, term.id);
        if (skip) live.skip.add(`${old.taxonomy}\n${term.id}`);
        if (update) live.update.add(`${old.taxonomy}\n${term.id}`);
        to =
          skip || update
            ? { type: 'collection', target: collectionId, term: { taxonomy: old.taxonomy, id: term.id } }
            : { type: 'collection', target: collectionId };
      }
      local.set(url, to);
      return to;
    };
    menuAuthorLink = (url: string) => {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return null;
      }
      const slug = origin === source.site ? oldAuthorAddress(url, home, mount, oldFolders) : null;
      const writer = slug ? byAuthor.get(`/${slug}/`) : undefined;
      return writer?.authorId && authorsOn && profileSlug.has(writer.authorId)
        ? { type: 'collection', target: collectionId, authorId: writer.authorId }
        : null;
    };
    const relinkArchive = (span: RichSpan): RichSpan => {
      // What a link said about another site's page means nothing on this one.
      const to = span.link?.type === 'url' ? archiveLink(span.link.target) : null;
      return to ? { ...span, link: { ...to, ...(span.link!.newTab ? { newTab: true } : {}) } } : span;
    };
    for (const p of posts) p.body = p.body.map((b) => mapRuns(b, (spans) => spans.map(relinkArchive)));
    for (const p of pages) p.sections = p.sections.map((section) => section.map((b) => mapRuns(b, (spans) => spans.map(relinkArchive))));
    // Those go to the website's own pages now, so the review no longer lists them among the old site's.
    // A Page Builder section's link stays at its address (#2154): a section's links can't go to an archive's term.
    const sectionUrls = new Set(
      pages.flatMap((p) => (p.widgets ?? []).flatMap((w) => propLinks(w.props))).flatMap((l) => (l.type === 'url' ? [l.target] : []))
    );
    for (let i = oldSiteLinks.length - 1; i >= 0; i--)
      if (local.get(oldSiteLinks[i].url) && !sectionUrls.has(oldSiteLinks[i].url)) oldSiteLinks.splice(i, 1);
    archiveTermsLive.skip = [...live.skip];
    archiveTermsLive.update = [...live.update];
    // The old site's feed goes to the website's (#3660): readers and email services keep its address. Its comments' and
    // categories' feeds have nothing to go to, since the website has none.
    if (withPosts && !target) {
      const address = `${home}/feed/`;
      const from = websiteRoute(mount, address);
      const k = from === null ? '' : lower(from);
      const was = from === null ? undefined : kept.get(k);
      // Followed through any other old addresses it leads on through, as the website follows them.
      let end = was;
      for (let hops = 0; typeof end?.to === 'string' && kept.has(redirectTargetKey(end.to)) && hops < 20; hops++)
        end = kept.get(redirectTargetKey(end.to))!;
      const holder = from === null ? undefined : (taken.get(k) ?? archiveRouteOwner(state, from, collectionId));
      // A post's old address the import keeps: a new post's always, one already here only when it is updated.
      const claims = (p: PlannedPost) =>
        [p.redirectFrom, ...(p.addressRedirects ?? [])].some((a) => typeof a === 'string' && lower(a) === k);
      const lost =
        from === null
          ? outside(mount)
          : (redirectSourceProblem(from)?.replace(/\.$/, '') ??
            (redirects.has(k) || planned.has(k) || posts.some((p) => !p.existing && claims(p))
              ? 'it is the address of an imported post'
              : pageRoutes.has(k) || pageRedirects.has(k)
                ? 'it is the address of an imported page'
                : archiveRedirects.some((r) => lower(r.from) === k)
                  ? 'it is the old address of a category’s or tag’s archive the import keeps'
                  : was
                    ? typeof end?.to === 'string' && redirectTargetKey(end.to) === RSS_HREF
                      ? null
                      : 'it already sends visitors somewhere else'
                    : holder
                      ? heldBy(holder)
                      : // The collection's own address and its archive folders, which the engine keeps for its archive.
                        withPosts && archived && (lower(from) === lower(route) || underArchiveFolder(route, from, folders))
                        ? `it is the address of the ${name} collection's archive pages`
                        : null));
      // An address a post or page already here now has goes to it only when it is updated: skipping, it is free.
      const here = !lost && !was && (aliases.has(k) || posts.some((p) => !!p.existing && claims(p)));
      if (lost) feedRedirect = { from: address, lost };
      else if (here)
        feedRedirect = {
          from: address,
          lost: 'it is the old address of a post or page already here, which updating it keeps',
          skipped: from!
        };
      else if (!was) feedRedirect = { from: from! };
    }
  }
  // An old category's or tag's address a post or page already here now has (its permalink changed to it) goes on to
  // the term's archive, which the posts bring whichever way the import goes: the post or page doesn't keep it.
  for (const r of archiveRedirects) {
    const owner = aliases.get(lower(r.from));
    const target = owner?.post ?? owner?.page;
    if (!target) continue;
    delete target.redirectFrom;
    target.lostAddress = target.oldPath;
    target.notes.push(
      `Its old address (${target.oldPath}) can’t keep working, because it is the old address of a category’s or tag’s archive the import keeps.`
    );
    if (owner!.post) delete postAddresses[lower(r.from)];
  }
  // The old site's settings (#3705), and the pictures of those chosen.
  const settings = source.settings ? planSettings(state, source.settings, media, used, missing, opts.settings) : undefined;
  // The menus' links, to the posts, pages and terms as the import makes them (#3706). A menu's link to a term never adds one.
  let earlier: Record<string, string> | undefined;
  const menus = source.menus?.length
    ? planMenus(source.menus, {
        collectionId,
        entryIds,
        pageIds,
        termId: (tax, label) => byLabel.get(tax)?.get(lower(label.trim().slice(0, 80).trim())),
        postTypes: new Set((source.postTypes ?? []).filter((t) => t.chosen).map((t) => t.type)),
        ...(source.siteKey ? { siteKey: source.siteKey } : {}),
        pages: readerPages(state),
        ...(menuAuthorLink ? { authorLink: menuAuthorLink } : {}),
        earlierEntry: (postId) => {
          if (!source.siteKey) return undefined;
          earlier ??= knownPosts(state, collectionId).ids[source.siteKey] ?? {};
          return Object.hasOwn(earlier, postId) ? earlier[postId] : undefined;
        }
      })
    : [];
  const plan: PostImportPlan = {
    ...(front
      ? {
          frontPage: {
            title: clip(front.title || 'Untitled page', PAGE_TITLE_MAX).text,
            into: !!intoHome,
            sections: homePage!.rootIds.length,
            ...(homeReplaceable ? { replaceable: true as const } : {}),
            ...(homeReplaced ? { replace: true as const } : {})
          }
        }
      : postsHome
        ? { frontPage: { title: name, into: !!homePosts, sections: homePage.rootIds.length, posts: true } }
        : {}),
    ...(homePosts ? { homePosts } : {}),
    ...(settings ? { settings, content } : {}),
    ...(starterOffers.length
      ? {
          starterPages: starterOffers.map((o) => ({
            key: o.key,
            title: clip(o.p.title || 'Untitled page', PAGE_TITLE_MAX).text,
            route: o.starter.route,
            starter: o.starter.title,
            into: replacing.has(o.p.key)
          }))
        }
      : {}),
    source: {
      kind: source.kind,
      label: source.label,
      ...(source.site ? { site: source.site } : {}),
      ...(source.siteKey ? { siteKey: source.siteKey } : {}),
      ...(source.dump ? { dump: true as const } : {}),
      ...(source.postTypes ? { postTypes: source.postTypes } : {}),
      ...(source.readNote ? { readNote: source.readNote } : {})
    },
    collection: { id: collectionId, name, route, create: !existing && withPosts },
    taxonomies: taxChanged ? taxonomies : null,
    ...(fieldOffers.length
      ? { customFields: { offers: fieldOffers, existing: structuredClone(ownFields) as Record<string, unknown> } }
      : {}),
    termLabels: Object.fromEntries(
      Object.keys(TAXONOMIES).map((tax) => [
        tax,
        Object.fromEntries(Object.entries(taxonomies[tax]?.terms ?? {}).map(([id, v]) => [id, v.label]))
      ])
    ) as PostImportPlan['termLabels'],
    newTerms,
    newTermIds,
    addedTaxonomies,
    posts,
    ...(plannedAuthors.length ? { authors: plannedAuthors } : {}),
    pages: inMenuOrder(state, sourcePages, pages),
    ...(source.siteFiles && content ? { siteFiles: source.siteFiles } : {}),
    ...(content ? brandTokensOf(state, source) : {}),
    pageText: textSection ?? {},
    pageGallery: gallerySection ? { props: gallerySection.props, captions: gallerySection.captions, min: gallerySection.min } : null,
    media: source.media.filter((m) => used.has(m.key)),
    missing,
    skipped,
    oldSiteLinks,
    postAddresses,
    archiveRedirects,
    archiveRedirectsLost,
    ...(feedRedirect ? { feedRedirect } : {}),
    archiveSources,
    archiveLostSources,
    archiveTermsLive,
    mount,
    ...(menus.length ? { menus } : {}),
    problems,
    updateProblems
  };
  if (opts.check !== false) checkPlan(state, plan);
  return plan;
}

/** Why a page read by its address (#5617) is a draft, whatever its site has it as. */
const WEB_PAGE_DRAFT = 'a page read by its address always arrives as one, for you to look over';

/**
 * Page `p` of the source, imported before as page `pageId` and still in the project (#2276): kept at its own address,
 * and as updating it leaves it, its title, status, search settings and text the source's. Only the text sections the
 * import made are its text: those the author added stay. The website's Home page stays published.
 */
function plannedPageHere(
  state: ProjectState,
  p: SourcePage,
  pageId: string,
  text: { sections: RichText[]; gaps: number[]; cut: boolean; widgets: PlannedWidget[]; notes: string[]; linked: string[] },
  draftPageNotes: (linked: Iterable<string>) => string[],
  kind: ParsedSource['kind']
): PlannedPage {
  const here = state.pages[pageId];
  /** Whether top-level node `id` is a section of the theme's component `componentId`. */
  const sectionOf = (id: string, componentId: string) => {
    const n = Object.hasOwn(here.nodes, id) ? here.nodes[id] : undefined;
    return n?.kind === 'instance' &&
      Object.hasOwn(state.components, n.definitionId) &&
      state.components[n.definitionId].componentId === componentId
      ? n
      : undefined;
  };
  // The text sections the import made, still text sections at the top of the page: one wrapped in another or changed
  // into another kind of section is the author's now.
  const textNodes = here.rootIds.filter((id) => /^n_wptext\d+$/.test(id) && !!sectionOf(id, PAGE_TEXT_SECTION));
  const last = textNodes.length ? here.rootIds.indexOf(textNodes[textNodes.length - 1]) + 1 : here.rootIds.length;
  // The galleries the import made (#2230), those one after another a run, and how many runs come before each text section.
  const galleries: string[][] = [];
  const textGaps: number[] = [];
  let previous: 'text' | 'gallery' | null = null;
  for (const id of here.rootIds) {
    if (textNodes.includes(id)) {
      textGaps.push(galleries.length);
      previous = 'text';
    } else if (/^n_wpgallery\d+$/.test(id) && sectionOf(id, PAGE_GALLERY_SECTION)) {
      if (previous === 'gallery') galleries[galleries.length - 1].push(id);
      else galleries.push([id]);
      previous = 'gallery';
    } else if (/^n_wp(?:so|gb)\d+$/.test(id)) previous = null; // A Page Builder or block-editor section parts the galleries either side.
  }
  // Names for more of them, none any node of the page has: as many as the source's text has more of between two runs.
  const wanted = (sections: number[], gap: number) => sections.filter((g) => Math.min(g, galleries.length) === gap).length;
  let more = 0;
  for (let g = 0; g <= galleries.length; g++) more += Math.max(0, wanted(text.gaps, g) - wanted(textGaps, g));
  const newTextNodes: string[] = [];
  for (let n = 0; newTextNodes.length < more; n++)
    if (!Object.hasOwn(here.nodes, importedTextNodeId(n))) newTextNodes.push(importedTextNodeId(n));
  // The introduction showing the page's title as it is now, unless its words were changed.
  const intro = here.rootIds.find((id) => sectionOf(id, 'intro.page')?.props.heading === here.title);
  const existing = {
    draft: !!here.draft,
    textNodes,
    newTextNodes,
    textIndex: last,
    galleries,
    textGaps,
    rootIds: [...here.rootIds],
    ...(intro ? { introNodeId: intro } : {}),
    ...(p.unread ? { unread: true as const } : {})
  };
  const base = { key: p.key, from: p.from, pageId, route: here.route, ...(p.oldPath ? { oldPath: p.oldPath } : {}) };
  if (p.unread)
    return {
      ...base,
      title: here.title,
      draft: !!here.draft,
      sections: [],
      existing,
      notes: ['Its text could not be read this time, so updating leaves the page already here as it is.']
    };
  const notes = [...p.notes];
  const title = clip(p.title || 'Untitled page', PAGE_TITLE_MAX);
  if (title.cut) notes.push(`Its title was shortened to ${PAGE_TITLE_MAX} characters.`);
  const seo = p.seo ? plannedSeo(p.seo, notes) : undefined;
  notes.push(...text.notes);
  const draft = p.draft || text.cut;
  const draftReason = p.draftReason ?? (text.cut ? 'its text was longer than a page holds, so it was cut' : undefined);
  // The Home page can't be a draft: what the source keeps out of its website (private, protected, cut short) is never
  // put over it, published.
  if (draft && pageId === state.site.homePageId)
    return {
      ...base,
      title: here.title,
      draft: !!here.draft,
      sections: [],
      existing: { ...existing, kept: true },
      notes: [
        `It is the website’s Home page, which can’t be a draft, and ${draftReason ?? (kind === 'web-page' ? WEB_PAGE_DRAFT : 'the old site has it as one')}: updating leaves it as it is.`
      ]
    };
  if (!draft) notes.push(...draftPageNotes(text.linked));
  return {
    ...base,
    title: title.text,
    draft,
    ...(draftReason ? { draftReason } : {}),
    sections: text.sections,
    textGaps: text.gaps,
    ...(seo && Object.keys(seo).length ? { seo } : {}),
    existing,
    notes
  };
}

/**
 * The links to `site` the posts' and pages' text still has, by address, each counted once per post or page that
 * has it: most linked first. One to an old address the import keeps working for a post (`kept`, by the website's route
 * in lowercase, the folder it is published in, `mount`, taken off) says where it sends visitors.
 */
function linksToOldSite(
  posts: PlannedPost[],
  pages: PlannedPage[],
  site: string,
  kept: PostImportPlan['postAddresses'],
  mount: string
): OldSiteLink[] {
  const counts = new Map<string, { posts: number; pages: number }>();
  const count = (body: RichText, kind: 'posts' | 'pages') => {
    const urls = new Set<string>();
    for (const b of body)
      for (const s of spanRuns(b).flat()) {
        if (s.link?.type !== 'url') continue;
        try {
          if (new URL(s.link.target).origin === site) urls.add(s.link.target);
        } catch {
          // No address: nothing of the old site's.
        }
      }
    for (const u of urls) {
      const n = counts.get(u) ?? { posts: 0, pages: 0 };
      n[kind]++;
      counts.set(u, n);
    }
  };
  for (const p of posts) count(p.body, 'posts');
  // A page's sections' links are counted as its text's are (#2154).
  for (const p of pages)
    count(
      [
        ...p.sections.flat(),
        ...(p.widgets ?? []).map((w): RichBlock => ({ type: 'p', spans: propLinks(w.props).map((link) => ({ text: ' ', link })) }))
      ],
      'pages'
    );
  return [...counts]
    .map(([url, n]): OldSiteLink => {
      const at = keptAddressOf(url, mount);
      const to = at !== null && Object.hasOwn(kept, at) ? kept[at] : undefined;
      return {
        url,
        posts: n.posts,
        ...(n.pages ? { pages: n.pages } : {}),
        ...(to ? { to: to.to, post: true as const, ...(to.pending ? { pending: true as const } : {}) } : {})
      };
    })
    .sort((a, b) => b.posts + (b.pages ?? 0) - a.posts - (a.pages ?? 0) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
}

/**
 * The old site's address of a category's or tag's archive `url` names, as it spells it in full: the address itself
 * (`/category/soil/`, which oldTermAddress reads), or the one WordPress gives an archive it read by its query at the
 * site's own address (`/?cat=3`, `/?tag=soil`: #2278). Null for an address of another site, or another query.
 */
function archiveAddress(
  url: string,
  site: string,
  home: string,
  categorySlugs: Record<string, string>,
  folders: { category: string; tag: string },
  categoryPaths: Record<string, string>
): { url: string; taxonomy?: TaxonomyId } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== site) return null;
  const keys = [...u.searchParams.keys()];
  if (!keys.length) return { url };
  // The site's own address, as `home` spells it (decoded), however the link escaped it.
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (keys.length !== 1 || ![`${home}/`, `${home}/index.php`, ...(home ? [home] : [])].includes(path)) return null;
  const cat = u.searchParams.get('cat')?.trim();
  const tag = u.searchParams.get('tag')?.trim();
  const slug = cat ? (Object.hasOwn(categorySlugs, cat) ? categorySlugs[cat] : undefined) : tag;
  if (!slug || slug.includes('/') || slug === '.' || slug === '..') return null;
  const folder = (cat ? folders.category : folders.tag).split('/').map(encodeURIComponent).join('/');
  // A category under another at its parents' address, as WordPress links it.
  const term = (cat && Object.hasOwn(categoryPaths, slug) ? categoryPaths[slug] : slug).split('/').map(encodeURIComponent).join('/');
  return {
    url: `${u.origin}${u.pathname.replace(/\/(index\.php)?$/, '')}/${folder}/${term}/`,
    taxonomy: cat ? 'categories' : 'tags'
  };
}

/** WordPress's own folders for a site's archives: an export's, which names no settings. */
const WORDPRESS_FOLDERS: WordPressFolders = { category: 'category', tag: 'tag', author: 'author' };

/**
 * The website's route, in lowercase, an old site's address is kept at; null for any other, and for one WordPress read
 * by its query (`/?p=7`), which names something other than what is at its path.
 */
function keptAddressOf(url: string, mount: string): string | null {
  try {
    const u = new URL(url);
    if (['p', 'page_id', 'cat', 'tag'].some((k) => !!u.searchParams.get(k)?.trim())) return null;
    const path = `${decodeURIComponent(u.pathname).replace(/\/+$/, '')}/`;
    const at = onWebsite(mount, path);
    return at === null ? null : lower(at);
  } catch {
    return null;
  }
}

/**
 * The old site's address `url` asks for, as a route spells it from the host's root, or null for one with a query (a
 * later page, a search) or one spelled otherwise than it would be kept (it would be kept at an address it never asks
 * for). `mount` is the folder the website is published in, the website's own spelling, never a route's.
 */
function oldAddressOf(url: string, mount: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  // A part that reads as two once decoded (`events%2Fsoil`) is no address a route can spell.
  if (u.search || /%2f/i.test(u.pathname)) return null;
  let typed = u.pathname;
  try {
    typed = decodeURIComponent(typed);
  } catch {
    return null;
  }
  const address = `${typed.replace(/\/+$/, '')}/`;
  const at = onWebsite(mount, address);
  const asked = at ?? address;
  return normalizeRoute(asked, { oldAddress: true }) === asked ? address : null;
}

/**
 * A WordPress category or tag archive's address (`/category/soil-science/`, or `/category/farming/soil-science/` for
 * a category under another; `/tag/nitrogen/`), in the `folders` the site's settings put them in (`/thema/kuchen/`,
 * #4103), as a route, with the grouping and the term's ID there (its last part: WordPress's IDs for terms are unique in
 * their grouping), or null for any other address, and for every address of a site with plain ones. `home` is the path
 * the site is installed at ("" at the root), and `mount` the folder the website is published in: the address is the
 * old site's, as it is spelled from the host's root.
 */
function oldTermAddress(
  url: string,
  home: string,
  mount: string,
  folders: WordPressFolders | null,
  only?: TaxonomyId
): { address: string; taxonomy: TaxonomyId; slug: string } | null {
  const address = folders ? oldAddressOf(url, mount) : null;
  // Inside the site's own installation (`/news/category/soil/` for one at /news), read from there.
  if (!folders || !address?.startsWith(`${home}/`)) return null;
  const rest = address.slice(home.length + 1, -1);
  const under = (folder: string | null) => (folder && rest.startsWith(`${folder}/`) ? rest.slice(folder.length + 1).split('/') : null);
  const category = only === 'tags' ? null : under(folders.category);
  const tag = category || only === 'categories' ? null : under(folders.tag);
  // A later page of an archive (`/category/news/page/2/`) is no term of its own, and a tag is never under another.
  const parts = category ?? (tag?.length === 1 ? tag : null);
  if (!parts || parts.some((p) => !p) || (parts.length >= 3 && parts[parts.length - 2] === 'page' && /^\d+$/.test(parts[parts.length - 1])))
    return null;
  return { address, taxonomy: category ? 'categories' : 'tags', slug: parts[parts.length - 1] };
}

/**
 * The slug of the author whose archive on the old site `url` is (`/author/sam/` under its installation, in the folder
 * its settings put authors' archives in), or null for any other address: a later page of one is no author of its own.
 */
function oldAuthorAddress(url: string, home: string, mount: string, folders: WordPressFolders | null): string | null {
  const address = folders?.author ? oldAddressOf(url, mount) : null;
  if (!folders?.author || !address?.startsWith(`${home}/${folders.author}/`)) return null;
  const parts = address.slice(home.length + folders.author.length + 2, -1).split('/');
  return parts.length === 1 && parts[0] ? parts[0] : null;
}

/**
 * The error behind each plan checkPlan refused, by the plan. Import shows only the problem it words; this keeps what
 * stopped it, for a test to tell the engine refusing a plan from a failure.
 */
export const planCheckFailures = new WeakMap<PostImportPlan, unknown>();

/**
 * What the engine would refuse of `plan`, made against `state`, found before anything changes and added to its
 * problems: every picture stands in for a library image. A plan that already has a problem is not checked. With
 * `spend`, the plan is checked by handing its posts to the engine as they are, without a copy: nothing of it may be
 * read afterwards but its problems. Returns its menus (#3706) as the project the import leaves has them: which links
 * stay, and where each menu can go (none for a plan that can't be imported).
 */
export function checkPlan(state: ProjectState, plan: PostImportPlan, opts: { spend?: boolean } = {}): MenuOffer[] {
  if (plan.problems.length) return [];
  const stand = new Map(plan.media.map((m) => [m.key, m.key]));
  const s = { ...state, assets: { ...state.assets, assets: { ...state.assets.assets } } };
  for (const m of plan.media) {
    // A file a post links to stands in for a library file of its kind (#3876), as a picture does for an image.
    const f = m.file
      ? ((m.path ? formatOfExtension(extname(m.path)) : linkedFileFormat(m.ref)) ?? {
          ext: 'pdf',
          mime: 'application/pdf',
          kind: 'document' as const
        })
      : null;
    s.assets.assets[m.key] = {
      id: m.key,
      name: m.key,
      file: `static/assets/${m.key}.${f ? f.ext : 'png'}`,
      mime: f ? f.mime : 'image/png',
      bytes: 1,
      hash: m.key,
      kind: f ? f.kind : 'image',
      createdAt: ''
    } as AssetRecord;
  }
  try {
    const ops = planOperations(plan, stand);
    // Each operation as the session checks it, then the batch as the engine applies it.
    for (const op of ops) {
      const v = validateOperation(op);
      if (!v.ok) throw new Error(v.message);
    }
    const after = applyOperations(s, ops, { ownOperations: !!opts.spend }).state;
    return plan.menus ? menuOffers(after, plan.menus) : [];
  } catch (e) {
    planCheckFailures.set(plan, e);
    plan.problems.push(`The posts can’t be imported: ${(e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '')}`);
    return [];
  }
}

type SectionCheck = (link: LinkValue, notes: LinkNotes) => void;

/**
 * Names a link to a section the import can't find: a page's that its page doesn't have, and one within the post, whose
 * imported text has no section IDs. Each keeps the section it names.
 */
function sectionCheck(state: ProjectState): SectionCheck {
  const ids = new Map<string, Set<string>>();
  return (link, notes) => {
    if (link.type === 'anchor')
      notes.add(`#${link.target}`, 'was kept, but an imported post’s text has no section with that ID: check where it goes.');
    if (link.type !== 'page' || !link.anchor || !Object.hasOwn(state.pages, link.target)) return;
    let found = ids.get(link.target);
    if (!found) ids.set(link.target, (found = pageIds(state, link.target)));
    if (!found.has(link.anchor))
      notes.add(
        `${state.pages[link.target].route}#${link.anchor}`,
        'was kept, but that page has no section with that ID: check where it goes.'
      );
  };
}

/** The most reasons for leaving pictures out that a post's notes spell out. */
const MAX_REASONS_NOTED = 3;

/** An image block of a post's or page's text. */
type ImageBlock = Extract<RichBlock, { type: 'image' }>;

/** The row for the picture `id` that post or page `item` goes without, `m` what was read of it. */
/** Source `source` with its posts and pages left out, said in what it skips: only its site's settings come (#3705). */
function withoutContent(source: ParsedSource): ParsedSource {
  const posts = source.posts.length;
  const pages = source.pages?.length ?? 0;
  const left = [posts ? (posts === 1 ? 'A post' : `${posts} posts`) : '', pages ? (pages === 1 ? 'a page' : `${pages} pages`) : '']
    .filter(Boolean)
    .join(' and ');
  return {
    ...source,
    posts: [],
    ...(source.pages ? { pages: [] } : {}),
    skipped: [
      ...(left ? [`${left.charAt(0).toUpperCase()}${left.slice(1)}: only the site’s settings are chosen for this import.`] : []),
      ...source.skipped
    ]
  };
}

/**
 * Whether Home shows collection `collectionId`'s posts already: a Posts section of the site's design listing them.
 * Null when Home can't: the design has no Posts section.
 */
function homeShowsPosts(state: ProjectState, collectionId: string): boolean | null {
  const def = catalogueComponent(state, POSTS_COMPONENT_ID);
  const home = state.pages[state.site.homePageId];
  if (!def || !home) return null;
  // A section naming no collection lists Posts'; one kept to a category or tag lists only some of them.
  return Object.values(home.nodes).some(
    (n) =>
      n.kind === 'instance' &&
      n.definitionId === def.id &&
      ((n.props.collection as string | undefined) || POSTS_COLLECTION_ID) === collectionId &&
      !String(n.props.category ?? '').trim() &&
      !String(n.props.tag ?? '').trim()
  );
}

/** The pictures of the settings a plan brings (#3705), by their keys among its media. */
function settingPictures(plan: PostImportPlan): string[] {
  return (plan.settings ?? []).flatMap((x) => (x.chosen && x.picture ? [x.picture] : []));
}

/** A color or font the old site declares, as the review shows it and as it would be set (#5513). */
export interface PlannedBrandRow {
  /** The style it sets, or adds: the theme's own (`color.brand`) or one of the author's. */
  id: string;
  label: string;
  group: 'color' | 'font';
  value: string;
  /** Whether it sets one of the theme's styles rather than adding one. */
  theme: boolean;
}

/** The old site's declared colors and fonts as saved styles, with the rows that name them (#5513). */
export interface PlannedBrandTokens {
  styles: PresetStyles;
  rows: PlannedBrandRow[];
}

/**
 * The colors and fonts `source` declares (#5513), placed on the styles of the theme the site has now: those that set
 * one of its styles, and those added as the author's own. Nothing when it declares none the styles take.
 */
function brandTokensOf(state: ProjectState, source: ParsedSource): { brandTokens?: PlannedBrandTokens } {
  if (!source.brandTokens?.length) return {};
  try {
    // A font the site can't show (its first family neither installed nor a system font nor one of the project's) is
    // left out, as applying it would be: the review offers only what the import then sets.
    const entries = source.brandTokens.filter((e) => {
      if (e.type !== 'fontFamily') return true;
      const stack = dtcgFontFamily(e.value);
      return stack.ok && !('error' in resolveFontStack(state, stack.value));
    });
    if (!entries.length) return {};
    const theme = dtcgThemeTokens(siteTheme(state).tokens, state.tokens.overrides);
    const read = mapImportTokens(entries, entries.length, theme);
    const rows: PlannedBrandRow[] = [];
    for (const m of read.mapped) {
      if (m.group !== 'color' && m.group !== 'font') continue;
      const custom = read.styles.custom.find((c) => c.id === m.id);
      const value = m.theme ? read.styles.overrides[m.id] : custom?.value;
      if (typeof value !== 'string') continue;
      const label = m.theme ? (read.styles.themeTokens[m.id]?.label ?? m.id) : (custom?.label ?? m.id);
      rows.push({ id: m.id, label, group: m.group, value, theme: m.theme });
    }
    return rows.length ? { brandTokens: { styles: read.styles, rows } } : {};
  } catch {
    return {};
  }
}

/** The longest language code a site takes (`site.update`). */
const SITE_LANGUAGE_CHARS = 20;

/** The words a row names the setting by, in the pictures left out. */
const SETTING_LABELS: Record<PostImportSettingKey, string> = {
  name: 'Site name',
  tagline: 'Tagline',
  language: 'Language',
  icon: 'Site icon',
  logo: 'Logo'
};

/**
 * The old site's settings `settings` beside the project's (#3705), each chosen as `chosen` says (absent: those that
 * change something and can). A picture found is used (`used`); one not found is named in `missing`, which can offer to
 * download it, and comes once it is there.
 */
function planSettings(
  state: ProjectState,
  settings: SourceSettings,
  media: Map<string, SourceMedia>,
  used: Set<string>,
  missing: PostImportPlan['missing'],
  chosen: readonly PostImportSettingKey[] | undefined
): PlannedSetting[] {
  const site = state.site;
  const rows: PlannedSetting[] = [];
  /** A setting that can't come as it is is never brought. */
  const text = (key: PostImportSettingKey, value: string, now: string, problem?: string | null) => {
    const same = value === now;
    rows.push({
      key,
      value,
      now,
      chosen: !problem && (chosen ? chosen.includes(key) : !same),
      ...(same ? { same: true as const } : {}),
      ...(problem ? { problem } : {})
    });
  };
  if (settings.name) {
    text('name', clip(settings.name, TEXT_LIMITS.siteName).text, site.name);
  }
  if (settings.tagline) {
    text('tagline', clip(settings.tagline, TEXT_LIMITS.siteDescription).text, site.description ?? '');
  }
  if (settings.language) {
    // As the project spells it when it is the same: `en-us` is `en-US`.
    const now = site.language ?? '';
    const value = lower(settings.language) === lower(now) ? now : settings.language;
    text(
      'language',
      value,
      now,
      value === now
        ? null
        : value.length > SITE_LANGUAGE_CHARS
          ? `Language must be a code of at most ${SITE_LANGUAGE_CHARS} characters.`
          : siteLanguageProblem(state, value)
    );
  }
  for (const key of ['icon', 'logo'] as const) {
    const k = settings[key];
    if (!k) continue;
    const m = media.get(k);
    const nowId = key === 'icon' ? site.favicon : site.identity?.logo;
    const now = nowId ? (state.assets.assets[nowId]?.name ?? '') : '';
    const file = (m?.path ?? m?.ref ?? k).split(/[\\/]/).pop() || k;
    // A picture not found is still brought, once it is downloaded.
    const brings = chosen ? chosen.includes(key) : true;
    const problem = m?.path ? undefined : (m?.problem ?? 'it was not found');
    rows.push({ key, value: file, now, chosen: brings, ...(problem ? { problem } : { picture: k }) });
    if (!brings) continue;
    if (!problem) used.add(k);
    else
      missing.push({
        post: SETTING_LABELS[key],
        picture: m?.picture ?? k,
        ref: m?.ref ?? k,
        problem,
        ...(m?.notFound ? { notFound: true as const } : {}),
        ...(m?.download ? { download: m.download } : {}),
        ...(m?.downloadFailed ? { downloadFailed: true as const } : {})
      });
  }
  return rows;
}

/**
 * The site.update bringing the settings plan `plan` chooses (#3705), with each picture's library ID (`assetIds`): a
 * picture that did not come in leaves the project's own, and so does one that is already the project's (`now`, the
 * site as it is). Null when it brings none.
 */
export function settingsUpdate(plan: PostImportPlan, assetIds: Map<string, string>, now?: ProjectState['site']): EditOperation | null {
  const op: Record<string, unknown> = {};
  for (const x of plan.settings ?? []) {
    if (!x.chosen || x.same) continue;
    if (x.key === 'name') op.name = x.value;
    else if (x.key === 'tagline') op.description = x.value;
    else if (x.key === 'language') op.language = x.value;
    else {
      const id = x.picture ? assetIds.get(x.picture) : undefined;
      if (!id || id === (x.key === 'icon' ? now?.favicon : now?.identity?.logo)) continue;
      if (x.key === 'icon') op.favicon = id;
      else op.identity = { logo: id };
    }
  }
  return Object.keys(op).length ? ({ type: 'site.update', ...op } as EditOperation) : null;
}

function missingRow(item: { title: string; key: string }, id: string, m: SourceMedia | undefined): PostImportPlan['missing'][number] {
  return {
    post: item.title,
    key: item.key,
    picture: m?.picture ?? id,
    ref: m?.ref ?? id,
    problem: m?.problem ?? 'it was not found',
    ...(m?.notFound ? { notFound: true as const } : {}),
    ...(m?.download ? { download: m.download } : {}),
    ...(m?.downloadFailed ? { downloadFailed: true as const } : {}),
    ...(m?.file ? { file: true as const } : {})
  };
}

/**
 * The pictures of the text of post or page `item`, as its text keeps them: `keep` gives one found where they are (`picturesIn`),
 * its description and caption within their limits, or null for one that was not (named in `missing`); `noted` then
 * says in the item's notes what was left out or shortened.
 */
function pictureKeeper(
  item: { title: string; key: string },
  media: Map<string, SourceMedia>,
  missing: PostImportPlan['missing'],
  picturesIn: string
): { keep: (b: ImageBlock) => ImageBlock | null; noted: (notes: string[]) => void } {
  const lost = new Set<string>();
  /** The pictures left out for another reason than not being there, by that reason. */
  const skipped = new Map<string, { first: string; pictures: Set<string> }>();
  let shortened = 0;
  const keep = (b: ImageBlock): ImageBlock | null => {
    const m = media.get(b.assetId);
    if (!m?.path) {
      const row = missingRow(item, b.assetId, m);
      if (row.notFound) lost.add(row.picture);
      else {
        const group = skipped.get(row.problem);
        if (group) group.pictures.add(row.picture);
        else skipped.set(row.problem, { first: row.ref, pictures: new Set([row.picture]) });
      }
      missing.push(row);
      return null;
    }
    const caption = b.caption ? clip(b.caption, MAX_CAPTION) : undefined;
    const alt = clip(b.alt, TEXT_LIMITS.imageAlt);
    if (caption?.cut || alt.cut) shortened++;
    return { type: 'image', assetId: m.key, alt: alt.text, ...(caption?.text ? { caption: caption.text } : {}) };
  };
  const noted = (notes: string[]) => {
    if (shortened)
      notes.push(
        `${shortened === 1 ? 'A picture’s description or caption was' : `${shortened} pictures’ descriptions or captions were`} shortened to ${MAX_CAPTION} characters.`
      );
    if (lost.size)
      notes.push(
        `${lost.size === 1 ? 'A picture it shows was' : `${lost.size} pictures it shows were`} not found in ${picturesIn}, so ${lost.size === 1 ? 'it was' : 'they were'} left out.`
      );
    // A web picture's reason names its host, so a text can bring any number of reasons: the first few are said.
    const reasons = [...skipped];
    for (const [problem, { first, pictures }] of reasons.slice(0, MAX_REASONS_NOTED)) {
      const count = pictures.size;
      // A `data:` address can be hundreds of characters long.
      const named = first.length > 80 ? `${first.slice(0, 80)}…` : first;
      notes.push(
        count > 1
          ? `${count} pictures it shows (${named} and ${count - 1} more) were left out, each because ${problem}.`
          : `A picture it shows (${named}) was left out: ${problem}.`
      );
    }
    const others = new Set(reasons.slice(MAX_REASONS_NOTED).flatMap(([, g]) => [...g.pictures])).size;
    if (others)
      notes.push(`${others} more ${others === 1 ? 'picture it shows was' : 'pictures it shows were'} left out for other reasons.`);
  };
  return { keep, noted };
}

/**
 * A post's text as the entry keeps it: pictures that were not found left out (and named), links to other imported
 * posts pointed at their entries, descriptions and captions kept within their limits, and the whole within what an
 * entry's text holds.
 */
function planBody(
  p: SourcePost,
  media: Map<string, SourceMedia>,
  missing: PostImportPlan['missing'],
  entryIds: Map<string, string>,
  pageIds: Map<string, string>,
  notes: string[],
  noSection: SectionCheck,
  picturesIn: string
): { blocks: RichText; cut: boolean } {
  const sections = linkNotes();
  const relinkPages = pageRelinker(pageIds, notes);
  const relink = (spans: RichSpan[]): RichSpan[] =>
    relinkPages(spans).map((s) => {
      if (s.link) noSection(s.link, sections);
      return relinkPost(s, entryIds);
    });
  const pictures = pictureKeeper(p, media, missing, picturesIn);
  const out: RichBlock[] = [];
  for (const b of p.body) {
    if (isImageBlock(b)) {
      const kept = pictures.keep(b);
      if (kept) out.push(kept);
    } else out.push(mapRuns(b, relink));
  }
  pictures.noted(notes);
  // An entry's text has room for a long read; anything past that is cut, and said.
  notes.push(...sections.list());
  let blocks = cleanBlocks(out);
  let chars = 0;
  const fits: RichBlock[] = [];
  for (const b of blocks) {
    const n = isImageBlock(b)
      ? b.alt.length + (b.caption?.length ?? 0)
      : spanRuns(b)
          .flat()
          .reduce((m, s) => m + s.text.length, 0);
    if (fits.length >= MAX_ENTRY_BLOCKS || chars + n > MAX_ENTRY_CHARS) break;
    chars += n;
    fits.push(b);
  }
  const cut = fits.length < blocks.length;
  if (cut) {
    notes.push(`Its text was longer than a post holds, so it ends after ${fits.length} of its ${blocks.length} paragraphs.`);
    blocks = fits;
  }
  return { blocks, cut };
}

/** A span's link to a post of the import pointed at its entry, by the ID it is made with: one without keeps its words. */
function relinkPost(s: RichSpan, entryIds: Map<string, string>): RichSpan {
  if (s.link?.type !== 'entry' || !s.link.target.startsWith(POST_LINK_PREFIX)) return s;
  const target = entryIds.get(s.link.target.slice(POST_LINK_PREFIX.length));
  const { link, ...rest } = s;
  return target ? { ...rest, link: { ...link, target } as LinkValue } : rest;
}

/** The posts of the import a text links to, by key, and the entries already in the project it links to, as it was read. */
function entryLinksOf(body: RichText): { linkedPosts: Set<string>; linkedEntries: Set<string> } {
  const links = body.flatMap((b) => spanRuns(b).flat()).flatMap((s) => (s.link?.type === 'entry' ? [s.link.target] : []));
  return {
    linkedPosts: new Set(links.flatMap((t) => (t.startsWith(POST_LINK_PREFIX) ? [t.slice(POST_LINK_PREFIX.length)] : []))),
    linkedEntries: new Set(links.filter((t) => !t.startsWith(POST_LINK_PREFIX)))
  };
}

/**
 * Links to pages of the import pointed at their pages, by the IDs they are made with: one to a page the import does not
 * bring keeps its words, and the first such is named.
 */
function pageRelinker(pageIds: Map<string, string>, notes: string[]): (spans: RichSpan[]) => RichSpan[] {
  let said = false;
  return (spans) =>
    spans.map((s) => {
      if (s.link?.type !== 'page' || !s.link.target.startsWith(PAGE_LINK_PREFIX)) return s;
      const id = pageIds.get(s.link.target.slice(PAGE_LINK_PREFIX.length));
      if (id) return { ...s, link: { ...s.link, target: id } };
      if (!said) notes.push('A link to a page this import does not bring was left as plain words.');
      said = true;
      const { link: _link, ...rest } = s;
      return rest;
    });
}

/**
 * The props of the text section an imported page's text goes in, as the site's design has it (its own words left
 * empty: the page's title is in its introduction), or null when the design has no such section to hold text.
 */
function pageTextProps(state: ProjectState): Record<string, unknown> | null {
  const def = catalogueComponent(state, PAGE_TEXT_SECTION);
  const props = def ? (state.components[def.id] ?? def).properties : undefined;
  if (!props || props.body?.type !== 'richtext') return null;
  return Object.fromEntries(
    ['eyebrow', 'heading'].filter((k) => Object.hasOwn(props, k) && props[k].type === 'string').map((k) => [k, ''])
  );
}

/** The most characters the heading of the text section an imported page's text goes in takes; null when it has none. */
function pageTextHeadingMax(state: ProjectState): number | null {
  const def = catalogueComponent(state, PAGE_TEXT_SECTION);
  const heading = def ? (state.components[def.id] ?? def).properties.heading : undefined;
  return heading?.type === 'string' ? (heading.maxLength ?? DEFAULT_TEXT_MAX) : null;
}

/** Whether section `componentId` of the site's design can head a page: its heading's level can be the page's own, h1. */
function takesPageHeading(state: ProjectState, componentId: string): boolean {
  const def = catalogueComponent(state, componentId);
  const level = def ? (state.components[def.id] ?? def).properties.headingLevel : undefined;
  return level?.type === 'enum' && level.options.some((o) => o.value === 'h1');
}

/** The introduction a new page takes, headed by `title`, as the site's design has it; nothing when it has none. */
function pageIntro(state: ProjectState, title: string): { intro?: Record<string, string> } {
  const def = catalogueComponent(state, PAGE_INTRO_SECTION);
  const props = def ? (state.components[def.id] ?? def).properties : undefined;
  if (props?.heading?.type !== 'string') return {};
  return {
    intro: {
      heading: title,
      ...Object.fromEntries(
        ['eyebrow', 'lead'].filter((k) => Object.hasOwn(props, k) && props[k].type === 'string' && !props[k].required).map((k) => [k, ''])
      )
    }
  };
}

/**
 * The planned pages (`planned[i]` made from `source[i]`) in the order their new ones are made, which is the order the
 * Pages list shows them (#2155, #2716): the pages already here in the places the author gave them, then the new ones by
 * WordPress's `menu_order` (then as the export lists them), each page followed by the pages its address puts inside it.
 * Each is named to follow no page, so made in this order the engine lists it at the end of the section of the page
 * above its address (#2693): a page inside one already here goes at the end of that page's section.
 */
function inMenuOrder(state: ProjectState, source: SourcePage[], planned: PlannedPage[]): PlannedPage[] {
  const made = planned.filter((p) => !p.existing && !p.intoHome && !p.replaces);
  const byOrder = source
    .flatMap((p, i) => (planned[i].existing || planned[i].intoHome || planned[i].replaces ? [] : [{ p, page: planned[i] }]))
    .sort((a, b) => (a.p.menuOrder ?? 0) - (b.p.menuOrder ?? 0));
  const routes = new Map(byOrder.map((x) => [x.page.pageId, x.page.route]));
  const ids = [...state.site.pageOrder, ...byOrder.map((x) => x.page.pageId)];
  const order =
    parentFirstOrder(ids, (id) => routes.get(id) ?? (Object.hasOwn(state.pages, id) ? state.pages[id].route : undefined)) ?? ids;
  const rank = new Map(order.map((id, i) => [id, i]));
  const out = [...made].sort((a, b) => (rank.get(a.pageId) ?? 0) - (rank.get(b.pageId) ?? 0));
  // Those already here (skipped or updated, never made), the Home page's and a starter page's keep their places in the
  // export's order.
  let next = 0;
  return planned.map((p) => (p.existing || p.intoHome || p.replaces ? p : out[next++]));
}

/**
 * The props of the gallery an imported page's pictures go in (#2230), as the site's design has it (its own words left
 * empty), with the most pictures one holds, whether each takes a caption, and the most characters its heading takes (0
 * for none, #3654); or null when the design has no gallery.
 */
function pageGalleryProps(state: ProjectState): (NonNullable<PostImportPlan['pageGallery']> & { max: number; headingMax: number }) | null {
  const def = catalogueComponent(state, PAGE_GALLERY_SECTION);
  const props = def ? (state.components[def.id] ?? def).properties : undefined;
  const images = props?.images;
  // A gallery that fills itself, or takes no pictures of its own, has no room for the page's.
  if (!props || images?.type !== 'list' || images.feed || images.fields.image?.type !== 'image' || images.max === 0) return null;
  const caption = images.fields.caption;
  const max = Math.max(1, images.max ?? 24);
  const min = Math.max(1, images.min ?? 1);
  if (min > max) return null;
  return {
    props: Object.fromEntries(
      ['eyebrow', 'heading', 'lead'].filter((k) => Object.hasOwn(props, k) && props[k].type === 'string').map((k) => [k, ''])
    ),
    captions: caption?.type === 'string' ? Math.min(MAX_CAPTION, caption.maxLength ?? MAX_CAPTION) : 0,
    min,
    max,
    headingMax: props.heading?.type === 'string' ? (props.heading.maxLength ?? DEFAULT_TEXT_MAX) : 0
  };
}

/**
 * Fills the sections of the site's design a Page Builder widget of page `p` would (#2154), each with its props whole
 * and checked as the engine checks them, or null when the design has no such section or can't hold what the widget
 * says there: the widget then goes into the page's text. Its pictures not found in the chosen folder are left out
 * (`record`: and named in `missing`, and the page's notes), a hero then showing none.
 */
interface WidgetPlacer {
  place: (w: SourceWidget, record: boolean) => Array<Omit<PlannedWidget, 'at'>> | null;
  /** Updating page `here`: whether it still has the sections the import made of `w`, widget by widget in order. */
  keep: (w: SourceWidget) => 'kept' | 'text' | 'over';
  /** Says in `notes` how many of their pictures were left out. */
  noted: (notes: string[]) => void;
}

function widgetPlacer(
  state: ProjectState,
  p: SourcePage,
  media: Map<string, SourceMedia>,
  missing: PostImportPlan['missing'],
  picturesIn: string,
  here?: PageDoc
): WidgetPlacer {
  const left = new Set<string>();
  const definition = (componentId: string) => {
    const def = catalogueComponent(state, componentId);
    return def ? (state.components[def.id] ?? def) : undefined;
  };
  const place = (w: SourceWidget, record: boolean) => {
    const out: Array<Omit<PlannedWidget, 'at'>> = [];
    const lost: PostImportPlan['missing'] = [];
    for (const section of w.sections) {
      let componentId = section.componentId;
      // Its pictures, each found where the import's pictures are, or left out.
      let props = mapPropValues(section.props, {
        image: (img) => {
          const m = media.get(img.assetId);
          if (m?.path) return { assetId: m.key, alt: clip(img.alt, TEXT_LIMITS.imageAlt).text };
          // A section's picture is not offered for downloading of itself.
          const { download: _offer, ...row } = missingRow(p, img.assetId, m);
          lost.push(row);
          return { assetId: null, alt: '' };
        }
      }) as Record<string, unknown>;
      // A hero beside a picture that was not found shows its words alone.
      if (componentId === 'hero.split' && !(props.image as { assetId: string | null } | undefined)?.assetId) {
        const { image: _image, ...rest } = props;
        componentId = 'hero.centered';
        props = rest;
      }
      const def = definition(componentId);
      const whole = def ? completeProps(def.properties, props) : null;
      // A section's links go to pages and addresses: one to a post goes in the text, which links to its entry.
      if (!def || !whole || propLinks(whole).some((l) => l.type === 'entry')) return null;
      // Checked as the engine checks a section put on a page, before its pictures and the pages it links to exist.
      const checked = mapPropValues(whole, {
        image: (img) => ({ assetId: null, alt: img.alt }),
        link: (l) => (l.type === 'page' && l.target.startsWith(PAGE_LINK_PREFIX) ? { type: 'none', target: '' } : l)
      }) as Record<string, unknown>;
      try {
        for (const [k, v] of Object.entries(checked))
          normalizeProp(def.properties[k], v, state, `${def.name} → ${def.properties[k].label}`);
      } catch {
        return null;
      }
      // Its options the design has: one it lacks leaves the design's own.
      const variants = Object.fromEntries(
        Object.entries(section.variants ?? {}).filter(
          ([axis, option]) =>
            !!def.variantAxes && Object.hasOwn(def.variantAxes, axis) && Object.hasOwn(def.variantAxes[axis].options, option)
        )
      );
      out.push({
        componentId,
        props: whole,
        ...(Object.keys(variants).length ? { variants } : {}),
        ...(w.blocks ? { blocks: true as const } : {})
      });
    }
    if (record && out.length) {
      missing.push(...lost);
      for (const row of lost) left.add(row.picture);
    }
    return out.length ? out : null;
  };
  const noted = (notes: string[]) => {
    if (left.size)
      notes.push(
        `${left.size === 1 ? `A picture of its ${p.builder ?? 'Page Builder'} sections was` : `${left.size} pictures of its ${p.builder ?? 'Page Builder'} sections were`} left out: ${left.size === 1 ? 'it was' : 'they were'} not found in ${picturesIn}.`
      );
  };
  // The widgets the import made sections of are those it would now, the design as it is: their sections were named in
  // turn, so each widget's are found by their names. One whose sections the page no longer has at all came as text, or
  // its sections were removed: its words come as text.
  let made = 0;
  const numbered = { so: 0, gb: 0 };
  // A page with no block-editor section had its layouts come as its text (#3874): they take none of its allowance.
  const blockSections = !!here?.rootIds.some((id) => /^n_wpgb\d+$/.test(id));
  // One past the most sections a page is given was left out then, and is again (see planPageText).
  const keep = (w: SourceWidget): 'kept' | 'text' | 'over' => {
    if (w.blocks && !blockSections) return 'text';
    const would = place(w, false);
    if (!would) return 'text';
    if (made + would.length > MAX_PAGE_WIDGETS) return 'over';
    const from = numbered[w.blocks ? 'gb' : 'so'];
    const ids = would.map((_, i) => importedWidgetNodeId(from + i, !!w.blocks));
    made += would.length;
    numbered[w.blocks ? 'gb' : 'so'] += would.length;
    return here && ids.some((id) => here.rootIds.includes(id) && Object.hasOwn(here.nodes, id)) ? 'kept' : 'text';
  };
  return { place, keep, noted };
}

/** A prop no widget fills, empty: never the design's sample words, picture or link. Undefined leaves the design's own. */
function emptyProp(schema: PropSchema): unknown {
  switch (schema.type) {
    case 'string':
      return '';
    case 'richtext':
      return [];
    case 'link':
      return { type: 'none', target: '' };
    case 'image':
      return { assetId: null, alt: '' };
    case 'video':
      return { url: '' };
    case 'list':
      return schema.feed ? undefined : [];
    default:
      return undefined;
  }
}

/**
 * A section's (or a list item's) props, every one the design has: those `given` within their limits (text cut to fit),
 * the rest empty. Null when `given` names a prop the design doesn't have, or a list longer than it holds.
 */
function completeProps(schemas: Record<string, PropSchema>, given: Record<string, unknown>): Record<string, unknown> | null {
  if (Object.keys(given).some((k) => !Object.hasOwn(schemas, k))) return null;
  const out: Record<string, unknown> = {};
  for (const [k, schema] of Object.entries(schemas)) {
    const v = Object.hasOwn(given, k) ? given[k] : emptyProp(schema);
    if (v === undefined) continue;
    if (schema.type === 'string' && typeof v === 'string') out[k] = clip(v, schema.maxLength ?? DEFAULT_TEXT_MAX).text;
    else if (schema.type === 'list' && Object.hasOwn(given, k)) {
      if (!Array.isArray(v) || (schema.max !== undefined && v.length > schema.max)) return null;
      const items = v.map((item) =>
        item && typeof item === 'object' ? completeProps(schema.fields, item as Record<string, unknown>) : null
      );
      if (items.some((item) => !item)) return null;
      out[k] = items;
    } else out[k] = v;
  }
  return out;
}

type ImageProp = { assetId: string; alt: string };

/** A section's props with each picture (a media key) and link in them, nested in lists and text too, replaced. */
function mapPropValues(v: unknown, map: { image?: (img: ImageProp) => unknown; link?: (l: LinkValue) => unknown }): unknown {
  if (Array.isArray(v)) return v.map((x) => mapPropValues(x, map));
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  if (map.image && typeof o.assetId === 'string' && typeof o.alt === 'string') return map.image(o as ImageProp);
  if (typeof o.type === 'string' && typeof o.target === 'string' && !Array.isArray(o.spans) && !Array.isArray(o.items))
    return map.link ? map.link(o as unknown as LinkValue) : v;
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, mapPropValues(x, map)]));
}

/** Every link a section's props hold. */
function propLinks(props: Record<string, unknown>): LinkValue[] {
  const out: LinkValue[] = [];
  mapPropValues(props, { link: (l) => (out.push(l), l) });
  return out;
}

/** A section's links to pages of the import pointed at their pages, as a page's text's are (see pageRelinker). */
function relinkProps(props: Record<string, unknown>, relink: (spans: RichSpan[]) => RichSpan[]): Record<string, unknown> {
  return mapPropValues(props, { link: (l) => relink([{ text: ' ', link: l }])[0].link ?? { type: 'none', target: '' } }) as Record<
    string,
    unknown
  >;
}

/** Page `p`'s Page Builder widgets' links, as text (#2154): each widget's as text, and its sections' links. */
function widgetLinkBlocks(p: SourcePage): RichText {
  return (p.widgets ?? []).flatMap((w) => [
    ...w.fallback,
    ...w.sections.map((x): RichBlock => ({ type: 'p', spans: propLinks(x.props).map((link) => ({ text: ' ', link })) }))
  ]);
}

/** The pictures page `p`'s Page Builder sections show, as media keys (#2154). */
export function widgetPictures(p: PlannedPage): string[] {
  const out: string[] = [];
  for (const w of p.widgets ?? []) mapPropValues(w.props, { image: (img) => (out.push(img.assetId), img) });
  return out;
}

/**
 * The files (#3876) `value` links to, a text or a section's props, as media keys: a `document` link names one until the
 * import adds it to the library (planOperations).
 */
export function fileLinks(value: unknown): string[] {
  const out: string[] = [];
  mapPropValues(value, { link: (l) => (l.type === 'document' && out.push(l.target), l) });
  return out;
}

/** The files page `p`'s text links to, and a new page's Page Builder sections. */
export function pageFileLinks(p: PlannedPage): string[] {
  return [...fileLinks(p.sections), ...(p.existing ? [] : (p.widgets ?? []).flatMap((w) => fileLinks(w.props)))];
}

/**
 * Whether a planned page's section is a gallery: one holding only pictures (a text section holds none), under its heading
 * when it has one (#3654), as a text section's heading is its first block.
 */
export const isGallerySection = (section: RichText): boolean =>
  section.some(isImageBlock) && section.every((b, i) => isImageBlock(b) || (i === 0 && b.type === 'h2'));

/** The pictures the new pages of `pages` bring, as media keys: their galleries' and the ones they are shared with. */
function pagePictures(pages: PlannedPage[]): string[] {
  return pages.flatMap((p) =>
    p.existing
      ? []
      : [
          ...p.sections.flatMap((x) => x.flatMap((b) => (isImageBlock(b) ? [b.assetId] : []))),
          ...widgetPictures(p),
          ...(p.socialImage ? [p.socialImage] : [])
        ]
  );
}

/**
 * The picture post or page `p` is shared with on social media (#2230): the first it names that was found in the chosen
 * folder. One wanted before it that was not found is named, in `missing` too unless the same row is there already.
 */
function sharingPicture(
  p: SourcePost | SourcePage,
  media: Map<string, SourceMedia>,
  missing: PostImportPlan['missing'],
  notes: string[]
): string | undefined {
  const wanted = p.socialImages ?? [];
  const found = wanted.find((k) => media.get(k)?.path);
  const first = wanted[0];
  if (first === undefined || found === first) return found;
  const m = media.get(first);
  const ref = m?.ref ?? first;
  const problem = m?.problem ?? 'it was not found';
  // A row that offers something else (a widget's offers no download, a long address is cut) is not this one.
  const row = missingRow(p, first, m);
  if (
    !missing.some((x) => x.key === row.key && x.ref === row.ref && x.download === row.download && x.downloadFailed === row.downloadFailed)
  )
    missing.push(row);
  const named = (r: string) => (r.length > 80 ? `${r.slice(0, 80)}…` : r);
  notes.push(
    found
      ? `Its sharing picture (${named(ref)}) was left out: ${problem}. It is shared with ${named(media.get(found)!.ref)} instead.`
      : `Its sharing picture (${named(ref)}) was left out: ${problem}.`
  );
  return found;
}

/**
 * A page's text as its sections hold it: links to imported pages pointed at them, an article's own forms as a page's
 * text keeps them (a section heading a heading of the next level, a table its rows as lines, a block of code its lines;
 * rules left out), each said, and split into text sections that each hold what one can. Its pictures found in the
 * chosen folder go between them (#2230), each run of them in a gallery of its own (as many as `gallery.max` a gallery),
 * or are left out. `updating` a page already here, only its text sections are wanted: what its pictures would do goes
 * unsaid. Past the most sections a page is given, the rest is cut, and said. `gaps` says, for each text section, how
 * many runs of galleries come before it. With `headingMax` (the most characters the text section's heading takes), each
 * of the text's section headings heads a text section of its own where sections are left over (see headedSections).
 */
function planPageText(
  p: SourcePage,
  pageIds: Map<string, string>,
  entryIds: Map<string, string>,
  notes: string[],
  gallery: {
    media: Map<string, SourceMedia>;
    missing: PostImportPlan['missing'];
    picturesIn: string;
    max: number;
    min: number;
    captions: number;
    headingMax: number;
  } | null,
  updating = false,
  place: WidgetPlacer | null = null,
  headingMax: number | null = null,
  blocksAsText = false
): { sections: RichText[]; gaps: number[]; cut: boolean; textCut: boolean; sectionsCut: boolean; widgets: PlannedWidget[] } {
  const relinkPages = pageRelinker(pageIds, notes);
  // A page's text links to the imported posts' entries as a post's does (#2278).
  const relink = (spans: RichSpan[]): RichSpan[] => relinkPages(spans).map((s) => relinkPost(s, entryIds));
  const pictures = gallery ? pictureKeeper(p, gallery.media, gallery.missing, gallery.picturesIn) : null;
  let unplaced = 0;
  let tables = 0;
  let code = 0;
  let nested = 0;
  let rules = 0;
  // Page Builder widgets left as they are on a page already here, and those that went into its text instead (#2154).
  let leftAsIs = 0;
  let asText = 0;
  // Updating: sections past the most a page is given, left out again.
  let overAgain = 0;
  // Its text between its pictures and its widgets' sections, and the pictures found: pictures one after another go in
  // one gallery.
  // A run of pictures may take the heading above them as its first gallery's (#3654).
  const runs: Array<
    { pictures: ImageBlock[]; heading?: RichBlock } | { text: RichBlock[] } | { widgets: Array<Omit<PlannedWidget, 'at'>> }
  > = [];
  /** The heading over the pictures being taken, until the first of them kept starts a run of its own under it. */
  let held: RichBlock | null = null;
  const take = (b: RichBlock) => {
    const last = runs[runs.length - 1];
    if (isImageBlock(b)) {
      if (!pictures) unplaced++;
      const kept = pictures?.keep(b);
      if (!kept) return;
      if (held) {
        runs.push({ pictures: [kept], heading: held });
        held = null;
      } else if (last && 'pictures' in last) last.pictures.push(kept);
      else runs.push({ pictures: [kept] });
      return;
    }
    if (isRuleBlock(b)) {
      rules++;
      return;
    }
    if (isTableBlock(b)) tables++;
    else if (b.type === 'pre') code++;
    else if (isListBlock(b) && b.depth) nested++;
    if (last && 'text' in last) last.text.push(b);
    else runs.push({ text: [b] });
  };
  // Each widget where it is among the text: in the sections it fills, or as text when the design can't hold it there.
  // Updating a page already here, the sections the import made are left as they are, and its text alone is put over.
  const widgets = [...(p.widgets ?? [])].sort((a, b) => a.at - b.at);
  let next = 0;
  const widgetsBefore = (at: number) => {
    for (; next < widgets.length && widgets[next].at <= at; next++) {
      const w = widgets[next];
      if (updating) {
        // A section the import made that the page still has is left as it is, and still parts the text, as it did
        // when the page was made, so each text section takes its own text. One it doesn't have (the widget went into
        // the text then, or the author removed it) comes as text.
        const kept = place ? place.keep(w) : 'text';
        if (kept === 'kept') {
          leftAsIs++;
          runs.push({ widgets: [] });
        } else if (kept === 'over') overAgain += w.sections.length;
        else w.fallback.forEach(take);
        continue;
      }
      // A block-editor layout comes as text when its sections would cut the page's text short (see blocksAsText).
      if (blocksAsText && w.blocks) {
        w.fallback.forEach(take);
        continue;
      }
      const filled = place ? place.place(w, true) : null;
      if (!filled) {
        asText++;
        w.fallback.forEach(take);
      } else runs.push({ widgets: filled });
    }
  };
  // A heading over a gallery's pictures (#3654) waits for them: none kept, it is text where it was, as nothing came between.
  const headsGallery = new Map(gallery?.headingMax ? (p.galleryHeadings ?? []).map((g) => [g.at, g.pictures]) : []);
  let under = 0;
  const release = () => {
    const h = held;
    held = null;
    under = 0;
    if (h) take(h);
  };
  p.body.forEach((b, i) => {
    widgetsBefore(i);
    if (under && !isImageBlock(b)) release();
    const count = headsGallery.get(i);
    if (count && !isImageBlock(b) && pictures) {
      held = b;
      under = count;
      return;
    }
    take(b);
    if (under && !--under) release();
  });
  release();
  widgetsBefore(Infinity);
  place?.noted(notes);
  if (leftAsIs)
    notes.push(
      `${leftAsIs === 1 ? `Its ${p.builder ?? 'Page Builder'} section was` : `Its ${p.builder ?? 'Page Builder'} sections were`} left as ${leftAsIs === 1 ? 'it is' : 'they are'}: updating a page already here changes only its text.`
    );
  if (asText && !updating && place)
    notes.push(
      `${asText === 1 ? `A ${p.builder ?? 'Page Builder'} widget` : `${asText} ${p.builder ?? 'Page Builder'} widgets`} went into its text: the site’s design has no section to show ${asText === 1 ? 'it' : 'them'} as ${asText === 1 ? 'it was' : 'they were'}.`
    );
  // A list or paragraph longer than a section holds is parted where it can be, so the rest of the text still fits.
  let parted = 0;
  let renumbered = 0;
  // A gallery's heading as the text would have it, for the text again when its pictures make no gallery.
  const textOf = (blocks: RichBlock[]) =>
    withoutArticleForms(
      blocks.map((b) => mapRuns(b, relink)),
      { keepSectionHeadings: headingMax !== null }
    );
  const parts = runs.map(
    (r): { pictures: ImageBlock[]; heading?: RichBlock[] } | { text: RichBlock[] } | { widgets: Array<Omit<PlannedWidget, 'at'>> } =>
      'pictures' in r
        ? { pictures: r.pictures, ...(r.heading ? { heading: textOf([r.heading]) } : {}) }
        : 'widgets' in r
          ? { widgets: r.widgets.map((w) => ({ ...w, props: relinkProps(w.props, relink) })) }
          : {
              text: textOf(r.text).flatMap((b) => {
                const split = fitBlock(b);
                if (split.length > 1 && b.type === 'ol') renumbered++;
                else if (split.length > 1) parted++;
                return split;
              })
            }
  );
  const shown = p.body.filter(isImageBlock).length;
  if (updating && shown)
    notes.push(
      `${shown === 1 ? 'A picture in its text was' : `${shown} pictures in its text were`} left out: updating a page already here changes only its text.`
    );
  if (!updating) pictures?.noted(notes);
  if (unplaced && !updating)
    notes.push(
      `${unplaced === 1 ? 'A picture in its text was' : `${unplaced} pictures in its text were`} left out: the site’s design has no gallery to show ${unplaced === 1 ? 'it' : 'them'} in.`
    );
  if (tables)
    notes.push(`${tables === 1 ? 'Its table' : `Its ${tables} tables`} became lines of text, one a row: a page’s text holds no tables.`);
  if (code) notes.push(`${code === 1 ? 'Its block of code' : `Its ${code} blocks of code`} became ordinary text.`);
  if (nested) notes.push('Lists inside its lists became items of the lists around them.');
  if (rules)
    notes.push(`${rules === 1 ? 'Its dividing line was' : `Its ${rules} dividing lines were`} left out: a page’s text holds none.`);
  if (parted)
    notes.push(
      `${parted === 1 ? 'A paragraph or list' : `${parted} paragraphs or lists`} longer than a text section holds ${parted === 1 ? 'was' : 'were'} parted in two or more: check where.`
    );
  if (renumbered)
    notes.push(
      `${renumbered === 1 ? 'A numbered list' : `${renumbered} numbered lists`} longer than a text section holds ${renumbered === 1 ? 'was' : 'were'} parted, so ${renumbered === 1 ? 'its' : 'their'} numbers start again in the next section.`
    );
  const total = parts.reduce((n, r) => n + ('text' in r ? r.text.length : 0), 0);
  // Each run of pictures in as few galleries as hold it, shared out evenly; one with fewer than the gallery shows is left out.
  let few = 0;
  let captioned = 0;
  const shares = parts.map((r) => {
    if (!('pictures' in r)) return [];
    const pics = r.pictures.map((b) => {
      if (!b.caption || b.caption.length <= gallery!.captions) return b;
      captioned++;
      const { caption, ...rest } = b;
      return gallery!.captions ? { ...rest, caption: clip(caption, gallery!.captions).text } : rest;
    });
    const { min, max } = gallery!;
    // As few galleries as hold them, the first `pics.length % count` a picture more than the rest, where each then holds
    // at least the fewest; otherwise as many as each holds, the rest left over.
    let count = Math.ceil(pics.length / max);
    while (count <= pics.length / min && Math.floor(pics.length / count) < min) count++;
    const out: ImageBlock[][] = [];
    if (Math.floor(pics.length / count) >= min)
      for (let i = 0, at = 0; i < count; i++) {
        const n = Math.floor(pics.length / count) + (i < pics.length % count ? 1 : 0);
        out.push(pics.slice(at, (at += n)));
      }
    else for (let at = 0; at < pics.length; at += max) out.push(pics.slice(at, at + max));
    return out.filter((x) => x.length >= gallery!.min || ((few += x.length), false));
  });
  if (few && !updating)
    notes.push(
      `${few === 1 ? 'A picture in its text was' : `${few} pictures in its text were`} left out: the site’s gallery shows at least ${gallery!.min} pictures together.`
    );
  if (captioned && !updating)
    notes.push(
      `${captioned === 1 ? 'A picture’s caption was' : `${captioned} pictures’ captions were`} ${gallery!.captions ? `shortened to the ${gallery!.captions} characters the site’s gallery takes` : 'left out: the site’s gallery shows none'}.`
    );
  // Past the most galleries a page is given, its pictures are left out. The text either side of pictures left out goes
  // on as one.
  // A gallery's heading is its first's (#3654), its words alone; with no gallery, it goes on in the text.
  const laid: Array<{ text: RichBlock[] } | { galleries: RichText[] } | { widgets: Array<Omit<PlannedWidget, 'at'>> }> = [];
  let placed = 0;
  let over = 0;
  let headingsShortened = 0;
  const toText = (blocks: RichBlock[]) => {
    const last = laid[laid.length - 1];
    if (last && 'text' in last) last.text.push(...blocks);
    else if (blocks.length) laid.push({ text: [...blocks] });
  };
  for (const [at, r] of parts.entries()) {
    if ('widgets' in r) laid.push(r);
    else if ('text' in r) toText(r.text);
    else {
      const fit = shares[at].slice(0, Math.max(0, MAX_PAGE_GALLERIES - placed));
      over += shares[at].slice(fit.length).flat().length;
      placed += fit.length;
      const words =
        r.heading?.length === 1 && 'spans' in r.heading[0]
          ? clip(
              r.heading[0].spans
                .map((x) => x.text)
                .join('')
                .replace(/\s+/g, ' ')
                .trim(),
              gallery!.headingMax
            )
          : null;
      if (!fit.length || !words?.text) toText(r.heading ?? []);
      if (!fit.length) continue;
      if (words?.text && words.cut) headingsShortened++;
      const made = words?.text ? [[{ type: 'h2', spans: [{ text: words.text }] } as RichBlock, ...fit[0]], ...fit.slice(1)] : fit;
      // Galleries one after another are one run, as a page already here counts them (see plannedPageHere).
      const last = laid[laid.length - 1];
      if (last && 'galleries' in last) last.galleries.push(...made);
      else laid.push({ galleries: made });
    }
  }
  if (headingsShortened)
    notes.push(
      `${headingsShortened === 1 ? 'A gallery’s heading was' : `${headingsShortened} galleries’ headings were`} shortened to the ${gallery!.headingMax} characters a gallery’s heading takes.`
    );
  const sections: RichText[] = [];
  /** For each text section, how many runs of pictures come before it. */
  const gaps: number[] = [];
  const filled: PlannedWidget[] = [];
  let unfilled = 0;
  let gap = 0;
  let texts = 0;
  let kept = 0;
  let cut = false;
  const pushText = (section: RichText) => {
    sections.push(section);
    gaps.push(gap);
    texts++;
  };
  run: for (const r of laid) {
    if ('widgets' in r) {
      // A widget's sections all come, or none: past the most a page is given, a later widget that fits still comes.
      if (filled.length + r.widgets.length <= MAX_PAGE_WIDGETS) filled.push(...r.widgets.map((w) => ({ at: sections.length, ...w })));
      else unfilled += r.widgets.length;
      continue;
    }
    if ('galleries' in r) {
      sections.push(...r.galleries);
      gap++;
      continue;
    }
    let current: RichText = [];
    let chars = 0;
    for (const b of r.text) {
      const n = blockChars(b);
      if (current.length >= MAX_RICH_BLOCKS || chars + n > MAX_RICH_CHARS) {
        // A heading goes on with the text under it, never left at the foot of a section.
        const last = current[current.length - 1];
        const heading =
          current.length > 1 &&
          last &&
          (last.type === 'h2' || last.type === 'h3' || last.type === 'h4') &&
          blockChars(last) + n <= MAX_RICH_CHARS
            ? current.pop()!
            : null;
        if (current.length) {
          // Past the most text sections already (a run after a gallery): this text is cut too.
          if (texts >= MAX_PAGE_SECTIONS) {
            kept -= current.length + (heading ? 1 : 0);
            cut = true;
            break run;
          }
          pushText(current);
        }
        current = heading ? [heading] : [];
        chars = heading ? blockChars(heading) : 0;
        // Past the most text sections, or one paragraph longer than a section holds: the rest is cut.
        if (texts >= MAX_PAGE_SECTIONS || n > MAX_RICH_CHARS) {
          if (heading) kept--;
          cut = true;
          break run;
        }
      }
      current.push(b);
      chars += n;
      kept++;
    }
    if (!current.length) continue;
    // Text after the most text sections, past a gallery: cut.
    if (texts >= MAX_PAGE_SECTIONS) {
      kept -= current.length;
      cut = true;
      break;
    }
    pushText(current);
  }
  if (over && !updating)
    notes.push(
      `${over === 1 ? 'A picture' : `${over} pictures`} past the ${MAX_PAGE_GALLERIES} galleries a page is given ${over === 1 ? 'was' : 'were'} left out.`
    );
  if (cut) notes.push(`Its text was longer than a page holds, so it ends after ${kept} of its ${total} paragraphs.`);
  unfilled += overAgain;
  if (unfilled)
    notes.push(
      `${unfilled === 1 ? `A ${p.builder ?? 'Page Builder'} section` : `${unfilled} ${p.builder ?? 'Page Builder'} sections`} past the ${MAX_PAGE_WIDGETS} a page is given ${unfilled === 1 ? 'was' : 'were'} left out.`
    );
  const headed =
    headingMax === null ? { sections, gaps, widgets: filled } : headedSections(sections, gaps, filled, texts, headingMax, notes);
  return { ...headed, cut: cut || unfilled > 0, textCut: cut, sectionsCut: unfilled > 0 };
}

/**
 * A page's text sections, as parted for length, parted again at the text's section headings (#2773): each heads the
 * section it starts, so the page's outline goes from its title to them with no level skipped. A section heading at the
 * top of a section heads it as it is; one inside a section parts it while the page has text sections to spare, and is a
 * heading of the next level once it has none, under the one before it. So no text is cut that wasn't. In the plan, a
 * section's heading is its first block (see sectionHeading), its words alone, shortened to `max` characters, and said.
 */
function headedSections(
  sections: RichText[],
  gaps: number[],
  widgets: PlannedWidget[],
  texts: number,
  max: number,
  notes: string[]
): { sections: RichText[]; gaps: number[]; widgets: PlannedWidget[] } {
  const out: RichText[] = [];
  const outGaps: number[] = [];
  /** Where each section starts now, by where it started. */
  const moved: number[] = [];
  let spare = MAX_PAGE_SECTIONS - texts;
  let shortened = 0;
  let unlinked = 0;
  let t = 0;
  sections.forEach((section, i) => {
    moved[i] = out.length;
    if (isGallerySection(section)) {
      out.push(section);
      return;
    }
    const gap = gaps[t++];
    let current: RichBlock[] = [];
    for (const b of section) {
      if (b.type !== 'h2' || !('spans' in b)) {
        current.push(b);
        continue;
      }
      if (current.length && spare <= 0) {
        current.push({ type: 'h3', spans: b.spans });
        continue;
      }
      if (current.length) {
        spare--;
        out.push(current);
        outGaps.push(gap);
      }
      const words = clip(
        b.spans
          .map((x) => x.text)
          .join('')
          .replace(/\s+/g, ' '),
        max
      );
      if (words.cut) shortened++;
      if (b.spans.some((x) => x.link)) unlinked++;
      current = [{ type: 'h2', spans: [{ text: words.text }] }];
    }
    out.push(current);
    outGaps.push(gap);
  });
  moved[sections.length] = out.length;
  if (unlinked)
    notes.push(
      `${unlinked === 1 ? 'A heading in its text lost its link' : `${unlinked} headings in its text lost their links`}: a section’s heading holds words alone.`
    );
  if (shortened)
    notes.push(
      `${shortened === 1 ? 'A heading in its text was' : `${shortened} headings in its text were`} shortened to the ${max} characters a section’s heading takes.`
    );
  return { sections: out, gaps: outGaps, widgets: widgets.map((w) => ({ ...w, at: moved[w.at] })) };
}

/** A planned text section's heading (its first block, when that is a section heading) and the text under it. */
export function sectionHeading(section: RichText): { heading: string | null; body: RichText } {
  const [first, ...rest] = section;
  return first?.type === 'h2' && 'spans' in first
    ? { heading: first.spans.map((s) => s.text).join(''), body: rest }
    : { heading: null, body: section };
}

/** The props of an imported page's text section holding `section`: the design's, its heading its own (#2773). */
function textSectionProps(plan: PostImportPlan, section: RichText): Record<string, unknown> {
  const { heading, body } = sectionHeading(section);
  return { ...plan.pageText, ...(heading !== null && Object.hasOwn(plan.pageText, 'heading') ? { heading } : {}), body };
}

/** The characters a block of text holds, as the engine counts them against MAX_RICH_CHARS. */
const blockChars = (b: RichBlock) =>
  spanRuns(b)
    .flat()
    .reduce((m, s) => m + s.text.length, 0);

/**
 * A block of a page's text as text sections can hold it: a list longer than one holds parted between its items (a
 * numbered one counts on from where it was parted only on the page it goes on, so it may start again), and a paragraph
 * between its words. A single item longer than a section holds is kept whole, and is what cuts the text.
 */
function fitBlock(b: RichBlock): RichBlock[] {
  if (blockChars(b) <= MAX_RICH_CHARS) return [b];
  if (isListBlock(b)) {
    const out: RichBlock[] = [];
    let items: RichSpan[][] = [];
    let chars = 0;
    for (const item of b.items) {
      const n = item.reduce((m, s) => m + s.text.length, 0);
      if (items.length && chars + n > MAX_RICH_CHARS) {
        out.push({ ...b, items });
        items = [];
        chars = 0;
      }
      items.push(item);
      chars += n;
    }
    if (items.length) out.push({ ...b, items });
    return out;
  }
  if (b.type === 'h2' || b.type === 'h3' || b.type === 'h4' || !('spans' in b)) return [b];
  // A paragraph: its spans, each cut at a space where one is too long, gathered into paragraphs that each fit.
  const out: RichBlock[] = [];
  let spans: RichSpan[] = [];
  let chars = 0;
  const flush = () => {
    if (spans.length) out.push({ ...b, spans });
    spans = [];
    chars = 0;
  };
  for (const s of b.spans) {
    let text = s.text;
    while (text) {
      const room = MAX_RICH_CHARS - chars;
      if (text.length <= room) {
        spans.push({ ...s, text });
        chars += text.length;
        break;
      }
      const at = text.lastIndexOf(' ', room);
      let cut = at > room / 2 ? at : room;
      // Never half of a character written in two code units (an emoji).
      if (cut === room && /[\uD800-\uDBFF]/.test(text[cut - 1] ?? '')) cut--;
      if (cut > 0) spans.push({ ...s, text: text.slice(0, cut) });
      flush();
      // Only the space it was parted at goes: a line break or a space that keeps words together stays.
      text = text.slice(cut).replace(/^ /, '');
    }
  }
  flush();
  return out;
}

/**
 * The plan as one batch: the new library images first (`assets`, made from the pictures found), the collection and
 * its groupings, every entry (each keeping its old address), then the text of those that link to entries of the
 * import, once they all exist, and last the old category and tag archive addresses kept working. `assetIds` maps each
 * picture's key to its library image; one missing is left out. With `addToNavigation`, a blog the import makes asks
 * for its link in the header menu, as the starter card's does.
 */
export function planOperations(
  plan: PostImportPlan,
  assetIds: Map<string, string>,
  assets: AssetRecord[] = [],
  { addToNavigation = false, site: now }: { addToNavigation?: boolean; site?: ProjectState['site'] } = {}
): EditOperation[] {
  const ops: EditOperation[] = assets.map((asset) => ({ type: 'asset.add', asset }) as EditOperation);
  // A link to a file (#3876) downloads it from the library; one the import could not add goes where it went before, to
  // the old site, or is its words alone when it had no address there.
  const byKey = new Map(plan.media.map((m) => [m.key, m]));
  const fileLink = (l: LinkValue): LinkValue => {
    if (l.type !== 'document') return l;
    const id = assetIds.get(l.target);
    if (id) return { type: 'document', target: id };
    const old = byKey.get(l.target)?.fallback;
    return old ? { type: 'url', target: old, ...(l.newTab ? { newTab: true } : {}) } : { type: 'none', target: '' };
  };
  // Every text is rebuilt only when the import has a file to link to.
  const anyFile = plan.media.some((m) => m.file);
  const files = <T>(v: T): T => (anyFile ? (mapPropValues(v, { link: fileLink }) as T) : v);
  // The old site's settings chosen (#3705), once their pictures are in the library.
  const site = settingsUpdate(plan, assetIds, now);
  if (site) ops.push(site);
  const c = plan.collection;
  // The custom fields the author chose that a post brings a value for (#3879), beside the collection's own.
  const added = (plan.customFields?.offers ?? []).filter(
    (o) => o.chosen && !o.existing && plan.posts.some((p) => p.values && Object.hasOwn(p.values, o.name))
  );
  const fields = added.length
    ? { fields: { ...plan.customFields!.existing, ...Object.fromEntries(added.map((o) => [o.name, customFieldSchema(o)])) } }
    : {};
  if (c.create)
    ops.push({
      type: 'collection.create',
      collectionId: c.id,
      ...(plan.taxonomies ? { taxonomies: plan.taxonomies } : {}),
      ...fields,
      ...(addToNavigation ? { addToNavigation } : {})
    } as EditOperation);
  else if (plan.taxonomies || added.length)
    ops.push({
      type: 'collection.update',
      collectionId: c.id,
      ...(plan.taxonomies ? { taxonomies: plan.taxonomies } : {}),
      ...fields
    } as EditOperation);
  // The author profiles the import makes (#4339), before any post credited to one.
  for (const a of plan.authors ?? [])
    if (a.create)
      ops.push({ type: 'author.create', authorId: a.authorId, name: a.name, slug: a.slug, imported: { ...a.imported } } as EditOperation);
  // The pages, each with its introduction and search settings, before any text that links to them; their text comes
  // once the entries it may link to are made too (#2278), each section named so a later update finds it (#2276).
  const pages = plan.pages.filter((p) => !p.existing);
  for (const p of pages) {
    if (!p.intoHome && !p.replaces)
      ops.push({
        type: 'page.create',
        pageId: p.pageId,
        title: p.title,
        route: p.route,
        ...(p.heroFirst ? {} : { layoutId: 'intro' }),
        ...(p.draft ? { draft: true } : {}),
        ...(p.liveAddress ? { liveAddress: true } : {})
      } as EditOperation);
    const socialImage = p.socialImage ? assetIds.get(p.socialImage) : undefined;
    // Home has settings of its own already, so what the source resets is reset there too.
    const seo = { ...seoFields(p.seo, !!p.intoHome || !!p.replaces), ...(socialImage ? { socialImage } : {}) };
    if (p.intoHome) {
      // In place of Home's sections (#5311), what the page told search engines goes with them: only the import's own
      // search settings stand.
      ops.push({
        type: 'page.update',
        pageId: p.pageId,
        title: p.title,
        importedFrom: p.intoHome.importedFrom,
        ...(p.intoHome.removes ? { description: '', seoTitle: '', noindex: false, canonical: '', socialImage: null } : {}),
        ...seo
      } as EditOperation);
      for (const nodeId of p.intoHome.removes ?? [])
        ops.push({ type: 'node.remove', owner: { kind: 'page', id: p.pageId }, nodeId } as EditOperation);
      if (p.intoHome.intro)
        ops.push({
          type: 'node.insert',
          owner: { kind: 'page', id: p.pageId },
          componentId: PAGE_INTRO_SECTION,
          props: p.intoHome.intro
        } as EditOperation);
    } else if (p.replaces) {
      // The starter page becomes the import: its sections and the starter's description go, the page and its address stay.
      const owner = { kind: 'page', id: p.pageId };
      ops.push({
        type: 'page.update',
        pageId: p.pageId,
        title: p.title,
        importedFrom: p.replaces.importedFrom,
        description: '',
        ...seo,
        ...(p.liveAddress ? { liveAddress: true } : {})
      } as EditOperation);
      for (const nodeId of p.replaces.rootIds) ops.push({ type: 'node.remove', owner, nodeId } as EditOperation);
      if (p.replaces.intro)
        ops.push({ type: 'node.insert', owner, componentId: PAGE_INTRO_SECTION, props: p.replaces.intro } as EditOperation);
    } else if (Object.keys(seo).length) ops.push({ type: 'page.update', pageId: p.pageId, ...seo } as EditOperation);
  }
  // The pages already here, in a plan that updates them: their title, status and search settings the source's. Their
  // address and old addresses stay.
  const pagesHere = plan.pages.filter((p) => p.existing && !p.existing.unread && !p.existing.kept);
  for (const p of pagesHere) {
    ops.push({
      type: 'page.update',
      pageId: p.pageId,
      title: p.title,
      ...(p.draft !== p.existing!.draft ? { draft: p.draft } : {}),
      ...seoFields(p.seo, true)
    } as EditOperation);
    if (p.existing!.introNodeId)
      ops.push({
        type: 'instance.setProp',
        owner: { kind: 'page', id: p.pageId },
        nodeId: p.existing!.introNodeId,
        prop: 'heading',
        value: p.title
      } as EditOperation);
  }
  const body = (p: PlannedPost): RichText =>
    files(p.body).flatMap((b): RichBlock[] => {
      if (!isImageBlock(b)) return [b];
      const id = assetIds.get(b.assetId);
      return id ? [{ ...b, assetId: id }] : [];
    });
  for (const p of plan.posts) {
    if (p.existing) continue;
    const featured = p.featured ? assetIds.get(p.featured) : undefined;
    const socialImage = p.socialImage ? assetIds.get(p.socialImage) : undefined;
    ops.push({
      type: 'entry.create',
      collectionId: c.id,
      entryId: p.entryId,
      title: p.title,
      slug: p.slug,
      publishedAt: p.date,
      draft: p.draft,
      // The source's byline (#4334); a post without one is credited to no one, never the collection's default.
      authors: p.credits ?? null,
      ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
      ...(p.excerpt ? { excerpt: p.excerpt } : {}),
      ...(featured ? { featuredImage: featured, ...(p.featuredAlt ? { featuredImageAlt: p.featuredAlt } : {}) } : {}),
      terms: p.terms,
      ...(p.values ? { values: p.values } : {}),
      ...(p.linksEntries ? {} : { body: body(p) }),
      ...seoFields(p.seo),
      ...(socialImage ? { socialImage } : {}),
      ...(p.redirectFrom ? { redirectFrom: p.redirectFrom } : {}),
      ...(p.imported ? { imported: p.imported } : {})
    } as EditOperation);
  }
  for (const p of plan.posts) {
    if (p.existing) {
      // A post already here takes the source's details over its own, once every new entry it may link to exists: a
      // WordPress post its status there too, published or not (#2276), and the search settings the source gives. Its
      // address, old addresses, other search settings and own fields stay.
      const featured = p.featured ? assetIds.get(p.featured) : undefined;
      // The source's sharing picture replaces the one here; with none to bring, the post keeps its own.
      const socialImage = p.socialImage ? assetIds.get(p.socialImage) : undefined;
      ops.push({
        type: 'entry.update',
        collectionId: c.id,
        entryId: p.entryId,
        title: p.title,
        ...(p.dateAssigned ? {} : { publishedAt: p.date }),
        ...(p.draft !== p.existing.draft ? { draft: p.draft } : {}),
        ...(p.existing.keepCredits ? {} : { authors: p.credits ?? null }),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
        excerpt: p.excerpt ?? null,
        // The source's description goes with its picture; one it doesn't describe goes back to the library's suggestion.
        ...(featured
          ? { featuredImage: featured, featuredImageAlt: p.featuredAlt ?? null }
          : p.featured || p.keepFeatured
            ? {}
            : { featuredImage: null }),
        terms: p.terms,
        ...(p.values ? { values: p.values } : {}),
        body: body(p),
        ...seoFields(p.seo, true),
        ...(socialImage ? { socialImage } : {})
      } as EditOperation);
    } else if (p.linksEntries) ops.push({ type: 'entry.update', collectionId: c.id, entryId: p.entryId, body: body(p) } as EditOperation);
  }
  // The pages' text once every entry it may link to exists, a new page's galleries between its text sections (#2230),
  // whose names count only them.
  for (const p of pages) {
    const owner = { kind: 'page', id: p.pageId };
    let texts = 0;
    let galleries = 0;
    // Its Page Builder sections (#2154) where they are among them, each picture the library's, or none when it could not be added.
    const filled = { so: 0, gb: 0 };
    const widgetsAt = (at: number) => {
      for (const w of p.widgets ?? []) {
        if (w.at !== at) continue;
        const props = mapPropValues(w.props, {
          image: (img) => ({ assetId: assetIds.get(img.assetId) ?? null, alt: assetIds.has(img.assetId) ? img.alt : '' }),
          link: fileLink
        });
        ops.push({
          type: 'node.insert',
          newNodeId: importedWidgetNodeId(w.blocks ? filled.gb++ : filled.so++, !!w.blocks),
          owner,
          componentId: w.componentId,
          props,
          ...(w.variants ? { variants: w.variants } : {})
        } as EditOperation);
      }
    };
    let carried: string | null = null;
    for (const [at, body] of p.sections.entries()) {
      widgetsAt(at);
      if (!isGallerySection(body)) {
        carried = null;
        ops.push({
          type: 'node.insert',
          newNodeId: importedTextNodeId(texts++),
          owner,
          componentId: PAGE_TEXT_SECTION,
          props: textSectionProps(plan, files(body))
        } as EditOperation);
        continue;
      }
      // A gallery whose pictures could not all be added to the library shows the rest, and none with fewer left than it
      // shows. Its heading (#3654) goes to the next of its run's galleries then, as a gallery right after it.
      const gallery = plan.pageGallery;
      const own = sectionHeading(body).heading;
      const heading: string | null = own ?? ((p.widgets ?? []).some((w) => w.at === at) ? null : carried);
      carried = null;
      const images = body.flatMap((b) => {
        const id = isImageBlock(b) ? assetIds.get(b.assetId) : undefined;
        return id && isImageBlock(b)
          ? [{ image: { assetId: id, alt: b.alt }, ...(gallery?.captions && b.caption ? { caption: b.caption } : {}) }]
          : [];
      });
      if (gallery && images.length && images.length >= gallery.min)
        ops.push({
          type: 'node.insert',
          newNodeId: importedGalleryNodeId(galleries++),
          owner,
          componentId: PAGE_GALLERY_SECTION,
          props: { ...gallery.props, ...(heading !== null ? { heading } : {}), images }
        } as EditOperation);
      else carried = heading;
    }
    widgetsAt(p.sections.length);
  }
  // Each text section the import made takes the source's text in turn, between the same runs of galleries the import
  // made (#2230): more go after the last of them there, under names none of them has, and those left over go.
  for (const p of pagesHere) {
    const owner = { kind: 'page', id: p.pageId };
    const { textNodes, newTextNodes, textIndex, galleries, textGaps, rootIds } = p.existing!;
    const order = [...rootIds];
    const runs = galleries.length;
    const wanted = p.textGaps ?? p.sections.map(() => 0);
    let fresh = 0;
    for (let g = 0; g <= runs; g++) {
      const bodies = p.sections.filter((_, i) => Math.min(wanted[i], runs) === g);
      const have = textNodes.filter((_, i) => textGaps[i] === g);
      let after: string | null = have.length ? null : g > 0 ? galleries[g - 1][galleries[g - 1].length - 1] : null;
      bodies.forEach((body, i) => {
        if (i < have.length) {
          const props = textSectionProps(plan, files(body));
          ops.push({ type: 'instance.setProp', owner, nodeId: have[i], prop: 'body', value: props.body } as EditOperation);
          // Its heading the source's section heading, or none again where the source has none there now (#2773).
          if (Object.hasOwn(plan.pageText, 'heading'))
            ops.push({ type: 'instance.setProp', owner, nodeId: have[i], prop: 'heading', value: props.heading } as EditOperation);
          after = have[i];
          return;
        }
        const nodeId = newTextNodes[fresh++];
        // After the text placed before it here, else the run of galleries before, else before the first run (or where
        // the import's text ended, on a page with none).
        const index = after !== null ? order.indexOf(after) + 1 : runs ? order.indexOf(galleries[0][0]) : Math.min(textIndex, order.length);
        ops.push({
          type: 'node.insert',
          newNodeId: nodeId,
          owner,
          index,
          componentId: PAGE_TEXT_SECTION,
          props: textSectionProps(plan, files(body))
        } as EditOperation);
        order.splice(index, 0, nodeId);
        after = nodeId;
      });
      for (const nodeId of have.slice(bodies.length)) {
        ops.push({ type: 'node.remove', owner, nodeId } as EditOperation);
        order.splice(order.indexOf(nodeId), 1);
      }
    }
  }
  // Home shows the collection's newest posts at its top, as the old site's front page did (#3705): once every page's
  // sections are in, so none of them, placed by its index, lands among the others.
  if (plan.homePosts)
    ops.push({
      type: 'node.insert',
      owner: { kind: 'page', id: plan.homePosts.pageId },
      index: 0,
      componentId: POSTS_COMPONENT_ID,
      props: { collection: c.id }
    } as EditOperation);
  for (const p of pages) if (p.redirectFrom) ops.push({ type: 'redirect.add', from: p.redirectFrom, pageId: p.pageId } as EditOperation);
  for (const p of plan.posts)
    for (const from of p.addressRedirects ?? []) ops.push({ type: 'redirect.add', from, entryId: p.entryId } as EditOperation);
  // The address a post or page already here has at the source now, which nothing sent on to it before.
  for (const p of plan.posts)
    if (p.existing && p.redirectFrom) ops.push({ type: 'redirect.add', from: p.redirectFrom, entryId: p.entryId } as EditOperation);
  for (const p of pagesHere)
    if (p.redirectFrom) ops.push({ type: 'redirect.add', from: p.redirectFrom, pageId: p.pageId } as EditOperation);
  // Each the collection's own, so it follows the collection's moves, even before its archive is there.
  for (const r of plan.archiveRedirects) ops.push({ type: 'redirect.add', from: r.from, to: r.to, archiveOf: c.id } as EditOperation);
  // The old site's feed, to the website's: left out of the website until it has its feed (see resolveRedirects).
  if (plan.feedRedirect && !plan.feedRedirect.lost)
    ops.push({ type: 'redirect.add', from: plan.feedRedirect.from, to: RSS_HREF } as EditOperation);
  return ops;
}
