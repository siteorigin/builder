/**
 * All-in-One WP Migration backups (`.wpress`, #3703) built from files, as the plugin's own `Ai1wm_Compressor` writes
 * them: each member a 4377-byte header (`a255` name, `a14` size, `a12` modified time, `a4088` folder, `a8` CRC-32)
 * then its bytes, and an end-of-file block (`a255a14a4100a8`: the size before it and the CRC-32 of all of that). And a
 * small WordPress site to put in one: its `package.json`, its database as the plugin dumps it (every table's prefix
 * written as `SERVMASK_PREFIX_`, one INSERT per row with no column list), its pictures under `uploads/`, and some of
 * the rest of `wp-content` a backup carries.
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

export interface WpressFile {
  /** Its path in the archive (`uploads/2019/03/loaf.jpg`, `package.json`). */
  name: string;
  bytes: Buffer | string;
  mtime?: number;
}

export interface WpressShape {
  /** `v2` (the default): the CRC-32 in each header and the end-of-file block; `v1`: as older versions wrote it, with neither. */
  version?: 'v1' | 'v2';
  /** Leave the end-of-file block off, as a backup cut short is. */
  noEnd?: boolean;
  /** Compress every member but `package.json` and `multisite.json`, as the plugin does with `Compression` on (#3708). */
  compression?: 'gzip' | 'bzip2';
  /** How much of a member each compressed chunk holds: the plugin's `READ_CHUNK_SIZE` (512000) unless said. */
  chunk?: number;
  /** Encrypt every member but `package.json` and `multisite.json` with this password, as the plugin does (#3709). */
  password?: string;
}

/** The plugin's `AI1WM_SIGN_TEXT`. */
const SIGN_TEXT = '"How long do you want these messages to remain secret? I want them to remain secret for as long as men are capable of evil." - Neal Stephenson';

/** What PHP's `ai1wm_encrypt_string($bytes, $password)` writes: a random IV, then AES-256-CBC under SHA-1's first 16 bytes, NUL-padded. */
export function encryptString(bytes: Buffer | string, password: string): Buffer {
  const key = Buffer.alloc(32);
  createHash('sha1').update(password, 'utf8').digest().copy(key, 0, 0, 16);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([iv, cipher.update(typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes), cipher.final()]);
}

/** What `Ai1wm_Export_Config` adds to `package.json` for a backup encrypted with `password`. */
export const encryptedPackage = (password: string) => ({ Encrypted: true, EncryptedSignature: encryptString(SIGN_TEXT, password).toString('base64') });

/** What PHP's `gzcompress($bytes, 9)` writes: a zlib stream. */
export const gzcompress = (bytes: Buffer) => deflateSync(bytes, { level: 9 });
/** The system's bzip2. Windows has none of its own: Git for Windows brings one, which is not on PATH. */
const BZIP2 = (() => {
  if (process.platform !== 'win32') return 'bzip2';
  const git = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'bzip2.exe');
  return existsSync(git) ? git : 'bzip2';
})();
/** What PHP's `bzcompress($bytes, 9)` writes (at `level`'s block size), from the system's bzip2. */
export const bzcompress = (bytes: Buffer, level = 9) => execFileSync(BZIP2, ['-c', `-${level}`], { input: bytes, maxBuffer: 64 * 1024 * 1024 });

/**
 * A member's bytes as `Ai1wm_Compressor::add_file` writes them compressed: read `chunk` bytes at a time, each chunk
 * compressed on its own and written after its length (`pack('N')`). The header's CRC-32 stays that of `bytes`.
 */
export function compressMember(bytes: Buffer, compression: 'gzip' | 'bzip2', chunk = 512000, password?: string): Buffer {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += chunk) {
    const part = bytes.subarray(at, at + chunk);
    const compressed = compression === 'gzip' ? gzcompress(part) : bzcompress(part);
    // Encrypted after it is compressed, and its length is the encrypted chunk's.
    const packed = password ? encryptString(compressed, password) : compressed;
    const length = Buffer.alloc(4);
    length.writeUInt32BE(packed.length);
    out.push(length, packed);
  }
  return Buffer.concat(out);
}

