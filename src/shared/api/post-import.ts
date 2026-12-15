/** Importing posts and pages from another site: the preview and the choices made about it. Part of `@shared/api`. */
import type { DraftLinkNotes } from '../kept-page-notes';

/**
 * Where posts are imported from (#399): a WordPress site (its export, .xml, a database dump, or a backup of it:
 * Duplicator's .zip, All-in-One WP Migration's .wpress), a folder of Markdown posts, or a plain static website's
 * folder, whose pages alone are imported (#4562).
 */
export type PostImportKind = 'wordpress' | 'markdown' | 'static-site' | 'web-page';

/**
 * The steps of an import's read, in the order a read takes them (#3691): a reader skips those it has no use for, and
 * never goes back to one. `file`: bytes of the file read; `archive`: bytes of a backup walked past, header by header
 * (#3703); `folder`: files and folders looked through; `parse`: characters of the export's XML read; `database`: bytes
 * of a backup's database read, over both its reads; `files`: post files read; `index`: entries sorted out before their
 * posts are read; `items`: posts and pages read; `pictures`: the pictures the posts show, looked for.
 */
export const POST_READ_PHASES = [
  'file',
  'archive',
  'folder',
  'parse',
  'database',
  'keep',
  'files',
  'index',
  'items',
  'pictures',
  'download'
] as const;

/** How far an import's read has got (#3691): the step it is on, and how much of it is done, out of `total` when known. */
export interface PostReadProgress {
  phase: (typeof POST_READ_PHASES)[number];
  done: number;
  total?: number;
}

/**
 * A `posts:readProgress` event: read `requestId` (the one reviewContentImport was given, or the review being read again)
 * of the file or folder `name` reports how far it has got, or with null that its reading is over and its review is
 * being prepared.
 */
export interface PostReadProgressEvent {
  requestId: string;
  name: string;
  /** What it reads as (absent: what the read was asked for as): Import tells it only once the file is looked at (#3695). */
  kind?: PostImportKind;
  progress: PostReadProgress | null;
}

