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
  Collection,
  CollectionFieldSchema,
  CollectionTaxonomy,
  EntryAuthorCredit,
  EntryDoc,
  EntryImport,
  EnumProp,
  LinkValue,
  ListItem,
  PageDoc,
  ProjectState,
  PropSchema,
  RichBlock,
  RichSpan,
  RichText,
  SiteRedirect
} from '@shared/types';
import { MAX_LIST_FIELD_ROWS } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
export { postImportTargetProblem } from '@shared/collections';
import {
  POSTS_COLLECTION_ID,
  archiveFolders,
  archivePageSize,
  groupingFolder,
  pagesPrefix,
  archiveRouteOwner,
  collectionKind,
  entryRoute as routeOfEntry,
  postImportTargetProblem,
  findEntry,
  hasArchivePages,
  hasAuthorArchives,
  hasTermArchives,
  hasDetailPages,
  isDeviceName,
  isGroupingId,
  isTermId,
  RESERVED_GROUPING_IDS,
  routeOwners,
  termNameKey,
  underArchiveFolder,
  type RouteOwner
} from '@shared/collections';
import {
  archivePathTail,
  archiveRoute,
  authorArchiveRoute,
  authorArchiveTail,
  collectionIndexRoutes,
  redirectedAuthorSlugs
} from '@shared/archives';
import { archiveDatesOf, archiveSortOf } from '@shared/archive-sort';
import { isScheduledEntry } from '@shared/generation-day';
import { RECORD_CARD_FACTS, chosenCardFields, hasTerm, publishedEntries } from '@shared/entry-feed';
import { isCalendarDate, todayDate } from '@shared/dates';
import {
  addressSlug,
  normalizeOldAddress,
  normalizeRoute,
  numberedSlug,
  slugify,
  validateRoute,
  validateSegment,
  isFileAddress,
  addressKey
} from '@shared/routes';
import {
  blockId,
  cleanBlocks,
  cleanSpans,
  isImageBlock,
  isListBlock,
  isListStart,
  withListStarts,
  isRuleBlock,
  isTableBlock,
  mapRuns,
  richTextToPlain,
  spanRuns,
  withoutArticleForms,
  type RichPages
} from '@shared/richtext';
import { headingId, pictureLink, type AnchoredHeading, type LinkedImageBlock } from '@shared/html-reader';
import { newId } from '@shared/ids';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState, type Diagnostic } from '@pipeline/validate';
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
import { newPageIds, pageIds } from '@generator/checks';
import { fileFallback, linkNotes, settledSection, type LinkNotes } from './notes';
import { sameTitle, saysSiteName, withoutSiteName } from '../site-title';
import {
  customFieldSchema,
  customFieldValue,
  offerNote,
  sourceNote,
  fieldConversion,
  LIST_CELL,
  mergedOptions,
  offerCustomFields,
  type CustomFieldOffer,
  type FieldChange,
  type FieldKindChoice
} from './custom-fields';
import type { SourceFieldValue } from './wordpress-fields';
import { DATE_GROUPING_LABEL, DATE_TAXONOMY, dateArchiveAt, dateArchiveLabel, dateArchivesOf } from './wordpress-dates';
import { fieldValue } from '@engine/collections';
import { contentModeOn } from '@shared/content-mode';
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
  type SourceMigration,
  type SourceSeo,
  type SourceSettings,
  type SourceSiteFiles,
  type SourceGrouping,
  type SourceTaxonomy,
  type SourceTerm,
  type SourceWidget,
  importedTermLabel,
  namesakeLabel,
  namesakeLabels,
  namesakeNumbered,
  ownGrouping
} from './source';
import type { SourceRedirection } from './wordpress-redirections';
import {
  archiveFolderProblem,
  oldArchiveFolder,
  oldEntryAddressProblem,
  oldUrlPath,
  oldUrlUnder,
  redirectRecords,
  redirectSourceProblem,
  redirectTargetKey,
  resolveRedirects,
  splitRedirectTarget
} from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { siteMount } from '@shared/crawler-policy';
import { isDroppedAddress } from '@shared/published';
import { isUntouchedStarterPage } from '@catalogue/starters';
import { pageLinkUses } from '@engine/page-links';
import { hasLocks } from '@engine/locks';
import { anchorCapable, anchorsInUse, RESERVED_ANCHORS } from '@engine/tree';
import {
  collectionLanguage,
  collectionTranslationMembers,
  isLanguageCode,
  pageLanguage,
  sameLanguage,
  siteLanguage,
  siteLanguageProblem,
  translationGroup
} from '@shared/languages';
import { planTranslations, type PlannedTranslations } from './plan-translations';
import { editionRouteFree, planEditionLinks, planEditions, writtenIn, type PlannedEdition, type PlannedEditions } from './plan-editions';
import { POSTS_COMPONENT_ID } from '@shared/posts-section';
import { languageName } from '@shared/translation-copy';
import { keptLinkNotes, settleNotes, type DraftLinkNotes } from '@shared/kept-page-notes';
import { clipAtWord } from '@shared/clip-text';
import { pluralNoun } from '@shared/content';
import { isDefaultLayout } from '@engine/collection-layouts';
import type {
  PostImportArchiveFolder,
  PostImportComparison,
  PostImportDifference,
  PostImportFrontPage,
  PostImportSetting,
  PostImportSettingKey
} from '@shared/api';
import {
  BRIEF_COMPARE_LIMIT,
  comparePage,
  comparePost,
  comparisonSize,
  fieldWords,
  heldValue,
  REVIEW_COMPARE_BUDGET,
  REVIEW_COMPARE_LIMIT,
  type CompareContext,
  type CompareLimit
} from './compare';
import { dtcgFontFamily, dtcgThemeTokens, mapImportTokens } from '@shared/dtcg';
import { resolveFontStack } from '@catalogue/fonts';
import type { PresetStyles } from '@shared/style-preset';
import { menuOffers, planMenus, type MenuOffer, type PlannedMenu } from './menus';
import { WORDPRESS_USER_ID } from './wordpress-site';
import { absentTypes, absentTypesOnly, featuredLeftNote, picturesNotFoundNote } from '@shared/post-import-notes';

/** The built-in groupings an import fills, with the labels a new one gets. */
const TAXONOMIES = { categories: 'Categories', tags: 'Tags' } as const;
/**
 * A grouping of the collection an import fills, by its ID: categories, tags, or one a WordPress site's own taxonomy
 * fills (#6153), whose ID its key makes (`tax_feature` is `tax-feature`).
 */
type TaxonomyId = string;

/**
 * A grouping the posts are filed under (#6153): its ID in the collection, the source's grouping it is, and what a
 * note calls its terms (`categories`, `Neighbourhoods`).
 */
interface PlannedGrouping {
  id: TaxonomyId;
  source: SourceGrouping;
  noun: string;
  /** One of a WordPress site's own taxonomies: what a new grouping for it is called, and its key. */
  own?: SourceTaxonomy;
}

/** The terms post `p` is filed under in the source's grouping `g`. */
function sourceTerms(p: SourcePost, g: SourceGrouping): SourceTerm[] {
  if (g === 'categories') return p.categories;
  if (g === 'tags') return p.tags;
  const key = g.slice(3);
  return p.customTerms && Object.hasOwn(p.customTerms, key) ? p.customTerms[key] : [];
}

/**
 * The grouping ID WordPress taxonomy `key` makes (#6153): its key as an ID spells one (`tax_feature` is `tax-feature`),
 * or `grouping` for one that spells none.
 */
function groupingStem(key: string): string {
  const stem = key
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+/, '')
    .slice(0, 50);
  return stem || 'grouping';
}
const MAX_TERMS = 200;
const MAX_TAXONOMIES = 10;
const MAX_ASSIGNED = 50;
const PRESET_ROUTE = '/blog/';
/** The longest title a new page takes. */
const PAGE_TITLE_MAX = 80;
/** The longest language code a page takes (`page.create`). */
const PAGE_LANGUAGE_CHARS = 20;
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
/** What a review says of a page whose layout now hides content, when updating keeps what an earlier import made (#6166). */
const RETAINED_SECTIONS =
  'Updating changes only its text: the other sections an earlier import made of it stay. Check none of them shows what its layout now hides.';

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
  /** One that can stay out when the page has no room for it, named in its notes (see SoSection.spare). */
  spare?: true;
}

/**
 * How many of a widget's sections come with room for `room` more on the page: all of them, else all but the spare ones
 * at its end (#6254), else none.
 */
const sectionsThatFit = (sections: Array<{ spare?: true }>, room: number): number => {
  if (sections.length <= room) return sections.length;
  let n = sections.length;
  while (n && sections[n - 1].spare) n--;
  return n < sections.length && n <= room ? n : 0;
};

