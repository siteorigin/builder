/**
 * A small Duplicator backup (#3704), built from files at test time: the ZIP file Duplicator saves, holding the site's
 * own folder and its `dup-installer/` description and database, named as each version of Duplicator names them. Its
 * description carries `wp-config.php`'s keys, salts and database password, and its database private rows, each a
 * value (SECRETS) that must never come out of an import.
 */
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { shaCrypt } from '../../src/main/sha-crypt';
import { zipEntries } from '../../src/main/zip';

/** Values a backup holds that an import never uses: none may come out of it anywhere. */
export const SECRETS = {
  authKey: 'SALT-auth-key-7f3a9c1e5b',
  loggedInSalt: 'SALT-logged-in-2d8e4f6a0c',
  dbPassword: 'DBPASS-hunter2-91b7',
  installerPassword: 'INSTALLERPASS-5c2e',
  apiKey: 'PRIVATE-option-api-key-44aa',
  passwordHash: '$P$BPRIVATEhashOfThePassword1',
  email: 'person@private-example.test',
  meta: 'PRIVATE-meta-value-0e0e',
  uploadsPassword: 'UPLOADSPASS-3b9d'
};

export interface DuplicatorFixture {
  /** How the backup's files are named: Duplicator 5's folder, the hashed names before it, or the oldest. */
  layout?: 'foldered' | 'hashed' | 'oldest';
  /** The site's table prefix, in its database and its description. */
  prefix?: string;
  /** The prefix the description gives, when it isn't the database's (null: none). */
  describedPrefix?: string | null;
  /** The database gzipped (`.sql.gz`). */
  gzip?: boolean;
  /**
   * For `foldered`: the database as Duplicator 5.2 keeps it, `schema.sql.gz` and a gzipped file for each table, listed
   * in the description in the order they are read. `leaveOut` leaves one listed table's file out of the ZIP file.
   */
  perTable?: boolean;
  leaveOut?: string;
  /** For `perTable`: the one table's file whose end marker is missing, as if cut short. */
  unended?: string;
  /** The database as Duplicator's own PHP writes it, rather than mysqldump. */
  phpBuilt?: boolean;
  /** `mu_mode`: a network's 1 or 2, as a number or its digits. */
  multisite?: number | string;
  /** Files encrypted, as Duplicator's archive encryption leaves them (their flags say so): every one, or those it picks. */
  encrypted?: boolean | ((path: string) => boolean);
  /**
   * Protected by this password (#3711), as Duplicator's archive encryption protects its ZIP file: every file encrypted
   * with WinZip AES-256 (aesZip), each deflated first unless that saves nothing.
   */
  password?: string;
  /** For `password`: how aesZip writes it, beyond the password. */
  aes?: AesZipOptions;
  /** Without its database. */
  noDump?: boolean;
  /** The description's text, in place of the one made. */
  description?: string;
  /** The site's own uploads settings (`upload_path`, `upload_url_path`), and the address posts name pictures at when not the one they make. */
  uploadPath?: string;
  uploadUrlPath?: string;
  postedUploads?: string;
  /** Pictures in the site's folder, by their path in the ZIP file. */
  pictures?: Record<string, Buffer>;
  /** Listed by a ZIP64 end record, as a large backup's is. */
  zip64?: boolean;
  /**
   * A backup of a WordPress network at a folder of SITE (#3710): its main site, and its second at `/kitchen` (KITCHEN),
   * with tables of its own (`<prefix>2_…`) and no users (the network's are shared). `legacy`: a network made before
   * WordPress 3.5, whose second site keeps its uploads in `blogs.dir/2/files` and names them at its own `/files`.
   * `subsites`: what the description lists in place of the two sites; `mainSite`, its `main_site_id`.
   */
  network?: { legacy?: boolean; subsites?: unknown; mainSite?: unknown };
  /** This many more pages beside About us, each its own (`page-1`, `page-2`…): a backup past the import's limits (#5614). */
  morePages?: number;
}

