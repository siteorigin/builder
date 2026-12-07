/**
 * Reading members out of a DupArchive (`.daf`, #3707) in place: the archive format Duplicator writes a backup in when
 * its host has no ZIP, or its author picks it. It is a stream of tagged headers with no list of contents:
 *
 * - the archive's header, `<A><V>5.0.1</V><X>{flags}</X><P>{password hash}</P></A>` from version 5, or before it
 *   `<A><V>4.0.0</V><C>{compressed}</C></A>`;
 * - a folder's header, `<D><MT>…</MT><P>…</P><RPL>{length}</RPL><RP>{path}</RP></D>`;
 * - a file's header, `<F><FS>{size}</FS><MT>…</MT><P>…</P><X>{flags, from version 5}</X><HA>{CRC-32}</HA><RPL>…</RPL><RP>…</RP></F>`,
 *   followed, unless the file is empty, by globs `<G><OS>{size}</OS><SS>{stored size}</SS><HA>{CRC-32}</HA></G>` and
 *   their bytes (each deflated on its own when the file is compressed) until they hold the whole file.
 *
 * The archive is indexed by walking those headers through a fixed-size window, every glob's bytes passed over unread,
 * and is then read as zip-members.ts reads a ZIP file (the same ZipArchive), so whatever reads a Duplicator backup's ZIP
 * file reads its DupArchive too. A member's bytes are read only when asked for, each glob checked against the size and
 * CRC-32 its header gives (of its bytes as stored before version 5, of what they hold from it), and the whole file
 * against its header's.
 *
 * An archive protected by a password (#3711) keeps a SHA-512 `crypt()` hash of it in its header (`<P>`): it is opened
 * only with a password that hash was made from, checked before anything past the header is read (DupArchiveLocked
 * with none, ArchivePasswordWrong with another). Each glob of a file flagged encrypted is then its IV and its bytes,
 * deflated first when the file is compressed, encrypted with AES-256-CBC under a key the password makes: from version
 * 5.0.1 the first 32 characters of its SHA-256 in hex, before it the password itself, as PHP's OpenSSL pads or cuts a
 * key. The glob's hash, of what it holds, tells a glob that was changed. The password is held only by the open archive.
 *
 * The archive is untrusted: names are held to the project reader's rules (unzip.ts), sizes to what the file holds, and
 * a header that is not one ends the read as damaged. As in a ZIP file (zip-members.ts), a name that only can't be used
 * safely on this computer leaves its file or folder out of the list (#4105), its globs still walked. Nothing here depends on Electron, so it is unit tested directly.
 */
import { createDecipheriv, createHash } from 'node:crypto';
import { Readable, addAbortSignal } from 'node:stream';
import { promisify } from 'node:util';
import { crc32, inflateRaw, type ZlibOptions } from 'node:zlib';
import { shaCryptMatches } from './sha-crypt';
import { NameTree, UnusableName, ZipError, safeEntryPath } from './unzip';
import {
  ArchivePasswordWrong,
  MAX_MEMBERS,
  MAX_NAMES,
  type IndexProgress,
  type ZipArchive,
  type ZipMember,
  type ZipSource
} from './zip-members';

/** Raw inflate with `info`, which also hands back how many bytes it consumed. */
const inflate = promisify(inflateRaw) as unknown as (
  buffer: Buffer,
  opts: ZlibOptions & { info: true }
) => Promise<{ buffer: Buffer; engine: { bytesWritten: number } }>;

/** Whether the start of a file is a DupArchive's: its header, `<A><V>`. */
export const isDupArchive = (bytes: Buffer) => bytes.subarray(0, 6).toString('latin1') === '<A><V>';

/** Said of an archive Duplicator protected with a password, opened without one (#3711). */
export class DupArchiveLocked extends ZipError {
  constructor() {
    super('That backup is protected by a password, so it was not opened.');
  }
}

const DAMAGED = 'That backup is damaged or incomplete, so it was not opened. Download or copy it again, then try again.';
const TOO_MANY = 'That backup holds more files than SiteOrigin Builder can read, so it was not opened.';
const damaged = () => new ZipError(DAMAGED);
const quote = (path: string) => JSON.stringify(path.slice(0, 120));
const damagedMember = (path: string) =>
  new ZipError(`${quote(path)} in the backup is damaged, so it could not be read. Download or copy the backup again, then try again.`);

