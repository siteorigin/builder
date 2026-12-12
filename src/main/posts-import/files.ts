/**
 * Files an import may read: only regular files inside the folder the author chose, never through a link, and never
 * larger than the import takes. A reference in a post (`../../etc/passwd`, `%2e%2e/`, `C:\…`, `file:` URLs) is
 * checked segment by segment before anything is joined, and the file opened is checked to be the one inside the
 * folder, so a link swapped in after the check is refused too.
 */
import { promises as fs, type BigIntStats } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { openRegularFile, readAtMost } from '../regular-file';

/** Whether `path` (a real path) is `root` (a real path) or inside it, compared by whole path components. */
export function isInsideRoot(root: string, path: string): boolean {
  const r = relative(root, path);
  return r === '' || (!!r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/**
 * The path segments of a relative reference, each decoded once, or null when any could lead outside the folder or
 * names something no reference may: `..`, an empty or `.` segment is allowed only as written (`./a`), and a
 * backslash, NUL, colon (a drive or a scheme) or an encoded separator anywhere is refused.
 */
export function safeSegments(ref: string): string[] | null {
  if (!ref || ref.length > 1024 || /[\\\0]/.test(ref) || /%(2f|5c|00)/i.test(ref)) return null;
  const out: string[] = [];
  for (const raw of ref.split('/')) {
    if (raw === '' || raw === '.') continue;
    let seg: string;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (seg === '..' || seg === '.' || /[\\/\0:]/.test(seg) || seg.length > 255) return null;
    out.push(seg);
  }
  return out.length ? out : null;
}

/**
 * What a file is, as its stat says, to the precision the system gives: another file put in its place, or the file
 * written to since, has another.
 */
export const fileStamp = (st: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs'>) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;

/**
 * What a backup is (#3703), as fileStamp says, and when its inode last changed: a backup written over in place, at the
 * same size, with its modification time put back, has another.
 */
export const archiveStamp = (st: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'>) => `${fileStamp(st)}:${st.ctimeNs}`;

/**
 * A regular file at `base`/`segments` inside `realRoot` (the chosen folder's real path), with its stamp (fileStamp), or
 * null. Nothing is opened.
 */
export async function containedFile(
  realRoot: string,
  base: string,
  segments: string[],
  maxBytes: number
): Promise<{ path: string; stamp: string } | null> {
  const path = join(base, ...segments);
  try {
    const st = await fs.lstat(path, { bigint: true });
    if (!st.isFile() || st.size > BigInt(maxBytes)) return null;
    const real = await fs.realpath(path);
    return isInsideRoot(realRoot, real) ? { path, stamp: fileStamp(st) } : null;
  } catch {
    return null;
  }
}

/** The size of a regular file at `base`/`segments` inside `realRoot` that is over `maxBytes`, else null: what `containedFile` refuses for its size. */
export async function oversizeFile(realRoot: string, base: string, segments: string[], maxBytes: number): Promise<number | null> {
  const path = join(base, ...segments);
  try {
    const st = await fs.lstat(path);
    if (!st.isFile() || st.size <= maxBytes) return null;
    return isInsideRoot(realRoot, await fs.realpath(path)) ? st.size : null;
  } catch {
    return null;
  }
}

/**
 * The first `length` bytes of a file (fewer when it is shorter), read only as readContained reads one: a regular file
 * inside `realRoot`, opened without following a link or waiting on something that is not a file.
 */
export async function readContainedHead(realRoot: string, path: string, length: number): Promise<Buffer> {
  const { handle, stat: st } = await openRegularFile(path);
  try {
    const real = await fs.realpath(path);
    if (!isInsideRoot(realRoot, real)) throw new Error('it is outside the chosen folder.');
    const there = await fs.stat(real);
    if (there.ino !== st.ino || there.dev !== st.dev) throw new Error('it changed while it was being read.');
    const head = Buffer.alloc(Math.min(length, st.size));
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * A file's bytes, read only when it is a regular file inside `realRoot`, opened without following a link, and the
 * very file the folder holds at that path (so one swapped for a link meanwhile is refused). With `stamp`, only the
 * file it was stamped as (containedFile), before and after it is read: one replaced or written to since is refused.
 */
export async function readContained(
  realRoot: string,
  path: string,
  maxBytes: number,
  stamp?: string,
  onBytes?: (read: number, size: number) => void
): Promise<Buffer> {
  const { handle, stat: st } = await openRegularFile(path);
  const changed = async () => stamp !== undefined && fileStamp(await handle.stat({ bigint: true })) !== stamp;
  try {
    if (await changed()) throw new Error('it changed after the review.');
    if (st.size > maxBytes) throw new Error(`it is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
    const real = await fs.realpath(path);
    if (!isInsideRoot(realRoot, real)) throw new Error('it is outside the chosen folder.');
    const there = await fs.stat(real);
    if (there.ino !== st.ino || there.dev !== st.dev) throw new Error('it changed while it was being read.');
    const bytes = await readAtMost(handle, st.size, maxBytes, onBytes && ((read) => onBytes(read, st.size)));
    if (!bytes) throw new Error(`it is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
    // Written to while it was read: the bytes are not all the file the review found.
    if (stamp !== undefined && (bytes.length !== st.size || (await changed()))) throw new Error('it changed after the review.');
    return bytes;
  } finally {
    await handle.close();
  }
}
