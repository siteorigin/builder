/**
 * Reading members out of a large ZIP file in place, for imports (#3693): a backup of a whole WordPress site is several
 * GB and tens of thousands of files (ZIP64), and an import needs only a few of them (the database dump, a descriptor,
 * the pictures the content uses). Nothing is extracted. The archive is indexed from its central directory, read
 * through a fixed-size window, and any one member's bytes are streamed on demand, decompressed and checked against the
 * size and CRC-32 the index gives for it. Memory follows the number of members, never the archive's size.
 *
 * The archive is untrusted, so names are held to the project reader's rules (unzip.ts): a name that would leave its
 * folder, or collides with another once normalised, refuses the whole archive. A name that only can't be used safely on
 * this computer (one ending in a dot, as a WordPress installed by wp-cli keeps, #4105) leaves its member out of the list,
 * since an import writes nothing under a member's name: what it reads by name is then not there, and the rest reads as
 * ever. Its bytes still count where the archive's members are checked against each other. Links are listed, never read. Encrypted members, and members compressed in ways Builder cannot read, are listed as such and
 * refused only when read. Open Project's reader (unzip.ts) and its limits are separate and unchanged.
 *
 * An archive opened with a password (a Duplicator backup protected by one, #3711) reads its WinZip AES members too:
 * each member's password verifier is checked before any of its data is read (a wrong password is ArchivePasswordWrong),
 * its data is decrypted as it streams (AES in counter mode, the key from PBKDF2-HMAC-SHA1), and its authentication code
 * (HMAC-SHA1 over what it stores) is checked once all of it has been read, as its CRC-32 is. The password is held only
 * by the open archive, and no error or value it hands back carries it.
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import { createCipheriv, createHmac, pbkdf2, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { addAbortSignal, pipeline, Readable } from 'node:stream';
import { promisify } from 'node:util';
import { createInflateRaw, crc32 } from 'node:zlib';
import { decodeName, entryShape, NameTree, UnusableName, ZipError } from './unzip';

const END_RECORD = 0x06054b50;
const ZIP64_END_RECORD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
/** The extra fields holding a member's 64-bit sizes and offset, and WinZip AES's details. */
const ZIP64_EXTRA = 0x0001;
const AES_EXTRA = 0x9901;
/** The compression method WinZip AES writes in place of the real one, which its extra field then names. */
const AES_METHOD = 99;
/** WinZip AES: a member's salt (by its key's bits), its password verifier, and its authentication code, around its data. */
const AES_SALT: Record<number, number> = { 128: 8, 192: 12, 256: 16 };
const AES_VERIFIER = 2;
const AES_AUTH = 10;
/** PBKDF2's rounds for WinZip AES's keys, as every writer makes them. */
const AES_ROUNDS = 1000;
const derive = promisify(pbkdf2);

/**
 * Said of a member, or a whole archive (a DupArchive, dup-archive.ts), opened with a password it wasn't protected with
 * (#3711): told before any of what it protects is read. It says nothing of the password tried.
 */
export class ArchivePasswordWrong extends ZipError {
  constructor() {
    super('That password isn’t the one the backup was protected with.');
  }
}

/** At most this many members, and this much central directory (read in pieces): a WordPress backup is well inside both. */
export const MAX_MEMBERS = 200_000;
export const MAX_DIRECTORY_BYTES = 64 * 1024 ** 2;
/** At most this many names (files and the folders they imply), so empty folders cannot multiply unseen. */
export const MAX_NAMES = 300_000;
/** How much of the central directory is read at once, and the most a member's stream reads at once. */
const WINDOW = 1024 ** 2;
const CHUNK = 256 * 1024;

const DAMAGED = 'That ZIP file is damaged or incomplete, so it was not opened. Download or copy it again, then try again.';
const TOO_MANY = 'That ZIP file holds more files than SiteOrigin Builder can read, so it was not opened.';
const SPLIT = 'That ZIP file is split into several parts. Join them into one ZIP file, then try again.';
const quote = (path: string) => JSON.stringify(path.slice(0, 120));
const damagedMember = (path: string) =>
  new ZipError(`${quote(path)} in that ZIP file is damaged, so it could not be read. Download or copy the ZIP file again, then try again.`);

/** How a member is encrypted: the original ZIP scheme, WinZip AES, or PKWARE's strong encryption. */
export type ZipEncryption = 'zipcrypto' | 'aes' | 'strong';