/** Duplicator's flags: the files are deflated, or encrypted. */
const FLAG_COMPRESS = 1;
const FLAG_CRYPT = 2;
/** AES's block, and the IV ahead of every encrypted glob. */
const BLOCK = 16;
/** The longest a header's field is read as (Duplicator's own reader stops there too), and a path's longest. */
const MAX_FIELD = 1024;
const MAX_PATH_BYTES = 4096;
/**
 * The most a glob is taken to hold, and to store: Duplicator's hold 1 MB of a file, and deflating never grows them much
 * past it. A glob is inflated whole, so this bounds what reading one holds in memory.
 */
const MAX_GLOB = 64 * 1024 ** 2;
/**
 * How much of the archive is read at once while it is indexed: enough for the headers of many small files at once, and
 * little enough that a large file's headers, a glob of up to 1 MB apart, are read without the bytes between them.
 */
const WINDOW = 64 * 1024;
/** A CRC-32 as Duplicator writes it (PHP's `crc32b`); a file too large to hash has 32 zeros in its place. */
const CRC = /^[0-9a-f]{8}$/i;
const UNHASHED = '0'.repeat(32);
/**
 * A password's hash as Duplicator writes one (`crypt()` with its `$6$rounds=50000$` and a salt of 16): it checks a
 * password only by making that same hash again, so one of any other shape opens with no password.
 */
const PASSWORD_HASH = /^\$6\$rounds=50000\$[./0-9A-Za-z]{16}\$[./0-9A-Za-z]{85}[./01]$/;
const NUMBER = /^\d{1,15}$/;

/** What the index keeps about a file beyond what its member shows. */
interface Placement {
  /** Where its first glob's header is: its globs are walked again from there when it is read. */
  first: number;
  /** Its CRC-32 is known (its header gives one): the whole file is checked against it too. */
  crc: boolean;
}

async function readAt(source: ZipSource, position: number, length: number, fail: () => Error): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  for (let done = 0; done < length;) {
    const n = await source.read(buf.subarray(done), position + done);
    if (!n) throw fail();
    done += n;
  }
  return buf;
}

/**
 * The archive read forward from `start` through a window of `window` bytes: `peek(n)` hands back the next `n` bytes,
 * `take(n)` moves past them too. Anything that is not as it must be is `fail()`. `onRead` is told how far the window
 * has reached, out of the archive's size, each time it moves.
 */
function cursor(
  source: ZipSource,
  opts: { start?: number; window?: number; fail?: () => Error; signal?: AbortSignal; onRead?: IndexProgress } = {}
) {
  const { size } = source;
  const fail = opts.fail ?? damaged;
  const span = opts.window ?? WINDOW;
  let window: Buffer = Buffer.alloc(0);
  let windowAt = 0;
  let at = opts.start ?? 0;
  const c = {
    get at() {
      return at;
    },
    get left() {
      return size - at;
    },
    fail,
    /** The next `n` bytes (fewer only at the end of the archive), without moving past them. */
    async peek(n: number): Promise<Buffer> {
      n = Math.min(n, size - at);
      if (at < windowAt || at + n > windowAt + window.length) {
        opts.signal?.throwIfAborted();
        window = await readAt(source, at, Math.min(size - at, Math.max(n, span)), fail);
        windowAt = at;
        opts.onRead?.(windowAt + window.length, size);
      }
      return window.subarray(at - windowAt, at - windowAt + n);
    },
    async take(n: number): Promise<Buffer> {
      if (n > size - at) throw fail();
      const piece = await c.peek(n);
      at += n;
      return piece;
    },
    /** Pass over the next `n` bytes, unread. */
    skip(n: number) {
      if (n > size - at) throw fail();
      at += n;
    },
    /** The literal `text` next. */
    async expect(text: string) {
      if ((await c.take(text.length)).toString('latin1') !== text) throw fail();
    },
    /** The field `<tag>…</tag>` next, as Duplicator writes one: its value's bytes, at most MAX_FIELD of them. */
    async field(tag: string): Promise<Buffer> {
      await c.expect(`<${tag}>`);
      const end = `</${tag}>`;
      const ahead = await c.peek(MAX_FIELD + end.length);
      const found = ahead.indexOf(end, 0, 'latin1');
      if (found < 0) throw fail();
      const value = Buffer.from(ahead.subarray(0, found));
      at += found + end.length;
      return value;
    },
    /** A field holding a size or a length: digits, and a number that can be counted exactly. */
    async number(tag: string): Promise<number> {
      const text = (await c.field(tag)).toString('latin1');
      if (!NUMBER.test(text)) throw fail();
      return Number(text);
    },
    /** Duplicator's flags, from version 5: two bytes, little-endian. */
    async flags(): Promise<number> {
      const x = await c.field('X');
      if (x.length !== 2) throw fail();
      return x.readUInt16LE(0);
    }
  };
  return c;
}

