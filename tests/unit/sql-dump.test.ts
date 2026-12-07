/**
 * Reading a MySQL database dump (#3694): the same WordPress site, dumped the way All-in-One WP Migration, Duplicator,
 * mysqldump and phpMyAdmin each write it, comes out as the same rows; tables and columns not asked for are scanned past
 * without being kept; a damaged dump fails saying where, never quoting what a row held.
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  DumpError,
  DumpPrefixError,
  DumpReader,
  readDump,
  type DumpReadOptions,
  type DumpRow,
  type DumpValue
} from '../../src/main/posts-import/sql-dump';

// ---------------------------------------------------------------------------
// The site
// ---------------------------------------------------------------------------

type Value = number | string | null | Buffer;
interface Table {
  name: string;
  /** Column name, SQL type, and whether it is numeric (dumped without quotes) or binary. */
  columns: [string, string, ('num' | 'text' | 'bin')?][];
  rows: Value[][];
}

/** Values only the dump may hold: the reader never puts them in a row it was not asked for, or in a message. */
const PRIVATE = ['PRIVATE-login-value-1', 'person@private-example.test', 'PRIVATE-option-value-3'];

/** Elementor's layout: JSON of several hundred KB, with quotes, backslashes, newlines and semicolons. */
const ELEMENTOR = JSON.stringify(
  Array.from({ length: 1500 }, (_, k) => ({
    id: `e${k}`,
    elType: 'widget',
    settings: { editor: `<p>Para ${k};\nIt's "quoted" -- and /* not a comment */ # nor this; C:\\path\\</p>\r\n`, align: 'left' }
  }))
);

const TRICKY = `It's "quoted"\\ with a backslash; a tab\tand a newline\nand CR\r and NUL\0 and ctrl-Z\x1a -- not a comment /* nor this */ # nor this; café ☕ 😀 100% under_score`;
const BLOB = Buffer.from([0x00, 0xff, 0x41, 0x27, 0x5c, 0x0a, 0x22, 0x1a, 0xc3, 0xa9]);

const TABLES: Table[] = [
  {
    name: 'aioseo_posts',
    columns: [
      ['id', 'bigint(20) unsigned NOT NULL AUTO_INCREMENT', 'num'],
      ['post_id', 'bigint(20) unsigned NOT NULL', 'num'],
      ['title', 'text'],
      ['keyphrases', 'longtext']
    ],
    rows: [[1, 10, 'SEO title', `{"focus":"${PRIVATE[2]}"}`]]
  },
  {
    name: 'options',
    columns: [
      ['option_id', 'bigint(20) unsigned NOT NULL AUTO_INCREMENT', 'num'],
      ['option_name', "varchar(191) NOT NULL DEFAULT ''"],
      ['option_value', 'longtext NOT NULL'],
      ['autoload', "varchar(20) NOT NULL DEFAULT 'yes'"]
    ],
    rows: [
      [1, 'siteurl', 'https://old.example.test', 'yes'],
      [2, 'blogname', 'A "Site"; with -- tricks', 'yes'],
      [3, 'private_setting', PRIVATE[2], 'no'],
      [4, 'empty', '', 'yes']
    ]
  },
  {
    name: 'postmeta',
    columns: [
      ['meta_id', 'bigint(20) unsigned NOT NULL AUTO_INCREMENT', 'num'],
      ['post_id', "bigint(20) unsigned NOT NULL DEFAULT '0'", 'num'],
      ['meta_key', 'varchar(255) DEFAULT NULL'],
      ['meta_value', 'longtext']
    ],
    rows: [
      [1, 10, '_elementor_data', ELEMENTOR],
      [2, 10, '_yoast_wpseo_title', TRICKY],
      [3, 11, null, null],
      [4, 11, '_menu_order', '-1']
    ]
  },
  {
    name: 'posts',
    columns: [
      ['ID', 'bigint(20) unsigned NOT NULL AUTO_INCREMENT', 'num'],
      ['post_author', "bigint(20) unsigned NOT NULL DEFAULT '0'", 'num'],
      ['post_date', "datetime NOT NULL DEFAULT '0000-00-00 00:00:00'"],
      ['post_content', 'longtext NOT NULL'],
      ['post_title', 'text NOT NULL'],
      ['post_status', "varchar(20) NOT NULL DEFAULT 'publish'"],
      ['post_name', "varchar(200) NOT NULL DEFAULT ''"],
      ['post_parent', "bigint(20) unsigned NOT NULL DEFAULT '0'", 'num'],
      ['menu_order', "int(11) NOT NULL DEFAULT '0'", 'num'],
      ['post_type', "varchar(20) NOT NULL DEFAULT 'post'"]
    ],
    rows: [
      [10, 1, '2024-01-02 03:04:05', '<p>Hello; world</p>\n<!-- wp:paragraph -->', TRICKY, 'publish', 'hello-world', 0, 0, 'post'],
      [11, 1, '2024-02-03 04:05:06', '', 'Ünïcödé 中文', 'draft', '', 10, -1, 'page'],
      [12, 2, '0000-00-00 00:00:00', 'x'.repeat(70_000), "Doubled '' quotes", 'publish', 'long', 0, 3, 'portfolio']
    ]
  },
  {
    name: 'snippets',
    columns: [
      ['id', 'int(11) NOT NULL', 'num'],
      ['code', 'blob', 'bin'],
      ['empty', 'blob', 'bin']
    ],
    rows: [[1, BLOB, Buffer.alloc(0)]]
  },
  {
    name: 'users',
    columns: [
      ['ID', 'bigint(20) unsigned NOT NULL AUTO_INCREMENT', 'num'],
      ['user_login', "varchar(60) NOT NULL DEFAULT ''"],
      ['user_pass', "varchar(255) NOT NULL DEFAULT ''"],
      ['user_email', "varchar(100) NOT NULL DEFAULT ''"],
      ['display_name', "varchar(250) NOT NULL DEFAULT ''"]
    ],
    rows: [[1, 'admin', PRIVATE[0], PRIVATE[1], 'Site Admin']]
  }
];

/** What is asked: every table but the plugin's, and of the users only the display name. */
const ASKED: DumpReadOptions['tables'] = {
  options: ['option_name', 'option_value', 'autoload'],
  postmeta: ['meta_id', 'post_id', 'meta_key', 'meta_value'],
  posts: [
    'ID',
    'post_author',
    'post_date',
    'post_content',
    'post_title',
    'post_status',
    'post_name',
    'post_parent',
    'menu_order',
    'post_type'
  ],
  snippets: ['id', 'code', 'empty'],
  users: ['ID', 'display_name']
};

/** The rows the reader should give for the site, whoever dumped it. */
function expectedRows(): DumpRow[] {
  const out: DumpRow[] = [];
  for (const t of TABLES) {
    const asked = ASKED[t.name];
    if (!asked) continue;
    for (const row of t.rows) {
      const values: Record<string, string | null> = {};
      t.columns.forEach(([col], k) => {
        if (!asked.includes(col)) return;
        const v = row[k];
        values[col] = v === null ? null : Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
      });
      out.push({ table: t.name, values });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The dumps, as each tool writes them
// ---------------------------------------------------------------------------

/** mysqli_real_escape_string, on bytes. */
function escapeBytes(bytes: Buffer): Buffer {
  const out: number[] = [];
  for (const b of bytes) {
    const e = { 0x00: 0x30, 0x0a: 0x6e, 0x0d: 0x72, 0x5c: 0x5c, 0x27: 0x27, 0x22: 0x22, 0x1a: 0x5a }[b];
    if (e === undefined) out.push(b);
    else out.push(0x5c, e);
  }
  return Buffer.from(out);
}
const bytesOf = (v: string | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'));
const quoted = (v: string | Buffer, q = "'") => Buffer.concat([Buffer.from(q), escapeBytes(bytesOf(v)), Buffer.from(q)]);

/** Join SQL text and raw byte pieces into one dump. */
const dump = (...parts: (string | Buffer)[]) => Buffer.concat(parts.map(bytesOf));

/** A text column's index takes a prefix length; a number's does not. */
const keyOf = ([c, , kind]: Table['columns'][number]) => (kind === 'num' ? `\`${c}\`` : `\`${c}\`(191)`);

/** `keys` false: phpMyAdmin's, whose keys and AUTO_INCREMENT come in ALTERs after the rows. */
const createTable = (name: string, t: Table, keys = true, nl = '\n') =>
  `CREATE TABLE \`${name}\` (${nl}${t.columns.map(([c, type]) => `  \`${c}\` ${keys ? type : type.replace(' AUTO_INCREMENT', '')}`).join(`,${nl}`)}${
    keys ? `,${nl}  PRIMARY KEY (\`${t.columns[0][0]}\`),${nl}  KEY \`second\` (${keyOf(t.columns[1])})` : ''
  }${nl}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci COMMENT='a (comment), with; a -- dash'`;

/** All-in-One WP Migration: SERVMASK_PREFIX_, one INSERT per row, numbers bare, binary as 0x… (or '' when empty). */
function ai1wm(): Buffer {
  const parts: (string | Buffer)[] = [
    '-- All-in-One WP Migration SQL Dump\n-- https://servmask.com/\n--\n-- Host: localhost\n-- Database: wp\n-- Class: Ai1wm_Database_Mysqli\n--\n'
  ];
  for (const t of TABLES) {
    const name = `SERVMASK_PREFIX_${t.name}`;
    parts.push(`\nDROP TABLE IF EXISTS \`${name}\`;\n`, createTable(name, t), ';\n', 'START TRANSACTION;\n');
    for (const row of t.rows) {
      parts.push(`INSERT INTO \`${name}\` VALUES (`);
      row.forEach((v, k) => {
        if (k) parts.push(',');
        const kind = t.columns[k][2];
        if (v === null) parts.push('NULL');
        else if (kind === 'num') parts.push(String(v));
        else if (kind === 'bin') parts.push(Buffer.isBuffer(v) && v.length ? `0x${v.toString('hex')}` : "''");
        else parts.push(quoted(v as string));
      });
      parts.push(');\n');
    }
    parts.push('COMMIT;\n');
  }
  return dump(...parts);
}

