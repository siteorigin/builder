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
/** A dump that ends partway: inside a statement or a comment, or (gzipped) partway through its compressed data (#4106). */
export class DumpCutShort extends DumpError {}

/** A site's tables in a dump: their prefix, and their database when the dump names one (USE, or `db`.`wp_posts`). */
export interface DumpSite {
  prefix: string;
  schema: string | null;
}

/**
 * The dump does not say which tables are the site's: no WordPress tables, only a prefix shaped like a network site's,
 * or more than one site. `candidates` are the sites it found; reading again with `prefix` (and `schema`, when they are
 * in different databases) given settles it.
 */
export class DumpPrefixError extends DumpError {
  constructor(
    message: string,
    readonly candidates: DumpSite[]
  ) {
    super(message);
  }
}

/**
 * A value as the dump gives it: text (numbers as written, hex literals as the text they hold, bit literals as the
 * number they hold), or null for SQL NULL.
 */
export type DumpValue = string | null;

export interface DumpRow {
  /** The table's name as asked for, without its prefix: `posts`. */
  table: string;
  /** The row's values by column name, as asked for, in an object with no prototype. A column the table lacks is absent. */
  values: Record<string, DumpValue>;
}

export interface DumpLimits {
  /** The most bytes of the dump the values kept from one row may take. */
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
  /**
   * Tables of `tables` that a read can do without (a plugin's, #6156): rows of one that come in a way the reader can't
   * read (without their columns, with more or fewer values than columns, with a version comment in their opening or
   * among them, or as INSERT … SET or … SELECT) are passed over rather than failing the read, and DumpSummary.unread names it. A row whose
   * end can't be told still fails it.
   */
  optional?: readonly string[];
  /**
   * The database an earlier read of the same dump found the site's tables in, for a read given the prefix but not the
   * database: an optional table elsewhere is passed over, and one met before the site's own tables never decides which
   * database they are in.
   */
  optionalSchema?: string | null;
  /** The table prefix (`wp_`). Left out, it is found from the dump's WordPress tables (WORDPRESS_TABLES). */
  prefix?: string;
  /**
   * Tables read under a whole name of their own rather than `prefix` and the name they are asked by, by that name: a
   * network's second site's tables are `wp_2_…`, but the users it shares with the network are `wp_users` (#3710).
   * Only with `prefix`. No two tables asked for may come to the same name.
   */
  named?: Readonly<Record<string, string>>;
  /**
   * The database to read, for a dump of several (USE, or tables named like `db`.`wp_posts`): every other is passed over.
   * Null reads only tables the dump names in no database.
   */
  schema?: string | null;
  /** Called with each row of a table asked for, as it is read. */
  onRow: (row: DumpRow) => void;
  signal?: AbortSignal;
  limits?: Partial<DumpLimits>;
}