/** One member of an archive, as its central directory describes it. */
export interface ZipMember {
  /** Its path in the archive, with forward slashes, checked as the project reader checks names. */
  readonly path: string;
  readonly directory: boolean;
  /** A symbolic link or other special file: listed, never read. */
  readonly special: boolean;
  /** How it is encrypted, if it is: listed, and refused when read. */
  readonly encrypted: ZipEncryption | null;
  /** For WinZip AES, the key's strength in bits (128, 192 or 256). */
  readonly aesBits: number | null;
  /** How its bytes are compressed: 0 stored, 8 deflated (the two that can be read); for WinZip AES, the method inside. */
  readonly method: number;
  readonly crc: number;
  /** Its size once read, and as stored in the archive. */
  readonly size: number;
  readonly compressedSize: number;
  /** Where its local header starts in the archive. With size and crc, this names the member's bytes. */
  readonly offset: number;
}

/** Told how many bytes of an archive's central directory have been read, out of how many. */
export type IndexProgress = (done: number, total: number) => void;

/** A source of an archive's bytes by position: the file itself, or a stand-in in tests. */
export interface ZipSource {
  readonly size: number;
  /** Read into `buffer` from `position`, returning how many bytes were read (fewer only at the end). */
  read(buffer: Buffer, position: number): Promise<number>;
  close(): Promise<void>;
}

/** An indexed archive, open for reading its members until closed. */
export interface ZipArchive {
  /** A ZIP file, or a Duplicator backup saved as a DupArchive (`.daf`, #3707) read the same way (dup-archive.ts). */
  readonly format: 'zip' | 'daf';
  /**
   * Opened with the password that protects it (#3711): a DupArchive whose header keeps a password's hash, or a ZIP file
   * holding members encrypted with WinZip AES, opened with a password.
   */
  readonly sealed: boolean;
  /** Every member, in central directory order. */
  readonly members: readonly ZipMember[];
  /** The member at exactly this path (as `members` spells it), if there is one. */
  get(path: string): ZipMember | undefined;
  /**
   * Only a DupArchive opened to find members where a review found them (#3707), whose `members` is then empty: the file
   * at `path` whose header starts at `offset` (ZipMember.offset), if that is where it is.
   */
  locate?(path: string, offset: number): Promise<ZipMember | undefined>;
  /**
   * Why a member cannot be read (it is a folder, a link, encrypted, or compressed in a way Builder cannot read), in
   * words for the author, or null when it can be.
   */
  unreadable(member: ZipMember): string | null;
  /**
   * A member's bytes as a stream, decompressed, ending in an error if they are not the size and CRC-32 the index
   * gives. Reading is pulled by the consumer, a piece at a time. `maxBytes` refuses a member larger than that up front.
   */
  open(member: ZipMember, opts?: { signal?: AbortSignal; maxBytes?: number }): Readable;
  /**
   * Only an archive opened with a password (#3711): whether `member`, encrypted with WinZip AES, was protected with it,
   * as its password verifier tells, with nothing of what it protects read. Rejects, as damaged, for a member whose
   * encryption can't be read.
   */
  unlocks?(member: ZipMember): Promise<boolean>;
  /** A member's whole contents, refused when larger than `maxBytes`. */
  readBuffer(member: ZipMember, opts: { maxBytes: number; signal?: AbortSignal }): Promise<Buffer>;
  readText(member: ZipMember, opts: { maxBytes: number; signal?: AbortSignal }): Promise<string>;
  /** Stop every read still running and close the file. Safe to call more than once. */
  close(): Promise<void>;
}

/** What the index keeps about a member beyond what it shows. */
interface Placement {
  /** The member's name length in the central directory, which its local header must repeat. */
  nameLength: number;
  /** Where the next member (or the central directory) starts: this member's data must end before it. */
  limit: number;
  /** For WinZip AES, its extra field's version: AE-1 keeps the CRC-32 of what it holds, AE-2 keeps none (zero). */
  aes?: 1 | 2;
}

async function readAt(source: ZipSource, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  for (let done = 0; done < length;) {
    const n = await source.read(buf.subarray(done), position + done);
    if (!n) throw new ZipError(DAMAGED);
    done += n;
  }
  return buf;
}

/** A 64-bit field as a number, or a ZipError when it is past what can be counted exactly (no real file is that big). */
function u64(buf: Buffer, at: number): number {
  const value = buf.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError(DAMAGED);
  return Number(value);
}

/** Where the central directory is, and how many members it lists; `split` when it says it spans several disks. */
interface Directory {
  count: number;
  offset: number;
  size: number;
  split: boolean;
}

