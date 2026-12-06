/**
 * A small Duplicator backup (#3704), built from files at test time: the ZIP file Duplicator saves, holding the site's
 * own folder and its `dup-installer/` description and database, named as each version of Duplicator names them. Its
 * description carries `wp-config.php`'s keys, salts and database password, and its database private rows, each a
 * value (SECRETS) that must never come out of an import.
 */
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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
}

export const HASH = '7d1b8c0e4f2a6e3d_20261201100000';
export const SITE = 'https://riverside.example';

const sqlString = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
type Value = string | number | null;
interface Table {
  name: string;
  columns: Array<[string, 'num' | 'text']>;
  rows: Value[][];
}
const cols = (spec: string) => spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));

/** The site's database: a post with a picture and a featured picture, a post whose picture is gone, and a page. */
function tables(f: DuplicatorFixture): Table[] {
  // As WordPress makes the address: one named from the server's root is served from the default address.
  const uploads = f.postedUploads ?? f.uploadUrlPath ?? `${SITE}/${f.uploadPath && !/^(?:[A-Za-z]:)?[\\/]/.test(f.uploadPath) ? f.uploadPath : 'wp-content/uploads'}`;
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
      columns: cols('#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status comment_status ping_status post_password post_name to_ping pinged post_modified post_modified_gmt post_content_filtered #post_parent guid #menu_order post_type post_mime_type #comment_count'),
      rows: [
        post(10, 'post', 'summer-loaf', 'Summer loaf', `<p>Fresh bread.</p><img src="${uploads}/2026/03/loaf-300x200.jpg" alt="A loaf" />`),
        post(11, 'post', 'gone', 'Gone', `<p>Missing.</p><img src="${uploads}/2026/03/missing.jpg" alt="Missing" />`),
        post(12, 'attachment', 'snow', 'Snow', '', { parent: 10, mime: 'image/jpeg' }),
        post(20, 'page', 'about', 'About us', '<p>Baking since 1990.</p>')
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
    { name: 'term_taxonomy', columns: cols('#term_taxonomy_id #term_id taxonomy description #parent #count'), rows: [[1, 1, 'category', '', 0, 1]] },
    { name: 'term_relationships', columns: cols('#object_id #term_taxonomy_id #term_order'), rows: [[10, 1, 0]] },
    { name: 'users', columns: cols('#ID user_login user_pass user_nicename user_email display_name'), rows: [[1, 'sam', SECRETS.passwordHash, 'sam-baker', SECRETS.email, 'Sam Baker']] }
  ];
}

const value = (t: Table, v: Value, k: number, php: boolean) => (v === null ? 'NULL' : t.columns[k][1] === 'num' && !php ? String(v) : php ? `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"` : sqlString(String(v)));

const PHP_HEADER = '/* DUPLICATOR-LITE (PHP BUILD MODE) MYSQL SCRIPT CREATED ON : 2026-12-01 10:00:00 */\n\n';
const PHP_FOOTER = '/* DUPLICATOR_MYSQLDUMP_EOF */\n';

const create = (name: string, t: Table) => `CREATE TABLE \`${name}\` (\n${t.columns.map(([c, kind]) => `  \`${c}\` ${kind === 'num' ? 'bigint(20) unsigned NOT NULL' : 'longtext NOT NULL'}`).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n\n`;
const inserts = (name: string, t: Table, php: boolean) => t.rows.map((row) => `INSERT ${php ? 'IGNORE ' : ''}INTO \`${name}\` VALUES (${row.map((v, k) => value(t, v, k, php)).join(',')});\n`).join('') + '\n';

/** The database as mysqldump writes it, or as Duplicator's own PHP does (its marker, `INSERT IGNORE`, double quotes). */
export function databaseDump(f: DuplicatorFixture = {}): string {
  const prefix = f.prefix ?? 'wp_';
  const php = !!f.phpBuilt;
  const out = [php ? PHP_HEADER : '-- MySQL dump 10.13  Distrib 8.0.36, for Linux (x86_64)\n--\n\n/*!40101 SET NAMES utf8mb4 */;\n\n'];
  for (const t of tables(f)) out.push(create(`${prefix}${t.name}`, t), inserts(`${prefix}${t.name}`, t, php));
  out.push(php ? PHP_FOOTER : '-- Dump completed on 2026-12-01 10:00:00\n');
  return out.join('');
}

/**
 * The database as Duplicator 5.2 keeps it a table at a time: `schema.sql` (every CREATE TABLE) and a file for each
 * table's rows, named for the table and a digest of its name, each with Duplicator's end marker. In the order they are read.
 */
export function perTableDump(f: DuplicatorFixture = {}): Array<{ name: string; sql: string }> {
  const prefix = f.prefix ?? 'wp_';
  const all = tables(f);
  const file = (table: string) => `${table.replace(/[^A-Za-z0-9._-]/g, '_')}-h${createHash('sha256').update(table).digest('hex').slice(0, 16)}.sql`;
  return [
    { name: 'schema.sql', sql: PHP_HEADER + all.map((t) => create(`${prefix}${t.name}`, t)).join('') + PHP_FOOTER },
    ...all.map((t) => ({ name: file(`${prefix}${t.name}`), sql: inserts(`${prefix}${t.name}`, t, true) + (f.unended && file(`${prefix}${t.name}`).startsWith(f.unended) ? '' : PHP_FOOTER) }))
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
      mu_mode: f.multisite ?? 0,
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
        configs: { defines: { DB_PASSWORD: define(SECRETS.dbPassword), AUTH_KEY: define(SECRETS.authKey), LOGGED_IN_SALT: define(SECRETS.loggedInSalt) } }
      }
    },
    null,
    4
  );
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
      if (f.perTable) for (const d of perTableDump(f)) if (!f.leaveOut || !d.name.startsWith(f.leaveOut)) files.push({ name: `${folder}db_dumps/${d.name}.gz`, data: gzipSync(d.sql) });
      if (!f.perTable) files.push({ name: `${folder}db_dumps/20261201100000-dump.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
    } else if (layout === 'hashed') files.push({ name: `dup-installer/dup-database__${HASH}.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
    else files.push({ name: `database.sql${f.gzip ? '.gz' : ''}`, data: f.gzip ? gzipSync(sql) : sql });
  }
  for (const [name, data] of Object.entries(f.pictures ?? {})) files.push({ name, data });
  return files;
}

/** The ZIP file Duplicator saves for the backup `f` describes. */
export async function duplicatorZip(f: DuplicatorFixture = {}): Promise<Buffer> {
  let zip = await zipEntries(backupFiles(f));
  if (f.encrypted) zip = markEncrypted(zip, f.encrypted === true ? () => true : f.encrypted);
  return f.zip64 ? asZip64(zip) : zip;
}

/** Every value of SECRETS found in `text`, or in a file's bytes read as one-byte or two-byte characters (as V8 keeps a string). */
export const secretsIn = (text: string | Buffer) => {
  const texts = typeof text === 'string' ? [text] : [text.toString('latin1'), text.toString('utf16le'), text.subarray(1).toString('utf16le')];
  return Object.values(SECRETS).filter((s) => texts.some((t) => t.includes(s)));
};
