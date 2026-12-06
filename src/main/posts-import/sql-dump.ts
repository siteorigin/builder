/**
 * A streaming reader for MySQL database dumps (#3694): the `.sql` (or `.sql.gz`) file at the heart of a Duplicator or
 * All-in-One WP Migration backup, and what mysqldump and phpMyAdmin export. The dump is read as bytes, a chunk at a time,
 * and comes out as the rows of the tables asked for, each as column names and values. Every other table, and every
 * column not asked for, is scanned past without being kept, so the reader holds one chunk, one statement's opening and
 * one row at a time however large the dump is.
 *
 * A dump holds people's private details and a site's private settings, so nothing in it ever reaches an error message:
 * an error says where the dump went wrong (the line, the table and the row), never what the row said. Rows go to
 * `onRow` as they are read, so they stand only once the read finishes without an error: a dump found damaged further on
 * fails the whole read.
 */
import { Readable, pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';

export class DumpError extends Error {}

/**
 * The dump does not say which tables are the site's: no WordPress tables, only a prefix shaped like a network site's,
 * or more than one site. `candidates` are the prefixes it found (with their database, `db.wp_`, when it names one);
 * reading again with `prefix` given settles it.
 */
export class DumpPrefixError extends DumpError {
  constructor(
    message: string,
    readonly candidates: string[]
  ) {
    super(message);
  }
}

/** A value as the dump gives it: text (numbers as written, and hex literals as the text they hold), or null for SQL NULL. */
export type DumpValue = string | null;

export interface DumpRow {
  /** The table's name as asked for, without its prefix: `posts`. */
  table: string;
  /** The row's values by column name, as asked for, in an object with no prototype. A column the table lacks is absent. */
  values: Record<string, DumpValue>;
}

export interface DumpLimits {
  /** The most bytes of values one row may hold. */
  maxRowBytes: number;
  /** The longest opening a statement may have: a whole CREATE TABLE, SET or USE, or an INSERT up to its VALUES. */
  maxHeadBytes: number;
}

export const DUMP_LIMITS: DumpLimits = { maxRowBytes: 64 * 1024 * 1024, maxHeadBytes: 1024 * 1024 };

export interface DumpReadOptions {
  /**
   * The tables to read, named without the prefix (`posts`), each with the columns to keep (matched without regard to
   * case). Nothing else is decoded, so a value such as `user_pass` never exists outside the dump's bytes.
   */
  tables: Readonly<Record<string, readonly string[]>>;
  /** The table prefix (`wp_`). Left out, it is found from the dump's WordPress tables (WORDPRESS_TABLES). */
  prefix?: string;
  /** Called with each row of a table asked for, as it is read. */
  onRow: (row: DumpRow) => void;
  signal?: AbortSignal;
  limits?: Partial<DumpLimits>;
}

export interface DumpSummary {
  /** The prefix the rows were read with: the one given or the one found. Null only when no tables were asked for. */
  prefix: string | null;
  /** Every table the dump creates or fills, by its full name, in the order they first appear (at most MAX_TABLE_NAMES). */
  tables: string[];
  /** Rows read, by table asked for. */
  rows: Record<string, number>;
  /** Every stream read ended with the marker a finished dump ends with (mysqldump's "Dump completed", Duplicator's end marker). */
  completed: boolean;
  /** The most bytes of the dump the reader held at once besides the chunk in hand: what bounds its memory. */
  peakHeldBytes: number;
}

/**
 * WordPress's own tables and the columns that tell each one apart from a plugin's table with the same ending (All in One
 * SEO's `wp_aioseo_posts` ends in `posts`): a prefix is found only from a table that has them all.
 */
export const WORDPRESS_TABLES: Readonly<Record<string, readonly string[]>> = {
  commentmeta: ['meta_id', 'comment_id', 'meta_key', 'meta_value'],
  comments: ['comment_ID', 'comment_post_ID', 'comment_content'],
  links: ['link_id', 'link_url', 'link_name'],
  options: ['option_id', 'option_name', 'option_value'],
  postmeta: ['meta_id', 'post_id', 'meta_key', 'meta_value'],
  posts: ['ID', 'post_author', 'post_content', 'post_type'],
  termmeta: ['meta_id', 'term_id', 'meta_key', 'meta_value'],
  terms: ['term_id', 'name', 'slug', 'term_group'],
  term_relationships: ['object_id', 'term_taxonomy_id', 'term_order'],
  term_taxonomy: ['term_taxonomy_id', 'term_id', 'taxonomy', 'parent'],
  users: ['ID', 'user_login', 'user_pass'],
  usermeta: ['umeta_id', 'user_id', 'meta_key', 'meta_value']
};

/** All-in-One WP Migration writes every table of the site with this in place of its prefix. */
export const SERVMASK_PREFIX = 'SERVMASK_PREFIX_';

const MAX_TABLE_NAMES = 10_000;
/** A prefix such as `wp_2_`: a multisite network's second site, passed over while the main site's is found. */
const NUMBERED_PREFIX = /^.+_\d+_$/;

/**
 * Read one dump. A dump split over several files (Duplicator's CREATE TABLEs in one file and each table's rows in
 * another) is read with a DumpReader instead, one `read` per file in order.
 */
export async function readDump(source: AsyncIterable<Uint8Array>, options: DumpReadOptions): Promise<DumpSummary> {
  const reader = new DumpReader(options);
  await reader.read(source);
  return reader.finish();
}

const SQ = 0x27;
const DQ = 0x22;
const BQ = 0x60;
const BS = 0x5c;
const LP = 0x28;
const RP = 0x29;
const COMMA = 0x2c;
const HASH = 0x23;
const DASH = 0x2d;
const SLASH = 0x2f;
const STAR = 0x2a;
const NL = 0x0a;
const BANG = 0x21;

const isSpace = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);
/** A byte of an unquoted word: letters, digits, `_`, `$`, and every byte of a non-ASCII character. */
const isWord = (b: number) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f || b === 0x24 || b >= 0x80;
/** A byte of an unquoted value: a number (`-1.5e+3`), NULL, a `0x…` or `0b…` literal, or a `_charset` introducer. */
const isValueByte = (b: number) => isWord(b) || b === 0x2e || b === 0x2b || b === DASH;

/** What a backslash and the byte after it stand for in a MySQL string. `\%` and `\_` keep their backslash; any other byte stands for itself. */
const ESCAPES = new Map<number, number>([
  [0x30, 0x00], // \0
  [0x62, 0x08], // \b
  [0x6e, 0x0a], // \n
  [0x72, 0x0d], // \r
  [0x74, 0x09], // \t
  [0x5a, 0x1a] // \Z
]);

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
/** MySQL's names for the character sets that are UTF-8 as far as a dump's bytes go. */
const UTF8_CHARSETS = new Set(['utf8', 'utf8mb3', 'utf8mb4', 'ascii', 'binary', 'default']);
/**
 * MySQL's one-byte character sets and their decoders (MySQL's latin1 is Windows-1252). A character set of several bytes
 * other than UTF-8 is not read: in some of them (sjis, big5, gbk) a backslash byte can be half a character.
 */
const SINGLE_BYTE_CHARSETS: Readonly<Record<string, string>> = {
  latin1: 'windows-1252',
  latin2: 'iso-8859-2',
  latin5: 'windows-1254',
  latin7: 'iso-8859-13',
  cp1250: 'windows-1250',
  cp1251: 'windows-1251',
  cp1256: 'windows-1256',
  cp1257: 'windows-1257',
  greek: 'iso-8859-7',
  hebrew: 'iso-8859-8',
  koi8r: 'koi8-r',
  koi8u: 'koi8-u'
};

