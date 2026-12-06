/**
 * Git's pack files (#3895), written by the app's own code rather than the bundled Git's, which builds a whole pack in
 * memory: a pack (version 2, no deltas) and its index (version 2), each written to a temporary name in
 * `objects/pack`, flushed to the disk, and named, the pack before its index, since a reader finds a pack by its index.
 * A stock Git reads both, and `git fsck` checks them.
 *
 * Each object is checked to be its name's content as it is written: one that is not is left out, never packed under a
 * name it does not hold.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { renameReplacing, syncDir } from '../project/fsutil';
import { HOST } from './fs';
import type { Oid } from './protocol';

export type ObjectType = 'commit' | 'tree' | 'blob' | 'tag';
export interface PackObject {
  oid: Oid;
  type: ObjectType;
  content: Uint8Array;
}

const TYPE_CODE: Record<ObjectType, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };
/**
 * The start of a pack's or an index's temporary name: Git's own (`tmp_pack_`, `tmp_idx_`, which `git gc` clears), then
 * the computer and process writing it, so those an exited process left can be cleared (repo.ts sweep).
 */
export const TMP_PACK_PREFIX = 'tmp_pack_';
export const TMP_IDX_PREFIX = 'tmp_idx_';
/** A `.keep` being written, before it takes its name. */
export const TMP_KEEP_PREFIX = 'tmp_keep_';
const IDX_MAGIC = Buffer.from([0xff, 0x74, 0x4f, 0x63]);
/** Writes of a pack are gathered to about this size before they go to the disk. */
const WRITE_CHUNK = 1024 * 1024;

/** The name of an object of this type and content, as Git names it. */
export const objectId = (type: ObjectType, content: Uint8Array): Oid =>
  createHash('sha1').update(`${type} ${content.byteLength}\0`).update(content).digest('hex');

/** A pack entry's header: its type and its content's size, the size seven bits at a time after the first four. */
function entryHeader(type: ObjectType, size: number): Buffer {
  const bytes: number[] = [];
  let byte = (TYPE_CODE[type] << 4) | (size & 0x0f);
  let rest = Math.floor(size / 16);
  while (rest > 0) {
    bytes.push(byte | 0x80);
    byte = rest & 0x7f;
    rest = Math.floor(rest / 128);
  }
  bytes.push(byte);
  return Buffer.from(bytes);
}

export interface WrittenPack {
  /** The pack's name, `pack-<checksum>`, with `.pack` and `.idx` beside it. */
  name: string;
  /** The objects in it, by name: those given, less any that were not their name's content. */
  oids: Oid[];
  /** The `.keep` this write made beside it (KEEP_NOTE), for the caller to remove; null when one was there already. */
  keep: string | null;
}

/**
 * What a `.keep` the app makes says: which computer and process it is for, so one an exited process left is known and
 * cleared (repo.ts sweep). While it is there a stock Git's repack leaves the pack as it is.
 */
export const keepNote = (host: string, pid: number) => `siteorigin ${host} ${pid}\n`;
export const KEEP_NOTE = /^siteorigin ([0-9a-f]{8}) (\d+)\n$/;

/**
 * Write `objects` (at most `count` of them, in the order given) as one pack in `packDir`, with its index; null when none
 * of them was its name's content. Each object's content is held only while it is written.
 */