export const HASH = '7d1b8c0e4f2a6e3d_20261201100000';
export const SITE = 'https://riverside.example';
/** A network's second site (#3710). */
export const KITCHEN = `${SITE}/kitchen`;

const sqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
type Value = string | number | null;
interface Table {
  name: string;
  columns: Array<[string, 'num' | 'text']>;
  rows: Value[][];
}
const cols = (spec: string) =>
  spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));

/** The site's database: a post with a picture and a featured picture, a post whose picture is gone, and a page. */
function tables(f: DuplicatorFixture): Table[] {
  // As WordPress makes the address: one named from the server's root is served from the default address.
  const uploads =
    f.postedUploads ??
    f.uploadUrlPath ??
    `${SITE}/${f.uploadPath && !/^(?:[A-Za-z]:)?[\\/]/.test(f.uploadPath) ? f.uploadPath : 'wp-content/uploads'}`;
  const post = (id: number, type: string, slug: string, title: string, content: string, extra: { parent?: number; mime?: string } = {}) => [
    id,
    type === 'attachment' ? 0 : 1,
    '2026-03-01 10:00:00',
    '2026-03-01 10:00:00',
    content,
    title,
    '',
    type === 'attachment' ? 'inherit' : 'publish',
    'open',
    'open',
    '',
    slug,
    '',
    '',
    '2026-03-01 10:00:00',
    '2026-03-01 10:00:00',
    '',
    extra.parent ?? 0,
    `${SITE}/?p=${id}`,
    0,
    type,
    extra.mime ?? '',
    0
  ];
  return [
    {
      name: 'options',
      columns: cols('#option_id option_name option_value autoload'),
      rows: (
        [
          ['siteurl', SITE],
          ['home', SITE],
          ['blogname', 'Riverside Bakery'],
          ['permalink_structure', '/%postname%/'],
          ['upload_path', f.uploadPath ?? ''],
          ['upload_url_path', f.uploadUrlPath ?? ''],
          ['admin_email', SECRETS.email],
          ['shop_api_key', SECRETS.apiKey]
        ] as const
      ).map(([name, value], i) => [i + 1, name, value, 'yes'])
    },
    {
      name: 'posts',
      columns: cols(
        '#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status comment_status ping_status post_password post_name to_ping pinged post_modified post_modified_gmt post_content_filtered #post_parent guid #menu_order post_type post_mime_type #comment_count'
      ),
      rows: [
        post(10, 'post', 'summer-loaf', 'Summer loaf', `<p>Fresh bread.</p><img src="${uploads}/2026/03/loaf-300x200.jpg" alt="A loaf" />`),
        post(11, 'post', 'gone', 'Gone', `<p>Missing.</p><img src="${uploads}/2026/03/missing.jpg" alt="Missing" />`),
        post(12, 'attachment', 'snow', 'Snow', '', { parent: 10, mime: 'image/jpeg' }),
        post(20, 'page', 'about', 'About us', '<p>Baking since 1990.</p>'),
        ...Array.from({ length: f.morePages ?? 0 }, (_, i) =>
          post(1001 + i, 'page', `page-${i + 1}`, `Page ${i + 1}`, `<p>Page ${i + 1}.</p>`)
        )
      ]
    },
    {
      name: 'postmeta',
      columns: cols('#meta_id #post_id meta_key meta_value'),
      rows: [
        [1, 10, '_thumbnail_id', '12'],
        [2, 12, '_wp_attached_file', '2026/03/snow.jpg'],
        [3, 10, 'private_note', SECRETS.meta]
      ]
    },
    { name: 'terms', columns: cols('#term_id name slug #term_group'), rows: [[1, 'Bread', 'bread', 0]] },
    {
      name: 'term_taxonomy',
      columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'),
      rows: [[1, 1, 'category', '', 0, 1]]
    },
    { name: 'term_relationships', columns: cols('#object_id #term_taxonomy_id #term_order'), rows: [[10, 1, 0]] },
    {
      name: 'users',
      columns: cols('#ID user_login user_pass user_nicename user_email display_name'),
      rows: [[1, 'sam', SECRETS.passwordHash, 'sam-baker', SECRETS.email, 'Sam Baker']]
    }
  ];
}

