/**
 * Reading an All-in-One WP Migration backup (`.wpress`, #3703) in place. The format is flat: each member is a
 * 4377-byte header (its name, size, modified time, folder and, in newer backups, the CRC-32 of its bytes, each a
 * NUL-padded field) followed by its bytes, and an end-of-file block closes the archive (in newer backups carrying the
 * size of what comes before it and its CRC-32). See the plugin's `Ai1wm_Archiver`, `Ai1wm_Compressor` and
 * `Ai1wm_Extractor`. Nothing is extracted: the archive is walked header by header, skipping every member's bytes, and a
 * member's bytes are read only when asked for, checked against the CRC-32 its header gives.
 *
 * The archive is untrusted. A header that is not one, a member that runs past the end-of-file block, or an archive
 * without that block refuses the whole archive; nothing is ever written to disk under a member's name, and a member is
 * only ever found by its exact name, so an odd name cannot lead anywhere.
 *
 * A compressed backup (#3708) stores each member but its `package.json` and `multisite.json` as chunks, each a 4-byte
 * big-endian length then up to 512000 of its bytes compressed on their own (zlib, as PHP's `gzcompress` writes it, or
 * bzip2): its header gives the size it takes in the archive and the CRC-32 of its bytes before they were compressed.
 * Its bytes are decompressed a chunk at a time as they are read, and no chunk may take or give more than `MAX_CHUNK`.
 *
 * An encrypted backup (#3709) stores those same members AES-256-CBC encrypted, a chunk at a time, each chunk its own
 * IV then its ciphertext (the plugin's `ai1wm_encrypt_string`), under a key made from the backup's password: when it is
 * also compressed, each chunk is compressed first, then encrypted, then written after its length; when it isn't, every
 * chunk but a member's last holds 512000 of its bytes, which take `SEALED_CHUNK` encrypted. Its `package.json` carries a
 * fixed text encrypted with the password, which tells a wrong password before anything else is read (`WpressKey.signs`).
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import type { FileHandle } from 'node:fs/promises';
import { createDecipheriv, createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import { bunzip2 } from './bzip2';

export class WpressError extends Error {}
/** A member larger than the read of it takes. */
export class WpressTooLarge extends WpressError {}

/** Every header, and the end-of-file block, is this long. */
export const WPRESS_HEADER = 4377;
/** The header's fields: `a255` name, `a14` size, `a12` modified time, `a4088` folder, `a8` CRC-32 (older backups: `a4096` folder, no CRC). */
const NAME = 0;
const SIZE = 255;
const MTIME = 269;
const PATH = 281;
const CRC = 4369;
/** How much of a member is read at a time. */
const CHUNK = 1024 * 1024;
/** The most a compressed chunk may take in the archive, or give once decompressed: the plugin compresses 512000 bytes at a time. */
export const MAX_CHUNK = 1024 * 1024;

/** How a backup's members are compressed, as its `package.json` says (`Compression.Type`). */
export type WpressCompression = 'gzip' | 'bzip2';
/** The members the plugin never compresses (`ai1wm_config_filters`), by their whole path in the archive. */
const NEVER_COMPRESSED = new Set(['package.json', 'multisite.json']);
/** How `member` of a backup compressed with `compression` is stored: its own way, or not at all. */
const storedAs = (member: WpressMember, compression: WpressCompression | null | undefined) =>
  compression && !NEVER_COMPRESSED.has(member.name) ? compression : null;

/** A compressed chunk's bytes, or a throw when it is not one whole stream of at most MAX_CHUNK bytes. */
function decompress(packed: Buffer, compression: WpressCompression): Buffer {
  if (compression === 'bzip2') return bunzip2(packed, MAX_CHUNK);
  // `info` gives the engine, which says how much of the chunk the stream took: anything after it is not the plugin's.
  const { buffer, engine } = inflateSync(packed, { maxOutputLength: MAX_CHUNK, info: true }) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  if (engine.bytesWritten !== packed.length) throw new WpressError('more follows a chunk');
  return buffer;
}

/** The plugin's `AI1WM_SIGN_TEXT`: what an encrypted backup's `EncryptedSignature` is, encrypted with its password. */
const SIGN_TEXT =
  '"How long do you want these messages to remain secret? I want them to remain secret for as long as men are capable of evil." - Neal Stephenson';