/** A member's bytes as `Ai1wm_Compressor::add_file` writes them encrypted and not compressed: 512000 bytes at a time, each encrypted on its own, with no length. */
export function encryptMember(bytes: Buffer, password: string): Buffer {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += 512000) out.push(encryptString(bytes.subarray(at, at + 512000), password));
  return Buffer.concat(out);
}

/** The members the plugin never compresses (`ai1wm_config_filters`), by their whole path in the archive. */
const CONFIG = new Set(['package.json', 'multisite.json']);

/** A NUL-padded field, as PHP's `pack('a<n>')` writes one. */
function field(text: string | number, length: number): Buffer {
  const out = Buffer.alloc(length);
  Buffer.from(String(text), 'utf8').copy(out, 0, 0, length);
  return out;
}

/** The backup of `files`, in order. */
export function wpress(files: WpressFile[], { version = 'v2', noEnd = false, compression, chunk, password }: WpressShape = {}): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const original = typeof f.bytes === 'string' ? Buffer.from(f.bytes, 'utf8') : f.bytes;
    const bytes = CONFIG.has(f.name) ? original : compression ? compressMember(original, compression, chunk, password) : password ? encryptMember(original, password) : original;
    const slash = f.name.lastIndexOf('/');
    const name = f.name.slice(slash + 1);
    const folder = slash < 0 ? '.' : f.name.slice(0, slash);
    const crc = version === 'v2' ? (crc32(original) >>> 0).toString(16).padStart(8, '0') : '';
    const header = version === 'v2' ? Buffer.concat([field(name, 255), field(bytes.length, 14), field(f.mtime ?? 1_700_000_000, 12), field(folder, 4088), field(crc, 8)]) : Buffer.concat([field(name, 255), field(bytes.length, 14), field(f.mtime ?? 1_700_000_000, 12), field(folder, 4096)]);
    parts.push(header, bytes);
  }
  const body = Buffer.concat(parts);
  if (noEnd) return body;
  const end = version === 'v2' ? Buffer.concat([field('', 255), field(body.length, 14), field('', 4100), field((crc32(body) >>> 0).toString(16).padStart(8, '0'), 8)]) : Buffer.alloc(4377);
  return Buffer.concat([body, end]);
}

// ---------------------------------------------------------------------------
// A WordPress site's database, as the plugin dumps it
// ---------------------------------------------------------------------------

type Value = number | string | null;
interface Table {
  name: string;
  columns: Array<[string, 'num' | 'text']>;
  rows: Value[][];
}

const sqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
/** Columns by name, `#` marking a numeric one. */
const cols = (spec: string) => spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));

/** `Ai1wm_Database::export`: each table dropped, created, then its rows one INSERT each, inside transactions. */
export function ai1wmDump(tables: Table[]): string {
  const out: string[] = [];
  for (const t of tables) {
    const name = `SERVMASK_PREFIX_${t.name}`;
    out.push(`\nDROP TABLE IF EXISTS \`${name}\`;\n`);
    out.push(`CREATE TABLE \`${name}\` (\n${t.columns.map(([c, kind]) => `  \`${c}\` ${kind === 'num' ? 'bigint(20) unsigned NOT NULL' : 'longtext NOT NULL'}`).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;\n\n`);
    if (t.rows.length) out.push('START TRANSACTION;\n');
    for (const row of t.rows) out.push(`INSERT INTO \`${name}\` VALUES (${row.map((v, k) => (v === null ? 'NULL' : t.columns[k][1] === 'num' ? String(v) : sqlString(String(v)))).join(',')});\n`);
    if (t.rows.length) out.push('COMMIT;\n');
  }
  return out.join('');
}