const DUPLICATOR_HEADER =
  "/* DUPLICATOR-PRO (PHP BUILD MODE) MYSQL SCRIPT CREATED ON : 2026-12-01 10:00:00 */\n\n/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;\n\n";
const DUPLICATOR_FOOTER = '\n\n/* Duplicator WordPress Timestamp: 2026-12-01 10:00:00*/\n/* DUPLICATOR_MYSQLDUMP_EOF */\n';

/** Duplicator's own rows: INSERT IGNORE, several rows each, every value but NULL in double quotes. */
function duplicatorRows(t: Table, prefix: string, rowsPerInsert = 2): (string | Buffer)[] {
  const name = prefix + t.name;
  const parts: (string | Buffer)[] = [`\n/* INSERT TABLE DATA: ${name} */\n`];
  t.rows.forEach((row, r) => {
    parts.push(r % rowsPerInsert === 0 ? `${r ? ';\n\n' : ''}INSERT IGNORE INTO \`${name}\` VALUES \n(` : ',\n(');
    row.forEach((v, k) => {
      if (k) parts.push(',');
      parts.push(v === null ? 'NULL' : quoted(Buffer.isBuffer(v) ? v : String(v), '"'));
    });
    parts.push(')');
  });
  if (t.rows.length) parts.push(';\n\n');
  return parts;
}

/** Duplicator's own dump in one file: the CREATE TABLEs, then each table's rows, then its end marker. */
function duplicator(prefix = 'wp_'): Buffer {
  const parts: (string | Buffer)[] = [DUPLICATOR_HEADER];
  for (const t of TABLES) parts.push(createTable(prefix + t.name, t).replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'), ';\n\n');
  parts.push('/* DUPLICATOR - TABLE CREATION END */\n');
  for (const t of TABLES) parts.push(...duplicatorRows(t, prefix));
  parts.push(DUPLICATOR_FOOTER);
  return dump(...parts);
}

/** mysqldump: version comments, LOCK TABLES, extended INSERTs, `_binary` for binary columns, a routine, "Dump completed". */
function mysqldump(prefix = 'wp_'): Buffer {
  const parts: (string | Buffer)[] = [
    '-- MySQL dump 10.13  Distrib 8.0.36, for Linux (x86_64)\n--\n-- Host: localhost    Database: wp\n-- ------------------------------------------------------\n-- Server version\t8.0.36\n\n',
    "/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;\n/*!50503 SET NAMES utf8mb4 */;\n/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;\n/*!40103 SET TIME_ZONE='+00:00' */;\n",
    "/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;\n/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;\n\n"
  ];
  for (const t of TABLES) {
    const name = prefix + t.name;
    parts.push(
      `--\n-- Table structure for table \`${name}\`\n--\n\nDROP TABLE IF EXISTS \`${name}\`;\n/*!40101 SET @saved_cs_client     = @@character_set_client */;\n/*!50503 SET character_set_client = utf8mb4 */;\n`
    );
    parts.push(createTable(name, t), ';\n/*!40101 SET character_set_client = @saved_cs_client */;\n\n');
    parts.push(
      `--\n-- Dumping data for table \`${name}\`\n--\n\nLOCK TABLES \`${name}\` WRITE;\n/*!40000 ALTER TABLE \`${name}\` DISABLE KEYS */;\n`
    );
    // mysqldump starts a new INSERT when one passes its packet size: here, every two rows.
    t.rows.forEach((row, r) => {
      parts.push(r % 2 === 0 ? `${r ? ';\n' : ''}INSERT INTO \`${name}\` VALUES (` : ',(');
      row.forEach((v, k) => {
        if (k) parts.push(',');
        const kind = t.columns[k][2];
        if (v === null) parts.push('NULL');
        else if (kind === 'num') parts.push(String(v));
        else if (kind === 'bin') parts.push((v as Buffer).length ? Buffer.concat([Buffer.from('_binary '), quoted(v as Buffer)]) : "''");
        else parts.push(quoted(v as string));
      });
      parts.push(')');
    });
    if (t.rows.length) parts.push(';\n');
    parts.push(`/*!40000 ALTER TABLE \`${name}\` ENABLE KEYS */;\nUNLOCK TABLES;\n\n`);
  }
  // A routine's body holds semicolons and an INSERT of its own, which is never a row.
  parts.push(
    `--\n-- Dumping routines for database 'wp'\n--\n/*!50003 DROP PROCEDURE IF EXISTS \`seed\` */;\n/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;\nDELIMITER ;;\nCREATE DEFINER=\`root\`@\`localhost\` PROCEDURE \`seed\`()\nBEGIN\n  INSERT INTO \`${prefix}posts\` VALUES (99,1,'2024-01-01 00:00:00','; not a row','x','publish','x',0,0,'post');\n  SELECT ';;';\nEND ;;\nDELIMITER ;\n/*!50003 SET sql_mode              = @saved_sql_mode */ ;\n`,
    '/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;\n\n/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;\n/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;\n/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;\n\n-- Dump completed on 2026-12-01 10:00:00\n'
  );
  return dump(...parts);
}

/** phpMyAdmin: CRLF lines, column lists, hex for binary columns, then the keys and AUTO_INCREMENT in ALTERs after every table's rows. */
function phpmyadmin(prefix = 'wp_'): Buffer {
  const nl = '\r\n';
  const parts: (string | Buffer)[] = [
    `-- phpMyAdmin SQL Dump${nl}-- version 5.2.1${nl}-- https://www.phpmyadmin.net/${nl}--${nl}-- Host: localhost${nl}-- Generation Time: Dec 01, 2026 at 10:00 AM${nl}${nl}`,
    `SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";${nl}START TRANSACTION;${nl}SET time_zone = "+00:00";${nl}${nl}`,
    `/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;${nl}/*!40101 SET NAMES utf8mb4 */;${nl}${nl}--${nl}-- Database: \`wp\`${nl}--${nl}`
  ];
  for (const t of TABLES) {
    const name = prefix + t.name;
    parts.push(
      `${nl}-- --------------------------------------------------------${nl}${nl}--${nl}-- Table structure for table \`${name}\`${nl}--${nl}${nl}`
    );
    parts.push(createTable(name, t, false, nl), `;${nl}${nl}--${nl}-- Dumping data for table \`${name}\`${nl}--${nl}${nl}`);
    const order = t.columns.map((_, k) => k);
    parts.push(`INSERT INTO \`${name}\` (${order.map((k) => `\`${t.columns[k][0]}\``).join(', ')}) VALUES${nl}`);
    t.rows.forEach((row, r) => {
      parts.push(r ? `,${nl}(` : '(');
      order.forEach((k, n) => {
        if (n) parts.push(', ');
        const v = row[k];
        const kind = t.columns[k][2];
        if (v === null) parts.push('NULL');
        else if (kind === 'num') parts.push(String(v));
        else if (kind === 'bin') parts.push(Buffer.isBuffer(v) && v.length ? `0x${v.toString('hex')}` : "''");
        else parts.push(quoted(v as string));
      });
      parts.push(')');
    });
    parts.push(`;${nl}`);
  }
  parts.push(`${nl}--${nl}-- Indexes for dumped tables${nl}--${nl}`);
  for (const t of TABLES)
    parts.push(
      `ALTER TABLE \`${prefix + t.name}\`${nl}  ADD PRIMARY KEY (\`${t.columns[0][0]}\`),${nl}  ADD KEY \`second\` (${keyOf(t.columns[1])});${nl}`
    );
  parts.push(`${nl}--${nl}-- AUTO_INCREMENT for dumped tables${nl}--${nl}`);
  for (const t of TABLES.filter((t) => t.columns[0][1].includes('AUTO_INCREMENT'))) {
    parts.push(
      `ALTER TABLE \`${prefix + t.name}\`${nl}  MODIFY \`${t.columns[0][0]}\` ${t.columns[0][1]}, AUTO_INCREMENT=${t.rows.length + 1};${nl}`
    );
  }
  parts.push(`COMMIT;${nl}${nl}/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;${nl}`);
  return dump(...parts);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The bytes as a stream of chunks of the given sizes (cycled), or of one chunk. */
async function* chunked(bytes: Uint8Array, sizes: number[] = [bytes.length || 1]): AsyncGenerator<Uint8Array> {
  let at = 0;
  for (let k = 0; at < bytes.length; k++) {
    const n = Math.max(1, sizes[k % sizes.length]);
    yield bytes.subarray(at, at + n);
    at += n;
  }
}

async function read(bytes: Uint8Array, options: Partial<DumpReadOptions> = {}, sizes?: number[]) {
  const rows: DumpRow[] = [];
  const summary = await readDump(chunked(bytes, sizes), { tables: ASKED, onRow: (r) => rows.push(r), ...options });
  return { rows, summary };
}

/** Plain objects, so rows compare by their values alone. */
const plain = (rows: DumpRow[]) => rows.map((r) => ({ table: r.table, values: { ...r.values } }));

async function failure(bytes: Uint8Array, options: Partial<DumpReadOptions> = {}, sizes?: number[]): Promise<Error> {
  try {
    await read(bytes, options, sizes);
  } catch (e) {
    return e as Error;
  }
  throw new Error('the read did not fail');
}

/** A seeded run of chunk sizes. */
function randomSizes(seed: number, count: number, max: number): number[] {
  let s = seed;
  return Array.from({ length: count }, () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return 1 + (s % max);
  });
}