/**
 * A network's second site (#3710): the main site's tables made its own, at KITCHEN, with its own name and titles, its
 * pictures named at its own uploads (`uploads/sites/2`, or with `legacy` its `/files`), and none of the users.
 */
function kitchenTables(f: DuplicatorFixture): Table[] {
  const uploads = f.network?.legacy ? `${KITCHEN}/files/` : `${KITCHEN}/wp-content/uploads/sites/2/`;
  const own = (v: Value): Value =>
    typeof v !== 'string'
      ? v
      : v
          .replaceAll(SITE, KITCHEN)
          .replaceAll(`${KITCHEN}/wp-content/uploads/`, uploads)
          .replace(/^Riverside Bakery$/, 'Kitchen Notes')
          .replace(/^Summer loaf$/, 'Soup of the day')
          .replace(/^About us$/, 'Kitchen hours');
  return tables(f)
    .filter((t) => t.name !== 'users')
    .map((t) => ({
      ...t,
      name: `2_${t.name}`,
      // An old network's site names the folder it keeps its uploads in.
      rows: t.rows.map((row) =>
        t.name === 'options' && row[1] === 'upload_path' && f.network?.legacy
          ? [row[0], row[1], 'wp-content/blogs.dir/2/files', row[3]]
          : row.map(own)
      )
    }));
}

/**
 * A network's list of its sites (`wp_blogs`, #4438): its main site and KITCHEN, as WordPress keeps them, and a third
 * site deleted from it, whose tables are gone.
 */
const blogsTable = (): Table => ({
  name: 'blogs',
  columns: cols('#blog_id #site_id domain path registered last_updated #public #archived #mature #spam #deleted #lang_id'),
  rows: [
    [1, 1, new URL(SITE).host, '/', '2026-01-01 00:00:00', '2026-03-01 10:00:00', 1, 0, 0, 0, 0, 0],
    [2, 1, new URL(SITE).host, '/kitchen/', '2026-01-02 00:00:00', '2026-03-01 10:00:00', 1, 0, 0, 0, 0, 0],
    [3, 1, new URL(SITE).host, '/gone/', '2026-01-03 00:00:00', '2026-03-01 10:00:00', 1, 0, 0, 0, 1, 0]
  ]
});

/** Every table of the backup's database: the site's, then a network's list of sites and its second site's. */
const allTables = (f: DuplicatorFixture): Table[] => [...tables(f), ...(f.network ? [blogsTable(), ...kitchenTables(f)] : [])];

const value = (t: Table, v: Value, k: number, php: boolean) =>
  v === null
    ? 'NULL'
    : t.columns[k][1] === 'num' && !php
      ? String(v)
      : php
        ? `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
        : sqlString(String(v));

const PHP_HEADER = '/* DUPLICATOR-LITE (PHP BUILD MODE) MYSQL SCRIPT CREATED ON : 2026-12-01 10:00:00 */\n\n';
const PHP_FOOTER = '/* DUPLICATOR_MYSQLDUMP_EOF */\n';

const create = (name: string, t: Table) =>
  `CREATE TABLE \`${name}\` (\n${t.columns.map(([c, kind]) => `  \`${c}\` ${kind === 'num' ? 'bigint(20) unsigned NOT NULL' : 'longtext NOT NULL'}`).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n\n`;
const inserts = (name: string, t: Table, php: boolean) =>
  t.rows
    .map((row) => `INSERT ${php ? 'IGNORE ' : ''}INTO \`${name}\` VALUES (${row.map((v, k) => value(t, v, k, php)).join(',')});\n`)
    .join('') + '\n';

