/**
 * What the import worker reads from a WordPress export or a Markdown folder: posts in the project's own terms, the
 * pictures they show (found beside the export, never fetched by the reader), and what was left out. The main process plans the
 * import from it against the open project (see plan.ts).
 */
import { createHash } from 'node:crypto';
import type { ImportSite, PostReadProgress } from '@shared/api';
import type { RichText } from '@shared/types';
import type { ImportEntry } from '@shared/dtcg';
import type { SoSection } from './siteorigin';
import type { StorePage } from './store-pages';
import type { SourceFields } from './wordpress-fields';
import type { WordpressSeoPlugin, WordpressSeoSources } from '@shared/wordpress-migration';
import type { SourceRedirection } from './wordpress-redirections';

export type SourceKind = 'wordpress' | 'markdown' | 'static-site' | 'web-page';

/** Told how far a read has got as the reader works (#3691): the import reader sends it on, a little at a time. */
export type ReportProgress = (progress: PostReadProgress) => void;

/**
 * A backup protected by a password (#3709), read with none (`wrong` false) or with one it wasn't made with (`wrong`
 * true): told before anything of it but what says so is read. It says nothing of the password tried.
 */
export class BackupLocked extends Error {
  constructor(readonly wrong: boolean) {
    super(wrong ? 'That password isn’t the backup’s.' : 'The backup is protected by a password.');
  }
}

/** A category or tag as the source names it, with the ID it had there (a WordPress nicename) when it had one. */
export interface SourceTerm {
  label: string;
  slug?: string;
  /**
   * A WordPress category the post is filed under only through one of its children (#6285): it takes a grouping's room
   * after every term a post is filed under itself, and is left off, never stopping the import, when there is none.
   */
  inherited?: true;
  /**
   * The name of the term it is under at the source, when it is under another: what tells it apart from another term of
   * its grouping that has its name (two child categories called Field notes under different parents, #6282).
   */
  parent?: string;
  /** Another term of its grouping at the source has its name (#6282): its slug alone tells them apart. */
  namesake?: true;
}

/** `text` cut to `n` UTF-16 units, never through a character that takes two. */
const cutText = (text: string, n: number) => text.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/** A term's name as an import gives it: cut at 80 characters, never at a word, so two that differ before then stay two. */
export const importedTermLabel = (label: string): string => cutText(label.trim().normalize('NFC'), 80).trim();

/**
 * The name an import gives a term another term of its grouping has the name of at the source, told apart by `by` (the
 * name of the term it is under, or its slug), within 80 characters (#6282): `Field notes (Waterfront)`.
 */
export function namesakeLabel(label: string, by: string): string {
  const suffix = ` (${cutText(by, 40).trim()})`;
  return `${cutText(importedTermLabel(label), 80 - suffix.length).trim()}${suffix}`;
}

/**
 * The names an import may give a term of `label` another term of its grouping has the name of (#6282), in the order it
 * takes the first one free: by the name of the term it is under (`parent`), by its slug (a long one's end, which tells it
 * from another of the same start), then numbered.
 */
export function namesakeLabels(label: string, parent: string | undefined, slug: string): string[] {
  const tail = slug.length > 40 ? slug.slice(-40).replace(/^[^\p{L}\p{N}]+/u, '') : slug;
  const by = [...new Set([parent ? importedTermLabel(parent) : '', tail].filter(Boolean))];
  return [...by, ...Array.from({ length: 8 }, (_, i) => namesakeNumbered(tail, i + 2))].map((x) => namesakeLabel(label, x));
}

/** A namesake's slug numbered `n` (#6282): its start, cut so the number always stays in its name. */
export function namesakeNumbered(slug: string, n: number): string {
  return `${cutText(slug, 30)} ${n}`;
}

/**
 * A grouping of the source's posts: their categories, their tags, or one of a WordPress site's own taxonomies by its
 * key (`wp:neighbourhood`, #6153), which a key can't be mistaken for, as none has a colon.
 */
export type SourceGrouping = 'categories' | 'tags' | `wp:${string}`;

/** The grouping a WordPress site's own taxonomy `key` is (SourceGrouping). */
export const ownGrouping = (key: string): SourceGrouping => `wp:${key}`;

/**
 * One of a WordPress site's own taxonomies the posts are filed under (#6153), beside their categories and tags: its
 * terms are a grouping of their own, never mixed with another taxonomy's however their names match.
 */