type Cursor = ReturnType<typeof cursor>;

/** Whether version `version` (digits and dots) is at least 5.0.1, as PHP's version_compare tells: a part left out is less than any. */
function atLeast501(version: string): boolean {
  const parts = version.split('.').map(Number);
  const wanted = [5, 0, 1];
  for (let i = 0; i < wanted.length; i++) {
    if (parts[i] === undefined) return false;
    if (parts[i] !== wanted[i]) return parts[i] > wanted[i];
  }
  return true;
}

/** The key password `password` makes for the globs of an archive of `version`, as Duplicator makes it (DupArchive::decrypt). */
function globKey(password: string, version: string): Buffer {
  const key = Buffer.alloc(32);
  // From 5.0.1 the password's SHA-256 in hex, of which AES-256 takes 32 characters; before it the password, padded with NULs or cut.
  if (atLeast501(version)) key.write(createHash('sha256').update(password, 'utf8').digest('hex').slice(0, 32), 'latin1');
  else Buffer.from(password, 'utf8').copy(key, 0, 0, 32);
  return key;
}

/**
 * The archive's header: its version from 5 or before it, its flags, and when it is protected by a password (#3711) the
 * key `password` makes for its globs, once its hash says it is the archive's. Throws DupArchiveLocked for one protected
 * by a password opened without one, and ArchivePasswordWrong with another; one whose hash isn't one Duplicator writes,
 * or flagged encrypted with no hash to tell its password, is damaged.
 */
async function readHeader(c: Cursor, password?: string): Promise<{ v5: boolean; flags: number; key: Buffer | null }> {
  await c.expect('<A>');
  const version = (await c.field('V')).toString('latin1');
  const parts = /^(\d{1,4})(?:\.\d{1,6}){0,3}$/.exec(version);
  if (!parts) throw c.fail();
  const v5 = Number(parts[1]) >= 5;
  let flags: number;
  let key: Buffer | null = null;
  if (v5) {
    flags = await c.flags();
    const hash = (await c.field('P')).toString('latin1');
    if (hash.length) {
      if (!PASSWORD_HASH.test(hash)) throw c.fail();
      await c.expect('</A>');
      if (password === undefined) throw new DupArchiveLocked();
      if (!(await shaCryptMatches(password, hash))) throw new ArchivePasswordWrong();
      return { v5, flags, key: globKey(password, version) };
    }
    if (flags & FLAG_CRYPT) throw c.fail();
  } else {
    // PHP's FILTER_VALIDATE_BOOLEAN: these are true, anything else false.
    flags = /^(?:1|true|on|yes)$/i.test((await c.field('C')).toString('latin1').trim()) ? FLAG_COMPRESS : 0;
  }
  await c.expect('</A>');
  return { v5, flags, key };
}

/**
 * Whether `head` (the start of a file that isDupArchive) is a DupArchive's header Import can read: `locked` when it is
 * protected by a password (#3711), which reading it asks for, `damaged` when it is not a header Duplicator writes.
 * Nothing past the header is looked at.
 */
export async function dupArchiveHeader(head: Buffer): Promise<'readable' | 'locked' | 'damaged'> {
  const source: ZipSource = {
    size: head.length,
    read: async (buffer, position) => head.copy(buffer, 0, position, Math.min(head.length, position + buffer.length)),
    close: async () => undefined
  };
  try {
    await readHeader(cursor(source));
    return 'readable';
  } catch (e) {
    if (e instanceof DupArchiveLocked) return 'locked';
    if (e instanceof ZipError) return 'damaged';
    throw e;
  }
}

/**
 * A header's path (`<RPL>` bytes long), checked as the project reader checks a name, and its closing tags: null for a
 * name that can't be used safely on this computer, though it stays inside its folder, which is passed over (#4105).
 */