/** The database as mysqldump writes it, or as Duplicator's own PHP does (its marker, `INSERT IGNORE`, double quotes). */
export function databaseDump(f: DuplicatorFixture = {}): string {
  const prefix = f.prefix ?? 'wp_';
  const php = !!f.phpBuilt;
  const out = [php ? PHP_HEADER : '-- MySQL dump 10.13  Distrib 8.0.36, for Linux (x86_64)\n--\n\n/*!40101 SET NAMES utf8mb4 */;\n\n'];
  for (const t of allTables(f)) out.push(create(`${prefix}${t.name}`, t), inserts(`${prefix}${t.name}`, t, php));
  out.push(php ? PHP_FOOTER : '-- Dump completed on 2026-12-01 10:00:00\n');
  return out.join('');
}

/**
 * The database as Duplicator 5.2 keeps it a table at a time: `schema.sql` (every CREATE TABLE) and a file for each
 * table's rows, named for the table and a digest of its name, each with Duplicator's end marker. In the order they are read.
 */
export function perTableDump(f: DuplicatorFixture = {}): Array<{ name: string; sql: string }> {
  const prefix = f.prefix ?? 'wp_';
  const all = allTables(f);
  const file = (table: string) =>
    `${table.replace(/[^A-Za-z0-9._-]/g, '_')}-h${createHash('sha256').update(table).digest('hex').slice(0, 16)}.sql`;
  return [
    { name: 'schema.sql', sql: PHP_HEADER + all.map((t) => create(`${prefix}${t.name}`, t)).join('') + PHP_FOOTER },
    ...all.map((t) => ({
      name: file(`${prefix}${t.name}`),
      sql: inserts(`${prefix}${t.name}`, t, true) + (f.unended && file(`${prefix}${t.name}`).startsWith(f.unended) ? '' : PHP_FOOTER)
    }))
  ];
}

/** The backup's description, as Duplicator writes it: what the import reads, and `wp-config.php`'s secrets beside it. */
export function description(f: DuplicatorFixture = {}): string {
  const prefix = f.describedPrefix === undefined ? (f.prefix ?? 'wp_') : f.describedPrefix;
  const define = (v: string) => ({ inWpConfig: true, value: v });
  return JSON.stringify(
    {
      created: '2026-12-01 10:00:00',
      version_dup: '1.5.11',
      blogname: 'Riverside Bakery',
      ...(prefix === null ? {} : { wp_tableprefix: prefix }),
      mu_mode: f.multisite ?? (f.network ? 2 : 0),
      mu_generation: f.network ? (f.network.legacy ? 1 : 2) : 0,
      ...(f.network ? { main_site_id: f.network.mainSite ?? 1 } : {}),
      // As Duplicator 5 lists them: every site of a network, and a single site alone.
      subsites:
        f.network?.subsites ??
        (f.network
          ? [
              subsite(1, 'Riverside Bakery', SITE, prefix ?? 'wp_'),
              subsite(
                2,
                'Kitchen Notes',
                KITCHEN,
                `${prefix ?? 'wp_'}2_`,
                f.network.legacy ? 'wp-content/blogs.dir/2/files' : 'wp-content/uploads/sites/2'
              )
            ]
          : [subsite(1, 'Riverside Bakery', SITE, prefix ?? 'wp_')]),
      dbInfo: { name: 'riverside', tablesFinalCount: 7, dumpFiles: f.perTable ? perTableDump(f).map((d) => d.name) : [] },
      url_old: SITE,
      exportOnlyDB: false,
      secure_on: 1,
      secure_pass: SECRETS.installerPassword,
      dbhost: 'localhost',
      dbname: 'riverside',
      dbuser: 'riverside',
      dbpass: SECRETS.dbPassword,
      wpInfo: {
        version: '6.7',
        configs: {
          defines: {
            DB_PASSWORD: define(SECRETS.dbPassword),
            AUTH_KEY: define(SECRETS.authKey),
            LOGGED_IN_SALT: define(SECRETS.loggedInSalt)
          }
        }
      }
    },
    null,
    4
  );
}