/** Where the reader is in the dump. */
const enum Mode {
  /** Between statements. */
  Top,
  /** A statement's opening, kept to learn what it is. */
  Head,
  /** The rest of a statement that is not read, scanned to its end. */
  Skip,
  /** An INSERT's rows, of a table asked for. */
  Rows,
  /** A `DELIMITER` command's line. */
  Delimiter
}

/** Where the reader is in an INSERT's rows. */
const enum R {
  BeforeRow,
  AfterRow,
  BeforeValue,
  AfterValue,
  Quoted,
  Unquoted
}

const enum Kind {
  Unknown,
  Insert,
  Create,
  /** SET or USE: kept whole, for the session's settings. */
  Setting,
  /** ALTER, DROP or RENAME: kept whole, since they can change a table's columns. */
  Schema,
  Other
}

const enum Literal {
  Text,
  Hex,
  Bits
}

interface Asked {
  /** The table's name as asked for. */
  name: string;
  /** Lower-cased column name -> the name it was asked for by. */
  columns: Map<string, string>;
}

/** The tables read: their prefix, and their database once a row or a WordPress table shows it (null: none named). */
interface Site {
  prefix: string;
  schema: string | null;
  schemaKnown: boolean;
}

/** A statement opening's words, quoted names, strings and punctuation. */
type Token = { t: 'word'; v: string } | { t: 'name'; v: string } | { t: 'text'; v: string } | { t: 'punct'; v: string };

interface TableRef {
  schema: string | null;
  name: string;
}

/**
 * Reads one dump, or one dump split over several files: `read` each in order, as one MySQL session would run them, then
 * `finish`. The prefix, the columns each CREATE TABLE named, and the session's settings carry from one file to the next.
 */
export class DumpReader {
  private readonly limits: DumpLimits;
  private readonly onRow: (row: DumpRow) => void;
  private readonly signal?: AbortSignal;
  /** Lower-cased table name as asked for -> what was asked of it. */
  private readonly asked: ReadonlyMap<string, Asked>;
  private site: Site | null = null;
  private readonly givenPrefix: boolean;
  /** Lower-cased full table name -> what was asked of it, once the prefix is known. */
  private wanted = new Map<string, Asked>();
  /** Columns from each CREATE TABLE (or INSERT column list) that may matter, by table identity. */
  private readonly columnsOf = new Map<string, string[]>();
  /** Prefixes shaped like a network site's, seen while finding the main one. */
  private readonly numbered = new Set<string>();
  /** INSERTs passed over before the prefix was found, by table identity: rows that may have been wanted. */
  private readonly passed = new Set<string>();
  /** Tables whose kept columns an ALTER, DROP or RENAME made stale, by identity. */
  private readonly changed = new Set<string>();
  /** Tables already looked at for the prefix, with their columns known, by identity. */
  private readonly noticed = new Set<string>();
  private readonly tableNames: string[] = [];
  private readonly seenTables = new Set<string>();
  private readonly rows: Record<string, number> = {};
  private allCompleted = true;
  private reads = 0;
  private peakHeld = 0;

  // The session: what SET, USE and DELIMITER change.
  private delimiter: Uint8Array = Uint8Array.of(0x3b);
  /** False under the NO_BACKSLASH_ESCAPES SQL mode, where a backslash in a string is itself. */
  private backslash = true;
  /** The decoder for the one-byte character set the dump says (SET NAMES) its text is in, or null for UTF-8. */
  private charset: InstanceType<typeof TextDecoder> | null = null;
  private schema: string | null = null;

  // The stream being read.
  private mode = Mode.Top;
  /** 0 none, 1 a line comment, 2 a block comment. */
  private comment = 0;
  /** The text of a comment between statements, kept short: an end marker, or a version comment's SET. */
  private commentText = '';
  private completed = false;
  private atStart = true;
  /** Bytes a decision needs more of, put in front of the next chunk: never more than a few. */
  private carry: Uint8Array = new Uint8Array(0);
  private line = 1;
  /** How far into the chunk in hand the line count has reached. */
  private lineAt = 0;
  /** Where the next backslash is in the chunk in hand, from `bsFrom` on (-1: none). */
  private bsBuf: Uint8Array | null = null;
  private bsFrom = 0;
  private bsAt = -1;

  // The statement being read.
  private head = Buffer.allocUnsafe(4096);
  private headLen = 0;
  private kind = Kind.Unknown;
  private quote = 0;
  private depth = 0;
  private stmtLine = 1;
  private stmtTable = '';
  private rowNo = 0;

  // The rows of an INSERT of a table asked for.
  private r = R.BeforeRow;
  private target: Asked | null = null;
  /** For each value of a row, by position: the name it is kept under, or null when it is scanned past. */
  private keys: (string | null)[] = [];
  private valueNo = 0;
  private values: Record<string, DumpValue> = Object.create(null);
  private rowBytes = 0;
  private literal = Literal.Text;
  private introduced = false;
  private out = Buffer.allocUnsafe(4096);
  private outLen = 0;
  private keep = false;

  constructor(options: DumpReadOptions) {
    this.limits = { ...DUMP_LIMITS, ...options.limits };
    this.onRow = options.onRow;
    this.signal = options.signal;
    const asked = new Map<string, Asked>();
    for (const [name, cols] of Object.entries(options.tables)) {
      asked.set(name.toLowerCase(), { name, columns: new Map(cols.map((c) => [c.toLowerCase(), c])) });
      this.rows[name] = 0;
    }
    this.asked = asked;
    this.givenPrefix = options.prefix !== undefined;
    if (options.prefix !== undefined) this.settle(undefined, options.prefix);
  }

  /** Read one stream of the dump, gzipped or not, to its end. */
  async read(source: AsyncIterable<Uint8Array>): Promise<void> {
    this.startStream();
    for await (const chunk of decompressed(source)) {
      this.signal?.throwIfAborted();
      this.feed(chunk, false);
    }
    this.signal?.throwIfAborted();
    this.feed(new Uint8Array(0), true);
    this.endStream();
  }

  /** After the last `read`: what was read, or a DumpPrefixError when the dump never showed which tables to read. */
  finish(): DumpSummary {
    if (!this.site && this.asked.size) {
      const numbered = [...this.numbered];
      if (numbered.length) {
        throw new DumpPrefixError(`its WordPress tables have a prefix shaped like a network site's (${numbered.map((p) => quoteName(p)).join(', ')}), so which to read must be given.`, numbered);
      }
      throw new DumpPrefixError('it holds no WordPress tables.', []);
    }
    return {
      prefix: this.site?.prefix ?? null,
      tables: [...this.tableNames],
      rows: { ...this.rows },
      completed: this.reads > 0 && this.allCompleted,
      peakHeldBytes: this.peakHeld
    };
  }

  private startStream() {
    this.mode = Mode.Top;
    this.comment = 0;
    this.commentText = '';
    this.completed = false;
    this.atStart = true;
    this.carry = new Uint8Array(0);
    this.line = 1;
    this.headLen = 0;
    this.outLen = 0;
    this.bsBuf = null;
  }

  private endStream() {
    if (this.comment === 2) this.fail('it ends inside a comment that is never closed');
    // The last line of a stream can be a DELIMITER command without its line break.
    if (this.mode === Mode.Delimiter) this.endDelimiter();
    if (this.mode !== Mode.Top) {
      if (this.mode === Mode.Head && this.kind === Kind.Insert && !this.stmtTable) this.stmtTable = this.insertHead()?.table.name ?? '';
      this.fail(`it ends before ${this.statementName()} is finished`);
    }
    this.reads++;
    if (!this.completed) this.allCompleted = false;
  }

  // -------------------------------------------------------------------------
  // Positions and errors
  // -------------------------------------------------------------------------