/** AES's block, and the IV ahead of every encrypted chunk. */
const BLOCK = 16;
/** What an encrypted chunk of the plugin's 512000 bytes takes, with no compression: its IV, then those bytes padded by a whole block. */
export const SEALED_CHUNK = 512000 + 2 * BLOCK;

/**
 * The key an encrypted backup's password makes (#3709), as the plugin makes it: the first 16 bytes of the password's
 * SHA-1, which OpenSSL pads with NULs to AES-256's 32. It keeps nothing of the password, and none of it ever prints.
 */
export class WpressKey {
  readonly #key: Buffer;
  constructor(password: string) {
    this.#key = Buffer.alloc(32);
    createHash('sha1').update(password, 'utf8').digest().copy(this.#key, 0, 0, 16);
  }
  /** One encrypted chunk (its IV, then its ciphertext) opened; a throw when it is not one this key opens. */
  open(sealed: Buffer): Buffer {
    if (sealed.length < 2 * BLOCK || sealed.length % BLOCK) throw new WpressError('not an encrypted chunk');
    const decipher = createDecipheriv('aes-256-cbc', this.#key, sealed.subarray(0, BLOCK));
    return Buffer.concat([decipher.update(sealed.subarray(BLOCK)), decipher.final()]);
  }
  /** Whether `signature` (an encrypted backup's `EncryptedSignature`) was made with this key's password. */
  signs(signature: unknown): boolean {
    if (typeof signature !== 'string' || signature.length > 4096) return false;
    try {
      return this.open(Buffer.from(signature, 'base64')).toString('latin1') === SIGN_TEXT;
    } catch {
      return false;
    }
  }
  toJSON(): string {
    return '[key]';
  }
}

const DAMAGED = 'it is damaged or incomplete. Download or copy it again, then try again.';
const damagedMember = (name: string) =>
  new WpressError(`${JSON.stringify(name.slice(0, 120))} in it is damaged. Download or copy the backup again, then try again.`);

/** One member of a backup, as its header describes it. */
export interface WpressMember {
  /** Its path in the archive, with forward slashes (`uploads/2024/01/photo.jpg`, `database.sql`). */
  readonly name: string;
  /** Its size in the archive, in bytes. */
  readonly size: number;
  /** The CRC-32 of its bytes as they were before any compression or encryption, when the header gives one. */
  readonly crc: number | null;
  /** Where its header starts: its bytes follow the header. */
  readonly offset: number;
}

/** A source of a backup's bytes by position: an open file, or a stand-in in tests. */
export interface WpressSource {
  readonly size: number;
  /** Read into `buffer` from `position`, returning how many bytes were read (fewer only at the end). */
  read(buffer: Buffer, position: number): Promise<number>;
}

/** A source reading the file open as `handle`, of `size` bytes. The caller closes the handle. */
export const fileSource = (handle: FileHandle, size: number): WpressSource => ({
  size,
  read: async (buffer, position) => (await handle.read(buffer, 0, buffer.length, position)).bytesRead
});

async function readFully(source: WpressSource, buf: Buffer, position: number): Promise<void> {
  for (let done = 0; done < buf.length;) {
    const n = await source.read(buf.subarray(done), position + done);
    if (!n) throw new WpressError(DAMAGED);
    done += n;
  }
}

const UTF8 = new TextDecoder('utf-8');
/** What PHP's trim() takes off a field besides its NUL padding. */
const trimmed = (s: string) => s.replace(/^[ \t\n\r\v]+|[ \t\n\r\v]+$/g, '');

/** A NUL-padded field's text, or null when anything but NULs follows its text. */
function padded(block: Buffer, start: number, length: number): string | null {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  const used = end === -1 ? length : end;
  for (let i = used; i < length; i++) if (field[i] !== 0) return null;
  return UTF8.decode(field.subarray(0, used));
}

const allNul = (block: Buffer, start: number, end: number) => {
  for (let i = start; i < end; i++) if (block[i] !== 0) return false;
  return true;
};

/** A header block read: a member, the end-of-file block (with the size it says comes before it, when it says), or neither. */
type Block = { member: WpressMember } | { eof: { size: number | null } } | null;

function parseBlock(block: Buffer, offset: number): Block {
  const name = padded(block, NAME, SIZE - NAME);
  const size = padded(block, SIZE, MTIME - SIZE);
  if (name === null || size === null) return null;
  if (name === '') {
    // The end-of-file block: all NULs (older backups), or the size before it and the CRC-32 of all of that.
    if (!allNul(block, MTIME, CRC)) return null;
    if (size === '' && allNul(block, CRC, WPRESS_HEADER)) return { eof: { size: null } };
    const crc = block.subarray(CRC, WPRESS_HEADER).toString('latin1');
    return /^\d{1,14}$/.test(size) && /^[0-9a-f]{8}$/i.test(crc) ? { eof: { size: Number(size) } } : null;
  }
  const mtime = padded(block, MTIME, PATH - MTIME);
  // Older backups' folder runs to the end of the block, with no CRC.
  const hasCrc = !allNul(block, CRC, WPRESS_HEADER);
  const path = padded(block, PATH, (hasCrc ? CRC : WPRESS_HEADER) - PATH);
  if (mtime === null || path === null || !/^\d{1,14}$/.test(trimmed(size)) || !/^-?\d*$/.test(trimmed(mtime))) return null;
  let crc: number | null = null;
  if (hasCrc) {
    const text = block.subarray(CRC, WPRESS_HEADER).toString('latin1');
    if (!/^[0-9a-f]{8}$/i.test(text)) return null;
    crc = parseInt(text, 16);
  }
  const file = trimmed(name);
  // Its folder as written: `.` for the archive's root. A name is only ever looked up as it is, never made into a path.
  const folder = trimmed(path);
  if (!file) return null;
  return { member: { name: folder === '' || folder === '.' ? file : `${folder}/${file}`, size: Number(trimmed(size)), crc, offset } };
}

/**
 * Whether the start of a file (`head`) is a backup's: the plugin always writes its `package.json` first, so a first
 * header that reads as one, for that member, is a backup's. Whether the rest of it is whole is for its reader to say.
 */
export function isWpressHead(head: Buffer): boolean {
  if (head.length < WPRESS_HEADER) return false;
  const block = parseBlock(head.subarray(0, WPRESS_HEADER), 0);
  return !!block && 'member' in block && block.member.name === 'package.json';
}

/**
 * Whether `tail`, the last WPRESS_HEADER bytes of a file of `size` bytes whose start isWpressHead, is the end-of-file
 * block a whole backup closes with, saying (when it says) that all the rest of the file comes before it. A backup cut
 * short, or with anything after that block, ends otherwise, which is told here without walking the archive (#4106).
 */
export function isWpressTail(tail: Buffer, size: number): boolean {
  if (tail.length !== WPRESS_HEADER || size < 2 * WPRESS_HEADER) return false;
  const block = parseBlock(tail, size - WPRESS_HEADER);
  return !!block && 'eof' in block && (block.eof.size === null || block.eof.size === size - WPRESS_HEADER);
}

/** The member whose header is at `offset`, or a WpressError when there is none there. */
export async function wpressMemberAt(source: WpressSource, offset: number): Promise<WpressMember> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + WPRESS_HEADER > source.size) throw new WpressError(DAMAGED);
  const buf = Buffer.alloc(WPRESS_HEADER);
  await readFully(source, buf, offset);
  const block = parseBlock(buf, offset);
  if (!block || !('member' in block) || offset + WPRESS_HEADER + block.member.size + WPRESS_HEADER > source.size)
    throw new WpressError(DAMAGED);
  return block.member;
}