export interface SourceTaxonomy {
  /** Its key on the site (`neighbourhood`, `tax_feature`). */
  key: string;
  /** What its grouping is called: the name the site registered it with, or one made from its key. */
  label: string;
  /**
   * The folder its terms' archives were served from under the site's installation (`suburb`, `blog/suburb`), when the
   * source says (a database's rewrite rules): never guessed from its key, so absent when it can't be known.
   */
  folder?: string;
  /** Its archives' addresses named the term's parents before it (`suburb/cape-town/kalk-bay/`). */
  hierarchical?: true;
  /**
   * Each term under another, by its slug as an address spells it: its parents' slugs first (`cape-town/kalk-bay`). Kept
   * where `folder` isn't known too, as the archives' addresses may have named them once the author says where they were (#6198).
   */
  paths?: Record<string, string>;
  /** Why `folder` isn't known, in the review's words, when it isn't (`the export doesn’t say where the site served them`). */
  unknown?: string;
  /**
   * Why whether the site made its terms public isn't known, in the review's words, when it isn't (#6209): a taxonomy
   * registered in code (`the export doesn’t say whether the old site made them public`). Its terms get pages of their own
   * here, which the review says, since the old site may never have served them. A private one is never a SourceTaxonomy.
   */
  unsure?: string;
  /**
   * The Dates grouping (#6288): the old site's date archives the posts and pages link to, each a term filed on the posts
   * of its day, month or year, by its date (`2026-03-01`, `2018-01`, `2024`), at the address `paths` gives it under
   * `folder`, which is "" for the installation itself. Never one of the site's own taxonomies.
   */
  dates?: true;
}

/**
 * One name of a post's byline as the source writes it, with the ID of the site's author the source says it is
 * (a Markdown copy's `siteorigin_author_profiles`, #4334): the plan credits that author only when the site has them.
 */
export interface SourceCredit {
  name: string;
  authorId?: string;
}

/** A link in a post's text to another post of the same import: its target is the other post's key. */
export const POST_LINK_PREFIX = 'post:';
/** A link in a post's or page's text to a page of the same import (#1847): its target is that page's key. */
export const PAGE_LINK_PREFIX = 'page:';

/**
 * The ID of the page made from WordPress page `postId` of site `siteKey` (ParsedSource.siteKey): the same one each time
 * that page is imported, so a later import of the site knows it, and links to it, wherever the page is now.
 */
export function importedPageId(siteKey: string, postId: string): string {
  return `pg_wp${createHash('sha256').update(`${siteKey}\n${postId}`).digest('hex').slice(0, 24)}`;
}

/**
 * The folder a Markdown import read, as an entry remembers it (EntryImport): a digest of its real path, so importing the
 * same folder again knows its posts by their files, and no entry keeps where on the author's computer it was.
 */
export function importedFolderId(realRoot: string): string {
  return createHash('sha256').update(realRoot).digest('hex').slice(0, 24);
}

/**
 * What a WordPress post's or page's reading leaves for the migration record (#5770): the plugin each search setting it
 * gives came from, the plugin of each picture it is shared with (by media key), the shortcodes removed from its text,
 * and its old address when that had a query (`/?p=42`), which no website's address can be.
 */
export interface SourceMigration {
  seo?: WordpressSeoSources;
  social?: Record<string, WordpressSeoPlugin>;
  shortcodes?: string[];
  queryAddress?: string;
  /**
   * Its old address is not known (#6154): it is a custom type's whose base the site gave no evidence of, and the author
   * has not confirmed one. It keeps no address, and the review counts it as unverified rather than kept or lost.
   */
  unverifiedAddress?: true;
  /** The attachment ID of a featured picture the export left out. */
  missingFeatured?: string;
}

/** A post's search settings as the source gave them (#1514): each one left out falls back as an entry's does. */
export interface SourceSeo {
  /** "" when the source's own is the title a page has without one: updating a page already here clears its own (#5977). */
  title?: string;
  description?: string;
  /** The words for link cards, when the source gave its own (#6162). */
  socialTitle?: string;
  socialDescription?: string;
  /** An absolute http(s) address, checked as an entry's is; "" when the plugin names the item's own (#2276). */
  canonical?: string;
  /** `false` when the plugin says to list it: updating a post or page already here clears its own noindex (#2276). */
  noindex?: boolean;
  /** `true` asks search engines not to follow its links; `false` to follow them, clearing a post's or page's own (#6158). */
  nofollow?: boolean;
  /** `true` leaves it out of the site's own search results (#6171). */
  searchHidden?: boolean;
}