/** A value as PHP's serialize() writes it: lengths in bytes. */
export function ser(v: unknown): string {
  if (v === null || v === undefined) return 'N;';
  if (typeof v === 'boolean') return `b:${v ? 1 : 0};`;
  if (typeof v === 'number') return Number.isInteger(v) ? `i:${v};` : `d:${v};`;
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as Record<string, unknown>);
  return `a:${entries.length}:{${entries.map(([k, x]) => `${typeof k === 'number' ? `i:${k};` : ser(k)}${ser(x)}`).join('')}}`;
}

/** Values only the backup holds, which the import never uses: none may come out of it anywhere. */
export const PRIVATE = {
  hash: '$P$BPRIVATEhashOfThePassword1',
  email: 'person@private-example.test',
  option: 'PRIVATE-option-value',
  comment: 'PRIVATE-comment-email@example.test'
};

/** A Page Builder layout: one row, one column, a text widget. */
const PANELS = ser({
  widgets: [{ title: 'Our story', text: '<p>Baking since 1990.</p>', filter: true, panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0, id: 0, widget_index: 0 } }],
  grids: [{ cells: 1 }],
  grid_cells: [{ grid: 0, weight: 1 }]
});

export interface SiteShape {
  /** The site's address. */
  home?: string;
  /** The uploads folder's `upload_path` option (`files`), when it is not WordPress's own `wp-content/uploads`. */
  uploadPath?: string;
  /** The uploads folder's own address (`upload_url_path`: a CDN's), when it has one. */
  uploadUrl?: string;
  /** The folder `wp-config.php`'s `UPLOADS` constant names (`media`): in the site's addresses and its `package.json`, never in its database. */
  uploadsConstant?: string;
  /** The post's title, for a backup of the same site made later. */
  winterTitle?: string;
  /** The Team page's text, likewise. */
  teamText?: string;
  /** The site's name (`blogname`). */
  name?: string;
  /** The address its posts name its pictures at, when not the one its uploads settings make (a network's site's, #3710). */
  postedUploads?: string;
  /** Leave its users out, as a network's site past the first shares the network's (#3710). */
  noUsers?: boolean;
  /** Options added to the site's, or replacing its own of that name (`stylesheet` blank, as the plugin writes it, #4104). */
  options?: Record<string, string>;
  /** File the first post under Uncategorized as well as News, News marked as its primary category by Yoast (#4104). */
  primaryCategory?: boolean;
  /** The featured picture's file under the uploads folder, when not `2019/03/snow.jpg` (a phone's `snow.heic`, #5603). */
  snowFile?: string;
  /** This many more pages beside About us and Team, each its own (`page-1`, `page-2`…): a backup past the import's limits (#5614). */
  morePages?: number;
}

interface Post {
  id: number;
  type: string;
  status: string;
  slug: string;
  title: string;
  date: string;
  content?: string;
  parent?: number;
  mime?: string;
  terms?: number[];
  meta?: Array<[string, string]>;
}

/** The site's terms: term ID, taxonomy, slug, name. Each is filed by its term taxonomy ID, its term ID + 100. */
const TERMS: Array<[number, string, string, string]> = [
  [1, 'category', 'uncategorized', 'Uncategorized'],
  [2, 'category', 'news', 'News'],
  [3, 'post_tag', 'bread', 'Bread']
];