/**
 * Every place the central directory could be, from the end of the archive, latest first. The end record is the last 22
 * bytes before a comment of at most 64 KB; a ZIP64 archive has a locator just before it, pointing at a ZIP64 end record
 * that holds the 64-bit count, size and offset. An end record counts when its comment runs exactly to the end of the
 * file and its directory ends right where it (or its ZIP64 end record) starts; bytes that only look like one (in the
 * comment, or a member's data) seldom fit, and readIndex settles the rest. Offsets are taken as they are, so data before
 * the archive (a self-extractor) is only read if the offsets already count it.
 */
async function findDirectories(source: ZipSource): Promise<Directory[]> {
  const { size } = source;
  if (!Number.isSafeInteger(size) || size < 22) throw new ZipError(DAMAGED);
  const tailLength = Math.min(size, 20 + 22 + 0xffff);
  const tailStart = size - tailLength;
  const tail = await readAt(source, tailStart, tailLength);
  const found: Directory[] = [];
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== END_RECORD || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    const at = tailStart + i;
    const disk = tail.readUInt16LE(i + 4);
    const cdDisk = tail.readUInt16LE(i + 6);
    const diskCount = tail.readUInt16LE(i + 8);
    const count = tail.readUInt16LE(i + 10);
    const cdSize = tail.readUInt32LE(i + 12);
    const cdOffset = tail.readUInt32LE(i + 16);
    const zip64 =
      i >= 20 && tail.readUInt32LE(i - 20) === ZIP64_LOCATOR
        ? await zip64Directory(source, tail.subarray(i - 20, i), at - 20, { disk, cdDisk, diskCount, count, cdSize, cdOffset })
        : null;
    // Without ZIP64, a full field is a real value (65,535 members is a count like any other), so only where the
    // directory ends decides.
    if (zip64) found.push(zip64);
    else if (cdOffset + cdSize === at && count * 46 <= cdSize)
      found.push({ count, offset: cdOffset, size: cdSize, split: disk !== 0 || cdDisk !== 0 || diskCount !== count });
  }
  if (!found.length) throw new ZipError(DAMAGED);
  return found;
}

/**
 * The archive's members, from the latest place the directory could be whose directory reads cleanly. One that lists
 * nothing gives way to one that lists something. Only the first few are tried, so a long comment cannot make the
 * directory be read over and over.
 */
async function indexArchive(source: ZipSource, signal?: AbortSignal, onRead?: IndexProgress): ReturnType<typeof readIndex> {
  const candidates = await findDirectories(source);
  // One that lists nothing needs no reading, so only those that list something count against the few tried.
  const listing = candidates.filter((dir) => dir.count > 0).slice(0, 4);
  const empty = candidates.find((dir) => dir.count === 0 && dir.size === 0 && !dir.split);
  let first: unknown = null;
  for (const dir of listing) {
    try {
      if (dir.split) throw new ZipError(SPLIT);
      return await readIndex(source, dir, signal, onRead);
    } catch (e) {
      // A failed read of the file, or a call to stop, is not a candidate that failed to fit.
      if (!(e instanceof ZipError)) throw e;
      first ??= e;
    }
  }
  if (empty) return readIndex(source, empty, signal, onRead);
  throw first ?? new ZipError(candidates.some((dir) => dir.split) ? SPLIT : DAMAGED);
}

