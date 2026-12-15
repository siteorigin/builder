/**
 * A WordPress site as WordPress keeps it (#3696), whatever it was read from: a WXR export (wxr.ts) or, later, a database
 * dump. Values are as WordPress stores them (titles and content as written, slugs still percent-encoded), so one
 * conversion (wordpress-source.ts) turns any of them into the import's posts and pages the same way. Nothing here is
 * XML, SQL or any other format's own.
 */
import type { MetaRows, PostMeta } from './wordpress-meta';
import type { SourceRedirection } from './wordpress-redirections';
import type { WordpressSeoPlugin } from '@shared/wordpress-migration';

/** A term an item is filed under: its taxonomy (`category`, `post_tag`, `portfolio_type`), slug and name. */
export interface WordPressItemTerm {
  /** Empty when the source names none. */
  taxonomy: string;
  slug: string;
  /** As WordPress keeps it, which may hold entities or markup. */
  name: string;
}

/**
 * One of the site's posts (`wp_posts` row): a post, a page, an attachment, a menu item, a revision or a custom type's
 * item, in the site's order. IDs, type, status, slug, parent, author and permalink are trimmed; the rest is as written.
 */
export interface WordPressItem {
  /** Its ID on the site; empty when the source gives none. */
  id: string;
  type: string;
  status: string;
  /** It has a password. */
  password: boolean;
  /** When it was published, in the site's time (`2019-03-01 10:00:00`), and in UTC: as written, possibly unreadable. */
  date: string;
  dateGmt: string;
  /** The date a feed gives it (`Fri, 01 Mar 2019 10:00:00 +0000`), read only when the other two can't be. */
  feedDate?: string;
  modified: string;
  modifiedGmt: string;
  /** As WordPress keeps it, percent-encoded. */
  slug: string;
  /** The ID of the item it is inside, or attached to; empty or `0` for none. */
  parent: string;
  /** WordPress's `menu_order`: NaN when the source's can't be read as a number. */
  menuOrder: number;
  title: string;
  content: string;
  excerpt: string;
  /** Its author's login. */
  author: string;
  /** Its address on the old site, when the source knows it; empty otherwise. */
  link: string;
  /**
   * A custom type's item whose address its source gives no evidence of (#6154): a database dump whose rewrite rules
   * name no base for its type. `link` stays empty until the author confirms one in the review: `base` is the one
   * WordPress gives a type registered as most are (`blog/tribe_events`), or the one confirmed (`confirmed`), and `path`
   * is what follows it (`wheel-school/`, with its parents' for a type whose items nest).
   */
  guessed?: { base: string; path: string; confirmed?: true };
  /**
   * Why its address on the old site can't be told from the source, when it can't (#6180): a WooCommerce product whose
   * address names a category the database leaves in doubt. `link` is then empty, and the author checks it on the old site.
   */
  linkUnsure?: string;
  /** What it is filed under, in the source's order. */
  terms: readonly WordPressItemTerm[];
  /** A post the site keeps at the top of its lists (#6159): an export's `wp:is_sticky`, a database's `sticky_posts`. */
  sticky?: true;
  meta: PostMeta;
  /** The values of each meta key it keeps more than once (#6204), in order: `meta` holds only the first of each. */
  metaRows?: MetaRows;
  /**
   * How many comments its readers could see under it (#6284, publicComments), absent for none: the count alone, never
   * who wrote them, what they say, or how many wait for moderation.
   */
  comments?: number;
  /** An attachment's file, by its address on the old site. */
  attachmentUrl?: string;
  /** An attachment's file type (`image/jpeg`), when the source says. */
  mimeType?: string;
}

/** A term the site defines: a category, a tag, or a term of another taxonomy (menus' `nav_menu` among them). */
export interface WordPressTerm {
  /** Its term ID. */
  id: string;
  taxonomy: string;
  /** As WordPress keeps it, percent-encoded. */
  slug: string;
  name: string;
  /**
   * The term ID of the term of its taxonomy this one is under, when it is under another (#4103, #6153): a nested
   * category's archive address names it, as a term's of a taxonomy whose addresses name its parents does.
   */
  parent?: string;
  /**
   * A Polylang language's settings (#6173), as WordPress keeps the term's description: a PHP-serialized array of its
   * locale (`fr_FR`), whether it runs right to left, and its flag. Read only for the `language` taxonomy's terms.
   */
  description?: string;
}

/**
 * One of the site's own taxonomies (#6153), as what registered it or the site's addresses say: never a category or
 * tag. A taxonomy the site says nothing of has none.
 */