  /** The line at `at` in the chunk in hand. Positions asked for only move forward within a chunk. */
  private lineOf(buf: Uint8Array, at: number): number {
    let from = this.lineAt;
    while (from < at) {
      const nl = buf.indexOf(NL, from);
      if (nl < 0 || nl >= at) break;
      this.line++;
      from = nl + 1;
    }
    if (at > this.lineAt) this.lineAt = at;
    return this.line;
  }

  private statementName(): string {
    if (this.kind === Kind.Insert && this.stmtTable) {
      const into = `the INSERT into ${quoteName(this.stmtTable)} on line ${this.stmtLine}`;
      return this.mode === Mode.Rows && this.rowNo > 0 ? `row ${this.rowNo} of ${into}` : into;
    }
    if (this.kind === Kind.Create && this.stmtTable) return `the CREATE TABLE ${quoteName(this.stmtTable)} on line ${this.stmtLine}`;
    return `the statement on line ${this.stmtLine}`;
  }

  private fail(why: string, line?: number): never {
    throw new DumpError(line === undefined ? `${why}.` : `${why} (line ${line}).`);
  }

  private held() {
    const held = this.headLen + this.outLen + this.rowBytes + this.carry.length;
    if (held > this.peakHeld) this.peakHeld = held;
  }

  // -------------------------------------------------------------------------
  // The site's tables and prefix
  // -------------------------------------------------------------------------

  /** The site's prefix is known, and its database too unless `schema` is undefined (a prefix given: the first row shows it). */
  private settle(schema: string | null | undefined, prefix: string) {
    this.site = { prefix, schema: schema ?? null, schemaKnown: schema !== undefined };
    const wanted = new Map<string, Asked>();
    for (const [lower, a] of this.asked) wanted.set((prefix + lower).toLowerCase(), a);
    this.wanted = wanted;
    for (const lower of wanted.keys()) {
      if (this.passed.has(identity(schema ?? null, lower))) {
        throw new DumpPrefixError(`rows of ${quoteName(prefix + this.wanted.get(lower)!.name)} come before the dump shows its tables' prefix, so the prefix must be given.`, [prefix]);
      }
    }
    this.passed.clear();
  }

  private noteTable(name: string) {
    if (this.seenTables.has(name)) return;
    this.seenTables.add(name);
    if (this.tableNames.length < MAX_TABLE_NAMES) this.tableNames.push(name);
  }

  /** The schema a table name is in: the one it names, or the one USE chose. */
  private schemaOf(ref: TableRef): string | null {
    return ref.schema ?? this.schema;
  }

  /** What was asked of a table, when it is one of the site's tables asked for. */
  private wantedFor(ref: TableRef): Asked | null {
    if (!this.site) return null;
    const asked = this.wanted.get(ref.name.toLowerCase());
    if (!asked) return null;
    const schema = this.schemaOf(ref);
    if (!this.site.schemaKnown) {
      this.site.schema = schema;
      this.site.schemaKnown = true;
    } else if (!sameSchema(this.site.schema, schema)) {
      const both = [siteName(this.site.schema, this.site.prefix), siteName(schema, this.site.prefix)];
      throw new DumpPrefixError(`it holds the WordPress tables of more than one database (${both.map(quoteName).join(' and ')}), so which to read must be given.`, both);
    }
    return asked;
  }

  /**
   * Whether a table's columns are worth keeping: it is asked for, or (with no prefix yet) its name ends in one asked for
   * or in a WordPress table's, so it may be asked for or tell the prefix.
   */
  private mayMatter(name: string): boolean {
    const lower = name.toLowerCase();
    if (this.site) return this.wanted.has(lower);
    for (const t of this.asked.keys()) if (lower.endsWith(t)) return true;
    for (const t of Object.keys(WORDPRESS_TABLES)) if (lower.endsWith(t.toLowerCase())) return true;
    return false;
  }

  /**
   * The prefix of a table that is one of WordPress's own: named `<prefix><WordPress table>` with that table's columns.
   * All-in-One WP Migration's `SERVMASK_PREFIX_` needs no columns.
   */
  private wordpressPrefix(name: string, columns: readonly string[] | undefined): string | null {
    if (name.startsWith(SERVMASK_PREFIX)) {
      const rest = name.slice(SERVMASK_PREFIX.length).toLowerCase();
      return /^\d+_/.test(rest) ? name.slice(0, SERVMASK_PREFIX.length + rest.indexOf('_') + 1) : SERVMASK_PREFIX;
    }
    if (!columns) return null;
    const lower = name.toLowerCase();
    let best = '';
    for (const t of Object.keys(WORDPRESS_TABLES)) if (lower.endsWith(t) && t.length > best.length && lower.length > t.length) best = t;
    if (!best) return null;
    const have = new Set(columns.map((c) => c.toLowerCase()));
    if (!WORDPRESS_TABLES[best].every((c) => have.has(c.toLowerCase()))) return null;
    return name.slice(0, name.length - best.length);
  }

  /**
   * With no prefix given, find it from a table before any of its rows go past: the first WordPress table's prefix. One
   * shaped like a network site's (`wp_2_`) is passed over, so the main site's is found; a second site's (another prefix,
   * or the same in another database) means the dump must be told which to read.
   */
  private notice(ref: TableRef, columns: readonly string[] | undefined) {
    if (this.givenPrefix) return;
    // All-in-One WP Migration writes one INSERT per row: each table is looked at once.
    const id = identity(this.schemaOf(ref), ref.name);
    if (this.noticed.has(id)) return;
    if (columns || ref.name.startsWith(SERVMASK_PREFIX)) this.noticed.add(id);
    const prefix = this.wordpressPrefix(ref.name, columns);
    if (prefix === null) return;
    if (NUMBERED_PREFIX.test(prefix)) {
      if (!this.site && this.numbered.size < 100) this.numbered.add(prefix);
      return;
    }
    const schema = this.schemaOf(ref);
    if (!this.site) return this.settle(schema, prefix);
    if (this.site.prefix.toLowerCase() === prefix.toLowerCase() && sameSchema(this.site.schema, schema)) return;
    const both = [siteName(this.site.schema, this.site.prefix), siteName(schema, prefix)];
    throw new DumpPrefixError(`it holds more than one WordPress site (${both.map(quoteName).join(' and ')}), so which to read must be given.`, both);
  }

  // -------------------------------------------------------------------------
  // The session's settings
  // -------------------------------------------------------------------------

  /** A SET statement, or one in a version comment: the character set (NAMES) and the SQL mode's NO_BACKSLASH_ESCAPES. */
  private applySet(text: string) {
    const names = /\bNAMES\s+['"`]?([A-Za-z0-9_]+)/i.exec(text);
    if (names) {
      const charset = names[1].toLowerCase();
      if (UTF8_CHARSETS.has(charset)) this.charset = null;
      else if (Object.hasOwn(SINGLE_BYTE_CHARSETS, charset)) this.charset = new TextDecoder(SINGLE_BYTE_CHARSETS[charset]);
      else this.fail(`it is written in the ${quoteName(charset.slice(0, 32))} character set, which the reader does not read`, this.stmtLine);
    }
    for (const m of text.matchAll(/(?<![\w$@])(?:@@(?:session\.|global\.)?)?sql_mode\s*:?=\s*(?:'([^']*)'|"([^"]*)"|(\S+))/gi)) {
      const mode = m[1] ?? m[2];
      // A variable (`@OLD_SQL_MODE`, restoring what was there before the dump): what MySQL starts with.
      this.backslash = mode === undefined || !/\bNO_BACKSLASH_ESCAPES\b/i.test(mode);
    }
  }

  private applyUse(toks: Token[]) {
    const name = nameOf(toks[1]);
    if (name !== null) this.schema = name;
  }

  // -------------------------------------------------------------------------
  // The byte machine
  // -------------------------------------------------------------------------

  private feed(chunk: Uint8Array, final: boolean) {
    let buf = chunk;
    if (this.carry.length) {
      buf = new Uint8Array(this.carry.length + chunk.length);
      buf.set(this.carry);
      buf.set(chunk, this.carry.length);
      this.carry = new Uint8Array(0);
    }
    this.lineAt = 0;
    this.bsBuf = null;
    const len = buf.length;
    let i = 0;
    if (this.atStart) {
      if (len < 3 && !final) return void (this.carry = new Uint8Array(buf));
      if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) i = 3;
      this.atStart = false;
    }
    const stop = this.run(buf, i, len, final);
    this.lineOf(buf, stop);
    // A copy, not a view: the source may reuse its chunk.
    if (stop < len) this.carry = new Uint8Array(buf.subarray(stop));
    this.held();
  }