/** The directory a ZIP64 locator (at `locatorAt`) points to, or null when it points at nothing that fits. */
async function zip64Directory(
  source: ZipSource,
  locator: Buffer,
  locatorAt: number,
  classic: { disk: number; cdDisk: number; diskCount: number; count: number; cdSize: number; cdOffset: number }
): Promise<Directory | null> {
  const recordAt = locator.readBigUInt64LE(8);
  if (recordAt + 56n > BigInt(locatorAt)) return null;
  const record = await readAt(source, Number(recordAt), 56);
  if (record.readUInt32LE(0) !== ZIP64_END_RECORD) return null;
  // The record's size counts what follows its first 12 bytes, so the record ends right where the locator starts.
  if (recordAt + 12n + record.readBigUInt64LE(4) !== BigInt(locatorAt)) return null;
  const diskCount = record.readBigUInt64LE(24);
  const count = record.readBigUInt64LE(32);
  const cdSize = record.readBigUInt64LE(40);
  const cdOffset = record.readBigUInt64LE(48);
  // The directory lies before the record, so every value here is a safe number once this holds.
  if (cdOffset + cdSize !== recordAt) return null;
  // Values the classic record holds must agree with the ZIP64 ones: full (the sentinel), the same, or cut to their low
  // bits, as some writers leave them.
  const agrees = (value: number, full: bigint, sentinel: number) => value === sentinel || BigInt(value) === full % BigInt(sentinel + 1);
  if (
    ![
      agrees(classic.count, count, 0xffff),
      agrees(classic.diskCount, diskCount, 0xffff),
      agrees(classic.cdSize, cdSize, 0xffffffff),
      agrees(classic.cdOffset, cdOffset, 0xffffffff)
    ].every(Boolean)
  )
    return null;
  const split =
    locator.readUInt32LE(4) !== 0 ||
    locator.readUInt32LE(16) > 1 ||
    record.readUInt32LE(16) !== 0 ||
    record.readUInt32LE(20) !== 0 ||
    diskCount !== count ||
    !agrees(classic.disk, 0n, 0xffff) ||
    !agrees(classic.cdDisk, 0n, 0xffff);
  // A count the directory cannot hold (each member takes at least 46 bytes) fits nothing either.
  if (count * 46n > cdSize) return null;
  return { count: Number(count), offset: Number(cdOffset), size: Number(cdSize), split };
}

/**
 * The central directory, read a window at a time: `take(n)` hands back the next `n` bytes. `onRead` is told how much
 * of it has been read, out of how much, after each window.
 */
function directoryReader(source: ZipSource, start: number, length: number, signal?: AbortSignal, onRead?: IndexProgress) {
  let window: Buffer = Buffer.alloc(0);
  let windowAt = start;
  let at = start;
  const end = start + length;
  return {
    get done() {
      return at === end;
    },
    async take(n: number): Promise<Buffer> {
      if (at + n > end) throw new ZipError(DAMAGED);
      if (at + n > windowAt + window.length) {
        signal?.throwIfAborted();
        window = await readAt(source, at, Math.min(end - at, Math.max(n, WINDOW)));
        windowAt = at;
        onRead?.(windowAt + window.length - start, length);
      }
      const piece = window.subarray(at - windowAt, at - windowAt + n);
      at += n;
      return piece;
    }
  };
}

/** The extra field with this id in `extra`, if there is one. */
function extraField(extra: Buffer, id: number): Buffer | null {
  for (let i = 0; i + 4 <= extra.length;) {
    const length = extra.readUInt16LE(i + 2);
    if (i + 4 + length > extra.length) return null;
    if (extra.readUInt16LE(i) === id) return extra.subarray(i + 4, i + 4 + length);
    i += 4 + length;
  }
  return null;
}

/**
 * What a central directory entry is (entryShape), or null when its name can't be used safely on this computer, though it
 * stays inside its folder: the import passes that member over (#4105).
 */
function usableShape(versionMadeBy: number, external: number, raw: string): ReturnType<typeof entryShape> | null {
  try {
    return entryShape(versionMadeBy, external, raw);
  } catch (e) {
    if (e instanceof UnusableName) return null;
    throw e;
  }
}

/**
 * The members a central directory lists, every name checked and every limit kept before any member is read. A member
 * whose name can't be used (usableShape) is left out of them, its bytes still checked against its neighbours'.
 */