export interface WordPressTaxonomy {
  /** Its key (`neighbourhood`, `tax_feature`). */
  key: string;
  /** Its name as the site shows it (`Neighbourhoods`), when what registered it keeps one. */
  label?: string;
  /**
   * The folder its terms' archives are served from under the site's installation (`suburb`, `blog/suburb`,
   * `index.php/suburb`), when the site's own addresses say (a database's rewrite rules): never guessed from its key.
   */
  folder?: string;
  /** Its archives' addresses name the term's parents before it (`suburb/cape-town/kalk-bay/`). */
  hierarchical?: true;
  /**
   * Whether its terms had pages a visitor could open (#6209), as what registered it says (ACF's or CPT UI's `public` and
   * `publicly_queryable`). Absent when nothing the import reads says: a taxonomy registered in code, whatever rewrite
   * rules WordPress kept for it (it writes them for a private taxonomy too).
   */
  public?: boolean;
  /** Nothing says whether it was public, and the site's rewrite rules ask for it nowhere: a hint it was private (#6209). */
  unserved?: true;
}

/** Polylang's taxonomy of languages (#6173): each term is one of the site's languages, and an item filed under one is in it. */
export const POLYLANG_LANGUAGES = 'language';

/** Polylang's taxonomy of translation sets (#6173): the items filed under one term are versions of each other. */
export const POLYLANG_TRANSLATIONS = 'post_translations';

export interface WordPressAuthor {
  /** What the site's items name them by (WordPressItem.author): their login in an export, their user ID in a database. */
  login: string;
  /** Their user ID on the site (`wp:author_id`, `users.ID`), when the source gives one: what a later import of the site knows them by. */
  id?: string;
  /** The name the site shows for them; empty when it has none. */
  name: string;
  /** What their archive's address spells (`/author/<slug>/`): WordPress's nicename, which an export gives as the login's own spelling. */
  slug?: string;
}

/** Whether a name is an email address, or reads as one (`ada@studio`): never shown as anyone's public name. */
export const isEmailShaped = (name: string): boolean => /[^\s@]@[^\s@]/.test(name);

/** A WordPress user ID as an import keeps one: a positive whole number, without leading zeros. */
export const WORDPRESS_USER_ID = /^[1-9]\d{0,19}$/;

/**
 * The name a WordPress author is shown by on the new site (#4339): the one the site shows for them, or else their login
 * in an export (a database's is never read), and never either while it is an email address, which WordPress shows by
 * default for a user who signed up with one. `Author <ID>` for one with neither, and '' for one without an ID either.
 */
export function wordpressAuthorName(author: Pick<WordPressAuthor, 'login' | 'id' | 'name'>): string {
  for (const name of [author.name, author.id === author.login ? '' : author.login]) {
    const t = name.replace(/\s+/g, ' ').trim();
    if (t && !isEmailShaped(t)) return t;
  }
  return author.id && WORDPRESS_USER_ID.test(author.id) ? `Author ${author.id}` : '';
}