/**
 * Every member of the backup, in order, as its headers are read: each member's bytes are skipped, never read. Ends at
 * the end-of-file block, which must close the archive. Throws a WpressError for an archive that is damaged or cut
 * short, and the signal's reason once it is aborted. `onProgress` is told how many of the archive's bytes have been
 * walked past.
 */
export async function* scanWpress(
  source: WpressSource,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): AsyncGenerator<WpressMember> {
  const buf = Buffer.alloc(WPRESS_HEADER);
  let at = 0;
  for (;;) {
    signal?.throwIfAborted();
    onProgress?.(at, source.size);
    if (at + WPRESS_HEADER > source.size) throw new WpressError(DAMAGED);
    await readFully(source, buf, at);
    const block = parseBlock(buf, at);
    if (!block) throw new WpressError(DAMAGED);
    if ('eof' in block) {
      // Only the archive's last block closes it, and one that says what came before it must say so rightly.
      if (at + WPRESS_HEADER !== source.size || (block.eof.size !== null && block.eof.size !== at)) throw new WpressError(DAMAGED);
      onProgress?.(source.size, source.size);
      return;
    }
    const next = at + WPRESS_HEADER + block.member.size;
    // Its bytes must end before the end-of-file block does.
    if (next + WPRESS_HEADER > source.size) throw new WpressError(DAMAGED);
    yield block.member;
    at = next;
  }
}

