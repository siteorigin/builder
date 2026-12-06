/**
 * The WordPress site a review read, kept on disk while the author makes their choices (#3699), so each choice converts
 * and plans it again without reading the export (or, later, a backup) again. Only the import reader writes and reads it:
 * the main process makes its private folder under the reviews' folder (review-store.ts), which removes it with the
 * review, and sweeps what a crash left. It holds only what the conversion reads (keptSiteHeader, keptItem), written a
 * piece at a time (the site, then each item, every piece its length and its v8 bytes), so neither writing it nor reading
 * it back ever holds a second copy of the whole site, and it is read back only when its bytes are exactly the ones written.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { openRegularFile } from '../regular-file';
import { keptAcf, keptItem, keptSiteHeader } from './wordpress-source';
import type { WordPressItem, WordPressSite } from './wordpress-site';
import type { ReportProgress } from './source';

/** A site kept by a review's first read: its file, and the size and digest of what was written. */
export interface KeptSite {
  file: string;
  bytes: number;
  sha256: string;
}

/** How much is put together before it is written, and read at a time. */
const BLOCK_BYTES = 1024 * 1024;

const changed = () => new Error('What the review read changed on this computer. Choose Import… again.');

/**
 * Write what a review keeps of `site` to `file`, which must not exist yet. Nothing is left behind when it can't be.
 * `progress` is told how many of its items are written (#3691).
 */
export async function keepSite(site: WordPressSite, file: string, progress?: ReportProgress): Promise<Pick<KeptSite, 'bytes' | 'sha256'>> {
  const hash = createHash('sha256');
  const handle = await fs.open(file, 'wx', 0o600);
  let bytes = 0;
  try {
    let block: Buffer[] = [];
    let held = 0;
    const write = async (data: Buffer) => {
      hash.update(data);
      bytes += data.length;
      for (let at = 0; at < data.length;) at += (await handle.write(data, at)).bytesWritten;
    };
    // Small pieces go together in one write; a piece as large as a block is written as it is, never copied.
    const flush = async () => {
      let small: Buffer[] = [];
      for (const data of block) {
        if (data.length < BLOCK_BYTES) small.push(data);
        else {
          if (small.length) await write(Buffer.concat(small));
          small = [];
          await write(data);
        }
      }
      if (small.length) await write(Buffer.concat(small));
      block = [];
      held = 0;
    };
    const put = async (value: unknown) => {
      const data = serialize(value);
      const length = Buffer.alloc(4);
      length.writeUInt32LE(data.length);
      block.push(length, data);
      held += 4 + data.length;
      if (held >= BLOCK_BYTES) await flush();
    };
    const total = site.items.length;
    await put({ ...keptSiteHeader(site), items: total });
    progress?.({ phase: 'keep', done: 0, total });
    const acf = keptAcf(site);
    for (let i = 0; i < total; i++) {
      await put(keptItem(site.items[i], acf));
      progress?.({ phase: 'keep', done: i + 1, total });
    }
    await flush();
    await handle.close();
  } catch (e) {
    await handle.close().catch(() => undefined);
    await fs.rm(file, { force: true }).catch(() => undefined);
    throw e;
  }
  return { bytes, sha256: hash.digest('hex') };
}

/**
 * The site `kept` holds, or a rejection, saying why, when its file is gone or is not exactly the bytes written.
 * `progress` is told how much of the file is read (#3691), as reading a file is.
 */
export async function keptSite(kept: KeptSite, progress?: ReportProgress): Promise<WordPressSite> {
  // A regular file, never through a link, and never other than what was written: one that grew is refused unread.
  const { handle, stat } = await openRegularFile(kept.file).catch(() => {
    throw changed();
  });
  try {
    if (stat.size !== kept.bytes) throw changed();
    const hash = createHash('sha256');
    let buf = Buffer.alloc(0);
    let at = 0;
    let read = 0;
    /** The next `n` bytes of the file, never past what was written: a piece larger than a block is read into one buffer of its size. */
    const take = async (n: number): Promise<Buffer> => {
      const have = buf.length - at;
      if (n > have + kept.bytes - read) throw changed();
      if (have < n) {
        const next = Buffer.allocUnsafe(Math.min(Math.max(BLOCK_BYTES, n), have + kept.bytes - read));
        let got = buf.copy(next, 0, at);
        while (got < next.length) {
          const r = (await handle.read(next, got, next.length - got, read)).bytesRead;
          if (!r) throw changed();
          hash.update(next.subarray(got, got + r));
          read += r;
          got += r;
          progress?.({ phase: 'file', done: read, total: kept.bytes });
        }
        buf = next;
        at = 0;
      }
      const out = buf.subarray(at, at + n);
      at += n;
      return out;
    };
    const next = async () => deserialize(await take((await take(4)).readUInt32LE())) as unknown;
    const { items: count, ...header } = (await next()) as Omit<WordPressSite, 'items'> & { items: number };
    const items: WordPressItem[] = [];
    for (let i = 0; i < count; i++) items.push((await next()) as WordPressItem);
    // Every byte written, read, none after, and none added since it was opened.
    if (read !== kept.bytes || at !== buf.length || hash.digest('hex') !== kept.sha256 || (await handle.stat()).size !== kept.bytes)
      throw changed();
    return { ...header, items };
  } catch {
    // Short, damaged or not what was written: whatever went wrong, it is not the site the review read.
    throw changed();
  } finally {
    await handle.close().catch(() => undefined);
  }
}