/** The slug WordPress makes of a login for the address of its author's archive (sanitize_title): lowercase, accents folded, dots, slashes and spaces dashes, other characters gone. */
export function authorSlug(login: string): string {
  return login
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[./]/g, '-')
    .replace(/[^a-z0-9\s_-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A navigation menu (#3706): its `nav_menu` term, and the theme locations it fills. Its entries are the site's
 * `nav_menu_item` items filed under that term. Only a reader that knows the locations (a database's theme mods) fills it.
 */
export interface WordPressMenu {
  term: WordPressTerm;
  locations: string[];
}

/** The kinds of comment people write: an ordinary one, by its older blank type too, and a WooCommerce product's review. */
const READER_COMMENTS: ReadonlySet<string> = new Set(['', 'comment', 'review']);

/**
 * Whether a comment is one the old site's readers saw as part of a conversation (#6284): approved, and written by
 * someone. A pingback, a trackback, a shop's private order note or any other plugin's record is none.
 */
export const isReaderComment = (approved: string, type: string): boolean => approved.trim() === '1' && READER_COMMENTS.has(type.trim());

/** What an item keeps of its `count` readers' comments: nothing unless anyone could open the item, and so read them. */
export const publicComments = (item: { status: string; password: boolean }, count: number): { comments?: number } =>
  count > 0 && item.status === 'publish' && !item.password ? { comments: count } : {};

export interface WordPressSite {
  /** Where WordPress itself is installed (`siteurl`), when the source says. */
  url?: string;
  /** The site's own address (`home`): what its posts' addresses are on. Empty when the source gives none. */
  home: string;
  /** What the site's posts' IDs belong to, when its address is one: wordpressSiteKey of `home` when left out. */
  siteKey?: string;
  /** Its name (`blogname`), as WordPress keeps it. */
  name: string;
  /** Its language (`en-US`); empty when the source doesn't say. */
  language: string;
  /** Its tagline (`blogdescription`), as an export's channel describes the site, empty when it has
   *  none; a database keeps it among `options`. */
  description?: string;
  /** What the review says of how the export's text was read, when some of its letters may have come out wrong (#5582). */
  readNote?: string;
  /**
   * A database whose All in One SEO table could not be read in full (#6156): none of it was taken, so whether search
   * engines may list each item and its canonical address are not known.
   */
  aioseoUnread?: true;
  /** A database whose comments could not be read in full, or that holds no table of them (#6284): how many each item has is not known. */
  commentsUnread?: true;
  /** The Redirection plugin's enabled rules (#6157), in the order it asks them: only a database holds them. */
  redirections?: SourceRedirection[];
  /**
   * Why none of them was taken: the plugin's table could not be read in full (`damaged`), it holds more than are read
   * (`many`), or the plugin was turned off, so the old site followed none of them (`off`).
   */
  redirectionsUnread?: 'damaged' | 'many' | 'off';
  /** Every item, in the site's order. A conversion may consume them (wordpressSource's `consume`). */
  items: WordPressItem[];
  terms: WordPressTerm[];
  /** What the site says of its own taxonomies (#6153): only those it says something of. */
  /** Every one of the site's own taxonomies its terms and items name (#6153), with what the site says of each. */
  taxonomies?: WordPressTaxonomy[];
  authors: WordPressAuthor[];
  /**
   * The screen sizes its Elementor kit shows (#6166), as a mask (elementor.ts): set only on what a review keeps of a
   * site, whose items no longer hold the kit. Read from its items when left out.
   */
  elementorDevices?: number;
  /** Site options a reader keeps from its allowlist (#3689), by name. Carried, not imported yet. */
  options?: ReadonlyMap<string, string>;
  /** Carried, not imported yet. */
  menus?: WordPressMenu[];
  /** Where its uploads are, when the source says (a database's, #3704). */
  uploads?: WordPressUploads;
  /**
   * The one SEO plugin the site has active, when its database says (#6161): only its search settings are what the site
   * shows, whatever another plugin left behind in the posts' meta. Absent when the source doesn't say, or names none or several.
   */
  seoPlugin?: WordpressSeoPlugin;
  /**
   * Whether the site runs Elementor and SiteOrigin Page Builder, when its database says (#6319). Each keeps an item's
   * layout apart from its text and shows it in the text's place only while it runs: one turned off leaves its layouts
   * behind, and WordPress shows the text. Absent when the source doesn't say.
   */
  pageBuilders?: { elementor: boolean; pageBuilder: boolean };
}

/**
 * Where a WordPress site keeps its uploads (`_wp_upload_dir`): the address they are served from (`https://example.com/
 * wp-content/uploads`, or the site's own, a CDN's even, or one from the site's root), and the folders of the site's own
 * files they may be in, the likeliest first (`wp-content/uploads`, or the site's own `upload_path`), as path segments.
 * A picture at an address under `url` is the file under one of `folders` its rest names.
 */
export interface WordPressUploads {
  url: string;
  folders: string[][];
  /**
   * The site's place in a WordPress network (#3710), for a site read from a backup of the whole network: its blog ID,
   * and whether it is the network's main site. Its pictures are its own uploads alone, never another site's
   * (pictures.ts networkScoped).
   */
  network?: NetworkPlace;
}

/** A site's place in a WordPress network (#3710): its blog ID (`2`), and whether it is the network's main site. */
export interface NetworkPlace {
  id: string;
  main: boolean;
}

/**
 * The site key of a WordPress site at `home`: its http(s) address with its installation's path, which its posts' IDs
 * belong to. A site installed under a path is a site of its own: two installations on one host never share post IDs.
 */
export function wordpressSiteKey(home: string): string | undefined {
  try {
    const url = home ? new URL(home) : undefined;
    if (url && /^https?:$/.test(url.protocol)) return `${url.origin}${url.pathname.replace(/\/+$/, '')}`.slice(0, 400);
  } catch {
    // No address the site's posts can be known by.
  }
  return undefined;
}