export async function writePack(
  packDir: string,
  count: number,
  objects: AsyncIterable<PackObject> | Iterable<PackObject>
): Promise<WrittenPack | null> {
  const tag = `${HOST}_${process.pid}_${randomBytes(6).toString('hex')}`;
  const tmpPack = join(packDir, `${TMP_PACK_PREFIX}${tag}`);
  const tmpIdx = join(packDir, `${TMP_IDX_PREFIX}${tag}`);
  const entries: Array<{ oid: Oid; offset: number; crc: number }> = [];
  try {
    const handle = await fs.open(tmpPack, 'wx+');
    const hash = createHash('sha1');
    let offset = 0;
    let buffered: Buffer[] = [];
    let bufferedBytes = 0;
    const write = async (b: Buffer, force = false) => {
      if (b.byteLength) {
        hash.update(b);
        buffered.push(b);
        bufferedBytes += b.byteLength;
        offset += b.byteLength;
      }
      if (bufferedBytes >= WRITE_CHUNK || (force && bufferedBytes)) {
        const all = Buffer.concat(buffered);
        buffered = [];
        bufferedBytes = 0;
        await writeAll(handle, all);
      }
    };
    let checksum: Buffer;
    try {
      const header = Buffer.alloc(12);
      header.write('PACK', 0, 'latin1');
      header.writeUInt32BE(2, 4);
      // The count is written now and corrected below if any object was left out.
      header.writeUInt32BE(count, 8);
      await write(header);
      for await (const o of objects) {
        if (entries.length >= count) break;
        if (objectId(o.type, o.content) !== o.oid) continue;
        const head = entryHeader(o.type, o.content.byteLength);
        const body = deflateSync(o.content);
        entries.push({ oid: o.oid, offset, crc: crc32(body, crc32(head)) });
        await write(head);
        await write(body);
      }
      await write(Buffer.alloc(0), true);
      if (!entries.length) return null;
      if (entries.length !== count) {
        // Fewer than promised: the count is put right and the checksum taken again over the whole file.
        const fixed = Buffer.alloc(4);
        fixed.writeUInt32BE(entries.length, 0);
        await writeAll(handle, fixed, 8);
        const again = createHash('sha1');
        for await (const chunk of handle.createReadStream({ start: 0, end: offset - 1, autoClose: false })) again.update(chunk as Buffer);
        checksum = again.digest();
      } else checksum = hash.digest();
      await writeAll(handle, checksum, offset);
      await handle.sync();
    } finally {
      await handle.close();
    }

    const sorted = [...entries].sort((a, b) => (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
    const fanout = Buffer.alloc(256 * 4);
    for (let i = 0, at = 0; i < 256; i++) {
      while (at < sorted.length && parseInt(sorted[at].oid.slice(0, 2), 16) <= i) at++;
      fanout.writeUInt32BE(at, i * 4);
    }
    const names = Buffer.concat(sorted.map((e) => Buffer.from(e.oid, 'hex')));
    const crcs = Buffer.alloc(sorted.length * 4);
    const offsets = Buffer.alloc(sorted.length * 4);
    const large: Buffer[] = [];
    sorted.forEach((e, i) => {
      crcs.writeUInt32BE(e.crc >>> 0, i * 4);
      if (e.offset < 0x80000000) offsets.writeUInt32BE(e.offset, i * 4);
      else {
        offsets.writeUInt32BE((0x80000000 | large.length) >>> 0, i * 4);
        const big = Buffer.alloc(8);
        big.writeBigUInt64BE(BigInt(e.offset));
        large.push(big);
      }
    });
    const version = Buffer.alloc(4);
    version.writeUInt32BE(2);
    const body = Buffer.concat([IDX_MAGIC, version, fanout, names, crcs, offsets, ...large, checksum]);
    const idx = Buffer.concat([body, createHash('sha1').update(body).digest()]);
    const ih = await fs.open(tmpIdx, 'wx');
    try {
      await ih.writeFile(idx);
      await ih.sync();
    } finally {
      await ih.close();
    }

    const name = `pack-${checksum.toString('hex')}`;
    // Kept from a stock Git's repack until the caller has done with it, made before anything can find the pack.
    const keepPath = join(packDir, `${name}.keep`);
    const keep = await claimKeep(join(packDir, `${TMP_KEEP_PREFIX}${tag}`), keepPath);
    try {
      // The pack is on the disk, folder entry and all, before the index that makes readers use it.
      await publish(tmpPack, join(packDir, `${name}.pack`));
      await syncDir(packDir);
      await publish(tmpIdx, join(packDir, `${name}.idx`));
      await syncDir(packDir);
    } catch (e) {
      if (keep) await fs.rm(keep, { force: true }).catch(() => undefined);
      throw e;
    }
    return { name, oids: sorted.map((e) => e.oid), keep };
  } finally {
    // Only the temporary names: a pack or index once named may be another writer's of the same objects, in use.
    await fs.rm(tmpPack, { force: true }).catch(() => undefined);
    await fs.rm(tmpIdx, { force: true }).catch(() => undefined);
    await fs.rm(join(packDir, `${TMP_KEEP_PREFIX}${tag}`), { force: true }).catch(() => undefined);
  }
}

/**
 * Make the `.keep` at `path`, whole from its first moment: written under `tmp`, then linked to its name, which fails if
 * one is there (another writer's: theirs is left as it is, and null given back). Where the disk has no hard links, it
 * is made the plain way.
 */
async function claimKeep(tmp: string, path: string): Promise<string | null> {
  await fs.writeFile(tmp, keepNote(HOST, process.pid), { flag: 'wx' });
  try {
    await fs.link(tmp, path);
    return path;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') return null;
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL', 'UNKNOWN'].includes(code)) throw e;
    return fs.writeFile(path, keepNote(HOST, process.pid), { flag: 'wx' }).then(
      () => path,
      (err: NodeJS.ErrnoException) => (err.code === 'EEXIST' ? null : Promise.reject(err))
    );
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** Write all of `bytes`, at `position` when given, or throw. */
async function writeAll(handle: FileHandle, bytes: Buffer, position?: number): Promise<void> {
  for (let at = 0; at < bytes.byteLength;) {
    const { bytesWritten } = await handle.write(bytes, at, bytes.byteLength - at, position === undefined ? null : position + at);
    if (bytesWritten <= 0) throw new Error('The disk took none of a pack being written.');
    at += bytesWritten;
  }
}

/**
 * Give a finished file its name. A pack is named by its checksum and its index by the same, so a file already there
 * under that name (another writer made the same pack) holds these very bytes: it is kept as it is, never replaced,
 * since a reader may have it open.
 */
async function publish(tmp: string, path: string): Promise<void> {
  if ((await fs.lstat(path).catch(() => null))?.isFile()) return;
  try {
    await renameReplacing(tmp, path);
  } catch (e) {
    if (!(await fs.lstat(path).catch(() => null))?.isFile()) throw e;
  }
}

/**
 * Where each object an index (version 2, as every Git since 1.5.2 writes) names starts in its pack; null for an index
 * this cannot read, or that the bundled Git cannot: one of a pack past 2 GiB, with large offsets it misreads.
 */
export function packIndex(idx: Uint8Array): Map<Oid, number> | null {
  const b = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
  if (b.byteLength < 8 + 256 * 4 + 40 || !b.subarray(0, 4).equals(IDX_MAGIC) || b.readUInt32BE(4) !== 2) return null;
  const count = b.readUInt32BE(8 + 255 * 4);
  const start = 8 + 256 * 4;
  if (b.byteLength !== start + count * (20 + 4 + 4) + 40) return null;
  const offsets = start + count * 24;
  const out = new Map<Oid, number>();
  for (let i = 0; i < count; i++) {
    const offset = b.readUInt32BE(offsets + i * 4);
    if (offset & 0x80000000) return null;
    out.set(b.toString('hex', start + i * 20, start + (i + 1) * 20), offset);
  }
  return out;
}

/**
 * Whether the entry at `start` of the pack open in `handle`, ending before `end`, is the whole object `oid`: a commit,
 * tree, blob or tag stored as it is (as the app packs every object), its content's name `oid`. One stored as a change
 * to another (a stock Git's delta) cannot be checked alone, and counts as not there.
 */
export async function packHolds(handle: FileHandle, start: number, end: number, oid: Oid): Promise<boolean> {
  if (!(end > start) || end - start > 64 * 1024 * 1024) return false;
  const entry = Buffer.alloc(end - start);
  const { bytesRead } = await handle.read(entry, 0, entry.length, start);
  if (bytesRead !== entry.length) return false;
  const type = (['', 'commit', 'tree', 'blob', 'tag'] as const)[(entry[0] >> 4) & 7];
  if (!type) return false;
  let size = entry[0] & 0x0f;
  let at = 1;
  for (let shift = 4, byte = entry[0]; byte & 0x80; shift += 7) {
    if (at >= entry.length || shift > 49) return false;
    byte = entry[at++];
    size += (byte & 0x7f) * 2 ** shift;
  }
  if (size > 64 * 1024 * 1024) return false;
  try {
    const content = inflateSync(entry.subarray(at), { maxOutputLength: size + 1 });
    return content.byteLength === size && objectId(type, content) === oid;
  } catch {
    return false;
  }
}