/** The key that opens `member` of a backup encrypted with `key`'s password, or null for one stored as it is. */
const sealedBy = (member: WpressMember, key: WpressKey | null | undefined) => (key && !NEVER_COMPRESSED.has(member.name) ? key : null);

/**
 * How a member is read: compressed as its backup says, opened with `key` when its backup is encrypted, stopped by
 * `signal`, and telling `onRead` how much of its stored bytes have been read.
 */
export interface MemberRead {
  compression?: WpressCompression | null;
  key?: WpressKey | null;
  signal?: AbortSignal;
  onRead?: (read: number) => void;
}

/** Each compressed chunk of `member`: where it starts in the archive and how many bytes it takes there. */
async function* chunksOf(source: WpressSource, member: WpressMember, signal?: AbortSignal): AsyncGenerator<{ at: number; length: number }> {
  const start = member.offset + WPRESS_HEADER;
  const end = start + member.size;
  const head = Buffer.alloc(4);
  for (let at = start; at < end;) {
    signal?.throwIfAborted();
    if (end - at < 4) throw damagedMember(member.name);
    await readFully(source, head, at).catch(() => {
      throw damagedMember(member.name);
    });
    const length = head.readUInt32BE(0);
    at += 4;
    if (length === 0 || length > MAX_CHUNK || length > end - at) throw damagedMember(member.name);
    yield { at, length };
    at += length;
  }
}

/**
 * A member's bytes, a piece at a time (decompressed, when its backup's `compression` says it is stored compressed),
 * ending in a WpressError when they are not the CRC-32 its header gives (read only once every piece has been). Stops
 * with the signal's reason once it is aborted.
 */
export async function* wpressMemberBytes(
  source: WpressSource,
  member: WpressMember,
  { compression, key, signal, onRead }: MemberRead = {}
): AsyncGenerator<Buffer> {
  const start = member.offset + WPRESS_HEADER;
  const end = start + member.size;
  const codec = storedAs(member, compression);
  const sealed = sealedBy(member, key);
  /** A chunk as it is stored, opened: a throw, as a damaged member, when it is not one its key opens. */
  const open = (bytes: Buffer) => {
    if (!sealed) return bytes;
    try {
      return sealed.open(bytes);
    } catch {
      throw damagedMember(member.name);
    }
  };
  let crc = 0;
  if (codec) {
    for await (const { at, length } of chunksOf(source, member, signal)) {
      const packed = Buffer.allocUnsafe(length);
      await readFully(source, packed, at).catch(() => {
        throw damagedMember(member.name);
      });
      const opened = open(packed);
      let bytes: Buffer;
      try {
        bytes = decompress(opened, codec);
      } catch {
        throw damagedMember(member.name);
      }
      crc = crc32(bytes, crc);
      onRead?.(at + length - start);
      yield bytes;
    }
  } else {
    // Encrypted, each chunk is read whole, as the plugin wrote it: every one but the last takes SEALED_CHUNK.
    const step = sealed ? SEALED_CHUNK : CHUNK;
    for (let at = start; at < end;) {
      signal?.throwIfAborted();
      const buf = Buffer.allocUnsafe(Math.min(step, end - at));
      await readFully(source, buf, at).catch(() => {
        throw damagedMember(member.name);
      });
      const bytes = open(buf);
      crc = crc32(bytes, crc);
      at += buf.length;
      onRead?.(at - start);
      yield bytes;
    }
  }
  if (member.crc !== null && crc >>> 0 !== member.crc) throw damagedMember(member.name);
}