async function readPath(c: Cursor, close: string): Promise<string | null> {
  const length = await c.number('RPL');
  if (length < 1 || length > MAX_PATH_BYTES) throw c.fail();
  await c.expect('<RP>');
  const raw = (await c.take(length)).toString('utf8');
  await c.expect(`</RP>${close}`);
  try {
    return safeEntryPath(raw);
  } catch (e) {
    if (e instanceof UnusableName) return null;
    throw e instanceof ZipError ? new ZipError(e.message.replace(/^That ZIP file/, 'That backup')) : e;
  }
}

/**
 * The next glob's header of a file of `size` bytes, `held` of them in the globs before it, kept as `flags` say: what
 * it holds and stores, and its CRC-32. One that holds or stores nothing, more than the file has left, or more than a
 * glob ever does, or (kept as it is) stores other than it holds, or (encrypted) stores other than an IV and whole
 * blocks, is not one Duplicator writes.
 */
async function readGlob(c: Cursor, size: number, held: number, flags: number): Promise<{ original: number; stored: number; hash: string }> {
  await c.expect('<G>');
  const original = await c.number('OS');
  const stored = await c.number('SS');
  const hash = (await c.field('HA')).toString('latin1');
  await c.expect('</G>');
  if (!original || !stored || held + original > size || original > MAX_GLOB || stored > MAX_GLOB || !CRC.test(hash)) throw c.fail();
  if (!(flags & (FLAG_COMPRESS | FLAG_CRYPT)) && stored !== original) throw c.fail();
  if (
    flags & FLAG_CRYPT &&
    (stored % BLOCK || stored < 2 * BLOCK || (!(flags & FLAG_COMPRESS) && stored !== BLOCK + (Math.floor(original / BLOCK) + 1) * BLOCK))
  )
    throw c.fail();
  return { original, stored, hash: hash.toLowerCase() };
}

/**
 * A file's header after its `<F>`: its size, flags (its own from version 5, else the archive's), CRC-32 field and path,
 * null when it is passed over (readPath).
 */
async function readFileHeader(
  c: Cursor,
  v5: boolean,
  archiveFlags: number
): Promise<{ size: number; flags: number; hash: string; path: string | null }> {
  const size = await c.number('FS');
  await c.field('MT');
  await c.field('P');
  const flags = v5 ? await c.flags() : archiveFlags;
  const hash = (await c.field('HA')).toString('latin1');
  // A CRC-32, or the zeros of a file too large to hash: anything else is no hash Duplicator writes.
  if (!CRC.test(hash) && hash !== UNHASHED) throw c.fail();
  const path = await readPath(c, '</F>');
  return { size, flags, hash, path };
}

/** The member a file's header describes, at `offset`, whose globs (`compressedSize` of them stored) follow it. */
function fileMember(
  header: { size: number; flags: number; hash: string; path: string },
  offset: number,
  compressedSize: number
): { member: ZipMember; crc: boolean } {
  const known = CRC.test(header.hash);
  const encrypted = header.flags & FLAG_CRYPT ? 'aes' : null;
  const member: ZipMember = Object.freeze({
    path: header.path,
    directory: false,
    special: false,
    encrypted,
    aesBits: encrypted ? 256 : null,
    method: header.flags & FLAG_COMPRESS ? 8 : 0,
    crc: known ? parseInt(header.hash, 16) >>> 0 : 0,
    size: header.size,
    compressedSize,
    offset
  });
  return { member, crc: known };
}