  /** Read `buf` from `i` as far as it can be read, and return where it stopped: the rest needs more bytes to tell. */
  private run(buf: Uint8Array, i: number, len: number, final: boolean): number {
    while (i < len) {
      if (this.comment) {
        const end = this.skipComment(buf, i, len, final);
        if (end < 0) return i;
        i = end;
        continue;
      }
      let end: number;
      switch (this.mode) {
        case Mode.Top:
          end = this.runTop(buf, i, len, final);
          break;
        case Mode.Delimiter:
          end = this.runDelimiter(buf, i, len, final);
          break;
        case Mode.Head:
          end = this.runHead(buf, i, len, final);
          break;
        case Mode.Skip:
          end = this.runSkip(buf, i, len, final);
          break;
        case Mode.Rows:
          end = this.runRows(buf, i, len, final);
          break;
      }
      if (end < 0) return i;
      i = end;
    }
    return i;
  }

  private runTop(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const b = buf[i];
    if (isSpace(b)) return i + 1;
    const c = this.commentAt(buf, i, len, final);
    if (c < 0) return -1;
    if (c > 0) {
      this.commentText = '';
      return this.openComment(i, c);
    }
    const d = this.delimiterAt(buf, i, len, final);
    if (d < 0) return -1;
    if (d > 0) return i + d;
    // The DELIMITER command, which MySQL's client reads before any SQL, to the end of its line.
    if (b === 0x44 || b === 0x64) {
      if (i + 10 > len && !final) return -1;
      if (/^delimiter[ \t]/i.test(latin(buf, i, Math.min(len, i + 10)))) {
        this.stmtLine = this.lineOf(buf, i);
        this.mode = Mode.Delimiter;
        this.headLen = 0;
        return i + 10;
      }
    }
    this.startStatement(buf, i);
    return i;
  }

  private runDelimiter(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const nl = buf.indexOf(NL, i);
    const end = nl < 0 ? len : nl;
    this.append(buf, i, end);
    if (this.headLen > 1024) this.fail('a DELIMITER command is too long', this.stmtLine);
    if (nl < 0 && !final) return len;
    this.endDelimiter();
    return nl < 0 ? len : nl + 1;
  }

  private endDelimiter() {
    const word = this.head.toString('utf8', 0, this.headLen).trim().split(/\s+/)[0] ?? '';
    if (!word) this.fail('a DELIMITER command names no delimiter', this.stmtLine);
    this.delimiter = Buffer.from(word, 'utf8');
    this.headLen = 0;
    this.mode = Mode.Top;
  }

  /** At `i`: 0 for no comment; 1 for `#`, 2 for `-- `, 3 for `/*`; -1 when more bytes are needed to tell. */
  private commentAt(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const b = buf[i];
    if (b === HASH) return 1;
    if (b === DASH) {
      if (i + 1 >= len) return final ? 0 : -1;
      if (buf[i + 1] !== DASH) return 0;
      // `--` opens a comment only before a space or a control character (or the end): `--1` is not one.
      if (i + 2 >= len) return final ? 2 : -1;
      return buf[i + 2] <= 0x20 ? 2 : 0;
    }
    if (b === SLASH) {
      if (i + 1 >= len) return final ? 0 : -1;
      return buf[i + 1] === STAR ? 3 : 0;
    }
    return 0;
  }

  /** Enter the comment `commentAt` found; returns the index after its opening. */
  private openComment(i: number, c: number): number {
    if (c === 3) {
      this.comment = 2;
      return i + 2;
    }
    this.comment = 1;
    return i + c;
  }

  private noteComment(buf: Uint8Array, from: number, to: number) {
    if (this.mode === Mode.Top && this.commentText.length < 2048) this.commentText += latin(buf, from, Math.min(to, from + 2048 - this.commentText.length));
  }

  /** Skip through a comment; returns where it ended, or -1 when more bytes are needed to tell. */
  private skipComment(buf: Uint8Array, i: number, len: number, final: boolean): number {
    if (this.comment === 1) {
      const nl = buf.indexOf(NL, i);
      this.noteComment(buf, i, nl < 0 ? len : nl);
      if (nl < 0) return len;
      this.comment = 0;
      this.endComment(false);
      return nl + 1;
    }
    for (let j = i; ; ) {
      const star = buf.indexOf(STAR, j);
      if (star < 0) {
        this.noteComment(buf, i, len);
        return len;
      }
      if (star + 1 >= len) {
        if (final) {
          this.noteComment(buf, i, len);
          return len;
        }
        // Keep the `*`: the next chunk may open with `/`.
        this.noteComment(buf, i, star);
        return star === i ? -1 : star;
      }
      if (buf[star + 1] === SLASH) {
        this.noteComment(buf, i, star);
        this.comment = 0;
        this.endComment(true);
        return star + 2;
      }
      j = star + 1;
    }
  }

  /**
   * A comment between statements has ended: a version comment's SET (`/*!40101 SET NAMES utf8mb4 *\/`) is run, as MySQL
   * runs it; the marker a finished dump ends with is noted (a statement after it means the dump went on).
   */
  private endComment(block: boolean) {
    if (this.mode !== Mode.Top) return;
    const text = this.commentText;
    this.commentText = '';
    if (block && text.charCodeAt(0) === BANG) {
      const body = text.replace(/^!\d*/, '');
      if (/^\s*SET\b/i.test(body)) this.applySet(body);
      return;
    }
    if (/^\s*Dump completed\b/.test(text) || /^\s*DUPLICATOR_MYSQLDUMP_EOF\s*$/.test(text)) this.completed = true;
  }

  /** The delimiter's length when it is at `i`, 0 when it is not, -1 when more bytes are needed to tell. */
  private delimiterAt(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const d = this.delimiter;
    if (buf[i] !== d[0]) return 0;
    for (let k = 1; k < d.length; k++) {
      if (i + k >= len) return final ? 0 : -1;
      if (buf[i + k] !== d[k]) return 0;
    }
    return d.length;
  }

  private startStatement(buf: Uint8Array, i: number) {
    this.stmtLine = this.lineOf(buf, i);
    this.completed = false;
    this.mode = Mode.Head;
    this.kind = Kind.Unknown;
    this.headLen = 0;
    this.quote = 0;
    this.depth = 0;
    this.stmtTable = '';
    this.rowNo = 0;
  }

  private endStatement() {
    this.mode = Mode.Top;
    this.headLen = 0;
    if (this.head.length > 1 << 20) this.head = Buffer.allocUnsafe(4096);
    this.kind = Kind.Unknown;
    this.quote = 0;
    this.depth = 0;
    this.target = null;
  }