/** One post as the import's review shows it, before anything is imported. */
export interface PostImportPreviewPost {
  title: string;
  /** Where it came from: its file, or its title in the export. */
  from: string;
  date: string;
  /** The source gave no date: `date` is the day it was reviewed. */
  dateAssigned?: boolean;
  /** For one already here: as updating leaves it (#2276), `draftHere` as it is now, which skipping leaves it. */
  draft: boolean;
  draftHere?: boolean;
  /** Why it arrives as a draft. */
  draftReason?: string;
  /** A WordPress post published on the old site, with or without a password. */
  wasLive?: true;
  /** How many comments readers could see under it on the old WordPress site (#6284), none of which come in. Absent for none. */
  comments?: number;
  route: string;
  /** The slug it had, when it takes a numbered one because its address is taken. */
  wantedSlug?: string;
  /** The old address kept working for it: for one already here, only when it is updated (#2276). */
  redirectFrom?: string;
  /** The old addresses its settings give (a Markdown post's: #2130), sent on to it. */
  addressRedirects?: string[];
  /** It was imported before (#1519): skipped, or updated in place. `unread`: its text could not be read, so it is only ever skipped. */
  existing?: boolean;
  unread?: boolean;
  /** For one already here: its entry's ID, which names it among the posts kept as they are (PostImportChoices.keepPosts, #5708). */
  key?: string;
  /** For one already here: what updating it would change (#5708), none when it is the same as the source's. */
  differs?: PostImportDifference[];
  /** For one already here that differs: it beside the source's version, to compare (#5708). */
  compare?: PostImportComparison;
  pictures: number;
  categories: string[];
  tags: string[];
  /** Its terms of the collection's other groupings a WordPress site's own taxonomies fill (#6153), by grouping. Absent for none. */
  groupings?: PostImportGroupingTerms[];
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/**
 * What updating a post already here would change of it (#5708): its title, text, excerpt, dates, whether it is
 * published, its categories or tags, its terms of the groupings a WordPress site's own taxonomies fill (#6153), its
 * pictures, byline, custom fields or search settings, or the old addresses kept working for it. The project keeps no copy of what an earlier import brought, so none says which side changed.
 */
export type PostImportDifference =
  | 'title'
  | 'text'
  | 'excerpt'
  | 'date'
  | 'status'
  | 'categories'
  | 'tags'
  | 'groupings'
  | 'pictures'
  | 'byline'
  | 'fields'
  | 'search'
  | 'addresses';

/**
 * A post already here beside the source's version of it (#5708), as the review shows them: each short value that
 * differs (`fields`), then each run of paragraphs that differs, in order, the project's (`here`) and the source's
 * (`incoming`). `same`: a run whose words are the same, only their formatting or links differ. `more`: how many more
 * paragraphs differ than those shown, left out to keep the review short; `cut`: some shown are cut short.
 */
export interface PostImportComparison {
  /** A side that is '' has no value, unless `blank` says it is empty text (#6226). */
  fields: Array<{ label: string; here: string; incoming: string; blank?: { here?: true; incoming?: true } }>;
  runs: Array<{ here: string[]; incoming: string[]; same?: true }>;
  more?: number;
  cut?: true;
  /**
   * Where custom fields differ (#6226): how many others the update writes are the same (`same`), and how many the entry
   * has that the update leaves as they are (`left`), which the review counts instead of listing; and how many more
   * differ than the rows shown (`more`), left for the whole comparison.
   */
  customFields?: { same: number; left: number; more?: number };
}

/** Terms of one grouping a WordPress site's own taxonomy fills (#6153), by name, under the grouping's name. */
export interface PostImportGroupingTerms {
  label: string;
  terms: string[];
}

/** A WordPress page as the import brings it (#1847): a page of the site at `route`. */
export interface PostImportPreviewPage {
  title: string;
  /** Its title in the export. */
  from: string;
  route: string;
  /** For one already here: as updating leaves it (#2276), `draftHere` as it is now, which skipping leaves it. */
  draft: boolean;
  draftHere?: boolean;
  /** Why a page published at the source arrives as a draft. */
  draftReason?: string;
  /** How many comments readers could see under it on the old site, as a post's. */
  comments?: number;
  /** The address it had on the old site. */
  oldPath?: string;
  /** That old address, which `route` is not, kept working: it sends visitors to `route`. */
  redirectFrom?: string;
  /** That old address can't keep working (a note says why). */
  lostAddress?: string;
  /**
   * It was imported before and is still in the project: skipped, or updated in place (#2276). `unread`: its text could
   * not be read, and `kept`: it is the Home page, which the export has as a draft; either way it is only ever skipped.
   */
  existing?: boolean;
  unread?: boolean;
  kept?: boolean;
  /** For one already here: its ID, which names it among the pages kept as they are (PostImportChoices.keepPages, #6213). */
  key?: string;
  /** For one already here: what updating it would change (#6213), none when it is the same as the source's. */
  differs?: PostImportDifference[];
  /** For one already here that differs: it beside the source's version, to compare (#6213). */
  compare?: PostImportComparison;
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/**
 * What a WordPress menu would make of the shared header's or footer's menu (#3706): how many links it puts there, how
 * many of them a menu that holds fewer levels shows a level up (`flattened`), how many labels are shortened to fit,
 * and for the header whether it stops following the Pages order (`ownOrder`); or why it can't go there. `creates`: the
 * language has no version of the part yet, so the import makes one, a copy of the one its pages show, with these links
 * (#6312).
 */
export type PostImportMenuPart =
  { links: number; flattened?: number; shortened?: number; ownOrder?: true; creates?: true } | { refused: string };

/** What putting a WordPress menu in one language's own header or footer does (#6312), shown on its pages alone. */
export interface PostImportMenuLanguage {
  language: string;
  header: PostImportMenuPart;
  footer: PostImportMenuPart;
}

/**
 * A WordPress navigation menu an import can bring (#3706): its name, the theme locations it filled (a database dump
 * says; an export never does), the part of the site those suggest, its links in order with their depth in it, and each
 * left out with why. `header` and `footer` say what replacing that menu with it does, in every language without its own
 * version of that part; `languages`, in each other language the site has after the import (#6312).
 */
export interface PostImportMenu {
  id: string;
  name: string;
  locations: string[];
  suggested?: 'header' | 'footer';
  /** The one of `languages` most of the posts and pages it links to are in (#6312): the one to offer it for first. */
  language?: string;
  /**
   * Each link, with `to` where one that stays goes on the website (#6220): a page's or entry's route, or its address.
   * `absentType`: one left out because it went to an item of that post type, which the export has none of (#6203).
   */
  items: Array<{ label: string; depth: number; newTab?: true; left?: string; to?: string; absentType?: string }>;
  header: PostImportMenuPart;
  footer: PostImportMenuPart;
  languages?: PostImportMenuLanguage[];
  /**
   * Its links to pages of the old site's WooCommerce shop (#6177), which are left out unless the author keeps them going
   * to the shop (PostImportChoices.menus.store): each one's label and address there, and the menu as it is with them kept.
   */
  store?: {
    links: Array<{ label: string; url: string }>;
    items: PostImportMenu['items'];
    header: PostImportMenuPart;
    footer: PostImportMenuPart;
    languages?: PostImportMenuLanguage[];
  };
}

/** An old site's address the imported text still links to (see PostImportPreview.oldSiteLinks). */
export interface PostImportOldSiteLink {
  url: string;
  /** How many posts link to it, and how many pages. */
  posts: number;
  pages?: number;
  /** Where the import keeps it working: an old category's or tag's archive, or with `post` a post's new address. */
  to?: string;
  post?: true;
  /** `to` is not there yet: no published post is filed under the term, or the post is a draft. */
  pending?: true;
  /** `to` is an archive's, from an address in a folder the import guessed (#6294): the old site may not have had it. */
  unverified?: true;
}

/** A setting of the old site an import can bring (#3705): its name, tagline, language, site icon and logo. */
export type PostImportSettingKey = 'name' | 'tagline' | 'language' | 'icon' | 'logo';

export const POST_IMPORT_SETTING_KEYS: readonly PostImportSettingKey[] = ['name', 'tagline', 'language', 'icon', 'logo'];

/**
 * A setting of the old site the import can bring (#3705): what it would be (`value`; a picture by its file's name) and
 * what the project has now (`now`; empty for none), and whether this review brings it. `same`: the project has it
 * already. `problem`: why it can't come as it is (a picture not found says why, and comes once it is downloaded).
 */
export interface PostImportSetting {
  key: PostImportSettingKey;
  value: string;
  now: string;
  chosen: boolean;
  same?: true;
  problem?: string;
}

/** What importing the chosen posts would do: shown to the author, who imports them or not (see commitPostImport). */
/** A place a picture left out of a posts import goes, or a place linking to a file it does not import. */
export interface PostImportMissing {
  post: string;
  ref: string;
  problem: string;
  notFound?: true;
  file?: true;
  featured?: true;
  /** On a file's row, which file it is: two places linking one file share it, two files of one name don't (#6194). */
  picture?: string;
  /** On a file's row, which post or page links it: two may share a title. */
  item?: string;
  /** On a file's row: Assets would refuse it too, as it is not a kind it takes, or is larger than it takes (#6194). */
  unaddable?: 'type' | 'size';
}

/** A custom field a WordPress import offers to bring (#3879): see PostImportPreview.customFields. */
export interface PostImportCustomField {
  key: string;
  name: string;
  label: string;
  /** The kind of field it fills: the collection's own field's kind, when it has the field already. */
  type: PostImportFieldKind;
  count: number;
  chosen: boolean;
  existing?: true;
  /**
   * The field is a list (#6204): some post keeps the key more than once in WordPress, or an earlier import made a list
   * for it. Each post's values are its rows, in order, each of `type`.
   */
  list?: true;
  /**
   * Some posts keep the key more than once, but it fills a field of one value an earlier import made (#6204): only each
   * post's first value comes in. `posts` keep it more than once, with `extra` values after their first in all; `example`
   * is the first such post's values.
   */
  firstOnly?: { posts: number; extra: number; example: string[] };
  /**
   * The choice field an earlier import made for this key takes this export's ACF labels and the choices it lacks
   * (#6205), whether the posts already here are updated or not.
   */
  relabel?: true;
  /**
   * The field an earlier import made for this key is another kind than this export says it is (#6144): ACF says so
   * (`acf`), or some of its values aren't of the field's kind. `kind` is the export's; `own` the field's kind and `field`
   * its label, as the project has them. While
   * the field is ticked, `conversion` says what changing it to the export's kind does: chosen with
   * PostImportChoices.convertFields, and `chosen` here once it is, when nothing `blocked` it. Not chosen, the field keeps
   * its kind and the values that aren't of it are left out.
   */
  conflict?: {
    kind: PostImportFieldKind;
    own: PostImportFieldKind;
    acf?: true;
    field: string;
    conversion?: {
      chosen: boolean;
      blocked?: string;
      /** How many entries have a value in it, each changed to the same value of the new kind; the first, as it changes. */
      values: number;
      example?: { from: string; to: string };
      /** How many entries with no value in it would show another default. */
      unset: number;
      /** What else of the collection reads the field and follows its new kind, as the review names each. */
      uses?: string[];
    };
  };
  /**
   * Every value is a plain number, and they name the old site's posts and pages by their WordPress IDs (#6146): read as
   * links to them when `chosen` (PostImportChoices.linkFields), each going to the post or page it names on the new
   * site. `found` values name one the import brings or the project has, and `unfound` name none: of those, `types` are
   * the old site's types of the ones the import doesn't bring, and `examples` the first few values. `fixed`: the field
   * an earlier import made of the key is a link to the posts its values name, which they go on filling whatever is chosen.
   */
  ids?: { chosen: boolean; fixed?: true; found: number; unfound: number; types: string[]; examples: string[] };
  /**
   * The first few different values its posts keep, as the export has them (#6151): what the review shows beside the field
   * for the author to recognise it by, before ticking it.
   */
  values: string[];
}

/**
 * A post as the review shows it in a sample of the ticked custom fields (#6146): each field it has a value for, by meta
 * key, each value as a new import brings it (its words, or for a link to a post, page or index, that one's title `to`),
 * and what became of the rest.
 */
export interface PostImportFieldSample {
  title: string;
  fields: Array<{ key: string; values: Array<{ text: string; to?: string }>; notes?: string[] }>;
}

/** The kinds of field a WordPress import's custom fields become (#3879): a choice where ACF offers one (#6205). */
export type PostImportFieldKind = 'string' | 'number' | 'boolean' | 'date' | 'link' | 'enum';

export interface PostImportPreview {
  /** Names this review: only it can be imported, and only once. */
  id: string;
  kind: PostImportKind;
  /** The chosen file or folder's name. */
  source: string;
  /** Read from a backup of the whole site (Duplicator’s, #3704, or All-in-One WP Migration’s, #3703) rather than its export: the review calls it so. */
  backup?: true;
  /** The old site's address, when the export says. */
  site?: string;
  /** The WordPress site was read from a database dump (`.sql`, `.sql.gz`) rather than an export (#3701). */
  dump?: true;
  /** How the source's text was read, when some of its letters may have come out wrong (#5582): shown with where it is from. */
  readNote?: string;
  /**
   * A WordPress export's post types the import can bring as posts (#2132): `post` and the site's custom types, each with
   * how many there are to bring and whether this review brings them. The author chooses again with refreshPostImport.
   */
  postTypes?: Array<{
    type: string;
    count: number;
    chosen: boolean;
    /**
     * Where its items were addressed on the old site, when the source gave no evidence of it (#6154): a database dump
     * whose rewrite rules name no base for the type. `base` (`blog/tribe_events`) is WordPress's guess for a type
     * registered as most are until the author `confirmed` it, or another, with PostImportChoices.typeBases. Until then
     * its posts' old addresses are unverified, and the import keeps none of them working.
     */
    address?: { base: string; confirmed: boolean };
  }>;
  /**
   * Its post types are still to be chosen, and that is all that stops it (#6143): the review offers them as a choice,
   * with `problems` holding only the prompt to choose, rather than as a failure.
   */
  chooseTypes?: true;
  /**
   * A WordPress export's custom fields (#3879): each plain value its posts keep in their meta that is no plugin's or
   * WordPress's own, by its meta `key`, with the collection field it becomes (`name`, `label`, `type`; `existing` when the
   * collection has it already), how many posts have it and whether this review brings it. The author chooses again with
   * refreshPostImport.
   */
  customFields?: PostImportCustomField[];
  /**
   * A few of the new posts that bring the ticked custom fields (#6146), chosen so that between them they have values for
   * as many of the fields as they can (#6151), in the export's order: what the fields would hold, for the author to check before importing.
   */
  customFieldSample?: PostImportFieldSample[];
  /**
   * The collection the posts go into: made by the import when `create`. `records`: it holds records rather than
   * articles (#6142), so the custom fields the import adds stay off its pages and index cards unless chosen to show
   * (PostImportChoices.shownFields); `edited` when its layout has been edited, and shows only the fields placed in it.
   * `forType`: made for the posts of that custom post type, chosen with PostImportChoices.into in place of `from`, the
   * collection the review was opened for.
   */
  collection: {
    id: string;
    name: string;
    route: string;
    create: boolean;
    records?: { edited?: true };
    forType?: { type: string; from: string };
  };
  posts: PostImportPreviewPost[];
  /** A WordPress export's ordinary pages (#1847), each becoming a page of the site; those imported before are skipped or updated with the posts. */
  pages: PostImportPreviewPage[];
  /**
   * The old site's front page, when it can fill the Home page rather than be a page of its own (#2155): whether this
   * review does, and how many sections Home has already, which stay unless its text takes their place (#5311). The
   * author chooses with refreshPostImport.
   */
  frontPage?: PostImportFrontPage;
  /**
   * The imported pages that can take the place of a page the starter made, untouched since, at their old address
   * (#3097): each by `key`, its `title`, that `route`, the starter page's title (`starter`), and whether this review
   * puts it there (`into`) rather than at an address of its own. The author chooses with refreshPostImport.
   */
  starterPages?: Array<{ key: string; title: string; route: string; starter: string; into: boolean }>;
  /** What keeping a page already here as it is changes of the notes of texts linking to it, by its ID (#6213, keptPageNotes). */
  draftLinkNotes?: DraftLinkNotes;
  /** The same of a text linking to a post already here, by its entry (#6316): keeping that post as it is settles them. */
  draftPostLinkNotes?: DraftLinkNotes;
  /**
   * The published pages of a WordPress export the author can name as the one that listed the old site's latest posts
   * (#6127), which an export, unlike a database, doesn't say: each by its WordPress `id`, its `title` and its old `path`
   * (none for one at a query address), and the one named (`chosen`, null for none). The page named is not imported:
   * the collection's index takes its place, its menu links and links in the text go there, and its old address is
   * sent there. The author chooses with refreshPostImport (PostImportChoices.postsPage).
   */
  postsPage?: { pages: Array<{ id: string; title: string; path?: string }>; chosen: string | null };
  /**
   * The old site's settings the import can bring, when its source knows them (#3705): all of a database's, or the
   * tagline and language an export gives (#5966), each beside what the project has now. The author chooses with refreshPostImport.
   */
  settings?: PostImportSetting[];
  /**
   * With `settings`: whether the posts and pages come too (they are read either way), or only the settings. The author
   * chooses with refreshPostImport.
   */
  content?: boolean;
  /**
   * The new pages' old addresses: how many keep working (at the page itself, or sending visitors to it), of those how
   * many only once their page is published, and how many can't (each page's note says why).
   */
  pageAddresses: { kept: number; pending: number; lost: number };
  /** How many of the posts are already in the project. The other counts are those of importing with them skipped. */
  existing: number;
  /** Pictures found, to be added to the library. */
  pictures: number;
  /**
   * Of those, the HEIC photos and TIFF images (#5603), going by their names: each comes in as the web-sized JPEG or
   * PNG copy the library makes of it, as adding one to Assets does. Where this computer has no converter for HEIC
   * photos they are in `missing` instead, saying why. Absent when none.
   */
  converted?: number;
  /** Files the posts and pages link to (#3876), a PDF menu or a recording, found and to be added to the library; absent when none. */
  files?: number;
  /**
   * Pictures the posts show that are left out, with why: not in the chosen folder, or not one an import takes; and the
   * files they link to that are not imported (`file`), whose links keep their old addresses.
   */
  /** `notFound`: looked for where the import's pictures are and not there (`problem` says where), rather than left out for another reason. */
  missing: PostImportMissing[];
  /** How many pictures `missing` is of: it has a row for each place one goes. */
  missingCount: number;
  /** How many files `missing` is of (#3876), when any. */
  missingFileCount?: number;
  /** Of those, the ones the old site may still have, and what came of downloading them (#2131). */
  downloads?: PostImportDownloads;
  newTerms: PostImportNewTerms;
  /** Old addresses of the posts kept working. */
  redirects: number;
  /** Of those, the ones kept for a post that arrives as a draft: they start working once it is published. */
  redirectsPending: number;
  /** Old addresses of the posts that can't keep working (each post's note says why). */
  redirectsLost?: number;
  /** Posts whose old address is unverified (#6154): their type's base is not confirmed (`postTypes[].address`), so none is kept. */
  redirectsUnverified?: number;
  /**
   * The groupings of a WordPress site's own taxonomies whose archives' folder the author may say (#6198), as nothing the
   * import reads does: however the posts already here are imported. Absent for none.
   */
  archiveFolders?: PostImportArchiveFolder[];
  /** New posts that bring search settings of their own from the site's SEO plugin (a search title, description, canonical address or noindex). */
  searchSettings: number;
  /** New pages that bring search settings of their own from the site's SEO plugin, the same way (#2775). */
  pageSearchSettings: number;
  /**
   * The old site's category and tag archive addresses (`/category/<slug>/`, `/tag/<slug>/`): how many are kept
   * working, of those how many start working once a post filed under their term is published, and each that can't, with why.
   */
  archiveRedirects: PostImportArchiveRedirects;
  /** The rules of the old site's Redirection plugin (#6157), in the order it asks them. Absent for none. */
  redirections?: PostImportRedirection[];
  /**
   * The site's author profiles the posts are credited to (#4339): the names of those the import makes, and how many it
   * finds already made by an earlier import of the same site, whose names and slugs stay as they are. Absent for none.
   */
  authors?: PostImportAuthors;
  /** What is not imported at all. */
  skipped: string[];
  /**
   * What the posts' and pages' own `comments` don't say of the old site's comments (#6284): those on the page that
   * listed its latest posts (`postsPage`), which has no page here, and whether the source doesn't say how many there
   * are (`unknown`), as a database dump made without its comments. Absent for neither.
   */
  readerComments?: { postsPage?: { title: string; comments: number }; unknown?: true };
  /**
   * A plain website's own files (#4562), added to Assets with its pages: its stylesheets (by their paths in the
   * folder), kept together in one ZIP file, since the pages take the theme's design; and how many fonts and pictures
   * they use come on their own.
   */
  siteFiles?: { stylesheets: string[]; fonts: number; pictures: number };
  /**
   * The colors and fonts a plain website's stylesheets declare outright (#5513), as the styles of the site they would
   * set or add: offered with a choice, never applied unless the author asks (PostImportChoices.brandTokens), and then
   * with the import as one change.
   */
  brandTokens?: Array<{ label: string; group: 'color' | 'font'; value: string; theme: boolean }>;
  /**
   * The languages a WordPress translation plugin (Polylang) gives the pages and posts (#6173), as it gives them
   * (`fr-FR`), each with how many of either are in it: each new page is in its own. `sets` and `pages`: the sets of
   * versions that can be linked as translations of each other, and how many pages are in them; `linked`, whether this
   * review links them, as the author chooses with refreshPostImport (PostImportChoices.translations). `posts`: how many
   * posts keep their collection's language in place of their own, each saying so in its notes.
   */
  translations?: {
    languages: Array<{ language: string; pages: number; posts: number }>;
    linked: boolean;
    sets: number;
    pages: number;
    posts: number;
  };
  /**
   * The collections of their own the posts in each other language than their collection's can go to (#6313): each
   * language's, made by the import (`create`) at its address and linked to the collection as its version in that
   * language, or the version already here, with how many new posts are in that language. `chosen`, whether this review
   * puts them there, as the author chooses with refreshPostImport (PostImportChoices.editions); `sets`, how many of the
   * plugin's sets of posts it then links as translations of each other.
   */
  editions?: {
    collections: Array<{ name: string; route: string; language: string; create: boolean; posts: number }>;
    chosen: boolean;
    sets: number;
  };
  /**
   * The old site's addresses the posts and new pages still link to, each with how many posts (and pages) link to it,
   * most linked first. `to` is where the import keeps it working: an old category's or tag's archive (`pending` while
   * no published post is filed under it, so the archive is not there yet), or an imported post's new address (`post`;
   * `pending` while that post is a draft).
   */
  oldSiteLinks: PostImportOldSiteLink[];
  /** The old site's navigation menus (#3706), as importing with the posts already here skipped leaves their links. */
  menus?: PostImportMenu[];
  /**
   * The starter's sample content the import can take away with it (#6130), in a project just made from this WordPress
   * site: absent when there is none, or for any other import. The author chooses with PostImportChoices.removeStarterContent.
   */
  starterContent?: PostImportStarterContent;
  /** What stops the import: nothing can be imported while there is one. */
  problems: string[];
  /** With posts or pages already in the project: what updating them as well brings (`posts` and `pages` of them), and what stops that. */
  update?: {
    posts: number;
    pages: number;
    addresses: { kept: number; pending: number; lost: number };
    pictures: number;
    converted?: number;
    files?: number;
    missing: PostImportMissing[];
    missingCount: number;
    missingFileCount?: number;
    downloads?: PostImportDownloads;
    newTerms: PostImportNewTerms;
    oldSiteLinks: PostImportPreview['oldSiteLinks'];
    archiveRedirects: PostImportArchiveRedirects;
    redirections?: PostImportRedirection[];
    authors?: PostImportAuthors;
    menus?: PostImportMenu[];
    starterContent?: PostImportStarterContent;
    problems: string[];
  };
}

/**
 * What a project just made from a WordPress site still has of its starter's sample content that the import can take
 * away with it (#6130): the starter's `pages` nobody has touched since it made them, the shared header's and footer's
 * `buttons` that lead to them (by their words, and the address of the page each leads to), the catalogue's sample
 * `contact` details the header and footer list, the footer's `tagline` while it still says the starter's
 * description once the import has cleared that, or the kit's own tagline, and its `copyright` line's sample words. The starter's untouched pages that stay are `kept`, each with why.
 */
export interface PostImportStarterContent {
  pages: Array<{ title: string; route: string }>;
  buttons: Array<{ label: string; route: string }>;
  contact: string[];
  tagline?: string;
  /** The footer's copyright line, as the site shows it, while it adds the kit's sample words to the holder, and the plain line it becomes (#6243). */
  copyright?: { line: string; plain: string };
  kept: Array<{ title: string; route: string; reason: string }>;
}

/**
 * An enabled rule of the old site's Redirection plugin (#6157): the old address it answers (`from`; a pattern, or what
 * else the rule holds in its place) and where it led there (`target`, as the rule has it). One the import can keep names
 * what it leads to on this website, `to` with its `title`, whose redirect the import adds once the author confirms it
 * (PostImportChoices.redirections): `pending` while that is a draft. One the website keeps already needs no confirming
 * (`kept`), and every other says why it is the author's to look at (`reason`, a sentence).
 */
export interface PostImportRedirection {
  id: string;
  from: string;
  target?: string;
  to?: string;
  title?: string;
  temporary?: true;
  pending?: true;
  kept?: true;
  reason?: string;
}

/** The author profiles an import makes, by name, and how many it credits that the site's directory has already (#4339). */
export interface PostImportAuthors {
  created: string[];
  matched: number;
}

/**
 * The old site's front page, when the import can put it on the Home page (#2155): its `title`, whether this review does
 * (`into`), and how many sections Home has already, which stay. `posts`: the old site's front page showed its latest
 * posts (#3705), and Home can show the collection's newest posts above its sections, `title` being the collection's.
 */
export interface PostImportFrontPage {
  title: string;
  into: boolean;
  sections: number;
  posts?: true;
  /** Its text can take the place of Home's `sections` rather than go below them (#5311). */
  replaceable?: true;
  /** With `into`: its text takes the place of Home's sections, which go. */
  replace?: true;
  /** Filling Home with nothing chosen yet (#6261): the address it would have as a page of its own. */
  at?: string;
}

/**
 * Where the old site's front page goes (#2155): a page of its own (false), the Home page below its sections (true), or
 * the Home page in place of its sections (`replace`, #5311).
 */
export type PostImportIntoHome = boolean | 'replace';

/**
 * A WordPress export's pictures that are not in the chosen folder but are on the web (#2131): `offered` of them can be
 * downloaded from `hosts` (most pictures first) when the author asks, which nothing does until then; `downloaded` were,
 * and are found pictures now; `failed` could not be, and are among the pictures left out, each with why.
 */
export interface PostImportDownloads {
  offered: number;
  hosts: string[];
  /** What shows the pictures offered: the posts, the pages, or both. */
  from: 'posts' | 'pages' | 'both';
  downloaded: number;
  failed: number;
  /** Of those offered, how many are files the posts link to (#3876) rather than pictures; absent when none. */
  files?: number;
}

/**
 * The old site's category and tag archive addresses an import keeps working (see PostImportPreview.archiveRedirects),
 * and its feed's (#3660): `feed` is the old feed address the import sends to the website's feed, and one that can't
 * keep working is among the `lost`.
 */
export interface PostImportArchiveRedirects {
  kept: number;
  pending: number;
  lost: Array<{ from: string; reason: string }>;
  feed?: string;
  /**
   * The groupings of a WordPress site's own taxonomies whose terms' old archive addresses can't keep working because
   * where the site served them isn't known (#6153): each one's name and how many of its terms the posts bring, with why.
   * An address is never guessed from a taxonomy's key. Absent for none.
   */
  unknown?: Array<{ label: string; terms: number; reason: string }>;
  /**
   * The groupings of a WordPress site's own taxonomies whose terms get pages of their own here though nothing the import
   * reads says the old site made them public (#6209): each one's name and how many of its terms the posts bring, with
   * why. One the site registered as private brings no terms at all. Absent for none.
   */
  unsure?: Array<{ label: string; terms: number; reason: string }>;
  /**
   * The old category and tag archive addresses of a WordPress export that the import keeps in folders it guessed
   * (#6294): WordPress's own (`folder`, `/category/`), as the export names none and no link in its posts and pages shows
   * where the old site served them. Each grouping's with how many it keeps, counted apart from `kept` and `pending`:
   * none is known to be one of the old site's addresses. Absent for none.
   */
  unverified?: Array<{ grouping: 'categories' | 'tags'; folder: string; addresses: number }>;
  /**
   * The later pages of the old site's posts page and archives (`/latest/page/3/`, #6286) among those kept: how many, and
   * how many posts a page listed there (`there`, absent when an export doesn't say) and lists here (`here`). Each goes
   * to the page here that lists the post it listed first, or with `there` unknown to the page of its own number, and
   * never to a page the archive here doesn't have. Absent for none.
   */
  numbered?: { addresses: number; there?: number; here: number };
}

/**
 * A grouping of one of a WordPress site's own taxonomies whose archives' place on the old site its source doesn't say
 * (#6198), by the taxonomy's key, and the folder under the old site's address (`root`, `/` or `/news/`) they were in: one
 * suggested until the author `confirmed` it, or another, with PostImportChoices.archiveFolders. `problem`: the one they
 * gave can't be it, and why, so nothing uses it.
 */
export interface PostImportArchiveFolder {
  taxonomy: string;
  label: string;
  root: string;
  folder: string;
  confirmed: boolean;
  problem?: string;
}

/**
 * The terms an import adds, by name: categories, tags, and those of the groupings a WordPress site's own taxonomies
 * fill (#6153), each under its grouping's name, only those it adds terms to.
 */
export interface PostImportNewTerms {
  categories: string[];
  tags: string[];
  groupings?: PostImportGroupingTerms[];
}

/** What importing does with posts already in the project: leaves them as they are, or updates each from the source. */
export type PostImportExisting = 'skip' | 'update';

/**
 * What a review of a source that knows its site's settings brings (#3705): the settings chosen, and whether its posts and
 * pages come too. Each is read afresh: one left out is its default (every setting that changes something,
 * an export's only in a project just made from a WordPress site, and the posts and pages too), so a refresh says them all. `menus` are the old site's menus (#3706) the import puts in place
 * of the header's and footer's own links, by the PostImportMenu ID chosen for each: chosen as it is committed, so a
 * refresh leaves them out.
 */
export interface PostImportChoices {
  settings?: PostImportSettingKey[];
  content?: boolean;
  /**
   * The menus chosen for the header and footer, those chosen for one language's own (`languages`, #6312), and those whose
   * links to the old site's shop are kept going there (#6177).
   */
  menus?: {
    header?: string;
    footer?: string;
    languages?: Array<{ language: string; header?: string; footer?: string }>;
    store?: string[];
  };
  /** Whether a plain website's declared colors and fonts (PostImportPreview.brandTokens) are applied to the site's styles with the import (#5513). */
  brandTokens?: boolean;
  /**
   * Whether the pages a WordPress translation plugin made versions of each other are linked as translations
   * (PostImportPreview.translations, #6173), chosen by reading the review again: left out, a read again keeps the
   * review's choice, linked at first. Each page keeps its language either way.
   */
  translations?: boolean;
  /**
   * Whether the posts in each other language than their collection's go to a collection of their own, linked to it as
   * its version in that language (PostImportPreview.editions, #6313), chosen by reading the review again: left out, a
   * read again keeps the review's choice, chosen at first. Unchosen, every post is in the collection's language.
   */
  editions?: boolean;
  /**
   * The posts already here, by their entries (PostImportPreviewPost.key), that updating leaves as they are (#5708): the
   * rest are updated. Only with `update`, and only those the review offers to update.
   */
  keepPosts?: string[];
  /**
   * The pages already here, by their IDs (PostImportPreviewPage.key), that updating leaves as they are (#6213): the rest
   * are updated. Only with `update`, and only those the review offers to update.
   */
  keepPages?: string[];
  /**
   * The page of a WordPress export that listed the old site's latest posts (#6127), by an ID the review offers
   * (PostImportPreview.postsPage), or null for none: a review read again without it keeps the one named before.
   */
  postsPage?: string | null;
  /**
   * The ticked custom fields, by meta key, whose field an earlier import made becomes the kind the export says
   * (PostImportCustomField.conflict, #6144); every other keeps its kind. Left out, those the review changes; [] for none.
   */
  convertFields?: string[];
  /**
   * The ticked custom fields, by meta key, whose values are read as links to the posts and pages they name by their
   * WordPress IDs (PostImportCustomField.ids, #6146); every other the review offers so keeps them as numbers. Left out,
   * those the review reads so; [] for none.
   */
  linkFields?: string[];
  /**
   * The base each custom post type's items were addressed under on the old site, as the author confirms it (#6154): a
   * path from the site's own address (`event`, `blog/work`), by type, for the types whose `postTypes[].address` the
   * review offers. Left out, those the review confirmed stay so.
   */
  typeBases?: Record<string, string>;
  /**
   * The folder each of the WordPress site's own taxonomies served its terms' archives from, as the author confirms it
   * (#6198): a path from the site's own address (`neighbourhood`, `blog/area`), by the taxonomy's key, for those the review
   * offers (PostImportPreview.archiveFolders), {} for none. Left out, those given before stay so.
   */
  archiveFolders?: Record<string, string>;
  /** Whether the starter's sample content the review names (PostImportPreview.starterContent) goes with the import (#6130). */
  removeStarterContent?: boolean;
  /**
   * The old site's Redirection rules the author confirmed (PostImportPreview.redirections, #6157), by their IDs: each
   * becomes a redirect. Only those the review offers; left out, none is added.
   */
  redirections?: string[];
  /**
   * A custom post type of a WordPress review (PostImportPreview.postTypes) whose posts go into a new collection of records
   * made for it (#6142), named for the type and at its old addresses, rather than into the collection the review was
   * opened for: chosen by reading the review again, its posts then come alone, without the site's pages, menus or
   * settings. null goes back to that collection; left out, a read again keeps the review's choice.
   */
  into?: string | null;
  /**
   * Into a collection of records (PostImportPreview.collection.records, #6142), the ticked custom fields the import adds,
   * by meta key, that its entries' pages and index cards show: every other it adds is kept for the editor alone. Given
   * when importing; left out, none shows.
   */
  shownFields?: string[];
}

/**
 * A custom post type's base as the author writes it (#6154; PostImportChoices.typeBases): a path from the old site's
 * own address (`event`, `/blog/work/`), its slashes at either end let go of. Null for anything else: empty, a web
 * address, a query, or a `.` or `..` part, spelled out or not.
 */
export function oldTypeBase(written: string): string | null {
  const base = written.trim().replace(/^\/+|\/+$/g, '');
  if (!base || base.length > 200) return null;
  const parts = base.split('/');
  // A `.` or `..` spelled out (`%2e`) is one all the same once read as an address.
  const dots = (part: string) => /^(?:\.|%2e){1,2}$/i.test(part);
  return parts.every((part) => /^[A-Za-z0-9._~%-]+$/.test(part) && !dots(part)) ? base : null;
}

/**
 * What updating the posts already here brings with some kept as they are (#5708, see reviewPostImportKeep), as the
 * review's `update` says it; or why it can't be said, the review gone or the project changed.
 */
export type PostImportKeepResult =
  | {
      ok: true;
      update: NonNullable<PostImportPreview['update']>;
      /**
       * The posts already here that updating, with those kept, writes otherwise than updating them all (#5708): what
       * updating each changes now. Keeping a post can leave an archive with no published post, so another's link to it
       * goes elsewhere. Any other post changes as the review said.
       */
      posts?: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }>;
      /** The same of the pages already here (#6213): keeping a post can leave a page's link to an archive going elsewhere. */
      pages?: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }>;
    }
  | { ok: false; message?: string };