/** The members the archive's headers list, every name checked and every limit kept before any member is read. */
async function readIndex(
  source: ZipSource,
  password: string | undefined,
  signal?: AbortSignal,
  onRead?: IndexProgress
): Promise<{ v5: boolean; archiveFlags: number; key: Buffer | null; members: ZipMember[]; placements: Map<ZipMember, Placement> }> {
  let reported = 0;
  const c = cursor(source, { signal, onRead: onRead && ((done, total) => onRead((reported = done), total)) });
  const { v5, flags: archiveFlags, key } = await readHeader(c, password);
  const members: ZipMember[] = [];
  const placements = new Map<ZipMember, Placement>();
  const tree = new NameTree();
  /** Every file and folder walked, those passed over too. */
  let walked = 0;
  const add = (path: string | null, directory: boolean) => {
    if (++walked > MAX_MEMBERS) throw new ZipError(TOO_MANY);
    if (path === null) return;
    try {
      tree.add(path.split('/'), directory);
    } catch (e) {
      throw e instanceof ZipError ? new ZipError(e.message.replace(/^That ZIP file/, 'That backup')) : e;
    }
    if (tree.nodes > MAX_NAMES) throw new ZipError(TOO_MANY);
  };
  while (c.left > 0) {
    const offset = c.at;
    const marker = (await c.take(3)).toString('latin1');
    if (marker === '<D>') {
      await c.field('MT');
      await c.field('P');
      const path = await readPath(c, '</D>');
      add(path, true);
      if (path === null) continue;
      members.push(
        Object.freeze({
          path,
          directory: true,
          special: false,
          encrypted: null,
          aesBits: null,
          method: 0,
          crc: 0,
          size: 0,
          compressedSize: 0,
          offset
        })
      );
      continue;
    }
    if (marker !== '<F>') throw damaged();
    const header = await readFileHeader(c, v5, archiveFlags);
    const { size, path } = header;
    add(path, false);
    // Its globs, until they hold the whole file: each header read, its bytes passed over. An empty file has none.
    const first = c.at;
    let compressedSize = 0;
    for (let held = 0; held < size;) {
      const glob = await readGlob(c, size, held, header.flags);
      c.skip(glob.stored);
      held += glob.original;
      compressedSize += glob.stored;
    }
    if (path === null) continue;
    const { member, crc } = fileMember({ ...header, path }, offset, compressedSize);
    members.push(member);
    placements.set(member, { first, crc });
  }
  // The whole archive walked: said, when its last window stopped short of its end (a large file's last glob after it).
  if (reported < source.size) onRead?.(source.size, source.size);
  return { v5, archiveFlags, key, members, placements };
}

/**
 * Index the DupArchive `source` holds. The source is closed when the archive is, or now if indexing fails. `onIndex`
 * is told how much of the archive has been read, out of how much, as it is: a large backup's headers take a while to
 * walk on a slow disk. With `locate`, only the archive's own header is read: it lists no members, and each is found
 * by `locate` where a review found it (its header's offset), so reading a few files of it never walks the rest.
 * `password` opens one protected by a password (#3711), checked against its header's hash before anything else is read.
 */
