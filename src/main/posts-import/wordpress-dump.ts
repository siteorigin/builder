/**
 * A WordPress database dump (a `.sql` or `.sql.gz`, or the one inside a Duplicator or All-in-One WP Migration backup)
 * read into the WordPress site model (#3700), so a dump imports exactly as a WXR export of the same site would. What an
 * export says that a database leaves to WordPress's code (each item's address, its file's address, the site's language)
 * is rebuilt the way WordPress builds it.
 *
 * A database holds far more than an import uses: people's passwords and email addresses, orders, comments, every
 * plugin's settings. Only an allowlist is kept, as rows stream past: the columns sql-dump.ts decodes, the meta keys and
 * options below, and of each user only the name the site shows and the slug their archive's address spells. The dump is read twice: once for which items are kept,
 * so the second read lets go of the meta and terms of every other (an order's, a revision's) as soon as it reads them.
 * Nothing a row holds ever reaches an error message.
 */
import { promises as fs } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { ImportSite } from '@shared/api';
import type { RichPages } from '@shared/richtext';
import { openRegularFile } from '../regular-file';
import { folderLookup, networkScoped } from './pictures';
import { phpUnserialize } from './siteorigin';
import {
  DumpError,
  DumpPrefixError,
  DumpReader,
  MAX_TABLE_NAMES,
  type DumpReadOptions,
  type DumpRow,
  type DumpSite,
  type DumpSummary
} from './sql-dump';
import { keepSite, keptSite } from './kept-site';
import { segmentsWithin } from './media';
import { MAX_NETWORK_SITES, type DumpNetwork, type KnownPosts, type NetworkRead, type ReportProgress, type SourcePost } from './source';
import { blogId, blogPrefix, offeredSite } from './network';
import { archiveStamp } from './files';
import { postMeta, type PostMeta } from './wordpress-meta';
import { SEO_META_KEYS } from './wordpress-seo';
import {
  wordpressSiteKey,
  type NetworkPlace,
  type WordPressItem,
  type WordPressItemTerm,
  type WordPressMenu,
  type WordPressSite,
  type WordPressTerm
} from './wordpress-site';
import { wordpressSource } from './wordpress-source';
import { MENU_ITEM_META } from './wordpress-menus';
import type { SiteKeeping, WordPressRead } from './wxr';

/** The columns read of each of WordPress's tables: nothing else in them is ever decoded. */
const TABLES = {
  // A post's password is read only to tell that it has one.
  posts: [
    'ID',
    'post_author',
    'post_date',
    'post_date_gmt',
    'post_content',
    'post_title',
    'post_excerpt',
    'post_status',
    'post_password',
    'post_name',
    'post_modified',
    'post_modified_gmt',
    'post_parent',
    'guid',
    'menu_order',
    'post_type',
    'post_mime_type'
  ],
  postmeta: ['meta_id', 'post_id', 'meta_key', 'meta_value'],
  terms: ['term_id', 'name', 'slug'],
  term_taxonomy: ['term_taxonomy_id', 'term_id', 'taxonomy', 'parent'],
  term_relationships: ['object_id', 'term_taxonomy_id'],
  // A user's display name and nicename (the slug their public archive's address spells): never their login, password,
  // email address or any other detail.
  users: ['ID', 'user_nicename', 'display_name'],
  options: ['option_name', 'option_value']
} as const satisfies Record<string, readonly string[]>;

/**
 * Options read only to rebuild what WordPress's code would, and never kept: the active theme, the category a post
 * filed under none is addressed by, the active plugins (whether an SEO plugin's primary category names an address),
 * and WooCommerce's address for its products.
 */
const WORKING_OPTIONS = new Set(['stylesheet', 'default_category', 'active_plugins', 'woocommerce_permalinks']);

/** The SEO plugins whose primary category a post's address names while they are active, by their folder, with the meta key each keeps it in. */
const PRIMARY_CATEGORY_PLUGINS: ReadonlyArray<readonly [string, string]> = [
  ['wordpress-seo/', '_yoast_wpseo_primary_category'],
  ['seo-by-rank-math/', 'rank_math_primary_category'],
  ['wp-seopress/', '_seopress_robots_primary_cat']
];

/** The meta of an attachment the import reads: its file, its sizes, its description. Kept only for attachments. */
const ATTACHMENT_META = new Set(['_wp_attached_file', '_wp_attachment_metadata', '_wp_attachment_image_alt']);

/**
 * The post meta a dump keeps: what the import reads (wordpress-source.ts, wordpress-meta.ts, and every SEO plugin's
 * key wordpress-seo.ts reads), and a menu item's (#3706, wordpress-menus.ts), kept only for menu items. Every other key is let go of as its row is read.
 */
export const WORDPRESS_META_KEYS: ReadonlySet<string> = new Set([
  '_thumbnail_id',
  'panels_data',
  '_elementor_data',
  '_elementor_edit_mode',
  'footnotes',
  ...SEO_META_KEYS,
  ...PRIMARY_CATEGORY_PLUGINS.map(([, key]) => key),
  ...ATTACHMENT_META,
  ...MENU_ITEM_META
]);

/**
 * The site's options a dump keeps in the model (#3705, #3706), by name: its addresses, name, tagline, language, front
 * page, icon, and its uploads' and addresses' settings. The active theme's custom logo is kept as `custom_logo`. Every
 * other option is let go of as its row is read.
 */
export const WORDPRESS_OPTIONS: ReadonlySet<string> = new Set([
  'siteurl',
  'home',
  'blogname',
  'blogdescription',
  'WPLANG',
  'permalink_structure',
  'category_base',
  'tag_base',
  'show_on_front',
  'page_on_front',
  'page_for_posts',
  'site_icon',
  'upload_path',
  'upload_url_path'
]);

/**
 * Kinds of item a WXR export never holds (revisions), or that hold people's private details or a site's settings rather
 * than content (orders, privacy requests, contact form messages, the Customizer's drafts): never kept.
 */
const DROPPED_TYPES = new Set([
  'revision',
  'shop_order',
  'shop_order_refund',
  'shop_order_placehold',
  'shop_subscription',
  'shop_coupon',
  'shop_webhook',
  'user_request',
  'feedback',
  'wpforms',
  'wpforms_log',
  'customize_changeset',
  'oembed_cache'
]);
const isDropped = (type: string, status: string) => DROPPED_TYPES.has(type) || type.startsWith('flamingo_') || status === 'auto-draft';

/** WordPress's own kinds of item besides pages and attachments, which `get_permalink` addresses as it does a post. */
const BUILT_IN_TYPES = new Set([
  'post',
  'revision',
  'nav_menu_item',
  'custom_css',
  'customize_changeset',
  'oembed_cache',
  'user_request',
  'wp_block',
  'wp_template',
  'wp_template_part',
  'wp_global_styles',
  'wp_navigation',
  'wp_font_family',
  'wp_font_face'
]);