async function readIndex(
  source: ZipSource,
  dir: Directory,
  signal?: AbortSignal,
  onRead?: IndexProgress
): Promise<{ members: ZipMember[]; placements: Map<ZipMember, Placement> }> {
  if (dir.count > MAX_MEMBERS || dir.size > MAX_DIRECTORY_BYTES) throw new ZipError(TOO_MANY);
  // Each listed member takes at least 46 bytes of directory, so a count the directory cannot hold is damage.
  if (dir.count * 46 > dir.size) throw new ZipError(DAMAGED);
  const reader = directoryReader(source, dir.offset, dir.size, signal, onRead);
  const members: ZipMember[] = [];
  const placements = new Map<ZipMember, Placement>();
  /** Where every entry's bytes are, those passed over too: none may share or overlap another's. */
  const spans: Array<{ offset: number; end: number; placement?: Placement }> = [];
  const tree = new NameTree();
  for (let n = 0; n < dir.count; n++) {
    const header = await reader.take(46);
    if (header.readUInt32LE(0) !== CENTRAL_HEADER) throw new ZipError(DAMAGED);
    const versionMadeBy = header.readUInt16LE(4);
    const flags = header.readUInt16LE(8);
    const storedMethod = header.readUInt16LE(10);
    const crc = header.readUInt32LE(16);
    let compressedSize = header.readUInt32LE(20);
    let size = header.readUInt32LE(24);
    const nameLength = header.readUInt16LE(28);
    const extraLength = header.readUInt16LE(30);
    const commentLength = header.readUInt16LE(32);
    let diskStart = header.readUInt16LE(34);
    const external = header.readUInt32LE(38);
    let offset = header.readUInt32LE(42);
    // The name and extra field are copied out of the window, which the next read replaces.
    const variable = Buffer.from(await reader.take(nameLength + extraLength + commentLength));
    const rawName = variable.subarray(0, nameLength);
    const extra = variable.subarray(nameLength, nameLength + extraLength);
    // The ZIP64 extra field holds, in this order, each of these whose 32-bit field is full.
    if (size === 0xffffffff || compressedSize === 0xffffffff || offset === 0xffffffff || diskStart === 0xffff) {
      const zip64 = extraField(extra, ZIP64_EXTRA);
      if (!zip64) throw new ZipError(DAMAGED);
      let at = 0;
      const next = (bytes: 4 | 8) => {
        if (at + bytes > zip64.length) throw new ZipError(DAMAGED);
        const value = bytes === 8 ? u64(zip64, at) : zip64.readUInt32LE(at);
        at += bytes;
        return value;
      };
      if (size === 0xffffffff) size = next(8);
      if (compressedSize === 0xffffffff) compressedSize = next(8);
      if (offset === 0xffffffff) offset = next(8);
      if (diskStart === 0xffff) diskStart = next(4);
    }
    if (diskStart !== 0) throw new ZipError(SPLIT);
    const raw = decodeName(rawName, (flags & 0x800) !== 0, extra);
    const shape = usableShape(versionMadeBy, external, raw);
    let method = storedMethod;
    let encrypted: ZipEncryption | null = null;
    let aesBits: number | null = null;
    let aesVersion: 1 | 2 | undefined;
    if (storedMethod === AES_METHOD) {
      encrypted = 'aes';
      // Version, "AE", the key's strength (1, 2, 3 for 128, 192, 256 bits), then the method inside.
      const aes = extraField(extra, AES_EXTRA);
      const version = aes && aes.length >= 7 ? aes.readUInt16LE(0) : 0;
      // Flagged encrypted as the original scheme flags it (bit 0), never as strong encryption (bit 6).
      if (
        aes &&
        (version === 1 || version === 2) &&
        aes.toString('latin1', 2, 4) === 'AE' &&
        aes[4] >= 1 &&
        aes[4] <= 3 &&
        (flags & 0x41) === 0x01
      ) {
        aesBits = 64 + 64 * aes[4];
        method = aes.readUInt16LE(5);
        aesVersion = version;
      }
    } else if (flags & 0x40) encrypted = 'strong';
    else if (flags & 0x01) encrypted = 'zipcrypto';
    // A stored member's two sizes are the same, unless encryption adds its header.
    if (storedMethod === 0 && !encrypted && compressedSize !== size) throw new ZipError(DAMAGED);
    const end = offset + 30 + nameLength + compressedSize;
    if (end > dir.offset) throw new ZipError(DAMAGED);
    if (!shape) {
      spans.push({ offset, end });
      continue;
    }
    const { path, directory, special } = shape;
    tree.add(path.split('/'), directory);
    if (tree.nodes > MAX_NAMES) throw new ZipError(TOO_MANY);
    const member: ZipMember = Object.freeze({ path, directory, special, encrypted, aesBits, method, crc, size, compressedSize, offset });
    const placement: Placement = { nameLength, limit: dir.offset, ...(aesVersion ? { aes: aesVersion } : {}) };
    members.push(member);
    placements.set(member, placement);
    spans.push({ offset, end, placement });
  }
  // The directory must hold exactly what its end record says.
  if (!reader.done) throw new ZipError(DAMAGED);
  // Each member's bytes must end before the next member starts, one passed over included: members that share or overlap
  // their bytes (a ZIP bomb trick) mean the archive is not what it says it is.
  spans.sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < spans.length; i++) {
    const limit = i + 1 < spans.length ? spans[i + 1].offset : dir.offset;
    if (spans[i].placement) spans[i].placement!.limit = limit;
    if (spans[i].end > limit) throw new ZipError(DAMAGED);
  }
  return { members, placements };
}