export async function readDupArchive(
  source: ZipSource,
  opts: { signal?: AbortSignal; onIndex?: IndexProgress; locate?: boolean; password?: string } = {}
): Promise<ZipArchive> {
  let index: Awaited<ReturnType<typeof readIndex>>;
  try {
    opts.signal?.throwIfAborted();
    if (opts.locate) {
      const { v5, flags, key } = await readHeader(cursor(source, { window: 4096 }), opts.password);
      index = { v5, archiveFlags: flags, key, members: [], placements: new Map() };
    } else index = await readIndex(source, opts.password, opts.signal, opts.onIndex);
    opts.signal?.throwIfAborted();
  } catch (e) {
    await source.close();
    throw e;
  }
  const { v5, archiveFlags, key, members, placements } = index;
  const byPath = new Map(members.map((m) => [m.path, m]));
  const listed = new Set(members);
  /** The files `locate` looked for, by where their headers are: each looked for once, however often it is asked for. */
  const located = new Map<number, Promise<ZipMember | undefined>>();
  /** Every member stream still open. */
  const reading = new Set<Readable>();
  let closed: Promise<void> | null = null;

  const unreadable = (member: ZipMember): string | null => {
    if (!listed.has(member)) return 'That file is not in this backup.';
    const name = quote(member.path);
    if (member.directory) return `${name} in the backup is a folder, not a file.`;
    // Encrypted, it is read only with the archive's password (#3711).
    if (member.encrypted && !key) return `${name} in the backup is encrypted, so it could not be read.`;
    return null;
  };

  /**
   * The member's bytes, a glob at a time: its globs' headers walked again from its first, each glob's bytes read,
   * decrypted when the file is encrypted (#3711), inflated on their own when it is compressed, and checked, then the
   * whole file.
   */
  async function* content(member: ZipMember, placement: Placement): AsyncGenerator<Buffer> {
    const fail = () => damagedMember(member.path);
    // A glob's header is short: a small window reads it without the bytes after it.
    const c = cursor(source, { start: placement.first, window: 4096, fail });
    let crc = 0;
    const sealed = member.encrypted ? key : null;
    const flags = (member.method === 8 ? FLAG_COMPRESS : 0) | (sealed ? FLAG_CRYPT : 0);
    for (let held = 0; held < member.size;) {
      const glob = await readGlob(c, member.size, held, flags);
      const stored = await readAt(source, c.at, glob.stored, fail);
      c.skip(glob.stored);
      let bytes: Buffer = stored;
      if (sealed) {
        // Its IV, then its bytes: a glob this key doesn't open (its padding wrong) is damaged.
        try {
          const decipher = createDecipheriv('aes-256-cbc', sealed, stored.subarray(0, BLOCK));
          bytes = Buffer.concat([decipher.update(stored.subarray(BLOCK)), decipher.final()]);
        } catch {
          throw fail();
        }
      }
      if (member.method === 8) {
        // Every stored byte is the glob's deflated data, and it holds exactly what its header says, never more.
        const packed = bytes;
        const { buffer, engine } = await inflate(packed, { maxOutputLength: Math.max(glob.original, 1), info: true }).catch(() => {
          throw fail();
        });
        if (engine.bytesWritten !== packed.length) throw fail();
        bytes = buffer;
      }
      // A glob's hash is of its bytes as stored before version 5, of what they hold from it.
      const hashed = (crc32(v5 ? bytes : stored) >>> 0).toString(16).padStart(8, '0');
      if (bytes.length !== glob.original || hashed !== glob.hash) throw fail();
      held += glob.original;
      crc = crc32(bytes, crc);
      yield bytes;
    }
    if (placement.crc && crc >>> 0 !== member.crc) throw fail();
  }

  /** The file whose header is at `offset`, or undefined when no file's header starts there. */
  async function fileAt(offset: number): Promise<ZipMember | undefined> {
    try {
      const c = cursor(source, { start: offset, window: 4096 });
      await c.expect('<F>');
      const header = await readFileHeader(c, v5, archiveFlags);
      if (header.path === null) return undefined;
      const { member, crc } = fileMember({ ...header, path: header.path }, offset, 0);
      listed.add(member);
      placements.set(member, { first: c.at, crc });
      return member;
    } catch (e) {
      if (e instanceof ZipError) return undefined;
      throw e;
    }
  }

  /** The file at `path` whose header is at `offset`; undefined when no header there names it. Closing waits for it. */
  async function locate(path: string, offset: number): Promise<ZipMember | undefined> {
    if (closed) throw new ZipError('That backup has been closed.');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.size) return undefined;
    let found = located.get(offset);
    if (!found) located.set(offset, (found = fileAt(offset)));
    const member = await found;
    return member?.path === path ? member : undefined;
  }

  const archive: ZipArchive = {
    format: 'daf',
    sealed: key !== null,
    members,
    get: (path) => byPath.get(path),
    ...(opts.locate ? { locate } : {}),
    unreadable,
    open(member, { signal, maxBytes } = {}) {
      if (closed) throw new ZipError('That backup has been closed.');
      const problem = unreadable(member);
      if (problem) throw new ZipError(problem);
      if (maxBytes !== undefined && member.size > maxBytes)
        throw new ZipError(`${quote(member.path)} in the backup is too large to read here.`);
      signal?.throwIfAborted();
      const out = Readable.from(content(member, placements.get(member)!), { objectMode: false });
      // A stream nobody listens to (opened, then left, then called off or closed with the archive) has nobody to tell.
      out.on('error', () => {});
      if (signal) addAbortSignal(signal, out);
      reading.add(out);
      out.once('close', () => reading.delete(out));
      return out;
    },
    async readBuffer(member, { maxBytes, signal }) {
      const chunks: Buffer[] = [];
      for await (const chunk of archive.open(member, { maxBytes, signal })) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    async readText(member, opts) {
      return (await archive.readBuffer(member, opts)).toString('utf8');
    },
    close() {
      closed ??= (async () => {
        // A file still being looked for reads the archive too: it is found (or not) before the archive closes.
        await Promise.allSettled(located.values());
        const open = [...reading];
        // Each stream closes once the read it has in flight settles, so the source is closed only once nothing reads it.
        await Promise.all(
          open.map((out) => {
            const done = out.closed ? null : new Promise((resolve) => out.once('close', resolve));
            out.destroy(new ZipError('That backup has been closed.'));
            return done;
          })
        );
        await source.close();
      })();
      return closed;
    }
  };
  return archive;
}