const tooLarge = (member: WpressMember) => new WpressTooLarge(`${JSON.stringify(member.name.slice(0, 120))} in it is too large to read.`);

/**
 * A member's whole bytes, checked against its CRC-32; refused when they are more than `maxBytes`: before any is read
 * when it is stored as it is, as they are decompressed when it is compressed.
 */
export async function readWpressMember(
  source: WpressSource,
  member: WpressMember,
  { maxBytes, ...read }: { maxBytes: number } & MemberRead
): Promise<Buffer> {
  if (!storedAs(member, read.compression) && openedSize(member, read.key) > maxBytes) throw tooLarge(member);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of wpressMemberBytes(source, member, read)) {
    total += chunk.length;
    if (total > maxBytes) throw tooLarge(member);
    // A copy of a small piece, so that it doesn't keep the whole of the buffer it was decompressed into.
    chunks.push(chunk.length < chunk.buffer.byteLength / 2 ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The least an uncompressed member gives once read: its size, less, when it is encrypted, each chunk's IV and the most
 * padding a chunk carries (a whole block). It gives at most a block less one more than that: its last chunk's padding.
 */
function openedSize(member: WpressMember, key: WpressKey | null | undefined): number {
  if (!sealedBy(member, key)) return member.size;
  return Math.max(0, member.size - Math.ceil(member.size / SEALED_CHUNK) * 2 * BLOCK);
}

/** How much of a member the plugin compresses at a time (`READ_CHUNK_SIZE`): every chunk but a member's last holds this much. */
const PLUGIN_CHUNK = 512000;

/**
 * Whether `member` gives at most `maxBytes` once read, as a size: at most `maxBytes` when it does, and over it, as near
 * as is known, when it doesn't. That is its size in the archive, less each chunk's IV and padding when it is encrypted
 * (#3709; its last chunk is opened when that padding could take it past `maxBytes`), unless its backup's `compression`
 * stores it compressed. Then its chunks' headers are read, and the chunks are decompressed (counted, never kept) only when there
 * are too many of them to fit at MAX_CHUNK each, and only until they give more than `maxBytes`; a size over it is then
 * at least the plugin's chunk times how many there are. Rejects, as reading it would, for a member whose chunks are
 * damaged.
 */
export async function wpressMemberSize(
  source: WpressSource,
  member: WpressMember,
  maxBytes: number,
  { compression, key, signal }: Pick<MemberRead, 'compression' | 'key' | 'signal'> = {}
): Promise<number> {
  if (!storedAs(member, compression)) {
    const least = openedSize(member, key);
    const sealed = sealedBy(member, key);
    // A sealed member's last chunk is an IV and whole blocks: any other length is damage, however small it looks.
    if (sealed && member.size > 0) {
      const tail = member.size - (Math.ceil(member.size / SEALED_CHUNK) - 1) * SEALED_CHUNK;
      if (tail < 2 * BLOCK || tail % BLOCK) throw damagedMember(member.name);
    }
    if (!sealed || member.size === 0 || least > maxBytes || least + BLOCK - 1 <= maxBytes) return least;
    // Within its last chunk's padding of the limit: that chunk is opened to tell. Every chunk before it gives 512000.
    const before = Math.ceil(member.size / SEALED_CHUNK) - 1;
    const sealedLast = Buffer.allocUnsafe(member.size - before * SEALED_CHUNK);
    await readFully(source, sealedLast, member.offset + WPRESS_HEADER + before * SEALED_CHUNK).catch(() => {
      throw damagedMember(member.name);
    });
    try {
      return before * PLUGIN_CHUNK + sealed.open(sealedLast).length;
    } catch {
      throw damagedMember(member.name);
    }
  }
  let chunks = 0;
  for await (const _ of chunksOf(source, member, signal)) chunks++;
  // Too few chunks to give more than it may: it fits, and its every chunk but the last holds the plugin's chunk.
  if (chunks * MAX_CHUNK <= maxBytes) return Math.min(chunks * PLUGIN_CHUNK, maxBytes);
  let total = 0;
  for await (const chunk of wpressMemberBytes(source, member, { compression, key, signal }))
    if ((total += chunk.length) > maxBytes) return Math.max(total, chunks * PLUGIN_CHUNK);
  return total;
}
