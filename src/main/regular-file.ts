/**
 * Opening a file only when it is a regular file, never through a link, on every platform. O_NOFOLLOW refuses a link
 * where the system has it, but Windows has none and its open follows one: so the path is checked first, a link or
 * anything that is not a file refused, and the file opened is checked to be the one checked, so a link swapped in
 * between is refused too.
 */
import files, { constants as fsConstants, promises as fs, type Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

// Non-blocking: something put in its place that is not a file (a FIFO) cannot hold the open up; it fails below.
const readFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

function assertRegular(before: Stats) {
  if (before.isSymbolicLink()) throw new Error('it is a link, not a file.');
  if (!before.isFile()) throw new Error('it is not a file.');
}

function assertOpened(before: Stats, stat: Stats) {
  if (!stat.isFile()) throw new Error('it is not a file.');
  if (stat.ino !== before.ino || stat.dev !== before.dev) throw new Error('it changed while it was being read.');
}

/** A regular file opened for reading, with its stat; the caller closes it. Throws, saying why, otherwise. */
export async function openRegularFile(path: string): Promise<{ handle: FileHandle; stat: Stats }> {
  const before = await fs.lstat(path);
  assertRegular(before);
  const handle = await fs.open(path, readFlags);
  try {
    const stat = await handle.stat();
    assertOpened(before, stat);
    return { handle, stat };
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
}

/** How much a read that reports how far it has got (`onBytes`) asks for at a time. */
const REPORTED_CHUNK = 1024 * 1024;

/**
 * The bytes of an opened file of `size` bytes, or null when it holds more than `maxBytes` (it grew after its stat):
 * one byte past the limit is read to tell. With `onBytes`, it is read a piece at a time and told the bytes read so far
 * after each.
 */
export async function readAtMost(
  handle: FileHandle,
  size: number,
  maxBytes: number,
  onBytes?: (read: number) => void
): Promise<Buffer | null> {
  const buf = Buffer.alloc(Math.min(size, maxBytes) + 1);
  let n = 0;
  for (let r = 1; r > 0 && n < buf.length; n += r) {
    r = (await handle.read(buf, n, onBytes ? Math.min(buf.length - n, REPORTED_CHUNK) : buf.length - n, n)).bytesRead;
    if (r > 0) onBytes?.(Math.min(n + r, size));
  }
  return n > maxBytes ? null : buf.subarray(0, n);
}

/**
 * A regular file's bytes, never through a link and never more than `maxBytes`: a file that grew or was swapped for
 * something larger after it was checked is refused before it is read whole. Counts nothing, so a task thread can read
 * with it (packs/files.ts readRegularFile counts the read for the main process's trace).
 */
export async function readRegularBytes(abs: string, maxBytes: number): Promise<Buffer> {
  const { handle, stat } = await openRegularFile(abs);
  try {
    if (stat.size > maxBytes) throw new Error(`${abs} is larger than expected.`);
    const bytes = await readAtMost(handle, stat.size, maxBytes);
    if (!bytes) throw new Error(`${abs} is larger than expected.`);
    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * The same bounded read for a task thread checking a batch of theme files. It owns its thread for
 * the whole batch, so it can do the reads there without sending each step back to the libuv pool.
 */
export function readRegularBytesSync(abs: string, maxBytes: number): Buffer {
  const before = files.lstatSync(abs);
  assertRegular(before);
  const fd = files.openSync(abs, readFlags);
  try {
    const stat = files.fstatSync(fd);
    assertOpened(before, stat);
    if (stat.size > maxBytes) throw new Error(`${abs} is larger than expected.`);
    // As in readAtMost, try one byte beyond the listed size to notice growth.
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const got = files.readSync(fd, bytes, n, bytes.length - n, n);
      if (!got) break;
      n += got;
    }
    if (n > maxBytes) throw new Error(`${abs} is larger than expected.`);
    return bytes.subarray(0, n);
  } finally {
    files.closeSync(fd);
  }
}
