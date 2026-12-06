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
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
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
const IDX_MAGIC = Buffer.from([0xff, 0x74, 0x4f, 0x63]);
/** Writes of a pack are gathered to about this size before they go to the disk. */
const WRITE_CHUNK = 1024 * 1024;

/** The name of an object of this type and content, as Git names it. */
export const objectId = (type: ObjectType, content: Uint8Array): Oid => createHash('sha1').update(`${type} ${content.byteLength}\0`).update(content).digest('hex');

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
}

/**
 * Write `objects` (at most `count` of them, in the order given) as one pack in `packDir`, with its index; null when none
 * of them was its name's content. Each object's content is held only while it is written.
 */
export async function writePack(packDir: string, count: number, objects: AsyncIterable<PackObject> | Iterable<PackObject>): Promise<WrittenPack | null> {
  const tag = `${HOST}_${process.pid}_${randomBytes(6).toString('hex')}`;
  const tmpPack = join(packDir, `${TMP_PACK_PREFIX}${tag}`);
  const tmpIdx = join(packDir, `${TMP_IDX_PREFIX}${tag}`);
  const entries: Array<{ oid: Oid; offset: number; crc: number }> = [];
  let named: string[] = [];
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
        for (let at = 0; at < all.byteLength; ) {
          const { bytesWritten } = await handle.write(all, at, all.byteLength - at);
          if (bytesWritten <= 0) throw new Error('The disk took none of a pack being written.');
          at += bytesWritten;
        }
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
        await handle.write(fixed, 0, 4, 8);
        const again = createHash('sha1');
        for await (const chunk of handle.createReadStream({ start: 0, end: offset - 1, autoClose: false })) again.update(chunk as Buffer);
        checksum = again.digest();
      } else checksum = hash.digest();
      await handle.write(checksum, 0, checksum.byteLength, offset);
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
    const pack = join(packDir, `${name}.pack`);
    const index = join(packDir, `${name}.idx`);
    // A pack of these very objects may be there already (made from the same objects before): it is this one.
    await renameReplacing(tmpPack, pack);
    named = [pack];
    await renameReplacing(tmpIdx, index);
    named = [pack, index];
    await syncDir(packDir);
    return { name, oids: sorted.map((e) => e.oid) };
  } catch (e) {
    if (named.length === 1) await fs.rm(named[0], { force: true }).catch(() => undefined);
    throw e;
  } finally {
    await fs.rm(tmpPack, { force: true }).catch(() => undefined);
    await fs.rm(tmpIdx, { force: true }).catch(() => undefined);
  }
}

/** The objects an index (version 2, as every Git since 1.5.2 writes) names; null for one this cannot read. */
export function packIndexOids(idx: Uint8Array): Oid[] | null {
  const b = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
  if (b.byteLength < 8 + 256 * 4 + 40 || !b.subarray(0, 4).equals(IDX_MAGIC) || b.readUInt32BE(4) !== 2) return null;
  const count = b.readUInt32BE(8 + 255 * 4);
  const start = 8 + 256 * 4;
  if (b.byteLength < start + count * (20 + 4 + 4) + 40) return null;
  const out: Oid[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = b.toString('hex', start + i * 20, start + (i + 1) * 20);
  return out;
}