export interface PlannedPost {
  key: string;
  from: string;
  entryId: string;
  /**
   * The collection its entry is in, when it isn't the one imported into: that collection's version in the post's
   * language (#6313, PostImportPlan.editions), or the one a post already here is in.
   */
  collectionId?: string;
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
  /** How many comments readers left under it, none of them brought (see SourcePost). */
  comments?: number;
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
  /** Why, in the note's words, for the migration record (#5770). */
  lostReason?: string;
  oldPath?: string;
  /** The WordPress post or Markdown file it came from, which its new entry keeps. */
  imported?: EntryImport;
  /**
   * The entry it was imported as before (#1519), which `entryId`, `slug` and `route` are: skipped, or updated in place
   * (see selectPlan). `existing.draft` is the entry's own; `draft` is what updating leaves it: a WordPress post takes
   * its status at the source (#2276), a Markdown file's post stays a draft that is one. `unread`: its text could not
   * be read this time, so it is never put over the entry. `keepCredits`: its byline credits an author of the site's
   * directory or several names (#4327), which a source giving one name written out, or none, never replaces, or a byline
   * the source gives that couldn't be credited as given (#4334). `differs`: what updating it would change (#5708), with
   * the two side by side (`compare`); absent when updating changes nothing of it (comparePost).
   */
  existing?: {
    draft: boolean;
    unread?: true;
    keepCredits?: true;
    differs?: PostImportDifference[];
    compare?: PostImportComparison;
  };
  /** Its featured picture was not found: an update leaves the entry's own as it is. */
  keepFeatured?: true;
  /** The search settings a new entry is given, or that updating puts over the entry's own, within the project's limits. */
  seo?: SourceSeo;
  /** What the migration record keeps of it (#5770), as its reading left it. */
  migration?: SourceMigration;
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
  /** The language it is written in, when its source declares one that isn't the one it would be in here (#5980). */
  language?: string;
  /** How many comments readers left under it, none of them brought (see SourcePage). */
  comments?: number;
  /** The address it had on the old site. */
  oldPath?: string;
  /** That old address, which its route is not, kept working for it. */
  redirectFrom?: string;
  /** That old address, when it can't keep working (its note says why). */
  lostAddress?: string;
  /** Why, in the note's words, for the migration record (#5770). */
  lostReason?: string;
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
   * A new page of its own whose heading is longer than a page's title (#5977): the introduction it takes, showing that
   * heading whole, in place of the one its title makes.
   */
  intro?: Record<string, string>;
  /** The same of a page already here: what updating has its introduction say, in place of its title. */
  heading?: string;
  /**
   * A page already here: for each of its sections (text alone), how many runs of pictures the source has before it, so
   * it takes the place of the text the import put between the same galleries (#2230).
   */
  textGaps?: number[];
  /** The picture a new page is shared with on social media, as a media key (#2230). */
  socialImage?: string;
  /** The search settings the new page is given, or that updating puts over the page's own, within the project's limits. */
  seo?: SourceSeo;
  /** What the migration record keeps of it (#5770), as its reading left it. */
  migration?: SourceMigration;
  /**
   * It was imported before and is still in the project, at `route`: skipped, or updated in place (#2276, see
   * selectPlan). `draft` is the page's own. `textNodes`: the text sections the import made that it still has, in
   * order, and `textIndex` where on the page more go, named `newTextNodes`; `introNodeId`: the introduction that shows
   * its title, while it still shows the page's own. `unread`: its text could not be read this time, and `kept`: it is
   * the Home page, which the source has as a draft; either way it is never put over the page. `galleries`: the runs of
   * galleries the import made that it still has (#2230), each its nodes in order; `textGaps`: how many of them come
   * before each of `textNodes`; `rootIds`: the page's sections as they are, which new text is placed among.
   * `differs`: what updating it would change (#6213), with the two side by side (`compare`); absent when updating
   * changes nothing of it (comparePage).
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
    differs?: PostImportDifference[];
    compare?: PostImportComparison;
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
/** No post already here kept as it is while the rest are updated (see selectPlan). */
const NOTHING_KEPT: ReadonlySet<string> = new Set();

/**
 * Of `keys`, the posts already here that `plan` offers to update (#5708), by their entries: those an import may keep
 * as they are while it updates the rest. Any other is no choice this review offers, and is left out.
 */
export function keptPostsOf(plan: PostImportPlan, keys: readonly string[]): Set<string> {
  const asked = new Set(keys);
  return new Set(plan.posts.flatMap((p) => (p.existing && !p.existing.unread && asked.has(p.entryId) ? [p.entryId] : [])));
}

/**
 * Of `keys`, the pages already here that `plan` offers to update (#6213), by their IDs: those an import may keep as
 * they are while it updates the rest. Any other is no choice this review offers, and is left out.
 */
export function keptPagesOf(plan: PostImportPlan, keys: readonly string[]): Set<string> {
  const asked = new Set(keys);
  return new Set(
    plan.pages.flatMap((p) => (p.existing && !p.existing.unread && !p.existing.kept && asked.has(p.pageId) ? [p.pageId] : []))
  );
}

export interface PostImportPlan {
  source: {
    kind: ParsedSource['kind'];
    label: string;
    site?: string;
    siteKey?: string;
    dump?: true;
    postTypes?: ParsedSource['postTypes'];
    /**
     * The pages a WordPress export's review offers to name as the old posts page, and the one named (#6127): only while
     * the collection has an index to take its place, or one is named.
     */
    postsPageOffer?: ParsedSource['postsPageOffer'];
    /** The old posts page's own comments (#6284), left behind with the page: the collection's index takes its place. */
    postsPageThread?: { title: string; comments: number; oldPath?: string };
    /** See ParsedSource.commentsUnread. */
    commentsUnread?: true;
    readNote?: string;
  };
  collection: {
    id: string;
    name: string;
    route: string;
    create: boolean;
    /**
     * It holds records rather than articles (#6142): a WordPress site's posts of custom types come in as its entries.
     * `follows`: its layout is still the one it started with, which shows each of its fields; `cardFields`: the facts its
     * index cards show, when it chooses them. A field the import adds stays off both unless it is chosen to be shown
     * (planOperations' `shownFields`).
     */
    records?: { follows: boolean; cardFields?: string[] };
    /**
     * Made by the import for the posts of custom post type `type` (#6142), in place of `from`, the collection the review
     * was opened for, which the author can go back to; `singularName` names one of its entries.
     */
    forType?: { type: string; from: string; singularName?: string };
  };
  /** The collection's whole set of groupings after the import, when the import changes it. */
  taxonomies: Record<string, CollectionTaxonomy> | null;
  /**
   * The custom fields of a WordPress export's posts (#3879), as the review offers them, the ticked ones `chosen`; and
   * the fields the collection has already, which a field the import adds goes beside.
   */
  customFields?: {
    offers: CustomFieldOffer[];
    existing: Record<string, unknown>;
    /**
     * The fields an earlier import made that the author chose to change to the kind this export says (#6144), and its
     * choice fields whose choices this export relabels or adds to (#6205).
     */
    changes?: FieldChange[];
    /**
     * The keys of the ticked fields the author made that say nothing of where their values come from: each takes its
     * key's note once the posts fill it, so a later export knows it whatever kind it says (#6144). Never in content
     * mode, which keeps the collection's fields as they are.
     */
    unnoted?: string[];
    /**
     * A few posts that bring the ticked fields (#6146), as the review shows a sample of them: those that between them
     * have values for as many of them as they can (#6151), in the export's order.
     */
    sample?: CustomFieldSample[];
  };
  /** Every term's name by ID, grouping by grouping, as they will be: what the review shows. */
  termLabels: Record<TaxonomyId, Record<string, string>>;
  newTerms: Record<TaxonomyId, string[]>;
  /** The IDs `newTerms` are given, in the same order. */
  newTermIds: Record<TaxonomyId, string[]>;
  /** The groupings the import adds to a collection that is already there. */
  addedTaxonomies: TaxonomyId[];
  /** The groupings made by hand that the import fills from a WordPress taxonomy, which they remember from now on (#6153). */
  claimedTaxonomies?: TaxonomyId[];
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
   * The languages a WordPress translation plugin (Polylang) gives the pages and posts (#6173), and the links that make
   * its sets of pages translations of each other: none when the author unticked linking them (planPostImport's
   * `translations`), so the review checks the very batch Import makes.
   */
  translations?: PlannedTranslations;
  /**
   * The collections of their own the posts in other languages than their collection's go to (#6313), one for each
   * language, when the author leaves that chosen: each post's `collectionId` names its own.
   */
  editions?: PlannedEditions;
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
   * the fewest pictures it shows, whether one can open full size, and whether a gallery of one picture can be shaped to
   * the place it has in the page (#6291); null when the design has none (see pageGalleryProps).
   */
  pageGallery: {
    props: Record<string, unknown>;
    captions: number;
    min: number;
    opens: boolean;
    /** The styles the design lets a gallery of one picture take for its place in the page (see loneGalleryStyles). */
    shapes?: LoneGalleryControls;
  } | null;
  /**
   * How many of the galleries the import names (`n_wpgallery1` on) the project's pages already have: the galleries it
   * puts on new pages are named on from there, one name each across every page, never another page's (#6291). A section's
   * own styles are written for its name, so two pages' galleries of one name would show each other's.
   */
  galleriesBefore?: number;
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
    /** A file Assets would refuse too (#6194). */
    unaddable?: 'type' | 'size';
    /** It was its post's featured picture (#5953), which putting it back means setting again. */
    featured?: true;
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
   * is filed under it, or credits the author, so its archive is not there yet. `archiveOf`: the collection whose archive
   * it is, when it isn't the one imported into: a language's (#6313), whose posts alone bring it.
   */
  archiveRedirects: Array<{ from: string; to: string; pending?: true; archiveOf?: string }>;
  /** The old site's category and tag archive addresses that can't keep working, each with the archive it would have gone to and why. */
  archiveRedirectsLost: Array<{ from: string; to: string; reason: string }>;
  /**
   * The groupings of a WordPress site's own taxonomies whose terms' old archive addresses aren't known (#6153): the
   * source doesn't say where the site served them, and an address is never guessed from a taxonomy's key. The review
   * says so of each one a post the import brings is filed under. Absent for none.
   */
  archiveUnknown?: Array<{ taxonomy: TaxonomyId; label: string; reason: string }>;
  /**
   * The groupings of a WordPress site's own taxonomies whose terms get pages of their own here though nothing says the
   * old site made them public (#6209): one registered in code. The review says so of each one a post the import brings
   * is filed under, while the collection has its terms' pages. Absent for none.
   */
  visibilityUnknown?: Array<{ taxonomy: TaxonomyId; label: string; reason: string }>;
  /**
   * The groupings of `archiveUnknown` whose archives' folder the author may say (#6198), and those they said it of
   * (PostImportPreview.archiveFolders), by the WordPress taxonomy's key.
   */
  archiveFolders?: PostImportArchiveFolder[];
  /**
   * The folders a WordPress export's category and tag archives are guessed to be in (#6294): WordPress's own
   * (`/category/`, under the site's installation), as an export names none and no link in its posts and pages shows
   * where the old site served them. Their addresses are kept, marked unverified (archiveSources, archiveSeen), and never
   * counted as the old site's. Absent for none.
   */
  archiveGuessed?: Array<{ taxonomy: 'categories' | 'tags'; folder: string }>;
  /** The groupings the import files posts under that a WordPress site's own taxonomies fill (#6153), in order, by ID with their names. */
  ownGroupings?: Array<{ id: TaxonomyId; label: string }>;
  /**
   * The old archive addresses of a site in a folder that the website has no redirect for, though the collection has the
   * archive: lost, or the archive's own address already (#5961). planOperations sets aside those another folder would
   * change. `keys` are the posts and pages that bring each.
   */
  archiveAsides?: Array<{ from: string; to: string; keys: string[]; archiveOf?: string }>;
  /** A site in a folder imported before any Public URL says which folder the website is published in. */
  unplaced?: true;
  /**
   * The old WordPress site's feed (`/feed/` under its installation, #3660), kept working by sending it to the website's
   * (RSS_HREF), which the website does while it has its feed: `from` as the website's route, or with `lost` as the old
   * site spelled it, with why it can't be. Absent for a Markdown folder, an import that brings no post, and an address
   * already sent to the feed. `skipped` is the route it is kept at when skipping the posts already here frees it, and
   * `heldBy` the posts already here whose old addresses hold it once they are updated (#5708): keeping each of them as
   * it is frees it too, and `heldByPages` the pages already here that hold it (#6213), by their IDs, likewise.
   */
  feedRedirect?: { from: string; lost?: string; skipped?: string; heldBy?: string[]; heldByPages?: string[] };
  /** The old site's feed address as the website's route, when a redirect the project has sends it to the website's feed already (#5770). */
  feedKept?: string;
  /**
   * Every category, tag, author and posts-page archive address of the old site the import decided on (#5770), for the
   * migration record: as the old site spelled it, the website's route for it (null outside the website's folder), what
   * it leads to, and whether the import sends it there (`redirect`), it is that address already (`matched`), a redirect
   * the project has does (`existing`), or it can't be kept (`unmapped`, with why). `keys` are the posts and pages that
   * bring it, as for the redirects (selectPlan keeps only those a post or page imported brings).
   */
  archiveSeen?: ArchiveSeen[];
  /**
   * Each of those addresses (kept or lost) by its spelling in lowercase: the posts that bring its term, which importing
   * must bring for it to be kept (the old posts page's, #4102: any post or page), and whether its archive waits for a published post once the posts already here are
   * updated too (`pending` says so for skipping them). An author's (#4339) names the profile whose archive it goes to,
   * which must be credited by a post the import brings for it to be kept. `life`: its term's or author's key among
   * `archiveLife`, which says whether it waits for any choice of the posts already here to update (#5708).
   */
  archiveSources: Record<
    string,
    {
      keys: string[];
      updatePending?: true;
      authorId?: string;
      life?: string;
      /** Its address is in a folder guessed for this grouping (archiveGuessed): not known to be the old site's. */
      unverified?: 'categories' | 'tags';
      /**
       * It is a later page of an old archive (`…/page/2/`, #6286), sent to page `page` of the archive `series` names
       * (archiveSeries), kept only while that archive has the page, and with the redirect of its first page (`first`, by
       * its key) when the import makes that one.
       */
      numbered?: { series: string; page: number; first?: string };
    }
  >;
  /**
   * The archives here whose pages an old archive's later pages go to (#6286), by `<grouping>\n<term ID>`,
   * `@author\n<profile ID>` or `@index`: how many entries a page lists, and what it lists once the import is in, as
   * ArchiveLife says what has it there: how many new published posts (`fresh`), the published entries already here that
   * stay so unless updated (`filed`), and the posts already here that are listed once updated (`updating`).
   */
  archiveSeries?: Record<string, { size: number; fresh: number; filed?: string[]; updating?: string[] }>;
  /**
   * How many posts a page listed on the old site (`there`, absent when the source doesn't say, as an export doesn't) and
   * how many a page lists here (`here`), when the import keeps an old archive's later pages (#6286): the review says how
   * they are matched.
   */
  archivePageSizes?: { there?: number; here: number };
  /** The posts that bring each lost address's term, by its spelling as the old site had it, kept apart from `archiveSources`: a
   *  lost address is the old site's spelling, a kept one the website's route, and the two can read alike. */
  archiveLostSources: Record<string, string[]>;
  /**
   * The terms whose archives the texts link to (#2278), as `<grouping>\n<term ID>`, that are there once the import is
   * in, skipping the posts already here or updating them: a link to one that is not goes to the collection's index.
   */
  archiveTermsLive: { skip: string[]; update: string[] };
  /**
   * What has each term's or author's archive there once the import is in (#5708), by `<grouping>\n<term ID>` or
   * `@author\n<profile ID>`, for every one the import asked about: whichever posts already here are updated, its
   * archive is there when a new post published under it comes (`fresh`), when an entry published under it now is not
   * updated (`filed`), or when a post already here whose update is published under it is (`updating`). See archiveLive.
   */
  archiveLife?: Record<string, ArchiveLife>;
  /** The folder the website is published in ("/reading", or "" at the host's root), which old addresses are read under. */
  mount: string;
  /**
   * The old site's navigation menus (#3706), each link pointed at what it goes to in the project once imported, or
   * with why it can't be. Which of them stay is known only against the project the import leaves (see checkPlan).
   */
  menus?: PlannedMenu[];
  /** The old site's Redirection rules (#6157), as read: what each becomes here is worked out from the project the import leaves (redirections.ts). */
  redirections?: SourceRedirection[];
  /** What stops the import. Nothing is imported while there is one. */
  problems: string[];
  /**
   * The one problem is that the export's post types are still to be chosen (#6143): a choice the review offers, not a
   * failure. Its prompt stays in `problems`, so nothing is imported until a type is chosen and the review read again.
   */
  chooseTypes?: true;
  /** What stops only updating the posts already in the project. */
  updateProblems: string[];
  /**
   * The notes a text linking to a page already here has because updating that page makes it a draft (`updates`), or
   * because only updating publishes it (`unless`), by the page's ID (#6213): keeping the page as it is takes the first
   * away and leaves the second saying it is a draft (`isDraft`). See selectPlan.
   */
  draftLinkNotes?: DraftLinkNotes;
  /**
   * The same of a text linking to a post already here, by the post's entry (#6316): keeping the post as it is takes
   * `updates` away and leaves `unless` saying it is a draft. See selectPlan.
   */
  draftPostLinkNotes?: DraftLinkNotes;
}

/** What has a term's or author's archive there once the import is in (PostImportPlan.archiveLife, #5708). */
export interface ArchiveLife {
  fresh?: true;
  filed?: string[];
  updating?: string[];
}

/** Whether the archive `life` says of is there once the import is in, updating the posts already here `updated` names. */
export function archiveLive(life: ArchiveLife, updated: (entryId: string) => boolean): boolean {
  return !!life.fresh || !!life.filed?.some((id) => !updated(id)) || !!life.updating?.some(updated);
}

/** An archive address the import decided on (#5770, PostImportPlan.archiveSeen). */
export interface ArchiveSeen {
  address: string;
  route: string | null;
  kind: 'category' | 'tag' | 'term' | 'author' | 'page';
  status: 'redirect' | 'matched' | 'existing' | 'unmapped';
  to: string;
  taxonomy?: TaxonomyId;
  termId?: string;
  authorId?: string;
  reason?: string;
  keys: string[];
  /** The language's collection whose archive it is (#6313), when it isn't the one imported into. */
  archiveOf?: string;
  /** Its address is in a folder guessed for an export (archiveGuessed, #6294): the migration record leaves it out. */
  unverified?: true;
  /**
   * Matched: the archive at its address waits for a published post filed under its term or crediting its author, when
   * the posts already here are skipped (`pending`) or updated (`updatePending`). selectPlan keeps the one its choice
   * makes as `pending`.
   */
  pending?: true;
  updatePending?: true;
}

// Addresses as the engine compares them (addressKey): capitals and two spellings of one accent are one address (#6120),
// so the review plans only what saving allows.
const lower = addressKey;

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
  /** `to` is an archive's, from an address in a folder guessed for an export (#6294): the old site may not have had it. */
  unverified?: true;
}

export { importedPageId };

/**
 * The path a WordPress site is installed at, from its key, as a route spells it ("" at the host's root, "/news" for
 * one at /news/), or null for one no route can spell: a part that reads as two once decoded ("a%2Fb").
 */
export function homeOf(siteKey: string): string | null {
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

/** A custom post type's key as words, the first a capital (`hv_property` is `Hv property`), as the review names the type. */
export function postTypeWords(type: string): string {
  const words = type.replace(/[-_]+/g, ' ').trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : type;
}

/** The collection of records an import makes for a custom post type (#6142): see newCollectionFor. */
export interface NewCollection {
  id: string;
  name: string;
  /** What one of its entries is called, when its name is the type's plural. */
  singularName?: string;
  route: string;
}

/**
 * The collection of records an import makes for custom post type `type` (#6142): named for the type, as its plural
 * (`Properties` for `property`; a key that reads as a plural already is its name as it is), with an ID of that name no
 * collection of `state` has. Its address is the folder `posts` had on the old site (`/property/`), so each keeps its
 * very address, when they all had the same one and nothing here holds it; otherwise its ID's own.
 */
export function newCollectionFor(state: ProjectState, type: string, posts: readonly Pick<SourcePost, 'oldPath'>[] = []): NewCollection {
  const words = postTypeWords(type).slice(0, 60).trim() || 'Records';
  const plural = /[^s]s$/i.test(words) ? words : pluralNoun(words);
  const name = plural.slice(0, 80).trim();
  const stem =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .slice(0, 50)
      .replace(/-+$/, '') || 'records';
  const mount = siteMount(state.site);
  const at = new Set(
    posts.flatMap((p) => {
      const from = p.oldPath ? onWebsite(mount, p.oldPath) : null;
      const parts = from?.split('/').filter(Boolean) ?? [];
      return parts.length > 1 ? [`/${parts.slice(0, -1).join('/')}/`] : from ? [''] : [];
    })
  );
  const [folder] = at;
  const owners = routeOwners(state);
  // An address a collection may have that nothing here holds: never the website's own (`/assets/`), nor another
  // collection's archive folder (`/blog/category/`).
  const free = (route: string) =>
    !validateRoute(route) &&
    !Object.values(state.collections).some(
      (c) =>
        typeof c.settings.route === 'string' &&
        hasArchivePages(c.settings) &&
        archiveFolders(c.settings).some((f) => lower(route).startsWith(`${lower(c.settings.route!)}${f}/`))
    ) &&
    !owners.some((o) => lower(o.route) === lower(route) || underArchiveFolder(route, o.route, archiveFolders(undefined))) &&
    !archiveRouteOwner(state, route);
  const fits =
    at.size === 1 &&
    !!folder &&
    // As a collection's address is: lowercase, and a level left for its entries under the four an address may have.
    /^(\/[a-z0-9]+(?:-[a-z0-9]+)*)+\/$/.test(folder) &&
    folder.split('/').filter(Boolean).length <= 3 &&
    free(folder);
  // An ID no collection has, and where its posts' folder can't be its address, one whose own address is free.
  let id = stem;
  for (let n = 2; n < 100 && (id === POSTS_COLLECTION_ID || Object.hasOwn(state.collections, id) || (!fits && !free(`/${id}/`))); n++)
    id = `${stem}-${n}`;
  return { id, name, ...(plural !== words ? { singularName: words } : {}), route: fits ? folder : `/${id}/` };
}

/**
 * The website's own address for an old address (`/reading/2025/12/list/`, as the old site's host spelled it), with
 * the folder the website is published in (`mount`, "/reading", or "" at the host's root) taken off, since the website
 * adds it to each of its addresses (`/2025/12/list/`); null for one outside that folder, which the website can't keep.
 */
export function onWebsite(mount: string, path: string): string | null {
  if (!mount) return path;
  return path.startsWith(`${mount}/`) ? path.slice(mount.length) : null;
}

/**
 * The page address an old page address reads as: a web page's file (`/About.html`, a plain website's, #4562) is the
 * page at `/about/`, spelled as routes are, where it is wanted, its own address kept working beside it. Any other
 * address is itself.
 */
export function pageAddress(at: string | null): string | null {
  return at !== null && isFileAddress(at) && /\.html?$/i.test(at) ? normalizeRoute(at.replace(/\.html?$/i, '/')) : at;
}

/**
 * The old address on the website an old site's is kept at, spelled as its visitors ask for it (#5965), or null for one
 * outside `mount`. `path` is decoded already: a "%" still in it is one of the address's own. WordPress's are read with a
 * slash at their end whatever they had (wordpress-source.ts, sitePath), which a file's has not (`/journal.html`).
 */
export function keptAddress(mount: string, path: string): string | null {
  const at = onWebsite(mount, path)?.replace(/\/$/, '');
  return at === undefined ? null : isFileAddress(at) ? at : `${at}/`;
}

/** Why an old address outside the folder the website is published in can't keep working. */
export const outside = (mount: string) => `it is outside ${mount}/, where the website is published`;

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

/**
 * Why `at`, an old address a post's source gives it besides its own, can't be kept, or null: a WordPress post's numbered
 * pages (#6222) by the rules its own address is kept by, which WordPress spelled; a Markdown post's by unfitAddress.
 */
function aliasProblem(source: ParsedSource, at: string): string | null {
  if (source.kind !== 'wordpress') return unfitAddress(at);
  return at === '/' ? 'it is the Home page' : oldEntryAddressProblem(at);
}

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
  const redirected = redirectedAuthorSlugs(state);
  const out: PlannedAuthor[] = [];
  for (const [id, u] of [...users].sort(([, a], [, b]) => Number(b.fresh) - Number(a.fresh))) {
    const imported: AuthorImport = { kind: 'wordpress', site, authorId: id };
    const was = known.get(id);
    if (was) {
      out.push({ authorId: was.id, name: was.name, slug: was.slug, imported });
    } else {
      const first = u.posts[0];
      const name = clipAtWord(first.author!.replace(/\s+/g, ' '), TEXT_LIMITS.authorName).text;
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
      const slug = old && !validateSegment(old) && !authorWithSlug(taken, old) ? old : freeAuthorSlug(taken, name, redirected);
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
    const clipped = clipAtWord(name, TEXT_LIMITS.entryCredit);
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
        ? `“${clipAtWord(unknown[0], 80).text}” is credited as written: this site has no author profile the file names for them.`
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

/**
 * The language a new page takes from the web page it was, which declares `declared` (#5980), or the language a
 * translation plugin files a WordPress page under (#6173): its own when that is not the one it would be in here, with
 * the site in language `site` once the import is done, and none when it would be anyway. A region counts (`en-GB` in an
 * `en` site is kept), so the website declares what its source did. A page already here that it goes into (`into`) keeps
 * its language while it has one of its own, translations, or sections that stay (`keeps`), and `notes` says so, as they
 * do of a declaration a page can't take.
 */
function plannedLanguage(
  state: ProjectState,
  declared: string | undefined,
  into: PageDoc | undefined,
  keeps: boolean,
  notes: string[],
  site = siteLanguage(state.site)
): string | undefined {
  if (!declared) return undefined;
  if (!isLanguageCode(declared) || declared.length > PAGE_LANGUAGE_CHARS) {
    notes.push(`It gives its language as “${declared}”, which a page here can’t take, so that isn’t kept.`);
    return undefined;
  }
  const now = into ? pageLanguage({ language: site }, into) : site;
  if (sameLanguage(declared, now)) return undefined;
  if (into && (keeps || into.language || into.translationGroup)) {
    notes.push(`It gives its language as “${declared}”, but the page it goes into stays in “${now}”. Check Language in Page settings.`);
    return undefined;
  }
  return declared;
}

/** A post's or page's search settings within the project's limits, each one shortened said in `notes`. */
function plannedSeo(from: SourceSeo, notes: string[]): SourceSeo {
  const seoTitle = from.title ? clipAtWord(from.title, TEXT_LIMITS.seoTitle) : undefined;
  if (seoTitle?.cut) notes.push(`Its search title was shortened to ${TEXT_LIMITS.seoTitle} characters.`);
  const description = from.description ? clipAtWord(from.description, TEXT_LIMITS.pageDescription) : undefined;
  if (description?.cut) notes.push(`Its search description was shortened to ${TEXT_LIMITS.pageDescription} characters.`);
  const socialTitle = from.socialTitle ? clipAtWord(from.socialTitle, TEXT_LIMITS.seoTitle) : undefined;
  if (socialTitle?.cut) notes.push(`Its sharing title was shortened to ${TEXT_LIMITS.seoTitle} characters. It read: “${from.socialTitle}”`);
  const socialDescription = from.socialDescription ? clipAtWord(from.socialDescription, TEXT_LIMITS.pageDescription) : undefined;
  if (socialDescription?.cut)
    notes.push(`Its sharing description was shortened to ${TEXT_LIMITS.pageDescription} characters. It read: “${from.socialDescription}”`);
  return {
    ...(seoTitle ? { title: seoTitle.text } : from.title === '' ? { title: '' } : {}),
    ...(description ? { description: description.text } : {}),
    ...(socialTitle ? { socialTitle: socialTitle.text } : {}),
    ...(socialDescription ? { socialDescription: socialDescription.text } : {}),
    ...(from.canonical !== undefined ? { canonical: from.canonical } : {}),
    ...(from.noindex !== undefined ? { noindex: from.noindex } : {}),
    ...(from.nofollow !== undefined ? { nofollow: from.nofollow } : {}),
    ...(from.searchHidden ? { searchHidden: true } : {})
  };
}

/** A page of the source as the plan takes it: `heading` is the one of its own that names it (#5977, see `titled`). */
type TitledPage = SourcePage & { heading?: { text: string; at: number[] } };

/**
 * Page `p` of a website folder with its title picked (#5977): its own first heading, passing over the site's name alone,
 * which many sites put at the top of every page, though the home page's may be that; else its browser title without the
 * site's name, which the website's own titles add. Any other source's page is as it was read.
 */
function titled(p: SourcePage, siteName: string): TitledPage {
  if (!p.named) return p;
  const { browser, headings } = p.named;
  // With nothing else to name the page by, the site's name does.
  const heading = headings.find((h) => p.frontPage || !sameTitle(h.text, siteName)) ?? (browser ? undefined : headings[0]);
  const title = heading?.text || withoutSiteName(browser, siteName) || p.title;
  return { ...p, title, ...(heading ? { heading } : {}) };
}

/** Page `p` with its heading taken out of its text. */
function withoutHeading(p: TitledPage): TitledPage {
  const at = new Set(p.heading?.at);
  return { ...p, body: p.body.filter((_, i) => !at.has(i)) };
}

/** Page `p` with its heading a paragraph of its text. */
function headingAsWords(p: TitledPage): TitledPage {
  const at = new Set(p.heading?.at);
  return { ...p, body: p.body.map((b, i) => (at.has(i) && 'spans' in b ? { type: 'p', spans: b.spans } : b)) };
}

/**
 * The search settings of `p`, a website folder's page given `title`, its browser title among them when it says something
 * the title the page would have without one doesn't (#5977): its title and the site's name, or on Home (`home`) that
 * name alone. One whose title says the site's name already, or was shortened, keeps its browser title as it was (or that
 * title, when it has none), so the name is never put after itself.
 */
function withBrowserTitle(p: TitledPage, title: { text: string; cut: boolean }, siteName: string, home: boolean): SourceSeo | undefined {
  if (!p.named) return p.seo;
  const named = !home && saysSiteName(title.text, siteName);
  const browser = p.named.browser || (named ? title.text : '');
  if (!browser) return p.seo;
  const usual = home ? sameTitle(browser, siteName) : !title.cut && !named && sameTitle(withoutSiteName(browser, siteName), title.text);
  return { ...p.seo, title: usual ? '' : browser };
}

/** Whether `seo` gives a new post or page anything: a canonical address naming its own, or listing it, gives nothing new. */
export const bringsSeo = (seo: SourceSeo | undefined) =>
  !!(
    seo &&
    (seo.title ||
      seo.description ||
      seo.socialTitle ||
      seo.socialDescription ||
      seo.canonical ||
      seo.noindex ||
      seo.nofollow ||
      seo.searchHidden)
  );

/**
 * The search settings `seo` gives, as the fields of an `entry.create`, `entry.update` or `page.update`. With `resets`
 * (updating a post or page already here, #2276), a canonical address naming its own, listing it, following its links and a title saying what
 * the usual one does (#5977) put back the project's defaults over any it has.
 */
function seoFields(seo: SourceSeo | undefined, resets = false): Record<string, unknown> {
  const canonical = seo?.canonical !== undefined && (seo.canonical || resets);
  const noindex = seo?.noindex !== undefined && (seo.noindex || resets);
  const nofollow = seo?.nofollow !== undefined && (seo.nofollow || resets);
  return {
    ...(seo?.title !== undefined && (seo.title || resets) ? { seoTitle: seo.title } : {}),
    ...(seo?.description ? { description: seo.description } : {}),
    ...(seo?.socialTitle ? { socialTitle: seo.socialTitle } : {}),
    ...(seo?.socialDescription ? { socialDescription: seo.socialDescription } : {}),
    ...(canonical ? { canonical: seo!.canonical } : {}),
    ...(noindex ? { noindex: seo!.noindex } : {}),
    ...(nofollow ? { nofollow: seo!.nofollow } : {}),
    ...(seo?.searchHidden ? { searchHidden: true } : {})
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
 * A WordPress site's are known in the collection's versions in other languages too (#6313), where an earlier import
 * put the posts in those languages.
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
  // The collection's own entries first, so a post imported into it and a version of it is known as its own.
  const places = [c, ...languageVersions(state, collectionId)];
  for (const place of places) {
    const at = place === c ? route : pagesPrefix(place);
    for (const e of Object.values(place.entries)) {
      if (!same(e)) continue;
      if (!byPost.has(e.imported.postId)) byPost.set(e.imported.postId, e);
      if (hasDetailPages(place.settings) && at !== undefined && !byAddress.has(lower(`${at}${e.slug}/`)))
        byAddress.set(lower(`${at}${e.slug}/`), e);
    }
  }
  for (const r of redirectRecords(state)) {
    const place = r.entryId !== undefined ? places.find((x) => Object.hasOwn(x.entries, r.entryId!)) : undefined;
    const e = place ? place.entries[r.entryId!] : undefined;
    if (same(e) && !byAddress.has(lower(r.from))) byAddress.set(lower(r.from), e);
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

/**
 * The versions of collection `collectionId` in other languages (#6313) that posts can go into: where an import puts
 * the posts in those languages, and finds them again.
 */
function languageVersions(state: ProjectState, collectionId: string): Collection[] {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const group = c && translationGroup(c.settings);
  return group
    ? collectionTranslationMembers(state, group).filter(
        (v) => v.settings.id !== collectionId && pagesPrefix(v) !== undefined && !postImportTargetProblem(state, v.settings.id)
      )
    : [];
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
 * the reader knows it by too, so a later export's link to it goes to Home. For a WordPress export (`moved`, #6136), so
 * is each address the site sends on to a page for good, after every page's own: the export's link to a page that moved
 * here goes to it where it is now, as a link to a post the project has already does wherever that post is. A folder's
 * own posts come before any page's address, so its reader never takes one.
 */
export function readerPages(state: ProjectState, moved = false): RichPages {
  const out: RichPages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
  for (const p of Object.values(state.pages))
    if (p.importedFrom && !Object.hasOwn(out, p.importedFrom)) out[p.importedFrom] = { id: p.id, route: p.route };
  if (moved)
    for (const r of state.site.redirects ?? [])
      if (r.pageId && !r.temporary && Object.hasOwn(state.pages, r.pageId) && !Object.hasOwn(out, `moved:${r.from}`))
        out[`moved:${r.from}`] = { id: r.pageId, route: r.from };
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
  // And the address each had there that it kept with nothing sent on, being where it is still (#6142): a collection made
  // for a custom post type at the folder its posts had keeps every one so.
  for (const c of collections)
    for (const e of Object.values(c.entries)) {
      const from = origin(e);
      const address = from ? e.imported?.address : undefined;
      // Only while the entry is there still: one moved since left its old address to whatever has it now.
      if (
        from &&
        typeof address === 'string' &&
        !Object.hasOwn(out.paths, lower(address)) &&
        lower(routeOfEntry(c, e) ?? '') === lower(address)
      )
        out.paths[lower(address)] = { entryId: out.ids[from.site]?.[from.postId] ?? e.id, site: from.site };
    }
  // What the collection imported into holds of each source, and its versions in other languages (#6313), known again as
  // alreadyImported knows it (#3652).
  const target = Object.hasOwn(state.collections, into) ? state.collections[into] : undefined;
  const held = target ? [target, ...languageVersions(state, into)] : [];
  for (const e of held.flatMap((c) => Object.values(c.entries))) {
    const i = e.imported;
    if (i?.kind === 'wordpress' && typeof i.site === 'string' && typeof i.postId === 'string')
      (Object.hasOwn(out.here.posts, i.site) ? out.here.posts[i.site] : (out.here.posts[i.site] = [])).push(i.postId);
    else if (i?.kind === 'markdown' && typeof i.folder === 'string' && typeof i.file === 'string')
      (Object.hasOwn(out.here.files, i.folder) ? out.here.files[i.folder] : (out.here.files[i.folder] = [])).push(i.file);
  }
  return out;
}

/**
 * The posts and pages selected plan `plan` brings or updates whose readers' comments stay on the old site (#6284), the
 * posts first, then the pages, then the old posts page the collection's index takes the place of, which has no page here.
 */
export function commentThreads(
  plan: PostImportPlan
): Array<{ title: string; comments: number; oldPath?: string; post?: PlannedPost; page?: PlannedPage }> {
  const of = (p: PlannedPost | PlannedPage) => {
    const oldPath = p.oldPath ?? p.migration?.queryAddress;
    return { title: p.title, comments: p.comments!, ...(oldPath ? { oldPath } : {}) };
  };
  const page = plan.source.postsPageThread;
  return [
    ...plan.posts.filter((p) => p.comments).map((post) => ({ ...of(post), post })),
    ...plan.pages.filter((p) => p.comments).map((page) => ({ ...of(page), page })),
    ...(page && (plan.posts.length || plan.pages.length) ? [page] : [])
  ];
}

/**
 * The part of `plan` that importing with `existing` brings: every new post, and with `update` the posts already in the
 * project too (but one whose text could not be read, and those `keep` names by their entries, #5708, each left as it
 * is as skipping leaves it). Leaving them out leaves out the pictures, categories, tags and missing pictures only they
 * would have brought, and the old addresses only they would have kept. A plan with no post already here is returned as
 * it is.
 */
export function selectPlan(
  plan: PostImportPlan,
  existing: ExistingPosts,
  keep: ReadonlySet<string> = NOTHING_KEPT,
  keepPages: ReadonlySet<string> = NOTHING_KEPT
): PostImportPlan {
  if (!plan.posts.some((p) => p.existing) && !plan.pages.some((p) => p.existing)) return plan;
  const posts = plan.posts.filter((p) => !p.existing || (existing === 'update' && !p.existing.unread && !keep.has(p.entryId)));
  // The posts already here this choice updates: every archive is there or not as they leave it (archiveLive).
  const updatedIds = new Set(posts.flatMap((p) => (p.existing ? [p.entryId] : [])));
  const isUpdated = (entryId: string) => updatedIds.has(entryId);
  const lifeOf = (key: string | undefined) => (key === undefined ? undefined : plan.archiveLife?.[key]);
  // The author profiles a post imported or updated is credited to (#4339): one only a post left as it is names is not made.
  const credited = new Set(
    posts.flatMap((p) => (p.existing?.keepCredits ? [] : (p.credits ?? []).filter(isProfileCredit).map((c) => c.authorId)))
  );
  const authors = plan.authors?.filter((a) => credited.has(a.authorId));
  // The pages already here are updated with the posts (#2276), but one whose text could not be read, and those `keepPages`
  // names by their IDs (#6213), each left as it is as skipping leaves it.
  const pages = plan.pages.filter(
    (p) => !p.existing || (existing === 'update' && !p.existing.unread && !p.existing.kept && !keepPages.has(p.pageId))
  );
  const pageUpdated = new Set(pages.flatMap((p) => (p.existing ? [p.pageId] : [])));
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
    newTerms = {};
    newTermIds = {};
    for (const tax of Object.keys(plan.newTermIds)) {
      newTerms[tax] = [];
      newTermIds[tax] = [];
      plan.newTermIds[tax].forEach((id, i) => {
        if (assigned.has(`${tax}:${id}`)) {
          newTerms[tax].push(plan.newTerms[tax][i]);
          newTermIds[tax].push(id);
        } else if (Object.hasOwn(kept, tax)) delete kept[tax].terms[id];
      });
    }
    // A grouping the import adds is made only while a post it brings is filed under it.
    const added = plan.addedTaxonomies.filter((tax) => Object.hasOwn(kept, tax) && Object.keys(kept[tax].terms).length);
    for (const tax of plan.addedTaxonomies) if (!added.includes(tax)) delete kept[tax];
    // A grouping made by hand that a WordPress taxonomy fills from now on (#6153) remembers it only while a post the
    // import brings is filed under it.
    const claimed = (plan.claimedTaxonomies ?? []).filter((tax) => posts.some((p) => !!p.terms[tax]?.length));
    for (const tax of plan.claimedTaxonomies ?? [])
      if (!claimed.includes(tax) && Object.hasOwn(kept, tax)) delete kept[tax].wordpressTaxonomy;
    taxonomies =
      plan.collection.create || added.length || claimed.length || Object.values(newTerms).some((list) => list.length) ? kept : null;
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
  // An old archive's later page (#6286) goes with its first page, when the import makes that, and only while the archive
  // here has the page it goes to as the posts already here are left.
  const keptFirst = new Set<string>();
  const reaches = ({ series, page }: { series: string; page: number }) => {
    const s = plan.archiveSeries?.[series];
    if (!s) return false;
    const shown = s.fresh + (s.filed ?? []).filter((id) => !isUpdated(id)).length + (s.updating ?? []).filter(isUpdated).length;
    return page <= Math.ceil(shown / s.size);
  };
  const archiveRedirects = plan.archiveRedirects.flatMap((r) => {
    const source = plan.archiveSources[lower(r.from)];
    const numbered = source?.numbered;
    if (numbered ? (numbered.first !== undefined && !keptFirst.has(numbered.first)) || !reaches(numbered) : !brought(r.from)) return [];
    if (!numbered) keptFirst.add(lower(r.from));
    const life = lifeOf(source?.life);
    const pending = life ? !archiveLive(life, isUpdated) : existing === 'update' ? !!source?.updatePending : !!r.pending;
    return [{ from: r.from, to: r.to, ...(pending ? { pending: true as const } : {}), ...(r.archiveOf ? { archiveOf: r.archiveOf } : {}) }];
  });
  const archiveRedirectsLost = plan.archiveRedirectsLost.filter((r) => (plan.archiveLostSources[r.from] ?? []).some(bringing));
  const archiveAsides = plan.archiveAsides?.filter((r) => r.keys.some(bringing));
  // The archive addresses the migration record names (#5770): those a post or page imported brings, as for the redirects.
  const archiveSeen = plan.archiveSeen
    ?.filter((a) => a.keys.some(bringing) && !(a.authorId && unmade.has(a.authorId)))
    .map(({ pending: skipping, updatePending, ...a }) => {
      const life =
        a.status !== 'matched'
          ? undefined
          : lifeOf(a.taxonomy ? `${a.taxonomy}\n${a.termId}` : a.authorId ? `@author\n${a.authorId}` : undefined);
      const waits = life ? !archiveLive(life, isUpdated) : existing === 'update' ? updatePending : skipping;
      return waits ? { ...a, pending: true as const } : a;
    });
  // The old site's links of the posts imported, each saying where it is sent when it is one of those.
  const sent = new Map(archiveRedirects.map((r) => [lower(r.from), r]));
  const home = plan.source.kind === 'wordpress' && plan.source.siteKey ? homeOf(plan.source.siteKey) : null;
  // Updating a published post already here into a draft leaves its old addresses waiting until it is published again,
  // and publishing a draft already here sets them working (#2276).
  const updated = posts.filter((p) => p.existing);
  const drafted = new Set(updated.flatMap((p) => (p.draft && !p.existing!.draft ? [p.entryId] : [])));
  const published = new Set(updated.flatMap((p) => (!p.draft && p.existing!.draft ? [p.entryId] : [])));
  // A post already here keeps a new old address only when it is updated.
  const unkept = new Set(
    plan.posts.flatMap((p) =>
      p.existing && !isUpdated(p.entryId) ? [...(p.redirectFrom ? [p.redirectFrom] : []), ...(p.addressRedirects ?? [])].map(lower) : []
    )
  );
  // The old site's feed, when only posts already here would hold its address: free while none of them is updated.
  const feed = plan.feedRedirect;
  const feedFreed =
    !!feed?.skipped &&
    (existing === 'skip' || (!!feed.heldBy && !feed.heldBy.some(isUpdated) && !(feed.heldByPages ?? []).some((id) => pageUpdated.has(id))));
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
        const from = old ? keptAddress(plan.mount, old) : null;
        const r = from ? sent.get(lower(from)) : undefined;
        const unverified = !!r && !!plan.archiveSources[lower(r.from)]?.unverified;
        return r ? { ...l, to: r.to, ...(r.pending ? { pending: true as const } : {}), ...(unverified ? { unverified } : {}) } : l;
      })
    : [];
  const { authors: _authors, ...rest } = plan;
  // A page already here kept as it is (#6213) is neither made a draft nor published by the import: what a text linking
  // to it says of that follows.
  const keptNotes =
    existing === 'update' ? keptLinkNotes(plan.draftLinkNotes, keepPages, plan.draftPostLinkNotes, keep) : new Map<string, string | null>();
  const settled = <T extends { notes: string[] }>(x: T): T => {
    const notes = settleNotes(x.notes, keptNotes);
    return notes === x.notes ? x : { ...x, notes };
  };
  const linked = termLinksFor(plan, posts, pages, existing, isUpdated);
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
    ...(archiveAsides ? { archiveAsides } : {}),
    ...(archiveSeen ? { archiveSeen } : {}),
    // The feed lists the posts: an import that brings none keeps no feed address for them.
    feedRedirect: !posts.length ? undefined : feedFreed ? { from: feed!.skipped! } : feed,
    ...(keptNotes.size ? { posts: linked.posts.map(settled), pages: linked.pages.map(settled) } : linked),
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
  existing: ExistingPosts,
  isUpdated: (entryId: string) => boolean
): { posts: PlannedPost[]; pages: PlannedPage[] } {
  // A term's by its grouping and ID; an author's archive (#4339) by its profile.
  const key = (l: LinkValue) => (l.term ? `${l.term.taxonomy}\n${l.term.id}` : `@author\n${l.authorId}`);
  const all = new Set([...plan.archiveTermsLive.skip, ...plan.archiveTermsLive.update]);
  // As the posts already here this choice updates leave each archive (#5708).
  const live = new Set(
    [...all].filter((k) => {
      const life = plan.archiveLife?.[k];
      return life
        ? archiveLive(life, isUpdated)
        : (existing === 'update' ? plan.archiveTermsLive.update : plan.archiveTermsLive.skip).includes(k);
    })
  );
  if ([...all].every((k) => live.has(k))) return { posts, pages };
  // The collection's archives, and those of its languages' collections (#6313).
  const homes = new Set([plan.collection.id, ...(plan.editions?.editions.map((e) => e.id) ?? [])]);
  const settled = (l: LinkValue | undefined): LinkValue | undefined =>
    l?.type !== 'collection' || !(l.term || l.authorId) || !homes.has(l.target) || !all.has(key(l)) || live.has(key(l))
      ? undefined
      : { type: 'collection', target: l.target, ...(l.newTab ? { newTab: true } : {}) };
  const settle = (b: RichBlock) =>
    mapRuns(b, (run) =>
      run.map((s) => {
        const to = settled(s.link);
        return to ? { ...s, link: to } : s;
      })
    );
  // A link field's archive goes to the index the same way (#6136).
  const settleValues = (values: PlannedPost['values']) => {
    if (!values) return values;
    let out: Record<string, unknown> | undefined;
    for (const [name, v] of Object.entries(values)) {
      if (Array.isArray(v)) {
        // Each row of a list of links (#6204).
        let rows: ListItem[] | undefined;
        v.forEach((r: ListItem, i) => {
          const cell = r && typeof r === 'object' ? r[LIST_CELL] : undefined;
          const to = cell && typeof cell === 'object' ? settled(cell as LinkValue) : undefined;
          if (to) (rows ??= [...v])[i] = { ...r, [LIST_CELL]: to };
        });
        if (rows) (out ??= { ...values })[name] = rows;
        continue;
      }
      const to = v && typeof v === 'object' ? settled(v as LinkValue) : undefined;
      if (to) (out ??= { ...values })[name] = to;
    }
    return out ?? values;
  };
  return {
    posts: posts.map((p) => ({ ...p, body: p.body.map(settle), ...(p.values ? { values: settleValues(p.values) } : {}) })),
    pages: pages.map((p) => ({ ...p, sections: p.sections.map((section) => section.map(settle)) }))
  };
}

/** What a value of each kind of custom field is, as a note saying one wasn't names it (#3879). */
const FIELD_KINDS: Record<CustomFieldOffer['type'], string> = {
  string: 'text',
  number: 'a number',
  boolean: 'yes or no',
  date: 'a date',
  link: 'a web address',
  enum: 'one of its choices'
};

/** The links a post's custom field value holds: a link field's one, or a list of links' rows (#6204). */
function fieldLinkValues(v: unknown): LinkValue[] {
  if (Array.isArray(v))
    return v.flatMap((r) => (r && typeof r === 'object' ? fieldLinkValues((r as Record<string, unknown>)[LIST_CELL]) : []));
  return v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && 'target' in v ? [v as LinkValue] : [];
}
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
    /**
     * The old site's front page goes on the Home page, below its sections (`home`) or in their place (`replace`, #5311).
     * `default`, a review nothing has been chosen for yet: it fills an empty Home, one with no sections, no search
     * settings and no title of its own, and is a page of its own beside any other.
     */
    frontPage?: 'home' | 'replace' | 'default';
    replaceStarter?: readonly string[];
    customFields?: readonly string[];
    /**
     * The ticked custom fields whose field is changed to the kind the export says (#6144), by meta key, each with the
     * kinds it was chosen to change between: a field that is another kind now, or that the export now says is yet
     * another, keeps its own.
     */
    convertFields?: Readonly<Record<string, readonly FieldKindChoice[]>>;
    /** The ticked custom fields whose values are read as links to the posts and pages they name by their IDs (#6146), by meta key. */
    linkFields?: readonly string[];
    settings?: readonly PostImportSettingKey[];
    /** The settings an export's are brought over without being asked (#5966): a new project's that are still its starter's. */
    starting?: readonly PostImportSettingKey[];
    content?: boolean;
    /** False leaves the pages a translation plugin made versions of each other unlinked (#6173): each keeps its language. */
    translations?: boolean;
    /**
     * False keeps every post in the collection imported into, in its language, rather than giving the posts in each other
     * language a collection of their own (#6313).
     */
    editions?: boolean;
    /**
     * The folder each of the WordPress site's own taxonomies served its terms' archives from, by its key, as the author
     * confirmed it for one the source doesn't say it of (#6198): one that can't be it is refused, with why.
     */
    archiveFolders?: Readonly<Record<string, string>>;
    /**
     * A custom post type of a WordPress source whose posts go into a new collection of records made for it (#6142,
     * newCollectionFor), in place of `collectionId`: its posts come alone, without the site's pages, menus or settings.
     */
    into?: string;
  } = {}
): PostImportPlan {
  const problems: string[] = [];
  // Into a collection made for one custom post type (#6142), the posts come alone: the site's pages, menus and settings
  // are the blog's import's to bring.
  const made = opts.into !== undefined && source.kind === 'wordpress' ? newCollectionFor(state, opts.into, source.posts) : undefined;
  if (made) source = postsAlone(source);
  // A source that knows its site's settings can bring them alone (#3705): its posts and pages are then left out.
  const content = !source.settings || opts.content !== false;
  // The pages of the old site's WooCommerce shop (#6177), whose menu links are left out or kept going to the shop: of
  // every page the source has, whether its pages come or not, as a menu may still link to one.
  const storePages = new Map((source.pages ?? []).flatMap((p) => (p.store ? [[p.key, p.store] as const] : [])));
  if (!content) source = withoutContent(source);
  // A database's settings can come with nothing else; an export's, only once its posts and pages are left out (#5966):
  // one that holds none, or whose post types are still to be chosen, says so.
  const settingsAlone = !!source.settings && (!source.settings.offered || !content);
  // The language the site is in once the import is done (#6173): the pages a translation plugin files under it follow it.
  const siteAfter = languageAfter(state, source.settings, opts.settings, opts.starting);
  const collectionId = made?.id ?? opts.collectionId ?? POSTS_COLLECTION_ID;
  const existing = !made && Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const route = existing?.settings.route ?? made?.route ?? PRESET_ROUTE;
  const name = existing?.settings.name ?? made?.name ?? 'Posts';
  // Its entries are records (#6142): a WordPress site's custom post types may come into a collection of them.
  const records = !!made || (!!existing && collectionKind(existing.settings) === 'structured');
  const owners = routeOwners(state);
  const taken = new Map(owners.map((o) => [lower(o.route), o]));
  // Old addresses are the old site's, from its host's root; the website's are under the folder it is published in.
  const mount = siteMount(state.site);
  // The folder the old WordPress site was installed in ("/cafe"), which its pages' routes leave off (#4102): a Markdown
  // folder names none.
  const home = source.kind === 'wordpress' && source.siteKey ? homeOf(source.siteKey) : null;
  // The old site's date archives its posts and pages link to (#6288), as a grouping of their own.
  source = withDateArchives(source, home, mount, existing);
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
  // The folders its archive pages are in: the built-in ones, and its own groupings' (see archiveFolders): those the
  // import adds too, once they are known.
  let folders = archiveFolders(existing?.settings);
  const target = made ? null : postImportTargetProblem(state, opts.collectionId ?? null, source.kind === 'wordpress');
  // An export of pages alone makes no collection, and needs none (#1847): only posts need one they can go into.
  const withPosts = source.posts.length > 0;
  // Whether the collection has an index page on the website, which an old posts page's place is taken by (#6127).
  const postsIndexed = existing ? Object.hasOwn(collectionIndexRoutes(state), collectionId) : withPosts && archived && route !== '/';
  const pagesIn = (source.pages ?? []).map((p) => titled(p, state.site.name));
  if (target && (withPosts || (!pagesIn.length && !settingsAlone))) problems.push(target);
  // The page an export's author named as the old posts page is left out for the index: with none, it would be lost.
  const namedPostsPage = source.postsPageOffer?.pages.find((p) => p.id === source.postsPageOffer?.chosen);
  if (content && namedPostsPage && !postsIndexed)
    problems.push(
      `“${namedPostsPage.title}” is named as the old posts page, but ${name} has no index page on the website to take its place. Choose None of these pages for it.`
    );
  if (!existing && !target && withPosts) {
    const holder =
      taken.get(lower(route))?.label ??
      owners.find((o) => underArchiveFolder(route, o.route, folders))?.label ??
      archiveRouteOwner(state, route)?.label;
    if (holder) problems.push(`The posts would go to ${route}, which is the address of ${holder}. Move that first, then import again.`);
    if (Object.keys(state.collections).length >= 20)
      problems.push(
        made
          ? `The project already has as many collections as it can, so none can be made for ${name}. Import them into a collection it has.`
          : 'The project already has as many collections as it can, and it has no Posts collection to import into.'
      );
  }

  // Categories and tags, and a grouping for each of a WordPress site's own taxonomies (#6153): the collection's own,
  // then any the posts bring.
  const taxonomies: Record<string, CollectionTaxonomy> = structuredClone(existing?.settings.taxonomies ?? {});
  const already = alreadyImported(state, source, route, collectionId);
  // The posts in other languages than the collection's, each language's in a collection of its own (#6313) linked to
  // this one as its version in that language: offered for a WordPress site's, unless Content mode leaves how the site
  // is arranged alone. A post already here stays in the collection it is in.
  const offeredEditions =
    source.kind === 'wordpress' && withPosts && !target && !contentModeOn(state)
      ? planEditions(
          state,
          source.posts,
          { id: collectionId, name, route, ...(existing ? { settings: existing.settings } : {}), site: siteAfter, folders },
          (key) => already.has(key),
          (r) => editionRouteFree(state, r, owners, route, folders)
        )
      : undefined;
  const editionsChosen = opts.editions !== false;
  /** The collection each post goes to, when it isn't this one: its language's (#6313), or the one a post already here is in. */
  const placeOf = new Map<string, { id: string; route: string }>();
  for (const p of source.posts) {
    const e = already.get(p.key);
    const found = e ? findEntry(state, e.id) : undefined;
    if (found) {
      const at = pagesPrefix(found.collection);
      if (found.collection.settings.id !== collectionId && at !== undefined)
        placeOf.set(p.key, { id: found.collection.settings.id, route: at });
      continue;
    }
    const i = editionsChosen ? offeredEditions?.of.get(p.key) : undefined;
    if (i !== undefined) placeOf.set(p.key, offeredEditions!.editions[i]);
  }
  /** The address a post's entry's address starts with. */
  const routeOf = (key: string) => placeOf.get(key)?.route ?? route;
  // A collection the import makes for a language holds its address as this one does, so no page or old address takes it.
  const placed = new Set(placeOf.values());
  const newEditions = (offeredEditions?.editions ?? []).filter((e) => e.create && placed.has(e));
  for (const e of newEditions)
    taken.set(lower(e.route), { kind: 'collection', route: e.route, collectionId: e.id, label: `the ${e.name} collection` });
  /** Whether `at` is in the archive folders of a collection the import makes for a language. */
  const editionArchives = (at: string) => newEditions.some((e) => underArchiveFolder(e.route, at, folders));
  /** The language's collection a term's (an author's) posts are all in, whose archive is theirs while it has one. */
  const archivedIn = (keys: readonly string[], author = false) => {
    const [only, ...more] = new Set(keys.map((k) => placeOf.get(k)?.id ?? collectionId));
    const at = more.length ? undefined : [...placed].find((e) => e.id === only);
    const c = at && Object.hasOwn(state.collections, at.id) ? state.collections[at.id] : undefined;
    return at && (!c || (author ? hasAuthorArchives : hasTermArchives)(c.settings)) && (!c || hasArchivePages(c.settings)) ? at : undefined;
  };
  const skipped = [...source.skipped];
  const addedTaxonomies: TaxonomyId[] = [];
  const claimedTaxonomies: TaxonomyId[] = [];
  let taxChanged = !existing && withPosts;
  const groupings: PlannedGrouping[] = [
    { id: 'categories', source: 'categories', noun: 'categories' },
    { id: 'tags', source: 'tags', noun: 'tags' }
  ];
  {
    // A taxonomy an earlier import filled a grouping from fills it again, whatever its ID now (#6153). Another takes
    // the ID its key makes: a grouping of that ID no import filled (one made by hand) is filled, and one another
    // taxonomy filled, or that another of the posts' takes, is never shared: the next free number goes to it.
    // Those the posts are filed under choose first: one only described (for links to an earlier import's terms) never
    // takes the ID another wants.
    const filedUnder = (t: SourceTaxonomy) => source.posts.some((p) => !!sourceTerms(p, ownGrouping(t.key)).length);
    const own = [...(source.taxonomies ?? [])].sort((a, b) => Number(!filedUnder(a)) - Number(!filedUnder(b)));
    const claimed = new Set<string>(['categories', 'tags']);
    const filledFrom = new Map(
      Object.entries(taxonomies).flatMap(([id, t]) => (t.wordpressTaxonomy ? [[t.wordpressTaxonomy, id] as const] : []))
    );
    const ids = new Map<string, string>();
    for (const t of own) {
      const id = filledFrom.get(t.key);
      if (id && !claimed.has(id)) {
        ids.set(t.key, id);
        claimed.add(id);
      }
    }
    // A new grouping's archive folder can't hold a page, another collection or its entries, or an old address, as the
    // engine refuses to make it there, nor a page the import brings: the next number goes to it.
    const folderHeld = (id: string) => {
      const folder = [groupingFolder(id)];
      const at = lower(`${route}${folder[0]}/`);
      return (
        owners.some(
          (o) =>
            !((o.kind === 'collection' || o.kind === 'entry') && o.collectionId === collectionId) &&
            (underArchiveFolder(route, o.route, folder) || (o.kind === 'collection' && lower(o.route) === at))
        ) ||
        Object.values(state.collections).some((c) => c.settings.id !== collectionId && lower(pagesPrefix(c) ?? '').startsWith(at)) ||
        pagesIn.some((p) => {
          const r = routeAt(p);
          return !!r && underArchiveFolder(route, r, folder);
        })
      );
    };
    // The Dates grouping (#6288) never fills one made by hand: it is no taxonomy of the site's that one was made for.
    const free = (id: string, t: SourceTaxonomy) =>
      isGroupingId(id) &&
      !RESERVED_GROUPING_IDS.has(id) &&
      !claimed.has(id) &&
      (Object.hasOwn(taxonomies, id) ? !taxonomies[id].wordpressTaxonomy && !t.dates : !folderHeld(id));
    for (const t of own) {
      if (ids.has(t.key)) continue;
      const stem = groupingStem(t.key);
      let id = stem;
      for (let n = 2; !free(id, t); n++) id = `${stem.slice(0, 50)}-${n}`;
      ids.set(t.key, id);
      claimed.add(id);
    }
    for (const t of source.taxonomies ?? []) groupings.push({ id: ids.get(t.key)!, source: ownGrouping(t.key), noun: t.label, own: t });
  }
  // Room for a grouping goes to one the new posts bring before one only a post already here would, and to either
  // before a built-in one no post is filed under.
  const wants = (g: PlannedGrouping, fresh: boolean) =>
    source.posts.some((p) => already.has(p.key) !== fresh && sourceTerms(p, g.source).length);
  const rank = (g: PlannedGrouping) => (wants(g, true) ? 0 : wants(g, false) ? 1 : 2);
  const making = new Set<TaxonomyId>();
  let room = MAX_TAXONOMIES - Object.keys(taxonomies).length;
  for (const g of withPosts ? [...groupings].sort((a, b) => rank(a) - rank(b)) : []) {
    const wanted = rank(g) < 2;
    // One of the site's own taxonomies' groupings only when a post is filed under it.
    if (g.own && !wanted) continue;
    if (Object.hasOwn(taxonomies, g.id)) {
      // A grouping made by hand of the ID a taxonomy's key makes, which it fills from now on.
      if (g.own && taxonomies[g.id].wordpressTaxonomy !== g.own.key) {
        taxonomies[g.id].wordpressTaxonomy = g.own.key;
        claimedTaxonomies.push(g.id);
        taxChanged = true;
      }
      continue;
    }
    if (!wanted && existing) continue;
    if (room <= 0) {
      if (wanted)
        skipped.push(
          `The posts’ ${g.noun}: the ${name} collection has as many groupings as it can, so it has no room for ${g.own ? g.own.label : TAXONOMIES[g.id as keyof typeof TAXONOMIES]}.`
        );
      continue;
    }
    making.add(g.id);
    room--;
  }
  // Made in their own order, whichever had room first.
  for (const g of groupings) {
    if (!making.has(g.id)) continue;
    taxonomies[g.id] = g.own
      ? { label: g.own.label, terms: {}, wordpressTaxonomy: g.own.key }
      : { label: TAXONOMIES[g.id as keyof typeof TAXONOMIES], terms: {} };
    if (existing) addedTaxonomies.push(g.id);
    taxChanged = true;
  }
  // A grouping a post is filed under that has no room leaves its terms out; one of the site's own taxonomies no post is
  // filed under is filled only where an earlier import filled it from that taxonomy (never one made by hand).
  const filing = groupings.filter(
    (g) => Object.hasOwn(taxonomies, g.id) && (!g.own || rank(g) < 2 || taxonomies[g.id].wordpressTaxonomy === g.own.key)
  );
  folders = archiveFolders({ taxonomies });
  const newTerms: Record<TaxonomyId, string[]> = {};
  const newTermIds: Record<TaxonomyId, string[]> = {};
  // Terms by their name, any case: one lookup each, however many the posts bring.
  const byLabel = new Map<TaxonomyId, Map<string, string>>();
  /** New terms past the most a grouping takes: counted for the reason the import stops, never added. */
  const over: Record<TaxonomyId, Set<string>> = {};
  /** A category's parents filed only through its children (#6285) with no room: left off, never stopping the import. */
  const parentsOver: Record<TaxonomyId, Set<string>> = {};
  for (const g of groupings) {
    newTerms[g.id] = [];
    newTermIds[g.id] = [];
    over[g.id] = new Set();
    parentsOver[g.id] = new Set();
    byLabel.set(g.id, new Map(Object.entries(taxonomies[g.id]?.terms ?? {}).map(([id, v]) => [termNameKey(v.label), id])));
  }
  const termLabel = importedTermLabel;
  /** A source term's slug as the import tells it from another's: decoded, in any case, never folded further (`café`). */
  const slugKey = (slug: string) => slug.toLowerCase();
  // The names two or more of a grouping's terms share at the source, each a term of its own there by its slug (two
  // child categories called Field notes under different parents, #6282): never one term here, whatever their name.
  // The source says so of a term another of the site has the name of, though no post here is filed under that one.
  const sharedNames = new Map<TaxonomyId, Set<string>>();
  for (const g of groupings) {
    const slugsOf = new Map<string, Set<string>>();
    const shared = new Set<string>();
    for (const p of source.posts)
      for (const t of sourceTerms(p, g.source)) {
        if (!t.slug) continue;
        const key = termNameKey(termLabel(t.label));
        slugsOf.set(key, (slugsOf.get(key) ?? new Set()).add(slugKey(t.slug)));
        if (t.namesake) shared.add(key);
      }
    for (const [key, slugs] of slugsOf) if (slugs.size > 1) shared.add(key);
    sharedNames.set(g.id, shared);
  }
  /** Whether `term` is one of the terms that share their name at the source, which its slug alone tells apart. */
  const sharesName = (tax: TaxonomyId, term: Pick<SourceTerm, 'label' | 'slug' | 'namesake'>) =>
    !!term.slug && (!!term.namesake || !!sharedNames.get(tax)?.has(termNameKey(termLabel(term.label))));
  // Each term here by the WordPress slug an import made it of (CollectionTerm.wordpressSlug, #6282), and the slug of
  // each: a source term of that slug is that term, whatever either is called now, and no other is.
  const termOf = (slug: string) => (source.siteKey ? `${source.siteKey} ${slug}` : slug);
  const stampKey = (stamp: string) => stamp.slice(0, stamp.indexOf(' ') + 1) + slugKey(stamp.slice(stamp.indexOf(' ') + 1));
  const ownSite = (owner?: string) => owner?.startsWith(stampKey(termOf(''))) ?? false;
  const bySourceSlug = new Map<TaxonomyId, Map<string, string>>();
  const ownerSlug = new Map<TaxonomyId, Map<string, string>>();
  for (const g of groupings) {
    const here = Object.entries(taxonomies[g.id]?.terms ?? {}).flatMap(([id, term]) =>
      term.wordpressSlug ? [[stampKey(term.wordpressSlug), id] as const] : []
    );
    bySourceSlug.set(g.id, new Map(here));
    ownerSlug.set(g.id, new Map(here.map(([slug, id]) => [id, slug])));
  }
  /**
   * Term `id` of grouping `tax` is source term `slug`'s: for the rest of the import, and, when `keep` (one of a shared
   * name, which its slug alone tells apart), for every later import too.
   */
  const claim = (tax: TaxonomyId, id: string, slug: string, keep: boolean) => {
    bySourceSlug.get(tax)!.set(stampKey(termOf(slug)), id);
    ownerSlug.get(tax)!.set(id, stampKey(termOf(slug)));
    const term = taxonomies[tax].terms[id];
    if (keep && term.wordpressSlug !== termOf(slug)) {
      taxonomies[tax].terms[id] = { ...term, wordpressSlug: termOf(slug) };
      taxChanged = true;
    }
    return id;
  };
  /** The key a term past the most a grouping takes is counted by: its slug when its name is shared. */
  const overKey = (slug: string) => `\u0000${slugKey(slug)}`;
  const termId = (tax: TaxonomyId, term: SourceTerm, make = true): string | null => {
    const t = taxonomies[tax];
    if (!t) return null;
    const index = byLabel.get(tax)!;
    const slug = term.slug ? stampKey(termOf(term.slug)) : '';
    if (slug && bySourceSlug.get(tax)!.has(slug)) return bySourceSlug.get(tax)!.get(slug)!;
    let label = termLabel(term.label);
    let shared = sharesName(tax, term);
    let found: string | undefined;
    if (!shared) {
      // A term of its name, unless another WordPress term is that one.
      const match = index.get(termNameKey(label));
      if (match && !(slug && ownSite(ownerSlug.get(tax)!.get(match)))) found = match;
      // A category's parent filed through its children (#6285) is left out rather than told apart from that one.
      else if (match && term.inherited && !newTermIds[tax].includes(match)) return null;
      // One whose name another's term has here is told apart from it as one of a shared name is.
      else shared = !!match;
    } else {
      // The term an earlier import made of its slug before another of the site had its name: still called by it alone.
      const was = lower(term.slug!);
      const before = Object.hasOwn(t.terms, was) ? t.terms[was] : undefined;
      if (before && !before.wordpressSlug && !ownerSlug.get(tax)!.has(was) && termNameKey(before.label) === termNameKey(label))
        return claim(tax, was, term.slug!, true);
    }
    if (shared) {
      const names = namesakeLabels(term.label, term.parent, term.slug!);
      label = names.find((n) => !index.has(termNameKey(n))) ?? names[names.length - 1];
      for (let n = 10; index.has(termNameKey(label)); n++) label = namesakeLabel(term.label, namesakeNumbered(term.slug!, n));
    }
    // A device's name ("aux"), which no ID can be, is numbered, as a name the collection has already is.
    // A name in another script keeps its words (#5733): "京都" is filed under 京都, never a numbered "term".
    const native = addressSlug(label);
    const named = [
      term.slug && isTermId(lower(term.slug)) ? lower(term.slug) : '',
      /[^\x00-\x7f]/.test(native) ? native : '',
      slugify(label).slice(0, 50)
    ];
    const stem =
      named.find((x) => x && isTermId(x)) ||
      [term.slug ? lower(term.slug) : '', slugify(label).slice(0, 50)].find((x) => x && isDeviceName(x)) ||
      'term';
    // A category's parent filed through its children (#6285) joins only a term of its own here: made now, or of its slug.
    const ownId = (id: string) => newTermIds[tax].includes(id) || id === stem || id.replace(/-\d+$/, '') === stem.slice(0, 50);
    if (found && term.inherited && !ownId(found)) return null;
    if (found) return slug ? claim(tax, found, term.slug!, false) : found;
    if (!make) return null;
    if (index.size >= MAX_TERMS) {
      (term.inherited ? parentsOver : over)[tax].add(shared && term.slug ? overKey(term.slug) : termNameKey(label));
      return null;
    }
    let id = stem;
    for (let n = 2; Object.hasOwn(t.terms, id) || !isTermId(id); n++)
      id = /^[\x00-\x7f]*$/.test(stem) ? `${stem.slice(0, 50)}-${n}` : numberedSlug(stem, n);
    t.terms[id] = { label };
    index.set(termNameKey(label), id);
    if (slug) claim(tax, id, term.slug!, true);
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
  const found = textSection ? pageGalleryProps(state) : null;
  /** Where a picture's link went, as the review names it: an imported page or post by its title. */
  const linkName = (l: LinkValue): string => {
    if (l.type === 'page' && l.target.startsWith(PAGE_LINK_PREFIX))
      return pagesIn.find((p) => p.key === l.target.slice(PAGE_LINK_PREFIX.length))?.title ?? l.target;
    if (l.type === 'entry' && l.target.startsWith(POST_LINK_PREFIX))
      return source.posts.find((p) => p.key === l.target.slice(POST_LINK_PREFIX.length))?.title ?? l.target;
    if (l.type === 'page') return state.pages[l.target]?.route ?? l.target;
    if (l.type === 'entry') return findEntry(state, l.target)?.entry.title ?? l.target;
    return l.type === 'document' ? (media.get(l.target)?.ref ?? l.target) : l.target;
  };
  const gallerySection = found ? { ...found, linkName } : null;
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
        widgetPlacer(state, p, media, [], picturesIn, collectionId),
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
        widgetPlacer(state, p, media, [], picturesIn, collectionId),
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
    // A random page ID can start with wp too. Only an imported ID has the full source hash.
    !/^pg_wp[0-9a-f]{24}$/.test(homePage.id) &&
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
  // An empty Home left as it is would be what visitors meet first, with the old front page at an address of its own.
  const homeEmpty = homePage?.title === 'Home' && !homePage.rootIds.length && !Object.values(homePage.seo).some(Boolean);
  const frontChoice = opts.frontPage === 'default' ? (homeEmpty ? 'home' : undefined) : opts.frontPage;
  const intoHome = frontChoice ? front : undefined;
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
    !records &&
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
        widgetPlacer(state, p, media, [], picturesIn, collectionId),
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
        taken.set(lower(from), {
          kind: 'redirect',
          route: from,
          pageId: id,
          label: `the old address of “${clipAtWord(p.title, 200).text}”`
        });
      }
    }
  /** Whether `r` is held by an address an export delivered for page `id`, which that page takes back. */
  const ownAddress = (r: string, id: string | undefined) => {
    const held = taken.get(lower(r));
    return !!id && held?.kind === 'redirect' && held.pageId === id;
  };

  // Every post's address first, so an old address is never one a later post takes. A post that keeps an address
  // others had too (#6223) is given its slug just before theirs, so which takes a slug they share never depends on the
  // order.
  const planned = new Map<string, string>();
  const slugOf = (p: SourcePost): { slug: string; wanted: string | undefined } => {
    const e = already.get(p.key);
    if (e) return { slug: e.slug, wanted: undefined };
    const wanted = addressSlug(p.slug) || addressSlug(p.title) || 'post';
    // A device's name ("con") is numbered past, as an address already held is.
    const stem = validateSegment(wanted) && !isDeviceName(wanted) ? 'post' : wanted;
    let slug = stem;
    const at = routeOf(p.key);
    const free = (s: string) => {
      const r = lower(`${at}${s}/`);
      return !isDeviceName(s) && !taken.has(r) && !planned.has(r);
    };
    for (let n = 2; !free(slug); n++) slug = numberedSlug(stem, n);
    planned.set(lower(`${at}${slug}/`), p.key);
    return { slug, wanted: slug !== stem ? stem : undefined };
  };
  const slugByKey = new Map<string, { slug: string; wanted: string | undefined }>();
  const postByKey = new Map(source.posts.map((p) => [p.key, p]));
  for (const p of source.posts) {
    // Its keeper just before it when they want one slug, the rest in the export's order as ever.
    const keeper = p.addressKeptBy ? postByKey.get(p.addressKeptBy) : undefined;
    const stem = (x: SourcePost) => lower(addressSlug(x.slug) || addressSlug(x.title));
    if (keeper && stem(keeper) === stem(p) && !slugByKey.has(keeper.key)) slugByKey.set(keeper.key, slugOf(keeper));
    if (!slugByKey.has(p.key)) slugByKey.set(p.key, slugOf(p));
  }
  const slugs = source.posts.map((p) => slugByKey.get(p.key)!);
  // The pages (#1847): each made at its own old address while that is free, so the address keeps working with nothing
  // to send on, else at one of its own beside it, numbered as a post's slug is.
  const pageRoutes = new Map<string, string>();
  const pageRoute = new Map<string, string>();
  // The collection's own address and its archive folders, while the import makes it or files posts in it.
  const forCollection = (r: string) =>
    withPosts && !target && (lower(r) === lower(route) || (archived && underArchiveFolder(route, r, folders)) || editionArchives(r));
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
  let frontOwnRoute: string | undefined;
  for (const p of sourcePages) {
    // Home's, when nobody chose that (#6261), is placed here too, to say where it would come in as a page of its own.
    const unchosen = p === intoHome && opts.frontPage === 'default';
    if (pageRoute.has(p.key) && !unchosen) continue;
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
    if (unchosen) {
      frontOwnRoute = r;
      continue;
    }
    pageRoutes.set(lower(r), p.key);
    pageRoute.set(p.key, r);
  }
  // The website pages whose introduction shows their own heading (#5977): not where Home keeps its sections above the
  // text, the design has no introduction or the page already here has none left.
  const introMax = pageIntroMax(state);
  const lifted = new Set(
    sourcePages.flatMap((p) => {
      if (!p.heading || !introMax) return [];
      const shown = pagesHere.has(p.key) ? showsHeading(state, pageIds.get(p.key)!) : !(p === intoHome && homeKept);
      return shown ? [p.key] : [];
    })
  );
  /** The imported pages a text links to, by key, as it was read. */
  const pageLinksOf = (body: RichText) =>
    body
      .flatMap((b) => spanRuns(b).flat())
      .flatMap((s) =>
        s.link?.type === 'page' && s.link.target.startsWith(PAGE_LINK_PREFIX) ? [s.link.target.slice(PAGE_LINK_PREFIX.length)] : []
      );
  // Each page's text, so a post or page linking to one that arrives as a draft can say so. One already here has its
  // text too, put over its own when it is updated (#2276), unless it could not be read.
  const pageTexts = sourcePages.map((whole) => {
    // A website page's own heading is its introduction's (#5977): it leaves the text where the page shows one.
    // One longer than it holds is shown shortened there, and whole as words of the text.
    const long = !!whole.heading && whole.heading.text.length > introMax;
    const p = !lifted.has(whole.key) ? whole : long ? headingAsWords(whole) : withoutHeading(whole);
    if (pagesHere.has(p.key) && p.unread) {
      if (opts.consume) (p as { body: RichText }).body = [];
      return {
        sections: [],
        gaps: [],
        cut: false,
        textCut: false,
        sectionsCut: false,
        widgets: [],
        pictureLinks: [],
        notes: [],
        linked: [],
        linkedPosts: new Set<string>(),
        linkedEntries: new Set<string>(),
        twice: new Set<string>()
      };
    }
    const notes: string[] = [];
    const own = p === whole || long ? [] : whole.heading!.at.map((at) => whole.body[at]);
    if (own.some((b) => 'spans' in b && b.spans.some((x) => x.link)))
      notes.push('Its heading lost its link: the page’s introduction holds words alone.');
    // Its Page Builder sections' links too (#2154), whichever way each widget comes in.
    const read = [...p.body, ...widgetLinkBlocks(p)];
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
      widgetPlacer(state, p, media, here ? [] : missing, picturesIn, collectionId, here ? state.pages[pageIds.get(p.key)!] : undefined),
      headingMax,
      asText
    );
    const text = here ? { ...planned, sections: planned.sections.filter((x) => !isGallerySection(x)) } : planned;
    // The links its pictures keep are the page's too (#5976).
    const pictured = linkBlock(planned.pictureLinks);
    const linked = [...pageLinksOf(read), ...pageLinksOf(pictured)];
    const { linkedPosts, linkedEntries } = entryLinksOf([...read, ...pictured]);
    const twice = sharedHeadingIds([...p.body, ...(p.widgets ?? []).flatMap((w) => w.fallback)]);
    if (opts.consume) {
      (p as { body: RichText }).body = [];
      delete p.widgets;
    }
    return { ...text, notes, linked, linkedPosts, linkedEntries, twice };
  });
  // The sections of the pages the import brings that a link can go to (#5967), by the page's ID. A link to one of
  // their sections was read before those were known: it keeps the section where its page has it, and otherwise opens
  // the page at the top, which is named.
  // Home or a starter's page whose sections the import takes the place of is as a new page is, its IDs free for the import's.
  const cleared = new Set([...(intoHome && homeReplaced ? [intoHome.key] : []), ...replacing.keys()]);
  const sectionsOf = plannedSections(state, sourcePages, pageTexts, pageIds, pagesHere, cleared, headingMax !== null);
  for (const [i, t] of pageTexts.entries()) {
    const notes = linkNotes();
    const own = pageIds.get(sourcePages[i].key);
    // A link to a section of its own page goes there on the page, as the old site's `#booking` did (#6265).
    const settle = (link: LinkValue): LinkValue => {
      const settled = settledSection(link, sectionsOf.get(link.target), notes);
      if (settled === link || settled.type !== 'page' || settled.target !== own || !settled.anchor) return settled;
      return { type: 'anchor', target: settled.anchor, ...(settled.newTab ? { newTab: true } : {}) };
    };
    t.sections = t.sections.map((section) => settledLinks(section, settle));
    t.widgets = t.widgets.map((w) => ({ ...w, props: mapPropValues(w.props, { link: settle }) as Record<string, unknown> }));
    t.notes.push(...notes.list());
  }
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
  // Pages already here of the same title, which a note names by address too, so each says which it is about (#6213).
  const titlesHere = new Map<string, number>();
  for (const key of pagesHere) {
    const i = sourcePageAt.get(key);
    if (i === undefined) continue;
    const t = clipAtWord(sourcePages[i].title, 200).text;
    titlesHere.set(t, (titlesHere.get(t) ?? 0) + 1);
  }
  /** The notes about a page already here that keeping it as it is changes (#6213, PostImportPlan.draftLinkNotes). */
  const draftLinkNotes: NonNullable<PostImportPlan['draftLinkNotes']> = {};
  /** What a published text says of the imported pages it links to that arrive as drafts, skipping or updating those here. */
  const draftPageNotes = (linked: Iterable<string>) =>
    [...new Set(linked)].flatMap((key) => {
      const i = sourcePageAt.get(key);
      if (i === undefined) return [];
      const clipped = clipAtWord(sourcePages[i].title, 200).text;
      const named =
        pagesHere.has(key) && (titlesHere.get(clipped) ?? 0) > 1
          ? `“${clipped}” at ${state.pages[pageIds.get(key)!].route}`
          : `“${clipped}”`;
      const now = pageDraft(key);
      const updated = pageUpdatedDraft(key);
      const isDraft = `It links to the page ${named}, which is a draft: publish that page, or change the link, before the website is exported.`;
      const said = (kind: 'updates' | 'unless', note: string) => {
        if (pagesHere.has(key)) (draftLinkNotes[pageIds.get(key)!] ??= { isDraft })[kind] = note;
        return [note];
      };
      if (now && !updated)
        return said(
          'unless',
          `It links to the page ${named}, which is a draft unless the pages already here are updated: publish that page, or change the link, before the website is exported.`
        );
      if (now)
        return [
          `It links to the page ${named}, which ${pagesHere.has(key) ? 'is a draft' : 'arrives as a draft'}: publish that page, or change the link, before the website is exported.`
        ];
      if (updated)
        return said(
          'updates',
          `It links to the page ${named}, which updating the pages already here makes a draft: publish that page, or change the link, before the website is exported.`
        );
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
        return at && (old === p.oldPath || !aliasProblem(source, at)) ? [lower(at)] : [];
      })
    );
    for (const at of claims) oldClaims.set(at, (oldClaims.get(at) ?? 0) + 1);
  }

  const byKey = new Map(source.posts.map((p) => [p.key, p]));
  const noSection = sectionCheck(state, sectionsOf);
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
  const siteKeys = new Set(source.ownTaxonomyKeys ?? []);
  const overNew: Record<TaxonomyId, number> = Object.fromEntries(groupings.map((g) => [g.id, 0]));
  // The terms each post is filed under itself take room first, the new posts' before the updated ones', so a category's
  // parents filed through its children (#6285) only ever take what is left, and never stop an import or an update.
  for (const i of order) {
    for (const g of filing) for (const t of sourceTerms(source.posts[i], g.source)) if (!t.inherited) termId(g.id, t);
    if (!already.has(source.posts[i].key)) for (const g of groupings) overNew[g.id] = over[g.id].size;
  }
  for (const i of order) {
    const p = source.posts[i];
    const e = already.get(p.key);
    const notes: string[] = [];
    const terms: PlannedPost['terms'] = {};
    for (const g of filing) {
      const read = sourceTerms(p, g.source);
      // A category's parents filed through its children (#6285), after its own, take a term only where the post has room.
      const list = read.flatMap((t, k) => (t.inherited && k >= MAX_ASSIGNED ? [] : [termId(g.id, t)])).filter((x): x is string => !!x);
      // An update none of whose terms of one of the site's own taxonomies has room (#6153) leaves the post's as they are.
      if (e && g.own && read.length && !list.length) {
        if (e.terms?.[g.id]?.length) terms[g.id] = [...e.terms[g.id]];
        continue;
      }
      const unique = [...new Set(list)];
      if (unique.length > MAX_ASSIGNED) notes.push(`Only its first ${MAX_ASSIGNED} ${g.noun} were kept.`);
      if (unique.length) terms[g.id] = unique.slice(0, MAX_ASSIGNED);
      // An update gives the post exactly the source's terms of each grouping it fills, none where it has none.
      else if (e && taxonomies[g.id]) terms[g.id] = [];
    }
    // And none of a grouping an earlier import filled from one of the site's taxonomies that none of these posts is filed
    // under now (#6153). One filled from a taxonomy the site doesn't have keeps what the author gave it.
    if (e)
      for (const [id, t] of Object.entries(taxonomies))
        if (t.wordpressTaxonomy && siteKeys.has(t.wordpressTaxonomy) && !Object.hasOwn(terms, id) && e.terms?.[id]?.length) terms[id] = [];
    termsOf[i] = { terms, notes };
  }
  // The posts and pages already here, by their entry and page, as the import knows them.
  const keyOfEntry = new Map([...already].map(([key, e]) => [e.id, key]));
  const keyOfPage = new Map(sourcePages.flatMap((p) => (pagesHere.has(p.key) ? [[pageIds.get(p.key)!, p.key] as const] : [])));
  /** The notes about a post already here that keeping it as it is changes (#6316, PostImportPlan.draftPostLinkNotes). */
  const draftPostLinkNotes: NonNullable<PostImportPlan['draftPostLinkNotes']> = {};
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
      const named = clipAtWord(target.title, 200).text;
      const isDraft = `It links to “${named}”, which is a draft: publish that post, or change the link, before the website is exported.`;
      // Of a post already here, said by its entry too, so keeping it as it is settles the note (#6316).
      const said = (kind: 'updates' | 'unless', note: string) => {
        (draftPostLinkNotes[already.get(key)!.id] ??= { isDraft })[kind] = note;
        out.push(note);
      };
      if (updatePublishes.has(key))
        said(
          'unless',
          `It links to “${named}”, which is a draft unless the posts already here are updated: publish that post, or change the link, before the website is exported.`
        );
      else if (arrivesDraft.get(key))
        out.push(
          already.has(key)
            ? isDraft
            : `It links to “${named}”, which arrives as a draft: publish that post, or change the link, before the website is exported.`
        );
      else if (updateDrafts.has(key))
        said(
          'updates',
          `It links to “${named}”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.`
        );
    }
    for (const id of entries) {
      if (keyOfEntry.has(id)) continue;
      const e = findEntry(state, id)?.entry;
      if (e?.draft)
        out.push(
          `It links to “${clipAtWord(e.title, 200).text}”, which is a draft: publish that post, or change the link, before the website is exported.`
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
          new Set(opts.customFields ?? []),
          new Set(opts.linkFields ?? [])
        )
      : [];
  const chosenFields = fieldOffers.filter((o) => o.chosen);
  // A ticked field an earlier import made of another kind than this export says (#6144): kept as it is, or changed to the
  // export's kind when the author chose that and everything the collection has in it can be.
  const fieldChanges: FieldChange[] = [];
  for (const o of chosenFields) {
    if (!o.conflict || !existing) continue;
    const asked = !!(opts.convertFields && Object.hasOwn(opts.convertFields, o.key) ? opts.convertFields[o.key] : []).some(
      (c) => c.own === o.conflict!.own && c.kind === o.conflict!.kind
    );
    const { conversion, change } = fieldConversion(state, existing, o, asked);
    o.conflict.conversion = conversion;
    if (!change) continue;
    fieldChanges.push(change);
    o.type = o.conflict.kind;
  }
  // A choice field an earlier import made for the key takes ACF's labels as this export has them, and the choices it
  // lacks (#6205): every value it had stays, so no entry's choice moves. Content mode keeps the fields as they are.
  /** What saving refuses a change for, as the project has it: worked out once, and only when a choice is added. */
  const savingProblems = (s: ProjectState) => validateState(s, { sectionLinks: false }).filter(blocksSaving);
  let savingBefore: Diagnostic[] | undefined;
  for (const o of chosenFields) {
    const field = ownFields[o.name];
    // A list's one cell is the choice (#6204), its options the cell's.
    const cellOf = (f: CollectionFieldSchema | undefined): EnumProp | undefined => {
      const c = f?.type === 'list' ? (f.fields[LIST_CELL] as CollectionFieldSchema | undefined) : f;
      return c?.type === 'enum' ? c : undefined;
    };
    const own = cellOf(field);
    if (!o.existing || !o.choices || !own || !field || field.description !== sourceNote(o.key)) continue;
    const withOptions = (options: EnumProp['options']): CollectionFieldSchema =>
      (field.type === 'list'
        ? { ...field, fields: { ...field.fields, [LIST_CELL]: { ...own, options } } }
        : { ...own, options }) as CollectionFieldSchema;
    if (contentModeOn(state) || fieldChanges.some((c) => c.name === o.name)) continue;
    // Tried as the import makes it: a placed section's choice that this field fills may not offer a new one, which saving
    // would refuse (and a value that isn't one of the field's is left out, as the post says). Then the labels alone,
    // which no entry's value or what reads it depends on, so they need no check of the whole project.
    const fits = (options: EnumProp['options'] | undefined, checked: boolean) => {
      if (!options || JSON.stringify(options) === JSON.stringify(own.options)) return false;
      try {
        const fields = { ...ownFields, [o.name]: withOptions(options) };
        const op = { type: 'collection.update', collectionId: existing!.settings.id, fields } as unknown as EditOperation;
        const after = applyOperations(state, [op]).state;
        return !checked || !introducedDiagnostics((savingBefore ??= savingProblems(state)), savingProblems(after)).length;
      } catch {
        return false;
      }
    };
    const relabelled = mergedOptions(own.options, o, false);
    const added = mergedOptions(own.options, o);
    const adds = !!added && added.length > own.options.length;
    const options = adds && fits(added, true) ? added : fits(relabelled, false) ? relabelled : undefined;
    if (options) {
      fieldChanges.push({ name: o.name, schema: withOptions(options), values: {}, relabel: true });
      o.relabel = true;
    }
  }
  const changed = new Map(fieldChanges.map((c) => [c.name, c.schema]));
  const unnoted = contentModeOn(state)
    ? []
    : chosenFields.filter((o) => o.existing && !changed.has(o.name) && !ownFields[o.name]?.description).map((o) => o.key);
  // Each value is checked as the field it goes in keeps it: the collection's own field, with its limits, or the new one.
  const fieldSchemas = new Map(
    chosenFields.map((o) => [
      o.name,
      (changed.get(o.name) ?? (o.existing ? ownFields[o.name] : customFieldSchema(o))) as CollectionFieldSchema
    ])
  );
  /**
   * Value `f` of a post's custom field `o` (or one row of a list's: #6204), as `schema` keeps it, or undefined with a
   * note of why it was left out.
   */
  const fieldOf = (o: CustomFieldOffer, f: SourceFieldValue, schema: CollectionFieldSchema, notes: string[]): unknown => {
    let v = customFieldValue(o, f);
    // A link to a post or page of the import goes to its entry or page (#6136); one to a page it doesn't bring keeps
    // the old site's address, which the review lists with the others kept. A post's ID (#6146) has no address to keep.
    const ids = !!o.ids?.chosen;
    const linked =
      o.type === 'link' && (ids ? f.ref : f.link) && v && typeof v === 'object' ? relinkField(v, entryIds, pageIds) : undefined;
    if (linked === null) v = ids ? undefined : { type: 'url', target: f.value };
    else if (linked) {
      v = linked;
      for (const n of f.linkNotes ?? []) notes.push(n.replace(/^The link /, `Its ${o.label} link `));
    }
    // An entry or page the import makes is not in the project yet: it is checked when the import is.
    const made =
      linked &&
      ((linked.type === 'entry' && !findEntry(state, linked.target)) ||
        (linked.type === 'page' && !Object.hasOwn(state.pages, linked.target)));
    let kept: unknown;
    try {
      kept = v === undefined ? undefined : made ? v : fieldValue(state, schema, v, o.label);
    } catch {
      kept = undefined;
    }
    const said = `Its ${o.label} (“${clipAtWord(f.value, 60).text}”) was left out`;
    // A post's ID that names nothing the import brings (#6146): what it names on the old site, when the export has that.
    if (v === undefined && ids)
      notes.push(
        f.refType
          ? `${said}: it names ${f.refType === 'page' ? 'a page' : f.refType === 'post' ? 'a post' : `an item of the type “${f.refType}”`} this import doesn’t bring.`
          : `${said}: no post or page this import brings has that ID.`
      );
    else if (v === undefined) notes.push(`${said}: it is not ${FIELD_KINDS[o.type]}.`);
    // Text the field would keep otherwise (run onto one line, say) is never changed on the way in.
    else if (kept === undefined || (typeof v === 'string' && kept !== v))
      notes.push(`${said}: the ${name} collection’s ${o.label} field doesn’t take it as it is.`);
    else return kept;
    return undefined;
  };
  /** What each post's notes say of its ticked fields' values (#6146), by the post's place and the field's key. */
  const fieldNotes = new Map<number, Record<string, string[]>>();
  const posts: PlannedPost[] = source.posts.map((p, i) => {
    const notes = [...p.notes];
    // A published post linking to one that arrives as a draft: the website can't be exported until one of them changes.
    // A draft already here that updating publishes is told of its links too, for when it is; so is a page already here
    // linked to by its ID.
    if (!arrivesDraft.get(p.key) || updatePublishes.has(p.key)) {
      // Its link fields' posts and pages (#6136) as well as its text's.
      const fieldLinks =
        already.has(p.key) && p.unread
          ? []
          : chosenFields.flatMap((o) => {
              const f = o.type === 'link' ? p.customFields?.[o.key] : undefined;
              // Each row of a list (#6204), or a field's one value: the post a post's ID names, read so (#6146).
              const all = f ? (o.list ? [f, ...(f.more ?? [])] : [f]) : [];
              return all.flatMap((r) => {
                const l = o.ids?.chosen ? r.ref : r.link;
                return l ? [l] : [];
              });
            });
      const keyed = (type: LinkValue['type'], prefix: string) =>
        fieldLinks.flatMap((l) => (l.type === type && l.target.startsWith(prefix) ? [l.target.slice(prefix.length)] : []));
      const linkedEntries = new Set([
        ...texts[i].linkedEntries,
        ...fieldLinks.flatMap((l) => (l.type === 'entry' && !l.target.startsWith(POST_LINK_PREFIX) ? [l.target] : []))
      ]);
      const projectPages = new Set([
        ...texts[i].projectPages,
        ...fieldLinks.flatMap((l) => (l.type === 'page' && Object.hasOwn(state.pages, l.target) ? [l.target] : []))
      ]);
      notes.push(...draftPostNotes(new Set([...texts[i].linked, ...keyed('entry', POST_LINK_PREFIX)]), linkedEntries));
      notes.push(
        ...draftPageNotes([
          ...new Set([
            ...texts[i].linkedPages,
            ...keyed('page', PAGE_LINK_PREFIX),
            ...[...projectPages].flatMap((id) => (keyOfPage.has(id) ? [keyOfPage.get(id)!] : []))
          ])
        ])
      );
      for (const id of projectPages) {
        if (keyOfPage.has(id)) continue;
        const pg = state.pages[id];
        if (pg.draft && id !== state.site.homePageId)
          notes.push(
            `It links to the page “${clipAtWord(pg.title, 200).text}”, which is a draft: publish that page, or change the link, before the website is exported.`
          );
      }
    }
    const { slug, wanted } = slugs[i];
    const entryRoute = `${routeOf(p.key)}${slug}/`;
    const was = already.get(p.key);
    // A post the import can't record where it came from is never known again (#5559): importing the file again adds it.
    if (!was && source.kind === 'wordpress' && !importedFrom(source, p).imported)
      notes.push(
        `Importing the same file again will add this post again, because ${p.postId ? 'the file doesn’t say which website it is from' : 'the file gives it no ID'}.`
      );
    const title = clipAtWord(p.title || 'Untitled post', 200);
    if (title.cut) notes.push('Its title was shortened to 200 characters.');
    const excerpt = p.excerpt ? clipAtWord(p.excerpt, 320) : undefined;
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
    if (Object.values(p.customTerms ?? {}).some((list) => list.some((t) => t.label.trim().length > 80)))
      notes.push('A term’s name was shortened to 80 characters.');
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
        const alt = p.featuredAlt ? clipAtWord(p.featuredAlt.replace(/\s+/g, ' ').trim(), TEXT_LIMITS.imageAlt) : undefined;
        if (alt?.cut) notes.push(`Its featured picture’s description was shortened to ${TEXT_LIMITS.imageAlt} characters.`);
        if (alt?.text) featuredAlt = alt.text;
      } else {
        missing.push({ ...missingRow(p, p.featured, m), featured: true });
        notes.push(featuredLeftNote(m?.ref ?? p.featured, m?.problem ?? 'it was not found'));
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
      if (!f) {
        // A post already here that the export gives no value of a ticked field, every value taken away or left empty
        // (#6307): updating takes the entry's away too, as the review shows before it does. A value the export holds
        // that the field can't take, or one no field could be read from (heldFields), leaves the entry's as it is.
        const here = was && Object.hasOwn(was.values ?? {}, o.name) ? was.values[o.name] : undefined;
        if (was && o.existing && heldValue(here) && !p.heldFields?.includes(o.key)) values[o.name] = null;
        continue;
      }
      const schema = fieldSchemas.get(o.name)!;
      // What it says of the field's values, which a sample of the fields shows beside them (#6146).
      const at = notes.length;
      const said = () => {
        if (notes.length > at) fieldNotes.set(i, { ...fieldNotes.get(i), [o.key]: notes.slice(at) });
      };
      if (o.list && schema.type === 'list') {
        // A list (#6204): each value a row, in the post's order, as many as the field holds.
        const all = [f, ...(f.more ?? [])];
        const most = Math.min(schema.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS);
        const fewest = schema.min ?? 0;
        const cell = Object.values(schema.fields)[0] as CollectionFieldSchema;
        const rows: ListItem[] = [];
        for (const r of all.slice(0, most)) {
          const kept = fieldOf(o, r, cell, notes);
          if (kept !== undefined) rows.push({ id: `r${rows.length + 1}`, [LIST_CELL]: kept });
        }
        if (rows.length && rows.length < fewest)
          notes.push(
            `Its ${o.label} was left out: it has ${rows.length === 1 ? 'one value' : `${rows.length} values`}, and the ${name} collection’s ${o.label} field holds at least ${fewest}.`
          );
        else if (rows.length) {
          values[o.name] = rows;
          if (all.length > most)
            notes.push(`Its ${o.label} has ${all.length} values: the first ${most} came in, as many as the field holds.`);
        }
        said();
        continue;
      }
      // A field of one value takes the first of a key the post keeps more than once (#6204), as the review warned.
      if (f.more?.length)
        notes.push(
          `Its ${o.label} has ${f.more.length + 1} values: only the first (“${clipAtWord(f.value, 60).text}”) came in, since the ${name} collection’s ${o.label} field holds one.`
        );
      const kept = fieldOf(o, f, schema, notes);
      if (kept !== undefined) values[o.name] = kept;
      said();
    }
    let redirectFrom: string | undefined;
    let lostAddress: string | undefined;
    let lostReason: string | undefined;
    // A post already here keeps its own address and old addresses.
    const from = !was && p.oldPath ? onWebsite(mount, p.oldPath) : undefined;
    if (from === null) {
      lostAddress = p.oldPath;
      lostReason = outside(mount);
      notes.push(`Its old address (${p.oldPath}) can’t keep working, because ${outside(mount)}.`);
    } else if (from && lower(from) !== lower(entryRoute)) {
      // A draft keeps its old address as a published post does: the website sends visitors there once it is published.
      const why =
        from === '/' || oldEntryAddressProblem(from)
          ? `${oldEntryAddressProblem(from) ?? 'it is the Home page'}`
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
                    : (archived && underArchiveFolder(route, from, folders)) || archiveRouteOwner(state, from) || editionArchives(from)
                      ? 'it is kept for a collection’s archive pages'
                      : '';
      if (why === '') {
        redirectFrom = from;
        redirects.set(lower(from), p.key);
      } else if (why) {
        lostAddress = p.oldPath;
        lostReason = why;
        notes.push(lostNote(p.oldPath!, why));
      }
    }
    // Where the source had it on the website, which visitors know it by: its very address, or one kept working for it.
    // Kept with the entry, so a move before the first export keeps it working even once the entry has had it (#3093).
    // Not one from a site in a folder whose redirect keeps the whole address itself (SiteRedirect.oldUrl): any it has,
    // and its very address while no Public URL says which folder that is in.
    const keepsItself = home && (redirectFrom || !state.site.baseUrl);
    let sourceAddress = from && !keepsItself && (lower(from) === lower(entryRoute) || redirectFrom) ? from : undefined;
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
              : (aliasProblem(source, at) ??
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
                          : (archived && underArchiveFolder(route, at, folders)) || archiveRouteOwner(state, at) || editionArchives(at)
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
      ...(placeOf.has(p.key) ? { collectionId: placeOf.get(p.key)!.id } : {}),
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
      ...(p.comments ? { comments: p.comments } : {}),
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
      ...(lostAddress ? { lostAddress, ...(lostReason ? { lostReason } : {}) } : {}),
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
      ...(p.migration ? { migration: p.migration } : {}),
      notes
    };
  });
  // A sample of what the ticked fields bring (#6146): a few posts, each value as it comes in, the post or page a link
  // goes to named, and what became of those left out.
  const fieldSample = chosenFields.length
    ? customFieldSample(
        state,
        source.posts,
        posts,
        chosenFields,
        fieldNotes,
        new Map((source.pages ?? []).flatMap((pg) => (pageIds.has(pg.key) ? [[pageIds.get(pg.key)!, pg.title]] : []))),
        name
      )
    : [];
  const updateProblems: string[] = [];
  for (const { id: tax, noun } of groupings)
    if (parentsOver[tax].size)
      skipped.push(
        `The posts’ ${noun}: a grouping can have at most ${MAX_TERMS} terms, so ${parentsOver[tax].size} parent ${parentsOver[tax].size === 1 ? 'category' : 'categories'} the posts are in only through their children ${parentsOver[tax].size === 1 ? 'is' : 'are'} left off them, and ${parentsOver[tax].size === 1 ? 'its old address isn’t' : 'their old addresses aren’t'} kept.`
      );
  for (const { id: tax, noun, own } of groupings) {
    if (!over[tax].size) continue;
    const n = Object.keys(taxonomies[tax]?.terms ?? {}).length + over[tax].size;
    const count = newTerms[tax].length + over[tax].size;
    // A site's own taxonomy past the most a grouping takes (#6153), as a suburb of every one of hundreds can be, never
    // stops the import: the terms with room are kept, and the rest left off the posts, as a grouping with no room is.
    if (own) {
      skipped.push(
        overNew[tax]
          ? `The posts’ ${noun}: a grouping can have at most ${MAX_TERMS} terms, so ${over[tax].size} of the ${count} new ones the posts bring are left off them, and their old addresses aren’t kept.`
          : `The posts’ ${noun}: a grouping can have at most ${MAX_TERMS} terms, so ${over[tax].size} new ones that updating the posts already here would bring are left out.`
      );
      continue;
    }
    (overNew[tax] ? problems : updateProblems).push(
      `The posts bring ${count} new ${tax}, which would give the collection ${n}: it can have at most ${MAX_TERMS}.`
    );
  }
  // A source that knows its site's settings can bring those alone (#3705).
  const empty = !source.posts.length && !sourcePages.length && !settingsAlone;
  // The post types it has are there to choose from in the review (#2132): a choice, when that is all that stops it (#6143).
  const typesToChoose = empty && !!source.postTypes?.some((t) => t.count && !t.chosen);
  const chooseTypes = typesToChoose && !problems.length;
  if (empty)
    problems.push(
      typesToChoose
        ? `Choose the post types to import from ${source.label}.`
        : [`${source.label} has no posts${source.pages ? ' or pages' : ''} to import.`, absentOnly(source)].filter(Boolean).join(' ')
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
        source.kind,
        lifted.has(p.key) && p.heading!.text.length <= introMax
      );
    const notes = [...p.notes];
    const title = clipAtWord(p.title || 'Untitled page', PAGE_TITLE_MAX);
    if (title.cut) notes.push(`Its title was shortened to ${PAGE_TITLE_MAX} characters.`);
    const given = withBrowserTitle(p, title, state.site.name, p === intoHome);
    const seo = given ? plannedSeo(given, notes) : undefined;
    // The introduction shows a heading longer than a page's title whole (#5977).
    const heading = title.cut && lifted.has(p.key) && p.heading!.text.length <= introMax ? p.heading!.text : undefined;
    const introduced = pageIntro(state, heading ?? title.text);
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
    let lostReason: string | undefined;
    const at = oldAt(p);
    // WordPress's static front page, kept at the website's own address: Home answers there, as it did on the old site.
    const frontPage = at === '/' && !!p.frontPage;
    const starter = replacing.get(p.key);
    const into = p === intoHome ? homePage : starter;
    const language = plannedLanguage(state, p.language, into, p === intoHome && homeKept > 0, notes, siteAfter);
    if (starter)
      notes.push(
        `It takes the place of the starter’s page “${clipAtWord(starter.title, 200).text}” at ${starter.route}, whose sections it replaces. Every link to that page leads here.`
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
      lostReason = outside(mount);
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
      // An old address is kept as visitors have it, accents and capitals included, and may be deeper than a page's can
      // be: redirectSourceProblem says what one can't hold.
      const why =
        at === '/'
          ? 'it is the Home page'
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
        lostReason = why;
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
      ...(language ? { language } : {}),
      ...(p.comments ? { comments: p.comments } : {}),
      ...(p.oldPath ? { oldPath: p.oldPath } : {}),
      ...(redirectFrom ? { redirectFrom } : {}),
      ...(lostAddress ? { lostAddress, ...(lostReason ? { lostReason } : {}) } : {}),
      ...(liveAddress ? { liveAddress: true as const } : {}),
      ...(frontPage ? { frontPage: true as const } : {}),
      ...(p === intoHome
        ? {
            intoHome: {
              importedFrom: wordpressId(p)!,
              ...(homeReplaced ? { removes: homeReplaced } : {}),
              ...(!homeKept && !heroFirst ? introduced : {})
            }
          }
        : {}),
      ...(starter
        ? {
            replaces: {
              importedFrom: wordpressId(p)!,
              title: starter.title,
              rootIds: [...starter.rootIds],
              ...(heroFirst ? {} : introduced)
            }
          }
        : {}),
      draft,
      ...(draftReason ? { draftReason } : {}),
      sections,
      ...(widgets.length ? { widgets } : {}),
      ...(heroFirst ? { heroFirst: true as const } : {}),
      ...(heading && !heroFirst ? introduced : {}),
      ...(socialImage ? { socialImage } : {}),
      ...(seo && Object.keys(seo).length ? { seo } : {}),
      ...(p.migration ? { migration: p.migration } : {}),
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
    // A post's as a new post's old address is, a page's as a new page's.
    const unfit = owner.post ? oldEntryAddressProblem(at) : null;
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
                    : (withPosts && archived && underArchiveFolder(route, at, folders)) ||
                        archiveRouteOwner(state, at) ||
                        editionArchives(at)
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
      target.lostReason = why;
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
            : (aliasProblem(source, at) ??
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
                        : (archived && underArchiveFolder(route, at, folders)) || archiveRouteOwner(state, at) || editionArchives(at)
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
  // The archive addresses set aside that the import saves (planOperations), counted against its budget.
  let parked = 0;
  // Those of the site's own taxonomies' terms (#6153), by their key, for what a post giving one up is told.
  const ownArchives = new Set<string>();
  const archiveKept = (from: string) =>
    `it is the old address of ${ownArchives.has(lower(from)) ? 'a term’s' : 'a category’s or tag’s'} archive the import keeps`;
  const archiveUnknown: NonNullable<PostImportPlan['archiveUnknown']> = [];
  const visibilityUnknown: NonNullable<PostImportPlan['visibilityUnknown']> = [];
  const archiveGuessed: NonNullable<PostImportPlan['archiveGuessed']> = [];
  const archiveFolderChoices: PostImportArchiveFolder[] = [];
  const archiveAsides: NonNullable<PostImportPlan['archiveAsides']> = [];
  const archiveSources: PostImportPlan['archiveSources'] = {};
  let archivePageSizes: PostImportPlan['archivePageSizes'];
  const archiveSeries: NonNullable<PostImportPlan['archiveSeries']> = {};
  const archiveLife: PostImportPlan['archiveLife'] = {};
  const archiveLostSources: PostImportPlan['archiveLostSources'] = {};
  const archiveTermsLive: PostImportPlan['archiveTermsLive'] = { skip: [], update: [] };
  let feedRedirect: PostImportPlan['feedRedirect'];
  let feedKept: string | undefined;
  const archiveSeen: ArchiveSeen[] = [];
  // The link a menu's address of an old author's archive becomes (#4339), or of a term's in a folder the author confirmed
  // (#6198), once the authors and terms are known.
  let menuArchiveLink: ((url: string) => LinkValue | null) | undefined;
  // The old site's own installation: a Markdown folder names none, so it has no archive addresses to keep.
  // The groupings whose terms get pages of their own here though nothing says the old site made them public (#6209),
  // whatever the old site's addresses were: the review counts the terms the posts it brings are filed under.
  if (archived && (!existing || hasTermArchives(existing.settings)) && route !== '/')
    for (const g of filing)
      if (g.own?.unsure) visibilityUnknown.push({ taxonomy: g.id, label: taxonomies[g.id].label, reason: g.own.unsure });
  if (home !== null) {
    const termsOn = archived && (!existing || hasTermArchives(existing.settings)) && route !== '/';
    // Each term the posts are filed under (past the most one post keeps, a term is not), by its WordPress ID spelled
    // as its old address spells it (#5965), with the posts that bring it: a category's and tag's, and a term's of one of
    // the site's own taxonomies (#6153).
    // A category under another has its parents' slugs in its archive's address too (`path`, `/essen/kuchen/`), as a term
    // of a taxonomy whose addresses name its parents does.
    const bySlug: Record<TaxonomyId, Map<string, { id: string; keys: string[]; path?: string }>> = Object.fromEntries(
      filing.map((g) => [g.id, new Map()])
    );
    // The folders of the old site's archives, as its settings made them (#4103): none for plain addresses. An export
    // names none: the old site's own links to its archives in the posts and pages show them (#6294), and else they are
    // WordPress's own, a guess, whose addresses are kept but never counted as the old site's (`guessed`).
    const exported = source.wordpressFolders === undefined;
    // The folder the author says each of the site's own taxonomies served its archives from (#6198), where the source
    // doesn't: by its grouping, checked below.
    const asked = new Map<TaxonomyId, string>();
    for (const g of filing)
      if (g.own && !g.own.dates && !g.own.folder && Object.hasOwn(opts.archiveFolders ?? {}, g.own.key))
        asked.set(g.id, oldArchiveFolder(opts.archiveFolders![g.own.key]));
    // Every post's and page's links, those already here too, which updating them may bring.
    const folderProblems = new Map<TaxonomyId, string>();
    const linkedBy = () =>
      exported && source.site
        ? linkedFolders(
            source,
            linksToOldSite(posts, pages, source.site, postAddresses, mount),
            home,
            mount,
            // A link to a term where the author says its archive was shows no category's or tag's folder (#6198).
            filing.flatMap((g) => {
              const folder = folderProblems.has(g.id) ? '' : asked.get(g.id);
              return folder
                ? [{ folder, slugs: new Set(source.posts.flatMap((p) => sourceTerms(p, g.source).map((t) => lower(t.slug ?? '')))) }]
                : [];
            })
          )
        : {};
    let linked = linkedBy();
    const foldersBy = (): WordPressFolders | null =>
      source.wordpressFolders === undefined
        ? { ...WORDPRESS_FOLDERS, ...(linked.category ? { category: linked.category } : {}), ...(linked.tag ? { tag: linked.tag } : {}) }
        : source.wordpressFolders;
    let oldFolders = foldersBy();
    const guessed = (tax: TaxonomyId | null): boolean =>
      exported && ((tax === 'categories' && !linked.category) || (tax === 'tags' && !linked.tag));
    // The folders the site's own taxonomies' archives were in, where the source says (#6153): never guessed.
    const ownFolders: OwnFolder[] = oldFolders
      ? filing.flatMap((g) =>
          g.own?.folder || (g.own?.dates && g.own.folder !== undefined)
            ? [{ taxonomy: g.id, folder: g.own.folder, nested: !!g.own.hierarchical, ...(g.own.dates ? { dates: true as const } : {}) }]
            : []
        )
      : [];
    // And those the author confirmed (#6198), after them, whatever addresses the site has now: each under its parents too
    // where its terms have any, as nothing says whether the addresses named them.
    const parented = (g: PlannedGrouping) => Object.keys(g.own?.paths ?? {}).length > 0;
    // Again after any is refused: its links show the categories' and tags' folders as any do, which another may be in.
    for (let again = true; again;) {
      const refused = folderProblems.size;
      for (const g of filing) {
        const folder = asked.get(g.id);
        if (folder === undefined || folderProblems.has(g.id)) continue;
        const problem = folder ? folderHolder(g, folder) : archiveFolderProblem(folder);
        if (problem) folderProblems.set(g.id, /[.]$/.test(problem) ? problem : `${problem[0].toUpperCase()}${problem.slice(1)}.`);
      }
      again = folderProblems.size > refused;
      if (again) {
        linked = linkedBy();
        oldFolders = foldersBy();
      }
    }
    const items = new Set([...sourcePages, ...source.posts].flatMap((p) => (p.oldPath ? [lower(p.oldPath)] : [])));
    const confirmed = filing.flatMap((g): OwnFolder[] =>
      asked.has(g.id) && !folderProblems.has(g.id)
        ? [{ taxonomy: g.id, folder: asked.get(g.id)!, nested: parented(g), said: { paths: g.own!.paths ?? {}, items } }]
        : []
    );
    /**
     * Why the old site can't have served grouping `g`'s archives from `folder`, or null: something else had that address,
     * on the old site or here, or it is another archive's folder.
     */
    function folderHolder(g: PlannedGrouping, folder: string): string | null {
      const old = `${home}/${folder}/`;
      const at = keptAddress(mount, old);
      const child = `${at ?? old}x/`;
      const problem = redirectSourceProblem(child);
      if (problem) return problem;
      const k = lower(old);
      // Another archive's folder, or one inside it whose archives' addresses name a term's parents.
      // So is the folder of one archive's later pages (`author/sam/page`).
      const paged = lower(`${home}/${folder.replace(/\/[^/]+\/page$/i, '')}/`);
      const within = (other: string, nested: boolean) => {
        const o = lower(`${home}/${other}/`);
        return k === o || paged === o || (nested && k.startsWith(o)) || (parented(g) && o.startsWith(k));
      };
      for (const what of ['category', 'tag', 'author'] as const) {
        const other = oldFolders?.[what];
        // One only guessed for an export is another archive's while the import keeps any there.
        const tax = what === 'category' ? 'categories' : what === 'tag' ? 'tags' : null;
        // A tag's or author's archive is straight inside its folder.
        const held = !!other && (within(other, what === 'category') || within(`${other}/${folder.split('/').at(-1)}`, false));
        if (!held || (tax && guessed(tax) && !source.posts.some((p) => p[tax].length))) continue;
        return `it is the folder of the old site’s ${what} archives`;
      }
      const known = ownFolders.find((f) =>
        f.dates ? folder === f.folder || !!dateArchiveAt(folder, f.folder) : within(f.folder, f.nested)
      );
      if (known) return `it is the folder of the old site’s ${taxonomies[known.taxonomy].label} archives`;
      // Two confirmed at one folder, or one inside the other's, are both refused: which is right can't be told.
      const twin = filing.find((o) => {
        const folder = o.id === g.id ? undefined : asked.get(o.id);
        return !!folder && within(folder, parented(o));
      });
      if (twin) return `${taxonomies[twin.id].label} can’t have been there too, so give each its own folder`;
      // A post or page the old site had at the folder's own address, or straight inside it, where a term's archive would be.
      for (const [items, what] of [
        [sourcePages, 'page'],
        [source.posts, 'post'],
        [source.postsPage ? [{ title: 'Posts page', ...source.postsPage }] : [], 'page']
      ] as const)
        for (const p of items) {
          const own = p.oldPath ? lower(p.oldPath).replace(/\/?$/, '/') : '';
          const title = `the ${what} “${clipAtWord(p.title || 'Untitled', 80).text}”`;
          if (own === k) return `it is the old address of ${title}`;
          if (own.startsWith(k) && !own.slice(k.length, -1).includes('/')) return `the old site had ${title} in it`;
        }
      if (at === null) return null;
      // What has the address here: a page, a post, a collection, or the old address of one. A redirect made by hand has no
      // archive in it.
      const here = lower(at);
      if (withPosts && archived && here === lower(route)) return `it is the address of the ${name} collection`;
      const holder = taken.get(here);
      if (holder && !(holder.kind === 'redirect' && !holder.pageId && !holder.entryId && !('archiveOf' in holder))) return heldBy(holder);
      if (pageRoutes.has(here) || pageRedirects.has(here)) return 'it is the address of an imported page';
      if (planned.has(here) || redirects.has(here)) return 'it is the address of an imported post';
      const alias = aliases.get(here);
      if (alias) return `it is the old address of an imported ${alias.post ? 'post' : 'page'}`;
      // The archives here, but for this grouping's own in the collection, which may be where they were.
      if (
        archived &&
        underArchiveFolder(
          route,
          child,
          folders.filter((f) => f !== groupingFolder(g.id))
        )
      )
        return `it is the address of the ${name} collection’s archive pages`;
      const archive = archiveRouteOwner(state, child, collectionId);
      return archive ? heldBy(archive) : null;
    }
    ownFolders.push(...confirmed);
    source.posts.forEach((sp, i) => {
      for (const g of filing) {
        const tax = g.id;
        const paths =
          g.source === 'categories'
            ? (source.categoryPaths ?? {})
            : g.own?.hierarchical || confirmed.some((f) => f.taxonomy === tax)
              ? (g.own?.paths ?? {})
              : {};
        for (const t of sourceTerms(sp, g.source)) {
          // A WordPress ID that reads as two parts of an address once decoded ("a%2Fb") is no one address.
          const id = t.slug && !t.slug.includes('/') ? termId(tax, t, false) : null;
          if (!id || !posts[i].terms[tax]?.includes(id)) continue;
          const slug = `/${t.slug}/`;
          const nested = Object.hasOwn(paths, t.slug!) ? `/${paths[t.slug!]}/` : '';
          const found = bySlug[tax].get(slug) ?? { id, keys: [], ...(nested && nested !== slug ? { path: nested } : {}) };
          // Two terms whose IDs read as one address: the first has it.
          if (found.id !== id) continue;
          if (!found.keys.includes(sp.key)) found.keys.push(sp.key);
          bySlug[tax].set(slug, found);
        }
      }
    });
    // Whether a term's archive is there once the import is in, skipping the posts already here or updating them: a
    // published post is filed under it.
    const updated = new Set(posts.flatMap((p) => (p.existing && !p.existing.unread ? [p.entryId] : [])));
    const filed = existing ? publishedEntries(state, existing) : [];
    const listed = (p: PlannedPost, tax: TaxonomyId, id: string) => !p.draft && !!p.terms[tax]?.includes(id);
    // What has it there, kept for each one asked about, so any choice of the posts already here to update can say (#5708).
    const lifeOf = (key: string, fresh: boolean, filedBy: EntryDoc[], updating: PlannedPost[]): ArchiveLife =>
      (archiveLife[key] ??= {
        ...(fresh ? { fresh: true as const } : {}),
        ...(filedBy.length ? { filed: filedBy.map((e) => e.id) } : {}),
        ...(updating.length ? { updating: updating.map((p) => p.entryId) } : {})
      });
    const termLife = (tax: TaxonomyId, id: string) =>
      lifeOf(
        `${tax}\n${id}`,
        posts.some((p) => !p.existing && listed(p, tax, id)),
        filed.filter((e) => hasTerm(e, tax, id)),
        posts.filter((p) => p.existing && !p.existing.unread && listed(p, tax, id))
      );
    const liveSkipping = (tax: TaxonomyId, id: string) => archiveLive(termLife(tax, id), () => false);
    const liveUpdating = (tax: TaxonomyId, id: string) => archiveLive(termLife(tax, id), (e) => updated.has(e));
    // Whether the collection has an index page for an author's archive address to go to.
    const indexed = existing ? Object.hasOwn(collectionIndexRoutes(state), collectionId) : withPosts && archived && route !== '/';
    // Whether it has its authors' archives (#4333), where an author's old archive address goes once they have a profile.
    // One made for a custom type has none, as a collection of records starts (#6142).
    const authorsOn = archived && !made && (!existing || hasAuthorArchives(existing.settings)) && route !== '/';
    // The profiles of the site's directory each post is credited to once the import is in: a post already here whose
    // byline updating keeps, its own.
    const creditedTo = (p: PlannedPost): string[] =>
      p.existing?.keepCredits
        ? entryAuthorIds(existing?.entries[p.entryId])
        : (p.credits ?? []).filter(isProfileCredit).map((c) => c.authorId);
    // Whether an author's archive is there once the import is in, as for a term's: a published post credits them.
    const authorLife = (id: string) =>
      lifeOf(
        `@author\n${id}`,
        posts.some((p) => !p.existing && !p.draft && creditedTo(p).includes(id)),
        filed.filter((e) => entryAuthorIds(e).includes(id)),
        posts.filter((p) => p.existing && !p.existing.unread && !p.draft && creditedTo(p).includes(id))
      );
    const authorLiveSkipping = (id: string) => archiveLive(authorLife(id), () => false);
    const authorLiveUpdating = (id: string) => archiveLive(authorLife(id), (e) => updated.has(e));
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
    const sourceByKey = new Map(source.posts.map((sp) => [sp.key, sp]));
    const crediting = (keys: string[], authorId: string) =>
      keys.filter((key) => plannedByKey.has(key) && creditedTo(plannedByKey.get(key)!).includes(authorId));
    // Each author the posts are by, by the slug their archive's address spells, with the posts that bring them and the
    // profile they are credited to (#4339), whose archive their old address goes to.
    const byAuthor = new Map<string, { id: string; keys: string[]; authorId?: string }>();
    source.posts.forEach((sp, i) => {
      if (!sp.authorSlug || sp.authorSlug.includes('/') || !posts[i]) return;
      const slug = normalizeOldAddress(`/${sp.authorSlug}/`);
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
    // Where a redirect ends, through any other old addresses it leads on through, as the website follows them: each only
    // at the very address it is kept at.
    // One whose address a page, an entry or an archive has now is overruled: the website serves that there instead.
    let overruled: Set<string> | undefined;
    const isOverruled = (r: SiteRedirect) =>
      (overruled ??= new Set(resolveRedirects(state, 'website').overruled.map((o) => o.from))).has(r.from);
    const endOf = (r: SiteRedirect): SiteRedirect => {
      let end = r;
      for (let hops = 0; hops < 20 && typeof end.to === 'string'; hops++) {
        const next = kept.get(redirectTargetKey(end.to));
        if (next?.from !== splitRedirectTarget(end.to).path || isOverruled(next)) break;
        end = next;
      }
      return end;
    };
    // Each old address once, by where it sends visitors (null: it can't be kept, or needs nothing).
    const sent = new Map<string, string | null>();
    // How the old site spelled the first of each, so another spelling of it (#6120) is named rather than passed over,
    // and the other spellings named already, each once however many posts or links bring it.
    const spelled = new Map<string, { from: string; address: string }>();
    const twinsNamed = new Map<string, ArchiveSeen>();
    // `address` is the old site's, as it spelled it from its host's root.
    // `tax` is null for an author's archive, which goes to their profile's archive (`authorId`, #4339) while the
    // collection has authors' archives, waiting for a published post as a term's does; else to the collection's index,
    // which needs no published post, as it is there whatever it lists.
    const keep = (address: string, tax: TaxonomyId | null, term: { id: string; keys: string[]; authorId?: string }): string | null => {
      const author = !tax && authorsOn && term.authorId && profileSlug.has(term.authorId) ? term.authorId : undefined;
      // An address in a folder guessed for an export (#6294): kept, but not known to be the old site's.
      const unverified = guessed(tax);
      const from = keptAddress(mount, address);
      // Once by the website's address; one outside the folder (matched as it is spelled) by its own spelling.
      const asked = from === null ? `\0${address}` : lower(from);
      // Another spelling of an address already decided on (its capitals, or its accents written apart, #6120): the
      // website keeps one of them, and the migration record names this one as left out, saying why.
      const twin =
        from !== null && sent.has(asked) && spelled.get(asked)?.from !== from && !twinsNamed.has(from) ? spelled.get(asked) : undefined;
      // One named already that another term brings too (a category and a tag at one address): its posts bring it as well.
      const named = from !== null ? twinsNamed.get(from) : undefined;
      if (named) {
        for (const key of term.keys) if (!named.keys.includes(key)) named.keys.push(key);
        // Brought by more than an author's archive, it is no longer left out with that author's profile alone.
        if (named.authorId !== undefined && named.authorId !== author) delete named.authorId;
      }
      if (sent.has(asked) && twin === undefined) return sent.get(asked)!;
      if (twin === undefined) {
        sent.set(asked, null);
        if (from !== null) spelled.set(asked, { from, address });
      }
      // A term whose posts are all in a language's collection is that one's (#6313).
      const edition = tax ? archivedIn(term.keys) : author ? archivedIn(crediting(term.keys, author), true) : undefined;
      const to = author
        ? authorArchiveRoute(edition?.route ?? route, profileSlug.get(author)!, 1)
        : tax
          ? archiveRoute(edition?.route ?? route, { taxonomy: tax, id: term.id }, 1)
          : route;
      // What the migration record says of it (#5770): a term's, an author's, or the old posts page's (no term at all).
      const see = (status: ArchiveSeen['status'], reason?: string, waiting?: Pick<ArchiveSeen, 'pending' | 'updatePending'>) =>
        archiveSeen.push({
          address,
          route: from,
          kind: tax ? (tax === 'categories' ? 'category' : tax === 'tags' ? 'tag' : 'term') : term.id === '' ? 'page' : 'author',
          status,
          to,
          ...(tax ? { taxonomy: tax, termId: term.id } : {}),
          ...(author ? { authorId: author } : {}),
          ...(reason ? { reason } : {}),
          keys: term.keys,
          ...(edition ? { archiveOf: edition.id } : {}),
          ...(unverified ? { unverified: true as const } : {}),
          ...waiting
        });
      // A site's own taxonomies can bring thousands of terms (#6153): their archives count against the import's budget,
      // after the posts' addresses and the categories' and tags' archives, those set aside for a Public URL too.
      const own = !!tax && tax !== 'categories' && tax !== 'tags';
      const full = () => own && redirects.size + aliases.size + archiveRedirects.length + parked >= MAX_IMPORT_REDIRECTS;
      // Set aside for a Public URL to bring back: saved while none says where the website is, or outside where it is.
      const setAside = () => {
        if (full()) return;
        archiveAsides.push({ from: address, to, keys: term.keys, ...(edition ? { archiveOf: edition.id } : {}) });
        // As planOperations saves it: one the website's folder takes, spelled as it is kept, is saved only without a
        // Public URL.
        if (!state.site.baseUrl || from === null || !!redirectSourceProblem(from) || lower(normalizeOldAddress(from)) !== lower(from))
          parked++;
      };
      // The review names it as the old site spelled it. One past the import's budget is never set aside, to come back.
      const lose = (reason: string, aside = true) => {
        archiveRedirectsLost.push({ from: address, to, reason });
        if (aside && home && (tax ? termsOn : indexed)) setAside();
        archiveLostSources[address] = term.keys;
        see('unmapped', reason);
        return null;
      };
      if (twin !== undefined) {
        // One the site keeps already at this very spelling, leading to the archive, goes on working there; one leading
        // anywhere else (another page, a draft, nowhere) is left out as any other spelling is.
        const own = kept.get(lower(from!));
        const end = own?.from === from ? endOf(own) : undefined;
        const stays = typeof end?.to === 'string' && splitRedirectTarget(end.to).path === to;
        const reason = `some hosts read it and ${twin.address}, another of the old site’s addresses, as one address`;
        if (stays) see('existing');
        else {
          archiveRedirectsLost.push({ from: address, to, reason });
          see('unmapped', reason);
        }
        // Its own list of posts, which another term bringing it adds to (above), shared with the review's.
        const row = archiveSeen[archiveSeen.length - 1];
        row.keys = [...term.keys];
        archiveLostSources[address] = row.keys;
        twinsNamed.set(from!, row);
        return sent.get(asked)!;
      }
      if (from === null) return lose(outside(mount));
      const k = lower(from);
      // An imported post's own old address goes on to that post.
      if (redirects.has(k)) {
        see('unmapped', 'it is the old address of an imported post, which goes on to that post');
        return null;
      }
      if (pageRoutes.has(k) || pageRedirects.has(k)) return lose('it is the address of an imported page');
      // A guess at the address a post or page already here has is wrong: the old site had that there (#6294).
      if (unverified && aliases.has(k)) return null;
      const problem = redirectSourceProblem(from);
      if (problem) return lose(problem.replace(/\.$/, ''));
      // Every part of it is a folder of the website, which some systems can't make with a device's name.
      const device = from.slice(1, -1).split('/').find(isDeviceName);
      if (device) return lose(`“${device}” can’t be the name of a folder on every computer`);
      if (tax ? !termsOn : !indexed)
        return lose(
          tax === 'categories' || tax === 'tags'
            ? `the ${name} collection has no category and tag pages`
            : tax
              ? `the ${name} collection has no pages for its groupings’ terms`
              : `the ${name} collection has no index page`
        );
      // One kept already that leads there (by an earlier import, or by hand) needs nothing; one leading elsewhere stays so.
      const was = kept.get(k);
      if (was && was.from !== from) return lose(`some hosts read it and ${was.from}, which has a redirect already, as one address`);
      if (was) {
        const end = endOf(was);
        if (typeof end.to === 'string' && splitRedirectTarget(end.to).path === to) {
          see('existing');
          keepLaterPages();
          return null;
        }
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
      // So is one in a folder the author gave (#6198), whose parents nothing says its addresses named.
      if ((!tax || confirmed.some((f) => f.taxonomy === tax)) && aliases.has(k))
        return lose('it is the address of a post or page already here');
      if (lower(to) === k && to !== from) return lose(`some hosts read it and ${to}, where the archive is now, as one address`);
      if (to === from) {
        const skipping = tax ? liveSkipping(tax, term.id) : author ? authorLiveSkipping(author) : true;
        const updating = tax ? liveUpdating(tax, term.id) : author ? authorLiveUpdating(author) : true;
        if (home) setAside();
        see('matched', undefined, { ...(skipping ? {} : { pending: true }), ...(updating ? {} : { updatePending: true }) });
        return null;
      }
      // Another author's archive in the collection's own author folder (#4339): theirs, whatever a redirect there says.
      const shelf = authorsOn ? authorArchiveTail(route, lower(from)) : null;
      const owner = shelf?.page === 1 ? slugHolders.find((a) => a.id !== author && lower(a.slug) === shelf.slug) : undefined;
      if (owner) return lose(`it is the address of ${owner.name}’s archive`);
      // The collection's own index, which the import makes there or which is there already.
      if (tax && k === lower(route).replace(/\/?$/, '/')) return lose(`it is the address of the ${name} collection`);
      // An author's old archive address can stay in the collection's own author folder (#4333): an author's archive
      // there, once one is, takes the address from it.
      // In a collection's archive folders, only another of that collection's own archive's addresses, which an archive of
      // another collection (a language's, #6313) can't take.
      const shelved = [{ id: collectionId, route }, ...placed].find((c) => underArchiveFolder(c.route, from, folders));
      const reserved =
        !!shelved &&
        (shelved.id !== (edition?.id ?? collectionId) ||
          // Read at its key, as the engine reads it: an archive's address with its accents typed apart is the archive's.
          (archivePathTail(shelved.route, lower(from), folders) !== null && !(!tax && authorArchiveTail(shelved.route, lower(from)))));
      const holder = taken.get(k) ?? archiveRouteOwner(state, from, edition?.id ?? collectionId);
      if (!holder && reserved) return lose(`it is the address of the ${name} collection's archive pages`);
      if (holder) return lose(heldBy(holder));
      if (full()) return lose(tooMany, false);
      sent.set(asked, to);
      if (own) ownArchives.add(k);
      see('redirect');
      archiveRedirects.push({ from, to, ...waiting(), ...(edition ? { archiveOf: edition.id } : {}) });
      archiveSources[k] = sourceOf(term.keys);
      keepLaterPages(k);
      return to;

      /** Whether the archive it goes to waits for a published post, as the posts already here are skipped. */
      function waiting(): { pending?: true } {
        const live = tax ? liveSkipping(tax, term.id) : author ? authorLiveSkipping(author) : true;
        return live ? {} : { pending: true };
      }
      /** What brings it and what has its archive there (archiveSources), for the posts of `keys`. */
      function sourceOf(keys: string[]): PostImportPlan['archiveSources'][string] {
        return {
          keys: author ? crediting(keys, author) : keys,
          ...(tax ? { life: `${tax}\n${term.id}` } : author ? { life: `@author\n${author}` } : {}),
          ...((tax ? !liveUpdating(tax, term.id) : author ? !authorLiveUpdating(author) : false) ? { updatePending: true as const } : {}),
          ...(author ? { authorId: author } : {}),
          ...(unverified && (tax === 'categories' || tax === 'tags') ? { unverified: tax } : {})
        };
      }
      /**
       * The later pages of the old archive (`…/page/2/` on, #6286), now that its first page goes to `to`, or already
       * went there (`first` absent): each to the page here that lists the post it listed first, as both list the posts
       * newest first, while this archive has that page. WordPress's page size is its Reading setting (`postsPerPage`);
       * an export doesn't say it, so each goes to the page of its own number then, as many as this archive has. Each is
       * kept as the posts already here leave the archive's page count (archiveSeries, see selectPlan), and only with
       * its first page. None for a collection that lists its entries in another order or only some of them (its own
       * order, an archive sort or archive dates), whose pages list other posts; nor for an author's old archive going
       * to the collection's index. One whose address anything else has, or that the import's budget can't take, is
       * left out.
       */
      function keepLaterPages(first?: string): void {
        // Only an archive with later pages of the same posts here: a term's, an author's own, or the index.
        if (!tax && term.id !== '' && !author) return;
        const ordered = existing?.settings;
        if (ordered && (Array.isArray(ordered.entryOrder) || archiveSortOf(ordered) || archiveDatesOf(ordered))) return;
        const series = (p: PlannedPost) => (tax ? listed(p, tax, term.id) : author ? creditedTo(p).includes(author) : true);
        const seriesKey = tax ? `${tax}\n${term.id}` : author ? `@author\n${author}` : '@index';
        const size = archivePageSize(existing?.settings);
        // The posts the archive lists here once the import is in: those published already that stay as they are, each
        // new published post, and each post already here whose update is published in it.
        const counted = (archiveSeries[seriesKey] ??= (() => {
          const filedIds = filed
            .filter((e) => (tax ? hasTerm(e, tax, term.id) : author ? entryAuthorIds(e).includes(author) : true))
            .map((e) => e.id);
          // One the website keeps back until its scheduled time stays so, whatever the update says (#5504).
          const scheduled = (id: string) => !!existing && isScheduledEntry({ ...existing.entries[id], draft: false });
          const updating = posts
            .filter((p) => p.existing && !p.existing.unread && !p.draft && series(p) && !scheduled(p.entryId))
            .map((p) => p.entryId);
          return {
            size,
            fresh: posts.filter((p) => !p.existing && !p.draft && series(p)).length,
            ...(filedIds.length ? { filed: filedIds } : {}),
            ...(updating.length ? { updating } : {})
          };
        })());
        // As many pages as any choice of the posts already here can give it.
        const most = counted.fresh + new Set([...(counted.filed ?? []), ...(counted.updating ?? [])]).size;
        const pagesHere = Math.ceil(most / size);
        // The posts the old archive listed: those the old site had published (with a password or without).
        const keys = term.id === '' && !tax ? source.posts.map((sp) => sp.key) : term.keys;
        const oldSize = source.postsPerPage;
        const listedThere = keys.filter((key) => {
          const sp = sourceByKey.get(key);
          return !!sp && (!sp.draft || !!sp.wasLive);
        }).length;
        const pagesThere = oldSize === undefined ? pagesHere : oldSize === 0 ? 1 : Math.ceil(listedThere / oldSize);
        const pageTo = (n: number) =>
          author
            ? authorArchiveRoute(route, profileSlug.get(author)!, n)
            : archiveRoute(route, tax ? { taxonomy: tax, id: term.id } : undefined, n);
        const row = archiveSeen[archiveSeen.length - 1];
        for (let n = 2; n <= pagesThere; n++) {
          const at = oldSize === undefined ? n : Math.floor(((n - 1) * oldSize) / size) + 1;
          if (at > pagesHere) break;
          if (redirects.size + aliases.size + archiveRedirects.length + parked >= MAX_IMPORT_REDIRECTS) break;
          const later = `${from}page/${n}/`;
          const key = lower(later);
          const laterTo = pageTo(at);
          if (
            sent.has(key) ||
            kept.has(key) ||
            redirects.has(key) ||
            Object.hasOwn(postAddresses, key) ||
            pageRoutes.has(key) ||
            pageRedirects.has(key) ||
            aliases.has(key) ||
            planned.has(key) ||
            taken.has(key) ||
            lower(laterTo) === key ||
            redirectSourceProblem(later) ||
            (underArchiveFolder(route, later, folders) && archivePathTail(route, key, folders) !== null) ||
            archiveRouteOwner(state, later, collectionId)
          )
            continue;
          sent.set(key, laterTo);
          archiveRedirects.push({ from: later, to: laterTo, ...waiting(), ...(edition ? { archiveOf: edition.id } : {}) });
          archiveSources[key] = { ...sourceOf(keys), numbered: { series: seriesKey, page: at, ...(first ? { first } : {}) } };
          archiveSeen.push({ ...row, address: `${address}page/${n}/`, route: later, status: 'redirect', to: laterTo, keys });
          archivePageSizes ??= { ...(oldSize !== undefined ? { there: oldSize } : {}), here: size };
        }
      }
    };
    // The page that listed its latest posts first (#4102), which the collection's index is here, there either way: its
    // address is never a term's. Kept with any post or page the import brings, however the posts already here are
    // imported.
    const postsPageKeys = [...source.posts, ...sourcePages].map((sp) => sp.key);
    if (content && source.postsPage?.oldPath && postsPageKeys.length) keep(source.postsPage.oldPath, null, { id: '', keys: postsPageKeys });
    // Every category's and tag's own archive on the old site, under its installation, in the folder its settings put
    // it in: a category under another at its parents' address (`/thema/essen/kuchen/`), and at its own slug alone, which
    // WordPress sends on there.
    // A collection of records leaves the old site's categories, tags and authors to the blog's import (#6142): their
    // archives listed its posts.
    if (oldFolders) {
      for (const tax of records ? [] : (['categories', 'tags'] as const)) {
        const folder = tax === 'categories' ? oldFolders.category : oldFolders.tag;
        if (folder && bySlug[tax]) {
          for (const [slug, term] of bySlug[tax]) {
            if (term.path) keep(`${home}/${folder}${term.path}`, tax, term);
            keep(`${home}/${folder}${slug}`, tax, term);
          }
          if (guessed(tax) && bySlug[tax].size) archiveGuessed.push({ taxonomy: tax, folder: `${home}/${folder}/` });
        }
      }
    }
    // And each of the site's own taxonomies' terms', in the folder the site served them from (#6153), when it says or the
    // author does (#6198); otherwise the review says their old addresses aren't known, while the collection has its terms'
    // archives.
    for (const { taxonomy: tax, folder, dates } of ownFolders)
      for (const [slug, term] of bySlug[tax]) {
        // A date archive at its date's address alone (`/2026/03/01/`), in its folder when it has one (#6288).
        if (dates) {
          keep(`${home}${folder ? `/${folder}` : ''}${term.path ?? slug}`, tax, term);
          continue;
        }
        if (term.path) keep(`${home}/${folder}${term.path}`, tax, term);
        keep(`${home}/${folder}${slug}`, tax, term);
      }
    // And each author's, which goes to their archive here, or the collection's index.
    if (oldFolders?.author && !records) for (const [slug, author] of byAuthor) keep(`${home}/${oldFolders.author}${slug}`, null, author);
    // The site's own taxonomies whose terms' old addresses aren't known (#6153), whatever its addresses were: the
    // review says so, and why.
    for (const g of filing)
      if (g.own && !ownFolders.some((f) => f.taxonomy === g.id) && bySlug[g.id].size)
        archiveUnknown.push({
          taxonomy: g.id,
          label: taxonomies[g.id].label,
          reason: termsOn
            ? (g.own.unknown ?? 'the old site’s addresses don’t say where it served them')
            : `the ${name} collection has no pages for its groupings’ terms`
        });
    // Each of them the author may say the folder of (#6198), suggesting the taxonomy's key, which WordPress uses unless told
    // otherwise, and each they said it of.
    for (const g of filing) {
      const folder = asked.get(g.id);
      if (!g.own || g.own.dates || g.own.folder || !bySlug[g.id].size || (folder === undefined && !termsOn)) continue;
      const problem = folderProblems.get(g.id);
      archiveFolderChoices.push({
        taxonomy: g.own.key,
        label: taxonomies[g.id].label,
        root: `${home}/`,
        folder: folder ?? g.own.key,
        confirmed: folder !== undefined && !problem,
        ...(problem ? { problem } : {})
      });
    }
    // Then any other archive address the posts link to (a category under another: `/category/farming/soil/`).
    for (const row of oldSiteLinks) {
      const old = oldTermAddress(row.url, home, mount, oldFolders, ownFolders);
      const term = old && bySlug[old.taxonomy]?.get(`/${old.slug}/`);
      if (!old || !term || (records && (old.taxonomy === 'categories' || old.taxonomy === 'tags'))) continue;
      const to = keep(old.address, old.taxonomy, term);
      if (!to) continue;
      row.to = to;
      const from = keptAddress(mount, old.address);
      if (from && archiveRedirects.find((r) => lower(r.from) === lower(from))?.pending) row.pending = true;
      if (from && archiveSources[lower(from)]?.unverified) row.unverified = true;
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
      const from = keptAddress(mount, address);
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
      const at = indexed
        ? archiveAddress(url, source.site ?? '', home, source.categorySlugs ?? {}, read, source.categoryPaths ?? {})
        : null;
      // A query names its grouping, whatever folders the two share.
      const old = at ? oldTermAddress(at.url, home, mount, read, ownFolders, at.taxonomy) : null;
      // A term the import brings, or one an earlier import of the site brought: the one it sends this very address to.
      // A category under another by its own slug alone too, which an earlier import may have kept in its place.
      const short = old?.taxonomy === 'categories' ? `${home}/${read.category}/${old.slug}/` : null;
      const term = old
        ? (bySlug[old.taxonomy]?.get(`/${old.slug}/`) ??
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
        const target = archivedIn(term.keys)?.id ?? collectionId;
        to =
          skip || update ? { type: 'collection', target, term: { taxonomy: old.taxonomy, id: term.id } } : { type: 'collection', target };
      }
      local.set(url, to);
      return to;
    };
    menuArchiveLink = (url: string) => {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return null;
      }
      // A term's where the author says its archive was (#6198), which goes to it here.
      const old = origin === source.site && termsOn ? oldTermAddress(url, home, mount, null, confirmed) : null;
      const term = old && (bySlug[old.taxonomy].get(`/${old.slug}/`) ?? earlierTerm(old.address, old.taxonomy));
      if (term)
        return { type: 'collection', target: archivedIn(term.keys)?.id ?? collectionId, term: { taxonomy: old.taxonomy, id: term.id } };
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
    // A link field's address of an archive goes to it too (#6136), so the review leaves none listed that a field keeps.
    const toArchive = (v: unknown) =>
      v && typeof v === 'object' && (v as LinkValue).type === 'url' ? archiveLink((v as LinkValue).target) : null;
    for (const p of posts)
      for (const [name, v] of Object.entries(p.values ?? {})) {
        // Each row of a list of links (#6204) as a field's one link.
        if (Array.isArray(v))
          p.values![name] = v.map((r: ListItem) => {
            const to = r && typeof r === 'object' ? toArchive(r[LIST_CELL]) : null;
            return to ? { ...r, [LIST_CELL]: to } : r;
          });
        else {
          const to = toArchive(v);
          if (to) p.values![name] = to;
        }
      }
    for (const p of pages) p.sections = p.sections.map((section) => section.map((b) => mapRuns(b, (spans) => spans.map(relinkArchive))));
    // Those go to the website's own pages now, so the review no longer lists them among the old site's.
    // A Page Builder section's link stays at its address (#2154), as a gallery's picture's does: a section's links can't
    // go to an archive's term.
    const sectionUrls = new Set(
      pages
        .flatMap((p) => [...(p.widgets ?? []).flatMap((w) => propLinks(w.props)), ...pictureLinks(p.sections.flat())])
        .flatMap((l) => (l.type === 'url' ? [l.target] : []))
    );
    for (let i = oldSiteLinks.length - 1; i >= 0; i--)
      if (local.get(oldSiteLinks[i].url) && !sectionUrls.has(oldSiteLinks[i].url)) oldSiteLinks.splice(i, 1);
    archiveTermsLive.skip = [...live.skip];
    archiveTermsLive.update = [...live.update];
    // The old site's feed goes to the website's (#3660): readers and email services keep its address. Its comments' and
    // categories' feeds have nothing to go to, since the website has none.
    // A collection of records is in no feed (#6142): the blog's import keeps the feed's address.
    if (withPosts && !target && !records) {
      const address = `${home}/feed/`;
      const from = keptAddress(mount, address);
      const k = from === null ? '' : lower(from);
      const was = from === null ? undefined : kept.get(k);
      const end = was && endOf(was);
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
                  ? archiveKept(k)
                  : was
                    ? was.from === from && typeof end?.to === 'string' && redirectTargetKey(end.to) === RSS_HREF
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
      // The posts already here that hold it once updated (#5708), and the page (#6213): keeping each as it is frees it,
      // as skipping them does.
      const page = aliases.get(k)?.page;
      const holders = [
        ...new Set([
          ...(aliases.get(k)?.post?.existing ? [aliases.get(k)!.post!.entryId] : []),
          ...posts.filter((p) => !!p.existing && claims(p)).map((p) => p.entryId)
        ])
      ];
      if (lost) feedRedirect = { from: address, lost };
      else if (here)
        feedRedirect = {
          from: address,
          lost: 'it is the old address of a post or page already here, which updating it keeps',
          skipped: from!,
          heldBy: holders,
          ...(page ? { heldByPages: [page.pageId] } : {})
        };
      else if (!was) feedRedirect = { from: from! };
      else feedKept = from!;
    }
  }
  // An old category's or tag's address a post or page already here now has (its permalink changed to it) goes on to
  // the term's archive, which the posts bring whichever way the import goes: the post or page doesn't keep it.
  for (const r of archiveRedirects) {
    const owner = aliases.get(lower(r.from));
    const target = owner?.post ?? owner?.page;
    if (!target) continue;
    // One of a post's other old addresses (a numbered page of it, #6222): that one alone is let go of, never its own.
    const other = owner!.post?.addressRedirects?.find((a) => lower(a) === lower(r.from));
    if (other) {
      const post = owner!.post!;
      post.addressRedirects = post.addressRedirects!.filter((a) => a !== other);
      if (!post.addressRedirects.length) delete post.addressRedirects;
      post.lostAddresses = (post.lostAddresses ?? 0) + 1;
      post.notes.push(lostNote(`${mount}${other}`, 'it is the old address of a category’s or tag’s archive the import keeps'));
      delete postAddresses[lower(r.from)];
      continue;
    }
    delete target.redirectFrom;
    target.lostAddress = target.oldPath;
    target.lostReason = archiveKept(r.from);
    target.notes.push(`Its old address (${target.oldPath}) can’t keep working, because ${archiveKept(r.from)}.`);
    if (owner!.post) delete postAddresses[lower(r.from)];
  }
  // The old site's settings (#3705), and the pictures of those chosen.
  const settings = source.settings ? planSettings(state, source.settings, media, used, missing, opts.settings, opts.starting) : undefined;
  // The languages a translation plugin (Polylang) gives the pages and posts, and the links that make the pages of each of
  // its sets of versions translations of each other (#6173), once every page has its ID and language.
  // The language each collection a post goes to is in (#6313): a language's own, else as it is here.
  const sited = { site: { ...state.site, language: siteAfter }, pages: state.pages };
  const languageOfCollection = (id: string): string => {
    const edition = offeredEditions?.editions.find((e) => e.id === id);
    if (edition) return edition.language;
    if (id === collectionId) return offeredEditions?.language ?? collectionLanguage(sited, existing ? existing.settings : { route });
    return collectionLanguage(sited, Object.hasOwn(state.collections, id) ? state.collections[id].settings : undefined);
  };
  // The posts in a collection of their own language, which keep theirs.
  const inOwnLanguage = new Set(
    source.posts.flatMap((p) => {
      const at = placeOf.get(p.key);
      return at && p.language && writtenIn(p.language) === writtenIn(languageOfCollection(at.id)) ? [p.key] : [];
    })
  );
  const translations =
    source.kind === 'wordpress'
      ? planTranslations(
          state,
          { pages: sourcePages, posts: source.posts },
          { pages, posts },
          { site: siteAfter, collection: existing ? existing.settings : { route } },
          // Content mode never links pages: that changes how the site is arranged.
          opts.translations !== false && !contentModeOn(state),
          inOwnLanguage
        )
      : undefined;
  // Each language's collection, and the links that make each of the plugin's sets of posts translations of each other
  // once every post has its entry (#6313), checked against the language the collection imported into is in once the
  // pages are in too: one that a language section the import makes puts in another language can't have them.
  // A version already here that holds posts of an earlier import alone is among them, for the terms and fields updating
  // those posts brings.
  const held: PlannedEdition[] = [];
  for (const at of placeOf.values()) {
    if (offeredEditions?.editions.some((e) => e.id === at.id) || held.some((e) => e.id === at.id)) continue;
    const c = state.collections[at.id];
    held.push({
      id: at.id,
      name: c.settings.name,
      route: at.route,
      language: languageOfCollection(at.id),
      create: false,
      posts: 0,
      own: {
        taxonomies: structuredClone(c.settings.taxonomies ?? {}),
        fields: structuredClone(c.settings.fields ?? {}) as Record<string, unknown>
      }
    });
  }
  let editions: PlannedEditions | undefined;
  if (offeredEditions || held.length) {
    const linked = editionsChosen
      ? planEditionLinks(state, source.posts, posts, collectionId, languageOfCollection)
      : { links: [], sets: 0 };
    editions = {
      editions: [...(offeredEditions?.editions ?? []), ...held],
      chosen: editionsChosen,
      language: languageOfCollection(collectionId),
      taxonomies: structuredClone(taxonomies),
      ...linked
    };
  }
  if (offeredEditions?.editions.some((e) => placed.has(e)) && translations) {
    const after = translations.collection;
    const own = writtenIn(offeredEditions.language);
    const moved = (language: string) =>
      `Each language’s posts can’t have a collection of its own: ${name} would be in ${languageName(language)} once the pages are imported, the language of the section its address is under. Keep every post in ${name} instead.`;
    if (writtenIn(after.skip) !== own) problems.push(moved(after.skip));
    else if (writtenIn(after.update) !== own) updateProblems.push(moved(after.update));
  }
  // The menus' links, to the posts, pages and terms as the import makes them (#3706). A menu's link to a term never adds one.
  let earlier: Record<string, string> | undefined;
  // The language each post and page was in on the old site (#6312), which says which language a menu of them is in.
  const sourceLanguages = new Map(
    source.menus?.length
      ? [...source.posts, ...(source.pages ?? [])].flatMap((p) => (p.language ? [[p.key, p.language] as const] : []))
      : []
  );
  const menus = source.menus?.length
    ? planMenus(source.menus, {
        collectionId,
        entryIds,
        pageIds,
        termId: (from, label, slug, namesake) => {
          // The grouping that source's terms fill, when it has room (#6153).
          const tax = filing.find((g) => g.source === from)?.id;
          if (!tax) return undefined;
          // The term of its slug, made now or by an earlier import (#6282).
          const made = slug ? bySourceSlug.get(tax)!.get(stampKey(termOf(slug))) : undefined;
          if (made) return { taxonomy: tax, id: made };
          // One another term of the source has the name of is never guessed by its name, nor one another's term is.
          if (slug && sharesName(tax, { label, slug, ...(namesake ? { namesake: true as const } : {}) })) return undefined;
          const id = byLabel.get(tax)?.get(termNameKey(termLabel(label)));
          return id && !(slug && ownSite(ownerSlug.get(tax)!.get(id))) ? { taxonomy: tax, id } : undefined;
        },
        noRoom: (from, label, slug) => {
          const tax = filing.find((g) => g.source === from)?.id;
          const key = termNameKey(termLabel(label));
          return !!tax && ((!!slug && over[tax].has(overKey(slug))) || over[tax].has(key) || parentsOver[tax].has(key));
        },
        postTypes: new Set((source.postTypes ?? []).filter((t) => t.chosen).map((t) => t.type)),
        ...(source.siteKey ? { siteKey: source.siteKey } : {}),
        pages: readerPages(state),
        ...(menuArchiveLink ? { archiveLink: menuArchiveLink } : {}),
        store: (key) => storePages.get(key),
        languageOf: (key) => sourceLanguages.get(key),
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
            title: clipAtWord(front.title || 'Untitled page', PAGE_TITLE_MAX).text,
            into: !!intoHome,
            sections: homePage!.rootIds.length,
            ...(homeReplaceable ? { replaceable: true as const } : {}),
            ...(homeReplaced ? { replace: true as const } : {}),
            ...(frontOwnRoute ? { at: frontOwnRoute } : {})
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
            title: clipAtWord(o.p.title || 'Untitled page', PAGE_TITLE_MAX).text,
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
      // Offered only while the collection has an index to take the page's place, or while one is named, to let go of.
      ...(source.postsPageOffer && (source.postsPageOffer.chosen || postsIndexed) ? { postsPageOffer: source.postsPageOffer } : {}),
      ...(content && source.postsPage?.thread
        ? {
            postsPageThread: {
              title: source.postsPage.thread.title,
              comments: source.postsPage.thread.comments,
              ...(source.postsPage.oldPath ? { oldPath: source.postsPage.oldPath } : {})
            }
          }
        : {}),
      ...(source.commentsUnread ? { commentsUnread: true as const } : {}),
      ...(source.readNote ? { readNote: source.readNote } : {})
    },
    collection: {
      id: collectionId,
      name,
      route,
      create: !existing && withPosts,
      ...(records
        ? {
            records: {
              follows: !existing || isDefaultLayout(state, existing.settings),
              ...(existing?.settings.cardFields ? { cardFields: [...existing.settings.cardFields] } : {})
            }
          }
        : {}),
      ...(made
        ? {
            forType: {
              type: opts.into!,
              from:
                opts.collectionId && Object.hasOwn(state.collections, opts.collectionId)
                  ? state.collections[opts.collectionId].settings.name
                  : 'Posts',
              ...(made.singularName ? { singularName: made.singularName } : {})
            }
          }
        : {})
    },
    taxonomies: taxChanged ? taxonomies : null,
    ...(fieldOffers.length
      ? {
          customFields: {
            offers: fieldOffers,
            existing: structuredClone(ownFields) as Record<string, unknown>,
            ...(fieldChanges.length ? { changes: fieldChanges } : {}),
            ...(unnoted.length ? { unnoted } : {}),
            ...(fieldSample.length ? { sample: fieldSample } : {})
          }
        }
      : {}),
    // Every grouping's, not only those the source fills: an update can take a post's last term of one away (#6153).
    termLabels: Object.fromEntries([
      ...['categories', 'tags'].map((tax) => [tax, {}] as const),
      ...Object.entries(taxonomies).map(([tax, t]) => [tax, Object.fromEntries(Object.entries(t.terms).map(([id, v]) => [id, v.label]))])
    ]),
    newTerms,
    newTermIds,
    addedTaxonomies,
    ...(claimedTaxonomies.length ? { claimedTaxonomies } : {}),
    ...(filing.some((g) => g.own)
      ? { ownGroupings: filing.flatMap((g) => (g.own ? [{ id: g.id, label: taxonomies[g.id].label }] : [])) }
      : {}),
    posts,
    ...(plannedAuthors.length ? { authors: plannedAuthors } : {}),
    pages: inMenuOrder(state, sourcePages, pages),
    ...(source.siteFiles && content ? { siteFiles: source.siteFiles } : {}),
    ...(content ? brandTokensOf(state, source) : {}),
    ...(translations ? { translations } : {}),
    ...(editions ? { editions } : {}),
    pageText: textSection ?? {},
    ...(galleriesHere(state) ? { galleriesBefore: galleriesHere(state) } : {}),
    pageGallery: gallerySection
      ? {
          props: gallerySection.props,
          captions: gallerySection.captions,
          min: gallerySection.min,
          opens: gallerySection.opens,
          ...(gallerySection.shapes ? { shapes: gallerySection.shapes } : {})
        }
      : null,
    media: source.media.filter((m) => used.has(m.key)),
    missing,
    skipped,
    oldSiteLinks,
    postAddresses,
    archiveRedirects,
    archiveRedirectsLost,
    ...(archiveUnknown.length ? { archiveUnknown } : {}),
    ...(archiveFolderChoices.length ? { archiveFolders: archiveFolderChoices } : {}),
    ...(visibilityUnknown.length ? { visibilityUnknown } : {}),
    ...(archiveGuessed.length ? { archiveGuessed } : {}),
    ...(feedRedirect ? { feedRedirect } : {}),
    ...(archiveAsides.length ? { archiveAsides } : {}),
    ...(home && !state.site.baseUrl ? { unplaced: true as const } : {}),
    ...(feedKept ? { feedKept } : {}),
    ...(archiveSeen.length ? { archiveSeen } : {}),
    archiveSources,
    ...(archivePageSizes ? { archivePageSizes, archiveSeries } : {}),
    archiveLife,
    ...(Object.keys(draftLinkNotes).length ? { draftLinkNotes } : {}),
    ...(Object.keys(draftPostLinkNotes).length ? { draftPostLinkNotes } : {}),
    archiveLostSources,
    archiveTermsLive,
    mount,
    ...(menus.length ? { menus } : {}),
    ...(source.redirections?.length ? { redirections: source.redirections } : {}),
    problems,
    ...(chooseTypes ? { chooseTypes: true as const } : {}),
    updateProblems
  };
  // What updating each post already here would change of it, beside the entry as it is now (#5708): its text as updating
  // them all writes it, its links to the old site's archives sent on here. One whose text could not be read is never
  // updated, so it is not compared. Past the review's budget, each carries only its first lines; the rest is asked for.
  // The pages already here the same (#6213), after the posts, within the same budget.
  const comparesPages = plan.pages.some((p) => p.existing && !p.existing.unread && !p.existing.kept);
  if (posts.some((p) => p.existing && !p.existing.unread) || comparesPages) {
    const compareWith: CompareContext = {
      media: (key) => media.get(key),
      assets: state.assets.assets,
      termLabel: (tax, id) => taxonomies[tax]?.terms[id]?.label ?? id,
      groupingLabel: (tax) => taxonomies[tax]?.label ?? tax,
      ...fieldWords(state, plan)
    };
    const updateAll = selectPlan(plan, 'update');
    const written = new Map(updateAll.posts.map((p) => [p.entryId, p]));
    let carried = 0;
    for (const p of posts) {
      const was = p.existing && !p.existing.unread ? already.get(p.key) : undefined;
      const as = was ? written.get(p.entryId) : undefined;
      if (!was || !as) continue;
      const { differs, compare } = comparePost(
        was,
        as,
        compareWith,
        carried < REVIEW_COMPARE_BUDGET ? REVIEW_COMPARE_LIMIT : BRIEF_COMPARE_LIMIT
      );
      if (compare) carried += comparisonSize(compare);
      if (differs.length) p.existing = { ...p.existing!, differs, ...(compare ? { compare } : {}) };
    }
    const pagesWritten = new Map(updateAll.pages.map((p) => [p.pageId, p]));
    for (const p of plan.pages) {
      const as = p.existing && !p.existing.unread && !p.existing.kept ? pagesWritten.get(p.pageId) : undefined;
      if (!as) continue;
      const { differs, compare } = comparePageHere(
        state,
        plan,
        as,
        compareWith,
        carried < REVIEW_COMPARE_BUDGET ? REVIEW_COMPARE_LIMIT : BRIEF_COMPARE_LIMIT
      );
      if (compare) carried += comparisonSize(compare);
      if (differs.length) p.existing = { ...p.existing!, differs, ...(compare ? { compare } : {}) };
    }
  }
  if (opts.check !== false) checkPlan(state, plan);
  return plan;
}

/** How a comparison of a page's text shows a run of the galleries the import made (comparePageHere). */
const GALLERY_SHOWN = 'A gallery of the page’s pictures';
/** And where one of its text sections ends and the next begins. */
const SECTION_BREAK_SHOWN = 'A new section begins';

/**
 * Page `p` already here (#6213), as `plan` (chosen to update it, selectPlan) writes it, beside the page as it is in
 * `state`: what updating it would change, and the two side by side within `limit` (comparePage). Its text is that of the
 * text sections the import made, each section's heading first where the design's text section takes one, which
 * updating puts the source's over; the sections the author added and the galleries stay, so they are not compared.
 */
export function comparePageHere(
  state: ProjectState,
  plan: PostImportPlan,
  p: PlannedPage,
  ctx: CompareContext,
  limit: CompareLimit
): { differs: PostImportDifference[]; compare?: PostImportComparison } {
  const here = Object.hasOwn(state.pages, p.pageId) ? state.pages[p.pageId] : undefined;
  if (!here || !p.existing) return { differs: [] };
  const headed = Object.hasOwn(plan.pageText, 'heading');
  const heading = (h: unknown): RichText => (headed && typeof h === 'string' && h.trim() ? [{ type: 'h2', spans: [{ text: h }] }] : []);
  const richOf = (v: unknown): RichText =>
    Array.isArray(v) ? (v as RichText) : typeof v === 'string' && v ? [{ type: 'p', spans: [{ text: v }] }] : [];
  // Between the runs of galleries the import made, as updating places the text (planOperations): a section moved past a
  // gallery here is moved back, so each run stands in both sides' text where it is. And section by section, as updating
  // writes them: one more here than in the export is removed, with whatever was set on it, its text going to another.
  const runs = p.existing.galleries.length;
  const gallery: RichText = [{ type: 'p', spans: [{ text: GALLERY_SHOWN }] }];
  const sectionBreak: RichText = [{ type: 'p', spans: [{ text: SECTION_BREAK_SHOWN }] }];
  const around = <T>(items: T[], gapOf: (i: number) => number, show: (item: T) => RichText): RichText =>
    Array.from({ length: runs + 1 }, (_, g) => [
      ...items.filter((_, i) => Math.min(gapOf(i), runs) === g).flatMap((item, i) => [...(i > 0 ? sectionBreak : []), ...show(item)]),
      ...(g < runs ? gallery : [])
    ]).flat();
  const was = around(
    p.existing.textNodes,
    (i) => p.existing!.textGaps[i] ?? 0,
    (id) => {
      const n = themeSection(state, here, id, PAGE_TEXT_SECTION);
      return n ? [...heading(n.props.heading), ...richOf(n.props.body)] : [];
    }
  );
  const wanted = p.textGaps ?? p.sections.map(() => 0);
  // The split itself, so no paragraph of the page's own that reads like a marker hides a change to it.
  const shape = (count: number, gapOf: (i: number) => number) =>
    Array.from(
      { length: runs + 1 },
      (_, g) => Array.from({ length: count }, (_, i) => i).filter((i) => Math.min(gapOf(i), runs) === g).length
    ).join(',');
  const to = around(
    p.sections,
    (i) => wanted[i] ?? 0,
    (section) => {
      const props = textSectionProps(plan, section);
      return [...heading(props.heading), ...richOf(props.body)];
    }
  );
  // The introduction showing its title, whose heading updating puts the export's over.
  const intro = p.existing.introNodeId ? themeSection(state, here, p.existing.introNodeId, PAGE_INTRO_SECTION) : undefined;
  const introHeading = typeof intro?.props.heading === 'string' ? intro.props.heading : undefined;
  return comparePage(
    {
      title: here.title,
      draft: !!here.draft,
      seo: here.seo,
      text: was,
      shape: shape(p.existing.textNodes.length, (i) => p.existing!.textGaps[i] ?? 0),
      ...(introHeading !== undefined ? { heading: introHeading } : {})
    },
    {
      title: p.title,
      shape: shape(p.sections.length, (i) => wanted[i] ?? 0),
      ...(introHeading !== undefined ? { heading: p.heading ?? p.title } : {}),
      draft: p.draft,
      ...(p.seo ? { seo: p.seo } : {}),
      text: to
    },
    ctx,
    limit
  );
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
  p: TitledPage,
  pageId: string,
  text: { sections: RichText[]; gaps: number[]; cut: boolean; widgets: PlannedWidget[]; notes: string[]; linked: string[] },
  draftPageNotes: (linked: Iterable<string>) => string[],
  kind: ParsedSource['kind'],
  headed: boolean
): PlannedPage {
  const here = state.pages[pageId];
  const sectionOf = (id: string, componentId: string) => themeSection(state, here, id, componentId);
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
  const intro = titleIntro(state, here);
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
  const base = {
    key: p.key,
    from: p.from,
    pageId,
    route: here.route,
    ...(p.comments ? { comments: p.comments } : {}),
    ...(p.oldPath ? { oldPath: p.oldPath } : {})
  };
  // Updating changes a page's text alone (#6166): the sections an earlier import made of its layout stay as they are,
  // and its layout hides something now, which they may show.
  const retained = p.layoutHides && here.rootIds.some((id) => !textNodes.includes(id) && id !== intro) ? [RETAINED_SECTIONS] : [];
  if (p.unread)
    return {
      ...base,
      title: here.title,
      draft: !!here.draft,
      sections: [],
      existing,
      notes: ['Its text could not be read this time, so updating leaves the page already here as it is.', ...retained]
    };
  const notes = [...p.notes, ...retained];
  const title = clipAtWord(p.title || 'Untitled page', PAGE_TITLE_MAX);
  if (title.cut) notes.push(`Its title was shortened to ${PAGE_TITLE_MAX} characters.`);
  let given = withBrowserTitle(p, title, state.site.name, pageId === state.site.homePageId);
  // A source without a browser title leaves the page's search title, unless it is the one withBrowserTitle gives a page
  // whose title says the site's name.
  if (p.named && given?.title === undefined && here.seo?.title === here.title && saysSiteName(here.title, state.site.name))
    given = { ...given, title: '' };
  const seo = given ? plannedSeo(given, notes) : undefined;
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
        `It is the website’s Home page, which can’t be a draft, and ${draftReason ?? (kind === 'web-page' ? WEB_PAGE_DRAFT : 'the old site has it as one')}: updating leaves it as it is.`,
        ...retained
      ]
    };
  if (!draft) notes.push(...draftPageNotes(text.linked));
  return {
    ...base,
    title: title.text,
    ...(title.cut && headed ? { heading: p.heading!.text } : {}),
    draft,
    ...(draftReason ? { draftReason } : {}),
    sections: text.sections,
    textGaps: text.gaps,
    ...(seo && Object.keys(seo).length ? { seo } : {}),
    ...(p.migration ? { migration: p.migration } : {}),
    existing,
    notes
  };
}

/**
 * The links to `site` the posts' and pages' text and the posts' link fields still have, by address, each counted once
 * per post or page that has it: most linked first. One to an old address the import keeps working for a post (`kept`,
 * by the website's route in lowercase, the folder it is published in, `mount`, taken off) says where it sends visitors.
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
  // A post's custom fields' links are counted as its text's are (#6136).
  const fieldLinks = (p: PlannedPost): LinkValue[] =>
    Object.values(p.values ?? {})
      .flatMap(fieldLinkValues)
      .filter((l) => l.type === 'url');
  for (const p of posts) count([...p.body, ...linkBlock(fieldLinks(p))], 'posts');
  // A page's sections' links are counted as its text's are (#2154).
  for (const p of pages)
    count(
      [
        ...p.sections.flat(),
        ...linkBlock(pictureLinks(p.sections.flat())),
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
 * `source` with the old site's date archives its posts and pages link to (#6288), `/2026/03/01/`, `/2018/01/` and
 * `/2024/` in the folder its settings put them in (WordPressFolders.date), as the terms of a Dates grouping: each filed
 * on the ordinary posts published on the old site that day, month or year, by the day the site gave them in its own time
 * zone. Only those it would list, and only while one is linked: then its archive here takes its old address and links.
 * A link to an address one of the import's own posts or pages had is to that one. Unchanged for any other source, one
 * with plain addresses, and a site with its own taxonomy of the grouping's key.
 */
function withDateArchives(
  source: ParsedSource,
  home: string | null,
  mount: string,
  existing: ProjectState['collections'][string] | undefined
): ParsedSource {
  const site = source.site;
  const folders = source.wordpressFolders;
  const folder = folders === null ? null : folders?.date === undefined ? '' : folders.date;
  if (source.kind !== 'wordpress' || home === null || !site || folder === null) return source;
  if ([...(source.ownTaxonomyKeys ?? []), ...(source.taxonomies ?? []).map((t) => t.key)].includes(DATE_TAXONOMY)) return source;
  const slashed = (path: string) => lower(`${path.replace(/\/+$/, '')}/`);
  const held = new Set<string>();
  for (const p of source.posts) for (const at of [p.oldPath, ...(p.oldAddresses ?? [])]) if (at) held.add(slashed(at));
  for (const p of source.pages ?? []) if (p.oldPath) held.add(slashed(p.oldPath));
  const linked = new Set<string>();
  const look = (link: LinkValue) => {
    if (link.type !== 'url') return;
    try {
      if (new URL(link.target).origin !== site) return;
    } catch {
      return;
    }
    const address = oldAddressOf(link.target, mount);
    if (!address?.startsWith(`${home}/`) || held.has(slashed(address))) return;
    const date = dateArchiveAt(address.slice(home.length + 1, -1), folder);
    if (date) linked.add(date);
  };
  const read = (text: RichText) => {
    for (const b of text) for (const span of spanRuns(b).flat()) if (span.link) look(span.link);
    pictureLinks(text).forEach(look);
  };
  for (const p of source.posts) read(p.body);
  for (const p of source.pages ?? []) {
    read(p.body);
    for (const w of p.widgets ?? []) read(w.fallback);
  }
  // The dates an earlier import kept (#6288): updating its posts keeps them filed there, and a link to one reaches it.
  const earlier = Object.values(existing?.settings.taxonomies ?? {}).find((t) => t.wordpressTaxonomy === DATE_TAXONOMY);
  for (const id of Object.keys(earlier?.terms ?? {})) if (dateArchiveAt(id.replaceAll('-', '/'), '') === id) linked.add(id);
  if (!linked.size) return source;
  let filed = false;
  const posts = source.posts.map((p) => {
    // The posts the old site listed: published there, with or without a password.
    if (!p.date || p.postType || (p.draft && !p.wasLive)) return p;
    const on = dateArchivesOf(p.date).filter((d) => linked.has(d));
    if (!on.length) return p;
    filed = true;
    return {
      ...p,
      customTerms: { ...p.customTerms, [DATE_TAXONOMY]: on.map((slug) => ({ label: dateArchiveLabel(slug), slug })) }
    };
  });
  if (!filed && !earlier) return source;
  const dates: SourceTaxonomy = {
    key: DATE_TAXONOMY,
    label: DATE_GROUPING_LABEL,
    folder,
    hierarchical: true,
    paths: Object.fromEntries([...linked].map((d) => [d, d.replaceAll('-', '/')])),
    dates: true
  };
  return { ...source, posts, taxonomies: [...(source.taxonomies ?? []), dates] };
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

/** WordPress's own folders for a site's archives: an export's, which doesn't name them. */
const WORDPRESS_FOLDERS: WordPressFolders = { category: 'category', tag: 'tag', author: 'author' };

/**
 * The folders a WordPress export's category and tag archives were in under the site's installation, as the old site's
 * own links in the posts and pages show them (#6294): an export never names the permalink settings that put them
 * there (`/desk/waterfront/ferry/`, `/subject/weekend/`). A link to an address under the installation that ends in a
 * term's (a category's parents' slugs and its own, or its own alone; a tag's slug) names the folder before it, and a
 * folder is shown when the links name it for more terms than any other. A category the export doesn't define (one
 * exported with only its posts) may have parents the export doesn't name, so each part before its slug may be one of
 * them or the folder's: the link names every folder it may be in. A link to a post's or page's own old address names
 * none, nor does one that ends in a category's and a tag's alike, nor one to a term of another taxonomy in the folder the
 * author says its archives were in (`own`, #6198). Each folder as WordPressFolders spells one.
 */
function linkedFolders(
  source: ParsedSource,
  links: readonly OldSiteLink[],
  home: string,
  mount: string,
  own: ReadonlyArray<{ folder: string; slugs: ReadonlySet<string> }> = []
): { category?: string; tag?: string } {
  const key = (s: string) => s.toLowerCase();
  // Each category by what its archive's address may end in: its parents' slugs and its own, or its own alone.
  const categories = new Map<string, string>();
  const tags = new Set<string>();
  const one = (slug: string | undefined) => !!slug && !slug.includes('/');
  // Those the export defines, whose parents it names.
  const defined = new Set(
    Object.values(source.categorySlugs ?? {})
      .filter(one)
      .map(key)
  );
  for (const slug of defined) categories.set(slug, slug);
  for (const p of source.posts) {
    for (const t of p.categories) if (one(t.slug)) categories.set(key(t.slug!), key(t.slug!));
    for (const t of p.tags) if (one(t.slug)) tags.add(key(t.slug!));
  }
  for (const [slug, path] of Object.entries(source.categoryPaths ?? {})) if (one(slug)) categories.set(key(path), key(slug));
  // The posts' and pages' own old addresses: a link to one is to no archive.
  const items = new Set([...source.posts, ...(source.pages ?? [])].flatMap((p) => (p.oldPath ? [lower(p.oldPath)] : [])));
  const named = { category: new Map<string, Set<string>>(), tag: new Map<string, Set<string>>() };
  for (const link of links) {
    if (link.post) continue;
    const address = oldAddressOf(link.url, mount);
    if (!address?.startsWith(`${home}/`)) continue;
    const parts = address.slice(home.length + 1, -1).split('/');
    // A later page of an archive, or its feed, is the archive's address with its own end; a post's feed is the post's.
    if (parts.length > 2 && parts.at(-2) === 'page' && /^\d+$/.test(parts.at(-1)!)) parts.splice(-2);
    else if (parts.at(-1) === 'feed' || parts.at(-2) === 'feed') parts.splice(parts.lastIndexOf('feed'));
    if (items.has(lower(`${home}/${parts.join('/')}/`)) || parts.some((p) => !p || p === '.' || p === '..')) continue;
    if (own.some((o) => lower(`${parts.join('/')}/`).startsWith(lower(`${o.folder}/`)) && o.slugs.has(lower(parts.at(-1)!)))) continue;
    // The longest end of it that is a term's address: what is before it is the folder.
    for (let at = 1; at < parts.length; at++) {
      const end = key(parts.slice(at).join('/'));
      const category = categories.get(end);
      const tag = at === parts.length - 1 && tags.has(end);
      if (!category && !tag) continue;
      if (!category !== !tag) {
        const by = category ? named.category : named.tag;
        // Before a category's slug alone, of one the export doesn't define, any part may be a parent's.
        const unsure = !!category && category === end && !defined.has(category);
        for (let cut = unsure ? 1 : at; cut <= at; cut++) {
          const folder = parts.slice(0, cut).join('/');
          // A part of digits alone is a date's (`/2026/01/tides/`, a post's or a day's archive): no folder of terms.
          if (folder.split('/').some((p) => /^\d+$/.test(p))) continue;
          by.set(folder, (by.get(folder) ?? new Set()).add(category ?? end));
        }
      }
      break;
    }
  }
  const most = (by: Map<string, Set<string>>): string | undefined => {
    const [first, second] = [...by].sort((a, b) => b[1].size - a[1].size);
    return first && (!second || second[1].size < first[1].size) ? first[0] : undefined;
  };
  const category = most(named.category);
  // Tags in the folder the links show categories in, which WordPress reads as categories', are no tags' folder.
  const tag = category && most(named.tag) === category ? undefined : most(named.tag);
  return { ...(category ? { category } : {}), ...(tag ? { tag } : {}) };
}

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
 * The old site's address `url` asks for, spelled from the host's root as the old site has it, or null for one with a
 * query (a later page, a search) or one spelled otherwise than it would be kept (normalizeOldAddress). `mount` is the
 * folder the website is published in.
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
  return normalizeOldAddress(asked) === asked ? address : null;
}

/**
 * A WordPress category or tag archive's address (`/category/soil-science/`, or `/category/farming/soil-science/` for
 * a category under another; `/tag/nitrogen/`), in the `folders` the site's settings put them in (`/thema/kuchen/`,
 * #4103), as a route, with the grouping and the term's ID there (its last part: WordPress's IDs for terms are unique in
 * their grouping), or null for any other address, and for every address of a site with plain ones but those in a folder
 * the author says its own taxonomy's archives were in (`own`, #6198). `home` is the path
 * the site is installed at ("" at the root), and `mount` the folder the website is published in: the address is the
 * old site's, as it is spelled from the host's root.
 */
function oldTermAddress(
  url: string,
  home: string,
  mount: string,
  folders: WordPressFolders | null,
  own: readonly OwnFolder[],
  only?: TaxonomyId
): { address: string; taxonomy: TaxonomyId; slug: string } | null {
  const address = folders || own.length ? oldAddressOf(url, mount) : null;
  // Inside the site's own installation (`/news/category/soil/` for one at /news), read from there.
  if (!address?.startsWith(`${home}/`)) return null;
  const rest = address.slice(home.length + 1, -1);
  const under = (folder: string | null) => (folder && rest.startsWith(`${folder}/`) ? rest.slice(folder.length + 1).split('/') : null);
  // A later page of an archive (`/category/news/page/2/`) is no term of its own.
  const termParts = (parts: string[] | null) =>
    !parts || parts.some((p) => !p) || (parts.length >= 3 && parts[parts.length - 2] === 'page' && /^\d+$/.test(parts[parts.length - 1]))
      ? null
      : parts;
  // One the author gave (#6198), at its terms' own addresses alone, and never at one an imported post or page had.
  for (const { taxonomy, folder, said } of only === undefined ? own : []) {
    const at = said && !said.items.has(lower(address)) ? termParts(under(folder)) : null;
    const slug = at?.at(-1);
    if (slug && (at!.length === 1 || said!.paths[slug] === at!.join('/'))) return { address, taxonomy, slug };
  }
  const builtIn = only === undefined || only === 'categories' || only === 'tags';
  const category = !builtIn || only === 'tags' ? null : under(folders?.category ?? null);
  const tag = !builtIn || category || only === 'categories' ? null : under(folders?.tag ?? null);
  // A tag is never under another.
  const parts = termParts(category ?? (tag?.length === 1 ? tag : null));
  if (parts) return { address, taxonomy: category ? 'categories' : 'tags', slug: parts[parts.length - 1] };
  // A term of one of the site's own taxonomies (#6153), in the folder the site served its archives from: under its
  // parents only where those addresses named them.
  for (const f of own) {
    if (f.said || (only !== undefined && only !== f.taxonomy)) continue;
    if (f.dates) {
      const date = dateArchiveAt(rest, f.folder);
      if (date) return { address, taxonomy: f.taxonomy, slug: date };
      continue;
    }
    const at = termParts(under(f.folder));
    if (at && (f.nested || at.length === 1)) return { address, taxonomy: f.taxonomy, slug: at[at.length - 1] };
  }
  return null;
}

/** The folder one of a WordPress site's own taxonomies served its terms' archives from (#6153), by the grouping it fills. */
interface OwnFolder {
  taxonomy: TaxonomyId;
  /** "" only for the Dates grouping's, whose archives were at the installation itself. */
  folder: string;
  /** Its addresses named a term's parents before it. */
  nested: boolean;
  /** The Dates grouping (#6288): its terms' addresses are their dates' (`2026/03/01`). */
  dates?: true;
  /** The author gave it (#6198): its terms' parents (SourceTaxonomy.paths), and the imported posts' and pages' old addresses. */
  said?: { paths: Record<string, string>; items: ReadonlySet<string> };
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
 * stay, and where each menu can go (none for a plan that can't be imported). `after` is handed that project, once.
 */
export function checkPlan(
  state: ProjectState,
  plan: PostImportPlan,
  opts: { spend?: boolean; after?: (after: ProjectState) => void } = {}
): MenuOffer[] {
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
    // The project as the import leaves it, for what else the review works out from it (#6130).
    opts.after?.(after);
    return plan.menus ? menuOffers(after, plan.menus) : [];
  } catch (e) {
    planCheckFailures.set(plan, e);
    plan.problems.push(`The posts can’t be imported: ${(e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '')}`);
    return [];
  }
}

type SectionCheck = (link: LinkValue, notes: LinkNotes) => LinkValue;

/**
 * Names a link to a section the import can't find: a page's that its page doesn't have, and one within the post, whose
 * imported text has no section IDs. Each keeps the section it names, but one of a page the import brings, which goes to
 * it only where `imported`, that page's sections, has it (#5967).
 */
function sectionCheck(state: ProjectState, imported: ReadonlyMap<string, ReadonlySet<string>>): SectionCheck {
  const ids = new Map<string, Set<string>>();
  return (link, notes) => {
    if (Object.hasOwn(link, 'href')) return settledSection(link, imported.get(link.target), notes);
    if (link.type === 'anchor')
      notes.add(`#${link.target}`, 'was kept, but an imported post’s text has no section with that ID: check where it goes.');
    if (link.type !== 'page' || !link.anchor || !Object.hasOwn(state.pages, link.target)) return link;
    let found = ids.get(link.target);
    if (!found) ids.set(link.target, (found = pageIds(state, link.target)));
    if (!found.has(link.anchor))
      notes.add(
        `${state.pages[link.target].route}#${link.anchor}`,
        'was kept, but that page has no section with that ID: check where it goes.'
      );
    return link;
  };
}

/** The anchors a section takes: those the engine gives one (see nodeSetContent). */
const SECTION_ANCHOR_RE = /^[A-Za-z][\w-]{0,60}$/;

/**
 * `text`, which withoutArticleForms made of `read`, its section headings with the IDs they had there (see
 * AnchoredHeading, #5967): each heading of `read` with words is one of `text`'s, in order. None has one when they don't
 * match up.
 */
function withHeadingIds(read: RichText, text: RichText): RichText {
  const ids = read.flatMap((b) => (b.type === 'h2' && 'spans' in b && cleanSpans(b.spans).length ? [headingId(b)] : []));
  if (!ids.some(Boolean) || ids.length !== text.filter((b) => b.type === 'h2').length) return text;
  let k = 0;
  return text.map((b) => {
    const id = b.type === 'h2' && 'spans' in b ? ids[k++] : undefined;
    if (!id || !('spans' in b)) return b;
    const heading: AnchoredHeading = { type: 'h2', spans: b.spans, id };
    return heading;
  });
}

/** The IDs two or more of a text's section headings have (see AnchoredHeading), which name none of them (#5967). */
function sharedHeadingIds(blocks: RichText): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const b of blocks) {
    // A subheading's too (#6258).
    const id = blockId(b);
    if (id === undefined) continue;
    if (seen.has(id) || (b as AnchoredHeading).shared) out.add(id);
    seen.add(id);
  }
  return out;
}

/**
 * The sections of each page the import brings that a link can go to (#5967), by the page's ID: the text sections of a
 * page it makes, or of Home or a starter's page it goes into, that take their heading from one with an ID. That ID is
 * the section's anchor where it can be one, no other heading of the page's source has it and nothing the page shows
 * already uses it. Every other heading's ID is left out of its text. `headed`: the design's text section takes a heading.
 */
function plannedSections(
  state: ProjectState,
  pages: SourcePage[],
  texts: Array<{ sections: RichText[]; widgets: PlannedWidget[]; twice: ReadonlySet<string> }>,
  ids: ReadonlyMap<string, string>,
  here: ReadonlySet<string>,
  cleared: ReadonlySet<string>,
  headed: boolean
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const def = catalogueComponent(state, PAGE_TEXT_SECTION);
  const anchored = headed && !!def && anchorCapable(state, state.components[def.id] ?? def);
  const anchorsOf = (t: { nodes: Record<string, { anchor?: string }> } | undefined) =>
    Object.values(t?.nodes ?? {}).flatMap((n) => (n.anchor ? [n.anchor] : []));
  /** The anchors the shared header and footer have in every language, and those the site keeps for itself. */
  const shell = [...RESERVED_ANCHORS, ...anchorsOf(state.site.shell.header), ...anchorsOf(state.site.shell.footer)];
  // A new page is made with the theme's introduction, unless it opens with a hero: an introduction that places anchors
  // of its own, which it may make from the page as it places them, leaves none certain for the import's.
  const introAnchored = anchorsOf(siteTheme(state).pageLayouts?.find((l) => l.id === 'intro')?.tree).length > 0;
  const fresh = new Set([...shell, ...newPageIds(state)]);
  pages.forEach((p, i) => {
    const t = texts[i];
    const pageId = ids.get(p.key);
    const kept = new Set<string>();
    /** The subheadings' IDs it keeps in its sections' text (#6258). */
    const subs = new Set<string>();
    if (pageId && !here.has(p.key)) {
      const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
      // Home below the sections it keeps has their IDs too; Home or a starter's page whose sections all go, those of the
      // header and footer it shows.
      const bare = page && cleared.has(p.key) ? { ...state, pages: { ...state.pages, [pageId]: { ...page, rootIds: [] } } } : null;
      const first = t.widgets[0];
      const hero = first?.at === 0 && first.componentId.startsWith('hero.') && takesPageHeading(state, first.componentId);
      const taken = !page
        ? introAnchored && !hero
          ? null
          : fresh
        : bare
          ? new Set([...shell, ...pageIds(bare, pageId, undefined, true)])
          : new Set([...pageIds(state, pageId, undefined, true), ...anchorsInUse(state, { kind: 'page', id: pageId })]);
      const free = (id: string | undefined): id is string =>
        !!id && SECTION_ANCHOR_RE.test(id) && !t.twice.has(id) && !taken!.has(id) && !kept.has(id) && !subs.has(id);
      for (const section of anchored && taken ? t.sections : []) {
        const id = !isGallerySection(section) && section[0] ? headingId(section[0]) : undefined;
        if (free(id)) kept.add(id);
      }
      // A subheading keeps its ID within its section's text, where it is a heading still, under the same rules (#6258).
      for (const section of taken ? t.sections : [])
        for (const b of isGallerySection(section) ? [] : section) {
          const id = b.type === 'h2' ? undefined : blockId(b);
          if (free(id)) subs.add(id);
        }
    }
    // A page an earlier import made, which this one leaves or updates (#6265): a link keeps a section its source still
    // heads and the page already has, as that import gave it. The page's anchors stay as they are.
    const linkable = new Set([...kept, ...subs]);
    if (pageId && here.has(p.key) && Object.hasOwn(state.pages, pageId)) {
      const has = new Set(anchorsOf(state.pages[pageId]));
      for (const section of t.sections) {
        const id = !isGallerySection(section) && section[0] ? headingId(section[0]) : undefined;
        if (id && has.has(id) && !t.twice.has(id)) linkable.add(id);
      }
    }
    if (linkable.size && pageId) out.set(pageId, linkable);
    t.sections = t.sections.map((section) =>
      section.map((b, k) => {
        const id = blockId(b);
        if (id === undefined || (k === 0 && b.type === 'h2' && kept.has(id) && !isGallerySection(section))) return b;
        const sub = b.type !== 'h2' && subs.has(id) && !isGallerySection(section);
        // The first block with it keeps it: a heading a picture parts is one heading still.
        if (sub) subs.delete(id);
        const plain: RichBlock = { type: b.type as AnchoredHeading['type'], spans: (b as AnchoredHeading).spans, ...(sub ? { id } : {}) };
        return plain;
      })
    );
  });
  return out;
}

/** Text with each of its links, its pictures' too, as `settle` has it. */
const settledLinks = (blocks: RichText, settle: (link: LinkValue) => LinkValue): RichText =>
  blocks.map((b) => {
    const link = pictureLink(b);
    if (link) return { ...b, link: settle(link) } as LinkedImageBlock;
    return mapRuns(b, (run) => run.map((s) => (s.link ? { ...s, link: settle(s.link) } : s)));
  });

/** The most reasons for leaving pictures out that a post's notes spell out. */
const MAX_REASONS_NOTED = 3;

/** An image block of a post's or page's text, with the link around it where the import read one. */
type ImageBlock = LinkedImageBlock;

/**
 * `source` with its posts alone (#6142), for an import into a collection made for one of its custom post types: the
 * site's pages, menus, settings, posts page, stylesheets and colors are left to the import that brings the site.
 */
function postsAlone(source: ParsedSource): ParsedSource {
  const {
    pages: _pages,
    menus: _menus,
    settings: _settings,
    postsPage: _page,
    postsPageOffer: _offer,
    siteFiles: _files,
    brandTokens: _tokens,
    ...rest
  } = source;
  return rest;
}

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
 * The old site's language beside the project's (#3705), chosen as planSettings chooses a setting: the row the review
 * shows, which says the language the site is in once the import is done (languageAfter). Undefined when it gives none.
 */
function languageSetting(
  state: ProjectState,
  settings: SourceSettings,
  chosen: readonly PostImportSettingKey[] | undefined,
  starting: readonly PostImportSettingKey[] = []
): PlannedSetting | undefined {
  if (!settings.language) return undefined;
  // As the project spells it when it is the same: `en-us` is `en-US`.
  const now = state.site.language ?? '';
  const value = lower(settings.language) === lower(now) ? now : settings.language;
  const same = value === now;
  const problem = same
    ? null
    : value.length > SITE_LANGUAGE_CHARS
      ? `Language must be a code of at most ${SITE_LANGUAGE_CHARS} characters.`
      : siteLanguageProblem(state, value);
  return {
    key: 'language',
    value,
    now,
    chosen: !problem && (chosen ? chosen.includes('language') : !same && (!settings.offered || starting.includes('language'))),
    ...(same ? { same: true as const } : {}),
    ...(problem ? { problem } : {})
  };
}

/** The language the site is in once an import with `settings` chosen so is done (#6173): the old site's when it comes, else its own. */
function languageAfter(
  state: ProjectState,
  settings: SourceSettings | undefined,
  chosen: readonly PostImportSettingKey[] | undefined,
  starting: readonly PostImportSettingKey[] | undefined
): string {
  const row = settings ? languageSetting(state, settings, chosen, starting) : undefined;
  return row?.chosen && !row.same && isLanguageCode(row.value) ? row.value : siteLanguage(state.site);
}

/** Why the site can't take `description`, as the engine says it (a footer's tagline that shows it may hold less); null when it can. */
function descriptionProblem(state: ProjectState, description: string): string | null {
  try {
    applyOperations(state, [{ type: 'site.update', description }]);
    return null;
  } catch (e) {
    return (e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '');
  }
}

/**
 * The old site's settings `settings` beside the project's (#3705), each chosen as `chosen` says (absent: those that
 * change something and can, an export's only where the project's own is still its starter's, `starting`, #5966). A picture found is used (`used`); one not found is named in `missing`, which can offer to
 * download it, and comes once it is there.
 */
function planSettings(
  state: ProjectState,
  settings: SourceSettings,
  media: Map<string, SourceMedia>,
  used: Set<string>,
  missing: PostImportPlan['missing'],
  chosen: readonly PostImportSettingKey[] | undefined,
  starting: readonly PostImportSettingKey[] = []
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
      chosen: !problem && (chosen ? chosen.includes(key) : !same && (!settings.offered || starting.includes(key))),
      ...(same ? { same: true as const } : {}),
      ...(problem ? { problem } : {})
    });
  };
  if (settings.name) {
    text('name', clipAtWord(settings.name, TEXT_LIMITS.siteName).text, site.name);
  }
  if (settings.tagline) {
    const value = clipAtWord(settings.tagline, TEXT_LIMITS.siteDescription).text;
    const now = site.description ?? '';
    text('tagline', value, now, value === now ? null : descriptionProblem(state, value));
  } else if (settings.tagline === '' && site.description && starting.includes('tagline')) {
    // A site with no tagline (#5966) has nothing to offer an established one, but the starter's sample description is
    // none of a new project's.
    text('tagline', '', site.description);
  }
  const language = languageSetting(state, settings, chosen, starting);
  if (language) rows.push(language);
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
    ...(m?.file ? { file: true as const } : {}),
    ...(m?.unaddable ? { unaddable: m.unaddable } : {})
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
    const caption = b.caption ? clipAtWord(b.caption, MAX_CAPTION) : undefined;
    const alt = clipAtWord(b.alt, TEXT_LIMITS.imageAlt);
    if (caption?.cut || alt.cut) shortened++;
    return { type: 'image', assetId: m.key, alt: alt.text, ...(caption?.text ? { caption: caption.text } : {}) };
  };
  const noted = (notes: string[]) => {
    if (shortened)
      notes.push(
        `${shortened === 1 ? 'A picture’s description or caption was' : `${shortened} pictures’ descriptions or captions were`} shortened to ${MAX_CAPTION} characters.`
      );
    if (lost.size) notes.push(picturesNotFoundNote(lost.size, picturesIn));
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
    relinkPages(spans).map((s) => relinkPost(s.link ? { ...s, link: noSection(s.link, sections) } : s, entryIds));
  const pictures = pictureKeeper(p, media, missing, picturesIn);
  const out: RichBlock[] = [];
  /** Whether each picture kept was a link. */
  const wereLinks: boolean[] = [];
  for (const b of withListStarts(p.body)) {
    if (isImageBlock(b)) {
      const kept = pictures.keep(b);
      if (kept) {
        out.push(kept);
        wereLinks.push(pictureLink(b) !== undefined);
      }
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
  const unlinked = wereLinks.slice(0, blocks.filter(isImageBlock).length).filter(Boolean).length;
  if (unlinked)
    notes.push(
      `${unlinked === 1 ? 'A picture in its text was a link, and is a picture alone now' : `${unlinked} pictures in its text were links, and are pictures alone now`}: a post’s pictures hold no links.`
    );
  return { blocks, cut };
}

/**
 * A custom field's link to a post or page of the import (#6136) pointed at its entry or page, by the ID it is made with,
 * or null for a page the import doesn't bring; any other link as it is.
 */
/** A post as a sample of the custom fields ticked shows it (#6146, PostImportPlan.customFields.sample). */
export interface CustomFieldSample {
  title: string;
  /** Each ticked field it has a value for, by meta key, in the order the review offers them. */
  fields: Array<{
    key: string;
    /** Each value as it comes in: its words, or for a link to a post, page or index, that one's title (`to`). */
    values: Array<{ text: string; to?: string }>;
    /** What its notes say of the field's values: those left out, and why. */
    notes?: string[];
  }>;
}

/** The most posts a sample of the custom fields shows (#6146). */
const SAMPLE_POSTS = 3;

/**
 * A sample of what the ticked custom fields `offers` bring (#6146): new posts of `planned` (read as `read`) that between
 * them have values for as many of them as a few posts can (#6151), in the export's order, each value as `planned` keeps it and what `notes` (by post and key) say of
 * the rest. A link names the post or page it goes to, by its title as the import brings it (`pageTitles`) or as the
 * project has it; one to the collection's index (`collection`) names the collection.
 */
function customFieldSample(
  state: ProjectState,
  read: readonly SourcePost[],
  planned: readonly PlannedPost[],
  offers: readonly CustomFieldOffer[],
  notes: ReadonlyMap<number, Record<string, string[]>>,
  pageTitles: ReadonlyMap<string, string>,
  collection: string
): CustomFieldSample[] {
  // New posts alone: one already here may be skipped, or not updated.
  const keysOf = (i: number) =>
    planned[i].existing ? [] : offers.flatMap((o) => (read[i].customFields && Object.hasOwn(read[i].customFields!, o.key) ? [o.key] : []));
  const has = planned.map((_, i) => keysOf(i));
  // Each next post the one bringing the most fields none chosen so far shows, then the most fields, then the first
  // (#6151): every ticked field a few posts can show is shown, a field only one post of a type has included.
  const chosen: number[] = [];
  const seen = new Set<string>();
  while (chosen.length < SAMPLE_POSTS) {
    let best = -1;
    let bestNew = 0;
    for (let i = 0; i < planned.length; i++) {
      if (!has[i].length || chosen.includes(i)) continue;
      const fresh = has[i].filter((k) => !seen.has(k)).length;
      if (best < 0 || fresh > bestNew || (fresh === bestNew && has[i].length > has[best].length)) {
        best = i;
        bestNew = fresh;
      }
    }
    if (best < 0) break;
    chosen.push(best);
    for (const k of has[best]) seen.add(k);
  }
  chosen.sort((a, b) => a - b);
  const titles = new Map(planned.map((p) => [p.entryId, p.title]));
  const shown = (v: unknown): { text: string; to?: string } => {
    if (typeof v === 'boolean') return { text: v ? 'yes' : 'no' };
    if (typeof v === 'number') return { text: String(v) };
    if (typeof v === 'string') return { text: clipAtWord(v, 80).text };
    const l = v as LinkValue;
    if (l.type === 'entry') return { text: '', to: titles.get(l.target) ?? findEntry(state, l.target)?.entry.title ?? l.target };
    if (l.type === 'page') return { text: '', to: pageTitles.get(l.target) ?? state.pages[l.target]?.title ?? l.target };
    if (l.type === 'collection') return { text: '', to: state.collections[l.target]?.settings.name ?? collection };
    return { text: clipAtWord(l.target, 80).text };
  };
  return chosen.map((i) => ({
    title: planned[i].title,
    fields: offers.flatMap((o) => {
      if (!read[i].customFields || !Object.hasOwn(read[i].customFields!, o.key)) return [];
      const v = planned[i].values?.[o.name];
      const rows = v === undefined ? [] : Array.isArray(v) ? v.map((r) => (r as ListItem)[LIST_CELL]) : [v];
      const said = notes.get(i)?.[o.key];
      return [{ key: o.key, values: rows.map(shown), ...(said?.length ? { notes: said } : {}) }];
    })
  }));
}

function relinkField(link: LinkValue, entryIds: Map<string, string>, pageIds: Map<string, string>): LinkValue | null {
  if (link.type === 'entry' && link.target.startsWith(POST_LINK_PREFIX)) {
    const target = entryIds.get(link.target.slice(POST_LINK_PREFIX.length));
    return target ? { ...link, target } : null;
  }
  if (link.type === 'page' && link.target.startsWith(PAGE_LINK_PREFIX)) {
    const target = pageIds.get(link.target.slice(PAGE_LINK_PREFIX.length));
    return target ? { ...link, target } : null;
  }
  return link;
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

/** The links the pictures of a text go to, as an import read them (#5976). */
const pictureLinks = (blocks: RichText): LinkValue[] => blocks.flatMap((b) => pictureLink(b) ?? []);

/** Links as a text holding them, for what reads a text's links. */
const linkBlock = (links: LinkValue[]): RichText =>
  links.length ? [{ type: 'p', spans: links.map((link) => ({ text: ' ', link })) }] : [];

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

/** Top-level node `id` of `page`, when it is a section of the theme's component `componentId`. */
function themeSection(state: ProjectState, page: PageDoc, id: string, componentId: string) {
  const n = Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
  return n?.kind === 'instance' &&
    Object.hasOwn(state.components, n.definitionId) &&
    state.components[n.definitionId].componentId === componentId
    ? n
    : undefined;
}

/** The introduction of `page` showing its title as it is now, or the longer heading that title was cut from (#5977), unless its words were changed. */
function titleIntro(state: ProjectState, page: PageDoc): string | undefined {
  return page.rootIds.find((id) => {
    const heading = themeSection(state, page, id, PAGE_INTRO_SECTION)?.props.heading;
    return heading === page.title || (typeof heading === 'string' && clipAtWord(heading, PAGE_TITLE_MAX).text === page.title);
  });
}

/**
 * Whether page `pageId`, imported before, has an introduction for its heading (#5977): the one showing its title, or
 * one with other words the author gave it, which stand in the heading's place. On Home, which may have kept sections of its
 * own above the import, only the first.
 */
function showsHeading(state: ProjectState, pageId: string): boolean {
  const page = state.pages[pageId];
  return (
    !!titleIntro(state, page) ||
    (pageId !== state.site.homePageId &&
      page.rootIds.some((id) => !!String(themeSection(state, page, id, PAGE_INTRO_SECTION)?.props.heading ?? '').trim()))
  );
}

/** Whether section `componentId` of the site's design can head a page: its heading's level can be the page's own, h1. */
function takesPageHeading(state: ProjectState, componentId: string): boolean {
  const def = catalogueComponent(state, componentId);
  const level = def ? (state.components[def.id] ?? def).properties.headingLevel : undefined;
  return level?.type === 'enum' && level.options.some((o) => o.value === 'h1');
}

/** The most characters the heading of the introduction a page takes holds; 0 when the site's design has none. */
function pageIntroMax(state: ProjectState): number {
  const def = catalogueComponent(state, PAGE_INTRO_SECTION);
  const heading = def ? (state.components[def.id] ?? def).properties.heading : undefined;
  return heading?.type === 'string' ? (heading.maxLength ?? DEFAULT_TEXT_MAX) : 0;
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
 * empty), with the most pictures one holds, whether each takes a caption, the most characters its heading takes (0
 * for none, #3654), and whether each can be a link or open full size (#5976); or null when the design has no gallery.
 */
function pageGalleryProps(
  state: ProjectState
): (NonNullable<PostImportPlan['pageGallery']> & { max: number; headingMax: number; links: boolean }) | null {
  const def = catalogueComponent(state, PAGE_GALLERY_SECTION);
  const props = def ? (state.components[def.id] ?? def).properties : undefined;
  const images = props?.images;
  // A gallery that fills itself, or takes no pictures of its own, has no room for the page's.
  if (!props || images?.type !== 'list' || images.feed || images.fields.image?.type !== 'image' || images.max === 0) return null;
  const caption = images.fields.caption;
  const max = Math.max(1, images.max ?? 24);
  const min = Math.max(1, images.min ?? 1);
  if (min > max) return null;
  const { action, link } = images.fields;
  const actions = action?.type === 'enum' ? action.options.map((o) => o.value) : [];
  // A gallery of one picture is shaped to its place in the page (see loneGalleryStyles) only where the design lets its
  // grid's columns and its pictures' shape be set, as the Inspector does.
  const parts = def ? (state.components[def.id] ?? def).parts : undefined;
  const offers = (part: string, control: string) => !!parts?.[part]?.styleControls?.includes(control);
  const shapes: LoneGalleryControls | null = offers('grid', 'columns')
    ? { ...(offers('image', 'aspectRatio') ? { shape: true as const } : {}) }
    : null;
  return {
    ...(shapes ? { shapes } : {}),
    props: Object.fromEntries(
      ['eyebrow', 'heading', 'lead'].filter((k) => Object.hasOwn(props, k) && props[k].type === 'string').map((k) => [k, ''])
    ),
    captions: caption?.type === 'string' ? Math.min(MAX_CAPTION, caption.maxLength ?? MAX_CAPTION) : 0,
    min,
    max,
    headingMax: props.heading?.type === 'string' ? (props.heading.maxLength ?? DEFAULT_TEXT_MAX) : 0,
    links: link?.type === 'link' && actions.includes('link'),
    opens: actions.includes('image')
  };
}

/**
 * Fills the sections of the site's design a Page Builder widget of page `p` would (#2154), each with its props whole
 * and checked as the engine checks them, or null when the design has no such section or can't hold what the widget
 * says there: the widget then goes into the page's text. Its pictures not found in the chosen folder are left out
 * (`record`: and named in `missing`, and the page's notes), a hero then showing none. A list of posts lists those of
 * `blog`, where the import's posts go (#6159).
 */
interface WidgetPlacer {
  place: (w: SourceWidget, record: boolean) => Array<Omit<PlannedWidget, 'at'>> | null;
  /**
   * Updating page `here`: whether it still has the sections the import made of `w`, widget by widget in order, and the
   * heading the first of them shows when it has.
   */
  keep: (w: SourceWidget) => { kept: 'kept' | 'text' | 'over'; heading?: string };
  /**
   * The most characters of the heading right above `w` the first section it fills takes as its own (#6291): a list of
   * posts with no heading of its own, which then moves with its heading; 0 when it takes none.
   */
  heads: (w: SourceWidget) => number;
  /** Says in `notes` how many of their pictures were left out. */
  noted: (notes: string[]) => void;
}

function widgetPlacer(
  state: ProjectState,
  p: SourcePage,
  media: Map<string, SourceMedia>,
  missing: PostImportPlan['missing'],
  picturesIn: string,
  blog: string,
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
          if (m?.path) return { assetId: m.key, alt: clipAtWord(img.alt, TEXT_LIMITS.imageAlt).text };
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
      // The posts it lists are the import's: never another collection the section would read by default.
      if (componentId === POSTS_COMPONENT_ID) props = { ...props, collection: blog };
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
        ...(w.blocks ? { blocks: true as const } : {}),
        ...(section.spare ? { spare: true as const } : {})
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
  const keep = (w: SourceWidget): { kept: 'kept' | 'text' | 'over'; heading?: string } => {
    if (w.blocks && !blockSections) return { kept: 'text' };
    const would = place(w, false);
    if (!would) return { kept: 'text' };
    // As many of its sections as the page had room for then (see planPageText).
    const fit = sectionsThatFit(would, MAX_PAGE_WIDGETS - made);
    if (!fit) return { kept: 'over' };
    const from = numbered[w.blocks ? 'gb' : 'so'];
    const ids = would.slice(0, fit).map((_, i) => importedWidgetNodeId(from + i, !!w.blocks));
    made += fit;
    numbered[w.blocks ? 'gb' : 'so'] += fit;
    if (!here || !ids.some((id) => here.rootIds.includes(id) && Object.hasOwn(here.nodes, id))) return { kept: 'text' };
    const first = here.nodes[ids[0]];
    const heading = first?.kind === 'instance' ? first.props?.heading : undefined;
    return { kept: 'kept', ...(typeof heading === 'string' ? { heading } : {}) };
  };
  const heads = (w: SourceWidget): number => {
    const first = place(w, false)?.[0];
    if (first?.componentId !== POSTS_COMPONENT_ID || first.props.heading !== '') return 0;
    const heading = definition(first.componentId)?.properties.heading;
    return heading?.type === 'string' ? (heading.maxLength ?? DEFAULT_TEXT_MAX) : 0;
  };
  return { place, keep, noted, heads };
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
    if (schema.type === 'string' && typeof v === 'string') out[k] = clipAtWord(v, schema.maxLength ?? DEFAULT_TEXT_MAX).text;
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
    links: boolean;
    opens: boolean;
    linkName: (l: LinkValue) => string;
  } | null,
  updating = false,
  place: WidgetPlacer | null = null,
  headingMax: number | null = null,
  blocksAsText = false
): {
  sections: RichText[];
  gaps: number[];
  cut: boolean;
  textCut: boolean;
  sectionsCut: boolean;
  widgets: PlannedWidget[];
  pictureLinks: LinkValue[];
} {
  const relinkPages = pageRelinker(pageIds, notes);
  // A page's text links to the imported posts' entries as a post's does (#2278).
  const relink = (spans: RichSpan[]): RichSpan[] => relinkPages(spans).map((s) => relinkPost(s, entryIds));
  const pictures = gallery ? pictureKeeper(p, gallery.media, gallery.missing, gallery.picturesIn) : null;
  let unplaced = 0;
  let tables = 0;
  let code = 0;
  let nested = 0;
  /** The list at the top being read is numbered, and whether one that took in others' items, or gave its own up, was. */
  let numbered = false;
  let numberedOver = false;
  let rules = 0;
  // Page Builder widgets left as they are on a page already here, and those that went into its text instead (#2154).
  let leftAsIs = 0;
  let asText = 0;
  // Updating: sections past the most a page is given, left out again.
  let overAgain = 0;
  /**
   * Lists of posts (#6159) that came as text, which shows nothing of them: on a new page, and on one already here that
   * has no Posts section the import made for them. Those that came as Posts sections, a paged list's, and one that put
   * the site's sticky posts first.
   */
  let unlisted = 0;
  let unlistedHere = 0;
  let paged = 0;
  let sticky = 0;
  /** The list each placed list of posts' sections are, counted once they are on the page. */
  const listsOf = new WeakMap<object, NonNullable<SourceWidget['posts']>>();
  /** `to`, the sections of `from` made again, as the list `from` was. */
  const relisted = <T extends object>(from: object, to: T): T => {
    const list = listsOf.get(from);
    if (list) listsOf.set(to, list);
    return to;
  };
  // Its text between its pictures and its widgets' sections, and the pictures found: pictures one after another go in
  // one gallery.
  // A run of pictures may take the heading above them as its first gallery's (#3654).
  const runs: Array<
    | { pictures: ImageBlock[]; heading?: RichBlock }
    | { text: RichBlock[] }
    | { widgets: Array<Omit<PlannedWidget, 'at'>>; heads: number; shows?: string }
  > = [];
  /** Where the pictures kept go when clicked, as read (#5976): none on a page already here, whose pictures stay its own. */
  const asRead = new Map<LinkValue, LinkValue>();
  // Said as a picture's own loss below, never as words left plain.
  const relinkPicture = pageRelinker(pageIds, []);
  const filesGone = new Map<string, string>();
  /** Where the pictures not shown at all went. */
  const unshown: LinkValue[] = [];
  /**
   * The words standing in for linked pictures that could not be brought (#6255), and where each went, as read. They follow
   * the pictures around them, never parting them: a gallery holds the same pictures with or without them.
   */
  const waiting: RichBlock[] = [];
  const worded: LinkValue[] = [];
  /** The heading over the pictures being taken, until the first of them kept starts a run of its own under it. */
  let held: RichBlock | null = null;
  const take = (b: RichBlock) => {
    const last = runs[runs.length - 1];
    if (isImageBlock(b)) {
      if (!pictures) unplaced++;
      const kept = pictures?.keep(b);
      const link = pictureLink(b);
      if (!kept) {
        if (!link) return;
        // Its link stays, in words (#6255): its caption, else its description. Updating too, as the page was made.
        const text = b.caption || b.alt;
        if (text) {
          waiting.push({ type: 'p', spans: [{ text, link }] });
          worded.push(link);
        } else if (!updating) unshown.push(link);
        return;
      }
      if (link !== undefined && !updating) {
        const file = link?.type === 'document' ? gallery!.media.get(link.target) : undefined;
        // A file that can't come in, with no address of the old site's to go to instead.
        const gone = link?.type === 'document' && !file?.path && !file?.fallback;
        if (gone) filesGone.set(file?.ref ?? link.target, file?.problem ?? 'it was not found');
        kept.link = link && !gone ? (relinkPicture([relinkPost({ text: ' ', link }, entryIds)])[0].link ?? null) : null;
        if (link && kept.link) asRead.set(kept.link, link);
      }
      // With no pictures open there are none to part: words waiting stay where they are, before these.
      if (!held && !(last && 'pictures' in last)) stand();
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
    else if (isListBlock(b) && b.depth) {
      nested++;
      numberedOver ||= numbered || b.type === 'ol';
    } else if (isListBlock(b)) numbered = b.type === 'ol';
    if (last && 'text' in last) last.text.push(b);
    else runs.push({ text: [b] });
  };
  /** The words waiting, put after the pictures they were among, under the heading still waiting for those. */
  const stand = () => {
    if (!waiting.length) return;
    release();
    waiting.splice(0).forEach(take);
  };
  /** `b` taken where it comes: a block the text keeps, other than a picture, ends the pictures, the words waiting first. */
  const flow = (b: RichBlock) => {
    if (!isImageBlock(b) && !isRuleBlock(b)) stand();
    take(b);
  };
  // Each widget where it is among the text: in the sections it fills, or as text when the design can't hold it there.
  // Updating a page already here, the sections the import made are left as they are, and its text alone is put over.
  const widgets = [...(p.widgets ?? [])].sort((a, b) => a.at - b.at);
  let next = 0;
  const widgetsBefore = (at: number) => {
    for (; next < widgets.length && widgets[next].at <= at; next++) {
      const w = widgets[next];
      stand();
      if (updating) {
        // A section the import made that the page still has is left as it is, and still parts the text, as it did
        // when the page was made, so each text section takes its own text. One it doesn't have (the widget went into
        // the text then, or the author removed it) comes as text.
        const { kept, heading } = place ? place.keep(w) : { kept: 'text' as const, heading: undefined };
        if (kept === 'kept') {
          leftAsIs++;
          // Its heading taken from the text, as when the page was made, only when the section still shows those words:
          // a heading new to the source, or one changed there, stays in the text, never lost.
          runs.push({ widgets: [], heads: place!.heads(w), ...(heading !== undefined ? { shows: heading } : {}) });
        } else if (kept === 'over') overAgain += w.sections.length;
        else {
          if (w.posts) unlistedHere++;
          w.fallback.forEach(flow);
        }
        continue;
      }
      // A block-editor layout comes as text when its sections would cut the page's text short (see blocksAsText).
      if (blocksAsText && w.blocks) {
        if (w.posts) unlisted++;
        w.fallback.forEach(flow);
        continue;
      }
      const filled = place ? place.place(w, true) : null;
      if (!filled) {
        if (w.posts) unlisted++;
        else asText++;
        w.fallback.forEach(flow);
      } else {
        if (w.posts) listsOf.set(filled, w.posts);
        runs.push({ widgets: filled, heads: place!.heads(w) });
      }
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
  withListStarts(p.body).forEach((b, i) => {
    widgetsBefore(i);
    if (under && !isImageBlock(b)) release();
    const count = headsGallery.get(i);
    if (count && !isImageBlock(b) && pictures) {
      stand();
      held = b;
      under = count;
      return;
    }
    flow(b);
    if (under && !--under) release();
  });
  release();
  widgetsBefore(Infinity);
  stand();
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
  // A gallery's heading as the text would have it, for the text again when its pictures make no gallery.
  const textOf = (blocks: RichBlock[]) => {
    const read = blocks.map((b) => mapRuns(b, relink));
    const text = withoutArticleForms(read, { keepSectionHeadings: headingMax !== null });
    return headingMax === null ? text : withHeadingIds(read, text);
  };
  const parts = runs.map(
    (
      r
    ):
      | { pictures: ImageBlock[]; heading?: RichBlock[] }
      | { text: RichBlock[] }
      | { widgets: Array<Omit<PlannedWidget, 'at'>>; heads: number; shows?: string } =>
      'pictures' in r
        ? { pictures: r.pictures, ...(r.heading ? { heading: textOf([r.heading]) } : {}) }
        : 'widgets' in r
          ? {
              widgets: relisted(
                r.widgets,
                r.widgets.map((w) => ({ ...w, props: relinkProps(w.props, relink) }))
              ),
              heads: r.heads,
              ...(r.shows !== undefined ? { shows: r.shows } : {})
            }
          : {
              text: textOf(r.text).flatMap((b) => {
                const split = fitBlock(b);
                if (split.length > 1) parted++;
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
  if (nested)
    notes.push(
      `Lists inside its lists became items of the lists around them${numberedOver ? ', so their numbers changed: check any words that refer to them' : ''}.`
    );
  if (rules)
    notes.push(`${rules === 1 ? 'Its dividing line was' : `Its ${rules} dividing lines were`} left out: a page’s text holds none.`);
  if (parted)
    notes.push(
      `${parted === 1 ? 'A paragraph or list' : `${parted} paragraphs or lists`} longer than a text section holds ${parted === 1 ? 'was' : 'were'} parted in two or more: check where.`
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
      return gallery!.captions ? { ...rest, caption: clipAtWord(caption, gallery!.captions).text } : rest;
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
  const laid: Array<{ text: RichBlock[] } | { galleries: RichText[] } | { widgets: Array<Omit<PlannedWidget, 'at'>>; took?: RichBlock }> =
    [];
  /**
   * A list of posts with the section heading right above it in the text as its own (#6291): the heading heads the list,
   * which an author moves or removes with it, rather than a text section holding the heading alone above the list. Only
   * a heading of plain words, as a section's heading holds: one with a link, bold or italic words, or an ID other links
   * name stays in the text. Updating, the list the import made is left as it is: the heading goes from the text only
   * when the list still shows those words. The heading taken is kept with the list (`took`), for the text again when
   * the page has no room for the list.
   */
  const headedList = (
    before: typeof laid,
    r: { widgets: Array<Omit<PlannedWidget, 'at'>>; heads: number; shows?: string }
  ): { widgets: Array<Omit<PlannedWidget, 'at'>>; took?: RichBlock } => {
    const last = before[before.length - 1];
    const top = last && 'text' in last ? last.text[last.text.length - 1] : undefined;
    if (!r.heads || !top || top.type !== 'h2' || !('spans' in top) || headingId(top)) return { widgets: r.widgets };
    if (top.spans.some((s) => Object.keys(s).some((k) => k !== 'text'))) return { widgets: r.widgets };
    const words = top.spans
      .map((s) => s.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!words || words.length > r.heads) return { widgets: r.widgets };
    if (!r.widgets.length && r.shows !== words) return { widgets: r.widgets };
    (last as { text: RichBlock[] }).text.pop();
    if (!(last as { text: RichBlock[] }).text.length) before.pop();
    if (!r.widgets.length) return { widgets: r.widgets };
    const [first, ...rest] = r.widgets;
    return { widgets: relisted(r.widgets, [{ ...first, props: { ...first.props, heading: words } }, ...rest]), took: top };
  };
  let placed = 0;
  let over = 0;
  let headingsShortened = 0;
  const toText = (blocks: RichBlock[]) => {
    const last = laid[laid.length - 1];
    if (last && 'text' in last) last.text.push(...blocks);
    else if (blocks.length) laid.push({ text: [...blocks] });
  };
  for (const [at, r] of parts.entries()) {
    if ('widgets' in r) laid.push(headedList(laid, r));
    else if ('text' in r) toText(r.text);
    else {
      const fit = shares[at].slice(0, Math.max(0, MAX_PAGE_GALLERIES - placed));
      over += shares[at].slice(fit.length).flat().length;
      placed += fit.length;
      const words =
        r.heading?.length === 1 && 'spans' in r.heading[0]
          ? clipAtWord(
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
  const spareLeft: string[] = [];
  let gap = 0;
  let texts = 0;
  let kept = 0;
  let cut = false;
  const pushText = (section: RichText) => {
    sections.push(section);
    gaps.push(gap);
    texts++;
  };
  run: for (let r of laid) {
    // A list that has no room on the page gives back the heading it took (see headedList), which goes on as text.
    if ('widgets' in r && r.took && !sectionsThatFit(r.widgets, MAX_PAGE_WIDGETS - filled.length)) {
      unfilled += r.widgets.length;
      r = { text: [r.took] };
    }
    if ('widgets' in r) {
      // A widget's sections all come, or none: past the most a page is given, a later widget that fits still comes. Its
      // spare sections can stay out for the rest to come, each named in the notes (#6254).
      const fit = sectionsThatFit(r.widgets, MAX_PAGE_WIDGETS - filled.length);
      if (fit) {
        filled.push(...r.widgets.slice(0, fit).map((w) => ({ at: sections.length, ...w })));
        const list = listsOf.get(r.widgets);
        if (list?.paged) paged++;
        if (list?.sticky) sticky++;
        for (const w of r.widgets.slice(fit))
          for (const b of (w.props.body as RichBlock[] | undefined) ?? [])
            if ('spans' in b) spareLeft.push(b.spans.map((x) => x.text).join(''));
      } else unfilled += r.widgets.length;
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
  const lists = (n: number) =>
    `${n === 1 ? 'A list of posts' : `${n} lists of posts`} WordPress filled in where it was shown ${n === 1 ? 'was' : 'were'}`;
  if (unlisted)
    notes.push(
      `${lists(unlisted)} left out: the page could not give ${unlisted === 1 ? 'it a Posts section' : 'them Posts sections'} of its own.`
    );
  if (unlistedHere)
    notes.push(
      `${lists(unlistedHere)} left out: the page already here has no Posts section the import made for ${unlistedHere === 1 ? 'it' : 'them'}.`
    );
  if (paged)
    notes.push(
      `${paged === 1 ? 'Its list of posts shows' : `${paged} of its lists of posts show`} the newest posts in a Posts section, without the pages of older posts the old site linked to.`
    );
  if (sticky)
    notes.push(
      `${sticky === 1 ? 'Its Query Loop put' : `${sticky} of its Query Loops put`} the site’s sticky posts first: its Posts section lists every post by its date.`
    );
  unfilled += overAgain;
  if (unfilled)
    notes.push(
      `${unfilled === 1 ? `A ${p.builder ?? 'Page Builder'} section` : `${unfilled} ${p.builder ?? 'Page Builder'} sections`} past the ${MAX_PAGE_WIDGETS} a page is given ${unfilled === 1 ? 'was' : 'were'} left out.`
    );
  // The links under testimonials that had no room left (#6254), each by its words.
  if (spareLeft.length)
    notes.push(
      `${spareLeft.length === 1 ? 'A link' : `${spareLeft.length} links`} under its testimonials ${spareLeft.length === 1 ? 'was' : 'were'} left out, past the ${MAX_PAGE_WIDGETS} sections a page is given: ${spareLeft.map((t) => `“${t}”`).join(', ')}.`
    );
  // A picture whose link can't be kept is one that opens full size, and says so: never without a word (#5976).
  const wereLinks = sections.flat().filter((b) => pictureLink(b) !== undefined);
  const lost = gallery?.links ? wereLinks.filter((b) => !pictureLink(b)).length : wereLinks.length;
  for (const b of wereLinks) if (!gallery?.links) delete (b as ImageBlock).link;
  const goesTo = pictureLinks(sections.flat()).flatMap((l) => asRead.get(l) ?? []);
  // Each destination a picture can't take there is named, whatever else on the page still goes to it (#6167).
  const staying = new Set(pictureLinks(sections.flat()));
  const gone = linkNotes();
  const dropped = [...unshown, ...[...asRead].flatMap(([now, read]) => (staying.has(now) ? [] : [read]))];
  // With no gallery at all, only an address can be named: never a page's key in the export.
  for (const l of dropped) if (gallery || l.type === 'url') gone.add(gallery?.linkName(l) ?? l.target, 'was dropped from its picture.');
  notes.push(...gone.list());
  if (gallery?.links && lost)
    for (const [ref, problem] of [...filesGone].slice(0, MAX_REASONS_NOTED))
      notes.push(`A file a picture linked to (${ref.length > 80 ? `${ref.slice(0, 80)}…` : ref}) was not brought: ${problem}.`);
  if (lost)
    notes.push(
      gallery?.links
        ? `${lost === 1 ? `A picture in its text was a link, and ${gallery.opens ? 'opens full size instead' : 'no longer is'}` : `${lost} pictures in its text were links, and ${gallery.opens ? 'open full size instead' : 'no longer are'}`}: where ${lost === 1 ? 'it' : 'they'} went could not be kept.`
        : `${lost === 1 ? 'A picture in its text was a link, and no longer is' : `${lost} pictures in its text were links, and no longer are`}: the pictures of the site’s gallery can’t be links.`
    );
  const headed =
    headingMax === null ? { sections, gaps, widgets: filled } : headedSections(sections, gaps, filled, texts, headingMax, notes);
  const sectionsCut = unfilled > 0 || spareLeft.length > 0;
  return { ...headed, pictureLinks: [...goesTo, ...worded], cut: cut || sectionsCut, textCut: cut, sectionsCut };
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
      const words = clipAtWord(
        b.spans
          .map((x) => x.text)
          .join('')
          .replace(/\s+/g, ' '),
        max
      );
      if (words.cut) shortened++;
      if (b.spans.some((x) => x.link)) unlinked++;
      // Its ID goes with it, for the section to take as its anchor (#5967).
      const id = headingId(b);
      const heading: AnchoredHeading = { type: 'h2', spans: [{ text: words.text }], ...(id ? { id } : {}) };
      current = [heading];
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

/** The highest number of a gallery the import named (`n_wpgallery{n}`) on any of the project's pages, 0 with none. */
function galleriesHere(state: ProjectState): number {
  let most = 0;
  for (const page of Object.values(state.pages))
    for (const id of Object.keys(page?.nodes ?? {})) {
      const m = /^n_wpgallery(\d+)$/.exec(id);
      if (m) most = Math.max(most, Number(m[1]));
    }
  return most;
}

/**
 * The part a page's lone picture plays where it is in the page (#6291): the `lead` that opens it under its title, a
 * `story` picture the text under it goes on from without a new heading, or a `supporting` one that closes a part,
 * before a new heading, a section of a block-editor or Page Builder layout, or the page's end.
 */
type PictureRole = 'lead' | 'story' | 'supporting';
function pictureRole(p: Pick<PlannedPage, 'sections' | 'widgets'>, at: number): PictureRole {
  const widgetAt = (i: number) => (p.widgets ?? []).some((w) => w.at === i);
  if (at === 0 && !widgetAt(0)) return 'lead';
  const next = p.sections[at + 1];
  return next && !widgetAt(at + 1) && !isGallerySection(next) && sectionHeading(next).heading === null ? 'story' : 'supporting';
}

/** The style controls a design's gallery offers that a gallery of one picture is shaped with (see loneGalleryStyles). */
type LoneGalleryControls = { shape?: true };

type LoneGalleryStyle = {
  partId: 'grid' | 'image';
  scope: 'base' | 'tablet' | 'desktop';
  property: string;
  value: string | number;
};

/**
 * The styles a gallery of one picture takes for its part in the page (#6291), as an author would set them in the
 * Inspector: a grid of one picture, not one picture in a row made for three. A lead and a story picture span the page's
 * measure as a break in its text, a wide band, the lead's a little taller. A supporting picture keeps to half the
 * measure, so it never outweighs the lead of a page. A portrait is never cut into a band: it keeps an upright shape at
 * every width, at half the measure from tablets up. Phones otherwise keep the design's own shape, the picture already
 * as wide as the text. Each width's styles are its own (tablet stops where desktop starts), and only the controls the
 * design offers are set: without its pictures' shape, a picture still takes its columns. Its section's own
 * space is left alone: a section with styles of its own never shares its space with the one above (as the design's
 * sections of one tone do), so any set here would only add to it.
 */
function loneGalleryStyles(role: PictureRole, portrait: boolean, offered: LoneGalleryControls): LoneGalleryStyle[] {
  const columns = (scope: LoneGalleryStyle['scope'], value: number): LoneGalleryStyle => ({
    partId: 'grid',
    scope,
    property: 'columns',
    value
  });
  const shape = (scope: LoneGalleryStyle['scope'], value: string): LoneGalleryStyle => ({
    partId: 'image',
    scope,
    property: 'aspectRatio',
    value
  });
  // Half the measure from tablets up for a portrait or a supporting picture, the whole of it otherwise.
  const half = portrait || role === 'supporting';
  const out: LoneGalleryStyle[] = [columns('base', 1), ...(half ? [columns('tablet', 2), columns('desktop', 2)] : [])];
  if (!offered.shape) return out;
  if (portrait) out.push(shape('base', '4/5'));
  else if (role === 'supporting') out.push(shape('tablet', '3/2'), shape('desktop', '16/9'));
  else out.push(shape('tablet', '16/9'), shape('desktop', role === 'lead' ? '16/9' : '2/1'));
  return out;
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
  // A heading's ID is its section's anchor, never a part of its text (#5967).
  const text = body.map((b): RichBlock => (headingId(b) === undefined ? b : { type: 'h2', spans: (b as AnchoredHeading).spans }));
  return { ...plan.pageText, ...(heading !== null && Object.hasOwn(plan.pageText, 'heading') ? { heading } : {}), body: text };
}

/** The anchor of an imported page's text section holding `section`: its heading's ID, kept for it (#5967). */
const textSectionAnchor = (plan: PostImportPlan, section: RichText): string | undefined =>
  section[0] && Object.hasOwn(plan.pageText, 'heading') ? headingId(section[0]) : undefined;

/** The characters a block of text holds, as the engine counts them against MAX_RICH_CHARS. */
const blockChars = (b: RichBlock) =>
  spanRuns(b)
    .flat()
    .reduce((m, s) => m + s.text.length, 0);

/**
 * A block of a page's text as text sections can hold it: a list longer than one holds parted between its items (a
 * numbered one counts on from where it was parted), and a paragraph between its words. A single item longer than a
 * section holds is kept whole, and is what cuts the text.
 */
function fitBlock(b: RichBlock): RichBlock[] {
  if (blockChars(b) <= MAX_RICH_CHARS) return [b];
  if (isListBlock(b)) {
    const out: RichBlock[] = [];
    let items: RichSpan[][] = [];
    let chars = 0;
    const first = b.start ?? 1;
    let parted = 0;
    const part = () => {
      const start = first + parted;
      out.push({ ...b, items, ...(b.type === 'ol' && parted && isListStart(start) ? { start } : {}) });
      parted += items.length;
    };
    for (const item of b.items) {
      const n = item.reduce((m, s) => m + s.text.length, 0);
      if (items.length && chars + n > MAX_RICH_CHARS) {
        part();
        items = [];
        chars = 0;
      }
      items.push(item);
      chars += n;
    }
    if (items.length) part();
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
 * The whole address each old address of `plan`'s site had, for a site installed in a folder (`home`): what it is on the
 * website depends on the folder the website is published in, which the author may only set, or change, later (#5961).
 * `oldUrl` is what its redirect carries of it, empty for a site at its host's root.
 */
export function oldUrlsOf(plan: Pick<PostImportPlan, 'source' | 'mount'>) {
  const siteKey = plan.source.kind === 'wordpress' ? plan.source.siteKey : undefined;
  const home = (siteKey && homeOf(siteKey)) || '';
  const inFolder = !!home;
  const origin = inFolder ? new URL(siteKey!).origin : '';
  const written = (path: string) => `${origin}${path.replace(/%/g, '%25')}`;
  // The post's or page's own (`path`) as the old site spelled it; any other, with no folder to add, in the old site's
  // folder as that site spelled it. Left off should it not read back as `from`, which is kept without it as any other
  // old address is.
  const oldUrl = (from: string, path?: string) => {
    const reads = (url: string) => lower(oldUrlUnder(plan.mount, url) ?? '') === lower(from);
    if (inFolder && path && reads(written(path))) return { oldUrl: written(path) };
    const under = from.toLowerCase().startsWith(`${home.toLowerCase()}/`);
    const url = written(!plan.mount && under ? `${home}${from.slice(home.length)}` : `${plan.mount}${from}`);
    return inFolder && reads(url) ? { oldUrl: url } : {};
  };
  return { home, inFolder, written, oldUrl };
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
  {
    addToNavigation = false,
    site: now,
    shownFields = []
  }: {
    addToNavigation?: boolean;
    site?: ProjectState['site'];
    /**
     * Into a collection of records (#6142), the ticked custom fields the import adds that its entries' pages and index
     * cards show, by meta key: every other it adds is kept for the editor alone. Importing a field is no consent to
     * publish it.
     */
    shownFields?: readonly string[];
  } = {}
): EditOperation[] {
  const ops: EditOperation[] = assets.map((asset) => ({ type: 'asset.add', asset }) as EditOperation);
  const { home, inFolder, written, oldUrl } = oldUrlsOf(plan);
  /**
   * An old address that only the folder the website is published in now, if any, keeps it from: kept set aside
   * (SiteRedirect.oldUrl), so it works once the website is published where it can. While no Public URL says which folder
   * that is, so is one the website has something at, or that is already the address of what it leads to, as the
   * website's own addresses move with the folder. One that two of them had goes to neither, as no old address does.
   */
  const asides: EditOperation[] = [];
  type AsideTarget = { pageId: string } | { entryId: string } | { to: string; archiveOf?: string };
  const claims = new Map<string, number>();
  for (const p of [...plan.pages, ...plan.posts]) if (p.oldPath) claims.set(lower(p.oldPath), (claims.get(lower(p.oldPath)) ?? 0) + 1);
  const aside = (path: string | undefined, target: AsideTarget) => {
    if (!inFolder || !path || (claims.get(lower(path)) ?? 0) > 1) return;
    // Matched in lowercase alone, so the folder's length is the length cut from the path.
    const under = path.toLowerCase().startsWith(`${home.toLowerCase()}/`) ? path.slice(0, home.length) : '';
    const rest = path.slice(under.length);
    const canBe = (at: string) => !redirectSourceProblem(at) && lower(normalizeOldAddress(at)) === lower(at);
    // In the old site's folder, or at the domain's root, where that folder is part of it.
    if (!canBe(rest) && !canBe(lower(path))) return;
    const now = onWebsite(plan.mount, path);
    const fits = now !== null && canBe(now);
    const url = written(`${under}${normalizeOldAddress(rest)}`);
    if ((fits && !plan.unplaced) || oldUrlPath(url) === null) return;
    asides.push({ type: 'redirect.add', from: url, oldUrl: url, ...target } as EditOperation);
  };
  // A link to a file (#3876) opens or downloads it from the library, as it did on the old site, at the page it named
  // (#6192); one the import could not add goes where it went before, to the old site, or is its words alone when it had
  // no address there.
  const byKey = new Map(plan.media.map((m) => [m.key, m]));
  const fileLink = (l: LinkValue): LinkValue => {
    if (l.type !== 'document') return l;
    const id = assetIds.get(l.target);
    if (id) return { ...l, target: id };
    return fileFallback(l, byKey.get(l.target)?.fallback);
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
  // The fields changed to the kind the export says (#6144): each entry's value taken out first, as the field's new kind
  // can't hold it, and put back as the same value of that kind once it is changed; the posts updated after bring theirs.
  const changes = plan.customFields?.changes ?? [];
  const changedValues = (value: (c: FieldChange, entryId: string) => unknown) => {
    const byEntry = new Map<string, Record<string, unknown>>();
    for (const ch of changes)
      for (const entryId of Object.keys(ch.values)) byEntry.set(entryId, { ...byEntry.get(entryId), [ch.name]: value(ch, entryId) });
    return [...byEntry].map(
      ([entryId, values]) => ({ type: 'entry.update', collectionId: plan.collection.id, entryId, values }) as EditOperation
    );
  };
  // A field the author made that the posts fill by its name, saying nothing of where it came from, takes the key's note
  // (#6144): a later import knows it by that, whatever kind it then says the key is.
  const existingFields = plan.customFields?.existing ?? {};
  const unnoted = new Set(plan.customFields?.unnoted);
  const noted = (plan.customFields?.offers ?? []).filter(
    (o) => unnoted.has(o.key) && plan.posts.some((p) => p.values && Object.hasOwn(p.values, o.name))
  );
  const fields =
    added.length || changes.length || noted.length
      ? {
          fields: {
            ...existingFields,
            ...Object.fromEntries(
              noted.map((o) => [o.name, { ...(existingFields[o.name] as Record<string, unknown>), description: offerNote(o) }])
            ),
            ...Object.fromEntries(changes.map((ch) => [ch.name, ch.schema])),
            ...Object.fromEntries(added.map((o) => [o.name, customFieldSchema(o)]))
          }
        }
      : {};
  // Into records (#6142), a field the import adds is on the entries' pages and index cards only when chosen to be: the
  // rest stay in the editor. The collection's own fields stay as its layout shows them.
  const shown = new Set(shownFields);
  const hidden = new Set(c.records ? added.filter((o) => !shown.has(o.key)).map((o) => o.name) : []);
  const after = (fields.fields ?? existingFields) as Record<string, CollectionFieldSchema>;
  const visible = Object.keys(after).filter((n) => !hidden.has(n));
  // Cards the collection chose the facts of take those shown, while they have room for them.
  const chosenCards = c.records?.cardFields;
  const cards = chosenCards
    ? [
        ...chosenCards,
        ...chosenCardFields(
          after,
          added.filter((o) => shown.has(o.key)).map((o) => o.name)
        )
      ].slice(0, RECORD_CARD_FACTS)
    : hidden.size
      ? chosenCardFields(after, visible).slice(0, RECORD_CARD_FACTS)
      : null;
  const kept = c.records
    ? {
        ...(c.records.follows && hidden.size ? { layoutFields: visible } : {}),
        ...(cards && cards.length !== (chosenCards?.length ?? -1) ? { cardFields: cards } : {})
      }
    : {};
  if (c.create)
    ops.push({
      type: 'collection.create',
      collectionId: c.id,
      // One made for a custom post type (#6142) is a collection of records named for it, where its posts were.
      ...(c.forType
        ? { name: c.name, kind: 'structured', route: c.route, ...(c.forType.singularName ? { singularName: c.forType.singularName } : {}) }
        : {}),
      ...(plan.taxonomies ? { taxonomies: plan.taxonomies } : {}),
      ...fields,
      ...kept,
      ...(addToNavigation ? { addToNavigation } : {})
    } as EditOperation);
  else if (plan.taxonomies || added.length || changes.length || noted.length) {
    ops.push(...changedValues(() => null));
    ops.push({
      type: 'collection.update',
      collectionId: c.id,
      ...(plan.taxonomies ? { taxonomies: plan.taxonomies } : {}),
      ...fields,
      ...kept
    } as EditOperation);
    ops.push(...changedValues((ch, entryId) => ch.values[entryId]));
  }
  // Each language's collection the posts go to (#6313): one the import makes, linked to this one as its version in that
  // language, with this one's fields and its groupings holding the terms its posts are filed under; one already here
  // takes the terms and fields its posts bring that it hasn't.
  const allFields = { ...(plan.customFields?.existing ?? {}), ...('fields' in fields ? fields.fields : {}) };
  for (const e of plan.editions?.editions ?? []) {
    const filed = plan.posts.filter((p) => p.collectionId === e.id);
    if (!filed.length) continue;
    const used = new Map<string, Set<string>>();
    // Every grouping a post names, with no term too, which the engine reads in its collection.
    for (const p of filed)
      for (const [tax, ids] of Object.entries(p.terms)) {
        const set = used.get(tax) ?? used.set(tax, new Set()).get(tax)!;
        for (const id of ids ?? []) set.add(id);
      }
    const valued = Object.keys(allFields).filter((k) => filed.some((p) => p.values && Object.hasOwn(p.values, k)));
    if (e.create) {
      ops.push({
        type: 'collection.create',
        collectionId: e.id,
        name: e.name,
        route: e.route,
        language: e.language,
        linkTranslationTo: c.id,
        taxonomies: editionTaxonomies(plan.editions!.taxonomies, used),
        ...(Object.keys(allFields).length ? { fields: allFields } : {})
      } as EditOperation);
      continue;
    }
    const own = e.own ?? { taxonomies: {}, fields: {} };
    const taxonomies = withTermsUsed(own.taxonomies, plan.editions!.taxonomies, used);
    const missing = valued.filter((k) => !Object.hasOwn(own.fields, k));
    if (taxonomies || missing.length)
      ops.push({
        type: 'collection.update',
        collectionId: e.id,
        ...(taxonomies ? { taxonomies } : {}),
        ...(missing.length ? { fields: { ...own.fields, ...Object.fromEntries(missing.map((k) => [k, allFields[k]])) } } : {})
      } as EditOperation);
  }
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
        ...(p.heroFirst || p.intro ? {} : { layoutId: 'intro' }),
        ...(p.draft ? { draft: true } : {}),
        ...(p.language ? { language: p.language } : {}),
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
        ...(p.language ? { language: p.language } : {}),
        ...(p.intoHome.removes
          ? {
              description: '',
              seoTitle: '',
              socialTitle: '',
              socialDescription: '',
              noindex: false,
              nofollow: false,
              searchHidden: false,
              canonical: '',
              socialImage: null
            }
          : {}),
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
        ...(p.language ? { language: p.language } : {}),
        description: '',
        socialTitle: '',
        socialDescription: '',
        ...seo,
        ...(p.liveAddress ? { liveAddress: true } : {})
      } as EditOperation);
      for (const nodeId of p.replaces.rootIds) ops.push({ type: 'node.remove', owner, nodeId } as EditOperation);
      if (p.replaces.intro)
        ops.push({ type: 'node.insert', owner, componentId: PAGE_INTRO_SECTION, props: p.replaces.intro } as EditOperation);
    } else {
      if (Object.keys(seo).length) ops.push({ type: 'page.update', pageId: p.pageId, ...seo } as EditOperation);
      if (p.intro)
        ops.push({
          type: 'node.insert',
          owner: { kind: 'page', id: p.pageId },
          componentId: PAGE_INTRO_SECTION,
          props: p.intro
        } as EditOperation);
    }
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
        value: p.heading ?? p.title
      } as EditOperation);
  }
  // The pages a translation plugin made versions of each other (#6173), linked once each is made and in its language:
  // the review checked the sets against the pages here, and planned none when the author unticked them.
  for (const l of plan.translations?.links ?? [])
    ops.push({ type: 'page.update', pageId: l.pageId, linkTranslationTo: l.to } as EditOperation);
  const body = (p: PlannedPost): RichText =>
    cleanBlocks(
      withListStarts(files(p.body)).flatMap((b): RichBlock[] => {
        if (!isImageBlock(b)) return [b];
        const id = assetIds.get(b.assetId);
        return id ? [{ ...b, assetId: id }] : [];
      })
    );
  // A new post's link to another entry the import makes (#6136) is set once every entry it may go to exists.
  // A list's rows (#6204) are set with it.
  const linksEntry = (v: unknown) => fieldLinkValues(v).some((l) => l.type === 'entry');
  const valuesOf = (p: PlannedPost, later: boolean) => {
    const out = Object.fromEntries(Object.entries(p.values ?? {}).filter(([, v]) => linksEntry(v) === later));
    return Object.keys(out).length ? out : undefined;
  };
  for (const p of plan.posts) {
    if (p.existing) continue;
    const featured = p.featured ? assetIds.get(p.featured) : undefined;
    const socialImage = p.socialImage ? assetIds.get(p.socialImage) : undefined;
    const values = valuesOf(p, false);
    ops.push({
      type: 'entry.create',
      collectionId: p.collectionId ?? c.id,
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
      ...(values ? { values } : {}),
      ...(p.linksEntries ? {} : { body: body(p) }),
      ...seoFields(p.seo),
      ...(socialImage ? { socialImage } : {}),
      ...(p.redirectFrom && !inFolder ? { redirectFrom: p.redirectFrom } : {}),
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
        collectionId: p.collectionId ?? c.id,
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
    } else {
      const values = valuesOf(p, true);
      if (p.linksEntries || values)
        ops.push({
          type: 'entry.update',
          collectionId: p.collectionId ?? c.id,
          entryId: p.entryId,
          ...(p.linksEntries ? { body: body(p) } : {}),
          ...(values ? { values } : {})
        } as EditOperation);
    }
  }
  // The posts a translation plugin made versions of each other, each in its language's collection (#6313), linked once
  // every one is made: the review checked the sets against the posts here.
  for (const l of plan.editions?.links ?? [])
    ops.push({ type: 'entry.update', collectionId: l.collectionId, entryId: l.entryId, linkTranslationTo: l.to } as EditOperation);
  // The pages' text once every entry it may link to exists, a new page's galleries between its text sections (#2230).
  // A new page's galleries are named across the whole import, after those the project has (see galleriesBefore).
  let galleries = plan.galleriesBefore ?? 0;
  for (const p of pages) {
    const owner = { kind: 'page', id: p.pageId };
    let texts = 0;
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
        const nodeId = importedTextNodeId(texts++);
        ops.push({
          type: 'node.insert',
          newNodeId: nodeId,
          owner,
          componentId: PAGE_TEXT_SECTION,
          props: textSectionProps(plan, files(body))
        } as EditOperation);
        // The ID its heading had, which links to it name (#5967).
        const anchor = textSectionAnchor(plan, body);
        if (anchor) ops.push({ type: 'node.setContent', owner, nodeId, field: 'anchor', value: anchor } as EditOperation);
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
        if (!id || !isImageBlock(b)) return [];
        // The link it was (#5976); one that could not be kept opens the picture, or goes nowhere in a design whose
        // pictures don't open, whatever its own pictures do.
        const was = pictureLink(b);
        const link = was && fileLink(was);
        const lost = gallery?.opens ? { action: 'image' } : { link: { type: 'none', target: '' } };
        const click = link && link.type !== 'none' ? { action: 'link', link } : was !== undefined ? lost : {};
        return [{ image: { assetId: id, alt: b.alt }, ...(gallery?.captions && b.caption ? { caption: b.caption } : {}), ...click }];
      });
      if (gallery && images.length && images.length >= gallery.min) {
        const nodeId = importedGalleryNodeId(galleries++);
        ops.push({
          type: 'node.insert',
          newNodeId: nodeId,
          owner,
          componentId: PAGE_GALLERY_SECTION,
          props: { ...gallery.props, ...(heading !== null ? { heading } : {}), images }
        } as EditOperation);
        // One picture is no grid of pictures: it takes the shape of its place in the page (#6291).
        const lone = images.length === 1 ? assets.find((a) => a.id === images[0].image.assetId) : undefined;
        if (gallery.shapes && images.length === 1)
          for (const style of loneGalleryStyles(
            pictureRole(p, at),
            !!lone?.height && !!lone.width && lone.height > lone.width,
            gallery.shapes
          ))
            ops.push({ type: 'node.setStyle', owner, nodeId, ...style } as EditOperation);
      } else carried = heading;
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
  for (const p of pages)
    if (p.redirectFrom)
      ops.push({ type: 'redirect.add', from: p.redirectFrom, pageId: p.pageId, ...oldUrl(p.redirectFrom, p.oldPath) } as EditOperation);
  for (const p of plan.posts)
    for (const from of p.addressRedirects ?? [])
      ops.push({ type: 'redirect.add', from, entryId: p.entryId, ...oldUrl(from) } as EditOperation);
  // The address a post or page already here has at the source now, which nothing sent on to it before; and a new post's
  // own from a site in a folder, whose whole address goes with it.
  for (const p of plan.posts)
    if (p.redirectFrom && (p.existing || inFolder))
      ops.push({ type: 'redirect.add', from: p.redirectFrom, entryId: p.entryId, ...oldUrl(p.redirectFrom, p.oldPath) } as EditOperation);
  for (const p of pagesHere)
    if (p.redirectFrom)
      ops.push({ type: 'redirect.add', from: p.redirectFrom, pageId: p.pageId, ...oldUrl(p.redirectFrom, p.oldPath) } as EditOperation);
  // Each the collection's own, so it follows the collection's moves, even before its archive is there: a language's
  // (#6313) when its posts alone bring it.
  for (const r of plan.archiveRedirects)
    ops.push({ type: 'redirect.add', from: r.from, to: r.to, archiveOf: r.archiveOf ?? c.id, ...oldUrl(r.from) } as EditOperation);
  for (const p of [...pages, ...pagesHere]) if (p.lostAddress) aside(p.oldPath, { pageId: p.pageId });
  for (const p of plan.posts) if (p.lostAddress || (!p.existing && !p.redirectFrom)) aside(p.oldPath, { entryId: p.entryId });
  for (const r of plan.archiveAsides ?? []) aside(r.from, { to: r.to, archiveOf: r.archiveOf ?? c.id });
  if (plan.feedRedirect?.lost) aside(plan.feedRedirect.from, { to: RSS_HREF });
  ops.push(...asides);
  // The old site's feed, to the website's: left out of the website until it has its feed (see resolveRedirects).
  if (plan.feedRedirect && !plan.feedRedirect.lost)
    ops.push({
      type: 'redirect.add',
      from: plan.feedRedirect.from,
      to: RSS_HREF,
      ...oldUrl(plan.feedRedirect.from)
    } as EditOperation);
  return ops;
}

/**
 * The groupings of a language's collection the import makes (#6313): those of the collection imported into, `all`, each
 * with only the terms its posts are filed under (`used`, by grouping).
 */
function editionTaxonomies(
  all: Record<string, CollectionTaxonomy>,
  used: ReadonlyMap<string, ReadonlySet<string>>
): Record<string, CollectionTaxonomy> {
  return Object.fromEntries(
    Object.entries(all).map(([tax, t]) => [
      tax,
      { ...t, terms: Object.fromEntries(Object.entries(t.terms).filter(([id]) => used.get(tax)?.has(id))) }
    ])
  );
}

/**
 * The groupings of a language's collection already here (`own`) with the terms its posts are filed under (`used`) that
 * it hasn't, as the collection imported into has them (`all`): null when it has every one.
 */
function withTermsUsed(
  own: Record<string, CollectionTaxonomy>,
  all: Record<string, CollectionTaxonomy>,
  used: ReadonlyMap<string, ReadonlySet<string>>
): Record<string, CollectionTaxonomy> | null {
  let changed = false;
  const out = structuredClone(own);
  for (const [tax, ids] of used) {
    const from = Object.hasOwn(all, tax) ? all[tax] : undefined;
    if (!from) continue;
    if (!Object.hasOwn(out, tax)) {
      out[tax] = { ...from, terms: {} };
      changed = true;
    }
    const into = out[tax];
    for (const id of ids) {
      if (Object.hasOwn(into.terms, id) || !Object.hasOwn(from.terms, id)) continue;
      into.terms[id] = { ...from.terms[id] };
      changed = true;
    }
  }
  return changed ? out : null;
}

/**
 * What an export with nothing to import says of the post types its menus link to that it has none of (#6203), as the
 * review that would list them is never shown: empty when there are none.
 */
function absentOnly(source: ParsedSource): string {
  const types = absentTypes(
    (source.menus ?? []).flatMap((m) => m.items.map((it) => (it.target.kind === 'lost' ? it.target.absentType : undefined)))
  );
  return types.length ? absentTypesOnly(types) : '';
}