export interface DumpSummary {
  /** The prefix the rows were read with: the one given or the one found. Null only when no tables were asked for. */
  prefix: string | null;
  /** The database the rows were read from, when the dump names one (USE, or `db`.`wp_posts`): null when it names none. */
  schema: string | null;
  /** Every table the dump creates or fills, by its full name, in the order they first appear (at most MAX_TABLE_NAMES). */
  tables: string[];
  /**
   * The tables of the dump that may be a WordPress network's (#4438), by their full names and their database (null: none
   * named), kept apart from `tables` so a
   * network of many sites still shows them all: its list of sites (`wp_blogs`) and each site's posts and options tables
   * past its main one's (`wp_2_posts`, `wp_2_options`), at most MAX_NETWORK_TABLE_NAMES of them (a few more lists of sites past that).
   */
  networkTables: Array<{ name: string; schema: string | null }>;
  /** Rows read, by table asked for. */
  rows: Record<string, number>;
  /** The optional tables (DumpReadOptions.optional), as asked for, some of whose rows were passed over unread. */
  unread: string[];
  /** Every stream read ended with the marker a finished dump ends with (mysqldump's "Dump completed", Duplicator's end marker). */
  completed: boolean;
  /**
   * The most the reader held of the dump at once besides the chunk in hand, in bytes (a value's text in characters):
   * the statement's opening, the value being read, the row's values kept so far and the bytes carried between chunks.
   * What bounds its memory, besides the names and columns of the site's tables it keeps.
   */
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

export const MAX_TABLE_NAMES = 10_000;
/** The most of a network's tables a summary names (DumpSummary.networkTables): a list of sites, and two tables each for thousands of them. */
export const MAX_NETWORK_TABLE_NAMES = 4096;
/** A table a WordPress network has (DumpSummary.networkTables): its list of sites, or a site's posts or options past its main one's. */
const NETWORK_TABLE = /(?:blogs|_\d+_(?:posts|options))$/i;
/** The most tables the reader keeps columns, checks or passed-over rows for: a dump with more that may be the site's fails. */
const MAX_TRACKED = 10_000;
/** How much of an unquoted value that is not kept is held to tell what it is: the longest number a dump writes fits. */
const PEEK = 80;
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
const isWord = (b: number) =>
  (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f || b === 0x24 || b >= 0x80;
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
  /** Its rows may be passed over when they can't be read (DumpReadOptions.optional). */
  optional: boolean;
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
  /** Lower-cased table name as asked for -> the whole name it is read under, when it is not the prefix's (DumpReadOptions.named). */
  private readonly named = new Map<string, string>();
  private site: Site | null = null;
  private readonly givenPrefix: boolean;
  private readonly givenSchema: string | null | undefined;
  /** DumpReadOptions.optionalSchema. */
  private readonly optionalSchema: string | null | undefined;
  /** Lower-cased full table name -> what was asked of it, once the prefix is known. */
  private wanted = new Map<string, Asked>();
  /** Lower-cased full table name -> the name a row of it first came under: another differing only in case is another table. */
  private readonly wantedAs = new Map<string, string>();
  /** Columns from each CREATE TABLE (or INSERT column list) that may matter, by table identity. */
  private readonly columnsOf = new Map<string, string[]>();
  /** Sites whose prefix is shaped like a network site's, seen while finding the main one. */
  private readonly numbered: DumpSite[] = [];
  /** INSERTs passed over before the prefix was found, by table identity: rows that may have been wanted. */
  private readonly passed = new Set<string>();
  /** More INSERTs were passed over than `passed` keeps. */
  private passedLost = false;
  /** A read failed: what it handed to onRow is not all there is, so the reader reads no more. */
  private broken = false;
  /**
   * Tables whose columns are not known though the dump made or changed them, by identity: dropped or renamed away
   * (`gone`), changed by an ALTER or made by a RENAME (`changed`), or made in a way the reader cannot read (`unread`).
   */
  private readonly changed = new Map<string, Change>();
  /** How the dump spells each table in `columnsOf` or `changed`, by identity: another spelling is refused (`idOf`). */
  private readonly spellings = new Map<string, string>();
  /** Tables already looked at for the prefix, with their columns known, by identity. */
  private readonly noticed = new Set<string>();
  private readonly tableNames: string[] = [];
  private readonly seenTables = new Set<string>();
  /** DumpSummary.networkTables, by identity. */
  private readonly networkNames = new Map<string, { name: string; schema: string | null }>();
  private readonly rows: Record<string, number> = {};
  /** The optional tables asked for, by the name asked for, some of whose rows were passed over unread. */
  private readonly unread = new Set<string>();
  private allCompleted = true;
  private reads = 0;
  private peakHeld = 0;

  // The session: what SET, USE and DELIMITER change.
  private delimiter: Uint8Array = Uint8Array.of(0x3b);
  /** False under the NO_BACKSLASH_ESCAPES SQL mode, where a backslash in a string is itself. */
  private backslash = true;
  /** Under the ANSI_QUOTES SQL mode (and ANSI, and the modes that include it) a double-quoted word is a name. */
  private ansi = false;
  private modeNow = '';
  /** The decoder for the one-byte character set the dump says (SET NAMES) its text is in, or null for UTF-8. */
  private charset: InstanceType<typeof TextDecoder> | null = null;
  private schema: string | null = null;
  /**
   * User variables' values as text, as far as they can be told (null: they cannot), for a SET of the SQL mode that names
   * one: `@OLD_SQL_MODE=@@SQL_MODE` saves the mode, and setting it back restores it.
   */
  private readonly savedModes = new Map<string, string | null>();
  /** More user variables were set than `savedModes` keeps. */
  private varsLost = false;

  // The stream being read.
  private mode = Mode.Top;
  /** 0 none, 1 a line comment, 2 a block comment. */
  private comment = 0;
  /** The bytes of a comment between statements, kept short: an end marker, or a version comment's statement. */
  private commentBuf = Buffer.allocUnsafe(COMMENT_KEPT);
  private commentLen = 0;
  /** The comment went on past what is kept of it. */
  private commentCut = false;
  /** A block comment, from its first bytes: 0 not yet told, 1 a version comment (`/*!…`, `/*M!…`), 2 another. */
  private commentKind = 0;
  /** Where in the opening a version comment's text starts. */
  private headCommentAt = 0;
  /** The statement's opening holds a version comment's text, which only some servers run. */
  private headGated = false;
  private commentLine = 1;
  private completed = false;
  private atStart = true;
  /** Bytes a decision needs more of, put in front of the next chunk: never more than a few. */
  private carry: Uint8Array = new Uint8Array(0);
  private line = 1;
  /** How far into the chunk in hand the line count has reached. */
  private lineAt = 0;
  /** The next line break in the chunk in hand at or after `lineAt` (its length: none), or -1 before it is looked for. */
  private nlAt = -1;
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
  /** An unquoted value not kept went past PEEK bytes: 1 when the rest was a literal's digits, 2 when it was not. */
  private cut = 0;
  private out = Buffer.allocUnsafe(4096);
  private outLen = 0;
  private keep = false;

  constructor(options: DumpReadOptions) {
    this.limits = { ...DUMP_LIMITS, ...options.limits };
    this.onRow = options.onRow;
    this.signal = options.signal;
    const asked = new Map<string, Asked>();
    const optional = new Set((options.optional ?? []).map((name) => name.toLowerCase()));
    for (const [name, cols] of Object.entries(options.tables)) {
      asked.set(name.toLowerCase(), {
        name,
        columns: new Map(cols.map((c) => [c.toLowerCase(), c])),
        optional: optional.has(name.toLowerCase())
      });
      this.rows[name] = 0;
    }
    this.asked = asked;
    if (options.named) {
      if (options.prefix === undefined) throw new Error('Tables named apart from the prefix need the prefix.');
      for (const [name, full] of Object.entries(options.named)) if (asked.has(name.toLowerCase())) this.named.set(name.toLowerCase(), full);
      // Two tables asked for under one name would each take the other's rows.
      const fulls = [...asked.keys()].map((lower) => (this.named.get(lower) ?? options.prefix + lower).toLowerCase());
      if (new Set(fulls).size !== fulls.length) throw new Error('Two tables asked for come to the same name.');
    }
    this.givenPrefix = options.prefix !== undefined;
    this.givenSchema = options.schema;
    this.optionalSchema = options.optionalSchema;
    if (options.prefix !== undefined) this.settle(options.schema, options.prefix);
  }

  /** Read one stream of the dump, gzipped or not, to its end. A reader whose read failed reads no more: start again with a new one. */
  async read(source: AsyncIterable<Uint8Array>): Promise<void> {
    this.usable();
    try {
      this.startStream();
      for await (const chunk of decompressed(source, this.signal)) {
        this.signal?.throwIfAborted();
        this.feed(chunk, false);
      }
      this.signal?.throwIfAborted();
      this.feed(new Uint8Array(0), true);
      this.endStream();
    } catch (e) {
      this.broken = true;
      throw e;
    }
  }

  /** After the last `read`: what was read, or a DumpPrefixError when the dump never showed which tables to read. */
  finish(): DumpSummary {
    this.usable();
    if (!this.site && this.asked.size) {
      const numbered = [...this.numbered];
      if (numbered.length) {
        throw new DumpPrefixError(
          `its WordPress tables have a prefix shaped like a network site's (${numbered.map((site) => quoteName(siteName(site))).join(', ')}), so which to read must be given.`,
          numbered.map((site) => ({ ...site }))
        );
      }
      throw new DumpPrefixError('it holds no WordPress tables.', []);
    }
    return {
      prefix: this.site?.prefix ?? null,
      schema: this.site?.schema ?? null,
      tables: [...this.tableNames],
      networkTables: [...this.networkNames.values()].map((t) => ({ ...t })),
      rows: { ...this.rows },
      unread: [...this.unread],
      completed: this.reads > 0 && this.allCompleted,
      peakHeldBytes: this.peakHeld
    };
  }

  private usable() {
    if (this.broken)
      throw new Error('This DumpReader failed a read, so what it read is not the whole dump: read the dump again with a new one.');
  }

  private startStream() {
    this.mode = Mode.Top;
    this.comment = 0;
    this.commentLen = 0;
    this.commentCut = false;
    this.commentKind = 0;
    this.completed = false;
    this.atStart = true;
    this.carry = new Uint8Array(0);
    this.line = 1;
    this.headLen = 0;
    this.outLen = 0;
    this.bsBuf = null;
  }

  private endStream() {
    if (this.comment === 2) this.fail('it ends inside a comment that is never closed', this.commentLine, true);
    if (this.comment === 1) {
      this.comment = 0;
      this.endComment(false);
    }
    // The last line of a stream can be a DELIMITER command without its line break.
    if (this.mode === Mode.Delimiter) this.endDelimiter();
    if (this.mode !== Mode.Top) {
      if (this.mode === Mode.Head && this.kind === Kind.Insert && !this.stmtTable) this.stmtTable = this.insertHead()?.table.name ?? '';
      this.fail(`it ends before ${this.statementName()} is finished`, undefined, true);
    }
    this.reads++;
    if (!this.completed) this.allCompleted = false;
  }

  // -------------------------------------------------------------------------
  // Positions and errors
  // -------------------------------------------------------------------------

  /** The line at `at` in the chunk in hand. Positions asked for only move forward within a chunk. */
  private lineOf(buf: Uint8Array, at: number): number {
    while (this.lineAt < at) {
      if (this.nlAt < this.lineAt) {
        const nl = buf.indexOf(NL, this.lineAt);
        this.nlAt = nl < 0 ? buf.length : nl;
      }
      if (this.nlAt >= at) break;
      this.line++;
      this.lineAt = this.nlAt + 1;
    }
    if (at > this.lineAt) this.lineAt = at;
    return this.line;
  }

  private statementName(): string {
    if (this.kind === Kind.Insert && this.stmtTable) {
      const into = `the INSERT into ${quoteName(this.stmtTable)} on line ${this.stmtLine}`;
      const row = this.r === R.BeforeRow ? this.rowNo + 1 : this.rowNo;
      return this.mode === Mode.Rows && row > 0 ? `row ${row} of ${into}` : into;
    }
    if (this.kind === Kind.Create && this.stmtTable) return `the CREATE TABLE ${quoteName(this.stmtTable)} on line ${this.stmtLine}`;
    return `the statement on line ${this.stmtLine}`;
  }

  private fail(why: string, line?: number, cut = false): never {
    const message = line === undefined ? `${why}.` : `${why} (line ${line}).`;
    throw cut ? new DumpCutShort(message) : new DumpError(message);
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
    for (const [lower, a] of this.asked) wanted.set((this.named.get(lower) ?? prefix + lower).toLowerCase(), a);
    this.wanted = wanted;
    const site = [{ prefix, schema: schema ?? null }];
    if (this.passedLost)
      throw new DumpPrefixError(
        "rows of more tables than the reader keeps track of come before the dump shows its tables' prefix, so the prefix must be given.",
        site
      );
    for (const lower of wanted.keys()) {
      if (this.passed.has(identity(schema ?? null, lower))) {
        throw new DumpPrefixError(
          `rows of ${quoteName(prefix + this.wanted.get(lower)!.name)} come before the dump shows its tables' prefix, so the prefix must be given.`,
          site
        );
      }
    }
    this.passed.clear();
  }

  private noteTable(ref: TableRef) {
    const { name } = ref;
    // A list of sites is kept past the cap: what the network's sites are is told only from it.
    if (NETWORK_TABLE.test(name) && this.networkNames.size < MAX_NETWORK_TABLE_NAMES + (/blogs$/i.test(name) ? 64 : 0)) {
      const schema = this.schemaOf(ref);
      // A database's name as written: only a table's is compared without regard to case here.
      this.networkNames.set(`${schema ?? ''}\u0000${name.toLowerCase()}`, { name, schema });
    }
    if (this.tableNames.length >= MAX_TABLE_NAMES || this.seenTables.has(name)) return;
    this.seenTables.add(name);
    this.tableNames.push(name);
  }

  /** Whether a table is in the database asked for (any, when none was). */
  private inScope(ref: TableRef): boolean {
    return this.givenSchema === undefined || this.schemaOf(ref) === this.givenSchema;
  }

  /** The schema a table name is in: the one it names, or the one USE chose. */
  private schemaOf(ref: TableRef): string | null {
    return ref.schema ?? this.schema;
  }

  /**
   * What was asked of a table, when it is one of the site's tables asked for. Names match without regard to case, as on
   * the Windows and macOS servers many dumps come from; two tables differing only in case are refused, not merged.
   */
  private wantedFor(ref: TableRef): Asked | null {
    if (!this.site || !this.inScope(ref)) return null;
    const lower = ref.name.toLowerCase();
    const asked = this.wanted.get(lower);
    if (!asked) return null;
    const schema = this.schemaOf(ref);
    // A table the read can do without, in another database than the site's tables: another site's, passed over, never a
    // reason to stop. Nor does it decide which database the site's are in.
    if (asked.optional) {
      const site = this.site.schemaKnown ? this.site.schema : this.optionalSchema;
      if (site !== undefined && site !== schema) return null;
    }
    if (!this.site.schemaKnown) {
      // The site's own tables say which database is the site's; an optional one in the database it was found in waits.
      if (!asked.optional || this.optionalSchema === undefined) {
        this.site.schema = schema;
        this.site.schemaKnown = true;
      }
    } else if (this.site.schema !== schema) {
      const both = [this.site, { prefix: this.site.prefix, schema }];
      throw new DumpPrefixError(
        `it holds the WordPress tables of more than one database (${both.map((site) => quoteName(siteName(site))).join(' and ')}), so which to read must be given.`,
        both.map(({ prefix, schema }) => ({ prefix, schema }))
      );
    }
    const first = this.wantedAs.get(lower);
    if (first === undefined) this.wantedAs.set(lower, ref.name);
    else if (first !== ref.name) this.twoSpellings(first, ref.name);
    return asked;
  }

  private twoSpellings(first: string, second: string): never {
    throw new DumpError(
      `it holds tables named alike but for case (${quoteName(first)} and ${quoteName(second)}), and which is the site's cannot be told.`
    );
  }

  /** How the dump spells a table: its name, after its database when it has one. */
  private spellingOf(ref: TableRef): string {
    const schema = this.schemaOf(ref);
    return schema === null ? ref.name : `${schema}.${ref.name}`;
  }

  /**
   * A table's identity, refusing a second spelling of one whose columns or existence the reader keeps. MySQL minds case
   * on Linux and not on Windows or macOS, so two spellings may be one table or two, and what is kept of one cannot be
   * trusted for the other.
   */
  private idOf(ref: TableRef): string {
    const id = identity(this.schemaOf(ref), ref.name);
    const first = this.spellings.get(id);
    if (first !== undefined && first !== this.spellingOf(ref)) this.twoSpellings(first, this.spellingOf(ref));
    return id;
  }

  /** Rows that might be wanted once the prefix is found, but went past before it was. */
  private passOver(ref: TableRef) {
    if (this.site || !this.inScope(ref) || !this.maySiteTable(ref.name, false)) return;
    const id = identity(this.schemaOf(ref), ref.name);
    if (this.passed.has(id)) return;
    if (this.passed.size < MAX_TRACKED) this.passed.add(id);
    else this.passedLost = true;
  }

  /** Whether a table may be one asked for: once the prefix is known, one of them; before, one named like one. */
  private relevant(ref: TableRef): boolean {
    if (!this.inScope(ref)) return false;
    return this.site ? this.wanted.has(ref.name.toLowerCase()) : this.maySiteTable(ref.name, false);
  }

  /**
   * Whether a table's columns are worth keeping: it is asked for, or (with no prefix yet) it may be one of the site's
   * tables asked for, or a WordPress table that tells the prefix.
   */
  private mayMatter(name: string): boolean {
    if (this.site) return this.wanted.has(name.toLowerCase());
    return this.maySiteTable(name, true);
  }

  /**
   * Whether a table may be one of a site's: its name ends in a table asked for (or, with `wordpress`, one of WordPress's
   * own) after a prefix. A prefix shaped like a network site's (`wp_2_`) is never found, so its tables never matter.
   */
  private maySiteTable(name: string, wordpress: boolean): boolean {
    const lower = name.toLowerCase();
    const ends = (t: string) =>
      lower.length > t.length && lower.endsWith(t) && !NUMBERED_PREFIX.test(lower.slice(0, lower.length - t.length));
    for (const t of this.asked.keys()) if (ends(t)) return true;
    if (wordpress) for (const t of Object.keys(WORDPRESS_TABLES)) if (ends(t)) return true;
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
  private notice(ref: TableRef, columns: readonly string[] | undefined, layout: boolean) {
    if (this.givenPrefix || !this.inScope(ref)) return;
    // All-in-One WP Migration writes one INSERT per row: each table's own columns are looked at once. An INSERT's column
    // list is looked at each time, since a later one may name more.
    const id = exactKey(this.schemaOf(ref), ref.name);
    if (this.noticed.has(id)) return;
    if (((columns && layout) || ref.name.startsWith(SERVMASK_PREFIX)) && this.noticed.size < MAX_TRACKED) this.noticed.add(id);
    const prefix = this.wordpressPrefix(ref.name, columns);
    if (prefix === null) return;
    const schema = this.schemaOf(ref);
    if (NUMBERED_PREFIX.test(prefix)) {
      // Once the site is found, one of its network's sites is passed over; any other numbered prefix is a site of its own.
      if (this.site) {
        if (!this.inNetwork({ prefix, schema })) this.moreThanOne({ prefix, schema });
        return;
      }
      if (this.numbered.length < 100 && !this.numbered.some((n) => n.prefix === prefix && n.schema === schema))
        this.numbered.push({ prefix, schema });
      return;
    }
    if (!this.site) {
      this.settle(schema, prefix);
      // Numbered prefixes seen before it that are not its network's sites (`client_2024_` beside `wp_`, or a numbered
      // prefix in another database) are sites of their own (#3701).
      const other = this.numbered.find((n) => !this.inNetwork(n));
      if (other) this.moreThanOne(other);
      return;
    }
    if (this.site.prefix === prefix && this.site.schema === schema) return;
    this.moreThanOne({ prefix, schema });
  }

  /** Whether `other` is one of the found site's network's sites: its prefix with a site's number, in its database. */
  private inNetwork(other: DumpSite): boolean {
    const site = this.site!;
    const rest = other.prefix.toLowerCase().startsWith(site.prefix.toLowerCase()) ? other.prefix.slice(site.prefix.length) : '';
    // Tables a dump names without their database are in the one it was made from, whichever that is.
    return /^\d+_$/.test(rest) && (!site.schemaKnown || site.schema === null || other.schema === null || site.schema === other.schema);
  }

  /** The dump holds the found site and `other`, a site of its own: which to read must be given. */
  private moreThanOne(other: DumpSite): never {
    const both = [{ prefix: this.site!.prefix, schema: this.site!.schema }, other];
    throw new DumpPrefixError(
      `it holds more than one WordPress site (${both.map((site) => quoteName(siteName(site))).join(' and ')}), so which to read must be given.`,
      both
    );
  }

  // -------------------------------------------------------------------------
  // The session's settings
  // -------------------------------------------------------------------------

  /**
   * A SET statement, or one in a version comment, as MySQL runs it for the session: the character set (NAMES) and the
   * SQL mode's NO_BACKSLASH_ESCAPES and ANSI_QUOTES. A user variable that saves the SQL mode (`@OLD_SQL_MODE=@@SQL_MODE`)
   * keeps it, so setting it back restores it; a GLOBAL or PERSIST setting leaves the session as it is.
   */
  private applySet(toks: Token[]) {
    for (let k = 1; k < toks.length;) {
      const end = commaAt(toks, k);
      this.assign(toks.slice(k, end));
      k = end + 1;
    }
  }

  private assign(a: Token[]) {
    if (isPunct(a[0], '@') && !isPunct(a[1], '@')) {
      // A user variable: its value is kept, as far as it can be told, for a SET of the SQL mode that names it.
      const name = a[1] && a[1].t !== 'punct' ? a[1].v.toLowerCase() : null;
      const at = valueAt(a, 2);
      if (name === null || at < 0) return;
      if (!this.savedModes.has(name) && this.savedModes.size >= 256) this.varsLost = true;
      else this.savedModes.set(name, this.modeText(a.slice(at)));
      return;
    }
    let k = 0;
    if (isPunct(a[0], '@') && isPunct(a[1], '@')) {
      k = 2;
      if (isPunct(a[3], '.')) {
        if (isWordToken(a[2], 'GLOBAL', 'PERSIST', 'PERSIST_ONLY')) return;
        k = 4;
      }
    } else if (isWordToken(a[0], 'GLOBAL', 'PERSIST', 'PERSIST_ONLY')) return;
    else if (isWordToken(a[0], 'SESSION', 'LOCAL')) k = 1;
    if (isWordToken(a[k], 'NAMES')) return this.setCharset(a[k + 1]);
    if (!isWordToken(a[k], 'SQL_MODE')) return;
    const at = valueAt(a, k + 1);
    if (at < 0) return;
    const mode = this.modeText(a.slice(at));
    if (mode === null) this.fail('it changes the SQL mode in a way the reader cannot follow', this.stmtLine);
    this.modeNow = mode;
    const flags = modeFlags(mode);
    this.backslash = !(flags & MODE_NO_ESCAPES);
    this.ansi = (flags & MODE_ANSI_QUOTES) !== 0;
  }

  private setCharset(t: Token | undefined) {
    if (!t || t.t === 'punct') return;
    const charset = t.v.toLowerCase();
    if (UTF8_CHARSETS.has(charset)) this.charset = null;
    else if (Object.hasOwn(SINGLE_BYTE_CHARSETS, charset)) this.charset = new TextDecoder(SINGLE_BYTE_CHARSETS[charset]);
    else this.fail(`it is written in the ${quoteName(charset.slice(0, 32))} character set, which the reader does not read`, this.stmtLine);
  }

  /**
   * An SQL mode value as the text MySQL works it out to: a string, DEFAULT, the session's or the server's mode, a user
   * variable, or CONCAT, CONCAT_WS or REPLACE of those. Null when it cannot be told.
   */
  private modeText(value: Token[], depth = 0): string | null {
    const v = unwrap(value);
    if (v.length === 1 && v[0].t === 'text')
      return v[0].v.length > MODE_TEXT_MAX ? null : this.backslash ? v[0].v.replace(/\\([^%_])/g, '$1') : v[0].v;
    if (v.length === 1 && isWordToken(v[0], 'DEFAULT')) return '';
    const scope = modeVariable(v);
    // The server's own mode: MySQL's default, as far as escapes and quotes go.
    if (scope) return scope === 'global' ? '' : this.modeNow;
    if (v.length === 2 && isPunct(v[0], '@') && v[1].t !== 'punct') {
      const name = v[1].v.toLowerCase();
      // A variable never set leaves the mode at MySQL's default, as a dump's own SET leaves it.
      if (this.savedModes.has(name)) return this.savedModes.get(name)!;
      return this.varsLost ? null : '';
    }
    if (depth >= 16 || v.length < 3 || v[0].t !== 'word' || !isPunct(v[1], '(') || closing(v, 1) !== v.length - 1) return null;
    const fn = v[0].v.toUpperCase();
    const inner = v.slice(2, -1);
    const args: string[] = [];
    for (let k = 0; k <= inner.length;) {
      const end = commaAt(inner, k);
      const arg = this.modeText(inner.slice(k, end), depth + 1);
      if (arg === null) return null;
      args.push(arg);
      k = end + 1;
    }
    let size = 0;
    let out: string | null = null;
    if (fn === 'CONCAT' || (fn === 'CONCAT_WS' && args.length >= 2)) {
      const sep = fn === 'CONCAT' ? '' : args.shift()!;
      for (const a of args) size += a.length + sep.length;
      if (size <= MODE_TEXT_MAX) out = args.join(sep);
    } else if (fn === 'REPLACE' && args.length === 3) {
      const [text, from, to] = args;
      const parts = from ? text.split(from) : [text];
      if (text.length + (parts.length - 1) * (to.length - from.length) <= MODE_TEXT_MAX) out = parts.join(to);
    }
    return out !== null && out.length <= MODE_TEXT_MAX ? out : null;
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
    this.nlAt = -1;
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
      // A version comment's statement fails saying its own line.
      this.stmtLine = this.lineOf(buf, i);
      return this.openComment(buf, i, c);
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
    let word = this.head.toString('utf8', 0, this.headLen).trim().split(/\s+/)[0] ?? '';
    // MySQL's client takes the delimiter quoted too: DELIMITER ';;'.
    if (/^(['"`]).+\1$/.test(word)) word = word.slice(1, -1);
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
  private openComment(buf: Uint8Array, i: number, c: number): number {
    this.commentLine = this.lineOf(buf, i);
    this.commentLen = 0;
    this.commentCut = false;
    this.commentKind = 0;
    this.headCommentAt = this.headLen;
    if (c === 3) {
      this.comment = 2;
      return i + 2;
    }
    this.comment = 1;
    return i + c;
  }

  private noteComment(buf: Uint8Array, from: number, to: number) {
    if (from >= to) return;
    if (this.mode === Mode.Head) return this.noteHeadComment(buf, from, to);
    if (this.mode === Mode.Rows) return this.noteRowsComment(buf, from, to);
    if (this.mode !== Mode.Top) return;
    const n = Math.min(to - from, COMMENT_KEPT - this.commentLen);
    if (n < to - from) this.commentCut = true;
    if (n > 0) this.commentBuf.set(buf.subarray(from, from + n), this.commentLen);
    this.commentLen += Math.max(0, n);
  }

  /**
   * A comment in a statement's opening is one space, unless it is a version comment (`/*!80000 … *\/`, or MariaDB's
   * `/*M!100100 … *\/`): MySQL runs that as part of the statement, so its text is kept in the opening.
   */
  private noteHeadComment(buf: Uint8Array, from: number, to: number) {
    if (this.comment !== 2 || this.commentKind === 2) return;
    if (this.commentKind === 0) {
      const had = this.commentLen;
      if (this.tellComment(buf, from, to) !== 1) return;
      from += this.commentLen - had;
      this.headGated = true;
      this.append(this.commentBuf, 0, this.commentLen);
    }
    // Kept no further than the opening's limit: past it, the opening is cut there.
    this.append(buf, from, Math.min(to, from + Math.max(0, this.limits.maxHeadBytes + 1 - this.headLen)));
    if (this.headLen > this.limits.maxHeadBytes) {
      this.stripVersion();
      this.headTooLong();
    }
  }

  /** A version comment among an INSERT's rows may hold rows or not, by the server's version: which cannot be told. */
  private noteRowsComment(buf: Uint8Array, from: number, to: number) {
    if (this.comment !== 2 || this.commentKind !== 0) return;
    if (this.tellComment(buf, from, to) === 1) {
      if (this.target?.optional) return this.passOverRows(this.target);
      this.fail(
        `the rows of the INSERT into ${quoteName(this.stmtTable)} on line ${this.stmtLine} hold a version comment, which only some servers read`,
        this.commentLine
      );
    }
  }

  /** Read a block comment's first bytes into `commentBuf`, to tell a version comment from another; returns `commentKind`. */
  private tellComment(buf: Uint8Array, from: number, to: number): number {
    while (from < to && this.commentLen < 2) this.commentBuf[this.commentLen++] = buf[from++];
    const b = this.commentBuf;
    if (b[0] === BANG || (this.commentLen === 2 && b[0] === 0x4d && b[1] === BANG)) this.commentKind = 1;
    else if (b[0] !== 0x4d || this.commentLen === 2) this.commentKind = 2;
    return this.commentKind;
  }

  /** Take a version comment's `!80000` (or `M!100100`) out of the opening, leaving its text. */
  private stripVersion() {
    const at = this.headCommentAt;
    if (at >= this.headLen) return;
    let end = Math.min(this.headLen, at + (this.head[at] === 0x4d ? 2 : 1));
    while (end < this.headLen && this.head[end] >= 0x30 && this.head[end] <= 0x39) end++;
    this.head.copy(this.head, at, end, this.headLen);
    this.headLen -= end - at;
  }

  /** A comment in a statement's opening has ended: a version comment's text stays, without its `!80000`. */
  private endHeadComment(block: boolean) {
    const version = block && this.commentKind === 1;
    this.commentKind = 0;
    this.commentLen = 0;
    if (!version) return;
    this.stripVersion();
    this.space();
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
    for (let j = i; ;) {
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
   * A comment between statements has ended. A version comment is SQL that MySQL runs (`/*!40101 SET NAMES utf8mb4 *\/`),
   * so the statements that change the session or a table's columns are run here too. The marker a finished dump ends
   * with is noted (a statement after it means the dump went on).
   */
  private endComment(block: boolean) {
    if (this.mode === Mode.Head) return this.endHeadComment(block);
    if (this.mode !== Mode.Top) return;
    const text = this.commentBuf.toString('utf8', 0, this.commentLen);
    const cut = this.commentCut;
    this.commentLen = 0;
    this.commentCut = false;
    if (block && (text.charCodeAt(0) === BANG || text.startsWith('M!'))) {
      const toks = tokenize(text.replace(/^M?!\d*/, ''), this.backslash, this.ansi);
      if (isWordToken(toks[0], 'SET')) {
        if (cut) this.fail('a setting in a version comment is longer than a setting can be', this.stmtLine);
        this.applySet(toks);
      } else if (isWordToken(toks[0], 'USE')) this.applyUse(toks);
      else if (isWordToken(toks[0], 'ALTER', 'DROP', 'RENAME')) this.applySchema(toks, cut, true);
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
    this.headGated = false;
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
    let qa = -2;
    for (;;) {
      if (qa !== -1 && qa < j) qa = buf.indexOf(q, j);
      const bs = q === BQ || (q === DQ && this.ansi) || !this.backslash ? -1 : this.nextBackslash(buf, j);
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
        // Kept no further than the opening's limit: past it, the opening is cut there.
        this.append(buf, i, Math.min(end, i + Math.max(0, this.limits.maxHeadBytes + 1 - this.headLen)));
        i = end;
        if (this.headLen > this.limits.maxHeadBytes) {
          // Skipping keeps the open quote, and scans on from where the opening was cut.
          this.headTooLong();
          return i;
        }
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
          this.space();
          return this.openComment(buf, i, c);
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
      if (isSpace(b)) {
        this.space();
        i++;
        continue;
      }
      if (b === SQ || b === DQ || b === BQ) this.quote = b;
      else if (b === LP) {
        // The word VALUES (or VALUE, or VALUES ROW) before the `(`, not a table named `values`.
        if (this.kind === Kind.Insert && this.depth === 0 && /(?:^|[ )`])VALUES?(?: ROW)? ?$/i.test(this.headTail())) {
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

  /** The end of the opening: whitespace and comments are kept as one space, so `VALUES ROW (` always fits. */
  private headTail(): string {
    return latin(this.head, Math.max(0, this.headLen - 32), this.headLen);
  }

  /** Whitespace or a comment in an opening: one space, however much there was. */
  private space() {
    if (this.headLen && this.head[this.headLen - 1] !== 0x20) this.append(SPACE, 0, 1);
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
    // The opening held as far as the limit counts toward the peak, though it is let go here.
    this.held();
    if (this.kind === Kind.Insert) {
      const ref = parseInsertHead(this.headTokens(), true)?.table;
      if (!ref) this.fail(`${this.statementName()} is not written in a way the reader can read`, this.stmtLine);
      if (ref) {
        this.stmtTable = ref.name;
        const target = this.wantedFor(ref);
        // A table the read can do without is passed over, and said so.
        if (target?.optional) this.unread.add(target.name);
        else if (target) this.fail(`${this.statementName()} is not written in a way the reader can read`, this.stmtLine);
        else this.passOver(ref);
      }
    } else if (
      this.kind === Kind.Create &&
      /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+)?TABLE\b/i.test(latin(this.head, 0, Math.min(this.headLen, 64)))
    ) {
      this.fail(`${this.statementName()} is longer than a table's definition can be`, this.stmtLine);
    } else if (this.kind === Kind.Setting) {
      this.fail(`${this.statementName()} is longer than a setting can be`, this.stmtLine);
    } else if (this.kind === Kind.Schema) this.applySchema(this.headTokens(), true, this.headGated);
    this.skipRest(this.kind);
  }

  /** A whole statement's opening, at its delimiter: a CREATE TABLE's columns, a setting, or an INSERT with no VALUES. */
  private endHead(buf: Uint8Array, at: number) {
    this.held();
    if (this.kind === Kind.Setting) {
      const toks = this.headTokens();
      if (isWordToken(toks[0], 'USE')) this.applyUse(toks);
      else this.applySet(toks);
    } else if (this.kind === Kind.Schema) this.applySchema(this.headTokens(), false, this.headGated);
    else if (this.kind === Kind.Create) {
      const created = parseCreateTable(this.headTokens());
      if (!created) return;
      const ref = created.table;
      this.stmtTable = ref.name;
      this.noteTable(ref);
      // A table in a database not asked for is not the site's.
      if (!this.inScope(ref)) return void this.idOf(ref);
      // A TEMPORARY table hides the table of its name until it is dropped: no dump makes one, and the reader follows none.
      if (created.temporary) {
        if (this.relevant(ref)) this.fail(`${this.statementName()} makes a temporary table named like one of the site's`, this.stmtLine);
        return;
      }
      const id = this.idOf(ref);
      // CREATE TABLE IF NOT EXISTS leaves a table that is already there as it was.
      const change = this.changed.get(id);
      if (created.ifNotExists && (this.columnsOf.has(id) || (change !== undefined && change !== 'gone'))) return;
      const columns = created.columns;
      this.columnsOf.delete(id);
      this.changed.delete(id);
      this.spellings.delete(id);
      this.noticed.delete(exactKey(this.schemaOf(ref), ref.name));
      if (!columns) {
        // Made with LIKE, from a SELECT, or not closed: the table is there, but its columns are not known.
        if (this.relevant(ref)) this.mark(ref, id, 'unread');
        return;
      }
      this.notice(ref, columns, true);
      if (!this.mayMatter(ref.name)) return;
      if (this.columnsOf.size >= (this.site ? 2 : 1) * MAX_TRACKED)
        this.fail("it creates more tables that may be the site's than the reader keeps track of", this.stmtLine);
      this.columnsOf.set(id, columns);
      this.spellings.set(id, this.spellingOf(ref));
    } else if (this.kind === Kind.Insert) {
      // INSERT … SELECT or INSERT … SET: no dump writes rows that way, but rows of a table asked for are never passed over quietly.
      const ref = this.insertHead()?.table;
      if (!ref) this.fail(`${this.statementName()} could not be read`, this.lineOf(buf, at));
      this.stmtTable = ref.name;
      this.noteTable(ref);
      const target = this.wantedFor(ref);
      // A table the read can do without is passed over, and said so.
      if (target?.optional) this.unread.add(target.name);
      else if (target) this.fail(`${this.statementName()} is not written in a way the reader can read`, this.stmtLine);
      else this.passOver(ref);
    }
  }

  private headTokens(): Token[] {
    return tokenize(this.head.toString('utf8', 0, this.headLen), this.backslash, this.ansi);
  }

  private insertHead() {
    return parseInsertHead(this.headTokens());
  }

  /**
   * ALTER TABLE, DROP TABLE and RENAME TABLE can change which column a position in a row is (`MODIFY … AFTER`), so the
   * columns kept for each table they name are forgotten: rows after them need a CREATE TABLE or a column list again.
   * An ALTER that only adds or drops keys and indexes, or sets the table's options (phpMyAdmin's after the rows,
   * mysqldump's `DISABLE KEYS`), leaves them. `uncertain`: only the statement's opening was read, which fails, since
   * what it renamed or dropped past that cannot be told. `maybe`: it is in a version comment, which only some servers
   * run, so a table it drops or renames away may still be there.
   */
  private applySchema(toks: Token[], uncertain = false, maybe = false) {
    const verb = toks[0]?.t === 'word' ? toks[0].v.toUpperCase() : '';
    let k = 1;
    if (verb !== 'ALTER' && verb !== 'DROP' && verb !== 'RENAME') return;
    while (verb === 'ALTER' && isWordToken(toks[k], 'ONLINE', 'IGNORE')) k++;
    // DROP TEMPORARY TABLE drops only temporary tables, and the reader follows none (endHead).
    if (verb === 'DROP' && isWordToken(toks[k], 'TEMPORARY')) return;
    const table = isWordToken(toks[k], 'TABLE') || (verb !== 'ALTER' && isWordToken(toks[k], 'TABLES'));
    // What a statement cut off changes cannot be told, unless it plainly changes something other than a table.
    if (uncertain && (table || !isWordToken(toks[k], ...OTHER_OBJECTS)))
      this.fail(`${this.statementName()} is too long to tell which tables it changes`, this.stmtLine);
    if (!table) return;
    k++;
    // DROP TABLE IF EXISTS, and MariaDB's ALTER TABLE IF EXISTS and RENAME TABLE IF EXISTS.
    if (isWordToken(toks[k], 'IF') && isWordToken(toks[k + 1], 'EXISTS')) k += 2;
    if (verb === 'ALTER') {
      const t = tableName(toks, k);
      if (!t) return;
      const renamed = renameTarget(toks, t.next);
      if (renamed) {
        this.forget(t.ref, maybe);
        this.forget(renamed, true);
      } else if (!keepsColumns(toks, t.next)) this.forget(t.ref, true);
      return;
    }
    // RENAME's names come in pairs: the first is gone after it, the second is there.
    let to = false;
    while (k < toks.length) {
      const t = tableName(toks, k);
      if (!t) return;
      this.forget(t.ref, to || maybe);
      k = t.next;
      if (verb === 'RENAME' && isWordToken(toks[k], 'TO')) {
        to = true;
        k++;
      } else if (isPunct(toks[k], ',')) {
        to = false;
        k++;
      } else return;
    }
  }

  /**
   * The columns kept for a table are no longer known. `exists`: the table is still there (an ALTER, or RENAME's new
   * name), noted for any table that may be the site's, so a CREATE TABLE IF NOT EXISTS never gives it columns it lacks.
   */
  private forget(ref: TableRef, exists: boolean) {
    if (!this.inScope(ref)) return void this.idOf(ref);
    const id = this.idOf(ref);
    const known = this.columnsOf.delete(id) || this.changed.has(id);
    if (!known && !(exists && this.relevant(ref))) return;
    this.mark(ref, id, exists ? 'changed' : 'gone');
  }

  /** Note a table whose columns are not known. One that is gone is gone in every spelling: made again, it may be spelled anew. */
  private mark(ref: TableRef, id: string, change: Change) {
    if (!this.changed.has(id) && this.changed.size >= (this.site ? 2 : 1) * MAX_TRACKED)
      this.fail("it changes more tables that may be the site's than the reader keeps track of", this.stmtLine);
    this.changed.set(id, change);
    if (change === 'gone') this.spellings.delete(id);
    else this.spellings.set(id, this.spellingOf(ref));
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
        if (c > 0) return this.openComment(buf, i, c);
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
    if (parsed) this.stmtTable = parsed.table.name;
    if (!parsed?.rows) this.fail(`${this.statementName()} could not be read`, this.lineOf(buf, i));
    const { table: ref, columns: listed } = parsed;
    this.noteTable(ref);
    const id = this.idOf(ref);
    // An INSERT's column list names its own rows only: the table's columns stay as its CREATE TABLE said.
    const known = listed ?? this.columnsOf.get(id);
    this.notice(ref, known, !listed);
    const target = this.wantedFor(ref);
    // A table the read can do without, whose rows can't be read: passed over, and said so.
    if (target?.optional && (this.headGated || !known)) {
      this.unread.add(target.name);
      this.held();
      this.headLen = 0;
      this.mode = Mode.Skip;
      return;
    }
    // A version comment in the opening may name the columns or not, by the server's version: which cannot be told.
    if (target && this.headGated)
      this.fail(`${this.statementName()} has a version comment in its opening, which only some servers read`, this.lineOf(buf, i));
    this.held();
    this.headLen = 0;
    if (!target) {
      this.passOver(ref);
      // Not asked for: skip its rows from the `(`, keeping nothing.
      this.mode = Mode.Skip;
      return;
    }
    if (!known) {
      const change = this.changed.get(id);
      const why =
        change === 'unread'
          ? 'its CREATE TABLE gives no columns the reader can read'
          : change
            ? 'an ALTER, DROP or RENAME before them changed the table'
            : 'no CREATE TABLE for it came before them';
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
        // An optional table's value it can't read: the rest of the statement is passed over (unreadValue).
        if (this.mode !== Mode.Rows) return end;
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
        if (c > 0) return this.openComment(buf, i, c);
      }
      switch (this.r) {
        case R.BeforeRow:
          // MySQL 8 writes `VALUES ROW(…), ROW(…)`.
          if (b === 0x52 || b === 0x72) {
            if (i + 4 > len && !final) return more(i);
            if (i + 3 <= len && /^row$/i.test(latin(buf, i, i + 3)) && !(i + 3 < len && isWord(buf[i + 3]))) {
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
          // `ON DUPLICATE KEY UPDATE …`, or the alias MySQL 8 allows before it (`AS new`): nothing more to read.
          if (b === 0x4f || b === 0x6f || b === 0x41 || b === 0x61) {
            if (i + 3 > len && !final) return more(i);
            const word = latin(buf, i, i + 2).toUpperCase();
            if ((word === 'ON' || word === 'AS') && !(i + 2 < len && isWord(buf[i + 2]))) {
              this.mode = Mode.Skip;
              return i;
            }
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
          if (b === SQ || (b === DQ && !this.ansi)) {
            this.startValue(Literal.Text);
            this.quote = b;
            this.r = R.Quoted;
            i++;
            continue;
          }
          if (!isValueByte(b)) return this.unreadValue(buf, i);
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
    this.cut = 0;
    this.keep = this.valueNo < this.keys.length && this.keys[this.valueNo] !== null;
  }

  private grow(n: number) {
    if (this.outLen + n <= this.out.length) return;
    if (this.rowBytes + this.outLen + n > this.limits.maxRowBytes)
      this.fail(`${this.statementName()} holds more than the reader takes in one row`, this.stmtLine);
    const grown = Buffer.allocUnsafe(Math.max(this.out.length * 2, this.outLen + n));
    this.out.copy(grown, 0, 0, this.outLen);
    this.out = grown;
  }

  /**
   * Keep `buf[from, to)` of the value being read, when it is kept. An unquoted value not kept has its first PEEK bytes
   * held, to tell what it is; past them (a 0x… blob) each byte is checked as it goes and none is held.
   */
  private collect(buf: Uint8Array, from: number, to: number) {
    const n = to - from;
    if (n <= 0) return;
    if (!this.keep) {
      if (this.r !== R.Unquoted) return;
      const m = Math.min(n, PEEK - this.outLen);
      if (m > 0) {
        this.out.set(buf.subarray(from, from + m), this.outLen);
        this.outLen += m;
      }
      if (m < n && this.cut !== 2) this.cut = this.literalDigits(buf, from + Math.max(0, m), to) ? 1 : 2;
      return;
    }
    this.grow(n);
    this.out.set(buf.subarray(from, to), this.outLen);
    this.outLen += n;
  }

  /** Whether `buf[from, to)` are all digits of the `0x…` or `0b…` literal whose opening is held. */
  private literalDigits(buf: Uint8Array, from: number, to: number): boolean {
    if (this.out[0] !== 0x30 || (this.out[1] !== 0x78 && this.out[1] !== 0x62)) return false;
    const hex = this.out[1] === 0x78;
    for (let k = from; k < to; k++) {
      const b = buf[k];
      if (hex ? !((b >= 0x30 && b <= 0x39) || ((b | 0x20) >= 0x61 && (b | 0x20) <= 0x66)) : b !== 0x30 && b !== 0x31) return false;
    }
    return true;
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
      this.endQuoted(buf, at);
      return at + 1;
    }
    return i;
  }

  /**
   * A value no dump writes, at `at`, outside any quote (`DEFAULT`, a function's call): an optional table's rows are passed
   * over from there to the statement's end and the table named unread (its rows already given are let go of by whoever
   * asked); any other table's fail. Returns where reading goes on.
   */
  private unreadValue(buf: Uint8Array, at: number, lineComment = false): number {
    const target = this.target;
    if (!target?.optional) this.fail(`${this.statementName()} has a value that is not one a dump writes`, this.lineOf(buf, at));
    // Its `--` read already: what follows to the line's end is the comment.
    if (lineComment) this.openComment(buf, at, 2);
    this.passOverRows(target);
    return at;
  }

  /** Pass over the rest of an INSERT into optional table `target`, outside any quote, and name the table unread. */
  private passOverRows(target: Asked) {
    this.unread.add(target.name);
    this.target = null;
    this.outLen = 0;
    this.cut = 0;
    this.introduced = false;
    this.quote = 0;
    this.mode = Mode.Skip;
  }

  /**
   * After an unquoted value's bytes, at `j`: a `_charset` introducer, the X, B or N before a quoted literal, or a value
   * (NULL, TRUE, FALSE, a number, `0x…`, `0b…`). Returns where reading goes on, or -1 for more bytes.
   */
  private endUnquoted(buf: Uint8Array, j: number, len: number, final: boolean): number {
    this.held();
    const text = latin(this.out, 0, this.outLen);
    const next = j < len ? buf[j] : -1;
    if (this.cut) {
      // A value too long to hold, not kept: a literal of digits through to its end.
      const whole = this.cut === 1 && unquotedValue(text, false) === '';
      this.cut = 0;
      if (!whole) return this.unreadValue(buf, j);
      this.outLen = 0;
      this.store(null, 0);
      return j;
    }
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
    // A word that ends in `--` before a space ends where a comment opens (`DEFAULT-- note`): its rest is the comment's.
    if (value === undefined) return this.unreadValue(buf, j, text.endsWith('--') && (next < 0 || next <= 0x20));
    const bytes = this.outLen;
    this.outLen = 0;
    this.store(value, bytes);
    return j;
  }

  /** A quoted value's closing quote, at `at`: its text, as the literal it is. */
  private endQuoted(buf: Uint8Array, at: number) {
    if (!this.keep) {
      this.outLen = 0;
      this.store(null, 0);
      return;
    }
    let value: string;
    if (this.literal === Literal.Hex) {
      const hex = latin(this.out, 0, this.outLen);
      if (!/^(?:[0-9a-f]{2})*$/i.test(hex))
        this.fail(`${this.statementName()} has a hex value that is not well formed`, this.lineOf(buf, at));
      value = Buffer.from(hex, 'hex').toString('utf8');
    } else if (this.literal === Literal.Bits) {
      const bits = latin(this.out, 0, this.outLen);
      if (!/^[01]*$/.test(bits)) this.fail(`${this.statementName()} has a bit value that is not well formed`, this.lineOf(buf, at));
      value = bitsText(bits);
    } else value = this.decode();
    // The value's bytes and its text are both held for a moment.
    this.rowBytes += value.length;
    this.held();
    this.rowBytes -= value.length;
    const bytes = this.outLen;
    this.outLen = 0;
    this.store(value, bytes);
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

  /** A value read, `bytes` of the dump long: kept under its column's name when it is asked for. */
  private store(value: DumpValue, bytes: number) {
    const key = this.keep ? this.keys[this.valueNo] : null;
    if (key !== null) {
      this.values[key] = value;
      if (value !== null) this.rowBytes += bytes;
      if (this.rowBytes > this.limits.maxRowBytes)
        this.fail(`${this.statementName()} holds more than the reader takes in one row`, this.stmtLine);
      this.held();
    }
    this.valueNo++;
    this.introduced = false;
    this.r = R.AfterValue;
  }

  private endRow(buf: Uint8Array, i: number) {
    if (this.valueNo !== this.keys.length) {
      // Its end is known, so a table the read can do without goes on past it, and says so.
      if (this.target?.optional) {
        this.unread.add(this.target.name);
        this.rowBytes = 0;
        this.r = R.AfterRow;
        return;
      }
      this.fail(`${this.statementName()} has ${this.valueNo} values for ${this.keys.length} columns`, this.lineOf(buf, i));
    }
    const target = this.target!;
    this.rows[target.name]++;
    const values = this.values;
    this.rowBytes = 0;
    this.r = R.AfterRow;
    if (this.out.length > 1 << 20) this.out = Buffer.allocUnsafe(4096);
    this.onRow({ table: target.name, values });
    this.signal?.throwIfAborted();
  }
}

const SPACE = Uint8Array.of(0x20);
/** How much of a comment between statements is kept: enough for any version comment a dump writes. */
const COMMENT_KEPT = 2048;

const siteName = (site: DumpSite) => (site.schema === null ? site.prefix : `${site.schema}.${site.prefix}`);

/** A table's name exactly as the dump spells it, with its database: what was looked at for the prefix is kept by this. */
const exactKey = (schema: string | null, name: string) => `${schema ?? ''}\u0000${name}`;
/** A table's identity: its database and name, without regard to case (a second spelling is refused: `idOf`). */
const identity = (schema: string | null, name: string) => `${schema ?? ''}\u0000${name}`.toLowerCase();

/** Text of bytes only ever compared as ASCII. */
function latin(buf: Uint8Array, from: number, to: number): string {
  return Buffer.from(buf.buffer, buf.byteOffset + from, Math.max(0, Math.min(to, buf.length) - from)).toString('latin1');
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
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return text;
  if (/^0x[0-9a-f]*$/i.test(text) && text[1] === 'x') {
    if (!kept) return '';
    const hex = text.slice(2);
    return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex').toString('utf8');
  }
  if (/^0b[01]+$/.test(text)) return kept ? bitsText(text.slice(2)) : '';
  return undefined;
}

/** A bit literal (phpMyAdmin writes a BIT column's value as `b'…'`) as the number it holds: `b'101'` is `5`. */
function bitsText(bits: string): string {
  return bits ? BigInt('0b' + bits).toString() : '';
}

// ---------------------------------------------------------------------------
// Statement openings
// ---------------------------------------------------------------------------

/** The words, names, strings and punctuation of a statement's opening (its comments already left out). */
function tokenize(s: string, backslash: boolean, ansi = false): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // A quoted name: in backticks, or under ANSI_QUOTES in double quotes.
    if (ch === '`' || (ch === '"' && ansi)) {
      let v = '';
      let j = i + 1;
      for (;;) {
        const end = s.indexOf(ch, j);
        if (end < 0) {
          v += s.slice(j);
          j = s.length;
          break;
        }
        v += s.slice(j, end);
        if (s[end + 1] === ch) {
          v += ch;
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

/**
 * `INSERT [modifiers] [INTO] table [PARTITION (…)] [(columns)] VALUES`: the table, its column list if it has one, and
 * whether the opening is just that, ending in VALUES (or VALUE, or VALUES ROW) where the rows start.
 */
function parseInsertHead(toks: Token[], cut = false): { table: TableRef; columns: string[] | null; rows: boolean } | null {
  let k = 1;
  while (isWordToken(toks[k], 'LOW_PRIORITY', 'DELAYED', 'HIGH_PRIORITY', 'IGNORE')) k++;
  if (isWordToken(toks[k], 'INTO')) k++;
  const t = tableName(toks, k);
  // `cut`: only the opening's start was read, so a name it ends with may go on past it, into any table.
  if (!t || (cut && t.next >= toks.length)) return null;
  k = t.next;
  if (isWordToken(toks[k], 'PARTITION') && isPunct(toks[k + 1], '(')) {
    k += 2;
    while (k < toks.length && !isPunct(toks[k], ')')) k++;
    k++;
  }
  const valuesAt = (at: number) =>
    isWordToken(toks[at], 'VALUES', 'VALUE') && (at + 1 === toks.length || (isWordToken(toks[at + 1], 'ROW') && at + 2 === toks.length));
  if (!isPunct(toks[k], '(')) return { table: t.ref, columns: null, rows: valuesAt(k) };
  const columns: string[] = [];
  k++;
  // `()`: no columns, and rows of no values.
  if (isPunct(toks[k], ')')) return { table: t.ref, columns, rows: valuesAt(k + 1) };
  for (;;) {
    const col = nameOf(toks[k]);
    if (col === null) return { table: t.ref, columns: null, rows: false };
    columns.push(col);
    k++;
    if (isPunct(toks[k], ',')) {
      k++;
      continue;
    }
    if (isPunct(toks[k], ')')) break;
    return { table: t.ref, columns: null, rows: false };
  }
  return { table: t.ref, columns, rows: valuesAt(k + 1) };
}

const NOT_COLUMNS = new Set(['PRIMARY', 'KEY', 'INDEX', 'UNIQUE', 'FULLTEXT', 'SPATIAL', 'CONSTRAINT', 'FOREIGN', 'CHECK', 'PERIOD']);

type Change = 'gone' | 'changed' | 'unread';

interface CreatedTable {
  table: TableRef;
  /**
   * Its columns in order; null when it names none (`… LIKE other`, whose columns are another table's, kept only when
   * that table may be the site's) or its definitions never close.
   */
  columns: string[] | null;
  ifNotExists: boolean;
  temporary: boolean;
}

/** `CREATE [OR REPLACE] [TEMPORARY] TABLE [IF NOT EXISTS] name (definitions) …`: the table, and its columns in order. */
function parseCreateTable(toks: Token[]): CreatedTable | null {
  let k = 1;
  // MariaDB's CREATE OR REPLACE TABLE: a new table, whatever was there.
  if (isWordToken(toks[k], 'OR') && isWordToken(toks[k + 1], 'REPLACE')) k += 2;
  const temporary = isWordToken(toks[k], 'TEMPORARY');
  if (temporary) k++;
  if (!isWordToken(toks[k], 'TABLE')) return null;
  k++;
  const ifNotExists = isWordToken(toks[k], 'IF') && isWordToken(toks[k + 1], 'NOT') && isWordToken(toks[k + 2], 'EXISTS');
  if (ifNotExists) k += 3;
  const t = tableName(toks, k);
  if (!t) return null;
  k = t.next;
  if (!isPunct(toks[k], '(') || isWordToken(toks[k + 1], 'LIKE')) return { table: t.ref, columns: null, ifNotExists, temporary };
  const columns: string[] = [];
  let depth = 0;
  let first = true;
  let closed = false;
  let column: string | null = null;
  let invisible = false;
  // An INVISIBLE column (MySQL 8's `/*!80023 INVISIBLE *\/`) takes no place in the row of an INSERT that names no columns.
  const endColumn = () => {
    if (column !== null && !invisible) columns.push(column);
    column = null;
    invisible = false;
  };
  for (k = k + 1; k < toks.length; k++) {
    const p = toks[k];
    if (isPunct(p, '(')) {
      depth++;
      first = false;
      continue;
    }
    if (isPunct(p, ')')) {
      if (depth === 0) {
        closed = true;
        endColumn();
        break;
      }
      depth--;
      continue;
    }
    if (depth === 0 && isPunct(p, ',')) {
      endColumn();
      first = true;
      continue;
    }
    if (first && depth === 0) {
      first = false;
      if (p.t === 'name' || (p.t === 'word' && !NOT_COLUMNS.has(p.v.toUpperCase()))) column = p.v;
    } else if (depth === 0 && isWordToken(p, 'INVISIBLE')) invisible = true;
  }
  return { table: t.ref, columns: closed ? columns : null, ifNotExists, temporary };
}

/** The new name an ALTER TABLE's `RENAME [TO | AS] name` gives the table, from `k`; null when it renames none. */
function renameTarget(toks: Token[], k: number): TableRef | null {
  while (k < toks.length) {
    const end = commaAt(toks, k);
    if (isWordToken(toks[k], 'RENAME') && !isWordToken(toks[k + 1], 'INDEX', 'KEY', 'COLUMN')) {
      return tableName(toks, isWordToken(toks[k + 1], 'TO', 'AS') ? k + 2 : k + 1)?.ref ?? null;
    }
    k = end + 1;
  }
  return null;
}

/** The index of the next comma outside parentheses from `k`, or the end. */
function commaAt(toks: Token[], k: number): number {
  let depth = 0;
  for (; k < toks.length; k++) {
    if (isPunct(toks[k], '(')) depth++;
    else if (isPunct(toks[k], ')')) depth--;
    else if (depth <= 0 && isPunct(toks[k], ',')) return k;
  }
  return k;
}

/** Where an assignment's value starts, after `=` or `:=` at `k`; -1 when there is none. */
function valueAt(toks: Token[], k: number): number {
  if (isPunct(toks[k], '=')) return k + 1;
  if (isPunct(toks[k], ':') && isPunct(toks[k + 1], '=')) return k + 2;
  return -1;
}

/** A value without the parentheses around it: `('NO_BACKSLASH_ESCAPES')` is the string. */
function unwrap(v: Token[]): Token[] {
  if (!isPunct(v[0], '(')) return v;
  // Where each `(` closes, found in one pass.
  const closes = new Int32Array(v.length).fill(-1);
  const open: number[] = [];
  for (let k = 0; k < v.length; k++) {
    if (isPunct(v[k], '(')) open.push(k);
    else if (isPunct(v[k], ')') && open.length) closes[open.pop()!] = k;
  }
  let lo = 0;
  let hi = v.length - 1;
  while (lo < hi && closes[lo] === hi) {
    lo++;
    hi--;
  }
  return lo ? v.slice(lo, hi + 1) : v;
}

/** The index of the `)` that closes the `(` at `open`, or -1. */
function closing(toks: Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < toks.length; k++) {
    if (isPunct(toks[k], '(')) depth++;
    else if (isPunct(toks[k], ')') && --depth === 0) return k;
  }
  return -1;
}

const MODE_NO_ESCAPES = 1;
const MODE_ANSI_QUOTES = 2;
/** The SQL modes that include ANSI_QUOTES. */
const ANSI_MODES = new Set(['ANSI_QUOTES', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL']);
/** The most of an SQL mode value worked out as text: far more than every mode named together. */
const MODE_TEXT_MAX = 4096;

/** The modes the reader follows in an SQL mode's text, a list of names. */
function modeFlags(mode: string): number {
  let flags = 0;
  for (const part of mode.split(',')) {
    const name = part.trim().toUpperCase();
    if (name === 'NO_BACKSLASH_ESCAPES') flags |= MODE_NO_ESCAPES;
    else if (ANSI_MODES.has(name)) flags |= MODE_ANSI_QUOTES;
  }
  return flags;
}

/** What else ALTER, DROP and RENAME change: none of it a table's columns. */
const OTHER_OBJECTS = [
  'ALGORITHM',
  'DATABASE',
  'DEFINER',
  'EVENT',
  'FUNCTION',
  'INDEX',
  'INSTANCE',
  'LOGFILE',
  'PACKAGE',
  'PREPARE',
  'PROCEDURE',
  'RESOURCE',
  'ROLE',
  'SCHEMA',
  'SEQUENCE',
  'SERVER',
  'SPATIAL',
  'SQL',
  'TABLESPACE',
  'TRIGGER',
  'UNDO',
  'USER',
  'VIEW'
];

/** `@@sql_mode`, `@@SESSION.sql_mode` or `@@GLOBAL.sql_mode` alone: its scope, or null for anything else. */
function modeVariable(toks: Token[]): 'session' | 'global' | null {
  if (!isPunct(toks[0], '@') || !isPunct(toks[1], '@')) return null;
  let k = 2;
  let scope: 'session' | 'global' = 'session';
  if (isPunct(toks[3], '.')) {
    if (isWordToken(toks[2], 'GLOBAL', 'PERSIST', 'PERSIST_ONLY')) scope = 'global';
    else if (!isWordToken(toks[2], 'SESSION', 'LOCAL')) return null;
    k = 4;
  }
  return isWordToken(toks[k], 'SQL_MODE') && k + 1 === toks.length ? scope : null;
}

/** ALTER TABLE changes that leave every column where it was, named as it was. */
const KEY_CHANGES = new Set(['PRIMARY', 'UNIQUE', 'INDEX', 'KEY', 'FULLTEXT', 'SPATIAL', 'CONSTRAINT', 'FOREIGN', 'CHECK', 'PARTITION']);
const TABLE_OPTIONS = new Set([
  'ALGORITHM',
  'ANALYZE',
  'AUTO_INCREMENT',
  'AVG_ROW_LENGTH',
  'CHARACTER',
  'CHARSET',
  'CHECKSUM',
  'COALESCE',
  'COLLATE',
  'COMMENT',
  'COMPRESSION',
  'CONVERT',
  'DEFAULT',
  'DELAY_KEY_WRITE',
  'DISABLE',
  'DISCARD',
  'ENABLE',
  'ENCRYPTION',
  'ENGINE',
  'EXCHANGE',
  'FORCE',
  'IMPORT',
  'KEY_BLOCK_SIZE',
  'LOCK',
  'MAX_ROWS',
  'MIN_ROWS',
  'OPTIMIZE',
  'ORDER',
  'PACK_KEYS',
  'PARTITION',
  'REBUILD',
  'REMOVE',
  'REORGANIZE',
  'REPAIR',
  'ROW_FORMAT',
  'STATS_AUTO_RECALC',
  'STATS_PERSISTENT',
  'STATS_SAMPLE_PAGES',
  'TABLESPACE',
  'TRUNCATE',
  'WITH',
  'WITHOUT'
]);

/** Whether every change of an ALTER TABLE from `k` keeps the table's columns: keys, indexes, and the table's options. */
function keepsColumns(toks: Token[], k: number): boolean {
  while (k < toks.length) {
    const end = commaAt(toks, k);
    const spec = toks.slice(k, end);
    const verb = spec[0]?.t === 'word' ? spec[0].v.toUpperCase() : '';
    const moves = () => spec.some((t) => isWordToken(t, 'FIRST', 'AFTER', 'VISIBLE', 'INVISIBLE'));
    let keeps: boolean;
    if (!spec.length) keeps = true;
    else if (verb === 'ADD' || verb === 'DROP') keeps = isWordToken(spec[1], ...KEY_CHANGES);
    else if (verb === 'MODIFY' || verb === 'ALTER') keeps = !moves();
    else if (verb === 'RENAME') keeps = isWordToken(spec[1], 'INDEX', 'KEY');
    else keeps = TABLE_OPTIONS.has(verb);
    if (!keeps) return false;
    k = end + 1;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Gzip
// ---------------------------------------------------------------------------

/**
 * The stream's bytes, gunzipped when it opens with gzip's magic number (a `.sql.gz`, whatever it is called). A damaged
 * or cut-off compressed stream fails as a DumpError. The source is closed however reading ends. A chunk the reader
 * holds while the source is asked for the next is a copy, so a source may reuse its buffer.
 */
async function* decompressed(source: AsyncIterable<Uint8Array>, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const it = source[Symbol.asyncIterator]();
  let failed = false;
  try {
    const first: Uint8Array[] = [];
    let n = 0;
    let done = false;
    while (n < 2) {
      signal?.throwIfAborted();
      const r = await it.next();
      if (r.done) {
        done = true;
        break;
      }
      if (!r.value.length) continue;
      first.push(new Uint8Array(r.value));
      n += r.value.length;
    }
    const peek = first.length === 1 ? first[0] : Buffer.concat(first);
    let sourceError: unknown;
    const rest = async function* () {
      if (peek.length) yield peek;
      if (done) return;
      for (;;) {
        // Gunzip asks for chunks without giving the reader any bytes: an empty one, or the end of a member.
        signal?.throwIfAborted();
        let r: IteratorResult<Uint8Array>;
        try {
          r = await it.next();
        } catch (e) {
          sourceError = e;
          throw e;
        }
        if (r.done) return;
        if (r.value.length) yield r.value;
      }
    };
    if (!(peek.length >= 2 && peek[0] === 0x1f && peek[1] === 0x8b)) {
      yield* rest();
      return;
    }
    // Gunzip holds a chunk while it asks for the next.
    const copies = async function* () {
      for await (const chunk of rest()) yield Buffer.from(chunk);
    };
    const gunzip = pipeline(Readable.from(copies(), { objectMode: false }), createGunzip(), () => {});
    let out = 0;
    try {
      for await (const chunk of gunzip as AsyncIterable<Buffer>) {
        out += chunk.length;
        yield chunk;
      }
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (e !== sourceError && e !== signal?.reason && typeof code === 'string' && code.startsWith('Z_'))
        throw new DumpCutShort(`its compressed data is cut off or damaged, after ${out.toLocaleString('en-US')} bytes of the dump.`);
      throw e;
    } finally {
      gunzip.destroy();
    }
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    // Closing the source never hides why reading it failed.
    try {
      await it.return?.();
    } catch (e) {
      // oxlint-disable-next-line eslint/no-unsafe-finally -- a failure to close is thrown only when reading succeeded
      if (!failed) throw e;
    }
  }
}