describe('reading a database dump', () => {
  const expected = expectedRows();

  it('gives the same rows from All-in-One WP Migration, Duplicator, mysqldump and phpMyAdmin dumps', async () => {
    const results = {
      ai1wm: await read(ai1wm()),
      duplicator: await read(duplicator()),
      mysqldump: await read(mysqldump()),
      gzipped: await read(gzipSync(mysqldump())),
      phpmyadmin: await read(phpmyadmin())
    };
    for (const [style, { rows, summary }] of Object.entries(results)) {
      expect(plain(rows), style).toEqual(expected);
      expect(summary.rows, style).toEqual({ options: 4, postmeta: 4, posts: 3, snippets: 1, users: 1 });
    }
    expect(results.ai1wm.summary.prefix).toBe('SERVMASK_PREFIX_');
    for (const style of ['duplicator', 'mysqldump', 'gzipped', 'phpmyadmin'] as const) expect(results[style].summary.prefix).toBe('wp_');
    // The routine's INSERT is no row, and the plugin's table is seen but not read.
    expect(results.mysqldump.rows.some((r) => r.values.ID === '99')).toBe(false);
    expect(results.mysqldump.summary.tables).toEqual(TABLES.map((t) => `wp_${t.name}`));
    // Only a finished dump's own marker says it is finished.
    expect(results.duplicator.summary.completed).toBe(true);
    expect(results.mysqldump.summary.completed).toBe(true);
    expect(results.ai1wm.summary.completed).toBe(false);
    expect(results.phpmyadmin.summary.completed).toBe(false);
    // The marker on a last line with no line break after it.
    expect((await read(mysqldump().subarray(0, -1))).summary.completed).toBe(true);
  });

  it('reads a source that reuses one buffer for every chunk', async () => {
    async function* reusing(data: Uint8Array, size: number) {
      const buf = new Uint8Array(size);
      for (let at = 0; at < data.length; at += size) {
        const n = Math.min(size, data.length - at);
        buf.set(data.subarray(at, at + n));
        yield buf.subarray(0, n);
      }
    }
    for (const [data, sizes] of [
      [mysqldump(), [7, 4096]],
      [gzipSync(mysqldump()), [1, 7, 4096]]
    ] as const) {
      for (const size of sizes) {
        const rows: DumpRow[] = [];
        await readDump(reusing(data, size), { tables: ASKED, onRow: (r) => rows.push(r) });
        expect(plain(rows), `chunks of ${size}`).toEqual(expected);
      }
    }
  });

  it("keeps only the columns asked for, so a user's login or email is never read into a row", async () => {
    for (const bytes of [ai1wm(), duplicator(), mysqldump(), phpmyadmin()]) {
      const { rows } = await read(bytes);
      const users = rows.filter((r) => r.table === 'users');
      expect(users.map((r) => ({ ...r.values }))).toEqual([{ ID: '1', display_name: 'Site Admin' }]);
      expect(Object.getPrototypeOf(users[0].values)).toBe(null);
      expect(JSON.stringify(rows)).not.toContain(PRIVATE[0]);
      expect(JSON.stringify(rows)).not.toContain(PRIVATE[1]);
    }
    // Names are asked for in any case, and come back as asked; a column the table lacks is left out.
    const { rows } = await read(mysqldump(), { tables: { users: ['id', 'DISPLAY_NAME', 'nickname'] } });
    expect(rows.map((r) => ({ ...r.values }))).toEqual([{ id: '1', DISPLAY_NAME: 'Site Admin' }]);
  });

  it('reads a dump split over several files, as Duplicator writes its schema and each table apart', async () => {
    const reader = new DumpReader({ tables: ASKED, onRow: (r) => rows.push(r) });
    const rows: DumpRow[] = [];
    const schema = dump(
      DUPLICATOR_HEADER,
      ...TABLES.map((t) => createTable(`wp_${t.name}`, t) + ';\n\n'),
      '/* DUPLICATOR_MYSQLDUMP_EOF */\n'
    );
    await reader.read(chunked(schema));
    for (const t of TABLES) await reader.read(chunked(gzipSync(dump(...duplicatorRows(t, 'wp_', 3), '/* DUPLICATOR_MYSQLDUMP_EOF */\n'))));
    const summary = reader.finish();
    expect(plain(rows)).toEqual(expected);
    expect(summary.completed).toBe(true);
    // One file without its end marker was cut short somewhere, first or last.
    const cut = new DumpReader({ tables: ASKED, onRow: () => {} });
    await cut.read(chunked(schema));
    await cut.read(chunked(dump(...duplicatorRows(TABLES[1], 'wp_'))));
    expect(cut.finish().completed).toBe(false);
    const cutFirst = new DumpReader({ tables: ASKED, onRow: () => {} });
    await cutFirst.read(chunked(schema.subarray(0, schema.lastIndexOf('/* DUPLICATOR_MYSQLDUMP_EOF */'))));
    await cutFirst.read(chunked(dump(...duplicatorRows(TABLES[1], 'wp_'), '/* DUPLICATOR_MYSQLDUMP_EOF */\n')));
    expect(cutFirst.finish().completed).toBe(false);
    // The files are one session: the database, character set, SQL mode and delimiter one sets hold in the next.
    const carried: DumpValue[] = [];
    const session = new DumpReader({ tables: { options: ['option_name'] }, onRow: (r) => carried.push(r.values.option_name) });
    await session.read(
      chunked(
        dump(
          "USE `shop`;\n/*!40101 SET NAMES latin1 */;\n/*!40101 SET SQL_MODE='NO_BACKSLASH_ESCAPES' */;\nDELIMITER $$\n",
          'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text)$$\n'
        )
      )
    );
    await session.read(chunked(dump("INSERT INTO `wp_options` VALUES (1,'", Buffer.from([0x43, 0x3a, 0x5c, 0xe9]), "','v','yes')$$\n")));
    expect(session.finish()).toMatchObject({ prefix: 'wp_', rows: { options: 1 } });
    expect(carried).toEqual(['C:\\é']);
    // A read that failed handed out rows of a file it never finished: the reader reads no more.
    const broken = new DumpReader({ tables: ASKED, onRow: () => {} });
    await broken.read(chunked(schema));
    await expect(
      broken.read(chunked(dump("INSERT INTO `wp_options` VALUES (1,'a','b','c');\nINSERT INTO `wp_options` VALUES (2,'cut")))
    ).rejects.toBeInstanceOf(DumpError);
    await expect(broken.read(chunked(schema))).rejects.toThrow(/failed a read/);
    expect(() => broken.finish()).toThrow(/failed a read/);
  });

  it('reads a value of several MB with newlines and semicolons through chunks of any size', async () => {
    const big = JSON.stringify({ data: ELEMENTOR.repeat(16) });
    expect(big.length).toBeGreaterThan(4_000_000);
    const bytes = dump(
      createTable('wp_postmeta', TABLES[2]),
      ';\nINSERT INTO `wp_postmeta` VALUES (1,10,',
      quoted('_elementor_data'),
      ',',
      quoted(big),
      '),(2,10,',
      quoted('k'),
      ',',
      quoted('v'),
      ');\n'
    );
    for (const sizes of [undefined, randomSizes(1, 500, 70_000), randomSizes(2, 500, 900)]) {
      const { rows, summary } = await read(bytes, { tables: { postmeta: ['meta_id', 'meta_value'] }, prefix: 'wp_' }, sizes);
      expect(rows.map((r) => r.values.meta_value)).toEqual([big, 'v']);
      expect(summary.peakHeldBytes).toBeGreaterThanOrEqual(big.length);
    }
    // Line breaks (LF and CRLF) as they are inside the quotes, with only quotes and backslashes escaped.
    const lines = ELEMENTOR.repeat(8).replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    expect(lines).toContain('\r\n');
    const raw = dump(
      createTable('wp_postmeta', TABLES[2]),
      ";\nINSERT INTO `wp_postmeta` VALUES (1,10,'k','",
      lines.replace(/\\/g, '\\\\').replace(/'/g, "''"),
      "');\n"
    );
    for (const sizes of [undefined, randomSizes(3, 500, 9_000)]) {
      const { rows } = await read(raw, { tables: { postmeta: ['meta_value'] }, prefix: 'wp_' }, sizes);
      expect(rows[0].values.meta_value === lines).toBe(true);
    }
  });

  it('reads the same rows however the dump is split into chunks', async () => {
    // Every construct a split could break: a multibyte character, escapes, doubled quotes and backquotes, VALUES, 0x,
    // comments and their markers in strings, CRLF, a two-byte delimiter, and an INSERT inside a routine.
    const bytes = dump(
      '\uFEFF-- head\r\n# hash comment\r\n/* block; comment */\r\nSET NAMES utf8mb4;\r\n',
      "CREATE TABLE `wp_options` (`option_id` bigint, `option_name` varchar(191) COMMENT 'it''s, (odd)', `option_value` longtext, `autoload` varchar(20), PRIMARY KEY (`option_id`));\r\n",
      'CREATE TABLE `wp_od``d` (`a` int);\r\n',
      'INSERT INTO `wp_od``d` VALUES (1),(2);\r\n',
      "INSERT INTO `wp_options` VALUES (1,'café ☕','a\\'b\\\\c\\nd\\0e\\Zf\\%g\\_h','yes'),(2,'x','it''s','no') , ( 3 , 0x4142 , X'43' , NULL )\r\n,(4,-1.5e3,'-- no /* comment */ # here ; nor;; here',\"dq \"\"x\"\" \\\" y\");\r\n",
      "DELIMITER ;;\r\nCREATE PROCEDURE p() BEGIN INSERT INTO wp_options VALUES (9,'no','no','no'); END;;\r\nDELIMITER ;\r\n",
      "INSERT INTO wp_options (option_value, option_id, autoload, option_name) VALUES ('v5', 5, 'yes', 'n5') ON DUPLICATE KEY UPDATE option_value = VALUES(option_value);\r\n",
      `DELIMITER '$$'\r\nINSERT INTO wp_options VALUES${' '.repeat(40)}(6,'six','v6','no')$$\r\nDELIMITER ;\r\n`,
      "INSERT INTO wp_options VALUES /* a comment */ -- and a line\r\n (7,'seven','v7','no');\r\n",
      '/* the end */'
    );
    const tables = { options: ['option_id', 'option_name', 'option_value', 'autoload'] };
    const whole = await read(bytes, { tables, prefix: 'wp_' });
    expect(plain(whole.rows).map((r) => r.values)).toEqual([
      { option_id: '1', option_name: 'café ☕', option_value: "a'b\\c\nd\0e\x1af\\%g\\_h", autoload: 'yes' },
      { option_id: '2', option_name: 'x', option_value: "it's", autoload: 'no' },
      { option_id: '3', option_name: 'AB', option_value: 'C', autoload: null },
      { option_id: '4', option_name: '-1.5e3', option_value: '-- no /* comment */ # here ; nor;; here', autoload: 'dq "x" " y' },
      { option_id: '5', option_name: 'n5', option_value: 'v5', autoload: 'yes' },
      { option_id: '6', option_name: 'six', option_value: 'v6', autoload: 'no' },
      { option_id: '7', option_name: 'seven', option_value: 'v7', autoload: 'no' }
    ]);
    expect(whole.summary.tables).toEqual(['wp_options', 'wp_od`d']);
    for (let at = 1; at < bytes.length; at++) {
      const { rows } = await read(bytes, { tables, prefix: 'wp_' }, [at, bytes.length]);
      expect(plain(rows), `split at ${at}`).toEqual(plain(whole.rows));
    }
    // Small chunks of a few sizes: a backslash or quote ending a chunk after an escape earlier in it.
    for (const size of [1, 2, 3, 5, 7])
      expect(plain((await read(bytes, { tables, prefix: 'wp_' }, [size])).rows), `chunks of ${size}`).toEqual(plain(whole.rows));
    const gz = await read(gzipSync(bytes), { tables, prefix: 'wp_' }, [1]);
    expect(plain(gz.rows)).toEqual(plain(whole.rows));
  });

  it('reads every kind of value a dump writes', async () => {
    const bytes = dump(
      'CREATE TABLE t (a text, b text, c text, d text, e text, f text, g text, h text, i text, j text, k text, l text);\n',
      "INSERT INTO t VALUES (NULL, null, 12, -3.5, 1e3, 0x416, x'', b'01000001', 0b0100001001000011, _binary'A\\0', _utf8mb4 'é', TRUE),\n",
      "(FALSE, 0x, '', \"\", N'n', _binary 0x41, +7, .5, 'a''''b', '\\x\\y', X'C3A9', 0xC3A9),\n",
      `(b'10000000', b'10000001', 0b11111111, b'', 1.5E-3, -.5e+2, 0x${'41'.repeat(100)}, b'1${'0'.repeat(63)}1', 'i', 'j', 'k', 'l');\n`,
      "INSERT INTO t VALUES ROW('r1','','','','','','','','','','',''), ROW('r2','','','','','','','','','','','');\n",
      'CREATE TABLE e (a text);\nINSERT INTO e () VALUES (), ();\n',
      'INSERT INTO u VALUES ();\n', // an empty row of a table not asked for
      'CREATE TABLE s (a text, b text);\n',
      "REPLACE s VALUES ('replace', 'no INTO');\n",
      "INSERT LOW_PRIORITY IGNORE s PARTITION (p0, p1) (b, a) VALUE ('partition', 'value');\n",
      "INSERT INTO s VALUES ('alias', 'x') AS new ON DUPLICATE KEY UPDATE b = new.b;\n",
      "INSERT INTO `s`VALUES ('quoted name', 'then VALUES');\n",
      "CREATE TABLE `values` (a text);\nINSERT INTO `values` (`a`) VALUES ('a table named values');\n"
    );
    const columns = 'abcdefghijkl'.split('');
    const { rows } = await read(bytes, { tables: { t: columns, e: ['a'], s: ['a', 'b'], values: ['a'] }, prefix: '' });
    const of = (table: string) => rows.filter((r) => r.table === table).map((r) => ({ ...r.values }));
    const t = rows.filter((r) => r.table === 't');
    const at = (n: number) => columns.map((c) => t[n].values[c]);
    expect(at(0)).toEqual([null, null, '12', '-3.5', '1e3', '\x04\x16', '', '65', '16963', 'A\0', 'é', '1']);
    expect(at(1)).toEqual(['0', '', '', '', 'n', 'A', '+7', '.5', "a''b", 'xy', 'é', 'é']);
    // Bit literals as the numbers they hold, so two with the high bit set stay apart, and one past 2^64 is exact; a long
    // hex literal whole.
    expect(at(2)).toEqual(['128', '129', '255', '', '1.5E-3', '-.5e+2', 'A'.repeat(100), '18446744073709551617', 'i', 'j', 'k', 'l']);
    expect(t.slice(3).map((r) => r.values.a)).toEqual(['r1', 'r2']);
    expect(of('e')).toEqual([{}, {}]);
    expect(of('s')).toEqual([
      { a: 'replace', b: 'no INTO' },
      { a: 'value', b: 'partition' },
      { a: 'alias', b: 'x' },
      { a: 'quoted name', b: 'then VALUES' }
    ]);
    expect(of('values')).toEqual([{ a: 'a table named values' }]);
  });

  it('reads strings as written under NO_BACKSLASH_ESCAPES, then with escapes again once the mode is restored', async () => {
    const bytes = dump(
      "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_BACKSLASH_ESCAPES' */;\n",
      'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\n',
      "INSERT INTO `wp_options` VALUES (1,'C:\\','it''s','yes'),(2,'x','y','z');\n",
      '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n',
      "INSERT INTO `wp_options` VALUES (3,'a\\'b','c','d');\n"
    );
    const tables = { options: ['option_id', 'option_name', 'option_value'] };
    const whole = await read(bytes, { tables });
    expect(whole.rows.map((r) => r.values.option_name)).toEqual(['C:\\', 'x', "a'b"]);
    expect(whole.rows[0].values.option_value).toBe("it's");
    for (let at = 1; at < bytes.length; at++)
      expect(plain((await read(bytes, { tables }, [at, bytes.length])).rows), `split at ${at}`).toEqual(plain(whole.rows));
    // A mode saved in a variable comes back when it is set back. GLOBAL settings, and a string that only mentions the
    // mode, change nothing for the session.
    const saved = dump(
      "SET sql_mode='NO_BACKSLASH_ESCAPES';\nSET @saved = @@SESSION.sql_mode, sql_mode = '';\n",
      "SET GLOBAL sql_mode = 'NO_BACKSLASH_ESCAPES';\nSET @@GLOBAL.sql_mode = 'NO_BACKSLASH_ESCAPES';\nSET @note = \"sql_mode='NO_BACKSLASH_ESCAPES'\";\n",
      'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\n',
      "INSERT INTO `wp_options` VALUES (1,'a\\nb','x','y');\n",
      'SET sql_mode = @saved;\n',
      "INSERT INTO `wp_options` VALUES (2,'C:\\new','x','y');\n"
    );
    expect((await read(saved, { tables })).rows.map((r) => r.values.option_name)).toEqual(['a\nb', 'C:\\new']);
    // Parentheses around a value change nothing.
    const wrapped = dump(
      "SET sql_mode = ('NO_BACKSLASH_ESCAPES'), @saved = (@@sql_mode);\nSET sql_mode = '';\nSET sql_mode = ((@saved));\n",
      'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\n',
      "INSERT INTO `wp_options` VALUES (1,'C:\\new','x','y');\n"
    );
    expect((await read(wrapped, { tables })).rows.map((r) => r.values.option_name)).toEqual(['C:\\new']);
    // CONCAT, CONCAT_WS and REPLACE are worked out as MySQL works them out.
    const options = 'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\n';
    const newline = "INSERT INTO `wp_options` VALUES (1,'C:\\new','x','y');\n";
    const worked: [string, string][] = [
      ["SET sql_mode = CONCAT(@@sql_mode, ',NO_BACKSLASH_ESCAPES');\n", 'C:\\new'],
      ["SET sql_mode = 'NO_BACKSLASH_ESCAPES';\nSET sql_mode = CONCAT('', '');\n", 'C:\new'],
      ["SET sql_mode = 'NO_BACKSLASH_ESCAPES,ANSI';\nSET sql_mode = REPLACE(@@sql_mode, 'NO_BACKSLASH_ESCAPES', '');\n", 'C:\new'],
      [
        "SET @m = CONCAT_WS(',', 'NO_AUTO_VALUE_ON_ZERO', 'NO_BACKSLASH', '_ESCAPES');\nSET sql_mode = REPLACE(@m, ',_', '_');\n",
        'C:\\new'
      ],
      [
        "SET sql_mode = 'NO_BACKSLASH_ESCAPES,NO_AUTO_VALUE_ON_ZERO';\nSET @m = @@sql_mode;\nSET sql_mode = 'NO_BACKSLASH_ESCAPES';\nSET sql_mode = REPLACE(@@sql_mode, @m, '');\n",
        'C:\\new'
      ],
      ["SET sql_mode = '\\NO_BACKSLASH_ESCAPES';\n", 'C:\\new']
    ];
    for (const [set, value] of worked)
      expect(
        (await read(dump(set, options, newline), { tables })).rows.map((r) => r.values.option_name),
        set
      ).toEqual([value]);
    for (const unknown of ['SET sql_mode = (SELECT @@GLOBAL.sql_mode);\n', `SET @big = '${'x'.repeat(5000)}';\nSET sql_mode = @big;\n`]) {
      expect((await failure(dump(unknown), { tables })).message).toMatch(
        /^it changes the SQL mode in a way the reader cannot follow \(line \d\)\.$/
      );
    }
    // Under ANSI_QUOTES a double-quoted word is a name, as `mysqldump --compatible=ansi` writes them.
    const ansi = (...parts: string[]) =>
      dump(
        "/*!40101 SET SQL_MODE='ANSI' */;\n",
        'CREATE TABLE "wp_options" ("option_id" int, "option_name" text, "option_value" text, "autoload" text);\n',
        ...parts
      );
    expect(
      (await read(ansi("INSERT INTO \"wp_options\" VALUES (1,'a\"b','x','y');\n"), { tables })).rows.map((r) => r.values.option_name)
    ).toEqual(['a"b']);
    expect(
      (
        await failure(
          ansi('ALTER TABLE "wp_options" MODIFY "option_value" text FIRST;\n', "INSERT INTO \"wp_options\" VALUES (1,'a','b','c');\n"),
          { tables }
        )
      ).message
    ).toMatch(/changed the table \(line 4\)/);
    // where a double-quoted value is a column's name, which no dump writes as a value.
    expect((await failure(ansi('INSERT INTO "wp_options" VALUES (1,"option_id",\'x\',\'y\');\n'), { tables })).message).toMatch(
      /has a value that is not one a dump writes \(line 3\)/
    );
  });

  it("reads a dump's character set: latin1 text, and UTF-8 text in latin1 tables", async () => {
    const bytes = dump(
      '/*!40101 SET NAMES latin1 */;\nCREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\nINSERT INTO `wp_options` VALUES (1,',
      Buffer.from([0x27, 0x63, 0x61, 0x66, 0xe9, 0x80, 0x27]), // 'café€' in Windows-1252
      ",'caf\u00e9','x');\n"
    );
    const { rows } = await read(bytes, { tables: { options: ['option_name', 'option_value'] } });
    expect({ ...rows[0].values }).toEqual({ option_name: 'café€', option_value: 'café' });
    const sjis = dump('SET NAMES sjis;\nCREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text);\n');
    const e = await failure(sjis, { tables: { options: ['option_name'] } });
    expect(e).toBeInstanceOf(DumpError);
    expect(e.message).toMatch(/`sjis` character set.*\(line 1\)/);
    const later = await failure(dump("SET @note = 'NAMES sjis';\n\n/*!40101 SET NAMES sjis */;\n"), {
      tables: { options: ['option_name'] }
    });
    expect(later.message).toMatch(/`sjis` character set.*\(line 3\)/);
  });

  it('forgets the columns of a table an ALTER, DROP or RENAME changes', async () => {
    const create = 'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text, `autoload` text);\n';
    const insert = "INSERT INTO `wp_options` VALUES (1,'a','b','c');\n";
    for (const change of [
      'ALTER TABLE `wp_options` MODIFY `option_value` text AFTER `option_id`;\n',
      'DROP TABLE IF EXISTS `x`, `wp_options`;\n',
      'RENAME TABLE `wp_options` TO `wp_old`, `wp_new` TO `wp_options`;\n'
    ]) {
      const e = await failure(dump(create, change, insert), { tables: { options: ['option_name'] }, prefix: 'wp_' });
      expect(e.message).toMatch(
        /rows of `wp_options` come without their columns: an ALTER, DROP or RENAME before them changed the table \(line 3\)/
      );
    }
    // Turning keys off and on changes nothing, and a CREATE after a DROP says the columns again.
    const kept = await read(
      dump(create, 'ALTER TABLE `wp_options` DISABLE KEYS;\n', insert, 'DROP TABLE `wp_options`;\n', create, insert),
      { tables: { options: ['option_name'] }, prefix: 'wp_' }
    );
    expect(kept.rows).toHaveLength(2);
    const names = async (...parts: string[]) =>
      (await read(dump(...parts), { tables: { options: ['option_name'] }, prefix: 'wp_' })).rows.map((r) => r.values.option_name);
    const fails = async (...parts: string[]) =>
      (await failure(dump(...parts), { tables: { options: ['option_name'] }, prefix: 'wp_' })).message;
    // phpMyAdmin's keys and AUTO_INCREMENT leave every column where it was.
    expect(
      await names(
        create,
        'ALTER TABLE `wp_options` ADD PRIMARY KEY (`option_id`), ADD KEY `n` (`option_name`(191)), MODIFY `option_id` int NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=5;\n',
        insert
      )
    ).toEqual(['a']);
    // A version comment's ALTER is run, as MySQL runs it.
    expect(await fails(create, '/*!40101 ALTER TABLE `wp_options` MODIFY `option_value` text FIRST */;\n', insert)).toMatch(
      /changed the table \(line 3\)/
    );
    // CREATE TABLE IF NOT EXISTS leaves a table that is there, and makes one that was dropped.
    const reordered =
      'CREATE TABLE IF NOT EXISTS `wp_options` (`autoload` text, `option_value` text, `option_name` text, `option_id` int);\n';
    expect(await names(create, reordered, insert)).toEqual(['a']);
    expect(await names(create, 'DROP TABLE `wp_options`;\n', reordered, insert)).toEqual(['b']);
    // MariaDB's CREATE OR REPLACE TABLE says the columns again; its ALTER TABLE IF EXISTS forgets them.
    expect(await names(create, reordered.replace('IF NOT EXISTS', '').replace('CREATE TABLE', 'CREATE OR REPLACE TABLE'), insert)).toEqual([
      'b'
    ]);
    expect(await fails(create, 'ALTER TABLE IF EXISTS `wp_options` MODIFY `option_value` text FIRST;\n', insert)).toMatch(
      /changed the table \(line 3\)/
    );
    // A version comment inside a statement is part of it, as MySQL runs it (MariaDB's too); any other comment is not.
    expect(
      await fails(
        create,
        'ALTER TABLE `wp_options` ADD KEY `n` (`option_name`(10)) /*!80000 , MODIFY `option_value` text FIRST */;\n',
        insert
      )
    ).toMatch(/changed the table \(line 3\)/);
    expect(
      await fails(create, 'ALTER TABLE `wp_options` DISABLE KEYS /*M!100100 , MODIFY `option_value` text FIRST */;\n', insert)
    ).toMatch(/changed the table \(line 3\)/);
    expect(await names(create, 'ALTER TABLE `wp_options` DISABLE KEYS /* , MODIFY `option_value` text FIRST */;\n', insert)).toEqual(['a']);
    expect(await names(create, 'ALTER TABLE `wp_options` DISABLE KEYS /*+ , MODIFY `option_value` text FIRST */;\n', insert)).toEqual([
      'a'
    ]);
    expect(await fails(create, '/*M!100100 ALTER TABLE `wp_options` MODIFY `option_value` text FIRST */;\n', insert)).toMatch(
      /changed the table \(line 3\)/
    );
    // What a version comment drops may still be there, on a server older than it names; its rows, or the columns it
    // names for them, may be read or not.
    expect(await fails(create, '/*!99999 DROP TABLE `wp_options` */;\n', reordered, insert)).toMatch(/changed the table \(line 4\)/);
    expect(await fails(create, "INSERT INTO `wp_options` VALUES (1,'a','b','c') /*!80000 , (2,'d','e','f') */;\n")).toBe(
      'the rows of the INSERT into `wp_options` on line 2 hold a version comment, which only some servers read (line 2).'
    );
    expect(
      await fails(
        create,
        "INSERT INTO `wp_options` /*!80000 (`option_name`, `option_id`, `option_value`, `autoload`) */ VALUES ('a',1,'b','c');\n"
      )
    ).toBe('the INSERT into `wp_options` on line 2 has a version comment in its opening, which only some servers read (line 2).');
    // An INVISIBLE column takes no place in a row that names no columns.
    expect(await names(create.replace('`option_id` int,', '`option_id` int, `my_row_id` bigint /*!80023 INVISIBLE */,'), insert)).toEqual([
      'a'
    ]);
    // A table renamed onto the site's brings columns the reader never kept; one renamed away leaves its name free.
    const ifNotExists = create.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS');
    const staging =
      'CREATE TABLE `staging` (`autoload` text, `option_value` text, `option_name` text, `option_id` int);\nRENAME TABLE `staging` TO `wp_options`;\n';
    expect(await fails(staging, ifNotExists, insert)).toMatch(/changed the table \(line 4\)/);
    // A table copied with LIKE is there, with columns the reader does not know.
    expect(
      await fails(
        staging.replace('RENAME TABLE `staging` TO `wp_options`', 'CREATE TABLE `wp_options` LIKE `staging`'),
        ifNotExists,
        insert
      )
    ).toMatch(/its CREATE TABLE gives no columns the reader can read \(line 4\)/);
    expect(await names(create, 'ALTER TABLE `wp_options` RENAME TO `wp_old`;\n', reordered, insert)).toEqual(['b']);
    // A temporary table named like the site's is refused, and dropping one leaves the site's as it was.
    expect(await fails(create, reordered.replace('CREATE TABLE', 'CREATE TEMPORARY TABLE'), insert)).toBe(
      "the CREATE TABLE `wp_options` on line 2 makes a temporary table named like one of the site's (line 2)."
    );
    expect(await names(create, 'DROP TEMPORARY TABLE IF EXISTS `wp_options`;\n', reordered, insert)).toEqual(['a']);
    // A table spelled two ways may be one table or two.
    expect(await fails(create, 'ALTER TABLE `WP_OPTIONS` MODIFY `option_value` text FIRST;\n', insert)).toBe(
      "it holds tables named alike but for case (`wp_options` and `WP_OPTIONS`), and which is the site's cannot be told."
    );
    // Once dropped, it may be made again under another spelling. Spelled another way in a database not asked for, it
    // may be the same table, on a server that does not mind case.
    const upper = (sql: string) => sql.replace('wp_options', 'WP_OPTIONS');
    expect(await names(create, 'DROP TABLE `wp_options`;\n', upper(create), upper(insert))).toEqual(['a']);
    const twice = "it holds tables named alike but for case (`db.wp_options` and `DB.wp_options`), and which is the site's cannot be told.";
    for (const change of [
      upper(reordered).replace('IF NOT EXISTS `WP_OPTIONS`', '`DB`.`wp_options`'),
      'ALTER TABLE `DB`.`wp_options` MODIFY `option_value` text FIRST;\n'
    ]) {
      expect(
        (await failure(dump('USE `db`;\n', create, change, insert), { tables: { options: ['option_name'] }, prefix: 'wp_', schema: 'db' }))
          .message
      ).toBe(twice);
    }
    // A change cut off at the opening's limit could have renamed or moved anything.
    const clipped = async (change: string) =>
      (await failure(dump(create, change, insert), { tables: { options: ['option_name'] }, prefix: 'wp_', limits: { maxHeadBytes: 128 } }))
        .message;
    const tooLong = 'the statement on line 2 is too long to tell which tables it changes (line 2).';
    expect(await clipped(`ALTER TABLE \`wp_options\` COMMENT='${'x'.repeat(128)}', MODIFY \`option_value\` text FIRST;\n`)).toBe(tooLong);
    expect(await clipped(`DROP TABLE IF EXISTS \`${'x'.repeat(128)}\`, \`wp_options\`;\n`)).toBe(tooLong);
    expect(await clipped(`ALTER /*!80000 TABLE \`wp_options\` MODIFY \`option_value\` text FIRST ${' '.repeat(200)}*/;\n`)).toBe(tooLong);
    expect(
      await fails(create, `/*!40101 ALTER ${' '.repeat(2100)} TABLE \`wp_options\` MODIFY \`option_value\` text FIRST */;\n`, insert)
    ).toBe(tooLong);
    // A copy made with LIKE, and a definition that never closes, give no columns.
    expect(await fails('CREATE TABLE `wp_options` LIKE `src`;\n', insert)).toMatch(/its CREATE TABLE gives no columns the reader can read/);
    expect(await fails('CREATE TABLE `wp_options` (`option_id` int, `option_name` text;\n', insert)).toMatch(
      /its CREATE TABLE gives no columns the reader can read/
    );
  });
});

describe("finding the dump's table prefix", () => {
  const options = (prefix: string, columns = WP_OPTIONS) =>
    `CREATE TABLE \`${prefix}options\` (${columns.map((c) => `\`${c}\` text`).join(', ')});\nINSERT INTO \`${prefix}options\` VALUES (${columns.map(() => `'${prefix}'`).join(',')});\n`;
  const WP_OPTIONS = ['option_id', 'option_name', 'option_value', 'autoload'];
  const tables = { options: ['option_value'] };

  it('takes a prefix given, in any case, and finds All-in-One WP Migration’s', async () => {
    expect((await read(dump(options('wp_')), { tables, prefix: 'WP_' })).rows.map((r) => r.values.option_value)).toEqual(['wp_']);
    expect((await read(dump(options('wp_')), { tables, prefix: 'other_' })).rows).toEqual([]);
    const { rows, summary } = await read(dump(options('SERVMASK_PREFIX_2_'), options('SERVMASK_PREFIX_')), { tables });
    expect(summary.prefix).toBe('SERVMASK_PREFIX_');
    expect(rows.map((r) => r.values.option_value)).toEqual(['SERVMASK_PREFIX_']);
  });

  it("reads a network's site with the tables it shares under their own names (#3710)", async () => {
    const users = (prefix: string) =>
      `CREATE TABLE \`${prefix}users\` (\`ID\` int, \`display_name\` text);\nINSERT INTO \`${prefix}users\` VALUES (1,'${prefix}');\n`;
    const source = dump(options('wp_'), users('wp_'), options('wp_2_'), options('wp_10_'), users('wp_10_'));
    const { rows } = await read(source, { tables: { ...tables, users: ['display_name'] }, prefix: 'wp_10_', named: { users: 'WP_users' } });
    expect(rows.map((r) => `${r.table}:${r.values.option_value ?? r.values.display_name}`)).toEqual(['users:wp_', 'options:wp_10_']);
    // One table's rows read twice under one name, or a name with no prefix to set it beside, are refused before reading.
    await expect(
      read(source, { tables: { options: ['option_value'], users: ['display_name'] }, prefix: 'wp_', named: { users: 'wp_options' } })
    ).rejects.toThrow('Two tables asked for come to the same name.');
    await expect(read(source, { tables, named: { options: 'wp_options' } })).rejects.toThrow(
      'Tables named apart from the prefix need the prefix.'
    );
  });

  it("passes over a plugin's table with a WordPress table's ending, and a network's numbered sites", async () => {
    const aioseo =
      "CREATE TABLE `wp_aioseo_options` (`id` int, `option_name` text, `data` text);\nINSERT INTO `wp_aioseo_options` VALUES (1,'x','y');\n";
    const { rows, summary } = await read(dump(aioseo, options('wp_2_'), options('wp_3_'), options('wp_')), { tables });
    expect(summary.prefix).toBe('wp_');
    expect(rows.map((r) => r.values.option_value)).toEqual(['wp_']);
  });

  it('asks for the prefix when the only WordPress tables are numbered, or when there are none', async () => {
    const e = await failure(dump(options('client_2024_')), { tables });
    expect(e).toBeInstanceOf(DumpPrefixError);
    expect((e as DumpPrefixError).candidates).toEqual([{ prefix: 'client_2024_', schema: null }]);
    expect(e.message).toMatch(/prefix shaped like a network site's \(`client_2024_`\)/);
    expect((await read(dump(options('client_2024_')), { tables, prefix: 'client_2024_' })).rows).toHaveLength(1);
    const none = await failure(dump('CREATE TABLE `t` (`a` int);\n'), { tables });
    expect(none.message).toBe('it holds no WordPress tables.');
  });

  it('asks which to read when a dump holds two sites, by prefix or by database', async () => {
    const twoPrefixes = await failure(dump(options('wp_'), options('blog_')), { tables });
    expect((twoPrefixes as DumpPrefixError).candidates).toEqual([
      { prefix: 'wp_', schema: null },
      { prefix: 'blog_', schema: null }
    ]);
    expect(twoPrefixes.message).toMatch(/more than one WordPress site \(`wp_` and `blog_`\)/);
    const twoDatabases = await failure(dump('USE `shop`;\n', options('wp_'), 'USE `blog`;\n', options('wp_')), { tables });
    expect((twoDatabases as DumpPrefixError).candidates).toEqual([
      { prefix: 'wp_', schema: 'shop' },
      { prefix: 'wp_', schema: 'blog' }
    ]);
    expect(twoDatabases.message).toMatch(/\(`shop.wp_` and `blog.wp_`\)/);
    // Which is read is given by its database, and every other is passed over.
    const blog = dump('USE `shop`;\n', options('wp_'), 'USE `blog`;\n', options('wp_').replace(/'wp_'/g, "'blog'"));
    expect((await read(blog, { tables, schema: 'blog' })).rows.map((r) => r.values.option_value)).toEqual(['blog']);
    expect((await read(blog, { tables, schema: 'blog', prefix: 'wp_' })).rows.map((r) => r.values.option_value)).toEqual(['blog']);
    // A table named with its database is that database's.
    const qualified = await failure(dump(options('wp_'), 'INSERT INTO `other`.`wp_options` VALUES (1,2,3,4);\n'), {
      tables,
      prefix: 'wp_'
    });
    expect(qualified).toBeInstanceOf(DumpPrefixError);
    // Rows of another database's WordPress tables, spelled apart only by case, are another site's.
    const users = 'CREATE TABLE `db`.`wp_users` (`ID` int, `user_login` text, `user_pass` text);\n';
    const spelled = dump(
      options('wp_').replace(/`wp_options`/g, '`db`.`wp_options`'),
      users,
      "INSERT INTO `DB`.`wp_users` (`ID`, `user_login`, `user_pass`) VALUES (1,'u','p');\n"
    );
    expect((await failure(spelled, { tables })).message).toMatch(/more than one WordPress site \(`db.wp_` and `DB.wp_`\)/);
    // A table made before the prefix was found is still there after: making it again with IF NOT EXISTS changes nothing.
    const kept =
      'CREATE TABLE `other_options` (`x` int);\n' +
      options('wp_') +
      'CREATE TABLE IF NOT EXISTS `other_options` (`option_id` int, `option_name` text, `option_value` text);\n';
    expect((await read(dump(kept), { tables })).rows.map((r) => r.values.option_value)).toEqual(['wp_']);
    // One database chosen with USE is read as one site.
    expect(
      (await read(dump('USE `shop`;\n', options('wp_'), 'INSERT INTO `shop`.`wp_options` VALUES (2,2,2,2);\n'), { tables })).rows
    ).toHaveLength(2);
  });

  it('refuses two tables named alike but for case, and finds All-in-One WP Migration’s prefix with no WordPress table', async () => {
    const e = await failure(dump(options('wp_'), options('wp_').replace(/wp_options/g, 'wp_Options')), { tables });
    expect(e).toBeInstanceOf(DumpError);
    expect(e.message).toBe(
      "it holds tables named alike but for case (`wp_options` and `wp_Options`), and which is the site's cannot be told."
    );
    const custom = "CREATE TABLE `SERVMASK_PREFIX_custom` (`a` text);\nINSERT INTO `SERVMASK_PREFIX_custom` VALUES ('x');\n";
    const { rows, summary } = await read(dump(custom), { tables: { custom: ['a'] } });
    expect(summary.prefix).toBe('SERVMASK_PREFIX_');
    expect(rows.map((r) => r.values.a)).toEqual(['x']);
  });

  it("never takes a table copied with LIKE for a site's", async () => {
    const { summary } = await read(dump(options('wp_'), 'CREATE TABLE `wp_backup_options` LIKE `wp_options`;\n'), { tables });
    expect(summary.prefix).toBe('wp_');
  });

  it('asks for the prefix when rows asked for went past before the dump showed it', async () => {
    const early = 'CREATE TABLE `wp_snippets` (`id` int);\nINSERT INTO `wp_snippets` VALUES (1);\n';
    const e = await failure(dump(early, options('wp_')), { tables: { snippets: ['id'], options: ['option_value'] } });
    expect(e).toBeInstanceOf(DumpPrefixError);
    expect(e.message).toMatch(/rows of `wp_snippets` come before the dump shows its tables' prefix/);
    expect((await read(dump(early, options('wp_')), { tables: { snippets: ['id'] }, prefix: 'wp_' })).rows).toHaveLength(1);
    // So do rows written in a way the reader does not read.
    const set = await failure(dump(early.replace('VALUES (1)', 'SET `id` = 1'), options('wp_')), {
      tables: { snippets: ['id'], options: ['option_value'] }
    });
    expect(set).toBeInstanceOf(DumpPrefixError);
    expect(set.message).toMatch(/rows of `wp_snippets` come before the dump shows its tables' prefix/);
    // More such tables than the reader keeps track of: it cannot tell whether one was the site's.
    const many = Array.from({ length: 10_001 }, (_, n) => `INSERT INTO \`junk${n}_options\` (\`a\`) VALUES (1);\n`).join('');
    const lost = await failure(dump(many, options('wp_')), { tables });
    expect(lost).toBeInstanceOf(DumpPrefixError);
    expect(lost.message).toMatch(/rows of more tables than the reader keeps track of come before/);
    // The same table again is one already kept track of.
    const again =
      Array.from({ length: 10_000 }, (_, n) => `INSERT INTO \`junk${n}_options\` (\`a\`) VALUES (1);\n`).join('') +
      'INSERT INTO `junk0_options` (`a`) VALUES (2);\n';
    expect((await read(dump(again, options('wp_')), { tables })).rows).toHaveLength(1);
    // A network's numbered sites are never the site's, however many there are.
    const network = Array.from({ length: 10_001 }, (_, n) => `INSERT INTO \`wp_${n + 2}_options\` (\`a\`) VALUES (1);\n`).join('');
    expect((await read(dump(network, options('wp_')), { tables })).rows).toHaveLength(1);
  });
});

describe('a damaged dump', () => {
  const privateRow = `INSERT INTO \`wp_users\` VALUES (1,'admin','${PRIVATE[0]}','${PRIVATE[1]}','Admin');\n`;
  const users = 'CREATE TABLE `wp_users` (`ID` int, `user_login` text, `user_pass` text, `user_email` text, `display_name` text);\n';
  const tables = { users: ['ID', 'display_name'] };

  const cases: [string, Buffer, RegExp][] = [
    [
      'cut inside a value',
      dump(users, privateRow.slice(0, 38)),
      /^it ends before row 1 of the INSERT into `wp_users` on line 2 is finished\.$/
    ],
    [
      'cut inside a value it skips',
      dump(users, privateRow.slice(0, 50)),
      /^it ends before row 1 of the INSERT into `wp_users` on line 2 is finished\.$/
    ],
    [
      'cut inside a value it keeps',
      dump(users, privateRow.slice(0, -6)),
      /^it ends before row 1 of the INSERT into `wp_users` on line 2 is finished\.$/
    ],
    [
      'cut inside ROW',
      dump(users, "INSERT INTO `wp_users` VALUES (1,'a','b','c','d'),R"),
      /^row 2 of the INSERT into `wp_users` on line 2 has something other than a row where one should start \(line 2\)\.$/
    ],
    [
      'cut between values',
      dump(users, "INSERT INTO `wp_users` VALUES (1,'a',"),
      /row 1 of the INSERT into `wp_users` on line 2 is finished/
    ],
    [
      'cut after VALUES',
      dump(users, 'INSERT INTO `wp_users` VALUES '),
      /^it ends before the INSERT into `wp_users` on line 2 is finished\.$/
    ],
    ['cut after a whole row', dump(users, privateRow.slice(0, -2)), /row 1 of the INSERT into `wp_users` on line 2 is finished/],
    [
      'cut inside a table it skips',
      dump(users, `INSERT INTO \`wp_other\` VALUES ('${PRIVATE[2]}`),
      /the INSERT into `wp_other` on line 2 is finished/
    ],
    ['cut inside a comment', dump(users, privateRow, '/* half'), /^it ends inside a comment that is never closed \(line 3\)\.$/],
    [
      'a value no dump writes',
      dump(users, privateRow, `INSERT INTO \`wp_users\` VALUES (2,'x',${PRIVATE[2].replace(/_/g, '')},'y','z');\n`),
      /^row 1 of the INSERT into `wp_users` on line 3 has a value that is not one a dump writes \(line 3\)\.$/
    ],
    [
      'too few values',
      dump(users, '\n\n', `INSERT INTO \`wp_users\` VALUES (1,'a','${PRIVATE[0]}','b','c'),\n(2,'${PRIVATE[1]}','c','d');\n`),
      /^row 2 of the INSERT into `wp_users` on line 4 has 4 values for 5 columns \(line 5\)\.$/
    ],
    [
      'rows without columns',
      dump(privateRow),
      /^the rows of `wp_users` come without their columns: no CREATE TABLE for it came before them \(line 1\)\.$/
    ],
    [
      'something after a row',
      dump(users, `INSERT INTO \`wp_users\` VALUES (1,'a','${PRIVATE[0]}','b','c') + ('x');\n`),
      /has something after a row that should not be there \(line 2\)/
    ],
    [
      'a hex value that is not',
      dump(users, `INSERT INTO \`wp_users\` VALUES (1,'a','b','c','d'),\n(2,'a','b','c',X'4G');\n`),
      /^row 2 of the INSERT into `wp_users` on line 2 has a hex value that is not well formed \(line 3\)\.$/
    ],
    [
      'something other than a row',
      dump(users, `INSERT INTO \`wp_users\` VALUES (1,'a','${PRIVATE[0]}','c','d'),\nX;\n`),
      /^row 2 of the INSERT into `wp_users` on line 2 has something other than a row where one should start \(line 3\)\.$/
    ],
    [
      'another INSERT after a row',
      dump(users, `INSERT INTO \`wp_users\` VALUES (1,'a','${PRIVATE[0]}','c','d') INSERT INTO \`wp_users\` VALUES (2,'a','b','c','d');\n`),
      /has something after a row that should not be there \(line 2\)/
    ],
    [
      'words before VALUES',
      dump(users, "INSERT INTO `wp_users` garbage VALUES (1,'a','b','c','d');\n"),
      /^the INSERT into `wp_users` on line 2 could not be read \(line 2\)\.$/
    ],
    [
      'a long value it skips that is not one',
      dump(users, `INSERT INTO \`wp_users\` VALUES (1,0x${'ab'.repeat(100)}G,'c','d','e');\n`),
      /^row 1 of the INSERT into `wp_users` on line 2 has a value that is not one a dump writes \(line 2\)\.$/
    ]
  ];

  for (const [what, bytes, message] of cases) {
    it(`fails saying where, never what: ${what}`, async () => {
      for (const sizes of [undefined, [1], [7]]) {
        const e = await failure(bytes, { tables, prefix: 'wp_' }, sizes);
        expect(e).toBeInstanceOf(DumpError);
        expect(e.message).toMatch(message);
        for (const value of PRIVATE) expect(e.message).not.toContain(value);
        for (const value of PRIVATE) expect(e.message).not.toContain(value.slice(0, 12));
      }
    });
  }

  it('fails fast on a long number that is not one', async () => {
    const bytes = dump(users, 'INSERT INTO `wp_users` VALUES (', '1'.repeat(1_000_000), "x,'a','b','c','d');\n");
    const started = Date.now();
    expect((await failure(bytes, { tables, prefix: 'wp_' })).message).toMatch(/has a value that is not one a dump writes \(line 2\)/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('fails on a cut-off or damaged gzip', async () => {
    const gz = gzipSync(dump(users, privateRow));
    const cut = await failure(gz.subarray(0, gz.length - 6), { tables, prefix: 'wp_' });
    expect(cut).toBeInstanceOf(DumpError);
    expect(cut.message).toMatch(/^its compressed data is cut off or damaged, after [\d,]+ bytes of the dump\.$/);
    const damaged = Buffer.from(gz);
    damaged[20] ^= 0xff;
    const e = await failure(damaged, { tables, prefix: 'wp_' });
    expect(e).toBeInstanceOf(DumpError);
    for (const value of PRIVATE) expect(e.message).not.toContain(value);
    // A checksum that does not match.
    const crc = Buffer.from(gz);
    crc[crc.length - 8] ^= 0xff;
    expect((await failure(crc, { tables, prefix: 'wp_' })).message).toMatch(
      /^its compressed data is cut off or damaged, after [\d,]+ bytes of the dump\.$/
    );
    // The source's own error is the source's, whatever its code.
    const own = Object.assign(new Error('the source failed'), { code: 'Z_DATA_ERROR' });
    async function* failing() {
      yield gz.subarray(0, 20);
      throw own;
    }
    expect(await readDump(failing(), { tables, prefix: 'wp_', onRow: () => {} }).catch((e: unknown) => e)).toBe(own);
  });
});

describe("the reader's memory and its source", () => {
  /** A dump made as it is read: a 100 MB value of a table not asked for, then many rows of one that is. */
  async function* huge(state: { pulled: number; closed: boolean }) {
    try {
      const chunk = Buffer.alloc(64 * 1024, 'x;\n--/*');
      state.pulled++;
      yield Buffer.from(
        "CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` longtext, `autoload` text);\nINSERT INTO `wp_skipped` VALUES (1,'"
      );
      for (let n = 0; n < 1600; n++) {
        state.pulled++;
        yield chunk;
      }
      state.pulled++;
      yield Buffer.from("');\nINSERT INTO `wp_options` VALUES ");
      const row = (k: number) => `(${k},'name${k}','${'v'.repeat(1000)}','yes')`;
      for (let batch = 0; batch < 100; batch++) {
        state.pulled++;
        yield Buffer.from(Array.from({ length: 100 }, (_, k) => row(batch * 100 + k)).join(',') + (batch === 99 ? ';\n' : ','));
      }
    } finally {
      state.closed = true;
    }
  }

  it('holds no more than a row at a time, however large the dump', async () => {
    const state = { pulled: 0, closed: false };
    let rows = 0;
    let pulledAtFirstRow = 0;
    const summary = await readDump(huge(state), {
      tables: { options: ['option_name', 'option_value'] },
      prefix: 'wp_',
      onRow: () => {
        if (!rows++) pulledAtFirstRow = state.pulled;
      }
    });
    expect(rows).toBe(10_000);
    // Rows arrive as the dump is read, not after it.
    expect(pulledAtFirstRow).toBeLessThan(state.pulled);
    // The 100 MB value was never held, nor more than one row of the rest.
    expect(summary.peakHeldBytes).toBeLessThan(16 * 1024);
    expect(summary.tables).toEqual(['wp_options', 'wp_skipped']);
    expect(state.closed).toBe(true);
  });

  it("keeps a statement's opening within its limit, however it is written", async () => {
    const state = { pulled: 0 };
    async function* longSet() {
      state.pulled++;
      yield Buffer.from("SET @note = '");
      for (let n = 0; n < 100; n++) {
        state.pulled++;
        yield Buffer.alloc(64 * 1024, 'x');
      }
      yield Buffer.from("';\n");
    }
    const e = await readDump(longSet(), { tables: { options: ['option_name'] }, prefix: 'wp_', onRow: () => {} }).catch((e: Error) => e);
    expect(e).toBeInstanceOf(DumpError);
    expect((e as Error).message).toBe('the statement on line 1 is longer than a setting can be (line 1).');
    expect(state.pulled).toBeLessThan(30);
    // Comments and whitespace in an opening are kept as one space.
    const comments = dump('SET @a = 1', '/* x */ \n\t'.repeat(100_000), ';\n');
    const { summary } = await read(
      comments,
      { tables: { options: ['option_name'] }, prefix: 'wp_', limits: { maxHeadBytes: 1024 } },
      [4096]
    );
    expect(summary.peakHeldBytes).toBeLessThan(8192);
    // A version comment's text, or a quoted name, is kept no further than the limit, however large the chunk.
    for (const long of [
      `INSERT INTO \`wp_skipped\` (\`a\`) /*!80000 ${' '.repeat(1 << 20)} */ VALUES (1);\n`,
      `INSERT INTO \`wp_skipped\` (\`${'x'.repeat(1 << 20)}\`) VALUES (1);\n`
    ]) {
      const opened = await read(dump(long), { tables: { options: ['option_name'] }, prefix: 'wp_', limits: { maxHeadBytes: 1024 } });
      expect(opened.summary.peakHeldBytes).toBeLessThan(8192);
    }
    // An opening cut off before anything ends its table's name may be into any table, the site's included.
    for (const cut of [
      'INSERT INTO `wp_options` VALUES',
      'INSERT INTO /*!80000 `wp_options` */ VALUES',
      'INSERT INTO wp_options VALUES',
      'INSERT INTO `db`.`wp_options` VALUES',
      `INSERT INTO /* ${' '.repeat(40)} */ wp_options VALUES`
    ]) {
      const e = await failure(dump(cut, " (1,'a');\n"), {
        tables: { options: ['option_name'] },
        prefix: 'wp_',
        limits: { maxHeadBytes: 19 }
      });
      expect(e.message).toMatch(
        /^the (INSERT into `[\w.]+`|statement) on line 1 is not written in a way the reader can read \(line 1\)\.$/
      );
    }
    // Parentheses around a setting are read in one pass, however deep.
    const started = Date.now();
    await read(dump('SET sql_mode = ', '('.repeat(100_000), "''", ')'.repeat(100_000), ';\n'), {
      tables: { options: ['option_name'] },
      prefix: 'wp_'
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('fails on more tables that may be the site’s than it keeps track of', async () => {
    const many = Array.from({ length: 10_001 }, (_, n) => `CREATE TABLE \`junk${n}_posts\` (\`a\` text);\n`).join('');
    const e = await failure(dump(many), { tables: { posts: ['a'] } });
    expect(e.message).toBe("it creates more tables that may be the site's than the reader keeps track of (line 10001).");
    const altered = Array.from(
      { length: 10_001 },
      (_, n) => `CREATE TABLE \`junk${n}_posts\` (\`a\` text); ALTER TABLE \`junk${n}_posts\` ADD COLUMN \`b\` text;\n`
    ).join('');
    const changed = await failure(dump(altered), { tables: { posts: ['a'] } });
    expect(changed.message).toBe("it changes more tables that may be the site's than the reader keeps track of (line 10001).");
    // Once the prefix is known, what was kept of the tables that are not the site's is let go.
    const settled = dump(
      altered.split('\n').slice(0, 10_000).join('\n'),
      '\nCREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` text);\n',
      "CREATE TABLE `wp_posts` (`a` text);\nALTER TABLE `wp_posts` ADD COLUMN `b` text;\nINSERT INTO `wp_posts` (`a`) VALUES ('A');\n"
    );
    expect((await read(settled, { tables: { posts: ['a'] } })).rows.map((r) => r.values.a)).toEqual(['A']);
  });

  it('fails on a row past the limit it keeps, and passes one it skips', async () => {
    const bytes = dump(
      "CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` longtext, `autoload` text);\nINSERT INTO `wp_options` VALUES (1,'n','",
      'v'.repeat(5000),
      "','yes');\n"
    );
    const e = await failure(bytes, { tables: { options: ['option_value'] }, prefix: 'wp_', limits: { maxRowBytes: 4096 } }, [100]);
    expect(e.message).toBe('row 1 of the INSERT into `wp_options` on line 2 holds more than the reader takes in one row (line 2).');
    const { rows } = await read(bytes, { tables: { options: ['option_name'] }, prefix: 'wp_', limits: { maxRowBytes: 4096 } }, [100]);
    expect(rows.map((r) => ({ ...r.values }))).toEqual([{ option_name: 'n' }]);
    // The limit counts the dump's bytes: a thousand three-byte characters are 3,000.
    const wide = dump(
      "CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` longtext, `autoload` text);\nINSERT INTO `wp_options` VALUES (1,'n','",
      '€'.repeat(1000),
      "','yes');\n"
    );
    expect((await failure(wide, { tables: { options: ['option_value'] }, prefix: 'wp_', limits: { maxRowBytes: 2048 } })).message).toMatch(
      /holds more than the reader takes in one row/
    );
  });

  it('closes its source however reading ends', async () => {
    const fail = async (options: Partial<DumpReadOptions>, gz = false) => {
      const state = { pulled: 0, closed: false, error: undefined as unknown };
      const source = gz ? gzipSource(state) : huge(state);
      state.error = await readDump(source, { tables: { options: ['option_name'] }, prefix: 'wp_', onRow: () => {}, ...options }).then(
        () => expect.unreachable('the read did not fail'),
        (e: unknown) => e
      );
      return state;
    };
    async function* gzipSource(state: { pulled: number; closed: boolean }) {
      // Values that hardly compress, so the compressed stream is many chunks long.
      let seed = 1;
      const noise = () =>
        Array.from({ length: 1000 }, () => String.fromCharCode(97 + ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 26))).join('');
      const rows = Array.from({ length: 2000 }, (_, k) => `(${k},'name${k}','${noise()}','yes')`).join(',');
      const gz = gzipSync(
        dump(
          'CREATE TABLE `wp_options` (`option_id` int, `option_name` text, `option_value` longtext, `autoload` text);\nINSERT INTO `wp_options` VALUES ',
          rows,
          ';\n'
        )
      );
      try {
        for (let at = 0; at < gz.length; at += 16 * 1024) {
          state.pulled++;
          yield gz.subarray(at, at + 16 * 1024);
        }
      } finally {
        state.closed = true;
      }
    }
    const thrown = (state: { closed: boolean; error: unknown }, error: unknown) => {
      expect(state.closed).toBe(true);
      if (typeof error === 'function') expect(state.error).toBeInstanceOf(error);
      else expect(state.error).toBe(error);
    };
    const stop = new Error('stop');
    const throwing = {
      onRow: () => {
        throw stop;
      }
    };
    // The callback throws.
    thrown(await fail(throwing), stop);
    // The dump is wrong for the columns asked of it.
    thrown(await fail({ tables: { options: ['option_value'] }, limits: { maxRowBytes: 10 } }), DumpError);
    // The read is stopped: no row after the one that stopped it, and no more of the dump read.
    for (const gz of [false, true]) {
      const controller = new AbortController();
      let rows = 0;
      const stopped = await fail(
        {
          signal: controller.signal,
          onRow: () => {
            rows++;
            controller.abort();
          }
        },
        gz
      );
      thrown(stopped, controller.signal.reason);
      expect(rows).toBe(1);
      expect(stopped.pulled).toBeLessThan(gz ? 30 : 1700);
    }
    // Stopped before it starts: nothing is read.
    const before = new AbortController();
    before.abort();
    const early = await fail({ signal: before.signal });
    expect(early.error).toBe(before.signal.reason);
    expect(early.pulled).toBe(0);
    // And the same through gzip.
    thrown(await fail(throwing, true), stop);
    // Stopped while gunzip asks for more and gives nothing back: no more of the dump is read.
    const empty = gzipSync(Buffer.alloc(0));
    const halted = new AbortController();
    let emptyPulls = 0;
    async function* stalls() {
      yield empty.subarray(0, 2);
      halted.abort();
      yield empty.subarray(2);
      for (let n = 0; n < 1000; n++) {
        emptyPulls++;
        yield new Uint8Array(0);
      }
    }
    const halt = await readDump(stalls(), {
      tables: { options: ['option_name'] },
      prefix: 'wp_',
      signal: halted.signal,
      onRow: () => {}
    }).catch((e: unknown) => e);
    expect(halt).toBe(halted.signal.reason);
    expect(emptyPulls).toBeLessThan(10);
    // A reason for stopping is never taken for damaged data, whatever its code.
    const reason = Object.assign(new Error('stopped'), { code: 'Z_DATA_ERROR' });
    const coded = new AbortController();
    async function* stopsInside() {
      yield empty.subarray(0, 2);
      coded.abort(reason);
      yield empty.subarray(2);
    }
    expect(
      await readDump(stopsInside(), { tables: { options: ['option_name'] }, prefix: 'wp_', signal: coded.signal, onRow: () => {} }).catch(
        (e: unknown) => e
      )
    ).toBe(reason);
    // A source that also fails to close never hides why reading it failed.
    const broke = new Error('broke');
    const unclosable: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(broke), return: () => Promise.reject(new Error('close')) })
    };
    expect(
      await readDump(unclosable, { tables: { options: ['option_name'] }, prefix: 'wp_', onRow: () => {} }).catch((e: unknown) => e)
    ).toBe(broke);
  });
});