  private append(buf: Uint8Array, from: number, to: number) {
    const n = to - from;
    if (n <= 0) return;
    if (this.headLen + n > this.head.length) {
      const grown = Buffer.allocUnsafe(Math.max(this.head.length * 2, this.headLen + n));
      this.head.copy(grown, 0, 0, this.headLen);
      this.head = grown;
    }
    this.head.set(buf.subarray(from, to), this.headLen);
    this.headLen += n;
  }

  /** The next backslash at or after `j` in the chunk in hand, remembered so a run of short strings never rescans the chunk. */
  private nextBackslash(buf: Uint8Array, j: number): number {
    if (this.bsBuf === buf && j >= this.bsFrom && (this.bsAt < 0 || this.bsAt >= j)) return this.bsAt;
    this.bsBuf = buf;
    this.bsFrom = j;
    this.bsAt = buf.indexOf(BS, j);
    return this.bsAt;
  }

  /**
   * Scan a quoted run (string or quoted name) that opened before `i`: returns how far it got, with `quote` cleared when
   * that includes the closing quote. It stops short of a backslash that ends the chunk, for the byte it escapes.
   */
  private scanQuote(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const q = this.quote;
    let j = i;
    for (;;) {
      const qa = buf.indexOf(q, j);
      const bs = q === BQ || !this.backslash ? -1 : this.nextBackslash(buf, j);
      if (bs >= 0 && (qa < 0 || bs < qa)) {
        if (bs + 1 >= len) return final ? len : bs;
        j = bs + 2;
        continue;
      }
      if (qa < 0) return len;
      // A doubled quote is a quote inside: read as one closing and another opening, it comes to the same thing here.
      this.quote = 0;
      return qa + 1;
    }
  }

  // -------------------------------------------------------------------------
  // A statement's opening
  // -------------------------------------------------------------------------

  /**
   * Keep a statement's opening until it shows what the statement is: an INSERT up to its VALUES, a CREATE TABLE, SET or
   * USE whole. Anything else is skipped from its first word. Returns where it stopped, or -1 for more bytes.
   */
  private runHead(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const start = i;
    while (i < len) {
      if (this.quote) {
        const end = this.scanQuote(buf, i, len, final);
        this.append(buf, i, end);
        i = end;
        if (this.quote) return i < len ? (i === start ? -1 : i) : i;
        continue;
      }
      const b = buf[i];
      if (this.kind === Kind.Unknown && !isWord(b)) {
        this.classify();
        if (this.mode !== Mode.Head) return i;
      }
      if (b === HASH || b === DASH || b === SLASH) {
        const c = this.commentAt(buf, i, len, final);
        if (c < 0) return i === start ? -1 : i;
        if (c > 0) {
          this.append(SPACE, 0, 1);
          return this.openComment(i, c);
        }
      }
      if (b === this.delimiter[0]) {
        const d = this.delimiterAt(buf, i, len, final);
        if (d < 0) return i === start ? -1 : i;
        if (d > 0) {
          if (this.kind === Kind.Unknown) this.classify();
          this.endHead(buf, i);
          this.endStatement();
          return i + d;
        }
      }
      if (b === SQ || b === DQ || b === BQ) this.quote = b;
      else if (b === LP) {
        if (this.kind === Kind.Insert && this.depth === 0 && /\bVALUES?(?:\s+ROW)?\s*$/i.test(this.headTail())) {
          this.startRows(buf, i);
          return i + 1;
        }
        this.depth++;
      } else if (b === RP && this.depth > 0) this.depth--;
      this.append(buf, i, i + 1);
      i++;
      if (this.headLen > this.limits.maxHeadBytes) {
        this.headTooLong();
        return i;
      }
    }
    return i;
  }

  private headTail(): string {
    return latin(this.head, Math.max(0, this.headLen - 32), this.headLen);
  }

  /** The statement's first word says what it is; anything not read is skipped from here. */
  private classify() {
    const word = latin(this.head, 0, this.headLen).toUpperCase();
    if (word === 'INSERT' || word === 'REPLACE') this.kind = Kind.Insert;
    else if (word === 'CREATE') this.kind = Kind.Create;
    else if (word === 'SET' || word === 'USE') this.kind = Kind.Setting;
    else if (word === 'ALTER' || word === 'DROP' || word === 'RENAME') this.kind = Kind.Schema;
    else this.skipRest(Kind.Other);
  }

  private skipRest(kind: Kind) {
    this.kind = kind;
    this.mode = Mode.Skip;
    this.headLen = 0;
  }

  /** An opening past the limit: an INSERT of a table asked for that the reader cannot read fails; anything else is skipped. */
  private headTooLong() {
    if (this.kind === Kind.Insert) {
      const ref = this.insertHead()?.table;
      if (ref) {
        this.stmtTable = ref.name;
        if (this.wantedFor(ref)) this.fail(`${this.statementName()} is not written in a way the reader can read`, this.stmtLine);
      }
    } else if (this.kind === Kind.Create && /^\s*CREATE\s+(?:TEMPORARY\s+)?TABLE\b/i.test(latin(this.head, 0, Math.min(this.headLen, 64)))) {
      this.fail(`${this.statementName()} is longer than a table's definition can be`, this.stmtLine);
    } else if (this.kind === Kind.Setting) {
      this.fail(`${this.statementName()} is longer than a setting can be`, this.stmtLine);
    } else if (this.kind === Kind.Schema) this.applySchema(this.headTokens());
    this.skipRest(this.kind);
  }

  /** A whole statement's opening, at its delimiter: a CREATE TABLE's columns, a setting, or an INSERT with no VALUES. */
  private endHead(buf: Uint8Array, at: number) {
    this.held();
    if (this.kind === Kind.Setting) {
      const text = this.head.toString('utf8', 0, this.headLen);
      if (/^\s*USE\b/i.test(text)) this.applyUse(tokenize(text, this.backslash));
      else this.applySet(text);
    } else if (this.kind === Kind.Schema) this.applySchema(this.headTokens());
    else if (this.kind === Kind.Create) {
      const created = parseCreateTable(this.headTokens());
      if (!created) return;
      this.stmtTable = created.table.name;
      this.noteTable(created.table.name);
      const id = identity(this.schemaOf(created.table), created.table.name);
      const like = created.like ? this.columnsOf.get(identity(this.schemaOf(created.like), created.like.name)) : undefined;
      const columns = created.columns ?? like;
      this.columnsOf.delete(id);
      this.changed.delete(id);
      this.noticed.delete(id);
      if (!columns) return;
      this.notice(created.table, columns);
      if (this.mayMatter(created.table.name)) this.columnsOf.set(id, columns);
    } else if (this.kind === Kind.Insert) {
      // INSERT … SELECT or INSERT … SET: no dump writes rows that way, but rows of a table asked for are never passed over quietly.
      const ref = this.insertHead()?.table;
      if (!ref) this.fail(`${this.statementName()} could not be read`, this.lineOf(buf, at));
      this.stmtTable = ref.name;
      this.noteTable(ref.name);
      if (this.wantedFor(ref)) this.fail(`${this.statementName()} is not written in a way the reader can read`, this.stmtLine);
    }
  }

  private headTokens(): Token[] {
    return tokenize(this.head.toString('utf8', 0, this.headLen), this.backslash);
  }

  private insertHead() {
    return parseInsertHead(this.headTokens());
  }

