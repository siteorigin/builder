/**
 * A small ZIP writer for exports, built on Node's zlib (deflate and CRC-32). Writes standard ZIP files
 * (no ZIP64) with UTF-8 names, which every operating system's built-in extractor opens.
 *
 * It runs in Electron's main process, so compression happens on libuv's thread pool (the async `deflateRaw`),
 * never on the main thread: a synchronous deflate of one large image held every IPC reply for hundreds of ms.
 */
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { extname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';
import { renameReplacing } from './project/fsutil';

const deflate = promisify(deflateRaw);

const LIMIT = 0xffffffff;
const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

/**
 * Formats that are always compressed. Deflating them again costs real time and saves next to nothing (a 14 MB
 * PNG shrank by 13 KB), so they are stored as they are. ZIP is not one: its entries may be stored.
 */
const PRECOMPRESSED = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.woff',
  '.woff2',
  '.gz',
  '.br',
  '.mp3',
  '.mp4',
  '.webm'
]);

/** DOS timestamps cover 1980 to 2107; anything else is clamped to that range. */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = d.getFullYear();
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}

async function listFiles(dir: string, base = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(join(dir, base), { withFileTypes: true })) {
    const rel = base ? join(base, e.name) : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/**
 * The local and central headers of one entry: `data` as it is, `body` as written (stored or deflated), `mode` its Unix
 * file mode (a regular file, executable or not), at `offset` in the archive.
 */
function records(
  name: Buffer,
  data: Buffer,
  body: Buffer,
  store: boolean,
  { time, date }: { time: number; date: number },
  mode: number,
  offset: number
): { local: Buffer; header: Buffer } {
  const crc = crc32(data);
  const local = Buffer.alloc(LOCAL_HEADER);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0x0800, 6); // UTF-8 names
  local.writeUInt16LE(store ? 0 : 8, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const header = Buffer.alloc(CENTRAL_HEADER);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(0x0314, 4); // made by: Unix, 2.0 (so the permission bits below are honoured)
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(0x0800, 8);
  header.writeUInt16LE(store ? 0 : 8, 10);
  header.writeUInt16LE(time, 12);
  header.writeUInt16LE(date, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(body.length, 20);
  header.writeUInt32LE(data.length, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt32LE((mode << 16) >>> 0, 38);
  header.writeUInt32LE(offset, 42);
  return { local, header };
}

/** The end of central directory record for `count` entries whose directory of `size` bytes starts at `offset`. */
function endRecord(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(END_RECORD);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

/**
 * `entries` as one ZIP in memory, the same bytes for the same entries whatever order they come in: sorted by name, each
 * dated 1980-01-01 and a plain non-executable file, and deflated unless that saves nothing. A host that names an upload
 * by its digest (Netlify's functions) then finds an unchanged bundle unchanged. `beforeEntry` runs before each entry is
 * compressed, and may stop the work by throwing; it never runs on after it throws.
 */
export async function zipEntries(entries: ReadonlyArray<{ name: string; data: Buffer }>, beforeEntry?: () => void): Promise<Buffer> {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.length > 0xffff) throw new Error('Too many files for a ZIP file.');
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let centralSize = 0;
  let offset = 0;
  for (let i = 0; i < sorted.length; i++) {
    const { name: path, data } = sorted[i]!;
    if (i > 0 && sorted[i - 1]!.name === path) throw new Error(`${path} is in the ZIP file twice.`);
    beforeEntry?.();
    const name = Buffer.from(path, 'utf8');
    if (name.length > 0xffff) throw new Error('A file path is too long for a ZIP file.');
    const deflated = await deflate(data);
    const store = deflated.length >= data.length;
    const body = store ? data : deflated;
    const projected = offset + LOCAL_HEADER + name.length + body.length + centralSize + CENTRAL_HEADER + name.length + END_RECORD;
    if (data.length >= LIMIT || projected >= LIMIT) throw new Error('The files are too large for a ZIP file.');
    const { local, header } = records(name, data, body, store, { time: 0, date: (1 << 5) | 1 }, 0o100644, offset);
    central.push(header, name);
    centralSize += header.length + name.length;
    parts.push(local, name, body);
    offset += local.length + name.length + body.length;
  }
  return Buffer.concat([...parts, ...central, endRecord(sorted.length, centralSize, offset)]);
}

/**
 * Zip every regular file under `dir` into `zipPath`, with paths relative to `dir` (optionally under a
 * top-level `folder`). Symbolic links are skipped. The archive is written to a new temporary file beside its
 * destination and renamed into place, so a failed export never leaves a partial ZIP or damages an existing one.
 * `beforeFile` runs before each file is added, and may call the export off by throwing (#1891). `tmp` names the
 * temporary file, for a caller that records it first (zip-leftovers.ts).
 */
export async function zipDirectory(
  dir: string,
  zipPath: string,
  folder = '',
  beforeCommit?: () => Promise<void>,
  beforeFile?: () => void,
  tmp = `${zipPath}.${randomUUID()}.tmp`
): Promise<{ files: number; bytes: number }> {
  if (folder && !/^[\w][\w.-]*$/.test(folder)) throw new Error('Invalid folder name for a ZIP export.');
  const files = (await listFiles(dir)).sort();
  if (files.length > 0xffff) throw new Error('Too many files for a ZIP export.');
  const out = await fs.open(tmp, 'wx');
  const central: Buffer[] = [];
  let centralSize = 0;
  let offset = 0;
  const write = async (b: Buffer) => {
    await out.writeFile(b);
    offset += b.length;
  };
  let closed = false;
  try {
    for (const rel of files) {
      beforeFile?.();
      const abs = join(dir, rel);
      const [data, stat] = await Promise.all([fs.readFile(abs), fs.stat(abs)]);
      const name = Buffer.from((folder ? `${folder}/` : '') + rel.split(sep).join('/'), 'utf8');
      if (name.length > 0xffff) throw new Error('A file path is too long for a ZIP export.');
      // zlib's default level: level 9 keeps a pool thread busy for longer and saves almost nothing more.
      const deflated = PRECOMPRESSED.has(extname(rel).toLowerCase()) ? null : await deflate(data);
      const store = !deflated || deflated.length >= data.length;
      const body = store ? data : deflated;
      // Everything still to be written must keep every offset and size within 32 bits.
      const projected = offset + LOCAL_HEADER + name.length + body.length + centralSize + CENTRAL_HEADER + name.length + END_RECORD;
      if (data.length >= LIMIT || projected >= LIMIT) throw new Error('The export is too large for a ZIP file.');
      const { local, header } = records(name, data, body, store, dosDateTime(stat.mtime), stat.mode & 0o111 ? 0o100755 : 0o100644, offset);
      central.push(header, name);
      centralSize += header.length + name.length;
      await write(Buffer.concat([local, name]));
      await write(body);
    }
    const cd = Buffer.concat(central);
    const end = endRecord(files.length, cd.length, offset);
    await write(cd);
    await write(end);
    await out.close();
    closed = true;
    // The last chance to call the export off: an existing ZIP is left as it was.
    await beforeCommit?.();
    await renameReplacing(tmp, zipPath);
    return { files: files.length, bytes: offset };
  } catch (e) {
    if (!closed) await out.close().catch(() => undefined);
    await fs.rm(tmp, { force: true });
    throw e;
  }
}