/** The bytes from `start`, read in pieces of at most CHUNK. */
async function* readRange(source: ZipSource, start: number, length: number, path: string) {
  for (let position = start, left = length; left > 0;) {
    const buf = Buffer.alloc(Math.min(left, CHUNK));
    const n = await source.read(buf, position);
    if (!n) throw damagedMember(path);
    yield buf.subarray(0, n);
    position += n;
    left -= n;
  }
}

/** What a WinZip AES member stores around its data: its salt and password verifier before it, its authentication code after. */
const aesOverhead = (bits: number) => AES_SALT[bits] + AES_VERIFIER + AES_AUTH;

/** The keys `password` makes for a WinZip AES member with `salt`: its cipher's, its authentication code's, and its verifier. */
async function aesKeys(password: string, salt: Buffer, bits: number): Promise<{ cipher: Buffer; auth: Buffer; verifier: Buffer }> {
  const length = bits / 8;
  const keys = await derive(Buffer.from(password, 'utf8'), salt, AES_ROUNDS, 2 * length + AES_VERIFIER, 'sha1');
  return { cipher: keys.subarray(0, length), auth: keys.subarray(length, 2 * length), verifier: keys.subarray(2 * length) };
}

/**
 * WinZip AES's cipher: AES in counter mode, its counter a little-endian number from 1 for a member's first block, which
 * Node's own counter mode (big-endian) can't make. Each piece is XORed with the counter's blocks encrypted, by where it
 * is in the member's data, so pieces of any length can be read in order.
 */
function aesCounter(key: Buffer) {
  const algorithm = `aes-${key.length * 8}-ecb`;
  let at = 0;
  return (piece: Buffer): Buffer => {
    const first = Math.floor(at / 16);
    const blocks = Math.floor((at + piece.length - 1) / 16) - first + 1;
    const counters = Buffer.alloc(blocks * 16);
    for (let i = 0; i < blocks; i++) {
      const n = first + i + 1;
      counters.writeUInt32LE(n % 0x100000000, i * 16);
      counters.writeUInt32LE(Math.floor(n / 0x100000000), i * 16 + 4);
    }
    const cipher = createCipheriv(algorithm, key, null).setAutoPadding(false);
    const stream = Buffer.concat([cipher.update(counters), cipher.final()]);
    const out = Buffer.allocUnsafe(piece.length);
    const skip = at % 16;
    for (let i = 0; i < piece.length; i++) out[i] = piece[i] ^ stream[skip + i];
    at += piece.length;
    return out;
  };
}

/**
 * Index the archive `source` holds. The source is closed when the archive is, or now if indexing fails. `onIndex` is
 * told how much of the central directory has been read, as it is (a large archive's takes a while on a slow disk).
 * `password` (#3711) opens its WinZip AES members; without one they are unreadable, as other encrypted members are.
 */