/** A row's values: an object with no prototype, as sql-dump.ts gives it. */
type Row = Record<string, string | null>;
const text = (row: Row, column: string) => row[column] ?? '';
const trimmed = (row: Row, column: string) => text(row, column).trim();
/** An ID as the number it is, however the dump wrote it (`011` and `+11` are `11`, as MySQL reads them), so one item is never two. */
const idOf = (row: Row, column: string) => {
  const id = trimmed(row, column);
  return /^\+?\d+$/.test(id) ? id.replace(/^\+?0*(?=\d)/, '') : id;
};
const POSITIVE_ID = /^[1-9]\d{0,19}$/;

/** What is kept of the dump's rows as they stream past, put together once the whole dump has been read. */
class Kept {
  readonly posts: Row[] = [];
  /** Each item's meta: its `meta_id`, key and value. */
  readonly meta = new Map<string, Array<[string, string, string]>>();
  readonly terms = new Map<string, { name: string; slug: string }>();
  readonly taxonomies = new Map<string, { termId: string; taxonomy: string; parent: string }>();
  readonly relationships = new Map<string, string[]>();
  /** Each user's display name and nicename, by their ID. */
  readonly users = new Map<string, { name: string; slug: string }>();
  readonly options = new Map<string, string>();
  /** Each theme's mods that are kept, by its stylesheet, until the active one is known. */
  readonly themeMods = new Map<string, ThemeMods>();

  /** A kept item the first read never saw: the dump changed between its reads. */
  changed = false;

  /** `items`: the IDs of the items kept, from the dump's first read; `excluded`, those it found a dropped item under. */
  constructor(
    private readonly items: ReadonlySet<string>,
    private readonly excluded: ReadonlySet<string>
  ) {}