/** A review of posts to import, or why there is none. Neither: the chooser was closed. */
export type PostImportReviewResult = { ok: true; preview: PostImportPreview } | { ok: false; message?: string };

/** A post (an entry of the import's collection) or page an import made or updated, to open from its result (#3779). */
export interface PostImportDestination {
  kind: 'post' | 'page';
  id: string;
  /** The collection a post went into, when not the one imported into: its language's (#6313). */
  collectionId?: string;
  title: string;
  /** A page's address on the site (#5953). */
  route?: string;
  /**
   * A page's address on the old site, when it is another (#5953): `kept` when it now sends visitors to `route`, else
   * it can't keep working (another page has it, say).
   */
  was?: { path: string; kept: boolean };
  /** The starter page a page took the place of, by its title, at `route` (#3097). */
  replaced?: string;
  /** The old site's front page, put on the project's Home page (#2155). */
  home?: true;
}

/** A picture left out of the import, once however many posts and pages show it (#5953): where each of them opens. */
export interface PostImportPictureLeft {
  /** Its file's name, and where the old site had it. */
  file: string;
  ref: string;
  /** Why it was left out, as the review said it. */
  problem: string;
  in: PostImportDestination[];
  /** Those of `in` it was the featured picture of, by `kind:id`, so putting it back there means setting it again. */
  featuredIn?: string[];
  /** Those of `in` whose text shows it, by `kind:id`: a post can have it as both. */
  textIn?: string[];
}