export async function readZipArchive(
  source: ZipSource,
  opts: { signal?: AbortSignal; onIndex?: IndexProgress; password?: string } = {}
): Promise<ZipArchive> {
  let index: Awaited<ReturnType<typeof readIndex>>;
  try {
    opts.signal?.throwIfAborted();
    index = await indexArchive(source, opts.signal, opts.onIndex);
    opts.signal?.throwIfAborted();
  } catch (e) {
    await source.close();
    throw e;
  }
  const { members, placements } = index;
  const { password } = opts;
  const byPath = new Map(members.map((m) => [m.path, m]));
  /** A WinZip AES member this archive's password can open: its key's strength is one it says, and the archive has a password. */
  const opens = (member: ZipMember, placement: Placement | undefined) =>
    member.encrypted === 'aes' && password !== undefined && !!placement?.aes && member.aesBits !== null;
  /** Every member stream still open, with the stream that reads the archive for it. */
  const reading = new Map<Readable, Readable>();
  /** Every password check still reading the archive (unlocks): closing waits for them. */
  const unlocking = new Set<Promise<unknown>>();
  let closed: Promise<void> | null = null;

  const unreadable = (member: ZipMember): string | null => {
    if (!placements.has(member)) return 'That file is not in this ZIP file.';
    const name = quote(member.path);
    if (member.directory) return `${name} in that ZIP file is a folder, not a file.`;
    if (member.special) return `${name} in that ZIP file is a link, which SiteOrigin Builder does not read.`;
    if (member.encrypted && !opens(member, placements.get(member)))
      return `${name} in that ZIP file is encrypted, so it could not be read.`;
    if (member.method !== 0 && member.method !== 8)
      return `${name} in that ZIP file uses a kind of compression SiteOrigin Builder cannot read.`;
    return null;
  };

  /** Where the member's data starts, once its local header is checked: one, for the same member, kept the same way. */
  async function dataStart(member: ZipMember, placement: Placement): Promise<number> {
    const local = await readAt(source, member.offset, 30).catch(() => {
      throw damagedMember(member.path);
    });
    // The same method (WinZip AES's in place of the one inside), and encrypted only if the directory says so: with
    // WinZip AES, as the original scheme flags it (bit 0) and never with strong encryption (bit 6).
    const sealed = placement.aes !== undefined;
    const flags = local.readUInt16LE(6) & 0x41;
    if (
      local.readUInt32LE(0) !== LOCAL_HEADER ||
      local.readUInt16LE(8) !== (sealed ? AES_METHOD : member.method) ||
      flags !== (sealed ? 0x01 : 0) ||
      local.readUInt16LE(26) !== placement.nameLength
    ) {
      throw damagedMember(member.path);
    }
    const start = member.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (start + member.compressedSize > placement.limit) throw damagedMember(member.path);
    if (sealed) {
      // WinZip AES's extra field, in the local header too, says what the directory's does: its version, strength and method.
      const extra = await readAt(source, member.offset + 30 + placement.nameLength, local.readUInt16LE(28)).catch(() => {
        throw damagedMember(member.path);
      });
      const aes = extraField(extra, AES_EXTRA);
      if (
        !aes ||
        aes.length < 7 ||
        aes.readUInt16LE(0) !== placement.aes ||
        aes.toString('latin1', 2, 4) !== 'AE' ||
        64 + 64 * aes[4] !== member.aesBits ||
        aes.readUInt16LE(5) !== member.method
      )
        throw damagedMember(member.path);
    }
    return start;
  }

  /** What a WinZip AES member stores ahead of its data (its salt and verifier), and the keys this archive's password makes with it. */
  async function aesHead(member: ZipMember, start: number) {
    const bits = member.aesBits!;
    const saltLength = AES_SALT[bits];
    if (member.compressedSize < aesOverhead(bits)) throw damagedMember(member.path);
    const head = await readAt(source, start, saltLength + AES_VERIFIER).catch(() => {
      throw damagedMember(member.path);
    });
    const keys = await aesKeys(password!, head.subarray(0, saltLength), bits);
    return { keys, verified: timingSafeEqual(keys.verifier, head.subarray(saltLength)) };
  }

  /** The member's bytes as stored: its local header is checked first, then its data is read a piece at a time. */
  async function* stored(member: ZipMember, placement: Placement): AsyncGenerator<Buffer> {
    const start = await dataStart(member, placement);
    // A data descriptor after the bytes (flag bit 3) repeats what the directory already gave, so it is not read.
    if (placement.aes === undefined) return yield* readRange(source, start, member.compressedSize, member.path);
    // WinZip AES (#3711): its password checked before any of its data is read, its data decrypted as it is, and what it
    // stores checked against its authentication code once all of it has been.
    const { keys, verified } = await aesHead(member, start);
    if (!verified) throw new ArchivePasswordWrong();
    const before = AES_SALT[member.aesBits!] + AES_VERIFIER;
    const length = member.compressedSize - before - AES_AUTH;
    // Stored as it is, it holds exactly what it gives.
    if (member.method === 0 && length !== member.size) throw damagedMember(member.path);
    const decrypt = aesCounter(keys.cipher);
    const mac = createHmac('sha1', keys.auth);
    for await (const piece of readRange(source, start + before, length, member.path)) {
      mac.update(piece);
      yield decrypt(piece);
    }
    const code = await readAt(source, start + before + length, AES_AUTH).catch(() => {
      throw damagedMember(member.path);
    });
    if (!timingSafeEqual(mac.digest().subarray(0, AES_AUTH), code)) throw damagedMember(member.path);
  }

  const archive: ZipArchive = {
    format: 'zip',
    sealed: members.some((m) => opens(m, placements.get(m))),
    members,
    get: (path) => byPath.get(path),
    unreadable,
    open(member, { signal, maxBytes } = {}) {
      if (closed) throw new ZipError('That ZIP file has been closed.');
      const problem = unreadable(member);
      if (problem) throw new ZipError(problem);
      if (maxBytes !== undefined && member.size > maxBytes)
        throw new ZipError(`${quote(member.path)} in that ZIP file is too large to read here.`);
      signal?.throwIfAborted();
      const placement = placements.get(member)!;
      const raw = Readable.from(stored(member, placement), { objectMode: false, highWaterMark: CHUNK });
      // What the inflater must take: the member's stored bytes, less what WinZip AES keeps around them.
      const packed = placement.aes === undefined ? member.compressedSize : member.compressedSize - aesOverhead(member.aesBits!);
      const inflate = member.method === 8 ? createInflateRaw() : null;
      const body = inflate ?? raw;
      let bytes = 0;
      let crc = 0;
      // Every stage's errors are heard for as long as it lives: zlib can report damage after it has ended its output.
      let failure: Error | null = null;
      const heard = (err: Error) => void (failure ??= err);
      raw.on('error', heard);
      inflate?.on('error', heard);
      let started = false;
      // Nothing is read until the consumer first asks, so a stream opened and never read costs nothing.
      const start = () => {
        if (started) return;
        started = true;
        body.on('data', (chunk: Buffer) => {
          if (out.destroyed) return;
          bytes += chunk.length;
          if (bytes > member.size) return fail(damagedMember(member.path));
          crc = crc32(chunk, crc);
          if (!out.push(chunk)) body.pause();
        });
        // The member ends only once the stage it reads from has closed, cleanly, having taken exactly the member's
        // stored bytes, and what came out is what the index gives.
        body.once('close', () => {
          if (out.destroyed) return;
          if (failure) return fail(failure);
          if (!body.readableEnded || (inflate && inflate.bytesWritten !== packed)) return fail(damagedMember(member.path));
          // AE-2 keeps no CRC-32 (its authentication code stands for it); every other member's is checked.
          if (bytes !== member.size || (placement.aes !== 2 && crc >>> 0 !== member.crc)) return fail(damagedMember(member.path));
          out.push(null);
        });
        if (inflate) pipeline(raw, inflate, (err) => err && heard(err));
      };
      // The member's stream owns the streams that read it: destroying it (a consumer done early, a signal, the archive
      // closing) destroys them at once, rather than once the next piece arrives.
      const out = new Readable({
        highWaterMark: CHUNK,
        read: () => {
          start();
          body.resume();
        },
        destroy(err, done) {
          raw.destroy();
          inflate?.destroy();
          done(err);
        }
      });
      // A stream nobody listens to (opened, then left, then called off or closed with the archive) has nobody to tell.
      // Its consumer, if it has one, still hears every error.
      out.on('error', () => {});
      const fail = (err: Error) => {
        const code = (err as NodeJS.ErrnoException).code ?? '';
        out.destroy(/^Z_/.test(code) ? damagedMember(member.path) : err);
      };
      if (signal) addAbortSignal(signal, out);
      // The member's stream is the archive's until it and the read under it have both closed: a read in flight settles
      // before `raw` closes, and `out` can outlive `raw` while the inflater still holds its output.
      reading.set(out, raw);
      let open = 2;
      const closedOne = () => void (--open === 0 && reading.delete(out));
      out.once('close', closedOne);
      raw.once('close', closedOne);
      return out;
    },
    ...(password !== undefined
      ? {
          async unlocks(member: ZipMember) {
            if (closed) throw new ZipError('That ZIP file has been closed.');
            const placement = placements.get(member);
            if (!placement || !opens(member, placement))
              throw new ZipError(unreadable(member) ?? `${quote(member.path)} in that ZIP file is not encrypted.`);
            const checked = (async () => (await aesHead(member, await dataStart(member, placement))).verified)();
            unlocking.add(checked);
            try {
              return await checked;
            } finally {
              unlocking.delete(checked);
            }
          }
        }
      : {}),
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
        const open = [...reading];
        for (const [out] of open) {
          out.destroy(new ZipError('That ZIP file has been closed.'));
        }
        // Each read in flight finishes before its stream closes, and each password check before it, so the source is
        // closed only once nothing reads it.
        await Promise.all(open.map(([, raw]) => (raw.closed ? null : new Promise((resolve) => raw.once('close', resolve)))));
        await Promise.allSettled(unlocking);
        await source.close();
      })();
      return closed;
    }
  };
  return archive;
}

/** Index the ZIP file at `file`, keeping it open for reading members until the archive is closed. */
export async function openZipArchive(file: string, opts: { signal?: AbortSignal; password?: string } = {}): Promise<ZipArchive> {
  const fh = await fs.open(file, 'r');
  let size: number;
  try {
    size = (await fh.stat()).size;
  } catch (e) {
    await fh.close();
    throw e;
  }
  const source: ZipSource = {
    size,
    read: async (buffer, position) => (await fh.read(buffer, 0, buffer.length, position)).bytesRead,
    close: () => fh.close()
  };
  return readZipArchive(source, opts);
}