/** A site as Duplicator 5's description lists it (DescriptorSubsite), with its admins' details, which are never read. */
function subsite(id: number, blogname: string, home: string, prefix: string, uploads = 'wp-content/uploads') {
  return {
    id,
    domain: new URL(home).host,
    path: `${new URL(home).pathname.replace(/\/$/, '')}/`,
    blogname,
    blog_prefix: prefix,
    filteredTables: [],
    adminUsers: [{ id: 1, user_login: 'sam', user_email: SECRETS.email }],
    fullHomeUrl: home,
    fullSiteUrl: home,
    uploadPath: uploads,
    fullUploadPath: `/var/www/html/${uploads}`,
    fullUploadSafePath: `/var/www/html/${uploads}`,
    fullUploadUrl: `${home}/${uploads}`,
    filteredPaths: []
  };
}

/** `zip` (with no comment) as a ZIP64 writer lists it: its end record full of markers, its real list in a ZIP64 end record. */
export function asZip64(zip: Buffer): Buffer {
  const end = zip.length - 22;
  const count = zip.readUInt16LE(end + 10);
  const size = zip.readUInt32LE(end + 12);
  const offset = zip.readUInt32LE(end + 16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(size), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(end), 8);
  locator.writeUInt32LE(1, 16);
  const classic = Buffer.alloc(22);
  classic.writeUInt32LE(0x06054b50, 0);
  classic.writeUInt16LE(0xffff, 8);
  classic.writeUInt16LE(0xffff, 10);
  classic.writeUInt32LE(0xffffffff, 12);
  classic.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([zip.subarray(0, end), record, locator, classic]);
}

/** `zip` with the flags of the files `which` picks saying they are encrypted, as Duplicator's archive encryption leaves them. */
function markEncrypted(zip: Buffer, which: (path: string) => boolean): Buffer {
  const out = Buffer.from(zip);
  const end = out.length - 22;
  const count = out.readUInt16LE(end + 10);
  for (let n = 0, at = out.readUInt32LE(end + 16); n < count; n++) {
    const nameLength = out.readUInt16LE(at + 28);
    if (which(out.subarray(at + 46, at + 46 + nameLength).toString('utf8'))) {
      out.writeUInt16LE(out.readUInt16LE(at + 8) | 1, at + 8);
      const local = out.readUInt32LE(at + 42);
      out.writeUInt16LE(out.readUInt16LE(local + 6) | 1, local + 6);
    }
    at += 46 + nameLength + out.readUInt16LE(at + 30) + out.readUInt16LE(at + 32);
  }
  return out;
}