  /**
   * ALTER TABLE, DROP TABLE and RENAME TABLE can change which column a position in a row is (`MODIFY … AFTER`), so the
   * columns kept for each table they name are forgotten: rows after them need a CREATE TABLE or a column list again.
   * Turning keys off and on (mysqldump's `DISABLE KEYS`) changes nothing.
   */
  private applySchema(toks: Token[]) {
    const verb = toks[0]?.t === 'word' ? toks[0].v.toUpperCase() : '';
    let k = 1;
    if (verb === 'ALTER') {
      while (isWordToken(toks[k], 'ONLINE', 'IGNORE')) k++;
      if (!isWordToken(toks[k], 'TABLE')) return;
      const t = tableName(toks, k + 1);
      if (!t) return;
      if (toks.length === t.next + 2 && isWordToken(toks[t.next], 'DISABLE', 'ENABLE') && isWordToken(toks[t.next + 1], 'KEYS')) return;
      return this.forget(t.ref);
    }
    if (verb === 'DROP' && isWordToken(toks[k], 'TEMPORARY')) k++;
    if ((verb !== 'DROP' && verb !== 'RENAME') || !isWordToken(toks[k], 'TABLE', 'TABLES')) return;
    k++;
    if (verb === 'DROP' && isWordToken(toks[k], 'IF') && isWordToken(toks[k + 1], 'EXISTS')) k += 2;
    while (k < toks.length) {
      const t = tableName(toks, k);
      if (!t) return;
      this.forget(t.ref);
      k = t.next;
      if (isWordToken(toks[k], 'TO')) k++;
      else if (isPunct(toks[k], ',')) k++;
      else return;
    }
  }

  private forget(ref: TableRef) {
    const id = identity(this.schemaOf(ref), ref.name);
    if (this.columnsOf.delete(id)) this.changed.add(id);
  }

  // -------------------------------------------------------------------------
  // Skipping a statement
  // -------------------------------------------------------------------------

  private runSkip(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const start = i;
    while (i < len) {
      if (this.quote) {
        i = this.scanQuote(buf, i, len, final);
        if (this.quote) return i < len ? (i === start ? -1 : i) : i;
        continue;
      }
      const b = buf[i];
      if (b === SQ || b === DQ || b === BQ) {
        this.quote = b;
        i++;
        continue;
      }
      if (b === HASH || b === DASH || b === SLASH) {
        const c = this.commentAt(buf, i, len, final);
        if (c < 0) return i === start ? -1 : i;
        if (c > 0) return this.openComment(i, c);
      }
      if (b === this.delimiter[0]) {
        const d = this.delimiterAt(buf, i, len, final);
        if (d < 0) return i === start ? -1 : i;
        if (d > 0) {
          this.endStatement();
          return i + d;
        }
      }
      i++;
    }
    return i;
  }

  // -------------------------------------------------------------------------
  // An INSERT's rows
  // -------------------------------------------------------------------------

  /** At the `(` after VALUES: learn the table and its columns, then read its rows, or skip them all. */
  private startRows(buf: Uint8Array, i: number) {
    const parsed = this.insertHead();
    if (!parsed) this.fail(`${this.statementName()} could not be read`, this.lineOf(buf, i));
    const { table: ref, columns: listed } = parsed;
    this.stmtTable = ref.name;
    this.noteTable(ref.name);
    const id = identity(this.schemaOf(ref), ref.name);
    // An INSERT's column list names its own rows only: the table's columns stay as its CREATE TABLE said.
    const known = listed ?? this.columnsOf.get(id);
    this.notice(ref, known);
    const target = this.wantedFor(ref);
    this.held();
    this.headLen = 0;
    if (!target) {
      // Rows that might be wanted once the prefix is found, but went past before it was.
      if (!this.site && this.passed.size < 4096 && [...this.asked.keys()].some((t) => ref.name.toLowerCase().endsWith(t))) this.passed.add(id);
      // Not asked for: skip its rows from the `(`, keeping nothing.
      this.mode = Mode.Skip;
      return;
    }
    if (!known) {
      const why = this.changed.has(id) ? 'an ALTER, DROP or RENAME before them changed the table' : 'no CREATE TABLE for it came before them';
      this.fail(`the rows of ${quoteName(ref.name)} come without their columns: ${why}`, this.lineOf(buf, i));
    }
    this.target = target;
    this.keys = known.map((col) => target.columns.get(col.toLowerCase()) ?? null);
    this.mode = Mode.Rows;
    this.startRow();
  }

  private startRow() {
    this.rowNo++;
    this.r = R.BeforeValue;
    this.valueNo = 0;
    this.values = Object.create(null);
    this.rowBytes = 0;
    this.introduced = false;
  }

  private runRows(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const start = i;
    const more = (at: number) => (at === start ? -1 : at);
    while (i < len) {
      if (this.r === R.Quoted) {
        const end = this.readQuoted(buf, i, len, final);
        if (end < 0) return more(i);
        i = end;
        continue;
      }
      if (this.r === R.Unquoted) {
        let j = i;
        while (j < len && isValueByte(buf[j])) j++;
        this.collect(buf, i, j);
        if (j >= len && !final) return len;
        const end = this.endUnquoted(buf, j, len, final);
        if (end < 0) return more(j);
        i = end;
        continue;
      }
      const b = buf[i];
      if (isSpace(b)) {
        i++;
        continue;
      }
      if (b === HASH || b === DASH || b === SLASH) {
        const c = this.commentAt(buf, i, len, final);
        if (c < 0) return more(i);
        if (c > 0) return this.openComment(i, c);
      }
      switch (this.r) {
        case R.BeforeRow:
          // MySQL 8 writes `VALUES ROW(…), ROW(…)`.
          if (b === 0x52 || b === 0x72) {
            if (i + 4 > len && !final) return more(i);
            if (/^row$/i.test(latin(buf, i, i + 3)) && !(i + 3 < len && isWord(buf[i + 3]))) {
              i += 3;
              continue;
            }
          }
          if (b !== LP) this.fail(`${this.statementName()} has something other than a row where one should start`, this.lineOf(buf, i));
          this.startRow();
          i++;
          continue;
        case R.AfterRow: {
          if (b === COMMA) {
            this.r = R.BeforeRow;
            i++;
            continue;
          }
          const d = this.delimiterAt(buf, i, len, final);
          if (d < 0) return more(i);
          if (d > 0) {
            this.endStatement();
            return i + d;
          }
          // `ON DUPLICATE KEY UPDATE …` or an alias after the rows: nothing more to read.
          if (isWord(b)) {
            this.mode = Mode.Skip;
            return i;
          }
          this.fail(`${this.statementName()} has something after a row that should not be there`, this.lineOf(buf, i));
        }
        // eslint-disable-next-line no-fallthrough -- fail never returns
        case R.BeforeValue:
          if (b === RP && this.valueNo === 0 && !this.introduced) {
            this.endRow(buf, i);
            i++;
            continue;
          }
          if (b === SQ || b === DQ) {
            this.startValue(Literal.Text);
            this.quote = b;
            this.r = R.Quoted;
            i++;
            continue;
          }
          if (!isValueByte(b)) this.fail(`${this.statementName()} has a value that is not one a dump writes`, this.lineOf(buf, i));
          this.startValue(Literal.Text);
          this.r = R.Unquoted;
          continue;
        case R.AfterValue:
          if (b === COMMA) {
            this.r = R.BeforeValue;
            i++;
            continue;
          }
          if (b === RP) {
            this.endRow(buf, i);
            i++;
            continue;
          }
          this.fail(`${this.statementName()} has something after a value that should not be there`, this.lineOf(buf, i));
      }
    }
    return i;
  }

  private startValue(literal: Literal) {
    this.literal = literal;
    this.outLen = 0;
    this.keep = this.valueNo < this.keys.length && this.keys[this.valueNo] !== null;
  }

  private grow(n: number) {
    if (this.outLen + n <= this.out.length) return;
    if (this.rowBytes + this.outLen + n > this.limits.maxRowBytes) this.fail(`${this.statementName()} holds more than the reader takes in one row`, this.stmtLine);
    const grown = Buffer.allocUnsafe(Math.max(this.out.length * 2, this.outLen + n));
    this.out.copy(grown, 0, 0, this.outLen);
    this.out = grown;
  }