/** The site's database tables, with something private in each a database has. */
export function siteTables({ home = 'https://riverside.example', uploadPath = '', uploadUrl = '', uploadsConstant = '', winterTitle = 'Winter workshop', teamText = 'Sam and Alex.', name = 'Riverside Bakery', postedUploads, noUsers = false, options: extra = {}, primaryCategory = false, snowFile = '2019/03/snow.jpg', morePages = 0 }: SiteShape = {}): Table[] {
  const folder = uploadsConstant || uploadPath;
  const uploads = postedUploads ?? (uploadUrl || (folder ? `${home}/${folder}` : `${home}/wp-content/uploads`));
  const posts: Post[] = [
    {
      id: 5,
      type: 'attachment',
      status: 'inherit',
      slug: 'loaf',
      title: 'Loaf',
      date: '2019-03-01 09:00:00',
      parent: 10,
      mime: 'image/jpeg',
      meta: [
        ['_wp_attached_file', '2019/03/loaf.jpg'],
        ['_wp_attachment_metadata', ser({ width: 1200, height: 800, file: '2019/03/loaf.jpg', sizes: { medium: { file: 'loaf-300x200.jpg', width: 300, height: 200 } } })],
        ['_wp_attachment_image_alt', 'A crusty loaf']
      ]
    },
    {
      id: 6,
      type: 'attachment',
      status: 'inherit',
      slug: 'snow',
      title: 'Snow',
      date: '2019-03-01 09:00:00',
      parent: 10,
      mime: snowFile.endsWith('.heic') ? 'image/heic' : 'image/jpeg',
      meta: [['_wp_attached_file', snowFile]]
    },
    {
      id: 10,
      type: 'post',
      status: 'publish',
      slug: 'winter-workshop',
      title: winterTitle,
      date: '2019-03-01 10:00:00',
      // A resized copy of a picture, at the site's uploads address.
      content: `<!-- wp:paragraph -->\n<p>Join us for the workshop.</p>\n<!-- /wp:paragraph -->\n\n<!-- wp:image {"id":5} -->\n<figure class="wp-block-image"><img src="${uploads}/2019/03/loaf-300x200.jpg" alt="A loaf" class="wp-image-5"/></figure>\n<!-- /wp:image -->`,
      terms: primaryCategory ? [3, 2, 1] : [3, 2],
      meta: [
        ...(primaryCategory ? [['_yoast_wpseo_primary_category', '2'] as [string, string]] : []),
        ['_thumbnail_id', '6'],
        ['_yoast_wpseo_title', 'Bread workshop'],
        ['_yoast_wpseo_metadesc', 'Learn to bake bread with us.'],
        ['_edit_lock', PRIVATE.option]
      ]
    },
    { id: 11, type: 'post', status: 'publish', slug: 'spring-menu', title: 'Spring menu', date: '2019-04-02 08:30:00', content: '<p>Asparagus tart.</p>', terms: [2] },
    { id: 20, type: 'page', status: 'publish', slug: 'about', title: 'About us', date: '2019-01-01 00:00:00', content: '<p>Copy the builder keeps of its text.</p>', meta: [['panels_data', PANELS]] },
    { id: 21, type: 'page', status: 'publish', slug: 'team', title: 'Team', date: '2019-01-02 00:00:00', content: `<p>${teamText}</p>`, parent: 20 },
    { id: 50, type: 'revision', status: 'inherit', slug: '10-revision-v1', title: 'Winter', date: '2019-03-01 10:00:00', content: PRIVATE.option, parent: 10 },
    ...Array.from({ length: morePages }, (_, i): Post => ({ id: 1001 + i, type: 'page', status: 'publish', slug: `page-${i + 1}`, title: `Page ${i + 1}`, date: '2019-01-03 00:00:00', content: `<p>Page ${i + 1}.</p>` }))
  ];
  const base: Array<[string, string]> = [
    ['siteurl', home],
    ['home', home],
    ['blogname', name],
    ['blogdescription', 'Bread and cakes'],
    ['admin_email', PRIVATE.email],
    ['permalink_structure', '/%year%/%monthnum%/%postname%/'],
    ['default_category', '1'],
    ['active_plugins', ser(['wordpress-seo/wp-seo.php', 'siteorigin-panels/siteorigin-panels.php'])],
    ['upload_path', uploadPath],
    ['upload_url_path', uploadUrl],
    ['SERVMASK_PREFIX_user_roles', ser({ administrator: { name: 'Administrator' } })],
    ['mailserver_pass', PRIVATE.option]
  ];
  const options: Array<[string, string]> = [...base.filter(([name]) => !(name in extra)), ...Object.entries(extra)];
  return [
    {
      name: 'posts',
      columns: cols('#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status comment_status ping_status post_password post_name to_ping pinged post_modified post_modified_gmt post_content_filtered #post_parent guid #menu_order post_type post_mime_type #comment_count'),
      rows: posts.map((p) => [p.id, 1, p.date, p.date, p.content ?? '', p.title, '', p.status, 'open', 'open', '', p.slug, '', '', p.date, p.date, '', p.parent ?? 0, `${home}/?p=${p.id}`, 0, p.type, p.mime ?? '', 0])
    },
    { name: 'postmeta', columns: cols('#meta_id #post_id meta_key meta_value'), rows: posts.flatMap((p) => (p.meta ?? []).map(([k, v]) => [p.id, k, v])).map((r, i) => [i + 1, ...r]) },
    { name: 'terms', columns: cols('#term_id name slug #term_group'), rows: TERMS.map(([id, , slug, name]) => [id, name, slug, 0]) },
    { name: 'term_taxonomy', columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'), rows: TERMS.map(([id, taxonomy]) => [id + 100, id, taxonomy, '', 0, 0]) },
    { name: 'term_relationships', columns: cols('#object_id #term_taxonomy_id #term_order'), rows: posts.flatMap((p) => (p.terms ?? []).map((t) => [p.id, t + 100, 0])) },
    ...(noUsers ? [] : [{ name: 'users', columns: cols('#ID user_login user_pass user_nicename user_email user_url user_registered user_activation_key #user_status display_name'), rows: [[1, 'sam', PRIVATE.hash, 'sam', PRIVATE.email, '', '2019-01-01 00:00:00', '', 0, 'Sam Baker']] }]),
    { name: 'options', columns: cols('#option_id option_name option_value autoload'), rows: options.map(([name, value], i) => [i + 1, name, value, 'yes']) },
    { name: 'comments', columns: cols('#comment_ID #comment_post_ID comment_author comment_author_email comment_content'), rows: [[1, 10, 'A reader', PRIVATE.comment, 'Lovely!']] }
  ];
}

/** `package.json` as `Ai1wm_Export_Config` writes it, with `over` merged in (`Encrypted`, `Compression`, …). */
export function packageJson({ home = 'https://riverside.example', uploadPath = '', uploadUrl = '', uploadsConstant = '' }: SiteShape = {}, over: Record<string, unknown> = {}): string {
  const folder = uploadsConstant || uploadPath;
  return JSON.stringify({
    SiteURL: home,
    HomeURL: home,
    InternalSiteURL: home,
    InternalHomeURL: home,
    Plugin: { Version: '7.114' },
    WordPress: {
      Version: '6.7.1',
      Absolute: '/var/www/html/',
      Content: '/var/www/html/wp-content',
      Plugins: '/var/www/html/wp-content/plugins',
      Themes: ['/var/www/html/wp-content/themes'],
      Uploads: folder ? `/var/www/html/${folder}` : '/var/www/html/wp-content/uploads',
      UploadsURL: uploadUrl ? `${uploadUrl}/` : folder ? `${home}/${folder}/` : `${home}/wp-content/uploads/`
    },
    Database: { Version: '8.0.36', Charset: 'utf8mb4', Collate: 'utf8mb4_unicode_520_ci', Prefix: 'wp_' },
    PHP: { Version: '8.2.12', System: 'Linux', Integer: 8 },
    Plugins: ['wordpress-seo/wp-seo.php', 'siteorigin-panels/siteorigin-panels.php'],
    Template: 'bakery',
    Stylesheet: 'bakery',
    Uploads: uploadPath,
    UploadsURL: uploadUrl,
    Server: { '.htaccess': '', 'web.config': '' },
    ...over
  });
}

/**
 * The files of a backup of the site: `package.json` first, then the rest of `wp-content` (a theme, a plugin), its
 * pictures under `uploads/` (whatever its uploads folder was on the server), and its database last, as the plugin
 * writes them. `pictures` are the pictures' bytes by their path under `uploads/`.
 */
export function siteFiles(pictures: Record<string, Buffer>, shape: SiteShape = {}, over: Record<string, unknown> = {}): WpressFile[] {
  return [
    { name: 'package.json', bytes: packageJson(shape, over) },
    { name: 'index.php', bytes: '<?php // Silence is golden.' },
    { name: 'themes/bakery/style.css', bytes: '/* Theme Name: Bakery */' },
    { name: 'plugins/siteorigin-panels/siteorigin-panels.php', bytes: '<?php /* Plugin Name: Page Builder by SiteOrigin */' },
    ...Object.entries(pictures).map(([path, bytes]) => ({ name: `uploads/${path}`, bytes })),
    { name: 'database.sql', bytes: ai1wmDump(siteTables(shape)) }
  ];
}

// ---------------------------------------------------------------------------
// A WordPress network (#3710)
// ---------------------------------------------------------------------------

/** A network at a folder of one address: its main site, and its second site at `/kitchen`. */
export const NETWORK = 'https://network.example';
export const KITCHEN = `${NETWORK}/kitchen`;

/** The main site's shape, and the second site's: its own name, posts and pictures (under `uploads/sites/2/`), and the network's users. */
export const MAIN_SITE: SiteShape = { home: NETWORK };
export const KITCHEN_SITE: SiteShape = { home: KITCHEN, name: 'Kitchen Notes', winterTitle: 'Soup of the day', teamText: 'Robin and Kit.', postedUploads: `${KITCHEN}/wp-content/uploads/sites/2`, noUsers: true };

/** A site of the network as `multisite.json` lists it. */
export const multisiteSite = (id: number, home: string) => ({
  BlogID: id,
  SiteURL: home,
  HomeURL: home,
  Plugins: [],
  Template: 'bakery',
  Stylesheet: 'bakery',
  Uploads: '',
  UploadsURL: '',
  WordPress: { Uploads: id === 1 ? '/var/www/html/wp-content/uploads' : `/var/www/html/wp-content/uploads/sites/${id}`, UploadsURL: id === 1 ? `${home}/wp-content/uploads/` : `${home}/wp-content/uploads/sites/${id}/` }
});

/**
 * A backup of the whole network, as the plugin's Multisite Extension writes one: `package.json` (the network's main
 * address), `multisite.json` listing its sites, each site's pictures where WordPress keeps them (the main site's under
 * `uploads/`, the second's under `uploads/sites/2/`, `blogs.dir/2/files/` with `blogsDir`), and one database with the
 * main site's tables as `SERVMASK_PREFIX_…` and the second's as `SERVMASK_PREFIX_2_…`. `main` and `kitchen`: each
 * site's pictures by their path under its own uploads folder. `multisite`: what `multisite.json` holds in place of
 * the two sites.
 */
export function networkFiles(main: Record<string, Buffer>, kitchen: Record<string, Buffer>, { blogsDir = false, multisite }: { blogsDir?: boolean; multisite?: unknown } = {}): WpressFile[] {
  // An old network's site keeps its uploads in `blogs.dir`, which its posts name at its own `/files` address.
  const kitchenShape: SiteShape = blogsDir ? { ...KITCHEN_SITE, uploadPath: 'wp-content/blogs.dir/2/files', postedUploads: `${KITCHEN}/files` } : KITCHEN_SITE;
  const tables = [...siteTables(MAIN_SITE), ...siteTables(kitchenShape).map((t) => ({ ...t, name: `2_${t.name}` }))];
  return [
    { name: 'package.json', bytes: packageJson(MAIN_SITE) },
    { name: 'multisite.json', bytes: JSON.stringify(multisite ?? { Network: true, Sites: [multisiteSite(1, NETWORK), multisiteSite(2, KITCHEN)], Plugins: [], Admins: ['sam'] }) },
    { name: 'themes/bakery/style.css', bytes: '/* Theme Name: Bakery */' },
    ...Object.entries(main).map(([path, bytes]) => ({ name: `uploads/${path}`, bytes })),
    ...Object.entries(kitchen).map(([path, bytes]) => ({ name: blogsDir ? `blogs.dir/2/files/${path}` : `uploads/sites/2/${path}`, bytes })),
    { name: 'database.sql', bytes: ai1wmDump(tables) }
  ];
}