/** The files of the backup `f` describes, by their paths in its ZIP file. */
export function backupFiles(f: DuplicatorFixture = {}): Array<{ name: string; data: Buffer }> {
  const layout = f.layout ?? 'hashed';
  const sql = Buffer.from(databaseDump(f), 'utf8');
  const files: Array<{ name: string; data: Buffer }> = [
    { name: 'index.php', data: Buffer.from('<?php // Silence is golden.\n') },
    { name: 'wp-admin/index.php', data: Buffer.from('<?php\n') },
    { name: 'wp-content/themes/bakery/style.css', data: Buffer.from('/* Theme Name: Bakery */\n') },
    { name: 'dup-installer/main.installer.php', data: Buffer.from('<?php\n') }
  ];
  const text = Buffer.from(f.description ?? description(f), 'utf8');
  const folder = `dup-installer/dup_descriptors_${HASH}/`;
  if (layout === 'foldered') files.push({ name: `${folder}archive.txt`, data: text });
  else if (layout === 'hashed') files.push({ name: `dup-installer/dup-archive__${HASH}.txt`, data: text });
  else files.push({ name: 'dup-installer/archive.txt', data: text });
  if (!f.noDump) {
    if (layout === 'foldered') {
      // Kept in the ZIP file in name order, the schema after the tables' rows: only the description's list says which comes first.
      if (f.perTable)
        for (const d of perTableDump(f))
          if (!f.leaveOut || !d.name.startsWith(f.leaveOut)) files.push({ name: `${folder}db_dumps/${d.name}.gz`, data: gzipSync(d.sql) });
      if (!f.perTable)
        files.push({ name: `${folder}db_dumps/20261201100000-dump.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
    } else if (layout === 'hashed')
      files.push({ name: `dup-installer/dup-database__${HASH}.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
    else files.push({ name: `database.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
  }
  for (const [name, data] of Object.entries(f.pictures ?? {})) files.push({ name, data });
  return files;
}

/** How aesZip writes a ZIP file, beyond its password. */
export interface AesZipOptions {
  /** WinZip AES's version: AE-1 keeps each file's CRC-32, AE-2 (the default) keeps none. */
  version?: 1 | 2;
  /** The key's strength: 256 (the default, Duplicator's EM_AES_256), 192 or 128. */
  bits?: 128 | 192 | 256;
  /** The files left unencrypted, by their paths. */
  plain?: (path: string) => boolean;
  /** Change a file's stored bytes (its salt, verifier, encrypted data and authentication code) once they are made. */
  damage?: (path: string, stored: Buffer) => Buffer;
  /** Every file's salt, in place of a random one, so what a password's verifier is is known. */
  salt?: Buffer;
  /** The CRC-32 a file's headers give, by its path, in place of its own (AE-2's zero included). */
  crc?: (path: string) => number | undefined;
}

/** WinZip AES's cipher, written out block by block: AES in counter mode, the counter little-endian from 1. */
function aesCtr(key: Buffer, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length);
  for (let block = 0; block * 16 < data.length; block++) {
    const counter = Buffer.alloc(16);
    counter.writeBigUInt64LE(BigInt(block + 1));
    const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null).setAutoPadding(false);
    const stream = Buffer.concat([cipher.update(counter), cipher.final()]);
    for (let i = 0; i < 16 && block * 16 + i < data.length; i++) out[block * 16 + i] = data[block * 16 + i] ^ stream[i];
  }
  return out;
}

/**
 * The ZIP file holding `files` (sorted by path) with each encrypted with WinZip AES under `password` (#3711), as libzip
 * writes one for PHP's ZipArchive with ZipArchive::EM_AES_256: method 99 and the AES extra field naming the method
 * inside, then a salt, the password verifier, the data encrypted, and the HMAC-SHA1 of what is encrypted.
 */
export function aesZip(files: ReadonlyArray<{ name: string; data: Buffer }>, password: string, o: AesZipOptions = {}): Buffer {
  const version = o.version ?? 2;
  const bits = o.bits ?? 256;
  const keyLength = bits / 8;
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name: path, data } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = Buffer.from(path, 'utf8');
    const deflated = deflateRawSync(data);
    const method = deflated.length < data.length ? 8 : 0;
    const body = method === 8 ? deflated : data;
    const sealed = !o.plain?.(path);
    let stored = body;
    let extra = Buffer.alloc(0);
    if (sealed) {
      const salt = o.salt?.subarray(0, keyLength / 2) ?? randomBytes(keyLength / 2);
      const keys = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 1000, 2 * keyLength + 2, 'sha1');
      const encrypted = aesCtr(keys.subarray(0, keyLength), body);
      const code = createHmac('sha1', keys.subarray(keyLength, 2 * keyLength))
        .update(encrypted)
        .digest()
        .subarray(0, 10);
      stored = Buffer.concat([salt, keys.subarray(2 * keyLength), encrypted, code]);
      stored = o.damage?.(path, stored) ?? stored;
      extra = Buffer.alloc(11);
      extra.writeUInt16LE(0x9901, 0);
      extra.writeUInt16LE(7, 2);
      extra.writeUInt16LE(version, 4);
      extra.write('AE', 6, 'latin1');
      extra[8] = bits / 64 - 1;
      extra.writeUInt16LE(method, 9);
    }
    const crc = o.crc?.(path) ?? (sealed && version === 2 ? 0 : crc32(data) >>> 0);
    const fields = (header: Buffer, at: number) => {
      header.writeUInt16LE(sealed ? 0x801 : 0x800, at);
      header.writeUInt16LE(sealed ? 99 : method, at + 2);
      header.writeUInt16LE(0, at + 4);
      header.writeUInt16LE((1 << 5) | 1, at + 6);
      header.writeUInt32LE(crc, at + 8);
      header.writeUInt32LE(stored.length, at + 12);
      header.writeUInt32LE(data.length, at + 16);
      header.writeUInt16LE(name.length, at + 20);
      header.writeUInt16LE(extra.length, at + 22);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(51, 4);
    fields(local, 6);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE((3 << 8) | 51, 4);
    header.writeUInt16LE(51, 6);
    fields(header, 8);
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, extra, stored);
    central.push(header, name, extra);
    offset += local.length + name.length + extra.length + stored.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 3, 8);
  end.writeUInt16LE(central.length / 3, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** The ZIP file Duplicator saves for the backup `f` describes. */
export async function duplicatorZip(f: DuplicatorFixture = {}): Promise<Buffer> {
  if (f.password !== undefined)
    return f.zip64 ? asZip64(aesZip(backupFiles(f), f.password, f.aes)) : aesZip(backupFiles(f), f.password, f.aes);
  let zip = await zipEntries(backupFiles(f));
  if (f.encrypted) zip = markEncrypted(zip, f.encrypted === true ? () => true : f.encrypted);
  return f.zip64 ? asZip64(zip) : zip;
}

/** Every value of SECRETS found in `text`, or in a file's bytes read as one-byte or two-byte characters (as V8 keeps a string). */
export const secretsIn = (text: string | Buffer) => {
  const texts =
    typeof text === 'string' ? [text] : [text.toString('latin1'), text.toString('utf16le'), text.subarray(1).toString('utf16le')];
  return Object.values(SECRETS).filter((s) => texts.some((t) => t.includes(s)));
};

/** How a DupArchive (`.daf`, #3707) is written: Duplicator's own archive format, for hosts without ZIP. */
export interface DafOptions {
  /** The format's version: 5 and later (`5.0.1`, the default) flag and hash as Duplicator 5 does; before 5 (`4.0.0`), as Duplicator 4 did. */
  version?: string;
  /** Each glob deflated (the default), or stored as it is. */
  compress?: boolean;
  /** The most of a file each glob holds: Duplicator's is 1 MB. */
  globSize?: number;
  /** A password's hash in the archive's header, as Duplicator's archive encryption writes it. */
  passwordHash?: string;
  /**
   * Protected by this password (#3711), as Duplicator's archive encryption protects it: its hash in the header (unless
   * `passwordHash` gives another), and every file's globs encrypted (deflated first when compressed) with AES-256-CBC,
   * each behind its own IV, under the key the password makes for the archive's version.
   */
  password?: string;
  /** Change a file's globs after they are written, by its path (a damaged glob, say). */
  damage?: (path: string, globs: DafGlob[]) => void;
  /** The whole file's hash as its header gives it, by its path, in place of its CRC-32. */
  fileHash?: (path: string) => string | undefined;
  /** A file's own flags (from version 5), by its path, in place of the archive's: 2 says it is encrypted. */
  fileFlags?: (path: string) => number | undefined;
}

/** One glob of a file in a DupArchive: its header's fields, and its bytes as stored. */
export interface DafGlob {
  originalSize: number;
  hash: string;
  stored: Buffer;
}

const crc32b = (bytes: Buffer) => (crc32(bytes) >>> 0).toString(16).padStart(8, '0');

/**
 * The DupArchive holding `files` (by their paths in it), as Duplicator's PHP writes one: its header, its index file
 * first, a header for each folder, then each file's header followed by its globs. An empty file has no glob.
 */
export function dupArchive(files: Array<{ name: string; data: Buffer }>, o: DafOptions = {}): Buffer {
  const version = o.version ?? '5.0.1';
  const v5 = Number(version.split('.')[0]) >= 5;
  const compress = o.compress ?? true;
  const globSize = o.globSize ?? 1024 * 1024;
  const passwordHash = o.passwordHash ?? (o.password !== undefined ? shaCrypt(o.password, 'abcdefghijklmnop', 50000) : undefined);
  const flags = (compress ? 1 : 0) | (passwordHash ? 2 : 0);
  // From 5.0.1 the password's SHA-256 in hex, of which AES-256 takes 32 characters; before it the password, padded with NULs.
  const key =
    o.password === undefined
      ? null
      : version === '5.0.0'
        ? Buffer.concat([Buffer.from(o.password, 'utf8'), Buffer.alloc(32)]).subarray(0, 32)
        : Buffer.from(createHash('sha256').update(o.password).digest('hex').slice(0, 32), 'latin1');
  const seal = (bytes: Buffer) => {
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key!, iv);
    return Buffer.concat([iv, cipher.update(bytes), cipher.final()]);
  };
  const flagBytes = (f: number) => Buffer.from([f & 0xff, f >> 8]).toString('latin1');
  const out: Buffer[] = [];
  const text = (s: string) => out.push(Buffer.from(s, 'latin1'));
  text(
    v5
      ? `<A><V>${version}</V><X>${flagBytes(flags)}</X><P>${passwordHash ?? ''}</P></A>`
      : `<A><V>${version}</V><C>${compress ? 'true' : 'false'}</C></A>`
  );
  const file = (path: string, data: Buffer, fileFlags: number) => {
    const name = Buffer.from(path, 'utf8');
    const hash = o.fileHash?.(path) ?? crc32b(data);
    text(
      `<F><FS>${data.length}</FS><MT>1764583200</MT><P>0644</P>${v5 ? `<X>${flagBytes(fileFlags)}</X>` : ''}<HA>${hash}</HA><RPL>${name.length}</RPL><RP>`
    );
    out.push(name);
    text('</RP></F>');
    const globs: DafGlob[] = [];
    for (let at = 0; at < data.length; at += globSize) {
      const content = data.subarray(at, at + globSize);
      const packed = fileFlags & 1 ? deflateRawSync(content, { level: 2 }) : Buffer.from(content);
      const stored = fileFlags & 2 && key ? seal(packed) : packed;
      // Before version 5 a glob's hash is of its bytes as stored; from 5, of what they hold.
      globs.push({ originalSize: content.length, hash: crc32b(v5 ? content : stored), stored });
    }
    o.damage?.(path, globs);
    for (const g of globs) {
      text(`<G><OS>${g.originalSize}</OS><SS>${g.stored.length}</SS><HA>${g.hash}</HA></G>`);
      out.push(g.stored);
    }
  };
  // Its index, kept uncompressed and padded to its reserved size, which Duplicator fills in once the archive is made.
  if (v5) file('__dup__archive__index.json', Buffer.concat([Buffer.from('{"extraPos":0}'), Buffer.alloc(2000 - 14)]), 0);
  const folders = new Set<string>();
  for (const f of files) for (let i = f.name.indexOf('/'); i > 0; i = f.name.indexOf('/', i + 1)) folders.add(f.name.slice(0, i));
  for (const folder of [...folders].sort()) {
    const name = Buffer.from(folder, 'utf8');
    text(`<D><MT>1764583200</MT><P>0755</P><RPL>${name.length}</RPL><RP>`);
    out.push(name);
    text('</RP></D>');
  }
  // Before version 5 a file has no flags of its own: the archive's say whether it is deflated.
  for (const f of files) file(f.name, f.data, o.fileFlags?.(f.name) ?? flags);
  return Buffer.concat(out);
}

/** The DupArchive (`.daf`) Duplicator saves for the backup `f` describes, in place of its ZIP file (#3707). */
export const duplicatorDaf = (f: DuplicatorFixture = {}, o: DafOptions = {}): Buffer => dupArchive(backupFiles(f), o);