  /** Keep `buf[from, to)` of the value being read, when it is kept. An unquoted value's few bytes are always kept, to tell what it is. */
  private collect(buf: Uint8Array, from: number, to: number) {
    if (!this.keep && this.r !== R.Unquoted) return;
    const n = to - from;
    if (n <= 0) return;
    if (this.r === R.Unquoted && this.outLen + n > 64 && !this.keep) {
      // A long unquoted value not kept (a 0x… blob): only its opening is needed to tell it is one.
      this.outLen = Math.min(this.outLen, 64);
      const room = 64 - this.outLen;
      if (room > 0) this.collect(buf, from, from + room);
      return;
    }
    this.grow(n);
    this.out.set(buf.subarray(from, to), this.outLen);
    this.outLen += n;
  }

  private collectByte(b: number) {
    if (!this.keep) return;
    this.grow(1);
    this.out[this.outLen++] = b;
  }

  /** Read a quoted value from `i` (inside the quotes); returns where it stopped, or -1 for more bytes. */
  private readQuoted(buf: Uint8Array, i: number, len: number, final: boolean): number {
    const q = this.quote;
    const start = i;
    let qa = -2;
    while (i < len) {
      if (qa !== -1 && qa < i) qa = buf.indexOf(q, i);
      const bs = this.backslash ? this.nextBackslash(buf, i) : -1;
      const at = bs >= 0 && (qa < 0 || bs < qa) ? bs : qa;
      if (at < 0) {
        this.collect(buf, i, len);
        return len;
      }
      this.collect(buf, i, at);
      // A backslash or quote that ends the chunk needs the next byte: everything before it is read.
      if (at + 1 >= len && !final) return at === start ? -1 : at;
      if (at === bs) {
        if (at + 1 >= len) return len;
        const e = buf[at + 1];
        if (e === 0x25 || e === 0x5f) this.collectByte(BS);
        this.collectByte(ESCAPES.get(e) ?? e);
        i = at + 2;
        continue;
      }
      // A doubled quote is one quote inside the value.
      if (at + 1 < len && buf[at + 1] === q) {
        this.collectByte(q);
        i = at + 2;
        continue;
      }
      this.quote = 0;
      this.endQuoted();
      return at + 1;
    }
    return i;
  }

  /**
   * After an unquoted value's bytes, at `j`: a `_charset` introducer, the X, B or N before a quoted literal, or a value
   * (NULL, TRUE, FALSE, a number, `0x…`, `0b…`). Returns where reading goes on, or -1 for more bytes.
   */
  private endUnquoted(buf: Uint8Array, j: number, len: number, final: boolean): number {
    const text = latin(this.out, 0, this.outLen);
    const next = j < len ? buf[j] : -1;
    if (next === SQ || next === DQ) {
      const t = text.toLowerCase();
      if (t === 'x' || t === 'b' || t === 'n' || /^_[a-z0-9]+$/.test(t)) {
        this.startValue(t === 'x' ? Literal.Hex : t === 'b' ? Literal.Bits : Literal.Text);
        this.introduced = false;
        this.quote = next;
        this.r = R.Quoted;
        return j + 1;
      }
    }
    if (/^_[a-z0-9]+$/i.test(text) && !this.introduced) {
      if (next < 0 && !final) return -1;
      this.introduced = true;
      this.outLen = 0;
      this.r = R.BeforeValue;
      return j;
    }
    this.introduced = false;
    const value = unquotedValue(text, this.keep);
    if (value === undefined) this.fail(`${this.statementName()} has a value that is not one a dump writes`, this.lineOf(buf, j));
    this.outLen = 0;
    this.store(value);
    return j;
  }

  /** A quoted value's closing quote: its text, as the literal it is. */
  private endQuoted() {
    if (!this.keep) {
      this.outLen = 0;
      this.store(null);
      return;
    }
    let value: string;
    if (this.literal === Literal.Hex) {
      const hex = latin(this.out, 0, this.outLen);
      if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) this.fail(`${this.statementName()} has a hex value that is not well formed`, this.stmtLine);
      value = Buffer.from(hex, 'hex').toString('utf8');
    } else if (this.literal === Literal.Bits) {
      const bits = latin(this.out, 0, this.outLen);
      if (!/^[01]*$/.test(bits)) this.fail(`${this.statementName()} has a bit value that is not well formed`, this.stmtLine);
      value = bitsText(bits);
    } else value = this.decode();
    this.rowBytes += value.length;
    this.held();
    this.rowBytes -= value.length;
    this.outLen = 0;
    this.store(value);
  }

  /**
   * A string's bytes as text: UTF-8, with any byte that is not replaced by U+FFFD. Under SET NAMES latin1 (or another
   * one-byte set) a value that is valid UTF-8 is still read as UTF-8: that is how WordPress's UTF-8 text in latin1
   * tables is dumped, and reading it as latin1 would garble every accented letter. Any other value is read in the set.
   */
  private decode(): string {
    if (!this.charset) return this.out.toString('utf8', 0, this.outLen);
    const bytes = this.out.subarray(0, this.outLen);
    try {
      return UTF8_STRICT.decode(bytes);
    } catch {
      return this.charset.decode(bytes);
    }
  }

  private store(value: DumpValue) {
    const key = this.keep ? this.keys[this.valueNo] : null;
    if (key !== null) {
      this.values[key] = value;
      if (value !== null) this.rowBytes += value.length;
      if (this.rowBytes > this.limits.maxRowBytes) this.fail(`${this.statementName()} holds more than the reader takes in one row`, this.stmtLine);
      this.held();
    }
    this.valueNo++;
    this.introduced = false;
    this.r = R.AfterValue;
  }

  private endRow(buf: Uint8Array, i: number) {
    if (this.valueNo !== this.keys.length) this.fail(`${this.statementName()} has ${this.valueNo} values for ${this.keys.length} columns`, this.lineOf(buf, i));
    const target = this.target!;
    this.rows[target.name]++;
    const values = this.values;
    this.values = Object.create(null);
    this.rowBytes = 0;
    this.r = R.AfterRow;
    if (this.out.length > 1 << 20) this.out = Buffer.allocUnsafe(4096);
    this.onRow({ table: target.name, values });
  }
}

const SPACE = Uint8Array.of(0x20);

const sameSchema = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
const siteName = (schema: string | null, prefix: string) => (schema === null ? prefix : `${schema}.${prefix}`);

const identity = (schema: string | null, name: string) => `${(schema ?? '').toLowerCase()}\u0000${name.toLowerCase()}`;

/** Text of bytes only ever compared as ASCII. */
function latin(buf: Uint8Array, from: number, to: number): string {
  return Buffer.from(buf.buffer, buf.byteOffset + from, Math.max(0, to - from)).toString('latin1');
}