export interface SourcePost {
  /** Unique within the import: `wp:<post ID>` or `md:<file>`. */
  key: string;
  /** Its ID on the WordPress site, when the export gives one: what a later import of that site knows it by. */
  postId?: string;
  /** Its text could not be read, so it arrives with none: never put over a post already imported. */
  unread?: boolean;
  /** Where it came from, as the report names it: its file, or its title in the export. */
  from: string;
  title: string;
  /** The slug it had, if any; the plan makes one from the title otherwise. */
  slug: string;
  /** YYYY-MM-DD, or null when the source has no date the import can read. */
  date: string | null;
  /**
   * A WordPress item of a custom type (`portfolio`, #2132) rather than an ordinary post, by its type: WordPress's date
   * archives (#6288) list ordinary posts alone.
   */
  postType?: string;
  /**
   * The language a WordPress translation plugin (Polylang) files it under (#6173), as a code (`fr-FR`): an entry is in
   * its collection's language, so the plan says when that isn't this one.
   */
  language?: string;
  /**
   * The set of versions in other languages Polylang puts it in (#6313): the posts of the import that share it are linked
   * as translations of each other once each is in its language's collection.
   */
  translationSet?: string;
  draft: boolean;
  /** Why it arrives as a draft when it isn't one at the source alone (scheduled, private, password-protected...). */
  draftReason?: string;
  /** A WordPress post published on the old site, with or without a password: the review says so of those kept as drafts. */
  wasLive?: true;
  /** How many comments readers could see under it on the old site (#6284), none of which the import brings. */
  comments?: number;
  /** Its author's name, for a source that gives one (WordPress): never an email address. */
  author?: string;
  /**
   * Its author's user ID on the WordPress site it came from (#4339), when the source gives one: with the site's key
   * (ParsedSource.siteKey), what the author profile made for them is known by, import after import.
   */
  wordpressAuthorId?: string;
  /**
   * Its byline in order, for a source that gives several names (a Markdown file's `author` or `authors`, #4334): each
   * name as written, with the ID of the site author the file says it is, when it says so.
   */
  credits?: SourceCredit[];
  /** A WordPress author's slug, which their archive's address (`/author/<slug>/`) spells. */
  authorSlug?: string;
  /** YYYY-MM-DD it was last revised, when the source says. */
  updatedAt?: string;
  excerpt?: string;
  categories: SourceTerm[];
  tags: SourceTerm[];
  /**
   * Its terms of the WordPress site's own taxonomies (#6153), by the taxonomy's key (ParsedSource.taxonomies), each
   * taxonomy's in the source's order. Absent for none.
   */
  customTerms?: Record<string, SourceTerm[]>;
  /** The text: a picture's assetId is a media key, and a link to another imported post goes to `post:<key>`. */
  body: RichText;
  /** The featured picture's media key. */
  featured?: string;
  /** What the featured picture shows, as the source describes it, on one line. */
  featuredAlt?: string;
  /** It names a featured picture the export does not include, so none can be read for it. */
  featuredLost?: boolean;
  /**
   * The pictures its SEO plugin shares it on social media with, as media keys, most wanted first (#3645). Its featured
   * picture is not among them: a post with no sharing picture of its own is shared with that.
   */
  socialImages?: string[];
  /** The address it had on the old site, when that was a path a static site can have. */
  oldPath?: string;
  /**
   * The key of another imported post the old site had at the same address, which keeps it (#6223): links to the
   * address and the address itself go to that one, so this post has no `oldPath`, and its notes say which post keeps it.
   * Its slug is given after that one's.
   */
  addressKeptBy?: string;
  /**
   * The addresses a Markdown post's settings give it (`url`, `permalink`, `aliases`, `redirect_from`: #2130), or the
   * numbered pages a WordPress post's Page Breaks split it into (`/long-table/2/`, #6222), as paths from the old site's
   * root, each once: all are kept working where they can be.
   */
  oldAddresses?: string[];
  /** How many its settings give that can't be old addresses at all, each named in `notes`. */
  unfitAddresses?: number;
  /** Its search settings, when the source gives any. */
  seo?: SourceSeo;
  /** A WordPress post's own custom fields (#3879), by meta key: what the review offers to make fields of the collection. */
  customFields?: SourceFields;
  /** Its meta keys that hold something no custom field could be read from (#6307): their values here stay. */
  heldFields?: string[];
  /** What the migration record keeps of a WordPress post (#5770), when there is any. */
  migration?: SourceMigration;
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/**
 * An ordinary WordPress Page (#1847), read as a post's text is, to become a page of the site. Its pictures go between
 * its text, in galleries of their own (#2230), and its text links to posts only by their old addresses: the plan says
 * what that leaves out.
 */
export interface SourcePage {
  /** Unique within the import, beside the posts' keys: `wp:<post ID>`. */
  key: string;
  /** Its ID on the WordPress site, which a later import of that site knows it by. */
  postId?: string;
  /** Its builder's layout left out what it hides on every screen size (#6166). */
  layoutHides?: true;
  /** Its text could not be read, so it arrives as a draft with none. */
  unread?: boolean;
  /** How many comments readers could see under it on the old site (SourcePost.comments). */
  comments?: number;
  /** Its title in the export, as the report names it. */
  from: string;
  title: string;
  /**
   * What a website folder's page says it is (#5977), from which the plan, which knows the site's name, picks its title:
   * its browser title (`<title>`, empty when it has none), and the headings of the top level (`<h1>`) in its text, each
   * with its blocks there (`at`).
   */
  named?: { browser: string; headings: Array<{ text: string; at: number[] }> };
  /**
   * The language a web page declares (#5980), or a WordPress translation plugin (Polylang) files it under (#6173), as
   * written: the plan says which pages keep one of their own.
   */
  language?: string;
  /**
   * The set of versions in other languages a WordPress translation plugin (Polylang) puts it in (#6173): the pages of
   * the import that share it are linked as translations of each other, when the author leaves that chosen.
   */
  translationSet?: string;
  /** The slug it had, if any; the plan makes one from the title otherwise. */
  slug: string;
  draft: boolean;
  /** Why it arrives as a draft when it isn't one at the source alone (private, password-protected...). */
  draftReason?: string;
  /** The text: a picture's assetId is a media key, and a link to another imported page goes to `page:<key>`. */
  body: RichText;
  /** Its SiteOrigin Page Builder or Elementor widgets that fill sections of the site's design (#2154), among its text. */
  widgets?: SourceWidget[];
  /** What made the layout its widgets come from, as the import's notes name it: Page Builder when left out (#2491). */
  builder?: string;
  /**
   * The headings of its text that head the gallery under them (#3654): the heading's block, and how many pictures follow
   * it there. Each is the gallery's heading where those pictures make one, and stays in the text where they don't.
   */
  galleryHeadings?: Array<{ at: number; pictures: number }>;
  /**
   * The pictures it may be shared on social media with, as media keys, most wanted first (#2230): its SEO plugin's own,
   * then its featured picture. The first found among the import's pictures is the one it is shared with.
   */
  socialImages?: string[];
  /** The address it had on the old site, when that was a path a static site can have. */
  oldPath?: string;
  /** It was the old site's front page, at the site's own address. */
  frontPage?: true;
  /**
   * It was a page of the old site's WooCommerce shop (#6177), which only that shop can show: what it was, and its
   * address there, which a menu link to it can keep going to.
   */
  store?: { page: StorePage; url?: string };
  /** The key of the WordPress page it was inside, when it had one. */
  parent?: string;
  /** Where it came among the pages beside it (WordPress's `menu_order`), lowest first. */
  menuOrder?: number;
  /** Its search settings, when the source gives any. */
  seo?: SourceSeo;
  /** What the migration record keeps of it (#5770), when there is any. */
  migration?: SourceMigration;
  /** What reading it left out or changed, in plain words. */
  notes: string[];
}

/**
 * A Page Builder widget of an imported page (#2154): the sections of the site's design it fills, in order, placed before
 * block `at` of the page's text, and the same widget as text, which the page takes in its place when the design has no
 * such sections or they can't hold what it says.
 */
export interface SourceWidget {
  at: number;
  sections: SoSection[];
  fallback: RichText;
  /** A block-editor layout's (#3874), whose sections are numbered apart from Page Builder's. */
  blocks?: true;
  /**
   * A list of the blog's posts (#6159), which WordPress filled: as text it is nothing, so the page says it was left out.
   * `paged` when the old site linked to pages of older posts, `sticky` when it put the site's sticky posts first.
   */
  posts?: { paged?: true; sticky?: true };
}

/**
 * The posts of the project imported before (#1519), so a link in a post to one an export leaves out still goes to its
 * entry: entry IDs by site (ParsedSource.siteKey), then by the post's ID there; and by an old address kept for one, with
 * the site it came from. Never by its address here, which the old site may have used for something else.
 */
export interface KnownPosts {
  ids: Record<string, Record<string, string>>;
  paths: Record<string, { entryId: string; site: string }>;
  /** The folder the website is published in ("/reading", or "" at the host's root): the old site's addresses under it
   *  are the website's own routes once it is taken off. */
  mount: string;
  /**
   * What the collection imported into already holds of each source (#3652), as the plan knows it again (see
   * alreadyImported): WordPress post IDs by site, and Markdown files by folder (importedFolderId). An import's limits
   * count only the rest, so importing the same export again brings what the first left out.
   */
  here: { posts: Record<string, string[]>; files: Record<string, string[]> };
}

/**
 * Where an import's pictures are kept (#3692), as the review records it so the import can open them again when the
 * author clicks Import: the folder the chosen file is in (or the chosen folder), or the members of a ZIP file the
 * export came in (#3702) or of a backup of the whole site (#3704, #3703). It is plain data, sent from the import reader
 * and kept with the review; nothing is held open by it, so letting go of a review leaves nothing of it to clean up
 * (pictures.ts opens it for the import, and closes it after).
 */
export type PictureOrigin =
  | {
      /** A published web page's (#5395): its pictures are on the web, and only those downloaded for its review are read. */
      kind: 'none';
      place: string;
    }
  | {
      kind: 'folder';
      /** Where a picture is looked for, as the review says it: "the chosen folder" (an archive's: "the ZIP file"). */
      place: string;
      /** The folder pictures are looked for in, which nothing read may be outside of. */
      root: string;
      /** That folder's real path when it was read: the import reads its pictures from this very folder, never one moved into its place. */
      realRoot: string;
    }
  | {
      kind: 'zip';
      place: string;
      /** The ZIP file, read in place: nothing in it is extracted. */
      file: string;
      /** What the ZIP file was when it was read (fileStamp): one replaced or written to since is not read from. */
      stamp: string;
      /** The folder inside it its uploads are in ("" at its top, or "site/"), ending in a slash. */
      prefix: string;
      /**
       * A Duplicator backup protected by a password (#3711), its ZIP file or DupArchive: it is then opened again only
       * with the password the review was read with, which the review holds in memory alone and never here.
       */
      encrypted?: true;
    }
  | {
      /** An All-in-One WP Migration backup (#3703): its pictures are its members under `uploads/`, read in place. */
      kind: 'wpress';
      /** "the backup". */
      place: string;
      /** The backup, as it was chosen. */
      file: string;
      /** What the backup was when it was read (archiveStamp): the import reads its pictures only from that very file. */
      stamp: string;
      /** How its members are compressed, as its package.json says (#3708), or null when they aren't. */
      compression: 'gzip' | 'bzip2' | null;
      /**
       * Whether its members are encrypted (#3709): its pictures are then read only with the password the review was
       * read with, which the review holds in memory alone and never here.
       */
      encrypted: boolean;
    };

/**
 * A WordPress export packed in a ZIP file with its uploads (#3702), as Import recognised it: the member that is the
 * export, and what the ZIP file was when Import looked at it (fileStamp), which a read refuses any other file for.
 */
export interface ZipExport {
  member: string;
  stamp?: string;
}

/**
 * A plain static website packed in a ZIP file (#5391), a Webflow code export say, as Import recognised it: the folder in
 * the archive its home page is at (`''` for the top, else ending in `/`), and what the ZIP file was when Import looked
 * at it (fileStamp). Its review extracts that very file, and only it, into a private folder of its own.
 */
export interface SiteZip {
  root: string;
  stamp: string;
}

/**
 * What a plain static website read from a folder extracted for its review is (#5391): the ZIP file it came in, not the
 * folder. `key`: what its pages are known by on every import of that ZIP file (ParsedSource.siteKey); `label`: the site's
 * name, as a folder's name is its own; `name`: the ZIP file's name, which the review and its messages say.
 */
export interface StaticSiteFrom {
  key: string;
  label: string;
  name: string;
  /** The ZIP file's files that were not extracted (#5979), by their paths in the site: there, though not on disk. */
  left?: string[];
}

/**
 * A backup of a whole WordPress site Import recognised: its format, a Duplicator backup (#3704) or an All-in-One WP
 * Migration one (`.wpress`, #3703), and what its file was when Import looked at it (a Duplicator backup's fileStamp, a
 * `.wpress` one's archiveStamp), so that only that very file is read for its review, and read again as the review's
 * choices change.
 */
export interface WordPressBackup {
  format: 'duplicator' | 'wpress';
  stamp: string;
  /**
   * For a backup of a whole WordPress network (#3710): the blog ID of the site the author chose of those its first read
   * offered, which every read of the review reads as a backup of that site alone. Left out, a network's backup is read
   * for its sites (NetworkRead).
   */
  site?: string;
}

/** The most sites of a network a backup's read offers (#3710): a choice longer than this is no choice. */
export const MAX_NETWORK_SITES = 1000;

/**
 * A WordPress network's whole database dump (#4438), as its first read found it: the network's base prefix (`wp_`),
 * the database its tables are in (null: the dump names none), and what the file was (archiveStamp), so that the site
 * chosen of those it offered is read from that very file, as the very site offered.
 */
export interface DumpNetwork {
  base: string;
  schema: string | null;
  stamp: string;
}

/** A WordPress database dump (#3701): `true` for its first read, or the site chosen of a network's (#4438), by its blog ID. */
export type WordPressDump = true | (DumpNetwork & { site: string });

/**
 * A backup of a WordPress network, or a network's database dump (#4438), read before a site was chosen (#3710): its
 * sites, to choose one from, and for a dump, where the network's tables are.
 */
export interface NetworkRead {
  sites: ImportSite[];
  dump?: DumpNetwork;
}

/** A picture a post shows: the file found for it in the import's pictures (ParsedSource.pictures), or why there is none. */
export interface SourceMedia {
  key: string;
  /** The reference as the post wrote it. */
  ref: string;
  /** Which picture a reference with no usable file names: two naming one picture share it, for counting each once. */
  picture?: string;
  /**
   * Where its file is in the import's pictures: for a folder, the file, absolute, checked to be inside it (or,
   * `downloaded`, inside the review's downloads folder); for a backup, its member's path (`uploads/2019/03/a.jpg`).
   * Its last segment is the file's name.
   */
  path?: string;
  /** What its file was when the review found it, for the import to read only that very file (pictures.ts). */
  stamp?: string;
  problem?: string;
  /** It was looked for where the import's pictures are, and is not there (`problem` says where). */
  notFound?: true;
  /**
   * A WordPress picture not found in the folder: the HTTPS address the review may offer to download it from (#2131).
   * Nothing is fetched unless the author asks.
   */
  download?: string;
  /** Its file was downloaded from its address when the author asked, into the review's own folder (download.ts). */
  downloaded?: true;
  /** The author asked, and it could not be downloaded: `problem` says why. */
  downloadFailed?: true;
  /**
   * A file of the old site a post links to (#3876), a document, recording or video, rather than a picture it shows: its
   * links are `document` links naming this key until the import adds it to the library.
   */
  file?: true;
  /** A file's whole old address, where its links go when it is not imported. */
  fallback?: string;
  /** A file Assets would refuse as well (#6194): not a kind it takes, or larger than it takes. */
  unaddable?: 'type' | 'size';
}

/** A post type of a WordPress export (`post`, `portfolio`, `tribe_events`) as an import offers it (#2132). */
export interface SourcePostType {
  type: string;
  count: number;
  chosen: boolean;
  /**
   * The base its items are addressed under on the old site, when the site gave no evidence of it (#6154): WordPress's
   * guess for it, or the one the author `confirmed`.
   */
  address?: { base: string; confirmed: boolean };
}

/**
 * The settings of the site a WordPress database names (#3705), or the tagline and language an export's channel gives
 * (#5966): each absent when it names none. Text is plain, as the site shows it. `icon` and `logo` are pictures among the
 * source's `media`, by key.
 */
export interface SourceSettings {
  /**
   * An export's (#5966): offered beside its posts and pages, and brought unasked only to a project just made from that
   * kind of site (planPostImport's `starting`).
   */
  offered?: true;
  /** Its name (`blogname`). */
  name?: string;
  /** Its tagline (`blogdescription`); empty when an export says the site has none, as a new WordPress site hasn't. */
  tagline?: string;
  /** Its language (`WPLANG`), as a code (`de-DE`). */
  language?: string;
  /** Its site icon (`site_icon`). */
  icon?: string;
  /** Its theme's custom logo. */
  logo?: string;
  /** What its front page showed: one of its pages (which its `frontPage` marks), or its latest posts. */
  front?: 'page' | 'posts';
}

/**
 * The folders of a WordPress site's archives under its installation, each its parts joined by `/`, never empty; null
 * for one no address can spell (a base that reads as two parts once decoded), whose archives have none to keep.
 */
export interface WordPressFolders {
  category: string | null;
  tag: string | null;
  author: string | null;
  /**
   * The folder its date archives are in (#6288, dateArchiveFolder): "" for the installation itself (`/2026/03/01/`), and
   * null for addresses the import doesn't read. Absent: the installation itself, as WordPress's own are.
   */
  date?: string | null;
}

export interface ParsedSource {
  kind: SourceKind;
  /** The chosen file or folder, as the author sees it named. */
  label: string;
  /** Where its pictures are, for the import to read them from again. */
  pictures: PictureOrigin;
  /** A Markdown folder's identity (importedFolderId), which its posts' entries remember. */
  folder?: string;
  /** The old site's address, when the export says. */
  site?: string;
  /**
   * The page that listed a WordPress site's latest posts (`page_for_posts`, #4102), which only its database names, by
   * its ID and its old address (none for a site whose addresses are queries): left out of its pages, as the
   * collection's index is that page here. `thread`: its title and how many comments readers left on it (#6284).
   */
  postsPage?: { id: string; oldPath?: string; thread?: { title: string; comments: number } };
  /** A WordPress database that doesn't say how many comments its posts and pages have (WordPressSite.commentsUnread). */
  commentsUnread?: true;
  /**
   * The published pages of a WordPress export read with its pages that its author may name as the one that listed the
   * site's latest posts (#6127), which an export doesn't name: each by its ID, title and old address. `chosen`: the one
   * named, which is `postsPage`, as a database's is.
   */
  postsPageOffer?: { pages: Array<{ id: string; title: string; oldPath?: string }>; chosen?: string };
  /** A WordPress site read from a database dump rather than an export (#3701). */
  dump?: true;
  /** The old site as its posts' IDs belong to it (its address with its installation's path), when the export says. */
  siteKey?: string;
  /** A WordPress export's categories' slugs by their IDs, which a link to a category's archive by its query names (`/?cat=3`). */
  categorySlugs?: Record<string, string>;
  /**
   * The folders a WordPress site's category, tag and author archives are in under its installation (#4103), as the
   * site's permalink settings make them (`thema`, `blog/category`): WordPress's own `category`, `tag` and `author` when
   * left out (an export, which doesn't name them), and null for a site with plain addresses (`/?cat=3`), whose archives
   * have no address of their own to keep.
   */
  wordpressFolders?: WordPressFolders | null;
  /**
   * How many posts each page of a WordPress site's posts page and archives listed (#6286), from a source that keeps its
   * settings (a database), 0 when it listed every post on one page: absent for an export, which doesn't say.
   */
  postsPerPage?: number;
  /** Each WordPress category under another, by its slug: its address under the category folder, its parents' slugs first (`essen/kuchen`). */
  categoryPaths?: Record<string, string>;
  /**
   * The WordPress site's own taxonomies its posts are filed under, and each whose archives' folder the site gives (for
   * links to the terms an earlier import brought) (#6153), in order of their keys.
   */
  taxonomies?: SourceTaxonomy[];
  /** Every one of a WordPress site's own taxonomies, by key, whether or not a post here is filed under it (#6153). */
  ownTaxonomyKeys?: string[];
  posts: SourcePost[];
  /**
   * A WordPress export's post types an import can bring as posts (#2132): `post` and the site's own custom types, each
   * with how many items of it there are to bring, and whether it was read. The review lets the author choose.
   */
  postTypes?: SourcePostType[];
  /** A WordPress export's ordinary pages, read when they were asked for (an import into Posts): never batched. */
  pages?: SourcePage[];
  media: SourceMedia[];
  /** A WordPress site's navigation menus (#3706), in the site's order: the review offers each for the header or footer. */
  menus?: SourceMenu[];
  /** What was not imported at all, in plain words ("3 menu items: only posts and pages are imported"). */
  skipped: string[];
  /** How the source's text was read, when some of its letters may have come out wrong (#5582): the review says it once. */
  readNote?: string;
  /** The site's own settings, when the source knows them: a database's (#3705), or the two an export of the whole site gives (#5966). */
  settings?: SourceSettings;
  /** The Redirection plugin's enabled rules (#6157), in the order it asks them: only a WordPress database holds them. */
  redirections?: SourceRedirection[];
  /**
   * A plain website's own files that no page shows (#4562): its stylesheets, kept in Assets in one ZIP file, and the
   * fonts and pictures they use, added to Assets on their own.
   */
  siteFiles?: SourceSiteFiles;
  /**
   * The colors and fonts a plain website's stylesheets declare outright (#5513), as entries the saved styles import
   * places (css-tokens.ts): offered at the review as defaults for the site's own styles.
   */
  brandTokens?: ImportEntry[];
}

/** A file of a plain website's folder (#4562), as the review found it: its path from the folder's top, and where it is. */
export interface SiteFile {
  rel: string;
  /** Inside the folder, checked to be (SourceMedia.path). */
  path: string;
  stamp?: string;
}

/** The ZIP file in Assets that keeps a plain website's stylesheets (#4562), as the review and the summary name it. */
export const WEBSITE_STYLESHEETS = 'Website stylesheets.zip';
/** The largest stylesheet of a plain website kept. */
export const MAX_STYLESHEET_BYTES = 1024 * 1024;

/** A plain website's stylesheets, and the fonts and pictures they use (#4562). */
export interface SourceSiteFiles {
  stylesheets: SiteFile[];
  fonts: SiteFile[];
  pictures: SiteFile[];
}

/**
 * Where a WordPress menu item goes (#3706), as the conversion found it:
 * - `post` or `page`: an item of the site by its ID, with its key when this read brings it, else why it doesn't (the
 *   plan still links one an earlier import of the site brought);
 * - `term`: a category's, tag's or other term's archive, by its grouping (#6153);
 * - `index`: the archive of the posts of `postType`, which is the blog's index when that type is imported;
 * - `home`: the old site's own address, which is the project's Home page;
 * - `url`: an address kept as it is; `none`: a label with no link (WordPress's `#` for a submenu's heading);
 * - `lost`: nothing an import can link to, and why.
 */
export type SourceMenuTarget =
  | { kind: 'post' | 'page'; postId: string; key?: string; why?: string }
  | { kind: 'term'; taxonomy: SourceGrouping; label: string; slug: string; namesake?: true }
  /**
   * A post type's index here. `postsPage`: in the place of the old site's posts page (#4102, #6127), as its old address
   * is, whichever post types are imported.
   */
  | { kind: 'index'; postType: string; postsPage?: true }
  | { kind: 'home' }
  | { kind: 'url'; url: string }
  | { kind: 'none' }
  /** `absentType`: it went to an item of that post type, and the source has no item of the type at all (#6203). */
  | { kind: 'lost'; why: string; absentType?: string };

/** A link of a WordPress menu: its menu item's ID, the item it is under (none at the top level), its words and target. */
export interface SourceMenuItem {
  id: string;
  parent?: string;
  label: string;
  newTab?: true;
  target: SourceMenuTarget;
}

/**
 * A WordPress navigation menu (#3706): its `nav_menu` term's ID (or slug, when the export names no ID), its name, the
 * theme locations it fills (only a database says: an export never does), and its items in the order the site shows
 * them, each after the item it is under.
 */
export interface SourceMenu {
  id: string;
  name: string;
  locations: string[];
  items: SourceMenuItem[];
}

/** The same file of the import's pictures, or of the review's downloads, as two references naming it share it. */
export const pictureFile = (m: Pick<SourceMedia, 'path' | 'downloaded'>) =>
  m.path === undefined ? undefined : `${m.downloaded ? 'downloaded' : 'source'}\n${m.path}`;

/**
 * The most new posts one import brings (#3652): those already in the project are counted apart, up to as many again,
 * for updating them.
 */
export const MAX_IMPORT_POSTS = 1000;
/** The most new pages one import brings, beside its posts, and again of those already in the project. */
export const MAX_IMPORT_PAGES = 200;

/**
 * Why an import leaves out `n` more posts or pages (#3652): beyond its limit of new ones, which importing the same
 * `source` again brings (null: a source whose posts can't be known again), or with `here`, beyond as many again of
 * those already in the project.
 */
export function overLimit(
  n: number,
  [one, many]: [string, string],
  max: number,
  source: 'export' | 'dump' | 'backup' | 'folder' | null,
  here = false
): string {
  const what = `${n.toLocaleString('en')} more ${n === 1 ? one : many}`;
  const most = max.toLocaleString('en');
  if (here) return `${what} already in the project: an import updates at most ${most}.`;
  return `${what}: an import brings at most ${most} new ones.${source ? ` Import the same ${source} again afterwards to bring the rest.` : ''}`;
}
/** How many posts the reader sends at a time (worker.ts): it never holds them all, nor one copy of them all to send. */
export const POSTS_PER_BATCH = 50;
/** The largest export file or Markdown file read, and the most all of a folder's Markdown files may hold. */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
export const MAX_MARKDOWN_FILE_BYTES = 2 * 1024 * 1024;
/** The largest picture imported, as the library takes them. */
export const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
/** Pictures an import brings as they are. An SVG drawing is brought too, rebuilt as Assets rebuilds one (media.ts). */
export const PICTURE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