  row({ table, values }: DumpRow): void {
    switch (table) {
      case 'posts': {
        const id = idOf(values, 'ID');
        values.ID = id;
        values.post_parent = idOf(values, 'post_parent');
        const dropped = isDropped(trimmed(values, 'post_type'), trimmed(values, 'post_status'));
        if (!this.items.has(id)) {
          if (!dropped && !this.excluded.has(id)) this.changed = true;
          return;
        }
        if (dropped) return;
        // Whether it has a password, never what it is.
        values.post_password = text(values, 'post_password') ? '1' : '';
        this.posts.push(values);
        return;
      }
      case 'postmeta': {
        const key = text(values, 'meta_key');
        const id = idOf(values, 'post_id');
        if (!WORDPRESS_META_KEYS.has(key) || !this.items.has(id)) return;
        push(this.meta, id, [idOf(values, 'meta_id'), key, text(values, 'meta_value')]);
        return;
      }
      case 'terms':
        this.terms.set(idOf(values, 'term_id'), { name: text(values, 'name'), slug: trimmed(values, 'slug') });
        return;
      case 'term_taxonomy':
        this.taxonomies.set(idOf(values, 'term_taxonomy_id'), {
          termId: idOf(values, 'term_id'),
          taxonomy: trimmed(values, 'taxonomy'),
          parent: idOf(values, 'parent')
        });
        return;
      case 'term_relationships': {
        const id = idOf(values, 'object_id');
        if (this.items.has(id)) push(this.relationships, id, idOf(values, 'term_taxonomy_id'));
        return;
      }
      case 'users': {
        // One without a display name still wrote its posts: the import names them otherwise (wordpressAuthorName).
        const id = idOf(values, 'ID');
        if (id) this.users.set(id, { name: trimmed(values, 'display_name'), slug: trimmed(values, 'user_nicename') });
        return;
      }
      case 'options': {
        const name = text(values, 'option_name');
        if (WORDPRESS_OPTIONS.has(name) || WORKING_OPTIONS.has(name)) this.options.set(name, text(values, 'option_value'));
        // Read now, keeping only the mods the import uses: the rest of a theme's settings never stand anywhere.
        else if (name.startsWith('theme_mods_'))
          this.themeMods.set(name.slice('theme_mods_'.length), themeMods(text(values, 'option_value')));
        return;
      }
    }
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** What the import uses of a theme's mods: its custom logo's attachment ID, and which menu (by term ID) fills each of its locations. */
interface ThemeMods {
  logo?: string;
  locations: Array<[string, string]>;
}

/** The mods kept of a `theme_mods_<theme>` option, PHP's serialized form. A value that can't be read keeps none. */
function themeMods(value: string): ThemeMods {
  const mods = phpUnserialize(value);
  if (!mods || typeof mods !== 'object' || Array.isArray(mods)) return { locations: [] };
  const id = (v: unknown) =>
    (typeof v === 'number' || typeof v === 'string') && POSITIVE_ID.test(String(v).trim()) ? String(v).trim() : undefined;
  const logo = id(mods.custom_logo);
  const places = mods.nav_menu_locations;
  const locations =
    places && typeof places === 'object' && !Array.isArray(places)
      ? Object.entries(places).flatMap(([location, v]): Array<[string, string]> => (id(v) ? [[location, id(v)!]] : []))
      : [];
  return { ...(logo ? { logo } : {}), locations };
}

const NO_META: PostMeta = postMeta([]);
const NO_TERMS: readonly WordPressItemTerm[] = [];

/** A dump's bytes: one file, or several read one after another as one dump (Duplicator's schema, then each table's). */
export type DumpFiles = AsyncIterable<Uint8Array> | Array<AsyncIterable<Uint8Array>>;

/** Read dump `files`, each gzipped or not, one after another, as one dump. */
async function readFiles(files: DumpFiles, options: DumpReadOptions): Promise<DumpSummary> {
  const reader = new DumpReader(options);
  for (const file of Array.isArray(files) ? files : [files]) await reader.read(file);
  return reader.finish();
}

export interface DumpSiteOptions {
  /** The site's table prefix, for a dump holding more than one site's tables: found from the dump otherwise. */
  prefix?: string;
  /** The database the site's tables are in, for a dump of several: null for those it names in none. */
  schema?: string | null;
  /**
   * The site's addresses as what holds the dump says them (a backup's own record of them, #3703), for a site whose
   * options name none: its options' always come first, since they are what its content's addresses were made from.
   * `uploads`, where it says the site served its uploads from, is for a site whose options name no address or folder
   * for them: `wp-config.php`'s `UPLOADS` moves them without the database saying (#4437).
   */
  addresses?: { home?: string; siteurl?: string; uploads?: string };
  /**
   * The active theme's stylesheet and the active plugins' files as what holds the dump records them (a `.wpress`
   * backup's `package.json`, #4104), for a site whose options leave them blank, as All-in-One WP Migration writes
   * them: its options' always come first.
   */
  active?: { stylesheet?: string; plugins?: readonly string[] };
  signal?: AbortSignal;
  /** Every file must end with its end marker, as each of Duplicator's files of a table does: one without was cut short. */
  ended?: boolean;
  /**
   * The site's place in a WordPress network whose whole database the dump is (#3710), and the network's base prefix
   * (`base`), which the users the network's sites share are under: `prefix` is the site's own tables'.
   */
  network?: NetworkPlace & { base: string };
}

/**
 * The WordPress site the dump `open` gives the bytes of (afresh each time it is called: the dump is read twice), in one
 * file or several.
 * Throws a DumpError (a DumpPrefixError naming the sites found when the dump holds more than one) for a dump that can't
 * be read or holds no WordPress site, never quoting what a row held.
 */
export async function readDumpSite(open: () => DumpFiles, options: DumpSiteOptions = {}): Promise<WordPressSite> {
  return readSiteRows(open, await readSiteItems(open, options), options);
}

/** What a dump's first read finds (readDumpSite): the items kept, and where the site's tables are. */
interface SiteItems {
  kept: Kept;
  /** Whether the site has any items at all, dropped ones included. */
  any: boolean;
  summary: DumpSummary;
}

/** The read options both of readDumpSite's reads find the site's tables by, alike, from the same bytes. */
const siteAt = ({ prefix, schema, signal }: DumpSiteOptions) => ({
  ...(prefix !== undefined ? { prefix } : {}),
  ...(schema !== undefined ? { schema } : {}),
  ...(signal ? { signal } : {})
});

/** readDumpSite's first read: which items are kept, their IDs alone. */
async function readSiteItems(open: () => DumpFiles, options: DumpSiteOptions): Promise<SiteItems> {
  const { prefix, ended = false } = options;
  // An ID any dropped row has (an order written over a post) is never kept, so nothing filed under it is.
  const items = new Set<string>();
  const dropped = new Set<string>();
  const summary = await readFiles(open(), {
    tables: { posts: ['ID', 'post_type', 'post_status'] },
    ...siteAt(options),
    onRow: ({ values }) =>
      (isDropped(trimmed(values, 'post_type'), trimmed(values, 'post_status')) ? dropped : items).add(idOf(values, 'ID'))
  });
  const { tables, completed } = summary;
  if (ended && !completed) throw new DumpError('one of its files ends before its end marker, so it was cut short.');
  // A prefix given (a backup's own, #3704) reads only the tables it names: one that names none is said so, never read as
  // an empty site.
  if (prefix !== undefined && tables.length < MAX_TABLE_NAMES && !tables.some((t) => t.toLowerCase() === `${prefix}posts`.toLowerCase()))
    throw new DumpError(`it holds no WordPress tables named with the prefix ${JSON.stringify(prefix)}.`);
  const any = items.size > 0 || dropped.size > 0;
  for (const id of dropped) items.delete(id);
  return { kept: new Kept(items, dropped), any, summary };
}

/** readDumpSite's second read: the site, of the items its first kept. */
async function readSiteRows(open: () => DumpFiles, { kept, any }: SiteItems, options: DumpSiteOptions): Promise<WordPressSite> {
  const { addresses, active, network } = options;
  // A network's site shares the network's users, under its base prefix (#3710).
  await readFiles(open(), {
    tables: TABLES,
    ...siteAt(options),
    ...(network ? { named: { users: `${network.base}users` } } : {}),
    onRow: (row) => kept.row(row)
  });
  if (kept.changed) throw new DumpError('it changed while it was being read.');
  // A WordPress site has its options and its posts (#3701): tables of WordPress's shape without them are no site's.
  if (!kept.options.size) throw new DumpPrefixError('it holds no WordPress posts and options tables.', []);
  if (!any) throw new DumpError('its WordPress site holds no posts or pages.');
  // Rows stand only once the whole dump has been read: a damaged one fails above, with nothing of it put together.
  return assemble(kept, addresses, network, active);
}

/** What a network's site says of itself in its options (#3710): its name and addresses, as written; each absent when it gives none. */
export interface NetworkSiteNames {
  blogname?: string;
  home?: string;
  siteurl?: string;
}

const NAME_OPTIONS = ['blogname', 'home', 'siteurl'] as const;

/**
 * What each of a network's sites (`sites`, each by its blog ID and its own tables' prefix) says of itself (#3710), read
 * from dump `open` in one read: of each site's options table, only its name and addresses. Nothing of any other table,
 * or any other option, is read. Throws a DumpError for a dump that can't be read.
 */
export async function readNetworkNames(
  open: () => DumpFiles,
  sites: ReadonlyArray<{ id: string; prefix: string }>,
  signal?: AbortSignal
): Promise<Map<string, NetworkSiteNames>> {
  return (await readNetwork(open, sites, { ...(signal ? { signal } : {}) })).names;
}

/** What one read of a network's dump finds of its sites (readNetwork). */
interface NetworkFound {
  names: Map<string, NetworkSiteNames>;
  /** The sites the network's `<base>blogs` lists, by blog ID, but those marked deleted or spam: with no roster asked for, empty. */
  listed: Set<string>;
}

/**
 * readNetworkNames' read, in database `schema` when one is given, and with `roster` (the network's base prefix), of the
 * sites its `<base>blogs` lists too (#4438): only each one's blog ID and whether it is deleted or spam.
 */
async function readNetwork(
  open: () => DumpFiles,
  sites: ReadonlyArray<{ id: string; prefix: string }>,
  { signal, schema, roster }: { signal?: AbortSignal; schema?: string | null; roster?: string }
): Promise<NetworkFound> {
  const out: NetworkFound = { names: new Map(), listed: new Set() };
  if (!sites.length) return out;
  const tables: Record<string, readonly string[]> = {};
  const named: Record<string, string> = {};
  for (const { id, prefix } of sites) {
    tables[`site_${id}`] = ['option_name', 'option_value'];
    named[`site_${id}`] = `${prefix}options`;
  }
  if (roster !== undefined) {
    tables.blogs = ['blog_id', 'deleted', 'spam'];
    named.blogs = `${roster}blogs`;
  }
  await readFiles(open(), {
    tables,
    prefix: sites[0].prefix,
    named,
    ...(schema !== undefined ? { schema } : {}),
    ...(signal ? { signal } : {}),
    onRow: ({ table, values }) => {
      if (table === 'blogs') {
        const id = blogId(text(values, 'blog_id'));
        const flagged = (column: string) => text(values, column).trim() === '1';
        // Only the sites asked about: a roster's other rows have no tables of their own to read.
        if (id !== null && Object.hasOwn(tables, `site_${id}`) && !flagged('deleted') && !flagged('spam')) out.listed.add(id);
        return;
      }
      // A site with any options has tables to read, whether or not it names itself.
      const id = table.slice('site_'.length);
      const site = out.names.get(id) ?? {};
      out.names.set(id, site);
      const option = NAME_OPTIONS.find((n) => n === text(values, 'option_name'));
      // WordPress keeps one of each: a second row of one is never taken over the first.
      if (option) site[option] ??= text(values, 'option_value');
    }
  });
  return out;
}

/** A network's dump with more sites than Import offers to choose from (#4438). */
class TooManySites extends Error {}

/**
 * The sites of the WordPress network whose whole database a dump is (#4438), found from the first read's `summary` (the
 * found site's prefix, its database, and the tables the dump holds): each site its `<base>blogs` lists, but those
 * deleted or spam, that has its own posts and options tables (`<base><id>_…`, the main site's the base's) and options
 * in them, as an author would see it named. Null when the dump is no network's, or holds no site but its main one:
 * then the found site is the one read, as before.
 */
async function dumpNetworkSites(
  open: () => DumpFiles,
  summary: DumpSummary,
  signal?: AbortSignal,
  /** Called before the dump is read again for the network's sites, when it is. */
  reading?: () => void
): Promise<{ sites: ImportSite[]; base: string; schema: string | null } | null> {
  const { prefix: base, schema } = summary;
  if (base === null) return null;
  // Only the tables in the found site's database: another's are no site of its network.
  const lower = new Set(summary.networkTables.filter((t) => t.schema === schema).map((t) => t.name.toLowerCase()));
  const b = base.toLowerCase();
  if (!lower.has(`${b}blogs`)) return null;
  // Each site with its own tables, as the dump names them: its posts and options both.
  const ids = new Set<string>(['1']);
  for (const t of lower) {
    const m = t.startsWith(b) ? /^(\d{1,18})_options$/.exec(t.slice(b.length)) : null;
    if (m && blogId(m[1]) === m[1] && lower.has(`${b}${m[1]}_posts`)) ids.add(m[1]);
    if (ids.size > MAX_NETWORK_SITES) throw new TooManySites();
  }
  if (ids.size < 2) return null;
  const candidates = [...ids].sort(byId).map((id) => ({ id, prefix: blogPrefix(base, id) }));
  reading?.();
  const { names, listed } = await readNetwork(open, candidates, { ...(signal ? { signal } : {}), schema, roster: base });
  // A site the network lists with options of its own to read.
  const sites = candidates
    .filter(({ id }) => listed.has(id) && names.has(id))
    .map(({ id }) => {
      const own = names.get(id)!;
      return offeredSite(id, own.blogname, [own.home, own.siteurl], id === '1');
    });
  if (!sites.some((s) => s.id !== '1')) return null;
  return { sites, base, schema };
}

/** Numeric IDs in order, however long: `9` before `10`. */
const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
/** Names compared as a database's Unicode collation compares them: without regard to case or accents. */
const NAMES = new Intl.Collator('en', { sensitivity: 'base' });
/** By name, as WordPress lists an item's terms, then by ID so two of one name always come in one order. */
const byName = (a: WordPressTerm, b: WordPressTerm) => NAMES.compare(a.name, b.name) || byId(a.id, b.id);
const untrailed = (s: string) => s.replace(/\/+$/, '');

/** The site the kept rows make, with WordPress's addresses and names as its code would give them. */
function assemble(
  kept: Kept,
  addresses: DumpSiteOptions['addresses'] = {},
  network?: NetworkPlace,
  active: DumpSiteOptions['active'] = {}
): WordPressSite {
  const option = (name: string) => (kept.options.get(name) ?? '').trim();
  const usable = (url: string | undefined) =>
    typeof url === 'string' && /^https?:\/\/[^/\s]/i.test(url.trim()) && URL.canParse(url.trim()) ? untrailed(url.trim()) : '';
  // Each address as the site's options name it; what holds the dump gives one (#3703) only where its option names no
  // web address (left empty, or `localhost`), so the site still has the address its posts are known by.
  const own = (name: string) => untrailed(option(name));
  const pick = (name: 'siteurl' | 'home') => usable(own(name)) || usable(addresses[name]) || own(name);
  const siteUrl = pick('siteurl');
  // A site that names no address of its own is at WordPress's, as WordPress reads it.
  const home = pick('home') || siteUrl;
  const siteKey = wordpressSiteKey(home);

  // Terms, each by its term taxonomy ID too, which is what an item is filed by.
  const terms: WordPressTerm[] = [];
  const filedAs = new Map<string, WordPressTerm>();
  const categoryParents = new Map<string, string>();
  for (const [ttId, t] of kept.taxonomies) {
    const term = kept.terms.get(t.termId);
    if (!term || !t.taxonomy) continue;
    const under = t.taxonomy === 'category' && POSITIVE_ID.test(t.parent) ? t.parent : '';
    const entry: WordPressTerm = {
      id: t.termId,
      taxonomy: t.taxonomy,
      slug: term.slug,
      name: term.name,
      ...(under ? { parent: under } : {})
    };
    filedAs.set(ttId, entry);
    terms.push(entry);
    if (t.taxonomy === 'category') categoryParents.set(t.termId, t.parent);
  }
  kept.terms.clear();
  kept.taxonomies.clear();
  // Categories, then tags, then every other taxonomy's terms, as an export lists them.
  const rank = (t: WordPressTerm) => (t.taxonomy === 'category' ? 0 : t.taxonomy === 'post_tag' ? 1 : 2);
  terms.sort((a, b) => rank(a) - rank(b) || byId(a.id, b.id));
  const categories = new Map(terms.filter((t) => t.taxonomy === 'category').map((t) => [t.id, t]));

  // The active theme's custom logo, and its menus' locations.
  const mods = kept.themeMods.get(option('stylesheet') || (active.stylesheet ?? '').trim()) ?? { locations: [] };
  kept.themeMods.clear();
  const options = new Map<string, string>();
  for (const [name, value] of kept.options) if (WORDPRESS_OPTIONS.has(name)) options.set(name, value);
  if (mods.logo) options.set('custom_logo', mods.logo);
  const menus: WordPressMenu[] = terms
    .filter((t) => t.taxonomy === 'nav_menu')
    .map((term) => ({ term, locations: mods.locations.filter(([, id]) => id === term.id).map(([location]) => location) }));

  kept.posts.sort((a, b) => byId(trimmed(a, 'ID'), trimmed(b, 'ID')));
  const posts = new Map(kept.posts.map((p) => [trimmed(p, 'ID'), p]));
  // Each item's meta: an attachment's only for an attachment, a menu item's only for a menu item, and none for an item
  // that isn't kept (an order's, a revision's).
  const metas = new Map<string, PostMeta>();
  for (const [id, p] of posts) {
    const type = trimmed(p, 'post_type');
    // In the order WordPress reads them, so a key kept twice reads as the first.
    const rows = (kept.meta.get(id) ?? [])
      .filter(([, key]) => (ATTACHMENT_META.has(key) ? type === 'attachment' : MENU_ITEM_META.has(key) ? type === 'nav_menu_item' : true))
      .sort((a, b) => byId(a[0], b[0]));
    metas.set(id, rows.length ? postMeta(rows.map(([, key, value]) => [key, value] as const)) : NO_META);
  }
  kept.meta.clear();
  // A list, or an object once a plugin before the last was turned off and left a gap in its keys.
  const listed = phpUnserialize(option('active_plugins'));
  const fromDump = listed && typeof listed === 'object' ? Object.values(listed).filter((a): a is string => typeof a === 'string') : [];
  // The record stands in only for a list the dump left empty, as the plugin writes it, never for one that names something.
  const left = !listed || (typeof listed === 'object' && Object.keys(listed).length === 0);
  const activePlugins = left ? [...(active.plugins ?? [])] : fromDump;
  const primaryKeys = PRIMARY_CATEGORY_PLUGINS.filter(([folder]) => activePlugins.some((a) => a.startsWith(folder))).map(([, key]) => key);
  const uploads = siteUploads(siteUrl || home, option('upload_path'), option('upload_url_path'), network, addresses.uploads);
  // WooCommerce's products are at its product base (`product` unless the shop chose another), never under the structure's front.
  const shop = phpUnserialize(option('woocommerce_permalinks'));
  const productBase =
    shop && typeof shop === 'object' && !Array.isArray(shop) && typeof shop.product_base === 'string'
      ? shop.product_base.replace(/^\/+|\/+$/g, '')
      : '';
  const links = new Permalinks(
    home,
    option('permalink_structure'),
    posts,
    productBase && !productBase.includes('%') ? productBase : 'product',
    option('show_on_front') === 'page' ? option('page_on_front') : '',
    (id) => {
      const filed = (kept.relationships.get(id) ?? []).flatMap((tt) => {
        const t = filedAs.get(tt);
        return t?.taxonomy === 'category' ? [t] : [];
      });
      return categoryPath(filed, metas.get(id) ?? NO_META, primaryKeys, categories, categoryParents, option('default_category'));
    }
  );

  const items: WordPressItem[] = [];
  const authors = new Set<string>();
  for (const p of kept.posts) {
    const id = trimmed(p, 'ID');
    const type = trimmed(p, 'post_type');
    const meta = metas.get(id) ?? NO_META;
    const filed = (kept.relationships.get(id) ?? []).flatMap((tt) => filedAs.get(tt) ?? []);
    filed.sort(byName);
    const author = idOf(p, 'post_author');
    if (kept.users.has(author)) authors.add(author);
    const fileUrl = type === 'attachment' ? attachmentUrl(p, meta, uploads, network) : '';
    const mimeType = type === 'attachment' ? trimmed(p, 'post_mime_type') : '';
    items.push({
      id,
      type,
      status: trimmed(p, 'post_status'),
      password: !!text(p, 'post_password'),
      date: text(p, 'post_date'),
      dateGmt: text(p, 'post_date_gmt'),
      modified: text(p, 'post_modified'),
      modifiedGmt: text(p, 'post_modified_gmt'),
      slug: trimmed(p, 'post_name'),
      parent: trimmed(p, 'post_parent'),
      menuOrder: Number(trimmed(p, 'menu_order')),
      title: text(p, 'post_title'),
      content: text(p, 'post_content'),
      excerpt: text(p, 'post_excerpt'),
      // Its author by their user ID, which `authors` names and gives a slug: their login is never read.
      author: kept.users.has(author) ? author : '',
      link: links.of(p),
      terms: filed.length ? filed.map(({ taxonomy, slug, name }) => ({ taxonomy, slug, name })) : NO_TERMS,
      meta,
      ...(fileUrl ? { attachmentUrl: fileUrl } : {}),
      ...(mimeType ? { mimeType } : {})
    });
  }
  const language = option('WPLANG');
  return {
    ...(siteUrl ? { url: siteUrl } : {}),
    home,
    ...(siteKey ? { siteKey } : {}),
    name: kept.options.get('blogname') ?? '',
    // As WordPress names it in an export: `de-DE`, or `en-US` when the site has chosen none.
    language: (language || 'en_US').replace(/_/g, '-'),
    items,
    terms,
    // Only the authors of what is kept, by user ID, with the slug WordPress keeps for them (an export's spells the same).
    authors: [...authors].sort(byId).map((login) => {
      const { name, slug } = kept.users.get(login)!;
      return { login, id: login, name, ...(slug ? { slug } : {}) };
    }),
    options,
    menus,
    uploads: {
      url: uploadsBase(uploads.url, option('upload_url_path')),
      folders: uploads.folders,
      ...(network ? { network: { id: network.id, main: network.main } } : {})
    }
  };
}

/**
 * Where a site keeps its uploads (`_wp_upload_dir`): the address they are served from, the folder `upload_path` names
 * (`path`, untrailed), and the folders of the site's own files they may be in (uploadsFolders). A network's site past
 * its main one (#3710) keeps them in a folder of its own: `sites/<id>` under its uploads, or on a network made before
 * WordPress 3.5, `blogs.dir/<id>/files`, which `upload_path` names and the site serves at its own `/files`.
 */
function siteUploads(
  siteUrl: string,
  uploadPath: string,
  uploadUrlPath: string,
  network?: NetworkPlace,
  served?: string
): { url: string; path: string; folders: string[][] } {
  const path = untrailed(uploadPath);
  const url = uploadsUrl(siteUrl, uploadPath, uploadUrlPath, served);
  const folders = uploadsFolders(path);
  if (!network || network.main) return { url, path, folders };
  const id = network.id;
  // A .wpress holds what `wp-content` does, a Duplicator backup the site's own folder: each is looked in.
  if (blogsDir(id).test(path.replace(/\\/g, '/')))
    return {
      url: withoutLogin(`${siteUrl}/files`),
      path,
      folders: [
        ['blogs.dir', id, 'files'],
        ['wp-content', 'blogs.dir', id, 'files'],
        ['blogs.dir', id]
      ]
    };
  return {
    url: `${url}/sites/${id}`,
    path,
    folders: [...folders.map((f) => [...f, 'sites', id]), ['uploads', 'sites', id], ['wp-content', 'uploads', 'sites', id]]
  };
}

/** An old network's folder of a site's uploads (`wp-content/blogs.dir/2/files`), as `upload_path` names it, at its end. */
const blogsDir = (id: string) => new RegExp(`(?:^|/)blogs\\.dir/${id}/files$`);

/** The most folders an uploads folder named from the server's root is looked for as. */
const MAX_UPLOADS_FOLDERS = 16;

/**
 * The folders of the site's own files its uploads may be in, the likeliest first, as path segments: `upload_path`
 * when it names one of its own, as WordPress reads it from the site's folder (none for `wp-content/uploads`). One named
 * from the server's root (`/var/www/site/media`) is in the site's folder, wherever that was on the server, so each
 * of its ends is a likely place (`site/media`, `media`). None when it names a folder that can't be one of the site's.
 */
function uploadsFolders(uploadPath: string): string[][] {
  const absolute = SERVER_PATH.test(uploadPath);
  const path = untrailed(uploadPath.replace(/\\/g, '/').replace(/^\.\//, ''));
  if (!path) return [];
  const segments = segmentsWithin([], absolute ? path.replace(/^[A-Za-z]:/, '') : path);
  // WordPress's own folder, however spelled, is where any upload is looked for already, in the order an export's are.
  if (!segments || (!absolute && segments.join('/') === 'wp-content/uploads')) return [];
  if (!absolute) return [segments];
  return segments.slice(-MAX_UPLOADS_FOLDERS).map((_, i, all) => all.slice(i));
}

/**
 * The category a post's address names when the site's addresses hold `%category%`: the one an active SEO plugin
 * (`primaryKeys`) marks as primary when the post is filed under it, as the old site served it; else its category with
 * the lowest ID, as WordPress picks; with the categories above it (`farming/soil`). A post under none names the site's
 * default category alone.
 */
function categoryPath(
  filed: WordPressTerm[],
  meta: PostMeta,
  primaryKeys: readonly string[],
  categories: ReadonlyMap<string, WordPressTerm>,
  parents: ReadonlyMap<string, string>,
  fallback: string
): string {
  if (!filed.length) return categories.get(fallback)?.slug ?? '';
  const lowest = [...filed].sort((a, b) => byId(a.id, b.id))[0];
  const marked = primaryKeys.map((k) => meta.get(k)?.trim()).find((m) => m && filed.some((c) => c.id === m));
  const chosen = (marked && categories.get(marked)) || lowest;
  const path = [chosen.slug];
  const seen = new Set([chosen.id]);
  for (let parent = parents.get(chosen.id) ?? ''; POSITIVE_ID.test(parent) && !seen.has(parent); parent = parents.get(parent) ?? '') {
    seen.add(parent);
    const term = categories.get(parent);
    if (!term) break;
    path.unshift(term.slug);
  }
  return path.join('/');
}

/**
 * Where WordPress serves the site's uploads from (`_wp_upload_dir`): its own address for them, else the folder it names,
 * under the site's address. A site that names neither is at `served`, the address what holds the dump gives for them,
 * else at `wp-content/uploads` under the site's.
 */
function uploadsUrl(siteUrl: string, uploadPath: string, uploadUrlPath: string, served?: string): string {
  if (uploadUrlPath) return untrailed(withoutLogin(uploadUrlPath));
  const path = untrailed(uploadPath);
  // A path from the server's root (`/var/www/…`, `C:\inetpub\…`) is a folder on the server, not an address.
  if (!path || path === 'wp-content/uploads' || SERVER_PATH.test(path))
    return served && matchable(served) ? served : withoutLogin(`${siteUrl}/wp-content/uploads`);
  return withoutLogin(`${siteUrl}/${path}`);
}

/** Whether a picture's address can be told to be under `url` (MediaTable): its path is the root, or names a folder. */
function matchable(url: string): boolean {
  const { pathname } = new URL(url);
  return pathname === '/' || !!segmentsWithin([], pathname);
}

/** A path from a server's root, as `path_is_absolute` tells one: `/var/www/…`, `C:\inetpub\…`, `\\server\share`. */
const SERVER_PATH = /^(?:[A-Za-z]:)?[\\/]/;

/**
 * Address `url` without its user name and password, kept with the site and the start of each upload's address. The
 * rest stays as WordPress has it: an upload's address is this with its file's name after it.
 */
function withoutLogin(url: string): string {
  const trimmed = url.trim();
  const login = /^((?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/)[^/?#]*@/.exec(trimmed);
  return login ? login[1] + trimmed.slice(login[0].length) : trimmed;
}

/**
 * Where the site's uploads are served from, for finding a picture at its address: the uploads address without its
 * query or fragment, or the site's root (`/`) when the site serves them from it.
 */
function uploadsBase(url: string, uploadUrlPath: string): string {
  const own = withoutLogin(uploadUrlPath).replace(/[?#].*$/s, '');
  return own === '/' ? own : url.replace(/[?#].*$/s, '');
}

/**
 * `wp_get_attachment_url`: the file's address under the site's uploads (`url`); the address WordPress recorded when it
 * names no file. A file named by its place on the server is found under the uploads folder (`path`) it is in.
 */
function attachmentUrl(p: Row, meta: PostMeta, uploads: { url: string; path: string }, network?: NetworkPlace): string {
  let file = meta.get('_wp_attached_file')?.trim() ?? '';
  if (!file) return trimmed(p, 'guid');
  // A file kept elsewhere by a plugin is named by its own address.
  if (/^https?:\/\//i.test(file)) return file;
  if (file.startsWith('/')) {
    const marker = file.indexOf('wp-content/uploads/');
    // A network's site's own folder, which its uploads' address already names (#3710).
    const own =
      network && !network.main
        ? new RegExp(`(?:^|/)(?:wp-content/uploads/sites/${network.id}|blogs\\.dir/${network.id}/files)/`).exec(file)
        : null;
    if (uploads.path.startsWith('/') && file.startsWith(`${uploads.path}/`)) file = file.slice(uploads.path.length + 1);
    else if (own) file = file.slice(own.index + own[0].length);
    else if (marker >= 0) file = file.slice(marker + 'wp-content/uploads/'.length);
  }
  return `${uploads.url}/${file.replace(/^\/+/, '')}`;
}

/** What PHP's `is_numeric` takes for a number. */
const PHP_NUMBER = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;

/** The statuses WordPress gives an item its own address in: any other is addressed by its ID (`?p=12`). */
const ADDRESSED = new Set(['publish', 'private']);

/**
 * Each item's address on the old site as WordPress's `get_permalink` gives it from the site's permalink structure
 * (#3700): a post's from its date, slug and category, a page's from its parents' slugs, an attachment's from what it is
 * attached to. A custom post type's is the one WordPress gives a type registered as most are: its name under the
 * structure's front (`/project/bridge/`). An author's slug spells no address here, so a structure naming `%author%`
 * addresses posts by their ID.
 */
class Permalinks {
  private readonly structure: string;
  /** What comes before the structure's first tag (`/blog/`), which custom post types' addresses start with. */
  private readonly front: string;
  /** `index.php/` for addresses through index.php (`/index.php/%postname%/`), which pages' start with. */
  private readonly root: string;
  private readonly slash: boolean;
  /** The custom types with an item inside another of its kind: their addresses name their parents. */
  private readonly hierarchical = new Set<string>();

  constructor(
    private readonly home: string,
    structure: string,
    private readonly posts: ReadonlyMap<string, Row>,
    /** Where WooCommerce's products are addressed (`product`): from the site's root, as WooCommerce registers them. */
    private readonly productBase: string,
    /** The page shown at the site's own address, when it shows one. */
    private readonly frontPage: string,
    /** The category path a post's address names for `%category%`. */
    private readonly categoryOf: (id: string) => string
  ) {
    this.structure = structure && !structure.startsWith('/') ? `/${structure}` : structure;
    const tag = this.structure.indexOf('%');
    this.front = tag >= 0 ? this.structure.slice(0, tag) : '/';
    this.root = this.structure.startsWith('/index.php/') ? 'index.php/' : '';
    this.slash = this.structure.endsWith('/');
    for (const p of posts.values()) {
      const parent = posts.get(trimmed(p, 'post_parent'));
      if (parent && parent !== p && trimmed(parent, 'post_type') === trimmed(p, 'post_type'))
        this.hierarchical.add(trimmed(p, 'post_type'));
    }
  }

  /** `home_url($path)`. */
  private url(path: string): string {
    return `${this.home}/${path.replace(/^\/+/, '')}`;
  }

  /** `user_trailingslashit`: a slash at the end exactly when the structure ends with one. */
  private trailing(s: string): string {
    return this.slash ? `${untrailed(s)}/` : untrailed(s);
  }

  /** `get_page_uri`: the slugs of the item's parents and its own (`about/team`). */
  private uri(p: Row): string {
    const parts = [trimmed(p, 'post_name')];
    const seen = new Set([trimmed(p, 'ID')]);
    for (let id = trimmed(p, 'post_parent'); POSITIVE_ID.test(id) && !seen.has(id);) {
      seen.add(id);
      const parent = this.posts.get(id);
      if (!parent) break;
      const slug = trimmed(parent, 'post_name');
      if (slug) parts.unshift(slug);
      id = trimmed(parent, 'post_parent');
    }
    return parts.join('/');
  }

  /** The status WordPress reads an item's address by: an attachment's is the one it is attached to's (`inherit`). */
  private status(p: Row): string {
    const status = trimmed(p, 'post_status');
    if (status !== 'inherit') return status;
    const parent = this.posts.get(trimmed(p, 'post_parent'));
    return parent && parent !== p ? trimmed(parent, 'post_status') : 'publish';
  }

  of(p: Row): string {
    const type = trimmed(p, 'post_type');
    if (type === 'page') return this.page(p, true);
    if (type === 'attachment') return this.attachment(p);
    if (BUILT_IN_TYPES.has(type)) return this.post(p);
    return this.custom(p, type);
  }

  private post(p: Row): string {
    const id = trimmed(p, 'ID');
    if (!this.structure || !ADDRESSED.has(this.status(p)) || this.structure.includes('%author%')) return this.url(`?p=${id}`);
    const slug = trimmed(p, 'post_name');
    const [date = '', time = ''] = trimmed(p, 'post_date').split(' ');
    const [year = '', month = '', day = ''] = date.split('-');
    const [hour = '', minute = '', second = ''] = time.split(':');
    const tokens: Record<string, () => string> = {
      '%year%': () => year,
      '%monthnum%': () => month,
      '%day%': () => day,
      '%hour%': () => hour,
      '%minute%': () => minute,
      '%second%': () => second,
      '%postname%': () => slug,
      '%post_id%': () => id,
      '%pagename%': () => slug,
      '%category%': () => this.categoryOf(id)
    };
    return this.trailing(this.url(this.structure.replace(/%[a-z_]+%/g, (t) => (Object.hasOwn(tokens, t) ? tokens[t]() : t))));
  }

  /** `get_page_link`; without `front`, `_get_page_link`, which never gives the front page the site's own address. */
  private page(p: Row, front: boolean): string {
    const id = trimmed(p, 'ID');
    if (front && this.frontPage && this.frontPage === id) return this.url('/');
    if (!this.structure || !ADDRESSED.has(this.status(p))) return this.url(`?page_id=${id}`);
    return this.trailing(this.url(`${this.root}${this.uri(p)}`));
  }

  /** `get_attachment_link`: under what it is attached to, or at the site's root when it is attached to nothing. */
  private attachment(p: Row): string {
    const id = trimmed(p, 'ID');
    const plain = this.url(`/?attachment_id=${id}`);
    const parentId = trimmed(p, 'post_parent');
    const parent = POSITIVE_ID.test(parentId) ? this.posts.get(parentId) : undefined;
    if (!this.structure || !ADDRESSED.has(this.status(p)) || (POSITIVE_ID.test(parentId) && (!parent || parentId === id))) return plain;
    const slug = trimmed(p, 'post_name');
    if (!parent) return this.url(this.trailing(slug));
    const parentType = trimmed(parent, 'post_type');
    // Attached to another attachment, or to something with no page of its own: by its ID.
    if (parentType === 'attachment' || parentType === 'nav_menu_item') return plain;
    const parentLink = parentType === 'page' ? this.page(parent, false) : this.of(parent);
    if (parentLink.includes('?')) return plain;
    // A slug PHP reads as a number (`12`, `1e3`) would be taken for a page of the parent's: WordPress marks it.
    const name = PHP_NUMBER.test(slug) || this.structure.includes('%category%') ? `attachment/${slug}` : slug;
    return this.trailing(`${untrailed(parentLink)}/${name}`);
  }

  /** `get_post_permalink`, for a custom post type registered as most are: public, its name its address's slug. */
  private custom(p: Row, type: string): string {
    const path = this.hierarchical.has(type) ? this.uri(p) : trimmed(p, 'post_name');
    const addressed = ADDRESSED.has(this.status(p));
    if (this.structure && addressed)
      return this.url(this.trailing(type === 'product' ? `${this.root}${this.productBase}/${path}` : `${this.front}${type}/${path}`));
    if (addressed) return this.url(`?${encodeURIComponent(type)}=${path}`);
    return this.url(`?post_type=${encodeURIComponent(type)}&p=${trimmed(p, 'ID')}`);
  }
}

/**
 * The posts of WordPress database dump `file` (`.sql`, or `.sql.gz`), and with `withPages` its ordinary pages, as
 * wordpressSource converts them, as `readWordPress` reads an export's. Pictures are looked for in an `uploads` or
 * `wp-content/uploads` folder beside it. `progress` is told how many of the file's bytes have been read. `keeping` is
 * readWordPress's (#3699): a review's first read keeps the site it read, and each choice after converts that instead
 * of reading the dump again.
 *
 * A dump of a whole WordPress network (#4438), its sites listed in its `<base>blogs`, is read for the site `site` names,
 * by its blog ID, from the very file whose sites were offered, as a dump of that site alone would be (with the users the
 * network shares, and only its own uploads). With none named, its sites are what is read (NetworkRead).
 */
export async function readWordPressDump(
  file: string,
  pages: RichPages,
  emit?: (posts: SourcePost[]) => void,
  known?: KnownPosts,
  withPages = false,
  postTypes?: readonly string[],
  progress?: ReportProgress,
  keeping?: SiteKeeping,
  signal?: AbortSignal,
  site?: DumpNetwork & { site: string }
): Promise<WordPressRead | NetworkRead> {
  const root = dirname(file);
  const realRoot = await fs.realpath(root);
  const label = basename(file);
  const read =
    keeping && 'from' in keeping ? await keptSite(keeping.from, progress) : await readDumpFile(file, label, progress, signal, site);
  if ('sites' in read) return read;
  let kept: WordPressRead['kept'];
  if (keeping && 'keep' in keeping) {
    // Kept before it is converted, which lets go of its items.
    kept = await keepSite(read, keeping.keep, progress).catch(() => {
      throw new Error(
        `${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`
      );
    });
  }
  // Stopped while the site kept was read or written: nothing is converted.
  signal?.throwIfAborted();
  // A network's site takes only its own pictures (#4438), in either folder they may be beside the dump.
  const lookup = folderLookup(root, realRoot);
  const place = read.uploads?.network;
  const source = await wordpressSource(read, {
    label,
    pictures: place ? networkScoped(networkScoped(lookup, place, [], true), place, ['wp-content'], true) : lookup,
    pages,
    emit,
    known,
    withPages,
    postTypes,
    consume: true,
    progress,
    readFrom: 'dump'
  });
  return kept ? { ...source, kept } : source;
}

/** A prefix shaped like a network site's (`wp_2_`), as sql-dump.ts passes them over. */
const NUMBERED = /^.+_\d+_$/;

/** A site in a dump as a message names it: its tables' prefix, with their database when the dump names one. */
const siteLabel = (site: DumpSite) =>
  `“${`${site.schema === null ? '' : `${site.schema}.`}${site.prefix}`.replace(/[\u0000-\u001f\u007f“”]/g, '').slice(0, 64)}”`;

/**
 * The site in dump `file`, read twice from one open file that must not change between its reads: the site `chosen` of a
 * network's (#4438), from that very file (its stamp), or, with none chosen, the network's sites when the dump is a
 * whole network's.
 */
async function readDumpFile(
  file: string,
  label: string,
  progress?: ReportProgress,
  signal?: AbortSignal,
  chosen?: DumpNetwork & { site: string }
): Promise<WordPressSite | NetworkRead> {
  const { handle, stat } = await openRegularFile(file).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`, { cause: e });
  });
  let read: WordPressSite | NetworkRead;
  try {
    const stamp = archiveStamp(await handle.stat({ bigint: true }));
    // A network's site is read only from the file its sites were offered from: another may number its sites otherwise.
    if (chosen && chosen.stamp !== stamp) throw new Changed();
    // The file is read twice (readDumpSite): its bytes count twice, and once more when the first read says which
    // site to read again, or that it is a network's whose sites are to be found.
    let total = stat.size * 2;
    progress?.({ phase: 'file', done: 0, total });
    let done = 0;
    async function* bytes(): AsyncGenerator<Uint8Array> {
      for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 }) as AsyncIterable<Buffer>) {
        done += chunk.length;
        progress?.({ phase: 'file', done, total });
        yield chunk;
      }
    }
    if (chosen) {
      // A network's site has its own tables, and shares the network's users (#3710).
      read = await readDumpSite(bytes, {
        prefix: blogPrefix(chosen.base, chosen.site),
        schema: chosen.schema,
        network: { id: chosen.site, main: chosen.site === '1', base: chosen.base },
        ...(signal ? { signal } : {})
      });
    } else {
      const options = { ...(signal ? { signal } : {}) };
      const first = await readSiteItems(bytes, options).catch((e: unknown) => {
        // One site alone, whose prefix is shaped like a network site's (`client_2024_`, or one site of a network dumped
        // on its own), is read as the site it is.
        const only =
          e instanceof DumpPrefixError && e.candidates.length === 1 && NUMBERED.test(e.candidates[0].prefix) ? e.candidates[0] : null;
        if (!only) throw e;
        // What was read so far stays read, so progress only ever moves on.
        total = done + stat.size * 2;
        return readDumpSite(bytes, {
          prefix: only.prefix,
          ...(only.schema !== null ? { schema: only.schema } : {}),
          ...(signal ? { signal } : {})
        });
      });
      if ('summary' in first) {
        // A whole network's (#4438): read once more, for its sites, which are offered in place of its main one.
        const network = await dumpNetworkSites(bytes, first.summary, signal, () => (total = done + stat.size * 2));
        if (network) read = { sites: network.sites, dump: { base: network.base, schema: network.schema, stamp } };
        else read = await readSiteRows(bytes, first, options);
      } else read = first;
    }
    // Every read must have read one file, the one whose stamp was taken (and a network's sites offered from).
    if (archiveStamp(await handle.stat({ bigint: true })) !== stamp) throw new DumpError('it changed while it was being read.');
    signal?.throwIfAborted();
  } catch (e) {
    if (signal?.aborted && e === signal.reason) throw e;
    if (e instanceof Changed) throw new Error(`${label} changed after it was read. Choose Import… again.`);
    if (e instanceof TooManySites)
      throw new Error(
        `${label} is a database dump of a WordPress network of more than ${MAX_NETWORK_SITES.toLocaleString('en-US')} sites, more than Import can offer to choose from. Make a dump of the one site’s tables, then import that.`
      );
    // Not a WordPress site's, or more than one site's (#3701): said plainly, since which to read can't be chosen here.
    if (e instanceof DumpPrefixError && !e.candidates.length)
      throw new Error(`${label} is a database dump, but not of a WordPress site: it has no WordPress posts and options tables.`);
    if (e instanceof DumpPrefixError && e.candidates.length > 1)
      throw new Error(
        `${label} holds more than one WordPress site (${e.candidates
          .slice(0, 3)
          .map(siteLabel)
          .join(
            e.candidates.length > 2 ? ', ' : ' and '
          )}${e.candidates.length > 3 ? ' and more' : ''}). Import reads one site at a time: make a dump of the one site’s tables, then import that.`
      );
    // A dump's own errors say where it went wrong and never what it held; anything else is never quoted, in case it does.
    throw new Error(`${label} is not a WordPress database that can be read: ${e instanceof DumpError ? e.message : 'it is damaged.'}`, {
      cause: e
    });
  } finally {
    await handle.close().catch(() => undefined);
  }
  return read;
}

/** The file a network's site was chosen from was replaced or written to since its sites were offered (#4438). */
class Changed extends Error {}
