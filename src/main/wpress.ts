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
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import type { FileHandle } from 'node:fs/promises';
import { crc32 } from 'node:zlib';

export class WpressError extends Error {}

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

const DAMAGED = 'it is damaged or incomplete. Download or copy it again, then try again.';
const damagedMember = (name: string) => new WpressError(`${JSON.stringify(name.slice(0, 120))} in it is damaged. Download or copy the backup again, then try again.`);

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
export const fileSource = (handle: FileHandle, size: number): WpressSource => ({ size, read: async (buffer, position) => (await handle.read(buffer, 0, buffer.length, position)).bytesRead });

async function readFully(source: WpressSource, buf: Buffer, position: number): Promise<void> {
  for (let done = 0; done < buf.length; ) {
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

/** The member whose header is at `offset`, or a WpressError when there is none there. */
export async function wpressMemberAt(source: WpressSource, offset: number): Promise<WpressMember> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + WPRESS_HEADER > source.size) throw new WpressError(DAMAGED);
  const buf = Buffer.alloc(WPRESS_HEADER);
  await readFully(source, buf, offset);
  const block = parseBlock(buf, offset);
  if (!block || !('member' in block) || offset + WPRESS_HEADER + block.member.size + WPRESS_HEADER > source.size) throw new WpressError(DAMAGED);
  return block.member;
}

/**
 * Every member of the backup, in order, as its headers are read: each member's bytes are skipped, never read. Ends at
 * the end-of-file block, which must close the archive. Throws a WpressError for an archive that is damaged or cut
 * short, and the signal's reason once it is aborted. `onProgress` is told how many of the archive's bytes have been
 * walked past.
 */
export async function* scanWpress(source: WpressSource, { signal, onProgress }: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): AsyncGenerator<WpressMember> {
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

/**
 * A member's bytes, a piece at a time, ending in a WpressError when they are not the CRC-32 its header gives (read only
 * once every piece has been). Stops with the signal's reason once it is aborted.
 */
export async function* wpressMemberBytes(source: WpressSource, member: WpressMember, { signal }: { signal?: AbortSignal } = {}): AsyncGenerator<Buffer> {
  let at = member.offset + WPRESS_HEADER;
  const end = at + member.size;
  let crc = 0;
  while (at < end) {
    signal?.throwIfAborted();
    const buf = Buffer.allocUnsafe(Math.min(CHUNK, end - at));
    await readFully(source, buf, at).catch(() => {
      throw damagedMember(member.name);
    });
    crc = crc32(buf, crc);
    at += buf.length;
    yield buf;
  }
  if (member.crc !== null && crc >>> 0 !== member.crc) throw damagedMember(member.name);
}

/** A member's whole bytes, checked against its CRC-32; refused when it is larger than `maxBytes`. */
export async function readWpressMember(source: WpressSource, member: WpressMember, { maxBytes, signal }: { maxBytes: number; signal?: AbortSignal }): Promise<Buffer> {
  if (member.size > maxBytes) throw new WpressError(`${JSON.stringify(member.name.slice(0, 120))} in it is too large to read.`);
  const chunks: Buffer[] = [];
  for await (const chunk of wpressMemberBytes(source, member, signal ? { signal } : {})) chunks.push(chunk);
  return Buffer.concat(chunks);
}