/**
 * A post or page whose readers' comments stayed on the old WordPress site (#6284): how many there are, and the address
 * (`was`) it had there. `at` opens it here; the old posts page, which the collection's index took the place of, has none.
 */
export interface PostImportThread {
  title: string;
  comments: number;
  was?: string;
  at?: PostImportDestination;
}

/** Posts imported (see commitPostImport), with the history entry that undoes them. */
export interface PostImportResult {
  ok: boolean;
  /** New posts made. */
  imported?: number;
  /** Posts already in the project updated from the source. */
  updated?: number;
  /** Posts already in the project that updating left as they are, as the author chose (#5708). */
  kept?: number;
  /** Pages already in the project that updating left as they are, as the author chose (#6213). */
  keptPages?: number;
  /** Pages already in the project updated from the export (#2276). */
  updatedPages?: number;
  /** New pages made from the export's pages (#1847). */
  importedPages?: number;
  /** The history entry that undoes the import. */
  entryId?: string;
  revision?: number;
  /** The first imported post's entry, to open it. */
  firstEntryId?: string;
  /** The pages the import made or updated, Home or a starter page it filled included (#3779). */
  pages?: PostImportDestination[];
  /** The posts and pages that show without a picture: missing at the review, or one that could not be added (#3779). */
  pictureIssues?: PostImportDestination[];
  /** The pictures the review left out, each once, with the posts and pages that show it (#5953). */
  picturesLeft?: PostImportPictureLeft[];
  /**
   * The posts and pages the review asked to check, each with what reading it changed, as the review said it (#5953):
   * the receipt keeps them on the list of what is left to do.
   */
  checks?: Array<PostImportDestination & { notes: string[] }>;
  /** Each post and page imported or updated whose readers' comments were left behind (#6284). Absent for none. */
  readerComments?: PostImportThread[];
  /** How many old addresses the import kept working as redirects in Site settings (#3779). */
  redirects?: number;
  /** The WordPress menus put in place of the header's and footer's own links (#3706), each language's own too (#6312), by name. */
  menus?: Omit<NonNullable<PostImportChoices['menus']>, 'store'>;
  /** Whether the new blog's link joined the header menu; absent when none was asked for. */
  addedToNavigation?: boolean;
  /** Whether it joined the footer's links (#1882); absent when none was asked for. */
  addedToFooter?: boolean;
  /**
   * The pictures that did not come through (the library refused them): the file, the posts that show it, and why;
   * `linked` for a file the posts link to (#3876), whose links go to the old site instead.
   */
  notes?: Array<{ file: string; posts: string[]; reason: string; linked?: true; in?: PostImportDestination[] }>;
  /**
   * A plain website's own files (#4562): those added to Assets (its stylesheets' ZIP file, and the fonts and pictures
   * they use), by name, and each that could not be, with why.
   */
  siteFiles?: { added: string[]; failed: Array<{ file: string; reason: string }> };
  message?: string;
}