/** A name for a message: a table's, a prefix or a character set, never a row's value; kept short and printable. */
function quoteName(name: string): string {
  return '`' + name.replace(/[\u0000-\u001f\u007f`]/g, '').slice(0, 64) + '`';
}

/**
 * An unquoted value's text: NULL, TRUE and FALSE, a number as written, or a `0x…`/`0b…` literal's text (`kept` false:
 * only whether it is one); undefined when it is none of them. A bare `0x` is the empty value older All-in-One WP
 * Migration exports wrote for an empty binary column.
 */
function unquotedValue(text: string, kept: boolean): DumpValue | undefined {
  const upper = text.toUpperCase();
  if (upper === 'NULL') return null;
  if (upper === 'TRUE') return '1';
  if (upper === 'FALSE') return '0';
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return text;
  if (/^0x[0-9a-f]*$/i.test(text) && text[1] === 'x') {
    if (!kept) return '';
    const hex = text.slice(2);
    return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex').toString('utf8');
  }
  if (/^0b[01]+$/.test(text)) return kept ? bitsText(text.slice(2)) : '';
  return undefined;
}

/** A bit literal's bytes as text, padded on the left to whole bytes as MySQL does. */
function bitsText(bits: string): string {
  if (!bits) return '';
  const padded = bits.padStart(Math.ceil(bits.length / 8) * 8, '0');
  const bytes = new Uint8Array(padded.length / 8);
  for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(padded.slice(k * 8, k * 8 + 8), 2);
  return Buffer.from(bytes).toString('utf8');
}

// ---------------------------------------------------------------------------
// Statement openings
// ---------------------------------------------------------------------------

/** The words, names, strings and punctuation of a statement's opening (its comments already left out). */
function tokenize(s: string, backslash: boolean): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '`') {
      let v = '';
      let j = i + 1;
      for (;;) {
        const end = s.indexOf('`', j);
        if (end < 0) {
          v += s.slice(j);
          j = s.length;
          break;
        }
        v += s.slice(j, end);
        if (s[end + 1] === '`') {
          v += '`';
          j = end + 2;
          continue;
        }
        j = end + 1;
        break;
      }
      out.push({ t: 'name', v });
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '\\' && backslash) j += 2;
        else if (s[j] === ch) {
          if (s[j + 1] === ch) j += 2;
          else break;
        } else j++;
      }
      out.push({ t: 'text', v: s.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    const word = /^[\w$\u0080-￿]+/.exec(s.slice(i, i + 256));
    if (word) {
      out.push({ t: 'word', v: word[0] });
      i += word[0].length;
      continue;
    }
    out.push({ t: 'punct', v: ch });
    i++;
  }
  return out;
}

const isWordToken = (t: Token | undefined, ...words: string[]) => t?.t === 'word' && words.includes(t.v.toUpperCase());
const isPunct = (t: Token | undefined, v: string) => t?.t === 'punct' && t.v === v;
const nameOf = (t: Token | undefined) => (t && (t.t === 'name' || t.t === 'word') ? t.v : null);

/** A table name at `at`, perhaps with its database (`db`.`wp_posts`): the name, and the index after it. */
function tableName(toks: Token[], at: number): { ref: TableRef; next: number } | null {
  const first = nameOf(toks[at]);
  if (first === null) return null;
  if (isPunct(toks[at + 1], '.')) {
    const second = nameOf(toks[at + 2]);
    if (second === null) return null;
    return { ref: { schema: first, name: second }, next: at + 3 };
  }
  return { ref: { schema: null, name: first }, next: at + 1 };
}

/** `INSERT [modifiers] [INTO] table [PARTITION (…)] [(columns)] VALUES`: the table, and its column list if it has one. */
function parseInsertHead(toks: Token[]): { table: TableRef; columns: string[] | null } | null {
  let k = 1;
  while (isWordToken(toks[k], 'LOW_PRIORITY', 'DELAYED', 'HIGH_PRIORITY', 'IGNORE')) k++;
  if (isWordToken(toks[k], 'INTO')) k++;
  const t = tableName(toks, k);
  if (!t) return null;
  k = t.next;
  if (isWordToken(toks[k], 'PARTITION') && isPunct(toks[k + 1], '(')) {
    k += 2;
    while (k < toks.length && !isPunct(toks[k], ')')) k++;
    k++;
  }
  if (!isPunct(toks[k], '(')) return { table: t.ref, columns: null };
  const columns: string[] = [];
  k++;
  for (;;) {
    const col = nameOf(toks[k]);
    if (col === null) return null;
    columns.push(col);
    k++;
    if (isPunct(toks[k], ',')) {
      k++;
      continue;
    }
    if (isPunct(toks[k], ')')) break;
    return null;
  }
  // A column list is followed by VALUES; a `(` that is not one (INSERT … (SELECT …)) is no column list.
  if (!isWordToken(toks[k + 1], 'VALUES', 'VALUE') && k + 1 < toks.length) return { table: t.ref, columns: null };
  return { table: t.ref, columns };
}

const NOT_COLUMNS = new Set(['PRIMARY', 'KEY', 'INDEX', 'UNIQUE', 'FULLTEXT', 'SPATIAL', 'CONSTRAINT', 'FOREIGN', 'CHECK', 'PERIOD']);

/** `CREATE [TEMPORARY] TABLE [IF NOT EXISTS] name (definitions) …` or `… LIKE other`: the table, and its columns in order. */
function parseCreateTable(toks: Token[]): { table: TableRef; columns: string[] | null; like: TableRef | null } | null {
  let k = 1;
  if (isWordToken(toks[k], 'TEMPORARY')) k++;
  if (!isWordToken(toks[k], 'TABLE')) return null;
  k++;
  if (isWordToken(toks[k], 'IF') && isWordToken(toks[k + 1], 'NOT') && isWordToken(toks[k + 2], 'EXISTS')) k += 3;
  const t = tableName(toks, k);
  if (!t) return null;
  k = t.next;
  if (isWordToken(toks[k], 'LIKE')) return { table: t.ref, columns: null, like: tableName(toks, k + 1)?.ref ?? null };
  if (!isPunct(toks[k], '(')) return { table: t.ref, columns: null, like: null };
  if (isWordToken(toks[k + 1], 'LIKE')) return { table: t.ref, columns: null, like: tableName(toks, k + 2)?.ref ?? null };
  const columns: string[] = [];
  let depth = 0;
  let first = true;
  for (k = k + 1; k < toks.length; k++) {
    const p = toks[k];
    if (isPunct(p, '(')) {
      depth++;
      first = false;
      continue;
    }
    if (isPunct(p, ')')) {
      if (depth === 0) break;
      depth--;
      continue;
    }
    if (depth === 0 && isPunct(p, ',')) {
      first = true;
      continue;
    }
    if (first && depth === 0) {
      first = false;
      if (p.t === 'name') columns.push(p.v);
      else if (p.t === 'word' && !NOT_COLUMNS.has(p.v.toUpperCase())) columns.push(p.v);
    }
  }
  return { table: t.ref, columns, like: null };
}

// ---------------------------------------------------------------------------
// Gzip
// ---------------------------------------------------------------------------

/**
 * The stream's bytes, gunzipped when it opens with gzip's magic number (a `.sql.gz`, whatever it is called). A damaged
 * or cut-off compressed stream fails as a DumpError. The source is closed however reading ends.
 */
async function* decompressed(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const it = source[Symbol.asyncIterator]();
  try {
    const first: Uint8Array[] = [];
    let n = 0;
    let done = false;
    while (n < 2) {
      const r = await it.next();
      if (r.done) {
        done = true;
        break;
      }
      first.push(r.value);
      n += r.value.length;
    }
    const peek = first.length === 1 ? first[0] : Buffer.concat(first);
    const rest = async function* () {
      if (peek.length) yield peek;
      if (done) return;
      for (;;) {
        const r = await it.next();
        if (r.done) return;
        yield r.value;
      }
    };
    if (!(peek.length >= 2 && peek[0] === 0x1f && peek[1] === 0x8b)) {
      yield* rest();
      return;
    }
    const gunzip = pipeline(Readable.from(rest(), { objectMode: false }), createGunzip(), () => {});
    let out = 0;
    try {
      for await (const chunk of gunzip as AsyncIterable<Buffer>) {
        out += chunk.length;
        yield chunk;
      }
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (typeof code === 'string' && code.startsWith('Z_')) throw new DumpError(`its compressed data is cut off or damaged, after ${out.toLocaleString('en-US')} bytes of the dump.`);
      throw e;
    } finally {
      gunzip.destroy();
    }
  } finally {
    await it.return?.();
  }
}
